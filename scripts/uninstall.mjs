// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// `dishywarden uninstall [--purge]`: take this installation off the computer.
//
//   1. turn off start at login (it would otherwise point at deleted files);
//   2. stop the background service;
//   3. a portable install (app/ beside runtime/ and platform/): delete its
//      files — only the ones the package put there, so anything else the user
//      kept in that folder stays, and the folder goes only when that leaves it
//      empty. An npm or source install is not deleted here: the message says
//      how (npm uninstall -g, or delete the checkout);
//   4. --purge only: delete ~/.config/sl-monitor (database, settings with the
//      stored passwords, logs). Without it the data stays, so a later install
//      picks up where this one left off.
//
// Windows cannot delete a running program, and the Node running this script and
// the DishyWarden.exe waiting for it are both inside the folder, so there the
// files are removed by a detached PowerShell that waits for them to exit.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, rmSync, rmdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** What the portable packagers (scripts/pack-{exe,mac,linux}.mjs) put in the
 *  install folder, plus what a portable upgrade can leave behind. */
export const PORTABLE_ENTRIES = [
  'app',
  'app.new',
  'app.old',
  'runtime',
  'platform',
  'README.txt',
  'DishyWarden.exe',
  'DishyWarden.command',
  'DishyWarden.sh',
  // The launchers' names up to 0.11.0. An upgrade replaces app/ only, so a folder
  // installed then keeps its launcher.
  'SL-Monitor.exe',
  'SL-Monitor.command',
  'SL-Monitor.sh',
];

/** The portable install folder holding the package at `pkgRoot`, or null when
 *  this is not a portable install. */
export function portableFolder(pkgRoot, exists = existsSync) {
  const parent = path.dirname(pkgRoot);
  const node = ['node', 'node.exe'].some((n) => exists(path.join(parent, 'runtime', n)));
  return path.basename(pkgRoot) === 'app' && node && exists(path.join(parent, 'platform'))
    ? parent
    : null;
}

/** Delete the package's entries of a portable folder, then the folder if empty. */
export function removePortableFiles(folder) {
  for (const entry of PORTABLE_ENTRIES) {
    rmSync(path.join(folder, entry), { recursive: true, force: true });
  }
  try {
    if (readdirSync(folder).length === 0) rmdirSync(folder);
  } catch {
    /* already gone, or not ours to remove */
  }
}

const psLiteral = (value) => "'" + value.replaceAll("'", "''") + "'";

/** PowerShell that waits until the folder's programs have exited (up to 10
 *  minutes: a message box of DishyWarden.exe may stay open for a while), then
 *  removes the same entries as removePortableFiles. */
export function windowsCleanupScript(folder) {
  const entries = PORTABLE_ENTRIES.map(psLiteral).join(',');
  return [
    `$dir = ${psLiteral(folder)}`,
    `$entries = @(${entries})`,
    '$deadline = (Get-Date).AddMinutes(10)',
    'do {',
    '  Start-Sleep -Seconds 2',
    '  foreach ($e in $entries) {',
    '    $p = Join-Path $dir $e',
    '    if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction SilentlyContinue }',
    '  }',
    '  $left = @($entries | Where-Object { Test-Path -LiteralPath (Join-Path $dir $_) })',
    '} while ($left.Count -gt 0 -and (Get-Date) -lt $deadline)',
    'if ((Test-Path -LiteralPath $dir) -and -not (Get-ChildItem -LiteralPath $dir -Force)) {',
    '  Remove-Item -LiteralPath $dir -Force -ErrorAction SilentlyContinue',
    '}',
  ].join('\n');
}

function spawnWindowsCleanup(folder) {
  const encoded = Buffer.from(windowsCleanupScript(folder), 'utf16le').toString('base64');
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
    { cwd: tmpdir(), detached: true, stdio: 'ignore', windowsHide: true },
  );
  child.unref();
}

/**
 * Uninstall. Every outside effect can be replaced (tests): `stop` stops the
 * service, `disableAutostart` turns off start at login, `removeFolder` deletes
 * a portable folder. Returns what was done.
 */
export async function uninstall(options = {}) {
  const {
    purge = false,
    pkgRoot = fileURLToPath(new URL('../', import.meta.url)),
    home = homedir(),
    platform = process.platform,
    log = console.log,
  } = options;
  const root = path.resolve(pkgRoot);
  const dataDir = path.join(home, '.config', 'sl-monitor');
  const folder = portableFolder(root);

  const disableAutostart =
    options.disableAutostart ??
    (async () => {
      const { manageAutostart } = await import('./autostart.mjs');
      await manageAutostart('disable');
    });
  const stop =
    options.stop ??
    (async () => {
      const { manageService } = await import('./service.mjs');
      await manageService('stop');
    });
  const removeFolder =
    options.removeFolder ??
    ((dir) => (platform === 'win32' ? spawnWindowsCleanup(dir) : removePortableFiles(dir)));

  // 1. Start at login. Without a platform package there is none to turn off.
  try {
    await disableAutostart();
  } catch (err) {
    log(`Autostart: ${err.message}`);
  }

  // 2. The service. If it cannot be stopped, nothing is deleted.
  await stop();

  // 3. The program files.
  const result = { folder, removed: false, purged: false };
  if (folder) {
    removeFolder(folder);
    result.removed = true;
    log(
      platform === 'win32'
        ? `Program files in ${folder} are removed once this window is closed.`
        : `Removed the program files in ${folder}.`,
    );
  } else if (path.basename(path.dirname(root)) === 'node_modules') {
    log('To remove the program, run: npm uninstall -g dishywarden');
  } else {
    log(`The program files in ${root} were left in place; delete that folder to remove them.`);
  }

  // 4. Data, only when asked.
  if (purge) {
    rmSync(dataDir, { recursive: true, force: true });
    result.purged = true;
    log(`Removed the data, settings and logs in ${dataDir}.`);
  } else if (existsSync(dataDir)) {
    log(
      `Data, settings and logs are kept in ${dataDir} (delete it, or use --purge, to remove them).`,
    );
  }
  log('DishyWarden has been uninstalled.');
  return result;
}
