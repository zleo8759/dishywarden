// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  deviceCodeFromDishId,
  dishIdOf,
  forgetDishId,
  noteDishId,
  onDishIdChange,
} from './dish-identity.js';

describe('dish identity', () => {
  it('derives a stable UUID-shaped device code from the dish ID', () => {
    const a = deviceCodeFromDishId('ut01000000-00000000-00abcdef');
    assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(deviceCodeFromDishId(' UT01000000-00000000-00ABCDEF '), a);
    assert.notEqual(deviceCodeFromDishId('ut01000000-00000000-00abcdee'), a);
    assert.ok(!a.includes('abcdef'));
  });

  it('knows a group only after a successful status with an ID', () => {
    forgetDishId();
    const seen: string[] = [];
    const off = onDishIdChange((g) => seen.push(g));
    noteDishId('g1', undefined);
    noteDishId('g1', '  ');
    assert.equal(dishIdOf('g1'), null);
    noteDishId('g1', 'ut-1');
    noteDishId('g1', 'ut-1'); // unchanged: no second notification
    assert.equal(dishIdOf('g1'), 'ut-1');
    noteDishId('g1', 'ut-2');
    assert.deepEqual(seen, ['g1', 'g1']);
    forgetDishId('g1');
    assert.equal(dishIdOf('g1'), null);
    off();
  });
});
