// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import net from 'node:net';

/**
 * Where a request comes from, which decides what it may do without
 * credentials (see auth/access.ts):
 *
 * - `local`: this computer (loopback). Full access, as before.
 * - `lan`: a private network — RFC 1918, 100.64.0.0/10 (carrier-grade NAT and
 *   overlay VPNs such as Tailscale), IPv4/IPv6 link-local, IPv6 ULA — plus
 *   whatever TRUSTED_NETWORKS adds. Same access as before (decision 2 of the
 *   remote-access design: no login on the LAN).
 * - `remote`: everything else. Needs credentials.
 *
 * A reverse proxy in front of the server makes every request look like it
 * comes from the proxy. Only proxies listed in TRUSTED_PROXIES are believed
 * about the real client (X-Forwarded-For); see trustedProxyCheck(). Nothing
 * else in a request can move it into a more trusted zone.
 */
export type Zone = 'local' | 'lan' | 'remote';

const LAN_V4: Array<[string, number]> = [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['100.64.0.0', 10],
  ['169.254.0.0', 16],
];
const LAN_V6: Array<[string, number]> = [
  ['fc00::', 7],
  ['fe80::', 10],
];

/** "::ffff:10.0.0.1" -> "10.0.0.1"; brackets and zone ids ("fe80::1%eth0") dropped. */
export function normalizeIp(ip: string | undefined | null): string {
  let s = String(ip ?? '')
    .trim()
    .toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const pct = s.indexOf('%');
  if (pct >= 0) s = s.slice(0, pct);
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  return mapped ? mapped[1] : s;
}

/** Add "a.b.c.d/n", "x::/n" or a bare address to a block list. Returns false
 *  for something that is not one. */
function addEntry(list: net.BlockList, entry: string): boolean {
  const [addrRaw, lenRaw] = entry.split('/');
  const addr = normalizeIp(addrRaw);
  const family = net.isIP(addr);
  if (family === 0) return false;
  const type = family === 4 ? 'ipv4' : 'ipv6';
  const max = family === 4 ? 32 : 128;
  if (lenRaw === undefined) {
    list.addAddress(addr, type);
    return true;
  }
  const len = Number(lenRaw);
  if (!Number.isInteger(len) || len < 0 || len > max) return false;
  list.addSubnet(addr, len, type);
  return true;
}

/**
 * A block list from a comma separated env value. Entries that are not an
 * address or CIDR are reported through `onInvalid` and skipped, so a typo
 * cannot widen access — it can only leave an intended range out.
 */
export function parseNetworks(
  raw: string | undefined | null,
  onInvalid: (entry: string) => void = () => {},
): net.BlockList {
  const list = new net.BlockList();
  for (const part of String(raw ?? '').split(',')) {
    const entry = part.trim();
    if (entry && !addEntry(list, entry)) onInvalid(entry);
  }
  return list;
}

function contains(list: net.BlockList, ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 0) return false;
  return list.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

const lanBuiltIn = (() => {
  const list = new net.BlockList();
  for (const [a, n] of LAN_V4) list.addSubnet(a, n, 'ipv4');
  for (const [a, n] of LAN_V6) list.addSubnet(a, n, 'ipv6');
  return list;
})();

export function isLoopbackIp(ip: string | undefined | null): boolean {
  const s = normalizeIp(ip);
  return s === '::1' || /^127\.\d+\.\d+\.\d+$/.test(s);
}

/** The zone of a client address. `extraLan` comes from TRUSTED_NETWORKS, `local`
 *  from LOCAL_NETWORKS (auth/local-networks.ts). An address that cannot be
 *  parsed is `remote`. */
export function zoneOf(
  ip: string | undefined | null,
  extraLan?: net.BlockList,
  local?: net.BlockList,
): Zone {
  const s = normalizeIp(ip);
  if (isLoopbackIp(s) || (local && contains(local, s))) return 'local';
  if (contains(lanBuiltIn, s) || (extraLan && contains(extraLan, s))) return 'lan';
  return 'remote';
}

/**
 * Fastify's `trustProxy` function: is the hop at `address` a proxy whose
 * X-Forwarded-For we believe? With TRUSTED_PROXIES unset nothing is, and the
 * socket address is the client.
 */
export function trustedProxyCheck(proxies: net.BlockList): (address: string) => boolean {
  return (address: string) => contains(proxies, normalizeIp(address));
}

/**
 * The client address of a connection that did not go through Fastify (the
 * WebSocket handshake), with the same rule Fastify applies under
 * `trustProxy`: walk X-Forwarded-For from the nearest hop and stop at the
 * first address that is not a trusted proxy.
 */
export function clientIpOf(
  socketAddress: string | undefined,
  forwardedFor: string | string[] | undefined,
  isTrustedProxy: (address: string) => boolean,
): string {
  let ip = normalizeIp(socketAddress);
  if (!isTrustedProxy(ip)) return ip;
  const raw = Array.isArray(forwardedFor) ? forwardedFor.join(',') : (forwardedFor ?? '');
  const hops = raw
    .split(',')
    .map((h) => normalizeIp(h))
    .filter(Boolean);
  while (hops.length > 0) {
    ip = hops.pop() as string;
    if (!isTrustedProxy(ip)) break;
  }
  return ip;
}
