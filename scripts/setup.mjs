// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// First-time installer for the packaged distribution (also usable in the repo
// after `npm run build`). Steps:
//   1. Node >= 20.11 (import.meta.dirname in tle/fetcher.ts).
//   2. npm install --omit=dev --ignore-scripts if node_modules is missing.
//   3. chdir to server/ (legacy; migrations resolve file-relative, but keeps
//      the migrate step's cwd consistent).
//   4. Seed the user config.env (~/.config/sl-monitor/config.env) from the
//      shipped .env.example if absent.
//   5. Run migrations.
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { execSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url)); // .../scripts
const pkgDir = path.resolve(here, '..'); // package root
const serverDir = path.resolve(pkgDir, 'server');

// 1. Node version check.
const [maj] = process.versions.node.split('.').map(Number);
if (maj < 22) {
  console.error(`Node >= 22 required (found ${process.versions.node}).`);
  process.exit(1);
}
console.log(`Node ${process.versions.node} OK`);

// 2. Install prod deps if missing.
if (!fs.existsSync(path.join(pkgDir, 'node_modules'))) {
  // --ignore-scripts: better-sqlite3 ships its prebuilt binary inside the npm
  // package, and letting npm run its node-gyp rebuild only adds a way to fail
  // on machines without a C++ toolchain.
  console.log('Installing production dependencies (npm install --omit=dev --ignore-scripts)...');
  execSync('npm install --omit=dev --ignore-scripts', { cwd: pkgDir, stdio: 'inherit' });
} else {
  console.log('node_modules present, skipping dependency install.');
}

// 2b. Ensure the server is built (dist/index.js). Packaged distributions ship
//     dist/ prebuilt, so this is a no-op there; a source checkout needs a build
//     before `npm start` (which runs dist/index.js) can work. Building needs the
//     dev deps (typescript/tsx) — present after a full `npm install`.
const distEntry = path.join(serverDir, 'dist', 'index.js');
if (!fs.existsSync(distEntry)) {
  console.log('dist/ missing — building server (npm run build)...');
  execSync('npm run build', { cwd: pkgDir, stdio: 'inherit' });
} else {
  console.log('dist/index.js present, skipping build.');
}

// 3. Work from server/ so the cwd-relative DB_PATH and .env resolve correctly.
process.chdir(serverDir);

// 4. Seed the user config.env (~/.config/sl-monitor/config.env) from the
//    shipped .env.example if absent. Runtime config lives in the user dir now,
//    not server/.env.
const userConfigDir = path.join(homedir(), '.config', 'sl-monitor');
const envPath = path.join(userConfigDir, 'config.env');
const envExample = path.join(serverDir, '.env.example');
fs.mkdirSync(userConfigDir, { recursive: true });
if (!fs.existsSync(envPath) && fs.existsSync(envExample)) {
  fs.copyFileSync(envExample, envPath);
  console.log(`Created ${envPath} from .env.example — edit it before starting.`);
} else if (fs.existsSync(envPath)) {
  console.log(`${envPath} already exists, leaving as-is.`);
}

// 4b. Seed the TLE cache (~/.config/sl-monitor/data/tle_cache.txt) from the
//     bundled snapshot if absent. fetcher.ts reads tle_cache.txt FIRST, so
//     seeding it lets the 3D satellites view work offline on first boot (before
//     celestrak is reachable). Idempotent: never overwrite a fresher runtime
//     cache on re-run. setup runs pre-boot, so it must mkdir itself
//     (paths.ensureUserDirs() only fires at server boot).
const userDataDir = path.join(userConfigDir, 'data');
const tleCachePath = path.join(userDataDir, 'tle_cache.txt');
const tleSnapshot = path.join(serverDir, 'data', 'starlink_tle_snapshot.txt');
fs.mkdirSync(userDataDir, { recursive: true });
if (!fs.existsSync(tleCachePath) && fs.existsSync(tleSnapshot)) {
  fs.copyFileSync(tleSnapshot, tleCachePath);
  console.log(`Seeded ${tleCachePath} from bundled TLE snapshot.`);
} else if (fs.existsSync(tleCachePath)) {
  console.log(`${tleCachePath} already exists, leaving as-is.`);
} else if (!fs.existsSync(tleSnapshot)) {
  console.warn(
    'Warning: bundled TLE snapshot missing — first run needs celestrak reachability for the 3D view.',
  );
}

// 5. Run migrations.
console.log('Applying database migrations...');
execSync('node scripts/migrate.mjs', { cwd: pkgDir, stdio: 'inherit' });

console.log('\nSetup complete. Start with:  npm start   (or start.bat / start.ps1)');
