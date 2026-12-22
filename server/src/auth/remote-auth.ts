// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';
import {
  advanceTotpStep,
  clearApiKeyStepUps,
  deleteAllAuthSessions,
  deleteAuthSession,
  deleteAuthUser,
  getAuthSession,
  getAuthUser,
  insertAlertEvent,
  insertAuthLog,
  insertAuthSession,
  listUnusedRecoveryCodes,
  setAuthFailures,
  setAuthTotp,
  revokeAuthApiKey,
  stepUpAuthApiKey,
  stepUpAuthSession,
  touchAuthSession,
  upsertAuthUser,
  useRecoveryCode,
  type AuthSessionRow,
  type AuthUserRow,
} from '../db/dao.js';
import {
  MIN_PASSWORD_LENGTH,
  hashSecret,
  looksLikeRecoveryCode,
  newRecoveryCode,
  normalizeRecoveryCode,
  verifySecret,
} from './password.js';
import {
  KEY_LIFETIME_MS,
  createApiKey,
  validClientName,
  type ApiKey,
  type KeyScope,
} from './api-keys.js';
import { seal, unseal } from './seal.js';
import { base32Decode, newTotpSecret, otpauthUri, verifyTotp } from './totp.js';
import type { Zone } from './zone.js';

/**
 * The administrator account and its sessions (remote-access design §5):
 * password + Google Authenticator login, sessions, the 10-minute step-up for
 * admin actions from outside, rate limits and the account lockout.
 *
 * The lockout counts only failures from outside (`remote` zone) and only
 * refuses logins from outside: someone on the internet guessing passwords can
 * lock the remote door, but never the administrator at the machine or on the
 * LAN.
 */

export const SESSION_COOKIE = 'dw_session';
export const SESSION_IDLE_MS = 30 * 60_000;
export const SESSION_MAX_MS = 12 * 3_600_000;
export const REMEMBER_IDLE_MS = 2 * 86_400_000;
export const REMEMBER_MAX_MS = 7 * 86_400_000;
export const STEP_UP_MS = 10 * 60_000;
export const CHALLENGE_MS = 5 * 60_000;
/** Codes a login challenge may be tried with before the password is needed again. */
export const CHALLENGE_TRIES = 3;
export const ENROLL_MS = 10 * 60_000;
export const RECOVERY_CODE_COUNT = 10;
/** Failed attempts allowed per client address: per minute and per hour. */
export const IP_LIMIT_MINUTE = 5;
export const IP_LIMIT_HOUR = 20;
/** Consecutive failures from outside before the account locks for remote logins. */
export const LOCK_AFTER = 10;
export const LOCK_BASE_MS = 15 * 60_000;
export const LOCK_MAX_MS = 24 * 3_600_000;
/** last_seen_at is written at most this often, not on every poll. */
const TOUCH_EVERY_MS = 60_000;
export const AUTH_LOG_KEEP_MS = 90 * 86_400_000;

/** Recovery codes carry ~50 bits; a lighter scrypt keeps binding (10 hashes) quick. */
const RECOVERY_COST = { N: 2 ** 14, r: 8, p: 1 };

export type AuthError =
  | 'auth.invalidCredentials'
  | 'auth.locked'
  | 'auth.rateLimited'
  | 'auth.httpsRequired'
  | 'auth.loginRequired'
  | 'auth.noAccount'
  | 'auth.badUsername'
  | 'auth.passwordTooShort'
  | 'auth.enrollExpired'
  | 'auth.badClientName'
  | 'auth.keyScope';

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

/** A point-in-time server alert (remote_login, remote_login_failed_burst,
 *  remote_config_changed). */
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

// ---------------------------------------------------------------- account

export interface AccountState {
  exists: boolean;
  username: string | null;
  enrolled: boolean;
  recoveryCodesLeft: number;
}

export function accountState(): AccountState {
  const u = getAuthUser();
  return {
    exists: !!u,
    username: u?.username ?? null,
    enrolled: !!u?.totp_secret_enc,
    recoveryCodesLeft: u?.totp_secret_enc ? listUnusedRecoveryCodes().length : 0,
  };
}

