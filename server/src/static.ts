// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { constants } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { acceptsGzip, gzipAsync, MIN_GZIP_BYTES } from './compression.js';

/** MIME types for the static assets the vanilla frontend serves. */
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', // Font Awesome ships a .ttf alongside the woff2
  '.map': 'application/json; charset=utf-8',
};

/** Text formats worth compressing; images and woff2 are compressed already. */
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg', '.ttf', '.map']);

/** References to our own files that get a version: `src="assets/…"` in a page,
 *  `url(…)` of a font or image in a stylesheet. */
const HTML_REF = /(\s(?:src|href)=")(assets\/[^"?#]+)(?=")/g;
const CSS_REF = /(url\(["']?)([^"'()?#:]+\.(?:woff2?|ttf|svg|png|jpg))(?=["']?\))/g;

interface FileStat {
  isDirectory: () => boolean;
  mtimeMs: number;
  size: number;
}

/** A file as it is sent: references versioned, hashed, compressed on first use. */
interface Asset {
  body: Buffer;
  hash: string;
  gzip?: Promise<Buffer>;
}

interface CacheEntry {
  mtimeMs: number;
  size: number;
  raw: Buffer;
  /** Versions of the referenced files that `asset` was made with. */
  refs: string;
  asset: Asset;
}

/** Reads files of the web root and keeps them in memory until they change on disk. */
class AssetCache {
  private entries = new Map<string, CacheEntry>();

  async load(file: string, stat: FileStat): Promise<Asset> {
    let entry = this.entries.get(file);
    const fresh = entry && entry.mtimeMs === stat.mtimeMs && entry.size === stat.size;
    const raw = fresh ? entry!.raw : await fs.readFile(file);
    const ext = path.extname(file).toLowerCase();
    const pattern = ext === '.html' ? HTML_REF : ext === '.css' ? CSS_REF : null;

    // Looked up every time: a page has to change when a script it loads does.
    const versions = new Map<string, string>();
    if (pattern) {
      const names = new Set([...raw.toString('utf8').matchAll(pattern)].map((m) => m[2]!));
      await Promise.all(
        [...names].map(async (name) => {
          const target = path.resolve(path.dirname(file), name);
          const s = await tryStat(target);
          if (s && !s.isDirectory()) versions.set(name, (await this.load(target, s)).hash);
        }),
      );
    }
    const refs = JSON.stringify([...versions].sort(([a], [b]) => (a < b ? -1 : 1)));
    if (fresh && entry!.refs === refs) return entry!.asset;

    const body =
      pattern && versions.size
        ? Buffer.from(
            raw.toString('utf8').replace(pattern, (whole, _before: string, name: string) => {
              const v = versions.get(name);
              return v ? `${whole}?v=${v}` : whole;
            }),
          )
        : raw;
    const hash = createHash('sha256').update(body).digest('hex').slice(0, 16);
    entry = { mtimeMs: stat.mtimeMs, size: stat.size, raw, refs, asset: { body, hash } };
    this.entries.set(file, entry);
    return entry.asset;
  }
}

/**
 * Minimal zero-dependency static file server for the vanilla web/ frontend.
 *
 * Registered AFTER the API routes + the /ws upgrade, so /api/* and /ws keep
 * precedence (Fastify matches static routes before the wildcard). Serves
 * index.html for the root and for unknown extension-less paths (deep-link /
 * client-side nav); everything else is a real 404. Avoids @fastify/static to
 * keep the dependency surface light (open-source ethos). Path traversal is
 * blocked by resolving + asserting the result stays under root.
 */
export async function registerStatic(app: FastifyInstance, root: string): Promise<void> {
  const assets = new AssetCache();
  app.get('/*', async (req, reply) => {
    const raw = req.url.split('?')[0]!.split('#')[0]!;
    let rel = decodeURIComponent(raw);
    // Strip leading slashes; normalize separators; reject traversal explicitly.
    rel = path.normalize(rel).replace(/^[\\/]+/, '');
    const resolved = path.resolve(root, rel);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      return reply.code(400).type('text/plain').send('bad path');
    }

    let file = resolved;
    let stat = await tryStat(file);
    // Directory (incl. root '/') -> index.html.
    if (stat && stat.isDirectory()) {
      file = path.join(resolved, 'index.html');
      stat = await tryStat(file);
    }
    // Unknown extension-less path -> SPA shell (client-side nav / deep links).
    // Not under /api/: an unknown or removed API route must be a 404, not a
    // 200 page that a script would take for a successful response.
    const isApi = rel === 'api' || rel.startsWith('api' + path.sep) || rel.startsWith('api/');
    if (!stat && !path.extname(rel) && !isApi) {
      file = path.join(root, 'index.html');
      stat = await tryStat(file);
    }
    if (!stat) return reply.code(404).type('text/plain').send('not found');

    const ext = path.extname(file).toLowerCase();
    reply.type(MIME[ext] ?? 'application/octet-stream');
    const asset = await assets.load(file, stat);
    // An address with the version of the current content may be kept for good:
    // new content gets a new address. Everything else revalidates — pages above
    // all, and a wrong version too (a page from before an upgrade), so new
    // content is never stored under an old address.
    const version = /[?&]v=([^&#]*)/.exec(req.url)?.[1];
    reply.header(
      'Cache-Control',
      ext !== '.html' && version === asset.hash
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
    );
    // Weak: the same tag stands for the plain and the compressed form.
    const etag = `W/"${asset.hash}"`;
    reply.header('ETag', etag);
    const compressible = COMPRESSIBLE.has(ext) && asset.body.length >= MIN_GZIP_BYTES;
    if (compressible) reply.header('Vary', 'Accept-Encoding');

    // A page or stylesheet also changes when a file it refers to does, which its
    // own date does not show: only the ETag counts for those.
    const dated = ext !== '.html' && ext !== '.css';
    const lastModified = new Date(Math.floor(stat.mtimeMs / 1000) * 1000);
    if (dated) reply.header('Last-Modified', lastModified.toUTCString());
    const noneMatch = req.headers['if-none-match'];
    if (noneMatch !== undefined) {
      const tags = noneMatch.split(',').map((s) => s.trim());
      if (tags.includes('*') || tags.includes(etag)) return reply.code(304).send();
    } else if (dated) {
      const since = Date.parse(String(req.headers['if-modified-since'] ?? ''));
      if (Number.isFinite(since) && since >= lastModified.getTime()) {
        return reply.code(304).send();
      }
    }

    if (compressible && acceptsGzip(req.headers['accept-encoding'])) {
      asset.gzip ??= gzipAsync(asset.body, { level: constants.Z_BEST_COMPRESSION });
      const packed = await asset.gzip;
      return reply.header('Content-Encoding', 'gzip').send(packed);
    }
    return reply.send(asset.body);
  });
}

/** lstat wrapper that resolves to undefined on missing/unreadable paths. */
async function tryStat(file: string): Promise<FileStat | undefined> {
  try {
    const s = await fs.stat(file);
    return { isDirectory: () => s.isDirectory(), mtimeMs: s.mtimeMs, size: s.size };
  } catch {
    return undefined;
  }
}
