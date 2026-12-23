// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Source packager: archives the project's SOURCE tree (no build output, no
// deps, no runtime data, no secrets). Where pack.mjs ships a compiled
// production bundle (server/dist + static web, no .ts), this one ships the
// .ts/.js/.css/.html/.sql/.md sources + configs so a developer can build and
// run from source. The include/exclude rule mirrors .gitignore — what git would
// track IS source; what git ignores (node_modules, dist, dist-pack, data,
// *.db*, .env, .mxDev, _pdf_extract.txt, .DS_Store) is dropped. Note .env is
// excluded but .env.example is kept; server/data/ is runtime data except the
// bundled TLE snapshot, which git tracks and the packages ship, so it is kept.
//
// Output: dist-pack/dishywarden-<ver>-src.{zip|tar.gz} (zip on Windows, tar.gz
// elsewhere), written by scripts/lib/archive.mjs like pack.mjs.
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { listTree, writeTarGz, writeZip } from './lib/archive.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)); // repo scripts/
const root = path.resolve(here, '..'); // repo root
const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const ver = rootPkg.version;
const distPack = path.join(root, 'dist-pack');
const stagingName = `dishywarden-${ver}-src`;
const staging = path.join(distPack, stagingName);

const log = (m) => console.log(m);

// Directory names that are never source (matched at any depth). dist-pack is
// listed so the staging output itself is never walked/copied.
const IGNORED_DIRS = new Set([
  'node_modules',
  'dist',
  'dist-pack',
  'data',
  '.git',
  '.mxDev',
  '.idea',
  '.vscode-cache',
  '.package-smoke',
  '.npm-test-cache',
  '.claude',
]);
// Exact filenames to drop (the real .env holds secrets; .env.example survives).
const IGNORED_FILES = new Set(['.env', '.DS_Store', '_pdf_extract.txt', 'Thumbs.db']);
const isIgnoredFile = (base) =>
  IGNORED_FILES.has(base) ||
  base.endsWith('.db') ||
  base.endsWith('.db-wal') ||
  base.endsWith('.db-shm') ||
  base.endsWith('.log');

// Walk the source tree, collecting [src, relSegments] for every kept file.
const files = [];
const walk = (dir) => {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    console.warn(`[pack-src] skip (unreadable): ${path.relative(root, dir)}`);
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      walk(path.join(dir, entry.name));
    } else if (entry.isFile()) {
      if (isIgnoredFile(entry.name)) continue;
      files.push({
        src: path.join(dir, entry.name),
        rel: path.relative(root, dir).split(path.sep),
      });
    }
    // symlinks are skipped — avoids accidentally following node_modules links.
  }
};
walk(root);
// The one tracked file under a data/ folder (see .gitignore): without it a
// package built from this source would ship no TLE snapshot.
const SNAPSHOT = path.join(root, 'server', 'data', 'starlink_tle_snapshot.txt');
if (fs.existsSync(SNAPSHOT)) files.push({ src: SNAPSHOT, rel: ['server', 'data'] });

// ---- Stage ------------------------------------------------------------------
log(`=> Staging ${files.length} source files into ${stagingName}/ ...`);
fs.rmSync(staging, { recursive: true, force: true });
fs.mkdirSync(staging, { recursive: true });

// Per-file copy (single-file fs.cpSync) so the filter is exact — no recursive
// cpSync that could re-pull a dist/node_modules we just excluded.
let copied = 0;
const topDirs = new Set();
for (const { src, rel } of files) {
  const dst = path.join(staging, ...rel, path.basename(src));
  fs.mkdirSync(path.join(staging, ...rel), { recursive: true });
  fs.cpSync(src, dst);
  copied++;
  if (rel.length) topDirs.add(rel[0]);
}

// ---- Archive ----------------------------------------------------------------
log('=> Archiving...');
fs.mkdirSync(distPack, { recursive: true });
// Shell scripts stay executable whatever host this runs on.
const entries = listTree(staging, stagingName, { exec: (rel) => rel.endsWith('.sh') });
let archive;
if (process.platform === 'win32') {
  archive = `${staging}.zip`;
  writeZip(archive, entries);
} else {
  archive = `${staging}.tar.gz`;
  await writeTarGz(archive, entries);
}

const sizeMB = (fs.statSync(archive).size / (1024 * 1024)).toFixed(2);
log('');
log('Done.');
log(`  staged:   ${staging}`);
log(`  archive:  ${archive}  (${sizeMB} MB)`);
log(`  files:    ${copied}`);
log(`  top dirs: ${[...topDirs].sort().join(', ')}`);