export function validUsername(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.trim() === name &&
    name.length >= 1 &&
    name.length <= 64 &&
    !/[\u0000-\u001f\u007f:]/.test(name)
  );
}

/** Revoke every session and every API key's step-up (password or authenticator changed). */
export function revokeAll(): number {
  const n = deleteAllAuthSessions();
  clearApiKeyStepUps();
  return n;
}

/** Create the account, or change its username and password. Signs everyone out. */
export async function setAccount(
  username: unknown,
  password: unknown,
  ctx: AuthContext,
): Promise<Result<{ created: boolean }>> {
  if (!validUsername(username)) return fail('auth.badUsername', 400);
  if (typeof password !== 'string' || [...password].length < MIN_PASSWORD_LENGTH)
    return fail('auth.passwordTooShort', 400);
  if (password.length > 1024) return fail('auth.passwordTooShort', 400);
  const existed = !!getAuthUser();
  upsertAuthUser(username, await hashSecret(password), nowOf(ctx));
  // A new password (set on this computer) also lifts a lockout from outside.
  setAuthFailures(0, null, 0);
  if (existed) revokeAll();
  audit(existed ? 'account_changed' : 'account_created', ctx, username);
  return { ok: true, created: !existed };
}

export function removeAccount(ctx: AuthContext): void {
  const u = getAuthUser();
  deleteAuthUser();
  clearApiKeyStepUps();
  pendingEnroll = null;
  audit('account_deleted', ctx, u?.username ?? null);
}

// ---------------------------------------------------------------- authenticator binding

let pendingEnroll: { secret: string; expires: number } | null = null;

/** Start binding an authenticator: a new secret, kept in memory until confirmed. */
export function startEnroll(ctx: AuthContext): Result<{ secret: string; uri: string }> {
  const u = getAuthUser();
  if (!u) return fail('auth.noAccount', 400);
  const secret = newTotpSecret();
  pendingEnroll = { secret, expires: nowOf(ctx) + ENROLL_MS };
  return { ok: true, secret, uri: otpauthUri(u.username, secret) };
}

/**
 * Finish binding: the code the app shows proves it has the secret. Replaces
 * the authenticator and recovery codes, and signs everyone out. Returns the
 * recovery codes — the only time they exist in clear.
 */
export async function confirmEnroll(
  code: unknown,
  ctx: AuthContext,
): Promise<Result<{ recoveryCodes: string[] }>> {
  const u = getAuthUser();
  if (!u) return fail('auth.noAccount', 400);
  const now = nowOf(ctx);
  if (!pendingEnroll || pendingEnroll.expires < now) {
    pendingEnroll = null;
    return fail('auth.enrollExpired', 400);
  }
  const step = verifyTotp(base32Decode(pendingEnroll.secret), String(code ?? ''), now, null);
  if (step === null) return fail('auth.invalidCredentials', 400);
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
  const hashes = await Promise.all(
    codes.map((c) => hashSecret(normalizeRecoveryCode(c), RECOVERY_COST)),
  );
  setAuthTotp(seal(pendingEnroll.secret), hashes, now);
  advanceTotpStep(step);
  pendingEnroll = null;
  revokeAll();
  audit('totp_bound', ctx, u.username);
  return { ok: true, recoveryCodes: codes };
}

// ---------------------------------------------------------------- limits and lockout

const ipFailures = new Map<string, number[]>();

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

function isLocked(u: AuthUserRow | null, ctx: AuthContext): boolean {
  return ctx.zone === 'remote' && !!u?.locked_until && u.locked_until > nowOf(ctx);
}

/** Refusal before any secret is checked: limited address, locked account, plain HTTP from outside. */
function precheck(u: AuthUserRow | null, ctx: AuthContext): AuthError | null {
  if (ctx.zone === 'remote' && !ctx.secure) return 'auth.httpsRequired';
  if (ipLimited(ctx)) return 'auth.rateLimited';
  if (isLocked(u, ctx)) return 'auth.locked';
  return null;
}

