// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type net from 'node:net';
import tls from 'node:tls';

/**
 * HTTPS to a site paired through the cloud relay (remote-access design §5.4,
 * §7). The certificate is checked twice: the usual public-CA check, then its
 * public key against the fingerprint recorded when the site was paired (SPKI
 * pinning). A CA that issues a certificate for the relay name to someone else
 * — or a cloud server that tried to — still does not get this client's
 * traffic.
 *
 * Plain `node:https` rather than undici (the design named `undici.Agent`):
 * undici is not a dependency of this package, and `checkServerIdentity` on an
 * https.Agent does the same. No keep-alive and no TLS session resumption: each
 * request is a new connection whose certificate is checked, so a site whose
 * key changed is noticed at the next call rather than when an idle socket
 * happens to close. The volume is small — while the site's WebSocket pushes
 * arrive (grpc/agent-live.ts) the collector makes no HTTP calls for status.
 */

export class PinMismatchError extends Error {
  readonly code = 'AGENT_PIN_MISMATCH';
  constructor(
    readonly host: string,
    readonly expected: string,
    readonly actual: string,
  ) {
    super(
      `[agent] ${host}: the site's certificate key is not the one paired with ` +
        `(expected ${expected}, got ${actual}); refusing to connect`,
    );
    this.name = 'PinMismatchError';
  }
}

/** SHA-256 of a certificate's SubjectPublicKeyInfo, base64 (the site shows the same). */
export function spkiOfCert(raw: Buffer): string {
  const key = new crypto.X509Certificate(raw).publicKey;
  return crypto
    .createHash('sha256')
    .update(key.export({ type: 'spki', format: 'der' }))
    .digest('base64');
}

/** checkServerIdentity: the hostname as usual, then the pinned key. */
export function pinnedIdentityCheck(pin: string | undefined) {
  return (host: string, cert: tls.PeerCertificate): Error | undefined => {
    const err = tls.checkServerIdentity(host, cert);
    if (err) return err;
    if (!pin) return undefined;
    const actual = cert.raw ? spkiOfCert(cert.raw) : '?';
    return actual === pin ? undefined : new PinMismatchError(host, pin, actual);
  };
}

/**
 * For tests only: extra trusted CAs and a name lookup, so a test site with a
 * test certificate can stand in for a relay name. Production leaves both
 * empty: the system's public CAs and DNS.
 */
export const transportTestHooks: { ca: string[]; lookup?: net.LookupFunction } = { ca: [] };

/** TLS options every connection to a site gets (the test hooks, when set). */
export function tlsExtras(): Pick<tls.ConnectionOptions, 'ca' | 'lookup'> {
  return {
    ...(transportTestHooks.ca.length
      ? { ca: [...tls.rootCertificates, ...transportTestHooks.ca] }
      : {}),
    ...(transportTestHooks.lookup ? { lookup: transportTestHooks.lookup } : {}),
  };
}

const agents = new Map<string, https.Agent>();

/** One agent per pin (no sockets are reused, see above). */
function httpsAgent(pin: string | undefined): https.Agent {
  const k = pin ?? '';
  let a = agents.get(k);
  if (!a) {
    a = new https.Agent({
      keepAlive: false,
      maxSockets: 4,
      maxCachedSessions: 0,
      checkServerIdentity: pinnedIdentityCheck(pin),
      ...tlsExtras(),
    });
    agents.set(k, a);
  }
  return a;
}

/** Drop idle connections (tests, and after a re-pair). */
export function closeAgentConnections(): void {
  for (const a of agents.values()) a.destroy();
  agents.clear();
}

const TLS_TRUST_CODES = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/**
 * Say what went wrong in terms an operator can act on. Through the relay a
 * connection that is accepted and then closed before TLS completes means the
 * relay is there but the site's tunnel is not (the relay closes visitors of an
 * alias with no tunnel); refused or unresolvable means the relay itself.
 */
