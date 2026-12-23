// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// The main package must find its platform package in each layout it ships in,
// call it through the one interface, and refuse a mismatched interface version.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PLATFORMS, platformDependencies, writePlatformPackage } from './lib/platforms.mjs';
import { PLATFORM_API, platformPackageName } from './platform.mjs';

const scripts = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-platform-'));
// A main package as shipped: loader + autostart, no platform implementations.
const mainPackage = (dir) => {
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  for (const f of ['platform.mjs', 'autostart.mjs', 'start.mjs']) {
    fs.copyFileSync(path.join(scripts, f), path.join(dir, 'scripts', f));
  }
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"dishywarden","type":"module"}\n');
  return (file) => import(pathToFileURL(path.join(dir, 'scripts', file)).href);
};
try {
  // A stand-in better-sqlite3 install: one "binary" per platform.
  const betterSqlite3 = path.join(tmp, 'better-sqlite3');
  fs.mkdirSync(path.join(betterSqlite3, 'prebuilds'), { recursive: true });
  fs.writeFileSync(path.join(betterSqlite3, 'package.json'), '{"version":"13.9.9"}');
  for (const p of PLATFORMS) {
    fs.writeFileSync(
      path.join(betterSqlite3, 'prebuilds', `${p.os}-${p.arch}.node`),
      `${p.os}-${p.arch}`,
    );
  }

  // Every platform package implements the same interface.
  const mods = {};
  for (const p of PLATFORMS) {
    const dir = path.join(tmp, 'pkgs', platformPackageName(p.os, p.arch));
    const name = writePlatformPackage(dir, { ...p, version: '1.2.3', betterSqlite3 });
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    assert.deepEqual([pkg.name, pkg.os, pkg.cpu], [name, [p.os], [p.arch]]);
    const mod = await import(pathToFileURL(path.join(dir, 'index.mjs')).href);
    assert.equal(mod.api, PLATFORM_API);
    assert.equal(mod.os, p.os);
    assert.deepEqual(Object.keys(mod.autostart).sort(), ['disable', 'enable', 'status']);
    // The native SQLite module travels in the package, tagged with its version.
    assert.equal(mod.sqlite.version, '13.9.9');
    assert.equal(mod.sqlite.binding, path.join(dir, 'native', 'better-sqlite3.node'));
    assert.equal(fs.readFileSync(mod.sqlite.binding, 'utf8'), `${p.os}-${p.arch}`);
    assert.ok(pkg.files.includes('native/'));
    mods[name] = dir;
  }
  assert.deepEqual(Object.keys(platformDependencies('1.2.3')), Object.keys(mods));

  // 1. Source checkout: falls back to scripts/platform/<os>.mjs.
  const { loadPlatform } = await import('./platform.mjs');
  const fromSource = await loadPlatform('darwin', 'arm64');
  assert.equal(fromSource.os, 'darwin');
  assert.equal(fromSource.sqlite, null); // better-sqlite3 uses its own binary
  assert.equal((await loadPlatform('linux', 'x64')).os, 'linux');
  assert.equal(await loadPlatform('freebsd', 'x64'), null);

  // 2. Shipped main package alone: no platform package, features unavailable.
  const alone = mainPackage(path.join(tmp, 'alone', 'app'));
  assert.equal(await (await alone('platform.mjs')).loadPlatform('darwin', 'arm64'), null);
  await assert.rejects(
    (await alone('autostart.mjs')).manageAutostart('status', { platform: 'darwin', arch: 'x64' }),
    /dishywarden-platform-darwin-x64, which is not installed/,
  );

  // 3. Portable layout: platform/ beside app/. Only the matching one is used.
  const portable = path.join(tmp, 'portable');
  const fromPortable = mainPackage(path.join(portable, 'app'));
  fs.cpSync(mods['dishywarden-platform-darwin-arm64'], path.join(portable, 'platform'), {
    recursive: true,
  });
  const lp = (await fromPortable('platform.mjs')).loadPlatform;
  assert.equal((await lp('darwin', 'arm64')).os, 'darwin');
  assert.equal(await lp('win32', 'x64'), null);
  // …and the main package drives it through the interface.
  const home = path.join(tmp, 'home');
  const ctx = {
    platform: 'darwin',
    arch: 'arm64',
    home,
    execPath: process.execPath,
    launcher: path.join(portable, 'app/scripts/start.mjs'),
  };
  const { manageAutostart } = await fromPortable('autostart.mjs');
  assert.equal(await manageAutostart('status', ctx), false);
  assert.equal(await manageAutostart('enable', ctx), true);
  assert.equal(await manageAutostart('status', ctx), true);
  assert.equal(await manageAutostart('disable', ctx), false);

  // …as is one from before the rename (sl-monitor-platform-*), which a portable
  // upgrade leaves in place: it still brings the native SQLite module.
  const renamed = path.join(tmp, 'renamed');
  const fromRenamed = mainPackage(path.join(renamed, 'app'));
  fs.cpSync(mods['dishywarden-platform-win32-x64'], path.join(renamed, 'platform'), {
    recursive: true,
  });
  const oldManifest = path.join(renamed, 'platform', 'package.json');
  fs.writeFileSync(
    oldManifest,
    fs.readFileSync(oldManifest, 'utf8').replace('dishywarden-platform-', 'sl-monitor-platform-'),
  );
  const lr = (await fromRenamed('platform.mjs')).loadPlatform;
  assert.equal((await lr('win32', 'x64')).sqlite.version, '13.9.9');
  assert.equal(await lr('win32', 'arm64'), null);

  // 4. npm layout: the platform package in node_modules.
  const npmMain = path.join(tmp, 'npm', 'node_modules', 'dishywarden');
  const fromNpm = mainPackage(npmMain);
  fs.cpSync(
    mods['dishywarden-platform-win32-x64'],
    path.join(npmMain, 'node_modules', 'dishywarden-platform-win32-x64'),
    { recursive: true },
  );
  const ln = (await fromNpm('platform.mjs')).loadPlatform;
  assert.equal((await ln('win32', 'x64')).os, 'win32');
  assert.equal(await ln('win32', 'arm64'), null);

  // 5. A platform package with another interface version is refused, by name.
  const stale = path.join(tmp, 'stale');
  const fromStale = mainPackage(path.join(stale, 'app'));
  fs.cpSync(mods['dishywarden-platform-darwin-x64'], path.join(stale, 'platform'), {
    recursive: true,
  });
  const index = path.join(stale, 'platform', 'index.mjs');
  fs.writeFileSync(
    index,
    fs.readFileSync(index, 'utf8').replace(/export const api = \d+;/, 'export const api = 99;'),
  );
  await assert.rejects(
    (await fromStale('platform.mjs')).loadPlatform('darwin', 'x64'),
    /dishywarden-platform-darwin-x64 implements platform interface v99.*needs v2/,
  );
  console.log('Platform packages: interface, source/portable/npm lookup and version check OK');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