const statusOf = (e: AuthError) =>
  e === 'auth.rateLimited' || e === 'auth.locked' ? 429 : e === 'auth.httpsRequired' ? 403 : 401;

function noteFailure(u: AuthUserRow | null, ctx: AuthContext, stage: string): void {
  const now = nowOf(ctx);
  const key = ipKey(ctx);
  if (key) {
    const list = ipFailures.get(key) ?? [];
    list.push(now);
    ipFailures.set(key, list);
    if (ipFailures.size > 10_000) ipFailures.delete(ipFailures.keys().next().value!);
  }
  audit('login_failed', ctx, u?.username ?? null, { stage });
  if (!u || ctx.zone !== 'remote') return;
  const failed = u.failed_count + 1;
  if (failed < LOCK_AFTER) {
    setAuthFailures(failed, u.locked_until, u.lock_count);
    return;
  }
  const lockMs = Math.min(LOCK_BASE_MS * 2 ** u.lock_count, LOCK_MAX_MS);
  setAuthFailures(0, now + lockMs, u.lock_count + 1);
  audit('locked', ctx, u.username, { minutes: Math.round(lockMs / 60_000) });
  alertEvent('remote_login_failed_burst', 'warning', ctx, {
    failures: failed,
    lockedMinutes: Math.round(lockMs / 60_000),
  });
}

function noteSuccess(u: AuthUserRow): void {
  if (u.failed_count || u.locked_until || u.lock_count) setAuthFailures(0, null, 0);
}

/** For tests: forget the per-address failure counts and any pending binding. */
export function resetAuthMemory(): void {
  ipFailures.clear();
  challenges.clear();
  pendingEnroll = null;
}

// ---------------------------------------------------------------- login

const challenges = new Map<string, { expires: number; tries: number }>();
let dummyHash: Promise<string> | null = null;

function constantTimeEqual(a: string, b: string): boolean {
  return crypto.timingSafeEqual(
    crypto.createHash('sha256').update(a).digest(),
    crypto.createHash('sha256').update(b).digest(),
  );
}

/** Step 1: the password. Returns a short-lived challenge for step 2. */
export async function loginPassword(
  username: unknown,
  password: unknown,
  ctx: AuthContext,
): Promise<Result<{ challenge: string }>> {
  const u = getAuthUser();
  const pre = precheck(u, ctx);
  if (pre) return fail(pre, statusOf(pre));
  // Always run scrypt, so the time taken does not tell whether the account exists.
  dummyHash ??= hashSecret(crypto.randomBytes(16).toString('hex'));
  const pwOk = await verifySecret(String(password ?? ''), u?.pw_hash ?? (await dummyHash));
  const nameOk = !!u && constantTimeEqual(String(username ?? ''), u.username);
  if (!u || !pwOk || !nameOk || !u.totp_secret_enc) {
    noteFailure(u, ctx, 'password');
    return fail('auth.invalidCredentials');
  }
  const now = nowOf(ctx);
  for (const [k, c] of challenges) if (c.expires < now) challenges.delete(k);
  const challenge = crypto.randomBytes(32).toString('base64url');
  challenges.set(sha256Hex(challenge), { expires: now + CHALLENGE_MS, tries: 0 });
  return { ok: true, challenge };
}

/** Check a TOTP or recovery code against the account. Returns what matched, or null. */
async function checkCode(
  u: AuthUserRow,
  code: string,
  now: number,
  allowRecovery: boolean,
): Promise<'totp' | 'recovery' | null> {
  if (allowRecovery && looksLikeRecoveryCode(code)) {
    const norm = normalizeRecoveryCode(code);
    for (const row of listUnusedRecoveryCodes()) {
      if ((await verifySecret(norm, row.code_hash)) && useRecoveryCode(row.id, now))
        return 'recovery';
    }
    return null;
  }
  const secret = u.totp_secret_enc ? unseal(u.totp_secret_enc) : null;
  if (!secret) return null;
  const step = verifyTotp(base32Decode(secret), code, now, u.totp_last_step);
  return step !== null && advanceTotpStep(step) ? 'totp' : null;
}

