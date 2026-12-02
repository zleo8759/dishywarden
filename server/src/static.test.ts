// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerStatic } from './static.js';

let app: FastifyInstance;
let base: string;

before(async () => {
  // base/secret.txt sits next to the served root, as a traversal target.
  base = mkdtempSync(path.join(tmpdir(), 'sl-static-'));
  const root = path.join(base, 'web');
  mkdirSync(path.join(root, 'assets'), { recursive: true });
  writeFileSync(path.join(root, 'index.html'), '<h1>shell</h1>');
  writeFileSync(path.join(root, 'assets', 'app.css'), 'body{}');
  writeFileSync(path.join(base, 'secret.txt'), 'TOP-SECRET');

  app = Fastify();
  app.get('/api/ping', async () => ({ pong: true }));
  await registerStatic(app, root);
  await app.ready();
});

after(async () => {
  await app.close();
  rmSync(base, { recursive: true, force: true });
});

test('the root serves index.html without caching', async () => {
  const res = await app.inject({ url: '/' });
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers['content-type']), /text\/html/);
  assert.equal(res.headers['cache-control'], 'no-cache');
  assert.equal(res.body, '<h1>shell</h1>');
});

test('assets are served with their MIME type and always revalidate', async () => {
  const res = await app.inject({ url: '/assets/app.css?v=1' });
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers['content-type']), /text\/css/);
  // A cached script must not outlive an upgrade (new page + old i18n.js).
  assert.equal(res.headers['cache-control'], 'no-cache');
  assert.ok(res.headers['last-modified']);
});

test('an unchanged asset answers 304 to If-Modified-Since', async () => {
  const first = await app.inject({ url: '/assets/app.css' });
  const lm = String(first.headers['last-modified']);
  const again = await app.inject({ url: '/assets/app.css', headers: { 'if-modified-since': lm } });
  assert.equal(again.statusCode, 304);
  assert.equal(again.body, '');
  const old = await app.inject({
    url: '/assets/app.css',
    headers: { 'if-modified-since': new Date(0).toUTCString() },
  });
  assert.equal(old.statusCode, 200);
});

test('unknown extension-less paths fall back to the SPA shell', async () => {
  const res = await app.inject({ url: '/settings/devices' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, '<h1>shell</h1>');
});

test('a missing asset is a real 404', async () => {
  const res = await app.inject({ url: '/assets/missing.js' });
  assert.equal(res.statusCode, 404);
});

test('an unknown API path is a 404, not the SPA shell', async () => {
  for (const url of ['/api/export?type=metrics', '/api/no/such/route', '/api']) {
    const res = await app.inject({ url });
    assert.equal(res.statusCode, 404, url);
    assert.notEqual(res.body, '<h1>shell</h1>', url);
  }
  // Paths that merely start with "api" are still client-side routes.
  const page = await app.inject({ url: '/apiary' });
  assert.equal(page.body, '<h1>shell</h1>');
});

test('API routes keep precedence over the wildcard', async () => {
  const res = await app.inject({ url: '/api/ping' });
  assert.deepEqual(res.json(), { pong: true });
});

test('path traversal never escapes the web root', async () => {
  for (const url of [
    '/../secret.txt',
    '/%2e%2e/secret.txt',
    '/..%2fsecret.txt',
    '/assets/..%2f..%2fsecret.txt',
    '/..%5csecret.txt',
  ]) {
    const res = await app.inject({ url });
    assert.notEqual(res.statusCode, 200, url);
    assert.equal(res.body.includes('TOP-SECRET'), false, url);
  }
});
