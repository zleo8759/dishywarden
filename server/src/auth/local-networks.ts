// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { readFileSync } from 'node:fs';
import type net from 'node:net';
import { parseNetworks } from './zone.js';

/**
 * LOCAL_NETWORKS (comma separated addresses or CIDRs, or the word "gateway"):
 * addresses that count as this computer. Empty by default.
 *
 * For a container whose port is published on the host's loopback address
 * (`-p 127.0.0.1:8731:8731`): the host's own browser arrives from the
 * container network's gateway, not from 127.0.0.1. Only the operator knows how
 * the port is published, so this is never assumed. With the port published on
 * every address, other devices can arrive from the gateway too and would get
 * full control.
 */

/** The IPv4 default gateways in the text of /proc/net/route (little-endian hex). */
export function defaultGateways(routes: string): string[] {
  const found = new Set<string>();
  for (const line of routes.split('\n').slice(1)) {
    const [, destination, gateway, flags, , , , mask] = line.trim().split(/\s+/);
    // RTF_UP | RTF_GATEWAY
    if (destination !== '00000000' || mask !== '00000000' || (parseInt(flags, 16) & 3) !== 3)
      continue;
    if (!/^[0-9A-F]{8}$/i.test(gateway)) continue;
    const bytes = gateway.match(/../g)!.map((h) => parseInt(h, 16));
    found.add(bytes.reverse().join('.'));
  }
  return [...found];
}

function readRoutes(): string {
  try {
    return readFileSync('/proc/net/route', 'utf8');
  } catch {
    return ''; // not Linux
  }
}

/** The block list for a LOCAL_NETWORKS value. */
export function parseLocalNetworks(
  raw: string | undefined | null,
  onInvalid: (entry: string) => void = () => {},
  routes: () => string = readRoutes,
): net.BlockList {
  const entries = String(raw ?? '')
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean)
    .flatMap((e) => {
      if (e.toLowerCase() !== 'gateway') return [e];
      const gateways = defaultGateways(routes());
      if (!gateways.length) onInvalid(e);
      return gateways;
    });
  return parseNetworks(entries.join(','), onInvalid);
}

/** Is LOCAL_NETWORKS in use? Then the port is published by whoever runs the
 *  container, and the listener must stay reachable from outside of it. */
export function hasLocalNetworks(): boolean {
  return !!process.env.LOCAL_NETWORKS?.trim();
}

let cached: net.BlockList | null = null;

export function localNetworks(): net.BlockList {
  cached ??= parseLocalNetworks(process.env.LOCAL_NETWORKS, (e) =>
    console.warn(`[access] LOCAL_NETWORKS: ignoring "${e}" (not an address, CIDR or gateway)`),
  );
  return cached;
}
