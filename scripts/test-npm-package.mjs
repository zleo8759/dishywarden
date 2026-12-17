// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const target = process.argv[2] ? path.resolve(process.argv[2]) : root;

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const result = spawnSync(
  npm,
  [
    'pack',
    '--dry-run',
    '--json',
    '--ignore-scripts',
    '--cache',
    path.join(root, '.npm-test-cache'),
  ],
  {
    cwd: target,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  },
);
assert.equal(result.status, 0, result.stderr);
const [packed] = JSON.parse(result.stdout);
const files = new Set(packed.files.map((file) => file.path));
for (const required of [
  'server/dist/index.js',
  'server/migrations/001_init.sql',
  'server/data/starlink_tle_snapshot.txt',
  'web/index.html',
  'scripts/start.mjs',
  'scripts/service.mjs',
  'scripts/autostart.mjs',
  'scripts/uninstall.mjs',
  'COPYING',
  'COPYING.LESSER',
  'THIRD-PARTY-NOTICES.md',
]) {
  assert.ok(files.has(required), `npm package missing ${required}`);
}
const pkg = JSON.parse(readFileSync(path.join(target, 'package.json')));
const serverPkg = JSON.parse(readFileSync(new URL('../server/package.json', import.meta.url)));
for (const [name, version] of Object.entries(serverPkg.dependencies)) {
  assert.equal(pkg.dependencies?.[name], version, `Missing runtime dependency: ${name}`);
}
assert.equal(pkg.bin?.['dishywarden'], 'scripts/start.mjs');
assert.match(
  readFileSync(path.join(target, 'scripts/start.mjs'), 'utf8'),
  /^#!\/usr\/bin\/env node\r?\n/,
);
assert.ok(![...files].some((file) => file.startsWith('_diag/') || file.startsWith('.claude/')));
console.log('npm package contents and runtime dependencies OK');
