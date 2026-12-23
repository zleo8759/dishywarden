#!/usr/bin/env node
// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Stand-alone updater: stop the service, install a new version, start it again.
//
// The server cannot upgrade itself — its own files are replaced and its process
// has to be restarted — so it copies this script to a temporary directory and
// starts it detached (server/src/update/index.ts). For that reason this file
// imports nothing from the package: by the time it runs, the package it came
// from may be half replaced.
//
//   --mode npm       a global npm install: `npm install -g <name>@<version>`.
//                    When the installed package has another name (sl-monitor,
//                    before the rename), it is removed once the new one runs
//   --mode portable  the portable layout (app/ beside runtime/ and platform/):
//                    download the package tarball from the registry, verify it,
//                    install its dependencies and put it in place of app/
//
// Both install the dependencies of the new version. A portable install has no
// npm, so a pinned npm is downloaded for the upgrade and thrown away after it.
// Its dependencies are installed before anything is stopped; when that fails,
// the present app/node_modules is kept if the new version declares the same
// dependencies, else the upgrade is given up. A portable upgrade that needs
// another platform package is refused, also before anything is stopped. On any
// failure after the stop, the previous version is put back and started.
//
// Progress goes to ~/.config/sl-monitor/logs/update.log; the outcome to
// ~/.config/sl-monitor/update.json, which the server shows in the settings page.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1] ?? ''] : null))
    .filter(Boolean),
);
const { mode, name, version, root, node = process.execPath, tarball, integrity, registry } = args;

const home = path.join(os.homedir(), '.config', 'sl-monitor');
const logFile = path.join(home, 'logs', 'update.log');
const stateFile = path.join(home, 'update.json');
fs.mkdirSync(path.dirname(logFile), { recursive: true });

function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  try {
    fs.appendFileSync(logFile, line);
  } catch {
    /* logging must not stop an upgrade */
  }
}

function saveState(state) {
  try {
    fs.writeFileSync(stateFile, JSON.stringify({ version, mode, ...state }, null, 2) + '\n');
  } catch (e) {
    log(`could not write ${stateFile}: ${e.message}`);
  }
}

/** Run a command to completion; output goes to the log. */
function run(cmd, cmdArgs, options = {}) {
  log(`$ ${cmd} ${cmdArgs.join(' ')}`);
  const r = spawnSync(cmd, cmdArgs, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15 * 60_000,
    ...options,
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
  if (out) log(out.slice(-4000));
  if (r.error) log(`  failed to run: ${r.error.message}`);
  return r.status === 0 && !r.error;
}

const launcher = (dir) => path.join(dir, 'scripts', 'start.mjs');
const service = (dir, command) => run(node, [launcher(dir), command], { cwd: os.tmpdir() });

/** Version of the package installed at `dir`, null when unreadable. */
function installedVersion(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
  } catch {
    return null;
  }
}

// ---- npm --------------------------------------------------------------------

/** Replace the global package at `root` by one of another name. The old one
 *  stays installed until the new one runs, so it can simply be started again. */
function renameNpm(npm) {
  const oldName = path.basename(root);
  const fresh = path.join(path.dirname(root), name);
  const autostart = /^Autostart enabled/m.test(
    spawnSync(node, [launcher(root), 'autostart', 'status'], {
      encoding: 'utf8',
      windowsHide: true,
      cwd: os.tmpdir(),
    }).stdout || '',
  );
  log(`${oldName} is replaced by ${name}; start at login is ${autostart ? 'on' : 'off'}`);
  if (!npm('install', `${name}@${version}`) || installedVersion(fresh) !== version) {
    return { ok: false, error: 'npm install failed' };
  }
  service(root, 'stop');
  if (!service(fresh, 'start')) {
    service(fresh, 'stop');
    npm('uninstall', name);
    service(root, 'start');
    return { ok: false, error: 'the new version did not start; the previous one was restored' };
  }
  // The entry names the start.mjs that is about to be removed.
  if (autostart && !run(node, [launcher(fresh), 'autostart', 'enable'], { cwd: os.tmpdir() })) {
    log('start at login could not be set up again; it is turned off');
    run(node, [launcher(root), 'autostart', 'disable'], { cwd: os.tmpdir() });
  }
  if (!npm('uninstall', oldName)) log(`${oldName} could not be removed; it is no longer used`);
  return { ok: true };
}

