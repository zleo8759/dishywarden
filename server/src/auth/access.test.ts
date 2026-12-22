// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {
  decideAccess,
  installAccessControl,
  tokenMatches,
  zoneOfConnection,
  type AgentCredentials,
} from './access.js';
import { parseNetworks, trustedProxyCheck } from './zone.js';

const TOKEN = 'sl1.secret-token';
const agentOn: AgentCredentials = { mode: () => true, token: () => TOKEN };
const agentOff: AgentCredentials = { mode: () => false, token: () => TOKEN };

const noSession = {};
const withToken = (token?: string) => ({ token });
const session = (stepUpAt: number | null) => ({ session: () => ({ step_up_at: stepUpAt }) });
const NOW = 1_800_000_000_000;

test('public routes are open to every zone', () => {
  for (const zone of ['local', 'lan', 'remote'] as const) {
    assert.ok(decideAccess('public', zone, noSession, agentOn).ok, zone);
  }
});

test('local routes: this computer only; a token or session does not help', () => {
  assert.ok(decideAccess('local', 'local', noSession, agentOn).ok);
  for (const zone of ['lan', 'remote'] as const) {
    for (const p of [withToken(TOKEN), session(NOW)]) {
      const v = decideAccess('local', zone, p, agentOn, NOW);
      assert.equal(v.ok, false);
      assert.equal(v.status, 403);
      assert.equal(v.error, 'auth.loopbackOnly');
    }
  }
});

test('agent mode off: LAN reads and changes without logging in, outside needs a session', () => {
  for (const level of ['read', 'admin'] as const) {
    assert.ok(decideAccess(level, 'local', noSession, agentOff).ok);
    assert.ok(decideAccess(level, 'lan', noSession, agentOff).ok);
    const v = decideAccess(level, 'remote', noSession, agentOff);
    assert.deepEqual(v, { ok: false, status: 401, error: 'auth.loginRequired' });
    // The agent token means nothing while agent mode is off.
    const t = decideAccess(level, 'remote', withToken(TOKEN), agentOff);
    assert.equal(t.ok, false);
    assert.equal(t.error, 'auth.tokenRequired');
  }
});

test('outside with a session: read always, admin only after a recent step-up', () => {
  assert.ok(decideAccess('read', 'remote', session(null), agentOff, NOW).ok);
  assert.ok(decideAccess('admin', 'remote', session(NOW - 9 * 60_000), agentOff, NOW).ok);
  for (const at of [null, NOW - 10 * 60_000, NOW - 3_600_000]) {
    const v = decideAccess('admin', 'remote', session(at), agentOff, NOW);
    assert.deepEqual(v, { ok: false, status: 401, error: 'auth.stepUpRequired' }, String(at));
  }
  // On the LAN (agent mode on) a session is enough for admin: no step-up.
  assert.ok(decideAccess('admin', 'lan', session(null), agentOn, NOW).ok);
});

test('API keys: held to their scope; admin from outside needs a step-up', () => {
  const key = (scopes: ('read' | 'admin')[], stepUpAt: number | null) => ({
    bearer: true,
    apiKey: () => ({ scopes, step_up_at: stepUpAt }),
  });
  for (const creds of [agentOff, agentOn]) {
    for (const zone of ['lan', 'remote'] as const) {
      assert.ok(decideAccess('read', zone, key(['read'], null), creds, NOW).ok);
      assert.deepEqual(decideAccess('admin', zone, key(['read'], NOW), creds, NOW), {
        ok: false,
        status: 403,
        error: 'auth.keyScope',
      });
      // A bearer that no longer holds is refused with its reason.
      const gone = { bearer: true, apiKey: () => null };
      assert.equal(decideAccess('read', zone, gone, creds, NOW).error, 'auth.keyRevoked');
    }
    assert.ok(decideAccess('admin', 'lan', key(['read', 'admin'], null), creds, NOW).ok);
    assert.equal(
      decideAccess('admin', 'remote', key(['read', 'admin'], NOW - 11 * 60_000), creds, NOW).error,
      'auth.stepUpRequired',
    );
    assert.ok(decideAccess('admin', 'remote', key(['read', 'admin'], NOW - 60_000), creds, NOW).ok);
    // Never past `local`.
    assert.equal(
      decideAccess('local', 'remote', key(['read', 'admin'], NOW), creds, NOW).ok,
      false,
    );
  }
});

