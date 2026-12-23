// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {
  decideAccess,
  installAccessControl,
  zoneOfConnection,
  type AgentCredentials,
} from './access.js';
import { tokenMatches } from './remote-auth.js';
import { parseNetworks, trustedProxyCheck } from './zone.js';

const TOKEN = 'sl1.secret-token';
const on: AgentCredentials = { token: () => TOKEN, remote: () => true };
const off: AgentCredentials = { token: () => TOKEN, remote: () => false };

const noSession = {};
const withToken = (token?: string) => ({ token });
const session = { session: () => ({}) };

test('public routes are open to every zone', () => {
  for (const zone of ['local', 'lan', 'remote'] as const) {
    assert.ok(decideAccess('public', zone, noSession, on).ok, zone);
  }
});

test('local routes: this computer only; a token or session does not help', () => {
  assert.ok(decideAccess('local', 'local', noSession, on).ok);
  for (const zone of ['lan', 'remote'] as const) {
    for (const p of [withToken(TOKEN), session]) {
      const v = decideAccess('local', zone, p, on);
      assert.equal(v.ok, false);
      assert.equal(v.status, 403);
      assert.equal(v.error, 'auth.loopbackOnly');
    }
  }
});

test('everyone but this computer needs the token, a session or a key', () => {
  const key = { bearer: true, apiKey: () => ({ scopes: ['read' as const, 'admin' as const] }) };
  for (const level of ['read'] as const) {
    for (const creds of [on, off]) assert.ok(decideAccess(level, 'local', noSession, creds).ok);
    for (const zone of ['lan', 'remote'] as const) {
      for (const p of [withToken(TOKEN), session, key])
        assert.ok(decideAccess(level, zone, p, on).ok, `${level} ${zone}`);
      for (const sent of ['', 'wrong', TOKEN + 'x']) {
        const v = decideAccess(level, zone, withToken(sent), on);
        assert.equal(v.ok, false, `${zone} ${sent}`);
        assert.equal(v.error, sent ? 'auth.tokenRequired' : 'auth.loginRequired');
      }
      assert.deepEqual(decideAccess(level, zone, noSession, on), {
        ok: false,
        status: 401,
        error: 'auth.loginRequired',
      });
      // Remote login off: this computer only, whatever is presented.
      assert.equal(decideAccess(level, zone, withToken(TOKEN), off).ok, false, `${zone} off`);
      assert.equal(decideAccess(level, zone, session, off).error, 'auth.loginRequired');
      assert.equal(decideAccess(level, zone, key, off).error, 'auth.remoteOff');
    }
  }
});

test('changing settings: this computer only, whatever is presented', () => {
  // A key of 0.11.0 that was allowed to change settings, too.
  const key = { bearer: true, apiKey: () => ({ scopes: ['read', 'admin'] }) };
  assert.ok(decideAccess('admin', 'local', noSession, off).ok);
  for (const zone of ['lan', 'remote'] as const)
    for (const p of [noSession, withToken(TOKEN), session, key])
      assert.deepEqual(decideAccess('admin', zone, p, on), {
        ok: false,
        status: 403,
        error: 'auth.loopbackOnly',
      });
  // A bearer that no longer holds is refused with its reason.
  const gone = { bearer: true, apiKey: () => null };
  assert.equal(decideAccess('read', 'lan', gone, on).error, 'auth.keyRevoked');
});

test('without a stored token nobody gets in on a token', () => {
  const noToken: AgentCredentials = { token: () => null, remote: () => true };
  assert.equal(decideAccess('read', 'lan', withToken(''), noToken).ok, false);
  assert.equal(decideAccess('read', 'remote', withToken('null'), noToken).ok, false);
});

test('the session is looked up only when the zone needs it', () => {
  let lookups = 0;
  const counted = {
    session: () => {
      lookups++;
      return null;
    },
  };
  decideAccess('read', 'local', counted, on);
  decideAccess('local', 'remote', counted, on);
  assert.equal(lookups, 0);
  decideAccess('read', 'remote', counted, on);
  assert.equal(lookups, 1);
});

test('tokenMatches', () => {
  assert.ok(tokenMatches(TOKEN, TOKEN));
  assert.equal(tokenMatches(undefined, TOKEN), false);
  assert.equal(tokenMatches(TOKEN, null), false);
  assert.equal(tokenMatches('a', 'b'), false);
});

test('zoneOfConnection: a trusted proxy without X-Forwarded-For is remote', () => {
  const proxy = trustedProxyCheck(parseNetworks('127.0.0.1'));
  assert.equal(zoneOfConnection('127.0.0.1', undefined, proxy), 'remote');
  assert.equal(zoneOfConnection('127.0.0.1', '', proxy), 'remote');
  assert.equal(zoneOfConnection('127.0.0.1', '192.168.1.9', proxy), 'lan');
  assert.equal(zoneOfConnection('127.0.0.1', '8.8.8.8', proxy), 'remote');
  // Not a trusted proxy: its own address decides, the header is ignored.
  const none = trustedProxyCheck(parseNetworks(''));
  assert.equal(zoneOfConnection('127.0.0.1', '8.8.8.8', none), 'local');
  assert.equal(zoneOfConnection('8.8.8.8', '127.0.0.1', none), 'remote');
});

