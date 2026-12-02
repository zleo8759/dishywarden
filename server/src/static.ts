// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';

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
    // Every file revalidates. Asset URLs carry no version, so a cached script
    // could outlive an upgrade and pair the new page with old code (new i18n
    // keys then show as raw keys). Last-Modified keeps the check a cheap 304.
    reply.header('Cache-Control', 'no-cache');
    const lastModified = new Date(Math.floor(stat.mtimeMs / 1000) * 1000);
    reply.header('Last-Modified', lastModified.toUTCString());
    const since = Date.parse(String(req.headers['if-modified-since'] ?? ''));
    if (Number.isFinite(since) && since >= lastModified.getTime()) {
      return reply.code(304).send();
    }
    return reply.send(await fs.readFile(file));
  });
}

/** lstat wrapper that resolves to undefined on missing/unreadable paths. */
async function tryStat(
  file: string,
): Promise<{ isDirectory: () => boolean; mtimeMs: number } | undefined> {
  try {
    const s = await fs.stat(file);
    return { isDirectory: () => s.isDirectory(), mtimeMs: s.mtimeMs };
  } catch {
    return undefined;
  }
}
