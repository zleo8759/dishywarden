// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attitudeFromStatus, needsEarthFrame, toEarthFrame } from './obstruction-frame.js';
import type { ObstructionMap } from './client.js';

const N = 61; // 61 x 61 grid, centre (30, 30), R = 30
const C = (N - 1) / 2;

/** A map with every cell unmeasured except one, set to 1 (obstructed). */
function onePixel(r: number, c: number, extra: Partial<ObstructionMap>): ObstructionMap {
  const matrix = Array.from({ length: N }, () => new Array<number>(N).fill(-1));
  matrix[r][c] = 1;
  return { ts: 0, rows: N, cols: N, matrix, ...extra };
}

/** Earth-frame (azimuth, elevation) of the obstructed cells of a resampled map. */
function hits(m: ObstructionMap): Array<{ az: number; el: number }> {
  const out: Array<{ az: number; el: number }> = [];
  m.matrix.forEach((row, r) =>
    row.forEach((v, c) => {
      if (v !== 1) return;
      const dx = c - C;
      const dy = C - r;
      out.push({
        az: ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360,
        el: 90 * (1 - Math.hypot(dx, dy) / C),
      });
    }),
  );
  return out;
}

test('FRAME_UT: the grid centre is the boresight', () => {
  const m = toEarthFrame(onePixel(C, C, { referenceFrame: 'FRAME_UT', maxThetaDeg: 80 }), {
    azDeg: 0,
    elDeg: 60,
  });
  assert.equal(m.referenceFrame, 'FRAME_EARTH');
  assert.equal(m.sourceFrame, 'FRAME_UT');
  const h = hits(m);
  assert.ok(h.length > 0);
  for (const p of h) {
    assert.ok(p.az < 8 || p.az > 352, `az ${p.az}`);
    assert.ok(Math.abs(p.el - 60) < 4, `el ${p.el}`);
  }
});

test('FRAME_UT: the top of the grid points at the boresight azimuth, right is clockwise', () => {
  // Flat dish (boresight at the zenith) facing east: the grid's top is east,
  // its right edge south. Pixels 28 of 30 out = 74.7° off axis = 15.3° elevation.
  const top = hits(
    toEarthFrame(onePixel(2, C, { referenceFrame: 'FRAME_UT', maxThetaDeg: 80 }), {
      azDeg: 90,
      elDeg: 90,
    }),
  );
  const right = hits(
    toEarthFrame(onePixel(C, N - 3, { referenceFrame: 'FRAME_UT', maxThetaDeg: 80 }), {
      azDeg: 90,
      elDeg: 90,
    }),
  );
  assert.ok(top.length && right.length);
  for (const p of top)
    assert.ok(Math.abs(p.az - 90) < 6 && Math.abs(p.el - 15.3) < 4, JSON.stringify(p));
  for (const p of right)
    assert.ok(Math.abs(p.az - 180) < 6 && Math.abs(p.el - 15.3) < 4, JSON.stringify(p));
});

test('FRAME_EARTH with maxThetaDeg 80: rescaled to a 90° rim, below 10° unmeasured', () => {
  const src = onePixel(2, C, { referenceFrame: 'FRAME_EARTH', maxThetaDeg: 80 });
  assert.equal(needsEarthFrame(src), true);
  const m = toEarthFrame(src);
  for (const p of hits(m)) assert.ok(p.az < 6 || p.az > 354, `az ${p.az}`);
  for (const p of hits(m)) assert.ok(Math.abs(p.el - 15.3) < 4, `el ${p.el}`);
  // Below 10° elevation there is no data.
  assert.equal(m.matrix[C][0], -1);
});

test('maps already in the consumers frame, or FRAME_UT without a boresight, pass through', () => {
  const plain = onePixel(C, C, {});
  assert.equal(needsEarthFrame(plain), false);
  const ut = onePixel(C, C, { referenceFrame: 'FRAME_UT', maxThetaDeg: 80 });
  assert.equal(toEarthFrame(ut), ut);
});

test('attitudeFromStatus prefers alignmentStats and needs both angles', () => {
  assert.deepEqual(
    attitudeFromStatus({
      alignmentStats: { boresightAzimuthDeg: -56, boresightElevationDeg: 70 },
      boresightAzimuthDeg: 1,
      boresightElevationDeg: 2,
    }),
    { azDeg: -56, elDeg: 70 },
  );
  assert.deepEqual(attitudeFromStatus({ boresightAzimuthDeg: 10, boresightElevationDeg: 80 }), {
    azDeg: 10,
    elDeg: 80,
  });
  assert.equal(attitudeFromStatus({ boresightAzimuthDeg: 10 }), undefined);
  assert.equal(attitudeFromStatus(undefined), undefined);
});
