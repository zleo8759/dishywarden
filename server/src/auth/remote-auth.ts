// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';
import {
  deleteAllAuthSessions,
  deleteAuthSession,
  getAgentToken,
  getAuthSession,
  getRemoteLogin,
  insertAlertEvent,
  insertAuthLog,
  insertAuthSession,
  revokeAllAuthApiKeys,
  revokeAuthApiKey,
  touchAuthSession,
  type AuthSessionRow,
} from '../db/dao.js';
import { KEY_LIFETIME_MS, createApiKey, validClientName, type KeyScope } from './api-keys.js';
import { forgetConsoles } from './consoles.js';
import { zoneMayLogIn } from './login-zones.js';
import type { Zone } from './zone.js';

/**
 * Remote login: one API token, made at the first start and shown on this
 * computer only, is the credential, on the LAN as well as from outside. A
 * browser trades it for a session, another DishyWarden for an API key of its
 * own (pairing), so every client shows in the list and can be signed out by
 * itself. Regenerating the token signs all of them out; replacing it on schedule
 * (auth/token-rotation.ts) does not.
 *
 * The token holds over 128 bits of randomness, so there is no account lockout
 * (it would only let a stranger lock the owner out); wrong attempts are limited
 * per address, and a series of them from outside raises an alert.
 */

export const SESSION_COOKIE = 'dw_session';
export const SESSION_IDLE_MS = 30 * 60_000;
export const SESSION_MAX_MS = 12 * 3_600_000;
export const REMEMBER_IDLE_MS = 2 * 86_400_000;
export const REMEMBER_MAX_MS = 7 * 86_400_000;
/** Failed attempts allowed per client address: per minute and per hour. */
export const IP_LIMIT_MINUTE = 5;
export const IP_LIMIT_HOUR = 20;
/** Consecutive failures from outside that raise an alert. */
export const ALERT_AFTER = 10;
/** last_seen_at is written at most this often, not on every poll. */
const TOUCH_EVERY_MS = 60_000;
export const AUTH_LOG_KEEP_MS = 90 * 86_400_000;

export type AuthError =
  | 'auth.invalidToken'
  | 'auth.rateLimited'
  | 'auth.httpsRequired'
  | 'auth.remoteOff'
  | 'auth.badClientName';

export type Result<T> = ({ ok: true } & T) | { ok: false; error: AuthError; status: number };

/** Who is asking: needed for limits, the lockout and the audit log. */
export interface AuthContext {
  zone: Zone;
  ip: string | null;
  userAgent: string | null;
  /** The request came over HTTPS (directly or via a trusted proxy). */
  secure: boolean;
  now?: number;
}

const nowOf = (ctx: { now?: number }) => ctx.now ?? Date.now();
const fail = (error: AuthError, status = 401) => ({ ok: false as const, error, status });

export function sha256Hex(s: string): string {
  return crypto.createHash('sha256').update(s).digest('hex');
}

// ---------------------------------------------------------------- audit log

export function audit(
  event: string,
  ctx: Pick<AuthContext, 'zone' | 'ip' | 'userAgent' | 'now'> | null,
  subject: string | null = null,
  detail: Record<string, unknown> | null = null,
): void {
  try {
    insertAuthLog({
      ts: ctx ? nowOf(ctx) : Date.now(),
      event,
      zone: ctx?.zone ?? null,
      ip: ctx?.ip ?? null,
      user_agent: ctx?.userAgent ? ctx.userAgent.slice(0, 300) : null,
      subject,
      detail: detail ? JSON.stringify(detail) : null,
    });
  } catch (e) {
    console.error('[auth] audit log write failed', e);
  }
}

/** A point-in-time server alert (remote_login, remote_login_failed_burst). */
export function alertEvent(
  type: string,
  severity: 'info' | 'warning',
  ctx: Pick<AuthContext, 'ip' | 'now'>,
  extra: object,
): void {
  try {
    insertAlertEvent({
      ts: nowOf(ctx),
      type,
      severity,
      device_id: '@server',
      payload_json: JSON.stringify({ ip: ctx.ip, ...extra }),
    });
  } catch (e) {
    console.error(`[auth] could not record ${type}`, e);
  }
}

