// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { parseNetworks, trustedProxyCheck } from './zone.js';

let cached: ((address: string) => boolean) | null = null;

/**
 * TRUSTED_PROXIES (comma separated addresses or CIDRs): reverse proxies whose
 * X-Forwarded-For names the real client. Used as Fastify's `trustProxy` and
 * by the WebSocket handshake, so both see the same client address. Empty by
 * default: then the connecting socket is the client, and no header can make a
 * request look like it comes from this computer or the LAN.
 *
 * A request that arrives from a listed proxy without X-Forwarded-For is
 * treated as remote (auth/access.ts): a proxy on this computer that forgot the
 * header would otherwise make every request it forwards look local.
 */
export function trustedProxies(): (address: string) => boolean {
  if (!cached) {
    cached = trustedProxyCheck(
      parseNetworks(process.env.TRUSTED_PROXIES, (e) =>
        console.warn(`[access] TRUSTED_PROXIES: ignoring "${e}" (not an address or CIDR)`),
      ),
    );
  }
  return cached;
}
