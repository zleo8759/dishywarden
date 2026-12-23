// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Remote login end to end through Fastify: the API token, sessions, the limits,
// and moving an install with the former administrator account over. A trusted
// proxy on
// 127.0.0.1 stands in for the outside world: X-Forwarded-For names the caller
// and X-Forwarded-Proto says whether it came over HTTPS.

const dir = mkdtempSync(join(tmpdir(), 'auth-routes-'));
process.env.HOME = dir; // secret.key goes to ~/.config/sl-monitor
process.env.DB_PATH = join(dir, 'test.db');

const Fastify = (await import('fastify')).default;
const { installAccessControl } = await import('../auth/access.js');
const { parseNetworks, trustedProxyCheck } = await import('../auth/zone.js');
const { registerAuthRoutes } = await import('./auth-routes.js');
const { closeDb, getDb } = await import('../db/connection.js');
const remoteAuth = await import('../auth/remote-auth.js');
const { prepareRemoteLogin } = await import('../auth/agent-access.js');
const dao = await import('../db/dao.js');

after(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => remoteAuth.resetAuthMemory());

const TOKEN = 'sl1.the-api-token-of-this-server';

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
  app.get('/api/data', { config: { access: 'read' } }, async () => ({ data: 'data' }));
  app.put('/api/setting', { config: { access: 'admin' } }, async () => ({ data: 'saved' }));
  await app.ready();
  return app;
}

type App = Awaited<ReturnType<typeof buildApp>>;

/** A request as seen from `ip`: this computer, the LAN, or outside over HTTPS/HTTP. */
function from(
  app: App,
  ip: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  body?: object,
  opts: { cookie?: string; proto?: 'https' | 'http' } = {},
) {
  const headers: Record<string, string> = {};
  let remoteAddress = ip;
  if (ip !== '127.0.0.2') {
    // Through the trusted proxy on 127.0.0.1.
    remoteAddress = '127.0.0.1';
    headers['x-forwarded-for'] = ip;
    headers['x-forwarded-proto'] = opts.proto ?? 'https';
  }
  if (opts.cookie) headers.cookie = opts.cookie;
  return app.inject({ method, url, remoteAddress, headers, ...(body ? { payload: body } : {}) });
}

const LOCAL = '127.0.0.2';
const LAN = '192.168.1.50';
let outside = 0;
/** A fresh outside address per test, so the per-address limit does not carry over. */
const nextOutside = () => `203.0.113.${++outside}`;

/** Remote login on, with a known token and nobody signed in. */
function setUp(): void {
  dao.setAgentToken(TOKEN);
  dao.setRemoteLogin(true);
  remoteAuth.revokeAll();
}

const login = (app: App, ip: string, token: unknown, remember = false) =>
  from(app, ip, 'POST', '/api/auth/login', { token, remember });
const cookieOf = (res: Awaited<ReturnType<typeof login>>) =>
  String(res.headers['set-cookie']).split(';')[0]!;

test('state: who must sign in, and whether they can', async () => {
  const app = await buildApp();
  setUp();
  const state = async (ip: string) => (await from(app, ip, 'GET', '/api/auth/state')).json().data;
  assert.deepEqual(
    [(await state(LOCAL)).zone, (await state(LOCAL)).loginRequired],
    ['local', false],
  );
  const out = await state(nextOutside());
  assert.deepEqual([out.zone, out.loginRequired, out.enabled], ['remote', true, true]);
  dao.setRemoteLogin(false);
  assert.equal((await state(nextOutside())).enabled, false);
  // Off means off for the LAN too.
  assert.deepEqual([(await state(LAN)).loginRequired, (await state(LAN)).enabled], [true, false]);
  for (const ip of [LAN, nextOutside()]) {
    const r = await login(app, ip, TOKEN);
    assert.deepEqual([r.statusCode, r.json().error], [403, 'auth.remoteOff']);
  }
  dao.setRemoteLogin(true);
  const lan = await login(app, LAN, TOKEN);
  assert.equal(lan.statusCode, 200);
  const cookie = cookieOf(lan);
  const read = async () =>
    (await from(app, LAN, 'GET', '/api/data', undefined, { cookie })).statusCode;
  assert.equal(await read(), 200);
  dao.setRemoteLogin(false);
  assert.equal(await read(), 401, 'a signed-in LAN browser is shut out');
  await app.close();
});