function upgradeNpm() {
  // npm is a .cmd shim on Windows, which only a shell can run.
  const npm = (command, spec) => {
    const npmArgs = [command, '-g', spec, '--ignore-scripts', '--no-audit', '--no-fund'];
    if (registry) npmArgs.push('--registry', registry);
    return run('npm', npmArgs, { shell: process.platform === 'win32', cwd: os.tmpdir() });
  };
  if (path.basename(root) !== name) return renameNpm(npm);
  // Stop first: on Windows the running service keeps the native SQLite module
  // open, and npm cannot replace a file that is in use.
  service(root, 'stop');
  const installed = npm('install', `${name}@${version}`);
  const now = installedVersion(root);
  const started = service(root, 'start');
  if (installed && now === version && started) return { ok: true };
  return {
    ok: false,
    error: !installed
      ? 'npm install failed'
      : now !== version
        ? `npm finished, but version ${now} is installed`
        : 'the new version did not start',
  };
}

// ---- portable ---------------------------------------------------------------

// The npm that installs the dependencies of a portable install. Pinned with its
// sha512, so that what runs here is the npm this version was tested with.
const NPM_VERSION = '10.9.11';
const NPM_INTEGRITY =
  'sha512-PakPh1DVnNuaxWehZ9dDQcvBAmpJq7knHiDWKGSxT58V11cDVCZzLh2N+pjMUaT2aKbjzfpbgtc8MXMegN7IjA==';
const registryUrl = (registry || 'https://registry.npmjs.org').replace(/\/+$/, '');

