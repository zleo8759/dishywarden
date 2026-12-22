// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';

/**
 * A small ACME client (RFC 8555) for one job: a certificate for the relay
 * hostname, validated over HTTP-01, from Let's Encrypt or ZeroSSL
 * (remote-access design §6.1.1).
 *
 * Written on node:crypto rather than taken from npm. The certificate policy
 * (relay/acme.ts) needs the CA's problem type and its Retry-After, which the
 * common packages do not pass through. Writing it here also adds no
 * dependencies.
 *
 * Keys: the account key is EC P-256 (ES256). The certificate key is the
 * site's own key, P-256 or RSA, and it is reused on every renewal.
 */

const PROBLEM = 'urn:ietf:params:acme:error:';

export type AcmeErrorKind =
  /** The CA said too many: try the other CA, or wait for Retry-After. */
  | 'rateLimited'
  /** The CA could not fetch our answer (the tunnel, DNS): the other CA would fail too. */
  | 'validation'
  /** Anything else: the CA is down, a refused request, a network error. */
  | 'other';

export class AcmeError extends Error {
  constructor(
    readonly kind: AcmeErrorKind,
    message: string,
    /** The problem type without the urn prefix, when the CA sent one. */
    readonly type: string | null = null,
    readonly status: number | null = null,
    /** From the CA's Retry-After header, when it sent one. */
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = 'AcmeError';
  }
}

/** Problem types that mean "the CA could not check the answer". A refusal by
 *  CAA, or of the name itself, is a matter for the other CA. */
const VALIDATION_TYPES = new Set(['connection', 'dns', 'incorrectResponse', 'unauthorized', 'tls']);

export interface ExternalAccountBinding {
  kid: string;
  /** base64url, as the CA hands it out. */
  hmacKey: string;
}

export interface AcmeClientOptions {
  directoryUrl: string;
  /** EC P-256 private key of the ACME account. */
  accountKey: crypto.KeyObject;
  /** The account's URL from an earlier run: no new-account request then. */
  accountUrl?: string | null;
  /** Called only when an account has to be created at a CA that needs EAB. */
  externalAccountBinding?: () => Promise<ExternalAccountBinding>;
  fetch?: typeof fetch;
  /** Ceiling for one HTTP request. */
  requestTimeoutMs?: number;
  /** How long to wait for validation, and then for the certificate. */
  pollTimeoutMs?: number;
  pollIntervalMs?: number;
}

export interface IssueOptions {
  hostname: string;
  certKey: crypto.KeyObject;
  /** Publish a token's key authorization for the CA's HTTP-01 request. */
  onChallenge: (token: string, keyAuthorization: string) => void;
  offChallenge: (token: string) => void;
}

export interface IssueResult {
  /** The leaf and its chain, PEM. */
  certPem: string;
  /** Keep it: the next run skips the new-account request. */
  accountUrl: string;
}

interface Directory {
  newNonce: string;
  newAccount: string;
  newOrder: string;
  meta?: { externalAccountRequired?: boolean };
}

interface Reply {
  status: number;
  headers: Headers;
  body: Record<string, unknown> | null;
  text: string;
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

/** Retry-After as milliseconds: delta-seconds or an HTTP date. */
export function parseRetryAfter(v: string | null, now = Date.now()): number | null {
  if (!v) return null;
  if (/^\d+$/.test(v.trim())) return Number(v.trim()) * 1000;
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.max(0, t - now) : null;
}

/** The public JWK of an EC P-256 key, members in the order RFC 7638 hashes them. */
function ecJwk(key: crypto.KeyObject): { crv: string; kty: string; x: string; y: string } {
  const pub = key.type === 'public' ? key : crypto.createPublicKey(key);
  const j = pub.export({ format: 'jwk' }) as Record<string, string>;
  if (j.kty !== 'EC' || j.crv !== 'P-256') throw new Error('the ACME account key must be EC P-256');
  return { crv: j.crv, kty: j.kty, x: j.x, y: j.y };
}

export function jwkThumbprint(key: crypto.KeyObject): string {
  return b64u(
    crypto
      .createHash('sha256')
      .update(JSON.stringify(ecJwk(key)))
      .digest(),
  );
}

// ---------------------------------------------------------------- CSR (DER)

function derLength(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}

const seq = (...p: Buffer[]) => tlv(0x30, ...p);
const set = (...p: Buffer[]) => tlv(0x31, ...p);

function oid(dotted: string): Buffer {
  const arcs = dotted.split('.').map(Number);
  const out = [40 * arcs[0] + arcs[1]];
  for (const arc of arcs.slice(2)) {
    const groups: number[] = [];
    let v = arc;
    do {
      groups.unshift(v & 0x7f);
      v = Math.floor(v / 128);
    } while (v > 0);
    for (let i = 0; i < groups.length - 1; i++) groups[i] |= 0x80;
    out.push(...groups);
  }
  return tlv(0x06, Buffer.from(out));
}

/** A PKCS#10 request for one DNS name, signed with the certificate key. */
export function buildCsr(hostname: string, key: crypto.KeyObject): Buffer {
  const name = hostname.toLowerCase();
  const subject =
    name.length <= 64 ? seq(set(seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(name, 'utf8'))))) : seq();
  const spki = crypto.createPublicKey(key).export({ type: 'spki', format: 'der' });
  const san = seq(seq(oid('2.5.29.17'), tlv(0x04, seq(tlv(0x82, Buffer.from(name, 'ascii'))))));
  const info = seq(
    tlv(0x02, Buffer.from([0])),
    subject,
    spki,
    tlv(0xa0, seq(oid('1.2.840.113549.1.9.14'), set(san))),
  );
  const type = key.asymmetricKeyType;
  let algorithm: Buffer;
  if (type === 'ec') algorithm = seq(oid('1.2.840.10045.4.3.2'));
  else if (type === 'rsa') algorithm = seq(oid('1.2.840.113549.1.1.11'), tlv(0x05));
  else throw new Error(`unsupported certificate key type: ${type}`);
  const signature = crypto.sign('sha256', info, key);
  return seq(info, algorithm, tlv(0x03, Buffer.concat([Buffer.from([0]), signature])));
}

