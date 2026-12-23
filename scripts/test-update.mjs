// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Portable upgrades (update.mjs --mode portable) against a local registry, with
// a tiny stand-in app: dependencies are installed, kept when that is safe, and
// the running version survives every failure. The pinned npm comes from the
// real registry, so this needs network access.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const updater = fileURLToPath(new URL('./update.mjs', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-test-update-'));
const read = (f) => fs.readFileSync(f, 'utf8');
const json = (f) => JSON.parse(read(f));

/** Pack `files` as an npm tarball. */
function tarball(name, files) {
  const dir = path.join(tmp, 'src', name);
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, 'package', f)), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package', f), text);
  }
  execFileSync('tar', ['-czf', 'p.tgz', 'package'], { cwd: dir });
  const data = fs.readFileSync(path.join(dir, 'p.tgz'));
  return { data, integrity: `sha512-${createHash('sha512').update(data).digest('base64')}` };
}
const lib = (version) =>
  tarball(`lib-${version}`, {
    'package.json': JSON.stringify({ name: 'sl-test-lib', version, main: 'index.js' }),
    'index.js': `module.exports = '${version}';\n`,
  });
const libs = { '1.0.0': lib('1.0.0'), '1.1.0': lib('1.1.0'), '2.0.0': lib('2.0.0') };

// start.mjs of the stand-in app: `start` works only when its library loads.
const START = `import { appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { version } = require('../package.json');
const lib = process.argv[2] === 'start' ? require('sl-test-lib') : '';
appendFileSync(path.join(os.homedir(), 'calls'), [process.argv[2], version, lib].join(' ').trim() + '\\n');
`;
const app = (version, range, start = START) => ({
  'package.json': JSON.stringify({
    name: 'sl-test-app',
    version,
    dependencies: { 'sl-test-lib': range },
    optionalDependencies: { 'sl-test-not-published': version },
  }),
  'scripts/start.mjs': start,
  'scripts/platform.mjs': 'export const PLATFORM_API = 2;\n',
});

let libsOnline = true;
let npmTarball = null;
const server = http.createServer(async (req, res) => {
  const base = `http://127.0.0.1:${server.address().port}`;
  const file = /^\/sl-test-lib\/-\/(.*)\.tgz$/.exec(req.url)?.[1];
  if (req.url.startsWith('/npm/-/')) {
    npmTarball ??= fetch(`https://registry.npmjs.org${req.url}`)
      .then((r) => r.arrayBuffer())
      .then(Buffer.from);
    res.end(await npmTarball);
  } else if (libsOnline && file) {
    res.end(libs[file].data);
  } else if (libsOnline && req.url === '/sl-test-lib') {
    const versions = Object.fromEntries(
      Object.entries(libs).map(([version, { integrity }]) => [
        version,
        {
          name: 'sl-test-lib',
          version,
          dist: { integrity, tarball: `${base}/sl-test-lib/-/${version}.tgz` },
        },
      ]),
    );
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ name: 'sl-test-lib', 'dist-tags': { latest: '2.0.0' }, versions }));
  } else if (req.url === '/new.tgz') {
    res.end(server.next.data);
  } else {
    res.statusCode = 404;
    res.end('{}');
  }
});

/** Install 1.0.0 with library 1.0.0, upgrade it to `next`, report what is there. */
async function upgrade(id, next) {
  const dir = path.join(tmp, id);
  const root = path.join(dir, 'app');
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const put = (base, files) => {
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(base, f)), { recursive: true });
      fs.writeFileSync(path.join(base, f), text);
    }
  };
  put(root, app('1.0.0', '^1.0.0'));
  put(path.join(root, 'node_modules', 'sl-test-lib'), {
    'package.json': '{"name":"sl-test-lib","version":"1.0.0","main":"index.js"}',
    'index.js': "module.exports = '1.0.0';\n",
  });
  put(path.join(dir, 'platform'), { 'index.mjs': 'export const api = 2;\n' });
  server.next = tarball(`app-${id}`, next);
  const registry = `http://127.0.0.1:${server.address().port}`;
  const args = [updater, '--mode', 'portable', '--name', 'sl-test-app', '--version', '1.1.0'];
  args.push('--root', root, '--registry', registry);
  args.push('--tarball', `${registry}/new.tgz`, '--integrity', server.next.integrity);
  const env = { ...process.env, HOME: home, USERPROFILE: home, npm_config_fetch_retries: '0' };
  await new Promise((done) => spawn(process.execPath, args, { env }).on('close', done));
  const calls = path.join(home, 'calls');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['app', 'home', 'platform'], 'nothing left behind');
  return {
    state: json(path.join(home, '.config', 'sl-monitor', 'update.json')),
    version: json(path.join(root, 'package.json')).version,
    lib: json(path.join(root, 'node_modules', 'sl-test-lib', 'package.json')).version,
    calls: fs.existsSync(calls) ? read(calls).trim().split('\n') : [],
    log: read(path.join(home, '.config', 'sl-monitor', 'logs', 'update.log')),
  };
}

try {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));

  // Other dependencies: installed.
  let r = await upgrade('changed', app('1.1.0', '^2.0.0'));
  assert.equal(r.state.ok, true, r.log);
  assert.deepEqual([r.version, r.lib], ['1.1.0', '2.0.0']);
  assert.deepEqual(r.calls, ['stop 1.0.0', 'start 1.1.0 2.0.0']);

  // The same ranges: brought up to date, as an npm install does.
  r = await upgrade('same', app('1.1.0', '^1.0.0'));
  assert.equal(r.state.ok, true, r.log);
  assert.deepEqual([r.version, r.lib], ['1.1.0', '1.1.0']);

  // The new version does not start: the previous one is back, with its libraries.
  r = await upgrade('broken', app('1.1.0', '^2.0.0', 'process.exit(1);\n'));
  assert.equal(r.state.ok, false);
  assert.deepEqual([r.version, r.lib], ['1.0.0', '1.0.0']);
  assert.equal(r.calls.at(-1), 'start 1.0.0 1.0.0');

  // Libraries cannot be fetched. Same ranges: the present ones are kept.
  libsOnline = false;
  r = await upgrade('offline-same', app('1.1.0', '^1.0.0'));
  assert.equal(r.state.ok, true, r.log);
  assert.deepEqual([r.version, r.lib], ['1.1.0', '1.0.0']);

  // Other ranges: given up without stopping the service.
  r = await upgrade('offline-changed', app('1.1.0', '^2.0.0'));
  assert.equal(r.state.ok, false);
  assert.match(r.state.error, /could not install the libraries/);
  assert.deepEqual([r.version, r.lib, r.calls], ['1.0.0', '1.0.0', []]);

  console.log('Portable upgrade: dependencies installed, updated, kept and rolled back OK');
} finally {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