export interface NewSession {
  /** The value for the cookie (never stored). */
  id: string;
  remember: boolean;
  expiresAt: number;
}

/** Step 2: the authenticator code (or a recovery code). Starts a session. */
export async function loginCode(
  challenge: unknown,
  code: unknown,
  remember: boolean,
  ctx: AuthContext,
): Promise<Result<{ session: NewSession; usedRecovery: boolean }>> {
  const u = getAuthUser();
  const pre = precheck(u, ctx);
  if (pre) return fail(pre, statusOf(pre));
  const now = nowOf(ctx);
  const key = sha256Hex(String(challenge ?? ''));
  const ch = challenges.get(key);
  if (!ch || ch.expires < now || !u) {
    challenges.delete(key);
    return fail('auth.loginRequired');
  }
  const matched = await checkCode(u, String(code ?? '').trim(), now, true);
  if (!matched) {
    ch.tries += 1;
    if (ch.tries >= CHALLENGE_TRIES) challenges.delete(key);
    noteFailure(u, ctx, 'code');
    return fail('auth.invalidCredentials');
  }
  challenges.delete(key);
  noteSuccess(u);
  const session = createSession(ctx, remember);
  audit('login', ctx, u.username, {
    remember,
    ...(matched === 'recovery'
      ? { recoveryCode: true, recoveryCodesLeft: listUnusedRecoveryCodes().length }
      : {}),
  });
  if (ctx.zone === 'remote') alertEvent('remote_login', 'info', ctx, { username: u.username });
  return { ok: true, session, usedRecovery: matched === 'recovery' };
}

// ---------------------------------------------------------------- sessions

function createSession(ctx: AuthContext, remember: boolean): NewSession {
  const now = nowOf(ctx);
  const id = crypto.randomBytes(32).toString('base64url');
  const expiresAt = now + (remember ? REMEMBER_MAX_MS : SESSION_MAX_MS);
  insertAuthSession({
    id_hash: sha256Hex(id),
    created_at: now,
    last_seen_at: now,
    expires_at: expiresAt,
    // Logging in checked the authenticator, so it counts as a step-up.
    step_up_at: now,
    ip: ctx.ip,
    user_agent: ctx.userAgent ? ctx.userAgent.slice(0, 300) : null,
    remember: remember ? 1 : 0,
  });
  return { id, remember, expiresAt };
}

function expired(s: AuthSessionRow, now: number): boolean {
  const idle = s.remember ? REMEMBER_IDLE_MS : SESSION_IDLE_MS;
  return s.expires_at <= now || s.last_seen_at + idle <= now;
}

/**
 * The live session for a cookie value, or null. An expired one is deleted.
 * `touch` records activity (at most once a minute), extending the idle limit.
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
  if (expired(s, now) || !getAuthUser()?.totp_secret_enc) {
    deleteAuthSession(hash);
    return null;
  }
  if (opts.touch !== false && now - s.last_seen_at >= TOUCH_EVERY_MS) {
    touchAuthSession(hash, now, opts.ip ?? null);
    s.last_seen_at = now;
  }
  return s;
}

export function stepUpValid(s: { step_up_at: number | null } | null, now = Date.now()): boolean {
  return !!s?.step_up_at && s.step_up_at + STEP_UP_MS > now;
}

/** Re-check the authenticator for a session, for admin actions from outside. */
export async function stepUp(
  session: AuthSessionRow | null,
  code: unknown,
  ctx: AuthContext,
): Promise<Result<{ validUntil: number }>> {
  if (!session) return fail('auth.loginRequired');
  const u = getAuthUser();
  const pre = precheck(u, ctx);
  if (pre) return fail(pre, statusOf(pre));
  if (!u) return fail('auth.loginRequired');
  const now = nowOf(ctx);
  const matched = await checkCode(u, String(code ?? '').trim(), now, false);
  if (!matched) {
    noteFailure(u, ctx, 'step_up');
    return fail('auth.invalidCredentials');
  }
  noteSuccess(u);
  stepUpAuthSession(session.id_hash, now);
  audit('step_up', ctx, u.username);
  return { ok: true, validUntil: now + STEP_UP_MS };
}

