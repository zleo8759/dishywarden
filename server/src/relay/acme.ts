// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { restrictToOwner } from '../paths.js';
import { AcmeClient, AcmeError, type ExternalAccountBinding } from './acme-protocol.js';
import type { CertState } from './certs.js';

/**
 * Keeps the relay hostname's certificate current (remote-access design §6.1.1).
 *
 * Rules:
 *  - The first certificate comes from Let's Encrypt. Move on to ZeroSSL when
 *    Let's Encrypt says rateLimited, or after 3 failures in a row that were
 *    not validation failures (the CA is down, for instance).
 *  - Renewals go to the CA that issued last, then the other one.
 *  - A validation failure (the CA could not fetch our answer, usually because
 *    the tunnel is down) would fail at the other CA too: no switch then.
 *  - Retry timing: the CA's Retry-After when it rate-limits us. Other
 *    failures back off 1 h, 6 h, then 24 h, but no more than 6 h once the
 *    certificate has less than 7 days left.
 *  - Renew 30 days before expiry. The certificate key is reused, so the key
 *    a desktop client pins stays the same across renewals and CAs.
 *
 * All decisions are here; the protocol is in acme-protocol.ts.
 */

export type CaId = 'letsencrypt' | 'zerossl';
export const CAS: readonly CaId[] = ['letsencrypt', 'zerossl'];

export const RENEW_BEFORE_MS = 30 * 86_400_000;
export const EXPIRY_ALERT_MS = 7 * 86_400_000;
const BACKOFF_MS = [3_600_000, 6 * 3_600_000, 24 * 3_600_000];
const NEAR_EXPIRY_RETRY_MS = 6 * 3_600_000;
const LE_FAILURES_BEFORE_SWITCH = 3;

export function directoryUrl(ca: CaId): string {
  if (ca === 'letsencrypt')
    return process.env.RELAY_ACME_LE_URL || 'https://acme-v02.api.letsencrypt.org/directory';
  return process.env.RELAY_ACME_ZEROSSL_URL || 'https://acme.zerossl.com/v2/DV90';
}

export interface AcmeLastError {
  ca: CaId | null;
  kind: 'rateLimited' | 'validation' | 'other';
  type: string | null;
  detail: string;
  ts: number;
}

export interface AcmeState {
  /** The CA of the current certificate. */
  ca: CaId | null;
  issuedAt: number | null;
  /** Account URL per CA. */
  accounts: Partial<Record<CaId, string>>;
  /** Failed attempts in a row (backoff). */
  failures: number;
  /** Non-validation failures in a row at Let's Encrypt, before the first certificate. */
  leFailures: number;
  /** A CA that rate-limited us is skipped until then. */
  blockedUntil: Partial<Record<CaId, number>>;
  lastAttemptAt: number | null;
  nextAttemptAt: number | null;
  lastError: AcmeLastError | null;
  /** SHA-256 of every certificate public key this site has used, base64: for the CT check. */
  ownSpkis: string[];
}

export function emptyAcmeState(): AcmeState {
  return {
    ca: null,
    issuedAt: null,
    accounts: {},
    failures: 0,
    leFailures: 0,
    blockedUntil: {},
    lastAttemptAt: null,
    nextAttemptAt: null,
    lastError: null,
    ownSpkis: [],
  };
}

/** A certificate is needed: none, the wrong name, unusable, or within 30 days of expiry. */
export function renewalDue(cert: CertState, now: number): boolean {
  if (!cert.ok) return true;
  return cert.notAfter == null || cert.notAfter - now < RENEW_BEFORE_MS;
}

/** The CAs to try this time, in order. */
export function caOrder(s: AcmeState, now: number): CaId[] {
  const order: CaId[] = s.ca
    ? [s.ca, s.ca === 'letsencrypt' ? 'zerossl' : 'letsencrypt']
    : [...CAS];
  // A rate-limited CA goes last until its Retry-After has passed.
  const open = order.filter((c) => !(s.blockedUntil[c] && s.blockedUntil[c]! > now));
  const blocked = order.filter((c) => !open.includes(c));
  return [...open, ...blocked];
}

/** When to try again after a failed attempt. */
export function retryDelay(
  s: AcmeState,
  err: AcmeLastError,
  retryAfterMs: number | null,
  cert: CertState,
  now: number,
): number {
  let delay =
    err.kind === 'rateLimited' && retryAfterMs != null
      ? Math.max(60_000, retryAfterMs)
      : (BACKOFF_MS[Math.min(s.failures, BACKOFF_MS.length) - 1] ?? BACKOFF_MS[0]);
  if (cert.ok && cert.notAfter != null && cert.notAfter - now < EXPIRY_ALERT_MS)
    delay = Math.min(delay, NEAR_EXPIRY_RETRY_MS);
  return delay;
}

