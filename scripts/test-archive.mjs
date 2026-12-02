// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Round-trips scripts/lib/archive.mjs through the system unzip/tar: content,
// long paths, non-ASCII names and the executable bit must survive.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listTree, writeTarGz, writeZip } from './lib/archive.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-archive-'));
try {
  const src = path.join(tmp, 'src');
  const deep = path.join(src, ...Array.from({ length: 12 }, (_, i) => `directory-level-${i}`));
  const longName = 'n'.repeat(120) + '.txt'; // too long for ustar's name field
  const files = {
    'run.sh': '#!/bin/sh\necho ok\n',
    'empty.txt': '',
    '说明 文件.txt': '中文内容\n',
    'data/blob.bin': Buffer.from(Array.from({ length: 70_000 }, (_, i) => (i * 31) % 251)),
    [path.relative(src, path.join(deep, 'leaf.txt')).split(path.sep).join('/')]: 'deep\n',
    [`long/${longName}`]: 'long\n',
  };
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(src, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  fs.mkdirSync(path.join(src, 'empty-dir'));

  const entries = listTree(src, 'pkg', { exec: (rel) => rel === 'run.sh' });
  assert.ok(entries.some((e) => e.name === 'pkg/empty-dir/' && e.dir));

  const check = (label, dir) => {
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(dir, 'pkg', ...rel.split('/'));
      assert.deepEqual(fs.readFileSync(abs), Buffer.from(content), `${label}: ${rel}`);
      if (process.platform !== 'win32') {
        const x = (fs.statSync(abs).mode & 0o111) !== 0;
        assert.equal(x, rel === 'run.sh', `${label}: x bit of ${rel}`);
      }
    }
    assert.ok(fs.statSync(path.join(dir, 'pkg', 'empty-dir')).isDirectory(), `${label}: dir`);
  };
  const run = (cmd, args) => {
    const r = spawnSync(cmd, args, { encoding: 'utf8' });
    assert.equal(r.status, 0, `${cmd} ${args.join(' ')}\n${r.stderr || r.error}`);
  };

  const tgz = path.join(tmp, 'a.tar.gz');
  await writeTarGz(tgz, entries);
  const tarOut = path.join(tmp, 'tar-out');
  fs.mkdirSync(tarOut);
  run('tar', ['-xzf', tgz, '-C', tarOut]);
  check('tar.gz', tarOut);

  const zip = path.join(tmp, 'a.zip');
  writeZip(zip, entries);
  const zipOut = path.join(tmp, 'zip-out');
  fs.mkdirSync(zipOut);
  // bsdtar (Windows 10+, macOS) reads zip; elsewhere use unzip.
  if (process.platform === 'linux') run('unzip', ['-q', zip, '-d', zipOut]);
  else run('tar', ['-xf', zip, '-C', zipOut]);
  check('zip', zipOut);

  if (process.platform !== 'win32') {
    const link = path.join(src, 'link');
    fs.symlinkSync('run.sh', link);
    assert.throws(() => listTree(src, 'pkg'), /symlink/);
  }
  console.log('archive round-trip OK (tar.gz + zip)');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
