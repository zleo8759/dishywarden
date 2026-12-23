// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Automatic updates: look for a newer version, and install it.
 *
 * Where from: the npm registry entry of this package (its name is read from
 * the installed package.json). That one source serves every kind of install —
 * the registry gives the latest version, the tarball and its sha512 — so there
 * is no update server of our own to run or to trust.
 *
 * How it is installed depends on how this copy was installed (installKind):
 *   npm       a global npm install      -> `npm install -g <name>@<version>`
 *   portable  app/ beside runtime/      -> the tarball replaces app/, and its
 *             dependencies are installed with an npm fetched for the upgrade
 *   manual    anything else (a source checkout, an unpacked archive, a
 *             container): never touched; the page only says a version exists.
 *
 * A running server cannot replace itself, so the work is done by
 * scripts/update.mjs, started detached from a temporary copy: it stops the
 * service, installs, and starts it again (restoring the previous version when
 * that fails). Its outcome is read back from ~/.config/sl-monitor/update.json.
 *
 * One setting, "automatic updates", on by default: look for a new version
 * periodically and install what is found. Off: neither (the button in settings
 * still checks and installs on request). It is stored under the two app_config
 * keys from when checking and installing had a switch each — update_check and
 * update_auto — and is on only when both are, so an installation where either
 * was turned off stays off.
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConfig, setConfig } from '../db/dao.js';
import { paths } from '../paths.js';
import { appVersion } from '../version.js';

const PKG_ROOT = fileURLToPath(new URL('../../../', import.meta.url)).replace(/[\\/]+$/, '');
const MANIFEST = JSON.parse(readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8')) as {
  name: string;
};
/** The package updates come from. `sl-monitor` is the former name: its last
 *  version is this program under that name, and its next update is dishywarden. */
export const updatePackage = (installed: string) =>
  installed === 'sl-monitor' ? 'dishywarden' : installed;
const STATE_FILE = path.join(paths.root, 'update.json');
const CHECK_EVERY_MS = 3600_000;

export type InstallKind = 'npm' | 'portable' | 'manual';

/** Compare dotted versions numerically: >0 when a is newer than b. A
 *  pre-release suffix (1.2.3-beta) is ignored — only releases are installed. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) =>
    v
      .split('-')[0]
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Windows and macOS file systems ignore case: C:\\Users and c:\\users are one place. */
const samePath = (a: string, b: string) => {
  const x = path.resolve(a);
  const y = path.resolve(b);
  return process.platform === 'linux' ? x === y : x.toLowerCase() === y.toLowerCase();
};

/** How a package root was installed, from its location alone. `globalRoot` is
 *  npm's global node_modules directory (null when npm could not be asked). */
export function classifyInstall(
  pkgRoot: string,
  name: string,
  globalRoot: string | null,
  exists: (p: string) => boolean = existsSync,
): InstallKind {
  const parent = path.dirname(pkgRoot);
  if (
    path.basename(pkgRoot) === 'app' &&
    (exists(path.join(parent, 'runtime', 'node')) ||
      exists(path.join(parent, 'runtime', 'node.exe')))
  ) {
    return 'portable';
  }
  if (globalRoot) return samePath(pkgRoot, path.join(globalRoot, name)) ? 'npm' : 'manual';
  // npm could not be asked (the service was started at login, with a PATH that
  // does not have it). Tell by the place instead: a package in a project's
  // node_modules has that project's package.json beside the node_modules
  // folder; the global one has none.
  if (
    path.basename(parent) === 'node_modules' &&
    path.basename(pkgRoot) === name &&
    !exists(path.join(path.dirname(parent), 'package.json'))
  ) {
    return 'npm';
  }
  return 'manual';
}

/** The environment for running npm: the folder of the running Node first on
 *  PATH. npm is installed beside node, but a service started at login (launchd,
 *  the Windows Run key) or under a version manager often has a PATH without it. */
export function npmEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  const nodeDir = path.dirname(process.execPath);
  return { ...env, [key]: [nodeDir, env[key]].filter(Boolean).join(path.delimiter) };
}

let kind: InstallKind | null = null;
export function installKind(): InstallKind {
  if (kind) return kind;
  let globalRoot: string | null = null;
  // Only a package sitting in some node_modules can be a global npm install;
  // asking npm is slow, so skip it otherwise.
  if (path.basename(path.dirname(PKG_ROOT)) === 'node_modules') {
    try {
      const out = execFileSync('npm', ['root', '-g'], {
        encoding: 'utf8',
        timeout: 30_000,
        shell: process.platform === 'win32',
        windowsHide: true,
        env: npmEnv(),
      }).trim();
      // The last line: a warning npm prints first must not be read as the path.
      const dir = out.split(/\r?\n/).pop()?.trim();
      if (dir) {
        try {
          globalRoot = realpathSync(dir);
        } catch {
          globalRoot = dir;
        }
      }
    } catch {
      /* npm cannot be run: classifyInstall goes by the location */
    }
  }
  let root = PKG_ROOT;
  try {
    root = realpathSync(PKG_ROOT);
  } catch {
    /* keep the unresolved path */
  }
  kind = classifyInstall(root, MANIFEST.name, globalRoot);
  console.log(
    `[update] install kind: ${kind} (${root}; npm global root: ${globalRoot ?? 'unknown'})`,
  );
  return kind;
}

export interface UpdateCheck {
  ts: number;
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  error: string | null;
}
let lastCheck: UpdateCheck | null = null;
let latestDist: { tarball: string; integrity: string } | null = null;

const registry = () =>
  (process.env.UPDATE_REGISTRY || 'https://registry.npmjs.org').replace(/\/+$/, '');