export interface IssueRequest {
  ca: CaId;
  directoryUrl: string;
  hostname: string;
  certKey: crypto.KeyObject;
  accountKey: crypto.KeyObject;
  accountUrl: string | null;
  externalAccountBinding: () => Promise<ExternalAccountBinding>;
}

export type Issuer = (r: IssueRequest) => Promise<{ certPem: string; accountUrl: string }>;

export interface CertManagerDeps {
  dir: string;
  loadState: () => AcmeState;
  saveState: (s: AcmeState) => void;
  /** The relay hostname right now, or null (off, not registered). */
  hostname: () => string | null;
  tunnelOnline: () => boolean;
  certState: (hostname: string) => CertState;
  /** Pick up the new files (certs.ts caches them). */
  certChanged: () => void;
  issue: Issuer;
  eab: () => Promise<ExternalAccountBinding>;
  alert: (on: boolean, payload: Record<string, unknown> | null) => void;
  audit: (event: string, detail: Record<string, unknown>) => void;
  now?: () => number;
  log?: (msg: string) => void;
}

/** The real issuer: one ACME client per attempt. */
export function acmeIssuer(publish: {
  set: (token: string, keyAuthorization: string) => void;
  clear: (token: string) => void;
}): Issuer {
  return async (r) => {
    const client = new AcmeClient({
      directoryUrl: r.directoryUrl,
      accountKey: r.accountKey,
      accountUrl: r.accountUrl,
      externalAccountBinding: r.externalAccountBinding,
    });
    return client.issue({
      hostname: r.hostname,
      certKey: r.certKey,
      onChallenge: publish.set,
      offChallenge: publish.clear,
    });
  };
}

export function spkiSha256(key: crypto.KeyObject): string {
  return crypto
    .createHash('sha256')
    .update(crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }))
    .digest('base64');
}

function writePrivate(file: string, pem: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  restrictToOwner(dirname(file), 0o700);
  writeFileSync(file, pem, { mode: 0o600, flag: 'wx' });
  restrictToOwner(file, 0o600);
}

/** An EC P-256 key from a file, made on first use. An unreadable key is kept
 *  aside as <file>.bad-<time> and replaced. */
