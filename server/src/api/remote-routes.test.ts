// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Pairing a client with the API token, and the key it gets, through
// Fastify. As in auth-routes.test.ts, a trusted proxy on 127.0.0.1 stands in
// for the outside world.

const dir = mkdtempSync(join(tmpdir(), 'remote-routes-'));
process.env.HOME = dir;
process.env.DB_PATH = join(dir, 'test.db');

const Fastify = (await import('fastify')).default;
const { installAccessControl } = await import('../auth/access.js');
const { parseNetworks, trustedProxyCheck } = await import('../auth/zone.js');
const { registerAuthRoutes } = await import('./auth-routes.js');
const { registerRemoteRoutes } = await import('./remote-routes.js');
const { closeDb, getDb } = await import('../db/connection.js');
const { parseKeyToken } = await import('../auth/api-keys.js');
const dao = await import('../db/dao.js');
const remoteAuth = await import('../auth/remote-auth.js');

after(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => remoteAuth.resetAuthMemory());

const TOKEN = 'sl1.the-api-token-of-this-server';
const LOCAL = '127.0.0.2';
const LAN = '192.168.1.50';
let outside = 0;
const nextOutside = () => `198.51.100.${++outside}`;

async function buildApp() {
  const proxy = trustedProxyCheck(parseNetworks('127.0.0.1'));
  const app = Fastify({ trustProxy: (addr: string) => proxy(addr) });
  installAccessControl(app, {
    creds: {
      token: dao.getAgentToken,
      remote: () => dao.getRemoteLogin() === true,
    },
    extraLan: parseNetworks(''),
    isTrustedProxy: proxy,
    onUndeclared: () => {},
  });
  registerAuthRoutes(app);
  registerRemoteRoutes(app);
  app.get('/api/data', { config: { access: 'read' } }, async () => ({ data: 'data' }));
  app.put('/api/setting', { config: { access: 'admin' } }, async () => ({ data: 'saved' }));
  await app.ready();
  return app;
}
type App = Awaited<ReturnType<typeof buildApp>>;

function from(
  app: App,
  ip: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  body?: object,
  opts: { key?: string; proto?: 'https' | 'http' } = {},
) {
  const headers: Record<string, string> = {};
  let remoteAddress = ip;
  if (ip !== LOCAL) {
    remoteAddress = '127.0.0.1';
    headers['x-forwarded-for'] = ip;
    headers['x-forwarded-proto'] = opts.proto ?? 'https';
  }
  if (opts.key) headers.authorization = `Bearer ${opts.key}`;
  return app.inject({ method, url, remoteAddress, headers, ...(body ? { payload: body } : {}) });
}

let app: App;

async function setUp(): Promise<void> {
  app = await buildApp();
  dao.setAgentToken(TOKEN);
  dao.setRemoteLogin(true);
}

async function pair(ip: string, scopes: string[], extra: object = {}) {
  return from(app, ip, 'POST', '/api/remote/pair', {
    token: TOKEN,
    clientName: 'Office',
    scopes,
    ...extra,
  });
}

test('pairing from outside gives a key that only reads', async () => {
  await setUp();
  const ip = nextOutside();
  const bad = await from(app, ip, 'POST', '/api/remote/pair', {
    token: 'wrong',
    clientName: 'Office',
  });
  assert.equal(bad.statusCode, 401);
  assert.equal(bad.json().error, 'auth.invalidToken');
  // Plain HTTP from outside is refused before anything is checked.
  const plain = await from(app, nextOutside(), 'POST', '/api/remote/pair', {}, { proto: 'http' });
  assert.equal(plain.json().error, 'auth.httpsRequired');

  // Asking for more, as 0.11.0 does, gives no more.
  const r = await pair(ip, ['read', 'admin']);
  assert.equal(r.statusCode, 200, r.body);
  const { token, keyId, scopes, expiresAt } = r.json().data;
  assert.deepEqual(scopes, ['read']);
  assert.equal(parseKeyToken(token)?.keyId, keyId);
  assert.ok(Math.abs(expiresAt - (Date.now() + 365 * 86_400_000)) < 60_000);
  // Only the hash is stored.
  const row = getDb().prepare('SELECT * FROM auth_api_key WHERE key_id = ?').get(keyId) as {
    secret_hash: string;
  };
  assert.ok(!token.includes(row.secret_hash) && !JSON.stringify(row).includes(token.slice(21)));

  assert.equal(
    (await from(app, ip, 'GET', '/api/data', undefined, { key: token })).statusCode,
    200,
  );
  // It never changes settings, from outside or from the LAN.
  for (const where of [ip, LAN]) {
    const w = await from(app, where, 'PUT', '/api/setting', {}, { key: token });
    assert.equal(w.statusCode, 403, where);
    assert.equal(w.json().error, 'auth.loopbackOnly');
  }
  // A made-up key is refused with a reason, not treated as "no credentials".
  const fake = await from(app, ip, 'GET', '/api/data', undefined, {
    key: token.slice(0, -2) + 'AA',
  });
  assert.equal(fake.statusCode, 401);
  assert.equal(fake.json().error, 'auth.keyRevoked');
  await app.close();
});

