// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// The one place the main package reaches platform-specific code.
//
// Everything that differs per operating system lives in a platform package,
// one per OS + CPU: dishywarden-platform-<os>-<arch> (e.g. -darwin-arm64,
// -win32-x64). The main package is identical on every platform and calls
// whichever one is installed through the same interface:
//
//   api        number   interface version; must equal PLATFORM_API below
//   os         string   process.platform value the package is for
//   sqlite     { binding, version } | null   the better-sqlite3 native module for
//              this OS + CPU: absolute path of the .node file and the
//              better-sqlite3 version it belongs to (server/src/db/native.ts
//              loads it only for that version)
//   autostart  { enable(ctx), disable(ctx), status(ctx) } -> boolean (enabled?)
//              ctx = { home, execPath, launcher }: the user's home directory,
//              the Node binary and the start.mjs to run at login
//
// Where a platform package is looked for, in order:
//   1. ../platform next to the main package — the portable layout, where the
//      platform archive is unpacked beside app/;
//   2. the npm package of that name — installed automatically by npm as an
//      optional dependency matching this OS and CPU;
//   3. scripts/platform/<os>.mjs — a source checkout, where nothing is packaged.
// A platform with no package (e.g. FreeBSD) gets null: the app runs, and the
// features behind this interface report themselves unavailable.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

export const PLATFORM_API = 2;
export const platformPackageName = (os, arch) => `dishywarden-platform-${os}-${arch}`;
// The name up to 0.11.0. A portable upgrade replaces app/ only, so a folder
// installed then keeps a platform/ of this name beside every later app/.
const oldPlatformPackageName = (os, arch) => `sl-monitor-platform-${os}-${arch}`;

const here = path.dirname(fileURLToPath(import.meta.url)); // <main>/scripts

function check(mod, name, os) {
  if (mod.api !== PLATFORM_API)
    throw new Error(
      `${name} implements platform interface v${mod.api}, but this DishyWarden needs v${PLATFORM_API}. ` +
        'Update the platform package and the main package to matching versions.',
    );
  if (mod.os !== os) throw new Error(`${name} is for ${mod.os}, not ${os}.`);
  return mod;
}

/** The platform package for this (or the given) OS + CPU, or null if there is none. */
export async function loadPlatform(os = process.platform, arch = process.arch) {
  const name = platformPackageName(os, arch);

  const sibling = path.resolve(here, '..', '..', 'platform');
  const manifest = path.join(sibling, 'package.json');
  const found = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')).name : null;
  if (found === name || found === oldPlatformPackageName(os, arch)) {
    return check(await import(pathToFileURL(path.join(sibling, 'index.mjs')).href), found, os);
  }

  try {
    return check(await import(name), name, os);
  } catch (err) {
    if (err.code !== 'ERR_MODULE_NOT_FOUND') throw err;
  }

  const source = path.join(here, 'platform', `${os}.mjs`);
  if (existsSync(source)) return check(await import(pathToFileURL(source).href), name, os);
  return null;
}