test('signing in from outside with the token: read only, listed, signed out', async () => {
  const app = await buildApp();
  setUp();
  const ip = nextOutside();
  assert.equal((await from(app, ip, 'GET', '/api/data')).statusCode, 401);
  const res = await login(app, ip, ` ${TOKEN}\n`);
  assert.equal(res.statusCode, 200, res.body);
  assert.match(
    String(res.headers['set-cookie']),
    /^dw_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Secure$/,
  );
  const cookie = cookieOf(res);
  assert.equal((await from(app, ip, 'GET', '/api/data', undefined, { cookie })).statusCode, 200);
  assert.equal((await from(app, ip, 'PUT', '/api/setting', {}, { cookie })).statusCode, 403);
  assert.equal((await from(app, LOCAL, 'PUT', '/api/setting', {})).statusCode, 200);

  const list = await from(app, LOCAL, 'GET', '/api/auth/sessions');
  assert.equal(list.json().data.length, 1);
  assert.equal(list.json().data[0].ip, ip);
  const log = await from(app, LOCAL, 'GET', '/api/auth/log');
  assert.ok(
    log
      .json()
      .data.some(
        (e: { event: string; zone: string }) => e.event === 'login' && e.zone === 'remote',
      ),
  );
  assert.ok(!log.body.includes(TOKEN), 'the token is never logged');
  // The settings page asks for sign-ins only; the limit counts those.
  remoteAuth.audit('remote_on', null);
  const only = await from(app, LOCAL, 'GET', '/api/auth/log?limit=1&event=login');
  assert.deepEqual(
    only.json().data.map((e: { event: string }) => e.event),
    ['login'],
  );

  const out = await from(app, ip, 'POST', '/api/auth/logout', {}, { cookie });
  assert.match(String(out.headers['set-cookie']), /Max-Age=0/);
  assert.equal((await from(app, ip, 'GET', '/api/data', undefined, { cookie })).statusCode, 401);
  await app.close();
});

test('refused: a wrong or missing token, plain HTTP from outside, no token stored', async () => {
  const app = await buildApp();
  setUp();
  for (const bad of ['wrong', '', null, undefined, TOKEN + 'x', [TOKEN]]) {
    const r = await login(app, nextOutside(), bad);
    assert.equal(r.statusCode, 401, String(bad));
    assert.equal(r.json().error, 'auth.invalidToken');
  }
  const plain = await from(
    app,
    nextOutside(),
    'POST',
    '/api/auth/login',
    { token: TOKEN },
    { proto: 'http' },
  );
  assert.equal(plain.statusCode, 403);
  assert.equal(plain.json().error, 'auth.httpsRequired');
  getDb().prepare("DELETE FROM app_config WHERE key = 'agent_token'").run();
  assert.equal((await login(app, nextOutside(), '')).statusCode, 401);
  await app.close();
});

test('per-address limit, and one alert for a series of failures from outside', async () => {
  const app = await buildApp();
  setUp();
  getDb().prepare('DELETE FROM alert_event').run();
  const ip = nextOutside();
  for (let i = 0; i < 5; i++) assert.equal((await login(app, ip, 'x')).statusCode, 401);
  const limited = await login(app, ip, TOKEN);
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.json().error, 'auth.rateLimited');
  for (let i = 0; i < 5; i++) await login(app, nextOutside(), 'x');
  const alerts = getDb()
    .prepare("SELECT severity FROM alert_event WHERE type = 'remote_login_failed_burst'")
    .all() as { severity: string }[];
  assert.deepEqual(
    alerts.map((a) => a.severity),
    ['warning'],
  );
  // Nobody is locked out by a stranger's attempts.
  assert.equal((await login(app, nextOutside(), TOKEN)).statusCode, 200);
  await app.close();
});

