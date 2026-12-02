// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Render the sidebar brand mark (web/index.html .sidebar-brand svg) into a
// Windows .ico, so the repo needs no binary icon. The mark is simple geometry in
// a 32x32 viewBox: a ring (r=14, stroke 2), a center dot (r=4) and four 1.5-wide
// ticks. Each size is supersampled 4x4 for anti-aliasing and stored as PNG,
// which Windows Vista+ reads inside .ico files.
import zlib from 'node:zlib';

const GREEN = [0x22, 0xc5, 0x5e];
const SS = 4; // supersamples per axis

function inMark(x, y) {
  const d = Math.hypot(x - 16, y - 16);
  if (Math.abs(d - 14) <= 1 || d <= 4) return true;
  const h = 0.75; // half of stroke-width 1.5
  const onV = Math.abs(x - 16) <= h && ((y >= 2 && y <= 8) || (y >= 24 && y <= 30));
  const onH = Math.abs(y - 16) <= h && ((x >= 2 && x <= 8) || (x >= 24 && x <= 30));
  return onV || onH;
}

function rgba(size) {
  const px = Buffer.alloc(size * size * 4);
  const scale = 32 / size;
  for (let py = 0; py < size; py++) {
    for (let pxl = 0; pxl < size; pxl++) {
      let hit = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          if (inMark((pxl + (sx + 0.5) / SS) * scale, (py + (sy + 0.5) / SS) * scale)) hit++;
        }
      }
      const o = (py * size + pxl) * 4;
      px[o] = GREEN[0];
      px[o + 1] = GREEN[1];
      px[o + 2] = GREEN[2];
      px[o + 3] = Math.round((255 * hit) / (SS * SS));
    }
  }
  return px;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(size) {
  const raw = rgba(size);
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    rows[y * (size * 4 + 1)] = 0; // filter: none
    raw.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Build a multi-size .ico (PNG entries) and return its bytes. */
export function makeIcon(sizes = [16, 24, 32, 48, 64, 128, 256]) {
  const images = sizes.map(png);
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(sizes.length, 4);
  const dir = Buffer.alloc(16 * sizes.length);
  let offset = header.length + dir.length;
  sizes.forEach((s, i) => {
    const e = i * 16;
    dir[e] = s >= 256 ? 0 : s; // 0 means 256
    dir[e + 1] = s >= 256 ? 0 : s;
    dir.writeUInt16LE(1, e + 4); // color planes
    dir.writeUInt16LE(32, e + 6); // bits per pixel
    dir.writeUInt32LE(images[i].length, e + 8);
    dir.writeUInt32LE(offset, e + 12);
    offset += images[i].length;
  });
  return Buffer.concat([header, dir, ...images]);
}
