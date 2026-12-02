// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage, Server } from 'node:http';
import { checkRequestOrigin, parseAllowedHosts } from '../auth/request-origin.js';

let wss: WebSocketServer | null = null;
const clients = new Set<WebSocket>();

/** Attach a WebSocket server to an existing HTTP server. */
export function initWs(server: Server): void {
  // The handshake does not pass through the HTTP hooks, and a browser lets any
  // page open a WebSocket to any address — so the same Host / Origin checks
  // are made here, or another site's page could read the live data.
  const extraHosts = parseAllowedHosts(process.env.ALLOWED_HOSTS);
  wss = new WebSocketServer({
    server,
    verifyClient: (info: { req: IncomingMessage }) =>
      checkRequestOrigin(
        {
          host: info.req.headers.host,
          origin: info.req.headers.origin,
          fetchSite: String(info.req.headers['sec-fetch-site'] ?? '') || undefined,
        },
        extraHosts,
      ).ok,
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
