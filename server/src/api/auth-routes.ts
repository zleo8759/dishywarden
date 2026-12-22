// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requestApiKey, requestSession } from '../auth/access.js';
import { bearerOf } from '../auth/api-keys.js';
import {
  accountState,
  clearedSessionCookie,
  confirmEnroll,
  loginCode,
  loginPassword,
  logout,
  publicSessionId,
  removeAccount,
  revokeAll,
  sessionCookie,
  setAccount,
  startEnroll,
  stepUp,
  stepUpKey,
  stepUpValid,
  STEP_UP_MS,
  audit,
  type AuthContext,
  type Result,
} from '../auth/remote-auth.js';
import {
  deleteAuthSessionByPrefix,
  getAgentMode,
  listAuthLog,
  listAuthSessions,
} from '../db/dao.js';

/**
 * Login, step-up and the administrator account (remote-access design §5, §10).
 *
 * The login endpoints are `public`: they are how a caller gets credentials.
 * Their own limits (per address, and the account lockout for outside callers)
 * live in auth/remote-auth.ts. Setting up the account and the authenticator is
 * `local`: whoever could do that from elsewhere could take the account over
 * with one stolen session.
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
  // and is it logged in. No secrets; the username only to whoever may see data.
  app.get('/api/auth/state', { config: { access: 'public' } }, async (req) => {
    const session = requestSession(req);
    const key = bearerOf(req.headers.authorization) ? requestApiKey(req) : null;
    const acct = accountState();
    const agentMode = req.zone === 'local' ? false : getAgentMode();
    const loginRequired = req.zone === 'remote' || (req.zone === 'lan' && agentMode);
    const authenticated = !!session;
    const now = Date.now();
    return {
      data: {
        zone: req.zone,
        loginRequired,
        authenticated,
        enrolled: acct.enrolled,
        username: authenticated || !loginRequired ? acct.username : null,
        stepUpUntil:
          session && stepUpValid(session, now) ? (session.step_up_at ?? 0) + STEP_UP_MS : null,
        // A paired client asking about its own key (auth/api-keys.ts).
        key: key
          ? {
              id: key.keyId,
              scopes: key.scopes,
              stepUpUntil: stepUpValid(key, now) ? (key.step_up_at ?? 0) + STEP_UP_MS : null,
            }
          : null,
        // Only outside callers are asked for a step-up (auth/access.ts).
        stepUpNeeded: req.zone === 'remote',
        secure: isSecure(req),
        serverTime: now,
      },
    };
  });

  app.post('/api/auth/login', { config: { access: 'public' } }, async (req, reply) => {
    const body = (req.body ?? {}) as { username?: unknown; password?: unknown };
    const r = await loginPassword(body.username, body.password, ctxOf(req));
    if (refuse(reply, r)) return reply;
    return { data: { challenge: r.challenge } };
  });

  app.post('/api/auth/login/totp', { config: { access: 'public' } }, async (req, reply) => {
    const body = (req.body ?? {}) as { challenge?: unknown; code?: unknown; remember?: unknown };
    const r = await loginCode(body.challenge, body.code, body.remember === true, ctxOf(req));
    if (refuse(reply, r)) return reply;
    reply.header('Set-Cookie', sessionCookie(r.session, isSecure(req)));
    return { data: { ok: true, usedRecoveryCode: r.usedRecovery, remember: r.session.remember } };
  });

  // Needs a session or an admin API key, checked here rather than by the
  // access level: from the LAN the `read` level would let a caller without
  // one through.
  app.post('/api/auth/step-up', { config: { access: 'public' } }, async (req, reply) => {
    const body = (req.body ?? {}) as { code?: unknown };
    if (bearerOf(req.headers.authorization)) {
      const key = requestApiKey(req);
      if (!key) return reply.code(401).send({ data: null, error: 'auth.keyRevoked' });
      const r = await stepUpKey(key, body.code, ctxOf(req));
      if (refuse(reply, r)) return reply;
      return { data: { validUntil: r.validUntil } };
    }
    const r = await stepUp(requestSession(req), body.code, ctxOf(req));
    if (refuse(reply, r)) return reply;
    return { data: { validUntil: r.validUntil } };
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
      data: listAuthSessions().map((s) => ({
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

  // --- the account and the authenticator: this computer only ---

  app.get('/api/auth/account', { config: { access: 'local' } }, async () => ({
    data: accountState(),
  }));

  app.put('/api/auth/account', { config: { access: 'local' } }, async (req, reply) => {
    const body = (req.body ?? {}) as { username?: unknown; password?: unknown };
    const r = await setAccount(body.username, body.password, ctxOf(req));
    if (refuse(reply, r)) return reply;
    return { data: { ...accountState(), created: r.created } };
  });

  app.delete('/api/auth/account', { config: { access: 'local' } }, async (req) => {
    removeAccount(ctxOf(req));
    return { data: accountState() };
  });

  app.post('/api/auth/totp/enroll', { config: { access: 'local' } }, async (req, reply) => {
    const r = startEnroll(ctxOf(req));
    if (refuse(reply, r)) return reply;
    return { data: { secret: r.secret, uri: r.uri } };
  });

  app.post('/api/auth/totp/confirm', { config: { access: 'local' } }, async (req, reply) => {
    const body = (req.body ?? {}) as { code?: unknown };
    const r = await confirmEnroll(body.code, ctxOf(req));
    if (refuse(reply, r)) return reply;
    return { data: { recoveryCodes: r.recoveryCodes, account: accountState() } };
  });
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}