// ---------------------------------------------------------------- paired clients (API keys)

export interface PairRequest {
  username?: unknown;
  password?: unknown;
  code?: unknown;
  clientName?: unknown;
  scopes?: unknown;
  /** Never expires (else one year). */
  noExpiry?: unknown;
}

/**
 * Pair a client (remote-access design §5.4): password and authenticator code,
 * with the same limits and lockout as a login, give an API key. Recovery codes
 * are not accepted here: they are for a person who lost the phone, not for
 * handing out keys. The code just checked counts as a step-up for 10 minutes.
 */
export async function pairClient(
  body: PairRequest,
  ctx: AuthContext,
): Promise<Result<{ keyId: string; token: string; scopes: KeyScope[]; expiresAt: number | null }>> {
  const u = getAuthUser();
  const pre = precheck(u, ctx);
  if (pre) return fail(pre, statusOf(pre));
  if (!validClientName(body.clientName)) return fail('auth.badClientName', 400);
  const scopes: KeyScope[] =
    Array.isArray(body.scopes) && body.scopes.includes('admin') ? ['read', 'admin'] : ['read'];
  dummyHash ??= hashSecret(crypto.randomBytes(16).toString('hex'));
  const pwOk = await verifySecret(String(body.password ?? ''), u?.pw_hash ?? (await dummyHash));
  const nameOk = !!u && constantTimeEqual(String(body.username ?? ''), u.username);
  const now = nowOf(ctx);
  const codeOk =
    !!u && pwOk && nameOk && (await checkCode(u, String(body.code ?? '').trim(), now, false));
  if (!u || !codeOk) {
    noteFailure(u, ctx, 'pair');
    return fail('auth.invalidCredentials');
  }
  noteSuccess(u);
  const expiresAt = body.noExpiry === true ? null : now + KEY_LIFETIME_MS;
  const name = String(body.clientName).trim();
  const key = createApiKey({ name, scopes, expiresAt, now, stepUp: true });
  audit('paired', ctx, key.keyId, { name, scopes, expiresAt });
  if (ctx.zone === 'remote')
    alertEvent('remote_login', 'info', ctx, { username: u.username, client: name });
  return { ok: true, ...key, scopes, expiresAt };
}

/** Step-up for an admin API key: the client relays a code its user typed. */
export async function stepUpKey(
  key: ApiKey,
  code: unknown,
  ctx: AuthContext,
): Promise<Result<{ validUntil: number }>> {
  if (!key.scopes.includes('admin')) return fail('auth.keyScope', 403);
  const u = getAuthUser();
  const pre = precheck(u, ctx);
  if (pre) return fail(pre, statusOf(pre));
  if (!u) return fail('auth.loginRequired');
  const now = nowOf(ctx);
  if (!(await checkCode(u, String(code ?? '').trim(), now, false))) {
    noteFailure(u, ctx, 'step_up');
    return fail('auth.invalidCredentials');
  }
  noteSuccess(u);
  stepUpAuthApiKey(key.keyId, now);
  audit('step_up', ctx, key.keyId);
  return { ok: true, validUntil: now + STEP_UP_MS };
}

/** Revoke a key; `self` when the client gave up its own key (unpairing). */
export function revokeKey(keyId: string, ctx: AuthContext, self = false): boolean {
  const ok = revokeAuthApiKey(keyId, nowOf(ctx));
  if (ok) audit('key_revoked', ctx, keyId, self ? { self: true } : null);
  return ok;
}

export function logout(session: AuthSessionRow | null, ctx: AuthContext): void {
  if (!session) return;
  deleteAuthSession(session.id_hash);
  audit('logout', ctx, getAuthUser()?.username ?? null);
}

/** The id the session list shows and DELETE /api/auth/sessions/:id takes. */
export function publicSessionId(idHash: string): string {
  return idHash.slice(0, 16);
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
