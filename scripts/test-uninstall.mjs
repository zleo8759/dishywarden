// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// `dishywarden uninstall` on throwaway folders: the service and autostart are
// replaced by stand-ins, so nothing real is stopped, unregistered or deleted.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { portableFolder, uninstall, windowsCleanupScript } from './uninstall.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
mkdirSync(path.join(root, '.package-smoke'), { recursive: true });
const work = mkdtempSync(path.join(root, '.package-smoke', 'uninstall-'));

/** A portable folder (Linux layout) with a user file in it, and a home with data. */
function layout(name) {
  const dir = path.join(work, name);
  const install = path.join(dir, 'sl-monitor-portable');
  for (const d of ['app/scripts', 'runtime', 'platform', 'app.old']) {
    mkdirSync(path.join(install, d), { recursive: true });
  }
  writeFileSync(path.join(install, 'runtime', 'node'), '');
  writeFileSync(path.join(install, 'DishyWarden.sh'), '');
  writeFileSync(path.join(install, 'SL-Monitor.sh'), ''); // from before the rename
  writeFileSync(path.join(install, 'README.txt'), '');
  const home = path.join(dir, 'home');
  mkdirSync(path.join(home, '.config', 'sl-monitor', 'data'), { recursive: true });
  writeFileSync(path.join(home, '.config', 'sl-monitor', 'data', 'sl_monitor.db'), '');
  return { install, app: path.join(install, 'app'), home };
}
const quiet = () => {};

try {
  // Detection.
  const a = layout('detect');
  assert.equal(portableFolder(a.app), a.install);
  assert.equal(portableFolder(a.install), null, 'only the app folder of the layout');
  assert.equal(portableFolder(root), null, 'a source checkout is not portable');

  // Portable, data kept: autostart off before the stop, files gone, data stays.
  const b = layout('keep');
  const calls = [];
  const r1 = await uninstall({
    pkgRoot: b.app,
    home: b.home,
    platform: 'linux',
    log: quiet,
    disableAutostart: async () => calls.push('autostart'),
    stop: async () => calls.push('stop'),
  });
  assert.deepEqual(calls, ['autostart', 'stop']);
  assert.deepEqual(r1, { folder: b.install, removed: true, purged: false });
  assert.ok(!existsSync(b.install), 'empty install folder removed');
  assert.ok(existsSync(path.join(b.home, '.config', 'sl-monitor', 'data', 'sl_monitor.db')));

  // --purge, with a user file in the folder: it and the folder stay.
  const c = layout('purge');
  writeFileSync(path.join(c.install, 'my-notes.txt'), 'mine');
  await uninstall({
    purge: true,
    pkgRoot: c.app,
    home: c.home,
    platform: 'linux',
    log: quiet,
    disableAutostart: async () => {
      throw new Error('no platform package');
    },
    stop: async () => {},
  });
  assert.ok(existsSync(path.join(c.install, 'my-notes.txt')), 'user files are kept');
  for (const e of [
    'app',
    'app.old',
    'runtime',
    'platform',
    'DishyWarden.sh',
    'SL-Monitor.sh',
    'README.txt',
  ]) {
    assert.ok(!existsSync(path.join(c.install, e)), `${e} removed`);
  }
  assert.ok(!existsSync(path.join(c.home, '.config', 'sl-monitor')), 'data purged');

  // The service cannot be stopped: nothing is deleted.
  const d = layout('stuck');
  await assert.rejects(
    uninstall({
      purge: true,
      pkgRoot: d.app,
      home: d.home,
      platform: 'linux',
      log: quiet,
      disableAutostart: async () => {},
      stop: async () => {
        throw new Error('Service did not stop within 10 seconds.');
      },
    }),
    /did not stop/,
  );
  assert.ok(existsSync(path.join(d.app)) && existsSync(path.join(d.home, '.config', 'sl-monitor')));

  // Not portable (npm / source): program files are left alone.
  const e = layout('npm');
  const npmRoot = path.join(work, 'npm', 'lib', 'node_modules', 'sl-monitor');
  mkdirSync(npmRoot, { recursive: true });
  let removed = false;
  const r2 = await uninstall({
    pkgRoot: npmRoot,
    home: e.home,
    platform: 'linux',
    log: quiet,
    disableAutostart: async () => {},
    stop: async () => {},
    removeFolder: () => (removed = true),
  });
  assert.equal(r2.removed, false);
  assert.ok(!removed && existsSync(npmRoot));

  // Windows: removal is handed to a detached PowerShell with the folder quoted.
  const ps = windowsCleanupScript("C:\\Users\\O'Brien\\DishyWarden");
  assert.ok(ps.includes("$dir = 'C:\\Users\\O''Brien\\DishyWarden'"));
  assert.ok(
    ps.includes("'DishyWarden.exe'") && ps.includes("'SL-Monitor.exe'") && ps.includes("'runtime'"),
  );
  const f = layout('win');
  let handed = null;
  await uninstall({
    pkgRoot: f.app,
    home: f.home,
    platform: 'win32',
    log: quiet,
    disableAutostart: async () => {},
    stop: async () => {},
    removeFolder: (dir) => (handed = dir),
  });
  assert.equal(handed, f.install);

  console.log('uninstall OK');
} finally {
  rmSync(work, { recursive: true, force: true });
}
