// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage, Server } from 'node:http';
import { checkConnectionOrigin, parseAllowedHosts } from '../auth/request-origin.js';
import { localNetworks } from '../auth/local-networks.js';
import { decideAccess, extraLanNetworks, headerValue, zoneOfConnection } from '../auth/access.js';
import { SESSION_COOKIE, cookieValue, sessionFor } from '../auth/remote-auth.js';
import { apiKeyFor, bearerOf } from '../auth/api-keys.js';
import { relayMetaOf } from '../relay/ingress.js';
import { trustedProxies } from '../auth/proxies.js';
import { clientIpOf, type Zone } from '../auth/zone.js';

let wss: WebSocketServer | null = null;
const clients = new Set<WebSocket>();
/** Connections that were let in on credentials, with the check to repeat. */
const rechecks = new Map<WebSocket, () => boolean>();
let recheckTimer: NodeJS.Timeout | null = null;
export const WS_RECHECK_MS = 60_000;
/** Close code for "your credentials no longer hold" (4000–4999 is free for apps). */
export const WS_CLOSE_UNAUTHORIZED = 4401;

type Recheckable = IncomingMessage & { dwRecheck?: () => boolean };

/** The access check for a handshake: null when it passes, else why not. */
function handshakeVerdict(req: IncomingMessage, zone: Zone, ip?: string) {
  const cookie = cookieValue(req.headers.cookie, SESSION_COOKIE);
  const bearer = bearerOf(req.headers.authorization);
  return decideAccess('read', zone, {
    // Not through the relay: there a paired client uses its API key.
    token: relayMetaOf(req.socket) ? undefined : headerValue(req.headers['x-agent-token']),
    ip,
    session: () => sessionFor(cookie, { touch: false }),
    bearer: !!bearer,
    apiKey: () => apiKeyFor(bearer, { touch: false }),
  });
}

/** Attach a WebSocket server to an existing HTTP server. */
export function initWs(server: Server): void {
  // The handshake does not pass through the HTTP hooks, and a browser lets any
  // page open a WebSocket to any address — so the same Host / Origin checks
  // are made here, or another site's page could read the live data. The live
  // data is what the 'read' access level guards on the HTTP side
  // (auth/access.ts), so the handshake gets the same check: from anywhere but
  // this computer, a login session (the browser sends its cookie with the
  // handshake) or the API token.
  //
  // A session can end while the socket stays open (logout, expiry, "sign out
  // everywhere"), so every connection that needed credentials is checked again
  // each minute and closed once they no longer hold.
  const extraHosts = parseAllowedHosts(process.env.ALLOWED_HOSTS);
  const extraLan = extraLanNetworks();
  const isTrustedProxy = trustedProxies();
  wss = new WebSocketServer({
    server,
    verifyClient: (
      info: { req: IncomingMessage },
      cb: (ok: boolean, code?: number, message?: string) => void,
    ) => {
      const { req } = info;
      const origin = checkConnectionOrigin(
        req.socket,
        {
          host: req.headers.host,
          origin: req.headers.origin,
          fetchSite: String(req.headers['sec-fetch-site'] ?? '') || undefined,
        },
        extraHosts,
      );
      if (!origin.ok) return cb(false, 403, origin.error);
      const zone = zoneOfConnection(
        req.socket.remoteAddress,
        req.headers['x-forwarded-for'],
        isTrustedProxy,
        extraLan,
        req.socket,
        localNetworks(),
      );
      const ip = clientIpOf(
        req.socket.remoteAddress,
        req.headers['x-forwarded-for'],
        isTrustedProxy,
      );
      const verdict = handshakeVerdict(req, zone, ip);
      if (!verdict.ok) return cb(false, verdict.status ?? 403, verdict.error);
      // This computer needs no credentials, so nothing there can expire.
      if (zone !== 'local')
        (req as Recheckable).dwRecheck = () => handshakeVerdict(req, zone, ip).ok;
      cb(true);
    },
  });
  // ws passes on the HTTP server's errors: a failed change of the listener is
  // handled where it is made (listen.ts) and must not end the process here.
  wss.on('error', () => {});
  wss.on('connection', (ws, req: Recheckable) => {
    clients.add(ws);
    if (req.dwRecheck) rechecks.set(ws, req.dwRecheck);
    const drop = () => {
      clients.delete(ws);
      rechecks.delete(ws);
    };
    ws.on('close', drop);
    ws.on('error', drop);
  });
  recheckTimer = setInterval(recheckConnections, WS_RECHECK_MS);
  recheckTimer.unref();
}

/** Close every connection whose credentials no longer hold. */
export function recheckConnections(): number {
  let closed = 0;
  for (const [ws, ok] of rechecks) {
    let still = false;
    try {
      still = ok();
    } catch {
      still = false;
    }
    if (!still) {
      rechecks.delete(ws);
      clients.delete(ws);
      ws.close(WS_CLOSE_UNAUTHORIZED, 'auth.loginRequired');
      closed++;
    }
  }
  return closed;
}

/** Broadcast a frame to all connected clients. */
export function broadcast(message: unknown): void {
  if (clients.size === 0) return;
  const data = JSON.stringify(message);
  for (const c of clients) {
    if (c.readyState === WebSocket.OPEN) c.send(data);
  }
}
