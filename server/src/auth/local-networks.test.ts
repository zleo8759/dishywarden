// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zoneOfConnection } from './access.js';
import { defaultGateways, parseLocalNetworks } from './local-networks.js';
import { parseNetworks, trustedProxyCheck, zoneOf } from './zone.js';

const HEAD =
  'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n';
const ROUTES =
  HEAD +
  'eth0\t00000000\t010011AC\t0003\t0\t0\t0\t00000000\t0\t0\t0\n' +
  'eth0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0\n';

test('defaultGateways reads the default route only', () => {
  assert.deepEqual(defaultGateways(ROUTES), ['172.17.0.1']);
  assert.deepEqual(defaultGateways(HEAD), []);
  assert.deepEqual(defaultGateways(''), []);
});

test('LOCAL_NETWORKS: the gateway is this computer, its neighbours are not', () => {
  const local = parseLocalNetworks(
    'gateway, 192.168.65.1',
    () => assert.fail(),
    () => ROUTES,
  );
  assert.equal(zoneOf('172.17.0.1', undefined, local), 'local');
  assert.equal(zoneOf('::ffff:172.17.0.1', undefined, local), 'local');
  assert.equal(zoneOf('192.168.65.1', undefined, local), 'local');
  assert.equal(zoneOf('172.17.0.2', undefined, local), 'lan');
  assert.equal(zoneOf('8.8.8.8', undefined, local), 'remote');
});

test('unset, unknown words and a missing gateway add nothing', () => {
  const bad: string[] = [];
  const note = (e: string) => bad.push(e);
  assert.equal(zoneOf('172.17.0.1', undefined, parseLocalNetworks(undefined, note)), 'lan');
  const none = parseLocalNetworks('gateway, docker', note, () => '');
  assert.deepEqual(bad, ['gateway', 'docker']);
  assert.equal(zoneOf('172.17.0.1', undefined, none), 'lan');
});

test('a trusted proxy without X-Forwarded-For stays remote, even when local', () => {
  const local = parseLocalNetworks('172.17.0.1');
  const proxy = trustedProxyCheck(parseNetworks('172.17.0.1'));
  const none = trustedProxyCheck(parseNetworks(''));
  const zone = (xff: string | undefined, p: (a: string) => boolean) =>
    zoneOfConnection('172.17.0.1', xff, p, undefined, undefined, local);
  assert.equal(zone(undefined, proxy), 'remote');
  assert.equal(zone('8.8.8.8', proxy), 'remote');
  assert.equal(zone(undefined, none), 'local');
});
