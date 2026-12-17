// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { lookup as lookupCb } from 'node:dns';
import type { LookupFunction } from 'node:net';

/**
 * Order resolved addresses IPv6-first, keeping each family's own order (a
 * stable sort: family 6 before family 4). Used so a connector tries IPv6
 * before IPv4.
 */
export function orderIpv6First<T extends { family: number }>(addresses: readonly T[]): T[] {
  return [...addresses].sort((a, b) => b.family - a.family);
}

/**
 * A `dns.lookup`-shaped function that resolves every address a name has and
 * returns the IPv6 ones first. Handed to undici's connector so the cloud
 * server is reached over IPv6 when it has an AAAA record; with
 * autoSelectFamily the connector still falls back to IPv4 when IPv6 cannot
 * connect (or the host has no IPv6), so IPv4-only networks keep working.
 */
export const ipv6FirstLookup: LookupFunction = (hostname, options, callback) => {
  lookupCb(hostname, { ...options, all: true as const }, (err, addresses) => {
    if (err) {
      callback(err, [], 0);
      return;
    }
    const ordered = orderIpv6First(addresses);
    if (options.all) {
      callback(null, ordered);
      return;
    }
    callback(null, ordered[0].address, ordered[0].family);
  });
};
