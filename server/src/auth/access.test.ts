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

test('public routes are open to every zone', () => {
  for (const zone of ['local', 'lan', 'remote'] as const) {
    assert.ok(decideAccess('public', zone, undefined, agentOn).ok, zone);
  }
});

test('local routes: this computer only, a token does not help', () => {
  assert.ok(decideAccess('local', 'local', undefined, agentOn).ok);
  for (const zone of ['lan', 'remote'] as const) {
    const v = decideAccess('local', zone, TOKEN, agentOn);
    assert.equal(v.ok, false);
    assert.equal(v.status, 403);
    assert.equal(v.error, 'auth.loopbackOnly');
  }
});

test('agent routes with agent mode off: LAN open, outside refused', () => {
  assert.ok(decideAccess('agent', 'local', undefined, agentOff).ok);
  assert.ok(decideAccess('agent', 'lan', undefined, agentOff).ok);
  const v = decideAccess('agent', 'remote', TOKEN, agentOff);
  assert.equal(v.ok, false);
  assert.equal(v.status, 401);
  assert.equal(v.error, 'auth.remoteDenied');
});

test('agent routes with agent mode on: token required off this computer', () => {
  assert.ok(decideAccess('agent', 'local', undefined, agentOn).ok);
  for (const zone of ['lan', 'remote'] as const) {
    assert.ok(decideAccess('agent', zone, TOKEN, agentOn).ok, zone);
    for (const sent of [undefined, '', 'wrong', TOKEN + 'x']) {
      const v = decideAccess('agent', zone, sent, agentOn);
      assert.equal(v.ok, false, `${zone} ${sent}`);
      assert.equal(v.error, 'auth.tokenRequired');
    }
  }
});

test('agent mode on without a stored token admits nobody from outside', () => {
  const noToken: AgentCredentials = { mode: () => true, token: () => null };
  assert.equal(decideAccess('agent', 'lan', '', noToken).ok, false);
  assert.equal(decideAccess('agent', 'remote', 'null', noToken).ok, false);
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
    extraLan: parseNetworks(''),
    isTrustedProxy: trustedProxyCheck(parseNetworks('')),
    onUndeclared: (m, u) => undeclared.push(`${m} ${u}`),
  });
  const order: string[] = [];
  app.get('/api/open', { config: { access: 'public' } }, async () => ({ data: 'open' }));
  app.get('/api/data', { config: { access: 'agent' } }, async () => ({ data: 'data' }));
  app.post('/api/admin', { config: { access: 'local' } }, async () => ({ data: 'admin' }));
  app.get('/api/forgot', async () => ({ data: 'forgot' }));
  app.get(
    '/api/chained',
    {
      config: { access: 'agent' },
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
  assert.deepEqual(remote.json(), { data: null, error: 'auth.remoteDenied' });
  assert.equal((await call('/api/admin', '127.0.0.1', 'POST')).statusCode, 200);
  assert.equal((await call('/api/admin', '192.168.1.20', 'POST')).statusCode, 403);
  // Static files are not /api: no declaration needed, open as before.
  assert.equal((await call('/page.html', '8.8.8.8')).statusCode, 200);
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
