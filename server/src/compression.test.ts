// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import Fastify, { type FastifyInstance } from 'fastify';
import { installApiCompression } from './compression.js';

let app: FastifyInstance;
const data = Array.from({ length: 300 }, (_, i) => ({ ts: i * 1000, latencyMs: 30 }));
const gz = { 'accept-encoding': 'gzip, deflate, br' };

before(async () => {
  app = Fastify();
  installApiCompression(app);
  for (const url of ['/api/chart', '/api/agent/access', '/api/devices', '/other'])
    app.get(url, async () => ({ data }));
  app.get('/api/small', async () => ({ data: 1 }));
  app.get('/api/file', async (_req, reply) => reply.type('text/csv').send('a,b\n'.repeat(1000)));
  await app.ready();
});
after(() => app.close());

test('large API answers are compressed for clients that accept gzip', async () => {
  const res = await app.inject({ url: '/api/chart?points=360', headers: gz });
  assert.equal(res.headers['content-encoding'], 'gzip');
  assert.equal(res.headers.vary, 'Accept-Encoding');
  assert.equal(Number(res.headers['content-length']), res.rawPayload.length);
  assert.deepEqual(JSON.parse(gunzipSync(res.rawPayload).toString()), { data });
  const plain = await app.inject({ url: '/api/chart' });
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.deepEqual(plain.json(), { data });
});

test('small answers, downloads and answers with secrets are not compressed', async () => {
  for (const url of ['/api/small', '/api/file', '/api/agent/access', '/api/devices', '/other']) {
    const res = await app.inject({ url, headers: gz });
    assert.equal(res.statusCode, 200, url);
    assert.equal(res.headers['content-encoding'], undefined, url);
  }
});
