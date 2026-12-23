// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Packager: builds the server (tsc -> server/dist) and stages a complete
// npm-installable production package plus the npm platform packages. The
// downloadable offline packages are built from this stage by pack-exe.mjs,
// pack-mac.mjs and pack-linux.mjs (the old "online" win.zip / linux.tar.gz /
// macos.tar.gz that ran npm install on the target are no longer produced).
// The staged dir ships compiled JS +
// static web + migrations + TLE snapshot + .env.example + a prod-deps-only
// package.json + cross-platform launchers. NO source, NO devDeps, NO
// node_modules — the target runs `npm install --omit=dev --ignore-scripts` to obtain native
// deps (better-sqlite3) for its own OS. The app is cross-platform, so all
// three archives share one identical stage; only the format differs (.zip
// for Windows, .tar.gz to preserve start.sh's +x on Unix).
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { PLATFORMS, platformDependencies, writePlatformPackage } from './lib/platforms.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)); // repo scripts/
const root = path.resolve(here, '..'); // repo root
const distPack = path.join(root, 'dist-pack');
const distDir = path.join(root, 'server/dist');

const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const serverPkg = JSON.parse(fs.readFileSync(path.join(root, 'server/package.json'), 'utf8'));
const ver = rootPkg.version;
const stagingName = `dishywarden-${ver}`;
const staging = path.join(distPack, stagingName);

const log = (m) => console.log(m);

// Windows: recursive rmSync can hit EBUSY/EPERM from a transient lock — an AV
// scan, the Search Indexer, or a just-exited process' lingering handle on a dir
// it used as cwd. Retry with backoff so a stale staging/dist dir doesn't abort
// the whole pack. (Native fs.rmSync maxRetries caps at ~100ms delays, too short
// for a slow indexer scan; this gives the holder time to release.)
async function rmSyncRetry(target, label) {
  for (let i = 1; i <= 6; i++) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    } catch (err) {
      if (i === 6 || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(err.code)) throw err;
      log(`   (retry ${i}/6: ${label} locked by ${err.code}, waiting...)`);
      await new Promise((r) => setTimeout(r, 1000 * i));
    }
  }
}

// ---- Generated launcher + README templates ----------------------------------
// String.raw keeps backslashes literal in the .bat/.ps1 (e.g. scripts\start.mjs).
// None of these templates contain backticks or ${...}, so String.raw is safe.
const START_BAT = String.raw`@echo off
title DishyWarden
echo ============================================
echo   DishyWarden — Start
echo ============================================
echo.

REM Kill any stale process on port 8731 so the new instance can bind.
for /f "tokens=5" %%a in ('netstat -ano ^| findstr :8731 ^| findstr LISTENING 2^>nul') do (
    echo Killing stale PID %%a on port 8731
    taskkill /PID %%a /F >nul 2>&1
)

cd /d "%~dp0"
echo Starting DishyWarden (http://localhost:8731)...
node scripts\start.mjs
echo.
echo Server stopped.
pause
`;

const START_PS1 = String.raw`# DishyWarden — start production server
$ErrorActionPreference = "Stop"
Write-Host "============================================" -ForegroundColor Cyan
Write-Host "  DishyWarden — Start" -ForegroundColor Cyan
Write-Host "============================================" -ForegroundColor Cyan
Write-Host ""

# Kill any stale process on port 8731.
$pidOnPort = (Get-NetTCPConnection -LocalPort 8731 -ErrorAction SilentlyContinue | Where-Object State -eq Listen).OwningProcess
if ($pidOnPort) {
    Write-Host "Killing stale PID $pidOnPort on port 8731" -ForegroundColor Yellow
    Stop-Process -Id $pidOnPort -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 1
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $scriptDir
Write-Host "Starting DishyWarden (http://localhost:8731)..." -ForegroundColor Green
node scripts\start.mjs
Write-Host ""
Read-Host "Press Enter to exit"
`;

