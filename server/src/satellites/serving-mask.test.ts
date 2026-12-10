// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cellAt, judge, maskFromMap } from './serving-mask.js';
import { buildTimes, CYCLE_OFFSET_MS } from './switches.js';
import type { ObstructionMap } from '../grpc/client.js';

const DEG = Math.PI / 180;
const N = 61;
const C = (N - 1) / 2;

/** North-up map: everything clear except an obstructed patch due south at
 *  30-50° elevation; the zenith cell is unmeasured. */
function map(extra: Partial<ObstructionMap> = {}): ObstructionMap {
  const matrix = Array.from({ length: N }, () => new Array<number>(N).fill(0));
  for (let r = 0; r < N; r++)
    for (let c = 0; c < N; c++) {
      const dx = c - C;
      const dy = C - r;
      const el = 90 * (1 - Math.hypot(dx, dy) / C);
      const az = ((Math.atan2(dx, dy) / DEG + 360) % 360) as number;
      if (Math.abs(az - 180) < 20 && el > 30 && el < 50) matrix[r][c] = 1;
    }
  matrix[C][C] = -1;
  return { ts: 1, rows: N, cols: N, matrix, referenceFrame: 'FRAME_EARTH', ...extra };
}

test('cellAt reads the north-up fisheye: south patch blocked, north clear, zenith unmeasured', () => {
  const m = map().matrix;
  assert.equal(cellAt(m, 180 * DEG, 40 * DEG), 1);
  assert.equal(cellAt(m, 0, 40 * DEG), 0);
  assert.equal(cellAt(m, 0, 90 * DEG), -1);
  assert.equal(cellAt(m, 0, -5 * DEG), -1); // below the horizon
});

test('judge: obstructed cell, outside the field of view, unmeasured and no mask', () => {
  const mask = maskFromMap(map({ fov: { azDeg: 0, elDeg: 60, maxThetaDeg: 80 } }), 'g1');
  assert.ok(mask);
  assert.equal(judge(mask, 180 * DEG, 45 * DEG), 'obstructed'); // 75° off the boresight
  assert.equal(judge(mask, 0, 40 * DEG), 'ok');
  assert.equal(judge(mask, 0, 90 * DEG), 'ok'); // unmeasured is allowed
  // 140° off a north-facing boresight at 60°: south at 20° elevation.
  assert.equal(judge(mask, 180 * DEG, 20 * DEG), 'outOfView');
  assert.equal(judge(null, 180 * DEG, 40 * DEG), 'ok');
});

test('maskFromMap: no mask from a map still in the dish frame, or no map', () => {
  assert.equal(maskFromMap(map({ referenceFrame: 'FRAME_UT' }), 'g'), null);
  assert.equal(maskFromMap(null, 'g'), null);
  const m = maskFromMap(map(), 'g');
  assert.equal(m?.fov, null); // FRAME_EARTH: map filter only
});

test('switch ticks sit on :12/:27/:42/:57', () => {
  const minute = Date.UTC(2026, 11, 10, 10, 0, 0);
  const times = buildTimes(minute, minute + 60_000, 15_000);
  assert.deepEqual(
    times.map((t) => new Date(t).getUTCSeconds()),
    [12, 27, 42, 57],
  );
  assert.equal(CYCLE_OFFSET_MS, 12_000);
});
