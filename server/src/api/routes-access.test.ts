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
  for (const key of [
    'POST /api/service/stop',
    'POST /api/update/apply',
    'GET /api/agent/access',
    'PUT /api/agent/access',
    'PUT /api/config/alert-rules',
    'PUT /api/config/heartbeat',
  ]) {
    assert.equal(levels.get(key), 'local', key);
  }
  // Only these answer without any check.
  const open = api.filter(([, lvl]) => lvl === 'public').map(([k]) => k);
  assert.deepEqual(open.sort(), ['GET /api/tier', 'GET /api/version']);
  await app.close();
});