test('switching remote login off shuts out a signed-in browser; on again lets it back', async () => {
  const app = await buildApp();
  setUp();
  const ip = nextOutside();
  const cookie = cookieOf(await login(app, ip, TOKEN));
  const read = async () =>
    (await from(app, ip, 'GET', '/api/data', undefined, { cookie })).statusCode;
  assert.equal(await read(), 200);
  dao.setRemoteLogin(false);
  assert.equal(await read(), 401);
  dao.setRemoteLogin(true);
  assert.equal(await read(), 200);
  await app.close();
});

test('session limits: idle 30 min, at most 12 h; remembered: idle 2 days, at most 7 days', async () => {
  const app = await buildApp();
  setUp();
  const ip = nextOutside();
  const id = cookieOf(await login(app, ip, TOKEN)).split('=')[1]!;
  const t0 = Date.now();
  assert.ok(remoteAuth.sessionFor(id, { now: t0 + 29 * 60_000, touch: false }));
  assert.equal(remoteAuth.sessionFor(id, { now: t0 + 31 * 60_000 }), null);
  const res = await login(app, ip, TOKEN, true);
  assert.match(String(res.headers['set-cookie']), /Max-Age=604800/);
  const kept = cookieOf(res).split('=')[1]!;
  assert.ok(remoteAuth.sessionFor(kept, { now: t0 + 47 * 3_600_000, touch: false }));
  assert.equal(remoteAuth.sessionFor(kept, { now: t0 + 49 * 3_600_000, touch: false }), null);
  await app.close();
});

test('signing out one client from the list, then all', async () => {
  const app = await buildApp();
  setUp();
  const ip = nextOutside();
  const a = cookieOf(await login(app, ip, TOKEN));
  const list = (await from(app, LOCAL, 'GET', '/api/auth/sessions')).json().data;
  const del = await from(app, LOCAL, 'DELETE', `/api/auth/sessions/${list[0].id}`);
  assert.equal(del.json().data.removed, 1);
  assert.equal((await from(app, ip, 'GET', '/api/data', undefined, { cookie: a })).statusCode, 401);
  const b = cookieOf(await login(app, ip, TOKEN));
  await from(app, LOCAL, 'DELETE', '/api/auth/sessions');
  assert.equal((await from(app, ip, 'GET', '/api/data', undefined, { cookie: b })).statusCode, 401);
  await app.close();
});

test('an install with the former administrator account keeps remote login, with a token', () => {
  const forget = () =>
    getDb().prepare("DELETE FROM app_config WHERE key IN ('remote_login', 'agent_token')").run();
  forget();
  prepareRemoteLogin();
  assert.equal(dao.getRemoteLogin(), false);
  assert.match(dao.getAgentToken() ?? '', /^sl1\./, 'there is always a token');
  forget();
  getDb()
    .prepare(
      `INSERT INTO auth_user (id, username, pw_hash, totp_secret_enc, created_at, updated_at)
       VALUES (1, 'admin', 'x', 'sealed', 1, 1)`,
    )
    .run();
  prepareRemoteLogin();
  assert.equal(dao.getRemoteLogin(), true);
  const token = dao.getAgentToken();
  assert.match(token ?? '', /^sl1\./);
  // The former agent mode too: its clients already used the token.
  getDb().prepare('DELETE FROM auth_user').run();
  getDb().prepare("DELETE FROM app_config WHERE key = 'remote_login'").run();
  dao.setConfig('agent_mode', 'true');
  prepareRemoteLogin();
  assert.equal(dao.getRemoteLogin(), true);
  assert.equal(dao.getAgentToken(), token);
  // Once only: switched off by the user, it stays off.
  dao.setRemoteLogin(false);
  prepareRemoteLogin();
  assert.equal(dao.getRemoteLogin(), false);
  assert.equal(dao.getAgentToken(), token);
});
