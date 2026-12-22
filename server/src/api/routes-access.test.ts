// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Every /api route must say who may call it (auth/access.ts). A route added
// without { config: { access } } would silently become this-computer-only at
// runtime; this test catches it at review time instead.

const dir = mkdtempSync(join(tmpdir(), 'routes-access-'));
process.env.DB_PATH = join(dir, 'test.db');

const Fastify = (await import('fastify')).default;
const { installAccessControl } = await import('../auth/access.js');
const { parseNetworks, trustedProxyCheck } = await import('../auth/zone.js');
const { registerRoutes } = await import('./routes.js');
const { closeDb } = await import('../db/connection.js');

after(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

test('every /api route declares an access level', async () => {
  const app = Fastify();
  const undeclared: string[] = [];
  const levels = new Map<string, string>();
  installAccessControl(app, {
    creds: { mode: () => false, token: () => null },
    extraLan: parseNetworks(''),
    isTrustedProxy: trustedProxyCheck(parseNetworks('')),
    onUndeclared: (m, u) => undeclared.push(`${m} ${u}`),
  });
  app.addHook('onRoute', (r) => {
    if (r.method === 'HEAD') return;
    levels.set(`${String(r.method)} ${r.url}`, r.config?.access ?? '(none)');
  });
  await registerRoutes(app);
  await app.ready();

  assert.deepEqual(undeclared, [], 'routes without { config: { access } }');
  const api = [...levels].filter(([k]) => k.split(' ')[1].startsWith('/api/'));
  assert.ok(api.length >= 80, `expected the full route table, saw ${api.length}`);

  // The routes that must never be reachable from anywhere but this computer.
  const local = api.filter(([, lvl]) => lvl === 'local').map(([k]) => k);
  assert.deepEqual(local.sort(), [
    'DELETE /api/auth/account',
    'GET /api/agent/access',
    'GET /api/auth/account',
    'POST /api/auth/totp/confirm',
    'POST /api/auth/totp/enroll',
    'POST /api/relay/cert',
    'POST /api/relay/rotate',
    'POST /api/service/stop',
    'POST /api/update/apply',
    'PUT /api/agent/access',
    'PUT /api/auth/account',
    'PUT /api/config/update',
    'PUT /api/relay',
  ]);
  // Settings changes need 'admin' (a step-up from outside).
  for (const key of [
    'PUT /api/config/alert-rules',
    'PUT /api/config/heartbeat',
    'PUT /api/notifications',
    'POST /api/devices',
    'DELETE /api/probes/:id',
    'GET /api/auth/log',
    'GET /api/remote/keys',
    'DELETE /api/remote/keys/:id',
  ]) {
    assert.equal(levels.get(key), 'admin', key);
  }
  // A write declared 'read' would skip the step-up: only these may be. Unpair
  // revokes the caller's own key and nothing else.
  const readWrites = api
    .filter(([k, lvl]) => lvl === 'read' && !k.startsWith('GET '))
    .map(([k]) => k);
  assert.deepEqual(readWrites.sort(), [
    'POST /api/auth/unlock',
    'POST /api/notifications/template/preview',
    'POST /api/remote/unpair',
  ]);
  // Only these answer without any check (the login endpoints limit themselves).
  const open = api.filter(([, lvl]) => lvl === 'public').map(([k]) => k);
  assert.deepEqual(open.sort(), [
    'GET /api/auth/state',
    'GET /api/tier',
    'GET /api/version',
    'POST /api/auth/login',
    'POST /api/auth/login/totp',
    'POST /api/auth/logout',
    'POST /api/auth/step-up',
    'POST /api/remote/pair',
  ]);
  await app.close();
});
