// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';
import { promisify } from 'node:util';

/**
 * Password and recovery-code hashing with Node's built-in scrypt (no new
 * dependency). Stored as `scrypt$N$r$p$salt$hash` (salt and hash base64url),
 * so the cost can be raised later without breaking stored hashes.
 */

const scrypt = promisify(crypto.scrypt) as (
  password: string | Buffer,
  salt: Buffer,
  keylen: number,
  options: crypto.ScryptOptions,
) => Promise<Buffer>;

export const SCRYPT_N = 2 ** 15;
export const SCRYPT_R = 8;
export const SCRYPT_P = 1;
const KEY_LEN = 32;
/** scrypt needs 128·N·r bytes; leave headroom over Node's 32 MiB default. */
const MAXMEM = 64 * 1024 * 1024;

export const MIN_PASSWORD_LENGTH = 10;

export async function hashSecret(
  secret: string,
  cost: { N: number; r: number; p: number } = { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(secret.normalize('NFKC'), salt, KEY_LEN, { ...cost, maxmem: MAXMEM });
  return [
    'scrypt',
    cost.N,
    cost.r,
    cost.p,
    salt.toString('base64url'),
    hash.toString('base64url'),
  ].join('$');
}

/** Compare a secret with a stored hash in constant time. False for a malformed hash. */
export async function verifySecret(secret: string, stored: string): Promise<boolean> {
  const parts = String(stored ?? '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [N, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
  if (![N, r, p].every((n) => Number.isInteger(n) && n > 0)) return false;
  const salt = Buffer.from(parts[4]!, 'base64url');
  const want = Buffer.from(parts[5]!, 'base64url');
  if (want.length === 0) return false;
  try {
    const got = await scrypt(secret.normalize('NFKC'), salt, want.length, {
      N,
      r,
      p,
      maxmem: MAXMEM,
    });
    return crypto.timingSafeEqual(got, want);
  } catch {
    return false;
  }
}

/** Recovery codes: 10 characters from an unambiguous alphabet, shown as xxxxx-xxxxx. */
const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export function newRecoveryCode(): string {
  let s = '';
  for (let i = 0; i < 10; i++) s += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}

/** The canonical form a recovery code is hashed and compared in. */
export function normalizeRecoveryCode(code: string): string {
  return String(code ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** Does this look like a recovery code rather than a 6-digit TOTP code? */
export function looksLikeRecoveryCode(code: string): boolean {
  return normalizeRecoveryCode(code).length === 10;
}
