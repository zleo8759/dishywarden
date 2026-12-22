// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';

/**
 * Certificate-transparency check (remote-access design §6.1, risk mitigation
 * 2). The cloud server controls the relay's DNS and routing. If it were taken
 * over, it could get a certificate for our relay name and pose as this site
 * to a browser. Every public certificate is logged in CT, so once a day we
 * ask crt.sh which certificates exist for our name and for the relay
 * wildcard. One whose key is not ours raises relay_cert_unexpected.
 *
 * crt.sh's JSON has no key, so each new certificate is fetched once by id;
 * the ids already looked at are remembered.
 */

export const CT_INTERVAL_MS = 24 * 3_600_000;
const CT_RETRY_MS = 3_600_000;
const MAX_NEW_PER_RUN = 40;
const SEEN_KEEP = 500;

export interface CtState {
  lastRunAt: number | null;
  lastOkAt: number | null;
  lastError: string | null;
  /** crt.sh ids already looked at. */
  seen: number[];
  /** Certificates found that are not ours. */
  unexpected: Array<{ id: number; name: string; issuer: string; notBefore: string }>;
}

export function emptyCtState(): CtState {
  return { lastRunAt: null, lastOkAt: null, lastError: null, seen: [], unexpected: [] };
}

export interface CtEntry {
  id: number;
  issuer_name?: string;
  name_value?: string;
  not_before?: string;
  not_after?: string;
}

export interface CtDeps {
  loadState: () => CtState;
  saveState: (s: CtState) => void;
  hostname: () => string | null;
  /** Public-key hashes (SHA-256 of the SPKI, base64) this site has used. */
  ownSpkis: () => string[];
  onUnexpected: (found: CtState['unexpected'][number] & { spkiSha256: string }) => void;
  fetch?: typeof fetch;
  baseUrl?: string;
  now?: () => number;
}

/** The names to look up: the relay hostname, and the wildcard over all relay names. */
export function ctNames(hostname: string): string[] {
  const dot = hostname.indexOf('.');
  return dot > 0 ? [hostname, `*${hostname.slice(dot)}`] : [hostname];
}

export class CtChecker {
  private running: Promise<void> | null = null;
  private readonly fetch: typeof fetch;
  private readonly base: string;
  private readonly now: () => number;

  constructor(private readonly d: CtDeps) {
    this.fetch = d.fetch ?? fetch;
    this.base = (d.baseUrl ?? process.env.RELAY_CT_URL ?? 'https://crt.sh').replace(/\/+$/, '');
    this.now = d.now ?? Date.now;
  }

  /** Is a check due? Daily, or an hour after a failed one. */
  due(): boolean {
    const s = this.d.loadState();
    if (!s.lastRunAt) return true;
    const wait = s.lastError ? CT_RETRY_MS : CT_INTERVAL_MS;
    return this.now() - s.lastRunAt >= wait;
  }

  async check(force = false): Promise<void> {
    if (this.running) return this.running;
    if (!force && !this.due()) return;
    const host = this.d.hostname();
    if (!host) return;
    this.running = this.run(host).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async getJson(name: string): Promise<CtEntry[]> {
    const url = `${this.base}/?q=${encodeURIComponent(name)}&output=json&exclude=expired`;
    const res = await this.fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`crt.sh HTTP ${res.status}`);
    const body = (await res.json()) as unknown;
    if (!Array.isArray(body)) throw new Error('crt.sh sent no list');
    return body.filter((e): e is CtEntry => !!e && typeof (e as CtEntry).id === 'number');
  }

  private async spkiOf(id: number): Promise<string> {
    const res = await this.fetch(`${this.base}/?d=${id}`, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`crt.sh HTTP ${res.status} for certificate ${id}`);
    const cert = new crypto.X509Certificate(await res.text());
    return crypto
      .createHash('sha256')
      .update(cert.publicKey.export({ type: 'spki', format: 'der' }))
      .digest('base64');
  }

  private async run(host: string): Promise<void> {
    const s = this.d.loadState();
    s.lastRunAt = this.now();
    try {
      const own = new Set(this.d.ownSpkis());
      const seen = new Set(s.seen);
      const fresh: CtEntry[] = [];
      for (const name of ctNames(host)) {
        for (const e of await this.getJson(name)) {
          if (!seen.has(e.id) && !fresh.some((f) => f.id === e.id)) fresh.push(e);
        }
      }
      for (const e of fresh.slice(0, MAX_NEW_PER_RUN)) {
        const spki = await this.spkiOf(e.id);
        s.seen.push(e.id);
        if (own.has(spki)) continue;
        const found = {
          id: e.id,
          name: String(e.name_value ?? '').slice(0, 200),
          issuer: String(e.issuer_name ?? '').slice(0, 200),
          notBefore: String(e.not_before ?? ''),
        };
        s.unexpected = [...s.unexpected, found].slice(-20);
        this.d.onUnexpected({ ...found, spkiSha256: spki });
      }
      s.seen = s.seen.slice(-SEEN_KEEP);
      s.lastOkAt = this.now();
      s.lastError = fresh.length > MAX_NEW_PER_RUN ? 'more to check next time' : null;
    } catch (e) {
      s.lastError = (e as Error).message.slice(0, 200);
    }
    this.d.saveState(s);
  }
}