// ---------------------------------------------------------------- client

export class AcmeClient {
  private readonly fetch: typeof fetch;
  private directory: Directory | null = null;
  private nonce: string | null = null;
  private accountUrl: string | null;

  constructor(private readonly opts: AcmeClientOptions) {
    this.fetch = opts.fetch ?? fetch;
    this.accountUrl = opts.accountUrl ?? null;
  }

  /** Order, validate and download a certificate for one name. */
  async issue(o: IssueOptions): Promise<IssueResult> {
    await this.ensureAccount();
    const created = await this.post(this.dir().newOrder, {
      identifiers: [{ type: 'dns', value: o.hostname }],
    });
    const orderUrl = created.headers.get('location');
    if (!orderUrl) throw new AcmeError('other', 'the CA sent no order URL');
    const order = created.body ?? {};
    const authzUrls = Array.isArray(order.authorizations) ? (order.authorizations as string[]) : [];
    const thumb = jwkThumbprint(this.opts.accountKey);
    for (const url of authzUrls) await this.authorize(url, thumb, o);

    const finalize = String(order.finalize ?? '');
    if (!finalize) throw new AcmeError('other', 'the CA sent no finalize URL');
    let state = (await this.post(finalize, { csr: b64u(buildCsr(o.hostname, o.certKey)) })).body;
    const deadline = Date.now() + (this.opts.pollTimeoutMs ?? 120_000);
    while (state?.status === 'processing' || state?.status === 'ready') {
      if (Date.now() > deadline) throw new AcmeError('other', 'the CA did not issue in time');
      await this.sleep(state?.status === 'ready' ? 1000 : null);
      state = (await this.post(orderUrl, '')).body;
    }
    if (state?.status !== 'valid' || typeof state.certificate !== 'string') {
      throw this.problemOf(state?.error, `order ${String(state?.status)}`);
    }
    const cert = await this.post(state.certificate, '', 'application/pem-certificate-chain');
    if (!/-----BEGIN CERTIFICATE-----/.test(cert.text))
      throw new AcmeError('other', 'the CA sent no certificate');
    return { certPem: cert.text.trim() + '\n', accountUrl: this.accountUrl! };
  }

  private async authorize(url: string, thumb: string, o: IssueOptions): Promise<void> {
    let authz = (await this.post(url, '')).body ?? {};
    if (authz.status === 'valid') return;
    const challenges = Array.isArray(authz.challenges)
      ? (authz.challenges as Array<Record<string, unknown>>)
      : [];
    const ch = challenges.find((c) => c.type === 'http-01');
    if (!ch || typeof ch.token !== 'string' || typeof ch.url !== 'string')
      throw new AcmeError('other', 'the CA offered no HTTP-01 challenge');
    const token = ch.token;
    o.onChallenge(token, `${token}.${thumb}`);
    try {
      await this.post(ch.url, {});
      const deadline = Date.now() + (this.opts.pollTimeoutMs ?? 120_000);
      let retryAfter: number | null = null;
      while (authz.status === 'pending') {
        if (Date.now() > deadline)
          throw new AcmeError('validation', 'the CA did not finish validating in time');
        await this.sleep(retryAfter);
        const r = await this.post(url, '');
        authz = r.body ?? {};
        retryAfter = parseRetryAfter(r.headers.get('retry-after'));
      }
      if (authz.status !== 'valid') {
        const failed = (authz.challenges as Array<Record<string, unknown>> | undefined)?.find(
          (c) => c.type === 'http-01',
        );
        const p = this.problemOf(failed?.error, `authorization ${String(authz.status)}`);
        const kind = p.type && !VALIDATION_TYPES.has(p.type) ? 'other' : 'validation';
        throw new AcmeError(kind, p.message, p.type, p.status);
      }
    } finally {
      o.offChallenge(token);
    }
  }