export function loadOrCreateKey(file: string, now = Date.now()): crypto.KeyObject {
  let pem: string | null = null;
  try {
    pem = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  if (pem) {
    try {
      return crypto.createPrivateKey(pem);
    } catch {
      renameSync(file, `${file}.bad-${now}`);
    }
  }
  const key = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  writePrivate(file, key.export({ type: 'pkcs8', format: 'pem' }) as string);
  return key;
}

export interface AcmeStatus {
  ca: CaId | null;
  issuedAt: number | null;
  /** When the renewal falls due: 30 days before expiry. */
  renewAt: number | null;
  nextAttemptAt: number | null;
  lastAttemptAt: number | null;
  lastError: AcmeLastError | null;
  busy: boolean;
}

export class CertManager {
  private busy: Promise<void> | null = null;
  private readonly now: () => number;

  constructor(private readonly d: CertManagerDeps) {
    this.now = d.now ?? Date.now;
  }

  get certFile(): string {
    return join(this.d.dir, 'cert.pem');
  }
  get keyFile(): string {
    return join(this.d.dir, 'tls.key');
  }

  status(): AcmeStatus {
    const s = this.d.loadState();
    const host = this.d.hostname();
    const cert = host ? this.d.certState(host) : null;
    return {
      ca: s.ca,
      issuedAt: s.issuedAt,
      renewAt: cert?.ok && cert.notAfter != null ? cert.notAfter - RENEW_BEFORE_MS : null,
      nextAttemptAt: s.nextAttemptAt,
      lastAttemptAt: s.lastAttemptAt,
      lastError: s.lastError,
      busy: !!this.busy,
    };
  }

  /** Check, and get a certificate when one is due. `force` ignores the backoff
   *  (the "try now" button). Resolves when this round is over. */
  async tick(force = false): Promise<void> {
    if (this.busy) return this.busy;
    const run = this.round(force).finally(() => {
      this.busy = null;
    });
    this.busy = run;
    return run;
  }

  private async round(force: boolean): Promise<void> {
    const host = this.d.hostname();
    if (!host) return;
    const now = this.now();
    const cert = this.d.certState(host);
    const s = this.d.loadState();
    if (!renewalDue(cert, now)) {
      // A usable certificate with more than 30 days left: nothing is wrong.
      this.d.alert(false, null);
      if (s.lastError || s.failures) {
        s.lastError = null;
        s.failures = 0;
        s.nextAttemptAt = null;
        this.d.saveState(s);
      }
      return;
    }
    if (cert.ok && cert.notAfter != null && cert.notAfter - now < EXPIRY_ALERT_MS)
      this.d.alert(true, { hostname: host, reason: 'expiring', notAfter: cert.notAfter });
    if (!this.d.tunnelOnline()) return; // the CA could not reach us anyway
    if (!force && s.nextAttemptAt && now < s.nextAttemptAt) return;

    const certKey = loadOrCreateKey(this.keyFile, now);
    const spki = spkiSha256(certKey);
    if (!s.ownSpkis.includes(spki)) s.ownSpkis = [...s.ownSpkis, spki].slice(-10);
    s.lastAttemptAt = now;

    let last: { err: AcmeLastError; retryAfterMs: number | null } | null = null;
    let triedAll = true;
    const firstIssue = !s.ca;
    for (const ca of caOrder(s, now)) {
      try {
        const out = await this.d.issue({
          ca,
          directoryUrl: directoryUrl(ca),
          hostname: host,
          certKey,
          accountKey: loadOrCreateKey(join(this.d.dir, `acme-${ca}.key`), now),
          accountUrl: s.accounts[ca] ?? null,
          externalAccountBinding: this.d.eab,
        });
        this.install(out.certPem, certKey, host);
        s.accounts = { ...s.accounts, [ca]: out.accountUrl };
        s.ca = ca;
        s.issuedAt = this.now();
        s.failures = 0;
        s.leFailures = 0;
        s.blockedUntil = {};
        s.nextAttemptAt = null;
        s.lastError = null;
        this.d.saveState(s);
        this.d.certChanged();
        this.d.alert(false, null);
        this.d.audit('relay_cert_issued', { ca, hostname: host, renewal: !firstIssue });
        this.d.log?.(`[relay] certificate for ${host} issued by ${ca}`);
        return;
      } catch (e) {
        const ae =
          e instanceof AcmeError ? e : new AcmeError('other', (e as Error).message.slice(0, 300));
        last = {
          err: { ca, kind: ae.kind, type: ae.type, detail: ae.message, ts: this.now() },
          retryAfterMs: ae.retryAfterMs,
        };
        if (ae.kind === 'rateLimited') {
          s.blockedUntil = {
            ...s.blockedUntil,
            [ca]: this.now() + Math.max(3_600_000, ae.retryAfterMs ?? 0),
          };
        }
        // A rejected account (deleted at the CA): make a new one next time.
        if (ae.type === 'accountDoesNotExist') {
          const accounts = { ...s.accounts };
          delete accounts[ca];
          s.accounts = accounts;
        }
        this.d.log?.(`[relay] certificate from ${ca} failed (${ae.kind}): ${ae.message}`);
        if (ae.kind === 'validation') {
          triedAll = false;
          break;
        }
        if (firstIssue && ca === 'letsencrypt' && ae.kind === 'other') {
          s.leFailures += 1;
          if (s.leFailures < LE_FAILURES_BEFORE_SWITCH) {
            triedAll = false;
            break;
          }
        }
      }
    }
    if (!last) return;
    s.failures += 1;
    s.lastError = last.err;
    s.nextAttemptAt = this.now() + retryDelay(s, last.err, last.retryAfterMs, cert, this.now());
    this.d.saveState(s);
    this.d.audit('relay_cert_failed', {
      ca: last.err.ca,
      kind: last.err.kind,
      type: last.err.type,
      hostname: host,
    });
    if (last.err.kind === 'validation' || triedAll) {
      this.d.alert(true, {
        hostname: host,
        reason: last.err.kind === 'validation' ? 'validation' : 'issuance',
        ca: last.err.ca,
        error: last.err.detail,
        notAfter: cert.notAfter,
      });
    }
  }

  /** Write the certificate next to its key: a new file renamed into place,
   *  so a reader never sees half of one. */
  private install(certPem: string, key: crypto.KeyObject, host: string): void {
    const leaf = new crypto.X509Certificate(certPem);
    if (!leaf.checkPrivateKey(key)) throw new AcmeError('other', 'the CA certified another key');
    if (!leaf.checkHost(host)) throw new AcmeError('other', 'the certificate is for another name');
    const tmp = `${this.certFile}.new`;
    writeFileSync(tmp, certPem, { mode: 0o644 });
    renameSync(tmp, this.certFile);
  }
}
