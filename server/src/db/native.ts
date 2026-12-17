// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** What a platform package says about the SQLite binary it carries. */
interface PlatformSqlite {
  binding: string;
  version: string;
}

/**
 * Pick the native SQLite module to load.
 *
 * The platform package (see scripts/platform.mjs) carries the better-sqlite3
 * binary for its OS + CPU. It is used when it was built from the same
 * better-sqlite3 version as the JS installed here. Otherwise better-sqlite3
 * falls back to its own prebuilt binary (`undefined`), which an npm install
 * has and a portable main package does not: there the mismatch is an error
 * that says which package to update.
 */
export function chooseSqliteBinding(
  platformSqlite: PlatformSqlite | null | undefined,
  installedVersion: string,
  ownPrebuild: boolean,
): string | undefined {
  if (platformSqlite?.version === installedVersion) return platformSqlite.binding;
  if (ownPrebuild) return undefined;
  if (platformSqlite)
    throw new Error(
      `The platform package carries the SQLite module for better-sqlite3 ${platformSqlite.version}, ` +
        `but this DishyWarden uses better-sqlite3 ${installedVersion}. Update the platform package.`,
    );
  // No platform package and no prebuild: let better-sqlite3 report it.
  return undefined;
}

/** Resolve the binding for this process; see chooseSqliteBinding. */
export async function sqliteNativeBinding(): Promise<string | undefined> {
  const require = createRequire(import.meta.url);
  const manifest = require.resolve('better-sqlite3/package.json');
  const installed = JSON.parse(readFileSync(manifest, 'utf8')).version as string;
  const libc =
    process.platform === 'linux' && !(process.report.getReport() as any).header.glibcVersionRuntime
      ? 'linuxmusl'
      : process.platform;
  const own = existsSync(join(dirname(manifest), 'prebuilds', `${libc}-${process.arch}.node`));

  // scripts/platform.mjs sits at the package root in every layout (source tree,
  // npm package, portable app), three levels above this file.
  const loader = new URL('../../../scripts/platform.mjs', import.meta.url);
  const { loadPlatform } = (await import(loader.href)) as {
    loadPlatform: () => Promise<{ sqlite?: PlatformSqlite | null } | null>;
  };
  return chooseSqliteBinding((await loadPlatform())?.sqlite, installed, own);
}