/** Download a package tarball, check its sha512 and unpack it to `dir`/package. */
async function fetchPackage(url, sri, dir) {
  log(`downloading ${url}`);
  const res = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  const [algo, expected] = String(sri || '').split(/-(.*)/s);
  if (algo !== 'sha512' || !expected) throw new Error('no sha512 integrity given');
  if (createHash('sha512').update(data).digest('base64') !== expected) {
    throw new Error('the downloaded package failed the integrity check');
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.tgz'), data);
  // tar is part of Windows 10+, macOS and Linux. cwd + relative name: GNU tar
  // would read "D:\..." as host:path.
  if (!run('tar', ['-xzf', 'package.tgz'], { cwd: dir })) {
    throw new Error('could not unpack the package (tar)');
  }
  return path.join(dir, 'package');
}

/** Install the production dependencies of the package in `dir`. */
async function installDependencies(dir, work) {
  try {
    const npm = await fetchPackage(
      `${registryUrl}/npm/-/npm-${NPM_VERSION}.tgz`,
      NPM_INTEGRITY,
      path.join(work, 'npm'),
    );
    // As scripts/lib/portable.mjs builds the portable app. --ignore-scripts:
    // better-sqlite3 brings its prebuilt module, which is used when the one in
    // platform/ is of another version (server/src/db/native.ts).
    const npmArgs = ['install', '--omit=dev', '--ignore-scripts', '--no-bin-links'];
    npmArgs.push('--no-audit', '--no-fund', '--no-update-notifier', '--loglevel=error');
    npmArgs.push('--registry', registryUrl, '--cache', path.join(work, 'npm-cache'));
    return run(node, [path.join(npm, 'bin', 'npm-cli.js'), ...npmArgs], { cwd: dir });
  } catch (e) {
    log(`could not get npm ${NPM_VERSION}: ${e.message}`);
    return false;
  }
}

function sameJson(a, b) {
  const norm = (o) =>
    JSON.stringify(Object.entries(o || {}).sort(([x], [y]) => x.localeCompare(y)));
  return norm(a) === norm(b);
}

function firstMatch(file, re) {
  try {
    return re.exec(fs.readFileSync(file, 'utf8'))?.[1] ?? null;
  } catch {
    return null;
  }
}

async function upgradePortable() {
  const parent = path.dirname(root);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-update-'));
  const fresh = path.join(parent, 'app.new');
  const old = path.join(parent, 'app.old');
  try {
    // 1. Download and verify. `integrity` is the registry's sha512 of the tarball.
    const pkgDir = await fetchPackage(tarball, integrity, work);
    const manifestFile = path.join(pkgDir, 'package.json');
    const next = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    const current = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (next.version !== version) {
      return { ok: false, error: `the package is version ${next.version}, expected ${version}` };
    }

    // 2. Can it run on the platform package beside app/? That one stays.
    const wantApi = firstMatch(
      path.join(pkgDir, 'scripts', 'platform.mjs'),
      /PLATFORM_API\s*=\s*(\d+)/,
    );
    const haveApi = firstMatch(
      path.join(parent, 'platform', 'index.mjs'),
      /export const api\s*=\s*(\d+)/,
    );
    if (wantApi && haveApi && wantApi !== haveApi) {
      return {
        ok: false,
        manual: true,
        error: 'the new version needs a newer platform package; download the new portable package',
      };
    }

    // 3. Build the new app/ next to the old one. A portable app has no optional
    //    dependencies (the platform package sits beside it) and none of the
    //    node-on-PATH launchers.
    delete next.optionalDependencies;
    fs.writeFileSync(manifestFile, JSON.stringify(next, null, 2) + '\n');
    for (const f of ['start.bat', 'start.ps1', 'start.sh', 'README.md']) {
      fs.rmSync(path.join(pkgDir, f), { force: true });
    }
    fs.rmSync(fresh, { recursive: true, force: true });
    fs.rmSync(old, { recursive: true, force: true });
    fs.cpSync(pkgDir, fresh, { recursive: true });

    // 4. Its libraries, while the present version still runs.
    const installed = await installDependencies(fresh, work);
    if (!installed) {
      if (!sameJson(next.dependencies, current.dependencies)) {
        return { ok: false, error: 'could not install the libraries the new version needs' };
      }
      log('keeping the present libraries: the new version declares the same ones');
      fs.rmSync(path.join(fresh, 'node_modules'), { recursive: true, force: true });
    }

    // 5. Stop, swap, start. Libraries that are kept move over; they are not copied.
    service(root, 'stop');
    const modules = (dir) => path.join(dir, 'node_modules');
    // Put the previous version back, from whatever point the swap reached:
    // the libraries may be in app.new or in the new app/, and the previous app
    // is app.old if it was already moved aside, else still app/.
    const putBack = () => {
      log('putting the previous version back');
      try {
        if (fs.existsSync(old)) {
          const libs = [modules(root), modules(fresh)].find((d) => fs.existsSync(d));
          if (libs && !fs.existsSync(modules(old))) fs.renameSync(libs, modules(old));
          fs.rmSync(root, { recursive: true, force: true });
          fs.renameSync(old, root);
        } else if (!fs.existsSync(modules(root)) && fs.existsSync(modules(fresh))) {
          fs.renameSync(modules(fresh), modules(root));
        }
      } catch (e) {
        log(`  could not restore: ${e.message}`);
      }
      service(root, 'start');
    };
    try {
      if (!installed) fs.renameSync(modules(root), modules(fresh));
      fs.renameSync(root, old);
      fs.renameSync(fresh, root);
    } catch (e) {
      putBack();
      return { ok: false, error: `could not replace the app folder: ${e.message}` };
    }
    if (!service(root, 'start')) {
      putBack();
      return { ok: false, error: 'the new version did not start; the previous one was restored' };
    }
    fs.rmSync(old, { recursive: true, force: true });
    return { ok: true };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(fresh, { recursive: true, force: true });
  }
}

// ---- main -------------------------------------------------------------------

log(`=== upgrade to ${name}@${version} (${mode}), installed at ${root}`);
saveState({ ok: null, phase: 'running', startedAt: Date.now() });
let result;
try {
  if (mode === 'npm') result = upgradeNpm();
  else if (mode === 'portable') result = await upgradePortable();
  else result = { ok: false, error: `unknown mode "${mode}"` };
} catch (e) {
  result = { ok: false, error: e.message };
  // Whatever happened, do not leave the service down.
  service(root, 'start');
}
log(result.ok ? 'upgrade finished' : `upgrade failed: ${result.error}`);
saveState({ ...result, phase: 'done', finishedAt: Date.now() });
process.exit(result.ok ? 0 : 1);
