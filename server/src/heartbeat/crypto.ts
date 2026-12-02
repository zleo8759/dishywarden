// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Encrypted request envelope, per the heartbeat server API (docs/superpowers/api.yaml,
// EncryptedPayload):
//   1. random AES-256 key (32 bytes) + random 12-byte nonce,
//   2. AES-256-GCM over the business JSON -> encrypted_data,
//   3. RSA-OAEP-SHA256 with the server public key over the AES key -> encrypted_key,
//   4. send { encrypted_key, encrypted_data, nonce }, all standard Base64.
// The spec does not say where the GCM tag goes; it is appended to the ciphertext,
// which is what Go's cipher.AEAD Seal/Open (the usual server side) expects.

/**
 * The server key shipped with the software: server/keys/cloud-public-key.pem
 * (PEM, SPKI or PKCS#1), when the package contains one. With it, messages are
 * encrypted to that key and the key the server publishes is checked against
 * it; without it there is no such check and the published key is used as it
 * comes. HEARTBEAT_PUBKEY does the same as the file and wins over it.
 */
const PACKAGED_KEY_FILE = fileURLToPath(
  new URL('../../keys/cloud-public-key.pem', import.meta.url),
);
let packaged: { file: string; pem: string } | null = null;

/** PEM of the packaged key, '' when the package has none. */
export function packagedKeyPem(file: string = PACKAGED_KEY_FILE): string {
  if (packaged?.file === file) return packaged.pem;
  let pem = '';
  try {
    pem = readFileSync(file, 'utf8').trim();
  } catch {
    /* no key in the package */
  }
  packaged = { file, pem };
  return pem;
}

/** PEM of the pinned key (environment, else package), '' when none. */
function pinnedPem(): string {
  return (process.env.HEARTBEAT_PUBKEY || packagedKeyPem()).replace(/\\n/g, '\n').trim();
}

const MIN_RSA_BITS = 2048;

export interface EncryptedPayload {
  encrypted_key: string;
  encrypted_data: string;
  nonce: string;
}

let cached: { pem: string; key: crypto.KeyObject } | null = null;
/** Key obtained from the server itself (see collector/heartbeat.ts). */
let fetchedPem = '';

/** Parse and check a server key: RSA, at least MIN_RSA_BITS. Throws otherwise. */
export function parseServerKey(pem: string): crypto.KeyObject {
  const key = crypto.createPublicKey(pem);
  const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
  if (key.asymmetricKeyType !== 'rsa' || bits < MIN_RSA_BITS) {
    throw new Error(`[heartbeat] server key must be RSA >= ${MIN_RSA_BITS} bits`);
  }
  return key;
}

/**
 * The PEM out of a public-key response: either the PEM text itself or a JSON
 * object carrying it (public_key / publicKey / key / pem, possibly under
 * `data`). Null when there is none.
 */
export function extractPem(text: string): string | null {
  const find = (s: string) =>
    /-----BEGIN (?:RSA )?PUBLIC KEY-----[\s\S]+?-----END (?:RSA )?PUBLIC KEY-----/.exec(s)?.[0] ??
    null;
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const src = (obj.data && typeof obj.data === 'object' ? obj.data : obj) as Record<
        string,
        unknown
      >;
      for (const k of ['public_key', 'publicKey', 'key', 'pem']) {
        const v = src[k];
        if (typeof v === 'string') return find(v.replace(/\\n/g, '\n'));
      }
    } catch {
      /* not JSON after all */
    }
    return null;
  }
  return find(trimmed);
}

/** Use a key the server handed out (validated; throws when unusable). Pass ''
 *  to forget it. */
export function setFetchedServerKey(pem: string): void {
  if (pem) parseServerKey(pem);
  fetchedPem = pem;
}

/** Where the active key comes from: pinned by the environment, shipped in the
 *  package, or fetched from the server. */
export function serverKeySource(): 'env' | 'package' | 'fetched' | null {
  if (process.env.HEARTBEAT_PUBKEY) return 'env';
  if (packagedKeyPem()) return 'package';
  return fetchedPem ? 'fetched' : null;
}

/** Whether a PEM is the same public key as the pinned one (compared as keys,
 *  so PKCS#1 vs SPKI or different line wrapping do not matter). */
export function matchesPinnedKey(pem: string): boolean {
  const pinned = pinnedPem();
  if (!pinned) return false;
  const der = (p: string) => parseServerKey(p).export({ type: 'spki', format: 'der' });
  return der(pinned).equals(der(pem));
}

/** The active server public key, or null when there is none yet: the pinned
 *  key when there is one, else the key fetched from the server. PEM may arrive
 *  with literal "\n" from a one-line env value. Throws on a non-RSA or
 *  too-short key. */
export function getServerKey(): crypto.KeyObject | null {
  const pem = pinnedPem() || fetchedPem.trim();
  if (!pem) return null;
  if (cached?.pem === pem) return cached.key;
  const key = parseServerKey(pem);
  cached = { pem, key };
  return key;
}

/** Encrypt a JSON-serializable body for the server public key. */
export function seal(body: unknown, serverKey: crypto.KeyObject): EncryptedPayload {
  const aesKey = crypto.randomBytes(32);
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, nonce);
  const ct = Buffer.concat([cipher.update(JSON.stringify(body), 'utf8'), cipher.final()]);
  const encryptedKey = crypto.publicEncrypt(
    { key: serverKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    aesKey,
  );
  return {
    encrypted_key: encryptedKey.toString('base64'),
    encrypted_data: Buffer.concat([ct, cipher.getAuthTag()]).toString('base64'),
    nonce: nonce.toString('base64'),
  };
}

/** Reverse of seal(), for tests and local mock servers. Throws on a wrong key
 *  or a tampered payload (GCM tag check). */
export function open(p: EncryptedPayload, privateKey: crypto.KeyObject): unknown {
  const aesKey = crypto.privateDecrypt(
    { key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(p.encrypted_key, 'base64'),
  );
  const data = Buffer.from(p.encrypted_data, 'base64');
  if (data.length < 16) throw new Error('payload too short');
  const d = crypto.createDecipheriv('aes-256-gcm', aesKey, Buffer.from(p.nonce, 'base64'));
  d.setAuthTag(data.subarray(-16));
  const pt = Buffer.concat([d.update(data.subarray(0, -16)), d.final()]);
  return JSON.parse(pt.toString('utf8'));
}
