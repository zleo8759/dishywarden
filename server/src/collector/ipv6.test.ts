// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { ipv6FirstLookup, orderIpv6First } from './ipv6.js';

test('orderIpv6First puts IPv6 before IPv4', () => {
  const mixed = [
    { address: '203.0.113.1', family: 4 },
    { address: '2001:db8::1', family: 6 },
    { address: '203.0.113.2', family: 4 },
    { address: '2001:db8::2', family: 6 },
  ];
  assert.deepEqual(
    orderIpv6First(mixed).map((a) => a.address),
    ['2001:db8::1', '2001:db8::2', '203.0.113.1', '203.0.113.2'],
  );
});

test('orderIpv6First is stable within each family and does not mutate its input', () => {
  const input = [
    { address: '198.51.100.9', family: 4 },
    { address: '198.51.100.8', family: 4 },
  ];
  const copy = input.map((a) => ({ ...a }));
  // Only IPv4: order is preserved, not sorted by address.
  assert.deepEqual(
    orderIpv6First(input).map((a) => a.address),
    ['198.51.100.9', '198.51.100.8'],
  );
  assert.deepEqual(input, copy, 'input array is not mutated');
});

test('orderIpv6First handles an empty or single-family list', () => {
  assert.deepEqual(orderIpv6First([]), []);
  assert.deepEqual(
    orderIpv6First([{ address: '2001:db8::1', family: 6 }]).map((a) => a.family),
    [6],
  );
});

test('ipv6FirstLookup returns loopback IPv6-first for localhost', async () => {
  // localhost resolves to ::1 and 127.0.0.1 on a dual-stack host; on an
  // IPv4-only host it yields just 127.0.0.1. Either way IPv6, if present,
  // must come first and IPv4 must still be offered.
  const all = await new Promise<Array<{ address: string; family: number }>>((resolve, reject) => {
    ipv6FirstLookup('localhost', { all: true }, (err, addresses) => {
      if (err) reject(err);
      else resolve(addresses as Array<{ address: string; family: number }>);
    });
  });
  assert.ok(all.length >= 1, 'localhost resolves to at least one address');
  const families = all.map((a) => a.family);
  // No IPv4 appears before an IPv6.
  const firstV4 = families.indexOf(4);
  const lastV6 = families.lastIndexOf(6);
  if (firstV4 !== -1 && lastV6 !== -1) assert.ok(lastV6 < firstV4, 'all IPv6 precede all IPv4');
});
