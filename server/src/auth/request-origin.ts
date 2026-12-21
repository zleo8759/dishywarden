// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import os from 'node:os';
import net from 'node:net';
import { relayMetaOf } from '../relay/ingress.js';

/**
 * Where a request may come from.
 *
 * The server treats "from this computer" as permission to administer it, but a
 * web page open in the browser on this computer sends its requests from this
 * computer too. Two checks keep other sites out:
 *
 * - Host: the name the request was addressed to must be one this server goes
 *   by. A site that points its own domain at 127.0.0.1 (DNS rebinding) arrives
 *   with that domain in Host and is refused.
 * - Origin: a request a page makes carries the page's origin; it must be this
 *   server's own. Another site's page — which can otherwise send a POST without
 *   asking, or open a WebSocket — is refused.
 *
 * Programs that are not browsers (the launcher, a server using this one as an
 * agent, curl) send no Origin and are not affected by the second check.
 */

/** "example.com:8731" / "[::1]:8731" / "127.0.0.1" -> lower-case host, no port. */
export function hostName(hostHeader: string | undefined | null): string {
  const h = String(hostHeader ?? '')
    .trim()
    .toLowerCase();
  if (!h) return '';
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    return end > 0 ? h.slice(1, end) : '';
  }
  const colon = h.lastIndexOf(':');
  // More than one colon and no brackets: a bare IPv6 address, no port.
  if (colon > 0 && h.indexOf(':') === colon) return h.slice(0, colon);
  return h;
}

/** Extra names from ALLOWED_HOSTS (comma separated), e.g. a DNS name given to
 *  this machine on the LAN, or the name a reverse proxy forwards. */
export function parseAllowedHosts(raw: string | undefined | null): string[] {
  return String(raw ?? '')
    .split(',')
    .map((s) => hostName(s))
    .filter(Boolean);
}

/**
 * Is this a name the server goes by?
 * - localhost and any IP address literal: a rebinding attack needs a domain
 *   name of the attacker's, so an address in Host is always the real target;
 * - this machine's hostname, with and without ".local";
 * - whatever ALLOWED_HOSTS adds.
 */
export function isAllowedHost(
  hostHeader: string | undefined | null,
  extra: readonly string[] = [],
  machine: string = os.hostname(),
): boolean {
  const name = hostName(hostHeader);
  if (!name) return false;
  if (name === 'localhost' || net.isIP(name) !== 0) return true;
  const own = machine.trim().toLowerCase();
  if (own && (name === own || name === `${own}.local` || `${name}.local` === own)) return true;
  return extra.includes(name);
}

/** The port in a Host header, '' when it names none. */
function hostPort(hostHeader: string): string {
  const h = hostHeader.trim();
  if (h.startsWith('[')) {
    const m = /\]:(\d+)$/.exec(h);
    return m ? m[1] : '';
  }
  const colon = h.lastIndexOf(':');
  return colon > 0 && h.indexOf(':') === colon ? h.slice(colon + 1) : '';
}

/**
 * Does the page that made the request belong to this server? No Origin header:
 * not a cross-site browser request (browsers attach Origin to every one that
 * could change something, and to WebSocket handshakes). With one, its host and
 * port must be the ones the request was addressed to — or its host must be
 * listed in ALLOWED_HOSTS, for a reverse proxy that rewrites Host.
 */
export function isSameOrigin(
  origin: string | undefined | null,
  hostHeader: string | undefined | null,
  extra: readonly string[] = [],
): boolean {
  if (origin == null || origin === '') return true;
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    return false; // "null" (sandboxed page, file://) and anything unparsable
  }
  if (o.protocol !== 'http:' && o.protocol !== 'https:') return false;
  const originName = o.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (extra.includes(originName)) return true;
  const host = String(hostHeader ?? '');
  // A port left out means the scheme's default one, on either side.
  const defaultPort = o.protocol === 'https:' ? '443' : '80';
  return (
    originName === hostName(host) && (o.port || defaultPort) === (hostPort(host) || defaultPort)
  );
}

export interface OriginVerdict {
  ok: boolean;
  /** Error code for the response body when refused. */
  error?: 'auth.badHost' | 'auth.crossOrigin';
}

/** Both checks, for an HTTP request or a WebSocket handshake. `fetchSite` is
 *  the Sec-Fetch-Site header: where browsers send it, "cross-site" settles the
 *  matter even for a request without Origin (a plain cross-site GET). */
export function checkRequestOrigin(
  headers: { host?: string; origin?: string; fetchSite?: string },
  extraHosts: readonly string[] = [],
): OriginVerdict {
  if (!isAllowedHost(headers.host, extraHosts)) return { ok: false, error: 'auth.badHost' };
  if (headers.fetchSite === 'cross-site') return { ok: false, error: 'auth.crossOrigin' };
  if (!isSameOrigin(headers.origin, headers.host, extraHosts))
    return { ok: false, error: 'auth.crossOrigin' };
  return { ok: true };
}

/**
 * checkRequestOrigin for a connection that may have come through the cloud
 * relay (relay/ingress.ts). Such a connection must be addressed to the relay
 * hostname and nothing else; every other connection is checked as before, and
 * the relay hostname is not one of its names.
 */
export function checkConnectionOrigin(
  socket: unknown,
  headers: { host?: string; origin?: string; fetchSite?: string },
  extraHosts: readonly string[] = [],
): OriginVerdict {
  const relay = relayMetaOf(socket);
  if (!relay) return checkRequestOrigin(headers, extraHosts);
  if (hostName(headers.host) !== relay.hostname) return { ok: false, error: 'auth.badHost' };
  return checkRequestOrigin(headers, [relay.hostname]);
}
