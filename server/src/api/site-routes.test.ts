// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Which requests the site settings view may send to a paired site. The proxy
// itself is tested against a fake site in grpc/agent-relay.test.ts.

const dir = mkdtempSync(join(tmpdir(), 'site-routes-'));
process.env.HOME = dir;
process.env.DB_PATH = join(dir, 'test.db');
const { SITE_ROUTES, siteRouteAllowed } = await import('./site-routes.js');
after(() => rmSync(dir, { recursive: true, force: true }));

const here = dirname(fileURLToPath(import.meta.url));

test('the page and the server forward the same routes', () => {
  const js = readFileSync(join(here, '../../../web/assets/js/core/api.js'), 'utf8');
  const block = /site-routes:begin([\s\S]*?)site-routes:end/.exec(js);
  assert.ok(block, 'markers in core/api.js');
  const page = [...block[1].matchAll(/'([A-Z]+ \/api\/[^']+)'/g)].map((m) => m[1]);
  // The page asks for these two by name (sitePath), never by rewriting.
  const byName = ['GET /api/auth/state', 'POST /api/auth/step-up'];
  assert.deepEqual([...page].sort(), SITE_ROUTES.filter((r) => !byName.includes(r)).sort());
});

test('only the listed settings routes are allowed', () => {
  assert.ok(siteRouteAllowed('PUT', '/api/config/alert-rules'));
  assert.ok(siteRouteAllowed('POST', '/api/probes/a1b2c3d4/run'));
  assert.ok(siteRouteAllowed('POST', '/api/auth/step-up'));
  for (const [m, p] of [
    ['DELETE', '/api/config/alert-rules'], // wrong method
    ['GET', '/api/devices'], // device groups: not in the view
    ['PUT', '/api/agent/access'], // local only
    ['POST', '/api/service/stop'],
    ['GET', '/api/remote/keys'],
    ['PUT', '/api/probes/../devices'],
    ['PUT', '/api/probes/a/b'],
    ['GET', '/api/config/alert-rules/'],
  ])
    assert.equal(siteRouteAllowed(m, p), false, `${m} ${p}`);
});
