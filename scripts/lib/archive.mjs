// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Archive writers in plain Node, so packaging gives the same result on Windows,
// macOS and Linux and needs neither PowerShell nor a system zip/tar.
//
// Both formats record Unix permissions from the entry list, not from the host
// file system: a package built on Windows still extracts with its launchers
// executable on macOS/Linux.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { once } from 'node:events';

const FILE_MODE = 0o644;
const EXEC_MODE = 0o755;

/**
 * List a directory tree as archive entries, directories before their content.
 * Entry names use '/' and start with `rootName`.
 *   exec(rel)  marks a file executable (rel is the '/'-separated path below dir).
 *              On Unix hosts the file's own x bit counts as well.
 *   skip(rel)  leaves a file or a whole directory out.
 * Symlinks are refused: neither writer stores them, and following one could pull
 * in files from outside the tree.
 */
export function listTree(dir, rootName, { exec = () => false, skip = () => false } = {}) {
  const entries = [{ name: `${rootName}/`, dir: true, mode: EXEC_MODE, mtime: new Date() }];
  const walk = (abs, rel) => {
    const names = fs.readdirSync(abs).sort();
    for (const n of names) {
      const a = path.join(abs, n);
      const r = rel ? `${rel}/${n}` : n;
      if (skip(r)) continue;
      const st = fs.lstatSync(a);
      if (st.isSymbolicLink()) throw new Error(`Cannot archive a symlink: ${a}`);
      if (st.isDirectory()) {
        entries.push({ name: `${rootName}/${r}/`, dir: true, mode: EXEC_MODE, mtime: st.mtime });
        walk(a, r);
      } else if (st.isFile()) {
        const x = exec(r) || (process.platform !== 'win32' && (st.mode & 0o111) !== 0);
        entries.push({
          name: `${rootName}/${r}`,
          file: a,
          mode: x ? EXEC_MODE : FILE_MODE,
          mtime: st.mtime,
        });
      }
    }
  };
  walk(dir, '');
  return entries;
}

// ---- zip --------------------------------------------------------------------

