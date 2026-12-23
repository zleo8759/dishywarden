// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Windows portable packager: no Node or npm needed on the target. Must run on
// Windows (the launcher is compiled here).
//
// Output in dist-pack/ (see scripts/lib/portable.mjs for the two-part layout):
//   dishywarden-<ver>-app.zip / .tar.gz            main package, all platforms
//   dishywarden-<ver>-platform-win-<arch>.zip      platform package:
//       DishyWarden.exe  launcher (scripts/exe/launcher.cs, compiled with the
//                        csc.exe of .NET Framework 4.x that every Windows 10/11 has)
//       runtime/node.exe the Node that ran this script
//       platform/        platform interface module (scripts/platform/win32.mjs)
//                        + the better-sqlite3 native module
//       README.txt
//   dishywarden-<ver>-win-<arch>.zip               both together, ready to run
// The launcher runs runtime\node.exe app\scripts\start.mjs, i.e. the same
// background service as `npm start`, then opens the dashboard.
//
// Env: SL_EXE_SMOKE=0 skips the post-build smoke test; SL_EXE_ZIP=0 skips the zips
// of the platform package and the full install; SL_OBFUSCATE is passed through
// to pack.mjs.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeIcon } from './exe/make-icon.mjs';
import { listTree, writeZip } from './lib/archive.mjs';
import {
  buildPortableApp,
  dirSize,
  rmRetry,
  smokeLauncher,
  startPlatformPackage,
} from './lib/portable.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const distPack = path.join(root, 'dist-pack');
const ver = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const staging = path.join(distPack, `dishywarden-${ver}`);
const outName = `dishywarden-${ver}-win-${process.arch}`;
const out = path.join(distPack, outName);
const log = (m) => console.log(m);

if (process.platform !== 'win32') {
  console.error('pack-exe builds a Windows .exe and must run on Windows.');
  process.exit(1);
}
const csc = path.join(
  process.env.WINDIR || 'C:\\Windows',
  'Microsoft.NET',
  process.arch === 'ia32' ? 'Framework' : 'Framework64',
  'v4.0.30319',
  'csc.exe',
);
if (!fs.existsSync(csc)) {
  console.error(`C# compiler not found: ${csc} (.NET Framework 4.x is required).`);
  process.exit(1);
}

// ---- 1. Build + stage (pack.mjs, archives skipped) --------------------------
log('=> Staging production package (pack.mjs)...');
execFileSync(process.execPath, [path.join(here, 'pack.mjs')], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, SL_PACK_ARCHIVE: '0' },
});

// ---- 2. Main package (shared by every platform) ------------------------------
const { app: mainApp, betterSqlite3 } = await buildPortableApp(staging, distPack, ver);

// ---- 2.5 Platform package: interface module, runtime, launcher, README -------
log(`=> Assembling ${outName}/ ...`);
await rmRetry(out);
startPlatformPackage(out, { os: 'win32', arch: process.arch, version: ver, betterSqlite3 });

fs.copyFileSync(process.execPath, path.join(out, 'runtime', 'node.exe'));
const nodeLicense = path.join(path.dirname(process.execPath), 'LICENSE');
if (fs.existsSync(nodeLicense)) {
  fs.copyFileSync(nodeLicense, path.join(out, 'runtime', 'LICENSE.txt'));
}

// ---- 3. Compile the launcher ------------------------------------------------
log('=> Compiling DishyWarden.exe ...');
const build = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-exe-'));
try {
  // AssemblyVersion must be numeric; a prerelease suffix stays in the informational one.
  const numeric = (ver.match(/^\d+\.\d+\.\d+/) || ['0.0.0'])[0];
  const src = fs
    .readFileSync(path.join(here, 'exe', 'launcher.cs'), 'utf8')
    .replace(
      /AssemblyInformationalVersion\("@VERSION@"\)/,
      `AssemblyInformationalVersion("${ver}")`,
    )
    .replace(/@VERSION@/g, numeric);
  fs.writeFileSync(path.join(build, 'launcher.cs'), src);
  fs.writeFileSync(path.join(build, 'app.ico'), makeIcon());
  execFileSync(
    csc,
    [
      '/nologo',
      '/target:winexe',
      '/optimize+',
      '/codepage:65001',
      `/win32icon:${path.join(build, 'app.ico')}`,
      '/r:System.Windows.Forms.dll',
      '/r:System.Drawing.dll',
      `/out:${path.join(out, 'DishyWarden.exe')}`,
      path.join(build, 'launcher.cs'),
    ],
    { stdio: 'inherit' },
  );
} finally {
  fs.rmSync(build, { recursive: true, force: true });
}