async function buildApp(creds: AgentCredentials) {
  const undeclared: string[] = [];
  const app = Fastify();
  installAccessControl(app, {
    creds,
    session: (req) => (/dw_session=good/.test(String(req.headers.cookie ?? '')) ? {} : null),
    extraLan: parseNetworks(''),
    isTrustedProxy: trustedProxyCheck(parseNetworks('')),
    onUndeclared: (m, u) => undeclared.push(`${m} ${u}`),
  });
  const order: string[] = [];
  app.get('/api/open', { config: { access: 'public' } }, async () => ({ data: 'open' }));
  app.get('/api/data', { config: { access: 'read' } }, async () => ({ data: 'data' }));
  app.post('/api/change', { config: { access: 'admin' } }, async () => ({ data: 'change' }));
  app.post('/api/admin', { config: { access: 'local' } }, async () => ({ data: 'admin' }));
  app.get('/api/forgot', async () => ({ data: 'forgot' }));
  app.get(
    '/api/chained',
    {
      config: { access: 'read' },
      preHandler: async () => {
        order.push('route preHandler');
      },
    },
    async () => ({ data: 'chained' }),
  );
  app.get('/page.html', async () => 'page');
  await app.ready();
  return { app, undeclared, order };
}

test('installAccessControl enforces declared levels per zone', async () => {
  const { app } = await buildApp(on);
  const call = (url: string, remoteAddress: string, method: 'GET' | 'POST' = 'GET') =>
    app.inject({ method, url, remoteAddress });

  assert.equal((await call('/api/open', '8.8.8.8')).statusCode, 200);
  assert.equal((await call('/api/data', '127.0.0.1')).statusCode, 200);
  assert.equal((await call('/api/data', '192.168.1.20')).statusCode, 401);
  const remote = await call('/api/data', '8.8.8.8');
  assert.equal(remote.statusCode, 401);
  assert.deepEqual(remote.json(), { data: null, error: 'auth.loginRequired' });
  assert.equal((await call('/api/change', '192.168.1.20', 'POST')).statusCode, 403);
  assert.equal((await call('/api/admin', '127.0.0.1', 'POST')).statusCode, 200);
  assert.equal((await call('/api/admin', '192.168.1.20', 'POST')).statusCode, 403);
  // Static files are not /api: no declaration needed, open as before.
  assert.equal((await call('/page.html', '8.8.8.8')).statusCode, 200);
  await app.close();
});

test('installAccessControl: a session from outside reads, never changes', async () => {
  const { app } = await buildApp(on);
  const as = (cookie: string, url: string, method: 'GET' | 'POST' = 'GET') =>
    app.inject({
      method,
      url,
      remoteAddress: '8.8.8.8',
      headers: { cookie: `other=1; ${cookie}` },
    });
  assert.equal((await as('dw_session=good', '/api/data')).statusCode, 200);
  assert.equal((await as('dw_session=good', '/api/change', 'POST')).statusCode, 403);
  assert.equal((await as('dw_session=good', '/api/admin', 'POST')).statusCode, 403);
  assert.equal((await as('dw_session=bad', '/api/data')).statusCode, 401);
  await app.close();
});

test('a /api route without a declaration is local-only and reported once', async () => {
  const { app, undeclared } = await buildApp(on);
  assert.deepEqual(undeclared, ['GET /api/forgot']);
  assert.equal(
    (await app.inject({ url: '/api/forgot', remoteAddress: '127.0.0.1' })).statusCode,
    200,
  );
  const lan = await app.inject({ url: '/api/forgot', remoteAddress: '192.168.1.20' });
  assert.equal(lan.statusCode, 403);
  // The automatic HEAD twin is guarded too.
  const head = await app.inject({ method: 'HEAD', url: '/api/forgot', remoteAddress: '10.0.0.2' });
  assert.equal(head.statusCode, 403);
  await app.close();
});

test('the token header admits, the route preHandler runs after the guard', async () => {
  const { app, order } = await buildApp(on);
  const denied = await app.inject({ url: '/api/chained', remoteAddress: '192.168.1.20' });
  assert.equal(denied.statusCode, 401);
  assert.deepEqual(order, [], 'route preHandler must not run for a refused request');
  const ok = await app.inject({
    url: '/api/chained',
    remoteAddress: '8.8.8.8',
    headers: { 'x-agent-token': TOKEN },
  });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(order, ['route preHandler']);
  await app.close();
});
