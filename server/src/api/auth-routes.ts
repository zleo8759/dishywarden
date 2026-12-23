// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requestApiKey, requestSession } from '../auth/access.js';
import { bearerOf } from '../auth/api-keys.js';
import {
  audit,
  clearedSessionCookie,
  login,
  logout,
  publicSessionId,
  revokeAll,
  sessionCookie,
  sessionExpired,
  type AuthContext,
  type Result,
} from '../auth/remote-auth.js';
import { zoneMayLogIn } from '../auth/login-zones.js';
import {
  deleteAuthSessionByPrefix,
  getAgentMode,
  getRemoteLogin,
  listAuthLog,
  listAuthSessions,
} from '../db/dao.js';

/**
 * Remote login: signing a browser in with the API token, the signed-in
 * browsers and the log. The login endpoint is `public` (it is how a caller gets
 * credentials) with its own limits in auth/remote-auth.ts. Switching remote
 * login on and the token itself are `local`: /api/agent/access in routes.ts.
 */

function ctxOf(req: FastifyRequest): AuthContext {
  return {
    zone: req.zone,
    ip: req.ip ?? null,
    userAgent: String(req.headers['user-agent'] ?? '') || null,
    secure: req.protocol === 'https',
  };
}

function isSecure(req: FastifyRequest): boolean {
  return req.protocol === 'https';
}

/** Send a failed Result with its status, or hand a successful one on. */
function refuse<T>(reply: FastifyReply, r: Result<T>): r is Extract<Result<T>, { ok: false }> {
  if (r.ok) return false;
  void reply.code(r.status).send({ data: null, error: r.error });
  return true;
}

export { ctxOf, refuse };

export function registerAuthRoutes(app: FastifyInstance): void {
  // What the page needs before anything else: does this caller have to log in,
  // and is it logged in. No secrets.
  app.get('/api/auth/state', { config: { access: 'public' } }, async (req) => {
    const session = requestSession(req);
    const key = bearerOf(req.headers.authorization) ? requestApiKey(req) : null;
    const agentMode = getAgentMode();
    const loginRequired = req.zone === 'remote' || (req.zone === 'lan' && agentMode);
    const enabled = zoneMayLogIn(req.zone, getRemoteLogin() === true, agentMode);
    return {
      data: {
        zone: req.zone,
        loginRequired,
        authenticated: !!session && enabled,
        /** Signing in is possible from where the caller is. */
        enabled,
        // A paired client asking about its own key (auth/api-keys.ts).
        key: key ? { id: key.keyId, scopes: key.scopes } : null,
        secure: isSecure(req),
        serverTime: Date.now(),
      },
    };
  });

  app.post('/api/auth/login', { config: { access: 'public' } }, async (req, reply) => {
    const body = (req.body ?? {}) as { token?: unknown; remember?: unknown };
    const r = login(body.token, body.remember === true, ctxOf(req));
    if (refuse(reply, r)) return reply;
    reply.header('Set-Cookie', sessionCookie(r.session, isSecure(req)));
    return { data: { ok: true, remember: r.session.remember } };
  });

  app.post('/api/auth/logout', { config: { access: 'public' } }, async (req, reply) => {
    logout(requestSession(req), ctxOf(req));
    reply.header('Set-Cookie', clearedSessionCookie(isSecure(req)));
    return { data: { ok: true } };
  });

  // --- sessions and the audit log ---

  app.get('/api/auth/sessions', { config: { access: 'admin' } }, async (req) => {
    const mine = requestSession(req)?.id_hash ?? null;
    return {
      data: listAuthSessions()
        .filter((s) => !sessionExpired(s, Date.now()))
        .map((s) => ({
          id: publicSessionId(s.id_hash),
          current: s.id_hash === mine,
          createdAt: s.created_at,
          lastSeenAt: s.last_seen_at,
          expiresAt: s.expires_at,
          ip: s.ip,
          userAgent: s.user_agent,
          remember: !!s.remember,
        })),
    };
  });

  app.delete('/api/auth/sessions/:id', { config: { access: 'admin' } }, async (req) => {
    const { id } = req.params as { id: string };
    const n = deleteAuthSessionByPrefix(String(id ?? ''));
    if (n) audit('session_revoked', ctxOf(req), null, { id });
    return { data: { removed: n } };
  });

  // Everyone out: the browsers and the paired clients.
  app.delete('/api/auth/sessions', { config: { access: 'admin' } }, async (req, reply) => {
    const n = revokeAll();
    audit('sessions_revoked', ctxOf(req), null, { count: n });
    reply.header('Set-Cookie', clearedSessionCookie(isSecure(req)));
    return { data: { removed: n } };
  });

  app.get('/api/auth/log', { config: { access: 'admin' } }, async (req) => {
    const q = (req.query ?? {}) as { limit?: string };
    const limit = Number(q.limit) || 200;
    return {
      data: listAuthLog(limit).map((r) => ({
        ts: r.ts,
        event: r.event,
        zone: r.zone,
        ip: r.ip,
        userAgent: r.user_agent,
        subject: r.subject,
        detail: r.detail ? safeJson(r.detail) : null,
      })),
    };
  });
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}