export function describeNetError(e: unknown, where: string): Error {
  if (e instanceof PinMismatchError) return e;
  const err = e as NodeJS.ErrnoException;
  const code = err?.code ?? '';
  const msg = err?.message ?? String(e);
  if (TLS_TRUST_CODES.has(code))
    return new Error(`[agent] ${where}: certificate not trusted (${code}): ${msg}`);
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN')
    return new Error(`[agent] ${where}: cannot resolve the name (${code})`);
  if (['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT'].includes(code))
    return new Error(`[agent] ${where}: relay unreachable (${code})`);
  if (
    code === 'ECONNRESET' ||
    /socket hang up|before secure TLS connection was established/i.test(msg)
  )
    return new Error(
      `[agent] ${where}: the relay answered but the site is not connected to it (${code || msg})`,
    );
  return new Error(`[agent] ${where}: ${msg}`);
}

export interface HttpResult {
  status: number;
  body: Buffer;
}

const MAX_BODY = 64 * 1024 * 1024;

/** One HTTP(S) request. HTTPS uses the pinned agent; plain HTTP is for the LAN. */
export function httpRequest(
  url: URL,
  opts: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
    pin?: string;
    timeoutMs?: number;
  } = {},
): Promise<HttpResult> {
  const payload = opts.body === undefined ? undefined : Buffer.from(JSON.stringify(opts.body));
  const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
  if (payload) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = String(payload.length);
  }
  const secure = url.protocol === 'https:';
  const where = url.host;
  return new Promise((resolve, reject) => {
    const req = (secure ? https : http).request(
      url,
      {
        method: opts.method ?? 'GET',
        headers,
        ...(secure ? { agent: httpsAgent(opts.pin) } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > MAX_BODY) req.destroy(new Error('response too large'));
          else chunks.push(c);
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
        res.on('error', (e) => reject(describeNetError(e, where)));
      },
    );
    req.setTimeout(opts.timeoutMs ?? 20_000, () =>
      req.destroy(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })),
    );
    req.on('error', (e) => reject(describeNetError(e, where)));
    req.end(payload);
  });
}

export interface ProbedCert {
  spki: string;
  subject: string;
  issuer: string;
  validFrom: number;
  validTo: number;
}

/**
 * Connect once and read the site's certificate, with the public-CA check but
 * no pin: what the person pairing is shown to compare with the fingerprint on
 * the site's settings page.
 */
export function probeCertificate(url: URL, timeoutMs = 15_000): Promise<ProbedCert> {
  const host = url.hostname;
  const port = Number(url.port || 443);
  return new Promise((resolve, reject) => {
    const sock = tls.connect({
      host,
      port,
      servername: host,
      ALPNProtocols: ['http/1.1'],
      ...tlsExtras(),
    });
    const done = (e: unknown, v?: ProbedCert) => {
      sock.destroy();
      if (e) reject(describeNetError(e, url.host));
      else resolve(v!);
    };
    sock.setTimeout(timeoutMs, () =>
      done(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })),
    );
    sock.once('error', (e) => done(e));
    sock.once('secureConnect', () => {
      const cert = sock.getPeerCertificate();
      if (!cert?.raw) return done(new Error('no certificate'));
      const x = new crypto.X509Certificate(cert.raw);
      done(null, {
        spki: spkiOfCert(cert.raw),
        subject: x.subject.replace(/\n/g, ', '),
        issuer: x.issuer.replace(/\n/g, ', '),
        validFrom: Date.parse(x.validFrom),
        validTo: Date.parse(x.validTo),
      });
    });
  });
}

/**
 * The address of a paired site as stored: `https://host[:port]`, nothing
 * else. Null for anything that is not plain HTTPS to a host name or address.
 */
export function normalizeSiteUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 300) return null;
  let text = raw.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || !u.hostname) return null;
  if ((u.pathname && u.pathname !== '/') || u.search || u.hash) return null;
  return u.origin;
}
