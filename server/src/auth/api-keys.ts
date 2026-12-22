// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';
import {
  getAuthApiKey,
  getAuthUser,
  insertAuthApiKey,
  touchAuthApiKey,
  type AuthApiKeyRow,
} from '../db/dao.js';

/**
 * API keys for paired clients (remote-access design §5.4): another DishyWarden
 * that reads this one through the relay. A person pairs it once with password
 * and authenticator code; from then on it sends
 * `Authorization: Bearer dwk_<keyId>_<secret>` on every request.
 *
 * Only the SHA-256 of the secret is stored. A key is `read` or `read`+`admin`;
 * an admin key from outside still needs a step-up (authenticator code, valid
 * 10 minutes) before it may change settings, like a login session.
 */

export type KeyScope = 'read' | 'admin';

export const KEY_PREFIX = 'dwk_';
/** Default lifetime of a key. */
export const KEY_LIFETIME_MS = 365 * 86_400_000;
const TOUCH_EVERY_MS = 60_000;
const KEY_ID_RE = /^[0-9a-f]{16}$/;
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

/** A key as the access check needs it. */
export interface ApiKey {
  keyId: string;
  name: string;
  scopes: KeyScope[];
  step_up_at: number | null;
}

export function parseScopes(json: string): KeyScope[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((s): s is KeyScope => s === 'read' || s === 'admin') : [];
  } catch {
    return [];
  }
}

/** The bearer token in an Authorization header, or undefined. */
export function bearerOf(header: string | string[] | undefined): string | undefined {
  const v = Array.isArray(header) ? header[0] : header;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(v ?? '');
  return m ? m[1] : undefined;
}

/** Split `dwk_<keyId>_<secret>`. The secret is base64url, which may hold `_`. */
export function parseKeyToken(token: string): { keyId: string; secret: string } | null {
  if (!token.startsWith(KEY_PREFIX)) return null;
  const keyId = token.slice(KEY_PREFIX.length, KEY_PREFIX.length + 16);
  const secret = token.slice(KEY_PREFIX.length + 17);
  if (token[KEY_PREFIX.length + 16] !== '_' || !KEY_ID_RE.test(keyId) || !SECRET_RE.test(secret))
    return null;
  return { keyId, secret };
}

const sha256Hex = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** Make a key. Returns the token, which exists in clear only here. */
export function createApiKey(opts: {
  name: string;
  scopes: KeyScope[];
  expiresAt: number | null;
  now: number;
  /** Pairing checked the authenticator: counts as a step-up. */
  stepUp: boolean;
}): { keyId: string; token: string } {
  const keyId = crypto.randomBytes(8).toString('hex');
  const secret = crypto.randomBytes(32).toString('base64url');
  insertAuthApiKey({
    key_id: keyId,
    secret_hash: sha256Hex(secret),
    name: opts.name,
    scopes: JSON.stringify(opts.scopes),
    step_up_at: opts.stepUp ? opts.now : null,
    created_at: opts.now,
    expires_at: opts.expiresAt,
    last_used_at: null,
    last_used_ip: null,
    revoked_at: null,
  });
  return { keyId, token: `${KEY_PREFIX}${keyId}_${secret}` };
}

/** Is this stored key usable now? */
export function keyLive(row: AuthApiKeyRow, now: number): boolean {
  return !row.revoked_at && (row.expires_at === null || row.expires_at > now);
}

/**
 * The live key for a bearer token, or null (unknown, wrong secret, revoked,
 * expired, or no administrator account any more). Records use at most once a
 * minute.
 */
export function apiKeyFor(
  token: string | undefined,
  opts: { now?: number; ip?: string | null; touch?: boolean } = {},
): ApiKey | null {
  if (!token || token.length > 200) return null;
  const parsed = parseKeyToken(token);
  if (!parsed) return null;
  const row = getAuthApiKey(parsed.keyId);
  if (!row) return null;
  const a = Buffer.from(sha256Hex(parsed.secret), 'hex');
  const b = Buffer.from(row.secret_hash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const now = opts.now ?? Date.now();
  if (!keyLive(row, now) || !getAuthUser()?.totp_secret_enc) return null;
  if (opts.touch !== false && now - (row.last_used_at ?? 0) >= TOUCH_EVERY_MS)
    touchAuthApiKey(row.key_id, now, opts.ip ?? null);
  return {
    keyId: row.key_id,
    name: row.name,
    scopes: parseScopes(row.scopes),
    step_up_at: row.step_up_at,
  };
}

/** What a client may be called: 1–64 printable characters. */
export function validClientName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.trim().length >= 1 &&
    name.length <= 64 &&
    !/[\u0000-\u001f\u007f]/.test(name)
  );
}