// ---------------------------------------------------------------- the token

/** Constant-time comparison of a presented token with the stored one. */
export function tokenMatches(sent: string | undefined, stored: string | null): boolean {
  if (!sent || !stored) return false;
  const a = crypto.createHash('sha256').update(sent).digest();
  const b = crypto.createHash('sha256').update(stored).digest();
  return crypto.timingSafeEqual(a, b);
}

/** End every session and revoke every client's key. */
export function revokeAll(): number {
  forgetConsoles();
  return deleteAllAuthSessions() + revokeAllAuthApiKeys(Date.now());
}

// ---------------------------------------------------------------- limits

const ipFailures = new Map<string, number[]>();
let failuresInARow = 0;

function ipKey(ctx: AuthContext): string | null {
  return ctx.zone === 'local' ? null : (ctx.ip ?? 'unknown');
}

function ipLimited(ctx: AuthContext): boolean {
  const key = ipKey(ctx);
  if (!key) return false;
  const now = nowOf(ctx);
  const list = (ipFailures.get(key) ?? []).filter((t) => t > now - 3_600_000);
  if (list.length) ipFailures.set(key, list);
  else ipFailures.delete(key);
  const lastMinute = list.filter((t) => t > now - 60_000).length;
  return lastMinute >= IP_LIMIT_MINUTE || list.length >= IP_LIMIT_HOUR;
}

/** Refusal before the token is looked at. */
function precheck(ctx: AuthContext): Result<object> {
  if (!zoneMayLogIn(ctx.zone, getRemoteLogin() === true)) return fail('auth.remoteOff', 403);
  if (ctx.zone === 'remote' && !ctx.secure) return fail('auth.httpsRequired', 403);
  if (ipLimited(ctx)) return fail('auth.rateLimited', 429);
  return { ok: true };
}

function noteFailure(ctx: AuthContext, stage: string): void {
  const key = ipKey(ctx);
  if (key) {
    const list = ipFailures.get(key) ?? [];
    list.push(nowOf(ctx));
    ipFailures.set(key, list);
    if (ipFailures.size > 10_000) ipFailures.delete(ipFailures.keys().next().value!);
  }
  audit('login_failed', ctx, null, { stage });
  if (ctx.zone !== 'remote' || ++failuresInARow < ALERT_AFTER) return;
  alertEvent('remote_login_failed_burst', 'warning', ctx, { failures: failuresInARow });
  failuresInARow = 0;
}

/** For tests: forget the failure counts. */
export function resetAuthMemory(): void {
  ipFailures.clear();
  failuresInARow = 0;
}

/** The checks a login and a pairing share: limits, then the token. */
function checkToken(token: unknown, ctx: AuthContext, stage: string): Result<object> {
  const pre = precheck(ctx);
  if (!pre.ok) return pre;
  if (!tokenMatches(typeof token === 'string' ? token.trim() : '', getAgentToken())) {
    noteFailure(ctx, stage);
    return fail('auth.invalidToken');
  }
  if (ctx.zone === 'remote') failuresInARow = 0;
  return { ok: true };
}

// ---------------------------------------------------------------- browser sessions

export interface NewSession {
  /** The value for the cookie (never stored). */
  id: string;
  remember: boolean;
  expiresAt: number;
}

/** Sign a browser in with the token. */
export function login(
  token: unknown,
  remember: boolean,
  ctx: AuthContext,
): Result<{ session: NewSession }> {
  const r = checkToken(token, ctx, 'login');
  if (!r.ok) return r;
  const session = createSession(ctx, remember);
  audit('login', ctx, null, { remember });
  if (ctx.zone === 'remote') alertEvent('remote_login', 'info', ctx, {});
  return { ok: true, session };
}

function createSession(ctx: AuthContext, remember: boolean): NewSession {
  const now = nowOf(ctx);
  const id = crypto.randomBytes(32).toString('base64url');
  const expiresAt = now + (remember ? REMEMBER_MAX_MS : SESSION_MAX_MS);
  insertAuthSession({
    id_hash: sha256Hex(id),
    created_at: now,
    last_seen_at: now,
    expires_at: expiresAt,
    ip: ctx.ip,
    user_agent: ctx.userAgent ? ctx.userAgent.slice(0, 300) : null,
    remember: remember ? 1 : 0,
  });
  return { id, remember, expiresAt };
}

