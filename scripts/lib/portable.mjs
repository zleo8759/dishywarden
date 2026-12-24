// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Shared steps of the portable packagers (pack-exe.mjs for Windows, pack-mac.mjs
// for macOS). A portable install needs neither Node nor npm and is made of two
// parts that are also shipped separately:
//   main package      app/ — the program with its production node_modules,
//                     identical for every platform;
//   platform package  everything else in the folder — launcher, Node runtime
//                     (runtime/) and the platform interface with the native
//                     SQLite module (platform/, see scripts/platform.mjs),
//                     one per OS + CPU.
// Dropping app/ into an unpacked platform package gives the full install, so an
// upgrade normally replaces app/ only.
import { execFileSync, execSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { listTree, writeTarGz, writeZip } from './archive.mjs';
import { writePlatformPackage } from './platforms.mjs';

const log = (m) => console.log(m);

// Windows: AV scans and the indexer briefly lock dirs (EBUSY/EPERM), so retry.
export async function rmRetry(target) {
  for (let i = 1; i <= 6; i++) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    } catch (err) {
      if (i === 6 || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(err.code)) throw err;
      log(`   (retry ${i}/6: ${path.basename(target)} locked by ${err.code}, waiting...)`);
      await new Promise((r) => setTimeout(r, 1000 * i));
    }
  }
}

export const dirSize = (d) =>
  fs
    .readdirSync(d, { withFileTypes: true })
    .reduce(
      (n, e) =>
        n +
        (e.isDirectory() ? dirSize(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size),
      0,
    );

/**
 * The better-sqlite3 version the portable packages are built with: the one in
 * package-lock.json. Not in the declared range, which stays as published: 0.11.0
 * portables refuse to update themselves to a version that declares other ones.
 *
 * Every portable package since 0.9.0 carries 13.2.0 in platform/, and the app
 * starts only with the same version there (server/src/db/native.ts). Moving to
 * another one means replacing app/ alone no longer works: say so in the release.
 */
export function pinnedSqliteVersion() {
  const lock = JSON.parse(fs.readFileSync(new URL('../../package-lock.json', import.meta.url)));
  return lock.packages['node_modules/better-sqlite3'].version;
}

/**
 * Build the main package of the portable layout once: dist-pack/…-app/app plus
 * its archives (…-app.zip and …-app.tar.gz, same content, root folder app/).
 * It is platform-independent: every dependency is plain JS except
 * better-sqlite3, whose native binaries are taken out for the platform packages.
 * Returns { app, betterSqlite3 }: the app directory and where those binaries
 * (with the package.json naming their version) were put.
 */
export async function buildPortableApp(staging, distPack, ver) {
  const holder = path.join(distPack, `dishywarden-${ver}-app`);
  const app = path.join(holder, 'app');
  await rmRetry(holder);
  fs.mkdirSync(holder, { recursive: true });
  fs.cpSync(staging, app, { recursive: true });
  // The node-on-PATH launchers and their README do not apply to a portable build.
  for (const f of ['start.bat', 'start.ps1', 'start.sh', 'README.md']) {
    fs.rmSync(path.join(app, f), { force: true });
  }
  // The platform package sits beside app/ here, not in node_modules, and the
  // optional dependencies need not be published for this install to succeed.
  const manifest = path.join(app, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  delete pkg.optionalDependencies;
  fs.writeFileSync(manifest, JSON.stringify(pkg, null, 2) + '\n');

  // --ignore-scripts: better-sqlite3 loads its bundled prebuild, and ssh2's
  // optional native crypto / cpu-features would need a C++ toolchain; ssh2 falls
  // back to pure JS without them.
  log('=> Installing production dependencies...');
  const flags = '--omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error';
  const pinned = pinnedSqliteVersion();
  // Installs everything, with better-sqlite3 at that version. --save=false:
  // package.json keeps the declared range, and no lockfile is written.
  execSync(`npm install ${flags} --save=false better-sqlite3@${pinned}`, {
    cwd: app,
    stdio: 'inherit',
  });

  // The native module belongs to the platform packages: move the prebuilt
  // binaries out of the app (to …-app/better-sqlite3, where startPlatformPackage
  // picks them up) and drop what only matters for building from source.
  const bs = path.join(app, 'node_modules', 'better-sqlite3');
  const installed = JSON.parse(fs.readFileSync(path.join(bs, 'package.json'), 'utf8')).version;
  if (installed !== pinned)
    throw new Error(`better-sqlite3 ${installed} was installed, package-lock.json has ${pinned}.`);
  const sqlite = path.join(holder, 'better-sqlite3');
  fs.mkdirSync(sqlite);
  fs.renameSync(path.join(bs, 'prebuilds'), path.join(sqlite, 'prebuilds'));
  fs.copyFileSync(path.join(bs, 'package.json'), path.join(sqlite, 'package.json'));
  for (const d of ['deps', 'src']) fs.rmSync(path.join(bs, d), { recursive: true, force: true });
  // Command shims (symlinks on Unix, at any depth); nothing in the app runs them.
  const dropBins = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const p = path.join(dir, e.name);
      if (e.name === '.bin') fs.rmSync(p, { recursive: true, force: true });
      else dropBins(p);
    }
  };
  dropBins(path.join(app, 'node_modules'));

  log('=> Archiving the main package (app)...');
  const entries = listTree(app, 'app');
  writeZip(`${holder}.zip`, entries);
  await writeTarGz(`${holder}.tar.gz`, entries);
  return { app, betterSqlite3: sqlite };
}