// ---- 4. README --------------------------------------------------------------
fs.writeFileSync(
  path.join(out, 'README.txt'),
  // BOM so Notepad on older Windows reads the UTF-8 text correctly.
  '\ufeff' +
    [
      `DishyWarden ${ver} (Windows portable)`,
      '',
      'This folder has two parts: the app folder is the main package, identical on every',
      'platform; everything else is the Windows platform package. If you received the',
      'platform package alone (no app folder), unpack the main package',
      '(dishywarden-<version>-app.zip) and put its app folder into this folder.',
      '',
      'Run: double-click DishyWarden.exe. The program starts in the background and opens',
      'the dashboard in your browser. Double-clicking again while it runs only reopens the',
      'page. Node.js does not need to be installed.',
      '',
      'From a command prompt (in this folder):',
      '  DishyWarden.exe status             is it running?',
      '  DishyWarden.exe stop               stop',
      '  DishyWarden.exe restart            restart',
      '  DishyWarden.exe autostart enable   start when you log in to Windows',
      '                                     (disable turns it off, status shows the state)',
      '  DishyWarden.exe uninstall          turn off autostart, stop, delete this program',
      '                                     (data is kept; add --purge to delete it too)',
      '',
      'Configuration, database and logs are kept in %USERPROFILE%\\.config\\sl-monitor\\.',
      'To upgrade, stop the program and replace the app folder with the one from the new',
      'main package; no data is lost. If start-up reports a platform interface version',
      'mismatch, update the platform package as well. After moving or replacing this',
      'folder, run "autostart enable" again if autostart was on.',
      '',
      'On first run Windows may show "Windows protected your PC": click "More info",',
      'then "Run anyway".',
      '',
      'Contents:',
      '  DishyWarden.exe   launcher',
      '  runtime\\          Node.js runtime',
      '  platform\\         platform module (start at login, native SQLite module)',
      '  app\\              program files (main package)',
      '',
    ].join('\r\n'),
);

// ---- 5. Platform package archive, then full install --------------------------
const zipping = process.env.SL_EXE_ZIP !== '0';
const platformZip = path.join(distPack, `dishywarden-${ver}-platform-win-${process.arch}.zip`);
if (zipping) {
  fs.rmSync(platformZip, { force: true });
  writeZip(platformZip, listTree(out, `dishywarden-win-${process.arch}`));
}
fs.cpSync(mainApp, path.join(out, 'app'), { recursive: true });

// ---- 6. Smoke test ----------------------------------------------------------
if (process.env.SL_EXE_SMOKE !== '0') {
  log('=> Smoke test (isolated profile + port)...');
  try {
    await smokeLauncher(path.join(out, 'DishyWarden.exe'), ver);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

// ---- 7. Zip -----------------------------------------------------------------
const zip = `${out}.zip`;
if (zipping) {
  log('=> Zipping...');
  fs.rmSync(zip, { force: true });
  writeZip(zip, listTree(out, outName));
}

log('');
log('Done.');
const mb = (f) => `${(fs.statSync(f).size / 1048576).toFixed(1)} MB`;
for (const ext of ['zip', 'tar.gz']) {
  const f = path.join(distPack, `dishywarden-${ver}-app.${ext}`);
  log(`  main:     ${f}  (${mb(f)})`);
}
if (fs.existsSync(platformZip)) log(`  platform: ${platformZip}  (${mb(platformZip)})`);
log(`  folder:   ${out}  (${(dirSize(out) / 1048576).toFixed(1)} MB)`);
if (fs.existsSync(zip)) log(`  full:     ${zip}  (${mb(zip)})`);
