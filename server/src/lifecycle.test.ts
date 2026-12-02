// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearServiceState,
  isOwnServiceRecord,
  requestShutdown,
  setShutdownHandler,
} from './lifecycle.js';

test('only the record of this instance counts as its own', () => {
  const rec = JSON.stringify({ pid: 1, instance: 'abc', url: 'http://x' });
  assert.equal(isOwnServiceRecord(rec, 'abc'), true);
  assert.equal(isOwnServiceRecord(rec, 'other'), false);
  assert.equal(isOwnServiceRecord(rec, null), false);
  assert.equal(isOwnServiceRecord(rec, undefined), false);
  assert.equal(isOwnServiceRecord(rec, ''), false);
  assert.equal(isOwnServiceRecord('not json', 'abc'), false);
  assert.equal(isOwnServiceRecord('null', 'abc'), false);
  assert.equal(isOwnServiceRecord(JSON.stringify({ instance: 1 }), '1'), false);
});

test('clearServiceState takes no path: it can only remove service.json', () => {
  assert.equal(clearServiceState.length, 1);
  assert.equal(clearServiceState(null), false);
});

test('requestShutdown runs the handler once, after the delay', async () => {
  assert.equal(requestShutdown(0), false); // nothing registered yet
  let calls = 0;
  setShutdownHandler(async () => {
    calls++;
  });
  assert.equal(requestShutdown(10), true);
  assert.equal(requestShutdown(10), true);
  assert.equal(calls, 0);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(calls, 1);
});
