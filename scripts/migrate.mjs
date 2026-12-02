// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Run database migrations against the compiled server's connection module.
// chdir to server/ so DB_PATH (./data/sl_monitor.db) lands in server/data/,
// matching runtime. Reuses openDb() which applies migrations on open (same
// semantics as the dev `db:migrate` script, but against the compiled JS).
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url)); // .../scripts
const pkgDir = path.resolve(here, '..');
const serverDir = path.resolve(pkgDir, 'server');

process.chdir(serverDir);
// Dynamic import needs a file:// URL on Windows (a bare "D:\..." path is
// rejected as an unsupported URL scheme).
const { openDb } = await import(
  pathToFileURL(path.resolve(serverDir, 'dist/db/connection.js')).href
);
await openDb();
console.log('migrations applied');
process.exit(0);