// start.sh mirrors start.bat/ps1: kill stale port 8731, then run the compiled
// server via scripts/start.mjs. Plain template literal — no backslashes and no
// ${} interpolation, so '$PIDS' / '$(...)' pass through literally.
const START_SH = `#!/usr/bin/env bash
# DishyWarden — Start (production, macOS/Linux)
cd "$(dirname "$0")"

echo "============================================"
echo "  DishyWarden — Start"
echo "============================================"
echo ""

# Kill any stale process on port 8731 so the new instance can bind.
# lsof is default on macOS; fuser covers most Linux where lsof is absent.
PIDS=""
if command -v lsof >/dev/null 2>&1; then
    PIDS="$(lsof -ti tcp:8731 2>/dev/null || true)"
elif command -v fuser >/dev/null 2>&1; then
    PIDS="$(fuser 8731/tcp 2>/dev/null | tr -s ' \\t\\n' '\\n' | grep -E '^[0-9]+$' || true)"
fi
if [ -n "$PIDS" ]; then
    for PID in $PIDS; do
        echo "Killing stale PID $PID on port 8731"
        kill -9 "$PID" 2>/dev/null || true
    done
    sleep 1
fi

echo "Starting DishyWarden (http://localhost:8731)..."
node scripts/start.mjs
echo ""
echo "Server stopped."
`;

// Single-quoted lines so backticks need no escaping.
const README_MD = [
  '# DishyWarden — Install and Run',
  '',
  'Production build (compiled; no sources, devDependencies or node_modules).',
  '',
  '## Requirements',
  '- Node.js 22 or later (an LTS release is recommended)',
  '',
  '## Global install with npm',
  '```bash',
  'npm install -g dishywarden --ignore-scripts',
  'dishywarden                  # start in the background (debug off)',
  'dishywarden status',
  'dishywarden restart',
  'dishywarden stop',
  'dishywarden --foreground --debug # run in the foreground with debug output',
  '```',
  '',
  'The log is at `~/.config/sl-monitor/logs/server.log`. Closing the terminal does not stop the background process.',
  'Start at login on Windows / macOS: `dishywarden autostart enable`; turn off: `dishywarden autostart disable`; query: `dishywarden autostart status`.',
  'Autostart runs when the current user logs in and needs no administrator rights; it does not run before login. After upgrading Node.js or moving the installation, run `enable` again.',
  '',
  '## Main package and platform packages',
  'This is the main package, identical on every platform. What depends on the operating system',
  '(start at login, the native SQLite module) lives in a platform package,',
  '`dishywarden-platform-<os>-<arch>`. They are declared as optional dependencies, so `npm install` picks the one for the current platform.',
  'A platform without such a package (e.g. Linux) runs as usual; only the features behind it are unavailable.',
  '',
  '## First install from this folder',
  '```bash',
  'npm install --omit=dev --ignore-scripts   # runtime dependencies (better-sqlite3 uses its bundled prebuilt binary; nothing is compiled)',
  'npm run setup                # creates ~/.config/sl-monitor/config.env and the database',
  '```',
  'The first run activates a direct local connection (gRPC, no grpcurl needed): dish 192.168.100.1:9200, router 192.168.100.1:9000. An existing configuration, including a deactivated one, is kept.',
  '',
  '## Start',
  '```bash',
  'npm start                    # http://localhost:8731',
  '```',
  'On Windows you can also double-click `start.bat` / `start.ps1`.',
  'macOS / Linux: `./start.sh` (run `chmod +x start.sh` once, or use `bash start.sh`).',
  '',
  '## Contents',
  '- `server/dist/` — compiled backend',
  '- `web/` — static frontend',
  '- `server/migrations/` — SQL migrations',
  '- `server/protos/` — gRPC descriptor sets of the Starlink devices (dish.protoset / router.protoset)',
  '- `server/keys/` — public key of the cloud server, when the build ships one',
  '- `server/data/` — TLE snapshot (starlink_tle_snapshot.txt)',
  '- `scripts/` — start / setup / migrate launchers',
  '',
  '## Other',
  '- Recreate the database: `npm run migrate`',
  '- Restart after a configuration change: `npm start`',
  '',
].join('\n');

// ---- 1. Build server TS -> JS ------------------------------------------------
// tsc does NOT clean outDir — drop the dist tree first so stale artifacts
// (e.g. a removed src/i18n/ left a dead dist/i18n/index.js behind) don't ship.
await rmSyncRetry(distDir, 'server/dist');
log('=> Building server (npm -w server run build)...');
execSync('npm -w server run build', { cwd: root, stdio: 'inherit' });

if (!fs.existsSync(path.join(distDir, 'index.js'))) {
  console.error('Build did not produce server/dist/index.js — aborting.');
  process.exit(1);
}

