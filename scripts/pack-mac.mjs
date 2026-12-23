// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// macOS portable packager: no Node or npm needed on the target. Runs on any host
// (Windows, macOS, Linux): nothing is compiled, the Node runtime is the official
// macOS build from nodejs.org.
//
// Output in dist-pack/ (see scripts/lib/portable.mjs for the two-part layout):
//   dishywarden-<ver>-app.zip / .tar.gz               main package, all platforms
//   dishywarden-<ver>-platform-macos-<arch>.tar.gz    platform package:
//       DishyWarden.command launcher (scripts/mac/launcher.sh); double-click in Finder
//       runtime/node        official Node.js binary for the architecture
//       platform/           platform interface module (scripts/platform/darwin.mjs)
//                           + the better-sqlite3 native module
//       README.txt
//   dishywarden-<ver>-macos-<arch>.tar.gz             both together, ready to run
// The launcher runs runtime/node app/scripts/start.mjs, i.e. the same background
// service as `npm start`, then opens the dashboard.
//
// Env: SL_MAC_ARCH=arm64|x64|all (default all: Apple silicon and Intel);
// SL_NODE_VERSION=v22.x.y picks the bundled Node (default: the Node running this
// script); SL_MAC_SMOKE=0 skips the smoke test (it only runs on a Mac of the
// same architecture); SL_OBFUSCATE is passed through to pack.mjs.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listTree, writeTarGz } from './lib/archive.mjs';
import {
  buildPortableApp,
  dirSize,
  fetchNodeBinary,
  rmRetry,
  smokeLauncher,
  startPlatformPackage,
} from './lib/portable.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const distPack = path.join(root, 'dist-pack');
const ver = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const staging = path.join(distPack, `dishywarden-${ver}`);
const log = (m) => console.log(m);

const LAUNCHER = 'DishyWarden.command';
const want = process.env.SL_MAC_ARCH || 'all';
const arches = want === 'all' ? ['arm64', 'x64'] : [want];
if (arches.some((a) => !['arm64', 'x64'].includes(a))) {
  console.error(`SL_MAC_ARCH must be arm64, x64 or all (got "${want}").`);
  process.exit(1);
}
const nodeVersion = process.env.SL_NODE_VERSION || process.version;
if (!/^v\d+\.\d+\.\d+$/.test(nodeVersion)) {
  console.error(`SL_NODE_VERSION must look like v22.12.0 (got "${nodeVersion}").`);
  process.exit(1);
}

const readme = (arch) =>
  [
    `DishyWarden ${ver} (macOS portable, ${arch === 'arm64' ? 'Apple silicon' : 'Intel'})`,
    '',
    `Run: double-click ${LAUNCHER}. The program starts in the background and opens the`,
    'dashboard in your browser. Double-clicking again while it runs only reopens the page.',
    'Node.js does not need to be installed. The Terminal window that appears can be closed;',
    'the program keeps running.',
    '',
    'This folder has two parts: the app folder is the main package, identical on every',
    'platform; everything else is the macOS platform package. If you received the platform',
    'package alone (no app folder), unpack the main package (dishywarden-<version>-app.tar.gz)',
    'and put its app folder into this folder.',
    '',
    'Before the first run (once):',
    '  This program is not signed by Apple. After a browser download unpacked with Archive',
    '  Utility, macOS blocks it. Open Terminal and run this command to lift the block',
    '  (replace the path with where this folder really is):',
    `    xattr -dr com.apple.quarantine ~/Downloads/dishywarden-${ver}-macos-${arch}`,
    '',
    'From Terminal (in this folder):',
    `  ./${LAUNCHER} status    is it running?`,
    `  ./${LAUNCHER} stop      stop`,
    `  ./${LAUNCHER} restart   restart`,
    `  ./${LAUNCHER} autostart enable   start when you log in to macOS`,
    '                                         (disable turns it off, status shows the state)',
    `  ./${LAUNCHER} uninstall          turn off autostart, stop, delete this program`,
    '                                         (data is kept; add --purge to delete it too)',
    '',
    'Configuration, database and logs are kept in ~/.config/sl-monitor/.',
    'To upgrade, stop the program and replace the app folder with the one from the new main',
    'package; no data is lost. If start-up reports a platform interface version mismatch,',
    'update the platform package as well. After moving or replacing this folder, run',
    '"autostart enable" again if autostart was on.',
    'With autostart on, do not keep this folder in Downloads, Desktop or Documents: macOS',
    'restricts background programs there. A folder such as ~/Applications works.',
    '',
    'Contents:',
    `  ${LAUNCHER}   launcher`,
    '  runtime/              Node.js runtime',
    '  platform/             platform module (start at login, native SQLite module)',
    '  app/                  program files (main package)',
    '',
  ].join('\n');

