// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import type { FastifyInstance } from 'fastify';

export const gzipAsync = promisify(gzip);

/** Below this, compressing saves less than it costs. */
export const MIN_GZIP_BYTES = 1024;

/** Does this Accept-Encoding header allow gzip? */
export function acceptsGzip(header: string | string[] | undefined): boolean {
  let any = false;
  for (const part of String(header ?? '').split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    const q = params.map((p) => /^\s*q=([\d.]+)\s*$/.exec(p)?.[1]).find((v) => v !== undefined);
    const ok = q === undefined || Number(q) > 0;
    if (name === 'gzip') return ok;
    if (name === '*') any = ok;
  }
  return any;
}

/** Answers that can carry a token or key. The size of a compressed answer says
 *  something about its content (BREACH), so these go out as they are. */
const SECRET_PATHS = /^\/api\/(agent|auth|remote|relay|devices|notifications)(\/|$)/;

/** Compress the JSON answers of the API: chart data shrinks several times, which
 *  counts on a slow link (remote access). Call before the routes are registered. */
export function installApiCompression(app: FastifyInstance): void {
  app.addHook('onSend', async (req, reply, payload) => {
    const url = req.url.split('?')[0]!;
    if (!url.startsWith('/api/') || SECRET_PATHS.test(url)) return payload;
    if (typeof payload !== 'string' || payload.length < MIN_GZIP_BYTES) return payload;
    if (!String(reply.getHeader('content-type') ?? '').startsWith('application/json'))
      return payload;
    if (reply.hasHeader('content-encoding')) return payload;
    reply.header('Vary', 'Accept-Encoding');
    if (!acceptsGzip(req.headers['accept-encoding'])) return payload;
    const packed = await gzipAsync(payload);
    reply.removeHeader('content-length');
    reply.header('Content-Encoding', 'gzip');
    return packed;
  });
}
