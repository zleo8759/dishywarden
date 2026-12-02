// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newestEpochMs, tleEpochMs } from './fetcher.js';

const L1 = (epoch: string) => `1 44713U 19074A   ${epoch}  .00001234  00000-0  12345-3 0  9991`;

test('tleEpochMs reads the element epoch from line 1', () => {
  // Day 1.5 of 2026 = 1 January 2026, 12:00 UTC.
  assert.equal(tleEpochMs(L1('26001.50000000')), Date.UTC(2026, 0, 1, 12));
  // Day 330 of 2026 = 26 November.
  assert.equal(tleEpochMs(L1('26330.00000000')), Date.UTC(2026, 10, 26));
  // Two-digit years from 57 up are 19xx.
  assert.equal(tleEpochMs(L1('98001.00000000')), Date.UTC(1998, 0, 1));
  assert.equal(tleEpochMs('1 garbage'), null);
});

test('newestEpochMs takes the latest epoch of a set', () => {
  const set = ['26100.00000000', '26330.25000000', '26200.00000000'].map((e, i) => ({
    n: 'SAT-' + i,
    l1: L1(e),
    l2: '2 44713',
  }));
  assert.equal(newestEpochMs(set), Date.UTC(2026, 10, 26, 6));
  assert.equal(newestEpochMs([]), null);
});
