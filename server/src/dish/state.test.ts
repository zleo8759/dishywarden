// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DishStatus } from '../grpc/client.js';
import { deriveDishState, withDishState } from './state.js';

const router = [{ name: 'Router-A' }];

test('a dish up for less than a minute is BOOTING, whatever else it reports', () => {
  assert.equal(deriveDishState({ uptimeS: 30 }), 'BOOTING');
  assert.equal(deriveDishState({ uptimeS: 59, downlinkBps: 5e6, routers: router }), 'BOOTING');
});

test('downlink throughput means ONLINE', () => {
  assert.equal(deriveDishState({ uptimeS: 3600, downlinkBps: 1 }), 'ONLINE');
  assert.equal(deriveDishState({ uptimeS: 60, downlinkBps: 5e6, routers: [] }), 'ONLINE');
  // Unknown uptime does not veto a link that is passing data.
  assert.equal(deriveDishState({ downlinkBps: 5e6 }), 'ONLINE');
});

test('no downlink with a router attached is SEARCHING', () => {
  assert.equal(deriveDishState({ uptimeS: 3600, routers: router }), 'SEARCHING');
  assert.equal(deriveDishState({ uptimeS: 3600, downlinkBps: 0, routers: router }), 'SEARCHING');
});

test('no downlink and no router after a minute of uptime is OFFLINE', () => {
  assert.equal(deriveDishState({ uptimeS: 60 }), 'OFFLINE');
  assert.equal(deriveDishState({ uptimeS: 3600, downlinkBps: 0, routers: [] }), 'OFFLINE');
});

test('an unknown uptime is never reported as OFFLINE', () => {
  assert.equal(deriveDishState({}), 'SEARCHING');
  assert.equal(deriveDishState({ uptimeS: 0, routers: [] }), 'SEARCHING');
});

test('withDishState fills a missing state and keeps an existing one', () => {
  const bare: DishStatus = { ts: 1, uptimeS: 3600, downlinkBps: 5e6 };
  const filled = withDishState(bare);
  assert.equal(filled.state, 'ONLINE');
  assert.equal(bare.state, undefined); // input is not mutated

  const fromAgent: DishStatus = { ts: 1, uptimeS: 3600, downlinkBps: 5e6, state: 'SEARCHING' };
  assert.equal(withDishState(fromAgent), fromAgent);
});

test('withDishState passes an empty sample through', () => {
  assert.equal(withDishState(null), null);
  assert.equal(withDishState(undefined), undefined);
});
