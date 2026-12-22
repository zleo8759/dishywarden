// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import type { FastifyInstance } from 'fastify';
import { relayStatus, renewRelayCert, rotateRelayAlias, setRelayEnabled } from '../relay/index.js';
import { audit } from '../auth/remote-auth.js';

/**
 * Remote access through the cloud relay (remote-access design §6). Switching
 * it on or off, and changing the address, are `local`: they decide whether
 * this computer can be reached from the internet at all, so a remote session
 * must not be able to do it (nor to undo a switch-off it cannot reach anyway).
 */
export function registerRelayRoutes(app: FastifyInstance): void {
  app.get('/api/relay', { config: { access: 'admin' } }, async () => ({
    data: relayStatus(),
    error: null,
  }));

  app.put('/api/relay', { config: { access: 'local' } }, async (req, reply) => {
    const enabled = (req.body as { enabled?: unknown } | null)?.enabled;
    if (typeof enabled !== 'boolean')
      return reply.code(400).send({ data: null, error: 'relay.badRequest' });
    await setRelayEnabled(enabled);
    audit(enabled ? 'relay_on' : 'relay_off', {
      zone: req.zone,
      ip: req.ip ?? null,
      userAgent: null,
    });
    return { data: relayStatus(), error: null };
  });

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
  // without waiting out the backoff. Local, like the switch.
  app.post('/api/relay/cert', { config: { access: 'local' } }, async (_req, reply) => {
    const r = await renewRelayCert();
    if (!r.ok) {
      const code = r.error === 'relay.certFailed' ? 502 : 409;
      return reply.code(code).send({ data: relayStatus(), error: r.error });
    }
    return { data: relayStatus(), error: null };
  });
}