// ---- 2. Clean staging dir ----------------------------------------------------
log(`=> Staging ${stagingName}/ ...`);
await rmSyncRetry(staging, stagingName);
fs.mkdirSync(staging, { recursive: true });

// ---- 3. Copy artifacts -------------------------------------------------------
// fs.cpSync (Node 16.7+). filter excludes by path segment so it catches files
// (node_modules, package-lock.json, input.css, tailwind.config.js) at any depth.
const copyDir = (src, dst, exclude = []) => {
  fs.cpSync(src, dst, {
    recursive: true,
    filter: (s) => {
      const rel = path.relative(src, s).split(path.sep).join('/');
      if (rel === '') return true; // the root itself
      const segs = rel.split('/');
      return !exclude.some((ex) => segs.includes(ex));
    },
  });
};

fs.cpSync(distDir, path.join(staging, 'server/dist'), { recursive: true });
fs.cpSync(path.join(root, 'server/migrations'), path.join(staging, 'server/migrations'), {
  recursive: true,
});

// server/protos: the Starlink descriptor sets the grpc method loads at runtime.
fs.cpSync(path.join(root, 'server/protos'), path.join(staging, 'server/protos'), {
  recursive: true,
});
// server/keys: the cloud server public key, when the build has one
// (server/keys/README.md); the server checks the published key against it.
fs.cpSync(path.join(root, 'server/keys'), path.join(staging, 'server/keys'), { recursive: true });

// server/data: ship only the bundled TLE snapshot. The runtime TLE cache
// (tle_cache.txt) lives in the per-user dir (~/.config/sl-monitor/data/) and is
// written there at runtime — if a stale tle_cache.txt sits in the dev tree,
// never ship it (it would duplicate the snapshot). Skip any *.db* files too.
fs.mkdirSync(path.join(staging, 'server/data'), { recursive: true });
const dataSrc = path.join(root, 'server/data');
if (fs.existsSync(dataSrc)) {
  for (const f of fs.readdirSync(dataSrc)) {
    if (!f.endsWith('.txt')) continue; // skip *.db* / other non-TLE files
    if (f === 'tle_cache.txt') continue; // runtime cache, not a shipped asset
    fs.cpSync(path.join(dataSrc, f), path.join(staging, 'server/data', f));
  }
}

fs.cpSync(path.join(root, 'server/.env.example'), path.join(staging, 'server/.env.example'));

copyDir(path.join(root, 'web'), path.join(staging, 'web'), [
  'node_modules',
  'package-lock.json',
  'input.css',
  'tailwind.config.js',
  '.DS_Store',
]);

fs.mkdirSync(path.join(staging, 'scripts'), { recursive: true });
// platform.mjs is the loader for the platform packages; their implementations
// (scripts/platform/*.mjs) are deliberately not shipped in the main package.
const mainScripts = [
  'start.mjs',
  'service.mjs',
  'autostart.mjs',
  'update.mjs',
  'uninstall.mjs',
  'platform.mjs',
  'setup.mjs',
  'migrate.mjs',
];
for (const f of mainScripts) {
  fs.cpSync(path.join(root, 'scripts', f), path.join(staging, 'scripts', f));
}
// The license (LGPL-3.0-or-later: the LGPL text and the GPL it supplements) and
// the notices of the code adapted from other projects go with every copy.
const LICENSE_FILES = ['COPYING', 'COPYING.LESSER', 'THIRD-PARTY-NOTICES.md'];
for (const f of LICENSE_FILES) fs.cpSync(path.join(root, f), path.join(staging, f));

