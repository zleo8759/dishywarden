// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage, Server } from 'node:http';
import { checkRequestOrigin, parseAllowedHosts } from '../auth/request-origin.js';
import { decideAccess, extraLanNetworks, headerValue, zoneOfConnection } from '../auth/access.js';
import { trustedProxies } from '../auth/proxies.js';

let wss: WebSocketServer | null = null;
const clients = new Set<WebSocket>();

/** Attach a WebSocket server to an existing HTTP server. */
export function initWs(server: Server): void {
  // The handshake does not pass through the HTTP hooks, and a browser lets any
  // page open a WebSocket to any address — so the same Host / Origin checks
  // are made here, or another site's page could read the live data. The live
  // data is what the 'agent' access level guards on the HTTP side
  // (auth/access.ts), so the handshake gets the same check: refused from
  // outside the LAN without the agent token, and from the LAN too while agent
  // mode is on. A browser cannot set x-agent-token on a WebSocket, so with agent
  // mode on only this computer's own pages get live updates.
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
      const origin = checkRequestOrigin(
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
      );
      const verdict = decideAccess('agent', zone, headerValue(req.headers['x-agent-token']));
      if (!verdict.ok) return cb(false, verdict.status ?? 403, verdict.error);
      cb(true);
    },
  });
  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    ws.on('error', () => clients.delete(ws));
  });
}

/** Broadcast a frame to all connected clients. */
export function broadcast(message: unknown): void {
  if (clients.size === 0) return;
  const data = JSON.stringify(message);
  for (const c of clients) {
    if (c.readyState === WebSocket.OPEN) c.send(data);
  }
}