test('agent mode on: token or session off this computer', () => {
  for (const level of ['read', 'admin'] as const) {
    assert.ok(decideAccess(level, 'local', noSession, agentOn).ok);
    for (const zone of ['lan', 'remote'] as const) {
      // The token is not asked for a step-up (it is how another server reads this one).
      assert.ok(decideAccess(level, zone, withToken(TOKEN), agentOn).ok, `${level} ${zone}`);
      for (const sent of ['', 'wrong', TOKEN + 'x']) {
        const v = decideAccess(level, zone, withToken(sent), agentOn);
        assert.equal(v.ok, false, `${zone} ${sent}`);
        assert.equal(v.error, sent ? 'auth.tokenRequired' : 'auth.loginRequired');
      }
      assert.equal(decideAccess(level, zone, noSession, agentOn).error, 'auth.loginRequired');
    }
  }
});

test('agent mode on without a stored token admits nobody from outside on a token', () => {
  const noToken: AgentCredentials = { mode: () => true, token: () => null };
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
  decideAccess('read', 'local', counted, agentOn);
  decideAccess('read', 'lan', counted, agentOff);
  decideAccess('local', 'remote', counted, agentOff);
  assert.equal(lookups, 0);
  decideAccess('read', 'remote', counted, agentOff);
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
    // A fake session store: the cookie value is the step-up time.
    session: (req) => {
      const m = /dw_session=(\d+)/.exec(String(req.headers.cookie ?? ''));
      return m ? { step_up_at: Number(m[1]) } : null;
    },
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
  const { app } = await buildApp(agentOff);
  const call = (url: string, remoteAddress: string, method: 'GET' | 'POST' = 'GET') =>
    app.inject({ method, url, remoteAddress });

  assert.equal((await call('/api/open', '8.8.8.8')).statusCode, 200);
  assert.equal((await call('/api/data', '127.0.0.1')).statusCode, 200);
  assert.equal((await call('/api/data', '192.168.1.20')).statusCode, 200);
  const remote = await call('/api/data', '8.8.8.8');
  assert.equal(remote.statusCode, 401);
  assert.deepEqual(remote.json(), { data: null, error: 'auth.loginRequired' });
  assert.equal((await call('/api/change', '192.168.1.20', 'POST')).statusCode, 200);
  assert.equal((await call('/api/admin', '127.0.0.1', 'POST')).statusCode, 200);
  assert.equal((await call('/api/admin', '192.168.1.20', 'POST')).statusCode, 403);
  // Static files are not /api: no declaration needed, open as before.
  assert.equal((await call('/page.html', '8.8.8.8')).statusCode, 200);
  await app.close();
});

test('installAccessControl: a session from outside reads; changes need a recent step-up', async () => {
  const { app } = await buildApp(agentOff);
  const now = Date.now();
  const as = (stepUpAt: number, url: string, method: 'GET' | 'POST' = 'GET') =>
    app.inject({
      method,
      url,
      remoteAddress: '8.8.8.8',
      headers: { cookie: `other=1; dw_session=${stepUpAt}` },
    });
  assert.equal((await as(0, '/api/data')).statusCode, 200);
  const stale = await as(now - 11 * 60_000, '/api/change', 'POST');
  assert.equal(stale.statusCode, 401);
  assert.equal(stale.json().error, 'auth.stepUpRequired');
  assert.equal((await as(now, '/api/change', 'POST')).statusCode, 200);
  assert.equal((await as(now, '/api/admin', 'POST')).statusCode, 403);
  await app.close();
});

test('a /api route without a declaration is local-only and reported once', async () => {
  const { app, undeclared } = await buildApp(agentOff);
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

test('agent mode on: token header admits, the route preHandler runs after the guard', async () => {
  const { app, order } = await buildApp(agentOn);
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
