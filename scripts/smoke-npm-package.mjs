// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const target = process.argv[2] ? path.resolve(process.argv[2]) : root;
const base = path.join(root, '.package-smoke');
mkdirSync(base, { recursive: true });
const dir = mkdtempSync(path.join(base, 'run-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const packed = spawnSync(
  npm,
  ['pack', '--json', '--pack-destination', base, '--cache', path.join(root, '.npm-test-cache')],
  {
    cwd: target,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  },
);
assert.equal(packed.status, 0, packed.stderr);
// prepack emits build logs before the JSON result.
const filename = JSON.parse(packed.stdout.slice(packed.stdout.indexOf('[\n')))[0].filename;
const unpacked = spawnSync('tar', ['-xzf', path.join(base, filename), '-C', dir], {
  encoding: 'utf8',
});
assert.equal(unpacked.status, 0, unpacked.stderr);
const pkg = path.join(dir, 'package');
// Reuse installed native dependencies without downloading or rebuilding them.
symlinkSync(
  path.join(root, 'node_modules'),
  path.join(pkg, 'node_modules'),
  process.platform === 'win32' ? 'junction' : 'dir',
);
// Exercise npm's global command shim in an isolated prefix, never the user's installation.
const prefix = path.join(dir, 'global');
const installed = spawnSync(
  npm,
  [
    'install',
    '--global',
    pkg,
    '--prefix',
    prefix,
    '--ignore-scripts',
    '--offline',
    '--cache',
    path.join(root, '.npm-test-cache'),
  ],
  {
    cwd: root,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  },
);
assert.equal(installed.status, 0, installed.stderr);
const env = {
  ...process.env,
  USERPROFILE: dir,
  HOME: dir,
  PORT: '18731',
  HOST: '127.0.0.1',
  DB_PATH: path.join(dir, 'test.db'),
};
const command = path.join(
  prefix,
  process.platform === 'win32' ? 'dishywarden.cmd' : 'bin/dishywarden',
);
const child = spawn(command, ['--foreground'], {
  cwd: dir,
  env,
  shell: process.platform === 'win32',
  stdio: ['ignore', 'pipe', 'pipe'],
});
let output = '';
child.stdout.on('data', (chunk) => {
  output += chunk;
});
child.stderr.on('data', (chunk) => {
  output += chunk;
});
try {
  let ready = false;
  for (let i = 0; i < 60; i++) {
    assert.equal(child.exitCode, null, output);
    try {
      const response = await fetch('http://127.0.0.1:18731/health');
      ready = response.ok && (await response.json()).ok;
      if (ready) break;
    } catch {
      /* Server may still be starting. */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.ok(ready, output);
  const page = await fetch('http://127.0.0.1:18731/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<html/i);
  const dashboard = await fetch('http://127.0.0.1:18731/api/dashboard');
  assert.equal(dashboard.status, 200, await dashboard.text());
  console.log(
    'Global dishywarden command starts from another cwd; health, frontend and database API OK',
  );
} finally {
  if (process.platform === 'win32')
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill();
}
