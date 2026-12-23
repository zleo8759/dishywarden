// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import type { FastifyInstance } from 'fastify';
import { relayStatus, renewRelayCert, rotateRelayAlias } from '../relay/index.js';
import { audit } from '../auth/remote-auth.js';

/**
 * Remote access through the cloud relay (remote-access design §6). It is
 * switched with remote login (PUT /api/agent/access). Changing the address is
 * `local` like that switch.
 */
export function registerRelayRoutes(app: FastifyInstance): void {
  app.get('/api/relay', { config: { access: 'admin' } }, async () => ({
    data: relayStatus(),
    error: null,
  }));

  app.post('/api/relay/rotate', { config: { access: 'local' } }, async (req, reply) => {
    const r = await rotateRelayAlias();
    if (!r.ok)
      return reply
        .code(r.error === 'relay.off' ? 409 : 502)
        .send({ data: relayStatus(), error: r.error });
    audit(
      'relay_rotate',
      { zone: req.zone, ip: req.ip ?? null, userAgent: null },
      relayStatus().alias,
    );
    return { data: relayStatus(), error: null };
  });

  // "Try now" after a failed certificate request (a DNS record fixed, say),
  // without waiting out the backoff. Local, like changing the address.
  app.post('/api/relay/cert', { config: { access: 'local' } }, async (_req, reply) => {
    const r = await renewRelayCert();
    if (!r.ok) {
      const code = r.error === 'relay.certFailed' ? 502 : 409;
      return reply.code(code).send({ data: relayStatus(), error: r.error });
    }
    return { data: relayStatus(), error: null };
  });
}
