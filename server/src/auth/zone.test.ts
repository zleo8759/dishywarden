// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clientIpOf,
  isLoopbackIp,
  normalizeIp,
  parseNetworks,
  trustedProxyCheck,
  zoneOf,
} from './zone.js';

test('normalizeIp unwraps mapped IPv4, brackets and zone ids', () => {
  assert.equal(normalizeIp('::ffff:192.168.1.5'), '192.168.1.5');
  assert.equal(normalizeIp('[::1]'), '::1');
  assert.equal(normalizeIp('FE80::1%eth0'), 'fe80::1');
  assert.equal(normalizeIp(undefined), '');
});

test('loopback is local, in every spelling', () => {
  for (const ip of ['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1']) {
    assert.equal(zoneOf(ip), 'local', ip);
    assert.ok(isLoopbackIp(ip), ip);
  }
});

test('private networks are lan', () => {
  for (const ip of [
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.1.100',
    '::ffff:192.168.100.1',
    '100.64.0.1', // carrier-grade NAT / Tailscale
    '100.127.255.254',
    '169.254.1.1',
    'fd7a:115c:a1e0::1', // ULA (Tailscale IPv6)
    'fe80::1%en0',
  ]) {
    assert.equal(zoneOf(ip), 'lan', ip);
  }
});

test('public and unparsable addresses are remote', () => {
  for (const ip of [
    '8.8.8.8',
    '172.32.0.1', // just outside 172.16/12
    '100.128.0.1', // just outside 100.64/10
    '2001:db8::1',
    '2a0d:3344::5',
    '',
    'localhost',
    'not-an-ip',
    undefined,
  ]) {
    assert.equal(zoneOf(ip), 'remote', String(ip));
  }
});

test('TRUSTED_NETWORKS adds lan ranges; bad entries are skipped and reported', () => {
  const bad: string[] = [];
  const extra = parseNetworks(
    '203.0.113.0/24, 2001:db8::/32, nonsense, 1.2.3.4/40, 198.51.100.7',
    (e) => bad.push(e),
  );
  assert.deepEqual(bad, ['nonsense', '1.2.3.4/40']);
  assert.equal(zoneOf('203.0.113.9', extra), 'lan');
  assert.equal(zoneOf('2001:db8:1::1', extra), 'lan');
  assert.equal(zoneOf('198.51.100.7', extra), 'lan');
  assert.equal(zoneOf('198.51.100.8', extra), 'remote');
});

test('clientIpOf believes X-Forwarded-For only from trusted proxies', () => {
  const trusted = trustedProxyCheck(parseNetworks('127.0.0.1, 10.0.0.0/8'));
  // Not a proxy: the header is ignored, whatever it claims.
  assert.equal(clientIpOf('8.8.8.8', '127.0.0.1', trusted), '8.8.8.8');
  // Through a trusted proxy: the nearest untrusted hop is the client.
  assert.equal(clientIpOf('127.0.0.1', '8.8.8.8', trusted), '8.8.8.8');
  // A client-supplied first hop cannot win over what the proxy appended.
  assert.equal(clientIpOf('127.0.0.1', '127.0.0.1, 8.8.8.8', trusted), '8.8.8.8');
  // A chain of trusted proxies is walked through.
  assert.equal(clientIpOf('127.0.0.1', '9.9.9.9, 10.1.1.1', trusted), '9.9.9.9');
  // Repeated headers count as one list.
  assert.equal(clientIpOf('127.0.0.1', ['1.1.1.1', '10.2.2.2'], trusted), '1.1.1.1');
});

test('with no trusted proxies the socket is always the client', () => {
  const none = trustedProxyCheck(parseNetworks(''));
  assert.equal(clientIpOf('127.0.0.1', '8.8.8.8', none), '127.0.0.1');
  assert.equal(clientIpOf('::ffff:192.168.1.2', undefined, none), '192.168.1.2');
});