// ---- 1. Build + stage (pack.mjs, archives skipped) --------------------------
log('=> Staging production package (pack.mjs)...');
execFileSync(process.execPath, [path.join(here, 'pack.mjs')], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, SL_PACK_ARCHIVE: '0' },
});

// ---- 2. Main package (shared by every platform) ------------------------------
const { app: mainApp, betterSqlite3 } = await buildPortableApp(staging, distPack, ver);

const results = [];
for (const arch of arches) {
  const outName = `dishywarden-${ver}-macos-${arch}`;
  const out = path.join(distPack, outName);

  // ---- 3. Platform package: interface module, runtime, launcher, README -------
  log(`=> Assembling ${outName}/ ...`);
  await rmRetry(out);
  startPlatformPackage(out, { os: 'darwin', arch, version: ver, betterSqlite3 });
  await fetchNodeBinary(
    nodeVersion,
    'darwin',
    arch,
    path.join(distPack, '.cache'),
    path.join(out, 'runtime', 'node'),
  );
  const launcher = path.join(out, LAUNCHER);
  // LF only: a CRLF shebang line would not run.
  fs.writeFileSync(
    launcher,
    fs.readFileSync(path.join(here, 'mac', 'launcher.sh'), 'utf8').replace(/\r\n/g, '\n'),
  );
  fs.chmodSync(launcher, 0o755);
  fs.writeFileSync(path.join(out, 'README.txt'), readme(arch));

  // tar.gz keeps the executable bits; they are set here by name, so the package
  // is right even when built on Windows.
  const executables = new Set([LAUNCHER, 'runtime/node']);
  const exec = (rel) => executables.has(rel);
  const platformTgz = path.join(distPack, `dishywarden-${ver}-platform-macos-${arch}.tar.gz`);
  await writeTarGz(platformTgz, listTree(out, `dishywarden-macos-${arch}`, { exec }));

  // ---- 4. Full install = platform package + main package ---------------------
  fs.cpSync(mainApp, path.join(out, 'app'), { recursive: true });

  // ---- 5. Smoke test --------------------------------------------------------
  if (process.env.SL_MAC_SMOKE === '0') {
    log('=> Smoke test skipped (SL_MAC_SMOKE=0)');
  } else if (process.platform !== 'darwin' || process.arch !== arch) {
    log(
      `=> Smoke test skipped (needs a darwin-${arch} host; this is ${process.platform}-${process.arch})`,
    );
  } else {
    log('=> Smoke test (isolated profile + port)...');
    try {
      await smokeLauncher(launcher, ver);
    } catch (err) {
      console.error(err.message);
      process.exit(1);
    }
  }

  // ---- 6. Archive -----------------------------------------------------------
  log('=> Archiving...');
  const tgz = `${out}.tar.gz`;
  await writeTarGz(tgz, listTree(out, outName, { exec }));
  results.push({ out, tgz, platformTgz });
}

log('');
log('Done.');
const mb = (f) => `${(fs.statSync(f).size / 1048576).toFixed(1)} MB`;
for (const ext of ['zip', 'tar.gz']) {
  const f = path.join(distPack, `dishywarden-${ver}-app.${ext}`);
  log(`  main:     ${f}  (${mb(f)})`);
}
for (const { out, tgz, platformTgz } of results) {
  log(`  platform: ${platformTgz}  (${mb(platformTgz)})`);
  log(`  full:     ${tgz}  (${mb(tgz)}; folder ${(dirSize(out) / 1048576).toFixed(1)} MB)`);
}
