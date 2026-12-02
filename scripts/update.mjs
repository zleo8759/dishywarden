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
//   --mode npm       a global npm install: `npm install -g <name>@<version>`
//   --mode portable  the portable layout (app/ beside runtime/ and platform/):
//                    download the package tarball from the registry, verify it,
//                    and put it in place of app/, keeping app/node_modules
//
// A portable upgrade is refused — before anything is stopped — when the new
// version needs other dependencies or another platform package, because
// neither can be fetched here (there is no npm in a portable install). On any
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

function upgradeNpm() {
  // Stop first: on Windows the running service keeps the native SQLite module
  // open, and npm cannot replace a file that is in use.
  service(root, 'stop');
  const npmArgs = [
    'install',
    '-g',
    `${name}@${version}`,
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
  ];
  if (registry) npmArgs.push('--registry', registry);
  // npm is a .cmd shim on Windows, which only a shell can run.
  const installed = run('npm', npmArgs, { shell: process.platform === 'win32' });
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
    log(`downloading ${tarball}`);
    const res = await fetch(tarball, { signal: AbortSignal.timeout(10 * 60_000) });
    if (!res.ok) return { ok: false, error: `download failed: HTTP ${res.status}` };
    const data = Buffer.from(await res.arrayBuffer());
    const [algo, expected] = String(integrity || '').split('-');
    if (algo !== 'sha512' || !expected) return { ok: false, error: 'no sha512 integrity given' };
    if (createHash('sha512').update(data).digest('base64') !== expected) {
      return { ok: false, error: 'the downloaded package failed the integrity check' };
    }
    const tgz = path.join(work, 'package.tgz');
    fs.writeFileSync(tgz, data);

    // 2. Unpack (tar is part of Windows 10+, macOS and Linux). cwd + relative
    //    name: GNU tar would read "D:\..." as host:path.
    if (!run('tar', ['-xzf', 'package.tgz'], { cwd: work })) {
      return { ok: false, error: 'could not unpack the package (tar)' };
    }
    const pkgDir = path.join(work, 'package');
    const manifestFile = path.join(pkgDir, 'package.json');
    const next = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    const current = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (next.version !== version) {
      return { ok: false, error: `the package is version ${next.version}, expected ${version}` };
    }

    // 3. Can it run on what is installed here? The libraries in app/node_modules
    //    and the platform package beside app/ stay as they are.
    if (!sameJson(next.dependencies, current.dependencies)) {
      return {
        ok: false,
        manual: true,
        error: 'the new version needs other libraries; download the new portable package',
      };
    }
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

    // 4. Build the new app/ next to the old one. A portable app has no optional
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

    // 5. Stop, swap, start. node_modules moves over; it is not copied.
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
      fs.renameSync(modules(root), modules(fresh));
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