export function sessionExpired(s: AuthSessionRow, now: number): boolean {
  const idle = s.remember ? REMEMBER_IDLE_MS : SESSION_IDLE_MS;
  return s.expires_at <= now || s.last_seen_at + idle <= now;
}

/**
 * The live session for a cookie value, or null. An expired one is deleted.
 * `touch` records activity (at most once a minute), extending the idle limit.
 * Whether a session counts where the request comes from is decided in access.ts.
 */
export function sessionFor(
  id: string | undefined,
  opts: { now?: number; ip?: string | null; touch?: boolean } = {},
): AuthSessionRow | null {
  if (!id || id.length > 200) return null;
  const now = opts.now ?? Date.now();
  const hash = sha256Hex(id);
  const s = getAuthSession(hash);
  if (!s) return null;
  if (sessionExpired(s, now)) {
    deleteAuthSession(hash);
    return null;
  }
  if (opts.touch !== false && now - s.last_seen_at >= TOUCH_EVERY_MS) {
    touchAuthSession(hash, now, opts.ip ?? null);
    s.last_seen_at = now;
  }
  return s;
}

export function logout(session: AuthSessionRow | null, ctx: AuthContext): void {
  if (!session) return;
  deleteAuthSession(session.id_hash);
  audit('logout', ctx);
}

/** The id the client list shows and DELETE /api/auth/sessions/:id takes. */
export function publicSessionId(idHash: string): string {
  return idHash.slice(0, 16);
}

// ---------------------------------------------------------------- paired clients (API keys)

export interface PairRequest {
  token?: unknown;
  clientName?: unknown;
  /** Never expires (else one year). */
  noExpiry?: unknown;
}

/** Pair a client: the token gives it an API key of its own, with a login's limits. */
export function pairClient(
  body: PairRequest,
  ctx: AuthContext,
): Result<{ keyId: string; token: string; scopes: KeyScope[]; expiresAt: number | null }> {
  const r = checkToken(body.token, ctx, 'pair');
  if (!r.ok) return r;
  if (!validClientName(body.clientName)) return fail('auth.badClientName', 400);
  // Remote access only looks; keys from 0.11.0 may still say 'admin', which
  // no longer means anything (auth/access.ts).
  const scopes: KeyScope[] = ['read'];
  const now = nowOf(ctx);
  const expiresAt = body.noExpiry === true ? null : now + KEY_LIFETIME_MS;
  const name = body.clientName.trim();
  const key = createApiKey({ name, scopes, expiresAt, now });
  audit('paired', ctx, key.keyId, { name, scopes, expiresAt });
  if (ctx.zone === 'remote') alertEvent('remote_login', 'info', ctx, { client: name });
  return { ok: true, ...key, scopes, expiresAt };
}

/** Revoke a key; `self` when the client gave up its own key (unpairing). */
export function revokeKey(keyId: string, ctx: AuthContext, self = false): boolean {
  const ok = revokeAuthApiKey(keyId, nowOf(ctx));
  if (ok) audit('key_revoked', ctx, keyId, self ? { self: true } : null);
  return ok;
}

// ---------------------------------------------------------------- cookies

/** The value of one cookie from a Cookie header. */
export function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || undefined;
  }
  return undefined;
}

/**
 * Set-Cookie for a session. `Secure` only over HTTPS: a browser drops a
 * Secure cookie set over plain HTTP, which is how the LAN reaches this server.
 * Without "remember" it is a browser-session cookie (the server still ends it
 * after 12 hours).
 */
export function sessionCookie(s: NewSession, secure: boolean, now = Date.now()): string {
  const parts = [`${SESSION_COOKIE}=${s.id}`, 'Path=/', 'HttpOnly', 'SameSite=Strict'];
  if (s.remember) parts.push(`Max-Age=${Math.max(0, Math.ceil((s.expiresAt - now) / 1000))}`);
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearedSessionCookie(secure: boolean): string {
  return [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0']
    .concat(secure ? ['Secure'] : [])
    .join('; ');
}