  private async ensureAccount(): Promise<void> {
    await this.loadDirectory();
    if (this.accountUrl) return;
    const payload: Record<string, unknown> = { termsOfServiceAgreed: true };
    if (this.dir().meta?.externalAccountRequired) {
      if (!this.opts.externalAccountBinding)
        throw new AcmeError('other', 'the CA needs an external account binding');
      const eab = await this.opts.externalAccountBinding();
      const prot = b64u(JSON.stringify({ alg: 'HS256', kid: eab.kid, url: this.dir().newAccount }));
      const body = b64u(JSON.stringify(ecJwk(this.opts.accountKey)));
      const mac = crypto
        .createHmac('sha256', Buffer.from(eab.hmacKey, 'base64url'))
        .update(`${prot}.${body}`)
        .digest();
      payload.externalAccountBinding = { protected: prot, payload: body, signature: b64u(mac) };
    }
    const r = await this.post(this.dir().newAccount, payload, undefined, true);
    const url = r.headers.get('location');
    if (!url) throw new AcmeError('other', 'the CA sent no account URL');
    this.accountUrl = url;
  }

  private dir(): Directory {
    if (!this.directory) throw new Error('directory not loaded');
    return this.directory;
  }

  private async loadDirectory(): Promise<void> {
    if (this.directory) return;
    const r = await this.request(this.opts.directoryUrl, { method: 'GET' });
    const d = r.body as Directory | null;
    if (r.status !== 200 || !d?.newNonce || !d.newAccount || !d.newOrder)
      throw new AcmeError('other', `bad ACME directory (HTTP ${r.status})`, null, r.status);
    this.directory = d;
  }

  private async freshNonce(): Promise<string> {
    if (this.nonce) {
      const n = this.nonce;
      this.nonce = null;
      return n;
    }
    const r = await this.request(this.dir().newNonce, { method: 'HEAD' });
    const n = r.headers.get('replay-nonce');
    if (!n) throw new AcmeError('other', 'the CA sent no nonce');
    return n;
  }

  /** A signed POST; payload '' is POST-as-GET. Retries a stale nonce. */
  private async post(
    url: string,
    payload: unknown,
    accept?: string,
    useJwk = false,
  ): Promise<Reply> {
    for (let attempt = 0; ; attempt++) {
      const header: Record<string, unknown> = { alg: 'ES256', nonce: await this.freshNonce(), url };
      if (useJwk) header.jwk = ecJwk(this.opts.accountKey);
      else header.kid = this.accountUrl;
      const prot = b64u(JSON.stringify(header));
      const body = payload === '' ? '' : b64u(JSON.stringify(payload));
      const signature = crypto.sign('sha256', Buffer.from(`${prot}.${body}`), {
        key: this.opts.accountKey,
        dsaEncoding: 'ieee-p1363',
      });
      const r = await this.request(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/jose+json',
          ...(accept ? { accept } : {}),
        },
        body: JSON.stringify({ protected: prot, payload: body, signature: b64u(signature) }),
      });
      if (r.status < 400) return r;
      const type = typeof r.body?.type === 'string' ? r.body.type : '';
      if (type === `${PROBLEM}badNonce` && attempt < 4) continue;
      if (type === `${PROBLEM}accountDoesNotExist`) this.accountUrl = null;
      throw this.problemOf(r.body, `HTTP ${r.status}`, r.status, r.headers);
    }
  }

  private async request(url: string, init: RequestInit): Promise<Reply> {
    let res: Response;
    try {
      res = await this.fetch(url, {
        ...init,
        signal: AbortSignal.timeout(this.opts.requestTimeoutMs ?? 30_000),
        redirect: 'error',
      });
    } catch (e) {
      const err = e as Error & { cause?: { code?: string; message?: string } };
      const why = err.cause?.code ?? err.cause?.message ?? err.message;
      throw new AcmeError('other', `cannot reach the CA: ${String(why).slice(0, 120)}`);
    }
    const nonce = res.headers.get('replay-nonce');
    if (nonce) this.nonce = nonce;
    const text = init.method === 'HEAD' ? '' : await res.text();
    let body: Record<string, unknown> | null = null;
    if (/json/.test(res.headers.get('content-type') ?? '')) {
      try {
        body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        /* not JSON after all */
      }
    }
    return { status: res.status, headers: res.headers, body, text };
  }

  private problemOf(
    p: unknown,
    fallback: string,
    status: number | null = null,
    headers?: Headers,
  ): AcmeError {
    const prob = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
    const full = typeof prob.type === 'string' ? prob.type : '';
    const type = full.startsWith(PROBLEM) ? full.slice(PROBLEM.length) : full || null;
    const detail = typeof prob.detail === 'string' ? prob.detail : fallback;
    const retry = headers ? parseRetryAfter(headers.get('retry-after')) : null;
    const kind: AcmeErrorKind = type === 'rateLimited' || status === 429 ? 'rateLimited' : 'other';
    return new AcmeError(kind, detail.slice(0, 300), type, status, retry);
  }

  private sleep(ms: number | null): Promise<void> {
    const every = this.opts.pollIntervalMs ?? 2000;
    const wait = Math.min(Math.max(ms ?? every, every), 30_000);
    return new Promise((r) => setTimeout(r, wait));
  }
}
