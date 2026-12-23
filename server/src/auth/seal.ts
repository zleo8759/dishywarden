// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';
import { secretKey } from './secret-key.js';

/**
 * AES-256-GCM sealing of small secrets kept in the database (the
 * keys of paired sites). The key is the installation's master key in secret.key, which is
 * not in the database, so a copied database alone reveals nothing.
 * Format: `s1.` + base64url(iv ‖ tag ‖ ciphertext).
 */

const PREFIX = 's1.';

export function seal(plain: string, key: Buffer = secretKey()): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64url');
}

/** Null for anything malformed, sealed with another key, or tampered with. */
export function unseal(sealed: string, key: Buffer = secretKey()): string | null {
  if (!sealed?.startsWith(PREFIX)) return null;
  try {
    const raw = Buffer.from(sealed.slice(PREFIX.length), 'base64url');
    if (raw.length < 12 + 16 + 1) return null;
    const d = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}