/**
 * Lay out the platform package in `out` (the install folder): platform/ with
 * the interface module and the native SQLite module taken from the main
 * package's own better-sqlite3 (so the two always match), and an empty
 * runtime/ for the caller to fill.
 */
export function startPlatformPackage(out, { os, arch, version, betterSqlite3 }) {
  fs.mkdirSync(path.join(out, 'runtime'), { recursive: true });
  return writePlatformPackage(path.join(out, 'platform'), { os, arch, version, betterSqlite3 });
}

/**
 * Fetch the official Node.js binary for a Unix target into `destFile`. The
 * download is checked against the release's SHASUMS256.txt and cached in
 * `cacheDir`. Returns the path of the Node LICENSE extracted next to it.
 */
export async function fetchNodeBinary(version, platform, arch, cacheDir, destFile) {
  const name = `node-${version}-${platform}-${arch}`;
  const base = `https://nodejs.org/dist/${version}`;
  const tarball = path.join(cacheDir, `${name}.tar.gz`);
  fs.mkdirSync(cacheDir, { recursive: true });

  const get = async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(300_000) });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  };
  const sums = (await get(`${base}/SHASUMS256.txt`)).toString('utf8');
  const expected = sums
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .find((p) => p[1] === `${name}.tar.gz`)?.[0];
  if (!expected) throw new Error(`No Node.js ${version} build for ${platform}-${arch}.`);
  const sha = (buf) => createHash('sha256').update(buf).digest('hex');

  if (!fs.existsSync(tarball) || sha(fs.readFileSync(tarball)) !== expected) {
    log(`=> Downloading ${name}.tar.gz ...`);
    const buf = await get(`${base}/${name}.tar.gz`);
    if (sha(buf) !== expected) throw new Error(`Checksum mismatch for ${name}.tar.gz`);
    fs.writeFileSync(tarball, buf);
  } else {
    log(`=> Using cached ${name}.tar.gz`);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-node-'));
  try {
    // cwd + relative archive name: GNU tar would read "D:\..." as host:path.
    execFileSync(
      'tar',
      ['-xzf', path.basename(tarball), '-C', tmp, `${name}/bin/node`, `${name}/LICENSE`],
      { cwd: cacheDir, stdio: 'inherit' },
    );
    fs.copyFileSync(path.join(tmp, name, 'bin', 'node'), destFile);
    fs.chmodSync(destFile, 0o755);
    const license = path.join(path.dirname(destFile), 'LICENSE.txt');
    fs.copyFileSync(path.join(tmp, name, 'LICENSE'), license);
    return license;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function freePort() {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  return port;
}

/**
 * Start the package through its real launcher with a throwaway profile dir and a
 * free port, so it never touches the user's ~/.config/sl-monitor or an instance
 * already on 8731. Checks /api/version, the "already running" path and stop.
 * Throws on failure.
 */
export async function smokeLauncher(launcher, ver) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-smoke-home-'));
  const port = await freePort();
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(DB_PATH|PORT|HOST)$/i.test(k)) delete env[k];
  Object.assign(env, {
    USERPROFILE: home,
    HOME: home,
    PORT: String(port),
    HOST: '127.0.0.1',
    SL_MONITOR_HEADLESS: '1',
  });
  const run = (args) => spawnSync(launcher, args, { env, timeout: 90_000 });
  let failure = null;
  try {
    const first = run([]);
    if (first.status !== 0) throw new Error(`start exited with ${first.status}`);
    const body = await fetch(`http://127.0.0.1:${port}/api/version`, {
      signal: AbortSignal.timeout(5000),
    }).then((r) => r.json());
    const got = body?.data?.version ?? body?.version;
    if (got !== ver) throw new Error(`/api/version returned ${got}, expected ${ver}`);
    const second = run([]); // "Already running" path
    if (second.status !== 0) throw new Error(`second start exited with ${second.status}`);
    log(`   started via launcher, /api/version = ${got}, relaunch OK`);
  } catch (err) {
    failure = err;
  } finally {
    const stopped = run(['stop']);
    if (!failure && stopped.status !== 0) failure = new Error(`stop exited with ${stopped.status}`);
    const serverLog = path.join(home, '.config', 'sl-monitor', 'logs', 'server.log');
    if (failure && fs.existsSync(serverLog)) {
      console.error(fs.readFileSync(serverLog, 'utf8').slice(-3000));
    }
    await rmRetry(home);
  }
  if (failure) throw new Error(`Smoke test failed: ${failure.message}`);
}