// ---- 4. Generated package.json (prod deps only, no workspaces/build/devDeps) --
const pkgJson = {
  name: 'dishywarden',
  version: ver,
  description: 'Starlink monitoring and analysis (production build)',
  license: rootPkg.license,
  author: rootPkg.author,
  type: 'module',
  bin: { dishywarden: 'scripts/start.mjs' },
  files: [
    ...LICENSE_FILES,
    'scripts/start.mjs',
    'scripts/service.mjs',
    'scripts/autostart.mjs',
    'scripts/update.mjs',
    'scripts/uninstall.mjs',
    'scripts/platform.mjs',
    'scripts/setup.mjs',
    'scripts/migrate.mjs',
    'server/dist/',
    'server/migrations/',
    'server/protos/',
    'server/keys/',
    'server/data/starlink_tle_snapshot.txt',
    'server/.env.example',
    'web/',
    'start.bat',
    'start.ps1',
    'start.sh',
  ],
  scripts: {
    start: 'node scripts/start.mjs',
    setup: 'node scripts/setup.mjs',
    migrate: 'node scripts/migrate.mjs',
  },
  dependencies: serverPkg.dependencies,
  // One platform package per OS + CPU; npm installs only the matching one (and
  // none on other platforms), and the app reaches it through scripts/platform.mjs.
  // SL_PACK_NO_PLATFORM_DEPS=1 leaves them out, for a release published while
  // the platform packages cannot be (the app then runs as on Linux: bundled
  // better-sqlite3, no autostart).
  ...(process.env.SL_PACK_NO_PLATFORM_DEPS === '1'
    ? {}
    : { optionalDependencies: platformDependencies(ver) }),
  engines: { node: '>=22' },
};
fs.writeFileSync(path.join(staging, 'package.json'), JSON.stringify(pkgJson, null, 2) + '\n');

// ---- 4.5 Platform packages (npm form) ---------------------------------------
// dist-pack/npm/<name>/ is a publishable package each; publish them before the
// main package so its optional dependencies resolve.
const npmDir = path.join(distPack, 'npm');
await rmSyncRetry(npmDir, 'npm');
const platformPackages = PLATFORMS.map((p) => {
  const dir = path.join(npmDir, `dishywarden-platform-${p.os}-${p.arch}`);
  writePlatformPackage(dir, {
    ...p,
    version: ver,
    betterSqlite3: path.join(root, 'node_modules', 'better-sqlite3'),
  });
  return dir;
});
log(`=> Wrote ${platformPackages.length} platform packages to dist-pack/npm/`);

// ---- 5. Windows launchers + README (generated into package root) ------------
fs.writeFileSync(path.join(staging, 'start.bat'), START_BAT);
fs.writeFileSync(path.join(staging, 'start.ps1'), START_PS1);
fs.writeFileSync(path.join(staging, 'start.sh'), START_SH);
// Executable for anyone running the staged dir directly; the archives set the
// bit themselves (see step 6), so they do not depend on this host's file modes.
fs.chmodSync(path.join(staging, 'start.sh'), 0o755);
fs.writeFileSync(path.join(staging, 'README.md'), README_MD);

// ---- 5.5 Obfuscate staged JS ------------------------------------------------
// Per-file obfuscation of the STAGED copies only — repo source stays clean.
// server/dist -> target 'node'; web/assets/js -> target 'browser'. Vendored
// Chart.js under web/assets/vendor is a sibling of js/, so the js/ glob never
// touches it. core/i18n.js is excluded: it uses JSON-module import attributes
// (with { type: 'json' }) that the obfuscator may strip; locale strings live in
// .json files (never obfuscated), so skipping it costs ~nothing. SL_OBFUSCATE=0
// skips the whole step (and never imports the obfuscator) for debugging.
const obfuscateEnabled = process.env.SL_OBFUSCATE !== '0';
if (obfuscateEnabled) {
  const { obfuscateDir } = await import(pathToFileURL(path.join(here, 'obfuscate.mjs')).href);
  log('=> Obfuscating server/dist (target: node)...');
  const sN = obfuscateDir(path.join(staging, 'server/dist'), 'node');
  log(`   ${sN} server files obfuscated`);
  log('=> Obfuscating web/assets/js (target: browser)...');
  const wN = obfuscateDir(path.join(staging, 'web/assets/js'), 'browser', ['core/i18n.js']);
  log(`   ${wN} web files obfuscated (i18n.js excluded)`);
} else {
  log('=> Obfuscation SKIPPED (SL_OBFUSCATE=0)');
}

// ---- 6. Done ---------------------------------------------------------------
// No archives here any more: the offline packages (runtime bundled, no npm on
// the target) are made by pack:exe / pack:mac / pack:linux from this stage.
// SL_PACK_ARCHIVE is still accepted (and ignored) for those scripts.
log('');
log('Done.');
log(`  staged:   ${staging}`);
for (const d of platformPackages) log(`  platform: ${d}`);
log('  offline packages: npm run pack:exe (on Windows) | pack:mac | pack:linux');
