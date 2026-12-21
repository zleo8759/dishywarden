// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The login flow end to end through Fastify (remote-access design §5): the
// administrator account, binding the authenticator, password + code login,
// sessions, step-up, the lockout and the per-address limit. A trusted proxy on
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
const { base32Decode, totpAt } = await import('../auth/totp.js');
const remoteAuth = await import('../auth/remote-auth.js');
const dao = await import('../db/dao.js');

after(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => remoteAuth.resetAuthMemory());

const PASSWORD = 'a long enough password';

async function buildApp() {
  const proxy = trustedProxyCheck(parseNetworks('127.0.0.1'));
  const app = Fastify({ trustProxy: (addr: string) => proxy(addr) });
  installAccessControl(app, {
    creds: { mode: () => false, token: () => null },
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

/** Create the account and bind an authenticator; returns the secret. */
async function setUp(app: App): Promise<{ secret: Buffer; recovery: string[] }> {
  const acct = await from(app, LOCAL, 'PUT', '/api/auth/account', {
    username: 'admin',
    password: PASSWORD,
  });
  assert.equal(acct.statusCode, 200, acct.body);
  const enroll = await from(app, LOCAL, 'POST', '/api/auth/totp/enroll');
  assert.equal(enroll.statusCode, 200);
  const { secret, uri } = enroll.json().data;
  assert.ok(uri.startsWith('otpauth://totp/'));
  const key = base32Decode(secret);
  const confirm = await from(app, LOCAL, 'POST', '/api/auth/totp/confirm', {
    code: totpAt(key, Date.now()),
  });
  assert.equal(confirm.statusCode, 200, confirm.body);
  const recovery = confirm.json().data.recoveryCodes;
  assert.equal(recovery.length, 10);
  return { secret: key, recovery };
}

/**
 * A code the server will take now. Each time step works once (replay guard),
 * and a test may need several codes within one step, so forget the last step
 * first. The replay test below checks the guard itself.
 */
function freshCode(secret: Buffer): string {
  getDb().prepare('UPDATE auth_user SET totp_last_step = NULL').run();
  return totpAt(secret, Date.now());
}

async function login(app: App, ip: string, code: string, remember = false) {
  const p = await from(app, ip, 'POST', '/api/auth/login', {
    username: 'admin',
    password: PASSWORD,
  });
  assert.equal(p.statusCode, 200, p.body);
  return from(app, ip, 'POST', '/api/auth/login/totp', {
    challenge: p.json().data.challenge,
    code,
    remember,
  });
}

function cookieOf(res: { headers: Record<string, unknown> }): string {
  const set = String(res.headers['set-cookie'] ?? '');
  return set.split(';')[0]!;
}

test('account and authenticator setup is this computer only', async () => {
  const app = await buildApp();
  for (const ip of [LAN, nextOutside()]) {
    const r = await from(app, ip, 'PUT', '/api/auth/account', {
      username: 'x',
      password: PASSWORD,
    });
    assert.equal(r.statusCode, 403, ip);
    assert.equal((await from(app, ip, 'POST', '/api/auth/totp/enroll')).statusCode, 403);
  }
  const short = await from(app, LOCAL, 'PUT', '/api/auth/account', {
    username: 'admin',
    password: 'short',
  });
  assert.equal(short.json().error, 'auth.passwordTooShort');
  const badName = await from(app, LOCAL, 'PUT', '/api/auth/account', {
    username: ' admin',
    password: PASSWORD,
  });
  assert.equal(badName.json().error, 'auth.badUsername');
  await app.close();
});

test('state: who must log in', async () => {
  const app = await buildApp();
  await setUp(app);
  const local = (await from(app, LOCAL, 'GET', '/api/auth/state')).json().data;
  assert.equal(local.zone, 'local');
  assert.equal(local.loginRequired, false);
  assert.equal(local.username, 'admin');
  const remote = (await from(app, nextOutside(), 'GET', '/api/auth/state')).json().data;
  assert.equal(remote.zone, 'remote');
  assert.equal(remote.loginRequired, true);
  assert.equal(remote.enrolled, true);
  assert.equal(remote.username, null, 'no username before signing in');
  await app.close();
});

test('login from outside: password, code, session cookie, read, step-up for changes', async () => {
  const app = await buildApp();
  const { secret } = await setUp(app);
  const ip = nextOutside();
  assert.equal((await from(app, ip, 'GET', '/api/data')).statusCode, 401);

  const res = await login(app, ip, freshCode(secret));
  assert.equal(res.statusCode, 200, res.body);
  const set = String(res.headers['set-cookie']);
  assert.match(set, /^dw_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Secure$/);
  const cookie = cookieOf(res);

  assert.equal((await from(app, ip, 'GET', '/api/data', undefined, { cookie })).statusCode, 200);
  // Logging in counts as the step-up.
  assert.equal(
    (await from(app, ip, 'PUT', '/api/setting', {}, { cookie })).statusCode,
    200,
    'admin right after login',
  );
  // Ten minutes later a change needs a fresh code.
  const s = dao.listAuthSessions()[0]!;
  dao.stepUpAuthSession(s.id_hash, Date.now() - 11 * 60_000);
  const stale = await from(app, ip, 'PUT', '/api/setting', {}, { cookie });
  assert.equal(stale.statusCode, 401);
  assert.equal(stale.json().error, 'auth.stepUpRequired');
  const up = await from(
    app,
    ip,
    'POST',
    '/api/auth/step-up',
    { code: freshCode(secret) },
    { cookie },
  );
  assert.equal(up.statusCode, 200, up.body);
  assert.equal((await from(app, ip, 'PUT', '/api/setting', {}, { cookie })).statusCode, 200);

  // The session list and log are admin reads.
  const list = await from(app, ip, 'GET', '/api/auth/sessions', undefined, { cookie });
  assert.equal(list.json().data.length, 1);
  assert.equal(list.json().data[0].current, true);
  const log = (await from(app, LOCAL, 'GET', '/api/auth/log')).json().data;
  assert.ok(
    log.some((e: { event: string; zone: string }) => e.event === 'login' && e.zone === 'remote'),
  );

  // Logging out ends it.
  const out = await from(app, ip, 'POST', '/api/auth/logout', {}, { cookie });
  assert.match(String(out.headers['set-cookie']), /Max-Age=0/);
  assert.equal((await from(app, ip, 'GET', '/api/data', undefined, { cookie })).statusCode, 401);
  await app.close();
});

test('a used code cannot be used again (replay)', async () => {
  const app = await buildApp();
  const { secret } = await setUp(app);
  const ip = nextOutside();
  const code = freshCode(secret);
  assert.equal((await login(app, ip, code)).statusCode, 200);
  const again = await login(app, ip, code);
  assert.equal(again.statusCode, 401);
  assert.equal(again.json().error, 'auth.invalidCredentials');
  await app.close();
});

test('wrong password and wrong user answer the same', async () => {
  const app = await buildApp();
  await setUp(app);
  const ip = nextOutside();
  const a = await from(app, ip, 'POST', '/api/auth/login', { username: 'admin', password: 'nope' });
  const b = await from(app, ip, 'POST', '/api/auth/login', {
    username: 'root',
    password: PASSWORD,
  });
  assert.equal(a.statusCode, 401);
  assert.deepEqual(a.json(), b.json());
  assert.equal(a.json().error, 'auth.invalidCredentials');
  await app.close();
});

test('plain HTTP from outside is refused before any secret is checked', async () => {
  const app = await buildApp();
  await setUp(app);
  const r = await from(
    app,
    nextOutside(),
    'POST',
    '/api/auth/login',
    { username: 'admin', password: PASSWORD },
    { proto: 'http' },
  );
  assert.equal(r.statusCode, 403);
  assert.equal(r.json().error, 'auth.httpsRequired');
  await app.close();
});

test('a recovery code works once', async () => {
  const app = await buildApp();
  const { recovery } = await setUp(app);
  const ip = nextOutside();
  const r = await login(app, ip, recovery[0]!.toUpperCase());
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().data.usedRecoveryCode, true);
  assert.equal((await login(app, ip, recovery[0]!)).statusCode, 401);
  assert.equal(
    (await from(app, LOCAL, 'GET', '/api/auth/account')).json().data.recoveryCodesLeft,
    9,
  );
  await app.close();
});

test('per-address limit: 5 failures a minute', async () => {
  const app = await buildApp();
  await setUp(app);
  const ip = nextOutside();
  for (let i = 0; i < 5; i++) {
    const r = await from(app, ip, 'POST', '/api/auth/login', { username: 'admin', password: 'x' });
    assert.equal(r.statusCode, 401);
  }
  const limited = await from(app, ip, 'POST', '/api/auth/login', {
    username: 'admin',
    password: PASSWORD,
  });
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.json().error, 'auth.rateLimited');
  // Another address is not affected.
  const other = await from(app, nextOutside(), 'POST', '/api/auth/login', {
    username: 'admin',
    password: PASSWORD,
  });
  assert.equal(other.statusCode, 200);
  await app.close();
});

test('lockout: 10 failures from outside lock remote logins only', async () => {
  const app = await buildApp();
  const { secret } = await setUp(app);
  // Spread over addresses so the per-address limit is not what stops them.
  for (let i = 0; i < 10; i++) {
    const r = await from(app, nextOutside(), 'POST', '/api/auth/login', {
      username: 'admin',
      password: 'wrong',
    });
    assert.equal(r.statusCode, 401);
  }
  const locked = await from(app, nextOutside(), 'POST', '/api/auth/login', {
    username: 'admin',
    password: PASSWORD,
  });
  assert.equal(locked.statusCode, 429);
  assert.equal(locked.json().error, 'auth.locked');
  // An alert was raised for it.
  const alert = getDb()
    .prepare("SELECT type, severity FROM alert_event WHERE type = 'remote_login_failed_burst'")
    .get() as { type: string; severity: string } | undefined;
  assert.equal(alert?.severity, 'warning');
  // The LAN still gets in, and a success there clears the lock.
  assert.equal((await login(app, LAN, freshCode(secret))).statusCode, 200);
  const u = dao.getAuthUser()!;
  assert.equal(u.locked_until, null);
  assert.equal(u.failed_count, 0);
  await app.close();
});

test('changing the password or binding again signs everyone out', async () => {
  const app = await buildApp();
  const { secret } = await setUp(app);
  const ip = nextOutside();
  const cookie = cookieOf(await login(app, ip, freshCode(secret)));
  assert.equal((await from(app, ip, 'GET', '/api/data', undefined, { cookie })).statusCode, 200);
  await from(app, LOCAL, 'PUT', '/api/auth/account', { username: 'admin', password: PASSWORD });
  assert.equal((await from(app, ip, 'GET', '/api/data', undefined, { cookie })).statusCode, 401);
  await app.close();
});

test('session limits: idle 30 min, at most 12 h; remembered: idle 2 days, at most 7 days', async () => {
  const app = await buildApp();
  const { secret } = await setUp(app);
  const ip = nextOutside();
  const plain = cookieOf(await login(app, ip, freshCode(secret)));
  const id = plain.split('=')[1]!;
  const t0 = Date.now();
  assert.ok(remoteAuth.sessionFor(id, { now: t0 + 29 * 60_000, touch: false }));
  assert.equal(remoteAuth.sessionFor(id, { now: t0 + 31 * 60_000 }), null);

  const res = await login(app, ip, freshCode(secret), true);
  assert.match(String(res.headers['set-cookie']), /Max-Age=604800/);
  const kept = cookieOf(res).split('=')[1]!;
  assert.ok(remoteAuth.sessionFor(kept, { now: t0 + 47 * 3_600_000, touch: false }));
  assert.equal(remoteAuth.sessionFor(kept, { now: t0 + 49 * 3_600_000, touch: false }), null);
  await app.close();
});

test('revoking a session from the list ends it', async () => {
  const app = await buildApp();
  const { secret } = await setUp(app);
  const ip = nextOutside();
  const cookie = cookieOf(await login(app, ip, freshCode(secret)));
  const list = (await from(app, LOCAL, 'GET', '/api/auth/sessions')).json().data;
  const del = await from(app, LOCAL, 'DELETE', `/api/auth/sessions/${list[0].id}`);
  assert.equal(del.json().data.removed, 1);
  assert.equal((await from(app, ip, 'GET', '/api/data', undefined, { cookie })).statusCode, 401);
  await app.close();
});
