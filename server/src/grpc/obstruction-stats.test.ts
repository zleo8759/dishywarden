// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeObstructionStats } from './obstruction-stats.js';

const grid = (n: number, fill: number) =>
  Array.from({ length: n }, () => Array.from({ length: n }, () => fill));

test('an all-clear sky is 0 obstructed and 100% clear', () => {
  const s = computeObstructionStats({ ts: 0, rows: 5, cols: 5, matrix: grid(5, 0) });
  assert.deepEqual(s, { overall: 0, clearPct: 1 });
});

test('a fully obstructed sky is 1 obstructed and 0% clear', () => {
  const s = computeObstructionStats({ ts: 0, rows: 5, cols: 5, matrix: grid(5, 1) });
  assert.deepEqual(s, { overall: 1, clearPct: 0 });
});

test('corner cells outside the inscribed circle are ignored', () => {
  const matrix = grid(5, 0);
  for (const [r, c] of [
    [0, 0],
    [0, 4],
    [4, 0],
    [4, 4],
  ]) {
    matrix[r][c] = 1;
  }
  const s = computeObstructionStats({ ts: 0, rows: 5, cols: 5, matrix });
  assert.deepEqual(s, { overall: 0, clearPct: 1 });
});

test('the mean and clear fraction cover in-circle cells only', () => {
  // 3x3: radius 1 keeps the centre and its four edge neighbours (5 cells).
  const matrix = grid(3, 0);
  matrix[1][1] = 1;
  const s = computeObstructionStats({ ts: 0, rows: 3, cols: 3, matrix });
  assert.equal(s.overall, 1 / 5);
  assert.equal(s.clearPct, 4 / 5);
});

test('negative and non-numeric cells are skipped, and an empty map yields zeros', () => {
  const matrix = grid(3, 0) as unknown as number[][];
  matrix[1][1] = -1;
  matrix[0][1] = Number.NaN;
  const s = computeObstructionStats({ ts: 0, rows: 3, cols: 3, matrix });
  assert.deepEqual(s, { overall: 0, clearPct: 1 });

  assert.deepEqual(computeObstructionStats({ ts: 0, rows: 3, cols: 3, matrix: [] }), {
    overall: 0,
    clearPct: 0,
  });
});
