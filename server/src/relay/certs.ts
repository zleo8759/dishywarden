// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import tls from 'node:tls';
import { RELAY_DIR } from './identity.js';

/**
 * The certificate the relay address is served with. Its private key exists on
 * this computer only: the cloud server passes the visitor's encrypted bytes
 * through without being able to read them (remote-access design §6.1).
 *
 * The files are written by the certificate client (phase 3b, relay/acme.ts)
 * and read here; they are picked up again when they change.
 */
export const CERT_FILE = join(RELAY_DIR, 'cert.pem');
export const KEY_FILE = join(RELAY_DIR, 'tls.key');

export interface CertState {
  /** A certificate is loaded and covers the relay hostname. */
  ok: boolean;
  /** Why not, when not: 'missing' | 'wrongName' | 'expired' | 'invalid'. */
  problem: string | null;
  notAfter: number | null;
  issuer: string | null;
  /** SHA-256 of the certificate's public key, base64: what the desktop client pins (phase 4). */
  spkiSha256: string | null;
}

let loaded: {
  stamp: string;
  hostname: string;
  ctx: tls.SecureContext | null;
  state: CertState;
} | null = null;

function stampOf(): string | null {
  try {
    const c = statSync(CERT_FILE);
    const k = statSync(KEY_FILE);
    return `${c.mtimeMs}:${c.size}:${k.mtimeMs}:${k.size}`;
  } catch {
    return null;
  }
}

function load(hostname: string, now: number): typeof loaded {
  const stamp = stampOf();
  if (!stamp) {
    return {
      stamp: '',
      hostname,
      ctx: null,
      state: { ok: false, problem: 'missing', notAfter: null, issuer: null, spkiSha256: null },
    };
  }
  try {
    const certPem = readFileSync(CERT_FILE, 'utf8');
    const keyPem = readFileSync(KEY_FILE, 'utf8');
    const leaf = new crypto.X509Certificate(certPem);
    const notAfter = Date.parse(leaf.validTo);
    const spki = crypto
      .createHash('sha256')
      .update(leaf.publicKey.export({ type: 'spki', format: 'der' }))
      .digest('base64');
    const base = { notAfter, issuer: leaf.issuer.replace(/\n/g, ', '), spkiSha256: spki };
    if (!leaf.checkPrivateKey(crypto.createPrivateKey(keyPem))) {
      return { stamp, hostname, ctx: null, state: { ok: false, problem: 'invalid', ...base } };
    }
    if (!leaf.checkHost(hostname)) {
      return { stamp, hostname, ctx: null, state: { ok: false, problem: 'wrongName', ...base } };
    }
    const ctx = tls.createSecureContext({ cert: certPem, key: keyPem, minVersion: 'TLSv1.2' });
    const expired = Number.isFinite(notAfter) && notAfter <= now;
    return {
      stamp,
      hostname,
      ctx: expired ? null : ctx,
      state: { ok: !expired, problem: expired ? 'expired' : null, ...base },
    };
  } catch {
    return {
      stamp,
      hostname,
      ctx: null,
      state: { ok: false, problem: 'invalid', notAfter: null, issuer: null, spkiSha256: null },
    };
  }
}

function current(hostname: string, now: number): NonNullable<typeof loaded> {
  const stamp = stampOf() ?? '';
  if (!loaded || loaded.stamp !== stamp || loaded.hostname !== hostname) {
    loaded = load(hostname, now);
  }
  // Expiry is checked on every use; the files need not change for it.
  if (loaded!.state.ok && loaded!.state.notAfter != null && loaded!.state.notAfter <= now) {
    loaded = load(hostname, now);
  }
  return loaded!;
}

/** The TLS context for the relay hostname, or null while there is no usable certificate. */
export function secureContextFor(hostname: string, now = Date.now()): tls.SecureContext | null {
  return current(hostname, now).ctx;
}

export function certState(hostname: string | null, now = Date.now()): CertState {
  if (!hostname)
    return { ok: false, problem: 'missing', notAfter: null, issuer: null, spkiSha256: null };
  return current(hostname, now).state;
}

/** Forget the loaded files (tests). */
export function resetCertCache(): void {
  loaded = null;
}
