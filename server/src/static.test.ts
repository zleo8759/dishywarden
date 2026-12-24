// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerStatic } from './static.js';

let app: FastifyInstance;
let base: string;

const BIG_JS = 'const a = 1;\n'.repeat(500);
const PAGE =
  '<link rel="stylesheet" href="assets/font.css" /><script src="assets/app.js"></script>' +
  '<script src="assets/gone.js"></script><a href="https://example.com/assets/app.js">x</a>';

before(async () => {
  // base/secret.txt sits next to the served root, as a traversal target.
  base = mkdtempSync(path.join(tmpdir(), 'sl-static-'));
  const root = path.join(base, 'web');
  mkdirSync(path.join(root, 'assets'), { recursive: true });
  writeFileSync(path.join(root, 'index.html'), '<h1>shell</h1>');
  writeFileSync(path.join(root, 'assets', 'app.css'), 'body{}');
  writeFileSync(path.join(root, 'assets', 'app.js'), BIG_JS);
  writeFileSync(path.join(root, 'assets', 'icon.woff2'), 'x'.repeat(5000));
  writeFileSync(path.join(root, 'assets', 'font.css'), '@font-face{src:url(icon.woff2)}');
  writeFileSync(path.join(root, 'login.html'), PAGE);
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

test('an asset without its version, or with a wrong one, always revalidates', async () => {
  for (const url of ['/assets/app.js', '/assets/app.js?v=1', '/assets/app.js?v=']) {
    const res = await app.inject({ url });
    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers['content-type']), /text\/javascript/);
    // A cached script must not outlive an upgrade (new page + old i18n.js).
    assert.equal(res.headers['cache-control'], 'no-cache');
    assert.ok(res.headers['last-modified']);
  }
});

test('a page refers to its assets by version, and those are cached for good', async () => {
  const page = await app.inject({ url: '/login.html' });
  assert.equal(page.headers['cache-control'], 'no-cache');
  const js = /src="(assets\/app\.js\?v=[0-9a-f]{16})"/.exec(page.body)?.[1];
  const css = /href="(assets\/font\.css\?v=[0-9a-f]{16})"/.exec(page.body)?.[1];
  assert.ok(js && css, page.body);
  // Files that are not there and other sites' addresses stay as they are.
  assert.ok(page.body.includes('src="assets/gone.js"'));
  assert.ok(page.body.includes('href="https://example.com/assets/app.js"'));
  const sheet = await app.inject({ url: `/${css}` });
  const font = /url\((icon\.woff2\?v=[0-9a-f]{16})\)/.exec(sheet.body)?.[1];
  assert.ok(font, sheet.body);
  for (const url of [`/${js}`, `/${css}`, `/assets/${font}`]) {
    const res = await app.inject({ url });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['cache-control'], 'public, max-age=31536000, immutable', url);
  }
});

test('a changed asset changes the page, even when the page file did not', async () => {
  const file = path.join(base, 'web', 'assets', 'app.js');
  const first = await app.inject({ url: '/login.html' });
  const headers = { 'if-none-match': String(first.headers.etag) };
  assert.equal((await app.inject({ url: '/login.html', headers })).statusCode, 304);
  const old = /assets\/app\.js\?v=[0-9a-f]+/.exec(first.body)![0];
  try {
    writeFileSync(file, 'const a = 2;');
    const next = await app.inject({ url: '/login.html', headers });
    assert.equal(next.statusCode, 200);
    assert.equal(next.body.includes(old), false);
    // The old address gets the new content, but must not keep it.
    const stale = await app.inject({ url: `/${old}` });
    assert.equal(stale.body, 'const a = 2;');
    assert.equal(stale.headers['cache-control'], 'no-cache');
  } finally {
    writeFileSync(file, BIG_JS);
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
  }
});

test('a page is not answered 304 by date alone', async () => {
  const headers = { 'if-modified-since': new Date(Date.now() + 60_000).toUTCString() };
  const res = await app.inject({ url: '/login.html', headers });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['last-modified'], undefined);
});

test('text is compressed for clients that accept gzip', async () => {
  const get = (url: string, encoding?: string) =>
    app.inject({ url, headers: encoding === undefined ? {} : { 'accept-encoding': encoding } });
  for (const encoding of ['gzip, deflate, br, zstd', 'br;q=1, gzip;q=0.5', '*']) {
    const res = await get('/assets/app.js', encoding);
    assert.equal(res.headers['content-encoding'], 'gzip', encoding);
    assert.equal(res.headers.vary, 'Accept-Encoding');
    assert.equal(Number(res.headers['content-length']), res.rawPayload.length);
    assert.ok(res.rawPayload.length < BIG_JS.length / 10);
    assert.equal(gunzipSync(res.rawPayload).toString(), BIG_JS);
  }
  for (const encoding of [undefined, 'br', 'gzip;q=0', '*, gzip;q=0']) {
    const res = await get('/assets/app.js', encoding);
    assert.equal(res.headers['content-encoding'], undefined, String(encoding));
    assert.equal(res.headers.vary, 'Accept-Encoding');
    assert.equal(res.body, BIG_JS);
  }
  // Small files and compressed formats go out as they are.
  for (const url of ['/assets/app.css', '/assets/icon.woff2']) {
    assert.equal((await get(url, 'gzip')).headers['content-encoding'], undefined, url);
  }
});

test('an unchanged asset answers 304 to If-Modified-Since', async () => {
  const first = await app.inject({ url: '/assets/app.js' });
  const lm = String(first.headers['last-modified']);
  const again = await app.inject({ url: '/assets/app.js', headers: { 'if-modified-since': lm } });
  assert.equal(again.statusCode, 304);
  assert.equal(again.body, '');
  const old = await app.inject({
    url: '/assets/app.js',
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
