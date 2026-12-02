// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// The platform packages the packagers build (see scripts/platform.mjs for what
// a platform package is and how the main package finds it).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { platformPackageName } from '../platform.mjs';

const sources = fileURLToPath(new URL('../platform/', import.meta.url));

export const PLATFORMS = [
  { os: 'win32', arch: 'x64' },
  { os: 'win32', arch: 'arm64' },
  { os: 'darwin', arch: 'arm64' },
  { os: 'darwin', arch: 'x64' },
];

/** optionalDependencies for the main package: npm installs the one that matches. */
export const platformDependencies = (version) =>
  Object.fromEntries(PLATFORMS.map((p) => [platformPackageName(p.os, p.arch), version]));

/**
 * Write a platform package into `dir`: package.json restricted to one OS + CPU,
 * index.mjs (the implementation of the platform interface) and native/ with the
 * better-sqlite3 binary for that OS + CPU. The result is a publishable npm
 * package; the portable packagers unpack the same files.
 *
 * `betterSqlite3` is the installed better-sqlite3 package directory the binary
 * is taken from; its version is recorded so the main package only loads the
 * binary with the matching JS.
 */
export function writePlatformPackage(dir, { os, arch, version, betterSqlite3 }) {
  const name = platformPackageName(os, arch);
  const prebuild = path.join(betterSqlite3, 'prebuilds', `${os}-${arch}.node`);
  if (!fs.existsSync(prebuild))
    throw new Error(`better-sqlite3 has no prebuild for ${os}-${arch}.`);
  fs.mkdirSync(path.join(dir, 'native'), { recursive: true });
  fs.copyFileSync(path.join(sources, `${os}.mjs`), path.join(dir, 'index.mjs'));
  fs.copyFileSync(prebuild, path.join(dir, 'native', 'better-sqlite3.node'));
  const sqliteVersion = JSON.parse(
    fs.readFileSync(path.join(betterSqlite3, 'package.json'), 'utf8'),
  ).version;
  fs.writeFileSync(
    path.join(dir, 'native', 'manifest.json'),
    JSON.stringify({ sqlite: { file: 'better-sqlite3.node', version: sqliteVersion } }, null, 2) +
      '\n',
  );
  const pkg = {
    name,
    version,
    description: `DishyWarden platform package for ${os} ${arch}`,
    type: 'module',
    main: 'index.mjs',
    exports: './index.mjs',
    files: ['index.mjs', 'native/'],
    os: [os],
    cpu: [arch],
    engines: { node: '>=22' },
  };
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
  return name;
}
