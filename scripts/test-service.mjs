// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = process.argv[2] ? path.resolve(process.argv[2]) : root;
mkdirSync(path.join(root, '.package-smoke'), { recursive: true });
const dir = mkdtempSync(path.join(root, '.package-smoke', 'service-'));
const env = {
  ...process.env,
  HOME: dir,
  USERPROFILE: dir,
  PORT: '18733',
  HOST: '127.0.0.1',
  DB_PATH: path.join(dir, 'test.db'),
};
const cli = (...args) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(pkg, 'scripts/start.mjs'), ...args], {
      cwd: dir,
      env,
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error('CLI did not return: ' + output));
    }, 15000);
    child.on('error', reject);
    child.on('exit', (code) => {
      clearTimeout(timeout);
      resolve({ code, output });
    });
  });
try {
  const started = await cli();
  assert.equal(started.code, 0, started.output);
  assert.match(started.output, /Started/);
  const statePath = path.join(dir, '.config/sl-monitor/service.json');
  const first = JSON.parse(readFileSync(statePath));
  assert.equal((await cli()).code, 0);
  assert.equal(JSON.parse(readFileSync(statePath)).pid, first.pid);
  assert.match((await cli('status')).output, /Running/);
  const health = await (await fetch('http://127.0.0.1:18733/health')).json();
  assert.equal(health.instance, first.instance);
  const expectedVersion = JSON.parse(readFileSync(path.join(pkg, 'package.json'))).version;
  assert.equal(
    (await (await fetch('http://127.0.0.1:18733/api/version')).json()).data.version,
    expectedVersion,
  );
  assert.equal(
    (await (await fetch('http://127.0.0.1:18733/api/update/check')).json()).data.currentVersion,
    expectedVersion,
  );
  writeFileSync(statePath, JSON.stringify({ ...first, instance: 'different-process' }));
  assert.equal((await cli('stop')).code, 1, 'must refuse to stop an unverified process');
  assert.equal((await fetch('http://127.0.0.1:18733/health')).status, 200);
  writeFileSync(statePath, JSON.stringify(first));
  assert.equal((await fetch('http://127.0.0.1:18733/api/dashboard')).status, 200);
  assert.equal((await cli('restart')).code, 0);
  assert.notEqual(JSON.parse(readFileSync(statePath)).instance, first.instance);
  const normalLog = readFileSync(path.join(dir, '.config/sl-monitor/logs/server.log'), 'utf8');
  assert.ok(!normalLog.includes('incoming request'), 'request debug logging should be disabled');
  assert.equal((await cli('restart', '--debug')).code, 0);
  await fetch('http://127.0.0.1:18733/health');
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(
    readFileSync(path.join(dir, '.config/sl-monitor/logs/server.log'), 'utf8').includes(
      'incoming request',
    ),
  );
  assert.equal((await cli('stop')).code, 0);
  assert.match((await cli('status')).output, /Stopped/);
  assert.equal((await cli('invalid')).code, 1);
  const occupied = createServer((socket) => socket.destroy());
  await new Promise((resolve) => occupied.listen(18733, '127.0.0.1', resolve));
  try {
    const failed = await cli();
    assert.equal(failed.code, 1, failed.output);
    assert.match(failed.output, /Service exited/);
  } finally {
    await new Promise((resolve) => occupied.close(resolve));
  }
  console.log('Background start, duplicate start, status, restart, stop and default logging OK');
} finally {
  await cli('stop');
}