test('a key works while remote login is on; "sign out all" ends it', async () => {
  await setUp();
  const ip = nextOutside();
  const { token, keyId } = (await pair(ip, ['read'])).json().data;
  const read = async () =>
    (await from(app, ip, 'GET', '/api/data', undefined, { key: token })).statusCode;
  assert.equal(await read(), 200);
  const state = (await from(app, ip, 'GET', '/api/auth/state', undefined, { key: token })).json()
    .data;
  assert.deepEqual(state.key, { id: keyId, scopes: ['read'] });
  dao.setRemoteLogin(false);
  assert.equal(await read(), 401);
  dao.setRemoteLogin(true);
  assert.equal(await read(), 200);
  await from(app, LOCAL, 'DELETE', '/api/auth/sessions');
  assert.equal(await read(), 401);
  await app.close();
});

test('revoking, unpairing and expiry end a key', async () => {
  await setUp();
  getDb().prepare('DELETE FROM auth_api_key').run();
  getDb().prepare('DELETE FROM auth_log').run();
  const ip = nextOutside();
  const a = (await pair(ip, ['read'])).json().data;
  const b = (await pair(ip, ['read'], { noExpiry: true })).json().data;
  const c = (await pair(ip, ['read'])).json().data;
  assert.equal(b.expiresAt, null);

  // The list, as this computer sees it.
  const list = (await from(app, LOCAL, 'GET', '/api/remote/keys')).json().data;
  assert.equal(list.length, 3);
  assert.ok(list.every((k: { name: string; live: boolean }) => k.name === 'Office' && k.live));
  assert.ok(!JSON.stringify(list).includes(a.token));

  // Revoked from the settings page: refused at once.
  assert.equal((await from(app, LOCAL, 'DELETE', `/api/remote/keys/${a.keyId}`)).statusCode, 200);
  assert.equal((await from(app, LOCAL, 'DELETE', `/api/remote/keys/${a.keyId}`)).statusCode, 404);
  const gone = await from(app, ip, 'GET', '/api/data', undefined, { key: a.token });
  assert.equal(gone.json().error, 'auth.keyRevoked');

  // A client gives its own key back.
  const un = await from(app, ip, 'POST', '/api/remote/unpair', {}, { key: b.token });
  assert.equal(un.json().data.revoked, true);
  assert.equal(
    (await from(app, ip, 'GET', '/api/data', undefined, { key: b.token })).statusCode,
    401,
  );

  // Past its expiry.
  getDb()
    .prepare('UPDATE auth_api_key SET expires_at = ? WHERE key_id = ?')
    .run(Date.now() - 1, c.keyId);
  assert.equal(
    (await from(app, ip, 'GET', '/api/data', undefined, { key: c.token })).statusCode,
    401,
  );

  const events = getDb()
    .prepare("SELECT event FROM auth_log WHERE event IN ('paired', 'key_revoked')")
    .all() as { event: string }[];
  assert.equal(events.filter((e) => e.event === 'paired').length, 3);
  assert.equal(events.filter((e) => e.event === 'key_revoked').length, 2);
  await app.close();
});

test('pairing counts toward the login limits', async () => {
  await setUp();
  const ip = nextOutside();
  for (let i = 0; i < 5; i++) {
    const r = await from(app, ip, 'POST', '/api/remote/pair', {
      token: 'wrong',
      clientName: 'x',
    });
    assert.equal(r.statusCode, 401);
  }
  const limited = await pair(ip, ['read']);
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.json().error, 'auth.rateLimited');
  const noName = await pair(nextOutside(), ['read'], { clientName: '' });
  assert.equal(noName.json().error, 'auth.badClientName');
  await app.close();
});
