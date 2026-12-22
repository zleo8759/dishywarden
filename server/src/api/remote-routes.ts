// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import type { FastifyInstance } from 'fastify';
import { requestApiKey } from '../auth/access.js';
import { keyLive, parseScopes } from '../auth/api-keys.js';
import { pairClient, revokeKey, stepUpValid, STEP_UP_MS } from '../auth/remote-auth.js';
import { listAuthApiKeys } from '../db/dao.js';
import { ctxOf, refuse } from './auth-routes.js';

/**
 * Paired clients (remote-access design §5.4, §10): another DishyWarden pairs
 * with password + authenticator code and gets an API key; this server lists
 * the keys and revokes them.
 *
 * - `POST /api/remote/pair` is `public` (it is how a client gets credentials),
 *   with the login's limits and lockout.
 * - `POST /api/remote/unpair` revokes the key that sends it: a client deleting
 *   its device group gives its key back. Any live key may do this for itself.
 */
export function registerRemoteRoutes(app: FastifyInstance): void {
  app.post('/api/remote/pair', { config: { access: 'public' } }, async (req, reply) => {
    const r = await pairClient((req.body ?? {}) as Record<string, unknown>, ctxOf(req));
    if (refuse(reply, r)) return reply;
    return {
      data: { keyId: r.keyId, token: r.token, scopes: r.scopes, expiresAt: r.expiresAt },
    };
  });

  app.post('/api/remote/unpair', { config: { access: 'read' } }, async (req, reply) => {
    const key = requestApiKey(req);
    if (!key) return reply.code(400).send({ data: null, error: 'auth.keyRequired' });
    return { data: { revoked: revokeKey(key.keyId, ctxOf(req), true) } };
  });

  app.get('/api/remote/keys', { config: { access: 'admin' } }, async (req) => {
    const now = Date.now();
    const mine = requestApiKey(req)?.keyId ?? null;
    return {
      data: listAuthApiKeys().map((k) => ({
        id: k.key_id,
        name: k.name,
        scopes: parseScopes(k.scopes),
        createdAt: k.created_at,
        expiresAt: k.expires_at,
        lastUsedAt: k.last_used_at,
        lastUsedIp: k.last_used_ip,
        revokedAt: k.revoked_at,
        live: keyLive(k, now),
        current: k.key_id === mine,
        stepUpUntil: stepUpValid(k, now) ? (k.step_up_at ?? 0) + STEP_UP_MS : null,
      })),
    };
  });

  app.delete('/api/remote/keys/:id', { config: { access: 'admin' } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!revokeKey(String(id ?? ''), ctxOf(req)))
      return reply.code(404).send({ data: null, error: 'auth.keyNotFound' });
    return { data: { revoked: true } };
  });
}