function dosDateTime(d) {
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** Write a .zip (deflate, UTF-8 names, Unix modes). No zip64: 4 GB / 65535 entries. */
export function writeZip(outFile, entries) {
  if (entries.length > 0xffff) throw new Error(`Too many entries for zip: ${entries.length}`);
  const fd = fs.openSync(outFile, 'w');
  const central = [];
  let offset = 0;
  const put = (buf) => {
    fs.writeSync(fd, buf);
    offset += buf.length;
  };
  try {
    for (const e of entries) {
      const name = Buffer.from(e.name, 'utf8');
      const raw = e.dir ? Buffer.alloc(0) : fs.readFileSync(e.file);
      const packed = raw.length ? zlib.deflateRawSync(raw, { level: 9 }) : raw;
      // Store when deflate does not help (already-compressed files).
      const stored = packed.length >= raw.length;
      const data = stored ? raw : packed;
      const crc = raw.length ? zlib.crc32(raw) : 0;
      const { time, date } = dosDateTime(e.mtime);
      const start = offset;

      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4); // version needed
      local.writeUInt16LE(0x0800, 6); // UTF-8 names
      local.writeUInt16LE(stored ? 0 : 8, 8);
      local.writeUInt16LE(time, 10);
      local.writeUInt16LE(date, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(data.length, 18);
      local.writeUInt32LE(raw.length, 22);
      local.writeUInt16LE(name.length, 26);
      put(local);
      put(name);
      put(data);

      const cd = Buffer.alloc(46);
      cd.writeUInt32LE(0x02014b50, 0);
      cd.writeUInt16LE((3 << 8) | 20, 4); // made on Unix: external attrs hold the mode
      cd.writeUInt16LE(20, 6);
      cd.writeUInt16LE(0x0800, 8);
      cd.writeUInt16LE(stored ? 0 : 8, 10);
      cd.writeUInt16LE(time, 12);
      cd.writeUInt16LE(date, 14);
      cd.writeUInt32LE(crc, 16);
      cd.writeUInt32LE(data.length, 20);
      cd.writeUInt32LE(raw.length, 24);
      cd.writeUInt16LE(name.length, 28);
      const type = e.dir ? 0o040000 : 0o100000;
      cd.writeUInt32LE((((type | e.mode) << 16) | (e.dir ? 0x10 : 0)) >>> 0, 38);
      cd.writeUInt32LE(start, 42);
      central.push(cd, name);
      if (offset > 0xffffffff) throw new Error('Archive exceeds the 4 GB zip limit.');
    }
    const cdStart = offset;
    for (const b of central) put(b);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(offset - cdStart, 12);
    end.writeUInt32LE(cdStart, 16);
    put(end);
  } finally {
    fs.closeSync(fd);
  }
}

// ---- tar.gz -----------------------------------------------------------------

function tarHeader(name, { size, mode, mtime, type }) {
  const h = Buffer.alloc(512);
  let base = Buffer.from(name, 'utf8');
  let prefix = Buffer.alloc(0);
  if (base.length > 100) {
    // ustar: split at a '/' into prefix (<=155) + name (<=100).
    for (let i = name.indexOf('/'); i !== -1; i = name.indexOf('/', i + 1)) {
      const p = Buffer.from(name.slice(0, i), 'utf8');
      const b = Buffer.from(name.slice(i + 1), 'utf8');
      if (p.length <= 155 && b.length <= 100 && b.length > 0) {
        prefix = p;
        base = b;
        break;
      }
    }
  }
  if (base.length > 100) return null; // caller falls back to a long-name record
  base.copy(h, 0);
  const octal = (v, len, at) => h.write(v.toString(8).padStart(len - 1, '0') + '\0', at, 'ascii');
  octal(mode, 8, 100);
  octal(0, 8, 108); // uid
  octal(0, 8, 116); // gid
  octal(size, 12, 124);
  octal(Math.floor(mtime.getTime() / 1000), 12, 136);
  h.write('        ', 148, 'ascii'); // checksum field counts as spaces
  h.write(type, 156, 'ascii');
  h.write('ustar\0' + '00', 257, 'ascii');
  prefix.copy(h, 345);
  let sum = 0;
  for (const byte of h) sum += byte;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return h;
}

const pad512 = (n) => Buffer.alloc((512 - (n % 512)) % 512);

/** Write a .tar.gz (ustar; GNU long-name records for paths ustar cannot hold). */
export async function writeTarGz(outFile, entries) {
  const gz = zlib.createGzip({ level: 9 });
  const out = fs.createWriteStream(outFile);
  gz.pipe(out);
  const failed = new Promise((_, reject) => {
    gz.once('error', reject);
    out.once('error', reject);
  });
  const put = async (buf) => {
    if (buf.length && !gz.write(buf)) await Promise.race([once(gz, 'drain'), failed]);
  };
  for (const e of entries) {
    const data = e.dir ? Buffer.alloc(0) : fs.readFileSync(e.file);
    const meta = { size: data.length, mode: e.mode, mtime: e.mtime, type: e.dir ? '5' : '0' };
    let header = tarHeader(e.name, meta);
    if (!header) {
      const long = Buffer.from(e.name + '\0', 'utf8');
      await put(
        tarHeader('././@LongLink', { size: long.length, mode: 0o644, mtime: e.mtime, type: 'L' }),
      );
      await put(long);
      await put(pad512(long.length));
      // Readers take the name from the record above; this one is only a fallback.
      header = tarHeader(e.name.slice(0, 100).replace(/[^\x20-\x7e]/g, '_'), meta);
    }
    await put(header);
    await put(data);
    await put(pad512(data.length));
  }
  await put(Buffer.alloc(1024)); // end-of-archive marker
  gz.end();
  await Promise.race([once(out, 'finish'), failed]);
}