const flag = (key: string) => (getConfig(key) ?? 'true') !== 'false';

/** Ask the registry for the latest version. Never throws. */
export async function checkForUpdate(): Promise<UpdateCheck> {
  const result: UpdateCheck = {
    ts: Date.now(),
    currentVersion: appVersion,
    latestVersion: null,
    hasUpdate: false,
    error: null,
  };
  try {
    const res = await fetch(
      `${registry()}/${encodeURIComponent(updatePackage(MANIFEST.name))}/latest`,
      {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const doc = (await res.json()) as {
      version?: string;
      dist?: { tarball?: string; integrity?: string };
    };
    if (!doc.version) throw new Error('no version in the registry answer');
    result.latestVersion = doc.version;
    result.hasUpdate = compareVersions(doc.version, appVersion) > 0;
    latestDist =
      doc.dist?.tarball && doc.dist.integrity
        ? { tarball: doc.dist.tarball, integrity: doc.dist.integrity }
        : null;
  } catch (e) {
    result.error = (e as Error).message.slice(0, 200);
  }
  lastCheck = result;
  return result;
}

/** What the updater last reported (update.json), null when it never ran. */
export function lastUpgrade(): {
  version?: string;
  ok?: boolean | null;
  phase?: string;
  error?: string;
  manual?: boolean;
  finishedAt?: number;
} | null {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * When the running version was put in place: the end of the upgrade that
 * installed it, else the time its program files were written (a first install;
 * for a source folder, the last build). null when neither can be told.
 */
export function upgradedAt(): number | null {
  const last = lastUpgrade();
  if (last?.ok && last.version === appVersion && last.finishedAt) return last.finishedAt;
  try {
    // ctime, not mtime: npm unpacks every file with the same fixed mtime (1985).
    const st = statSync(path.join(PKG_ROOT, 'server', 'dist', 'index.js'));
    const ts = Math.max(st.ctimeMs, st.birthtimeMs || 0);
    return ts > Date.UTC(2020, 0, 1) ? Math.round(ts) : null;
  } catch {
    return null;
  }
}

let upgrading = false;

/**
 * Start the upgrade to the version found by the last check. Returns an error
 * key when it cannot start; on success the service goes down within seconds
 * and comes back as the new version.
 */
export function startUpgrade(): { started: boolean; error?: string } {
  const version = lastCheck?.latestVersion;
  if (!lastCheck?.hasUpdate || !version) return { started: false, error: 'update.none' };
  const how = installKind();
  if (how === 'manual') return { started: false, error: 'update.manualInstall' };
  if (how === 'portable' && !latestDist) return { started: false, error: 'update.noPackage' };
  if (upgrading) return { started: true };
  // The copy outlives the package it came from being replaced.
  const dir = mkdtempSync(path.join(tmpdir(), 'sl-updater-'));
  const script = path.join(dir, 'update.mjs');
  copyFileSync(path.join(PKG_ROOT, 'scripts', 'update.mjs'), script);
  const name = updatePackage(MANIFEST.name);
  const args = [script, '--mode', how, '--name', name, '--version', version];
  args.push('--root', PKG_ROOT, '--node', process.execPath);
  if (how === 'portable' && latestDist) {
    args.push('--tarball', latestDist.tarball, '--integrity', latestDist.integrity);
  }
  if (process.env.UPDATE_REGISTRY) args.push('--registry', registry());
  const child = spawn(process.execPath, args, {
    cwd: dir,
    env: npmEnv(),
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  upgrading = true;
  // Still here when the updater ends: it gave up before stopping the service.
  const ended = () => {
    upgrading = false;
  };
  child.on('exit', ended);
  child.on('error', ended);
  console.log(`[update] upgrading ${appVersion} -> ${version} (${how}); see logs/update.log`);
  return { started: true };
}

export function getUpdateSettings(): { auto: boolean } {
  return { auto: flag('update_check') && flag('update_auto') };
}

export function setUpdateSettings(s: { auto?: boolean }): void {
  if (s.auto === undefined) return;
  setConfig('update_check', s.auto ? 'true' : 'false');
  setConfig('update_auto', s.auto ? 'true' : 'false');
}

/** Everything the settings page shows. */
export function updateStatus() {
  return {
    currentVersion: appVersion,
    installKind: installKind(),
    settings: getUpdateSettings(),
    lastCheck,
    lastUpgrade: lastUpgrade(),
    upgradedAt: upgradedAt(),
    upgrading,
  };
}

/** One scheduled round: check, and install when that is wanted and possible. */
async function round(): Promise<void> {
  if (!getUpdateSettings().auto) return;
  const found = await checkForUpdate();
  // An installation that cannot upgrade itself still checks: the settings
  // page then shows that a new version exists.
  if (!found.hasUpdate || installKind() === 'manual') return;
  // A version that already failed to install is not retried on a timer: it
  // would stop the service every hour. The button in settings still can.
  const last = lastUpgrade();
  if (last?.version === found.latestVersion && last.ok === false) return;
  startUpgrade();
}

let timer: NodeJS.Timeout | null = null;
let first: NodeJS.Timeout | null = null;

export function startUpdateChecker(): void {
  if (timer) return;
  // Not at the very start: let the service come up (and a just-finished
  // upgrade settle) before the first look.
  const delay = Number(process.env.UPDATE_FIRST_CHECK_MS) || 2 * 60_000;
  first = setTimeout(() => void round().catch(() => null), delay);
  timer = setInterval(() => void round().catch(() => null), CHECK_EVERY_MS);
}

export function stopUpdateChecker(): void {
  if (first) clearTimeout(first);
  if (timer) clearInterval(timer);
  first = timer = null;
}
