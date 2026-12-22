// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AcmeClient,
  AcmeError,
  buildCsr,
  jwkThumbprint,
  parseRetryAfter,
} from './acme-protocol.js';
import {
  caOrder,
  CertManager,
  emptyAcmeState,
  spkiSha256,
  type AcmeState,
  type CaId,
  type IssueRequest,
} from './acme.js';
import type { CertState } from './certs.js';

// The certificate client (remote-access design §6.1.1): the ACME protocol
// against a small stand-in CA, and the CA-choice and retry rules with a fake
// issuer. The real thing (Pebble, two CAs, EAB) is the Docker end-to-end test.

const here = dirname(fileURLToPath(import.meta.url));
const HOST = 'abcdefghijklmnop.relay.test';
const CERT = readFileSync(join(here, 'testdata', 'cert.pem'), 'utf8');
const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/* ------------------------------------------------------------------ *
 * DER reading, just enough to check a CSR
 * ------------------------------------------------------------------ */

function readTlv(
  b: Buffer,
  off: number,
): { tag: number; start: number; end: number; next: number } {
  const tag = b[off];
  let len = b[off + 1];
  let start = off + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + b[off + 2 + i];
    start += n;
  }
  return { tag, start, end: start + len, next: start + len };
}

function children(b: Buffer, outer: { start: number; end: number }) {
  const out = [];
  for (let off = outer.start; off < outer.end;) {
    const c = { ...readTlv(b, off), off };
    out.push(c);
    off = c.next;
  }
  return out;
}

for (const type of ['ec', 'rsa'] as const) {
  test(`a CSR (${type}) is signed by the certificate key and names the host`, () => {
    const { privateKey, publicKey } =
      type === 'ec'
        ? crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
        : crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const der = buildCsr(HOST, privateKey);
    const top = readTlv(der, 0);
    assert.equal(top.tag, 0x30);
    assert.equal(top.end, der.length);
    const [info, , sig] = children(der, top);
    assert.equal(sig.tag, 0x03);
    const ok = crypto.verify(
      'sha256',
      der.subarray(info.off, info.end),
      publicKey,
      der.subarray(sig.start + 1, sig.end),
    );
    assert.ok(ok, 'signature over certificationRequestInfo');
    assert.ok(der.includes(Buffer.from(HOST)), 'the name is in the request');
    // The public key in the request is the certificate key's.
    const spki = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
    assert.ok(der.includes(spki));
  });
}

test('Retry-After: seconds or a date', () => {
  assert.equal(parseRetryAfter('120'), 120_000);
  assert.equal(parseRetryAfter(null), null);
  const now = Date.parse('2026-12-21T00:00:00Z');
  assert.equal(parseRetryAfter('Mon, 21 Dec 2026 01:00:00 GMT', now), 3_600_000);
  assert.equal(parseRetryAfter('soon'), null);
});

/* ------------------------------------------------------------------ *
 * A stand-in CA: just enough RFC 8555 to drive the client
 * ------------------------------------------------------------------ */

type Jwk = Record<string, string>;
const jwkKey = (jwk: Jwk) =>
  crypto.createPublicKey({ key: jwk, format: 'jwk' } as Parameters<
    typeof crypto.createPublicKey
  >[0]);

interface CaOptions {
  eab?: { kid: string; key: string };
  /** newOrder answers rateLimited, with this Retry-After. */
  rateLimit?: string;
  /** The challenge fails with this problem type. */
  failValidation?: string;
  /** The first POST gets a badNonce. */
  badNonceOnce?: boolean;
}

async function fakeCa(o: CaOptions, published: Map<string, string>) {
  const nonces = new Set<string>();
  let base = '';
  let accountJwk: Jwk | null = null;
  let authzStatus = 'pending';
  let badNonceSent = false;
  const seen = { eabChecked: false, badNonces: 0, newAccount: 0, csr: null as Buffer | null };
  const nonce = () => {
    const n = crypto.randomBytes(8).toString('hex');
    nonces.add(n);
    return n;
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const send = (status: number, json: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, {
          'content-type': status >= 400 ? 'application/problem+json' : 'application/json',
          'replay-nonce': nonce(),
          ...headers,
        });
        res.end(JSON.stringify(json));
      };
      const url = req.url ?? '';
      if (url === '/dir')
        return send(200, {
          newNonce: `${base}/nonce`,
          newAccount: `${base}/account`,
          newOrder: `${base}/order`,
          meta: o.eab ? { externalAccountRequired: true } : {},
        });
      if (url === '/nonce') return send(200, {});
      // Every other request is a JWS: check its nonce and signature.
      const jws = JSON.parse(body) as { protected: string; payload: string; signature: string };
      const prot = JSON.parse(Buffer.from(jws.protected, 'base64url').toString()) as Record<
        string,
        unknown
      >;
      if (o.badNonceOnce && !badNonceSent) {
        badNonceSent = true;
        seen.badNonces++;
        return send(400, { type: 'urn:ietf:params:acme:error:badNonce' });
      }
      assert.ok(nonces.delete(String(prot.nonce)), 'a fresh nonce');
      assert.equal(prot.url, `${base}${url}`);
      const jwk = (prot.jwk as Jwk | undefined) ?? accountJwk!;
      const key = jwkKey(jwk);
      assert.ok(
        crypto.verify(
          'sha256',
          Buffer.from(`${jws.protected}.${jws.payload}`),
          { key, dsaEncoding: 'ieee-p1363' },
          Buffer.from(jws.signature, 'base64url'),
        ),
        'a valid ES256 signature',
      );
      const payload = jws.payload
        ? (JSON.parse(Buffer.from(jws.payload, 'base64url').toString()) as Record<string, unknown>)
        : null;
      if (url === '/account') {
        seen.newAccount++;
        if (o.eab) {
          const e = payload!.externalAccountBinding as Record<string, string>;
          const eprot = JSON.parse(Buffer.from(e.protected, 'base64url').toString());
          assert.equal(eprot.kid, o.eab.kid);
          const mac = crypto
            .createHmac('sha256', Buffer.from(o.eab.key, 'base64url'))
            .update(`${e.protected}.${e.payload}`)
            .digest('base64url');
          assert.equal(e.signature, mac, 'the EAB is signed with the HMAC key');
          seen.eabChecked = true;
        }
        accountJwk = jwk;
        return send(201, { status: 'valid' }, { location: `${base}/acct/1` });
      }
      assert.equal(prot.kid, `${base}/acct/1`);
      if (url === '/order') {
        if (o.rateLimit)
          return send(
            429,
            { type: 'urn:ietf:params:acme:error:rateLimited', detail: 'too many' },
            { 'retry-after': o.rateLimit },
          );
        return send(
          201,
          {
            status: 'pending',
            authorizations: [`${base}/authz`],
            finalize: `${base}/finalize`,
          },
          { location: `${base}/order/1` },
        );
      }
      const challenge = {
        type: 'http-01',
        url: `${base}/chall`,
        token: 'tok_123',
        ...(authzStatus === 'invalid'
          ? { error: { type: `urn:ietf:params:acme:error:${o.failValidation}`, detail: 'no' } }
          : {}),
      };
      if (url === '/authz') return send(200, { status: authzStatus, challenges: [challenge] });
      if (url === '/chall') {
        const expect = `tok_123.${jwkThumbprint(jwkKey(accountJwk!))}`;
        authzStatus =
          !o.failValidation && published.get('tok_123') === expect ? 'valid' : 'invalid';
        return send(200, challenge);
      }
      if (url === '/finalize') {
        seen.csr = Buffer.from(String(payload!.csr), 'base64url');
        return send(200, { status: 'valid', certificate: `${base}/cert` });
      }
      if (url === '/order/1') return send(200, { status: 'valid', certificate: `${base}/cert` });
      if (url === '/cert') {
        res.writeHead(200, {
          'content-type': 'application/pem-certificate-chain',
          'replay-nonce': nonce(),
        });
        return res.end(CERT);
      }
      return send(404, { type: 'urn:ietf:params:acme:error:malformed' });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url: `${base}/dir`, seen, close: () => server.close() };
}

function client(url: string, extra: Partial<ConstructorParameters<typeof AcmeClient>[0]> = {}) {
  return new AcmeClient({
    directoryUrl: url,
    accountKey: crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey,
    pollIntervalMs: 10,
    pollTimeoutMs: 5000,
    ...extra,
  });
}

const certKey = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;

test('ACME: account with EAB, HTTP-01, finalize, certificate', async () => {
  const published = new Map<string, string>();
  const eab = { kid: 'kid-1', key: crypto.randomBytes(32).toString('base64url') };
  const ca = await fakeCa({ eab, badNonceOnce: true }, published);
  try {
    let asked = 0;
    const out = await client(ca.url, {
      externalAccountBinding: async () => {
        asked++;
        return { kid: eab.kid, hmacKey: eab.key };
      },
    }).issue({
      hostname: HOST,
      certKey,
      onChallenge: (t, k) => published.set(t, k),
      offChallenge: (t) => published.delete(t),
    });
    assert.match(out.certPem, /BEGIN CERTIFICATE/);
    assert.match(out.accountUrl, /\/acct\/1$/);
    assert.equal(asked, 1);
    assert.ok(ca.seen.eabChecked);
    assert.equal(ca.seen.badNonces, 1, 'a stale nonce is retried');
    assert.equal(published.size, 0, 'the challenge answer is withdrawn afterwards');
    assert.ok(ca.seen.csr?.includes(Buffer.from(HOST)));
  } finally {
    ca.close();
  }
});

test('ACME: a known account skips the new-account request', async () => {
  const published = new Map<string, string>();
  const ca = await fakeCa({}, published);
  try {
    const accountKey = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    const hooks = {
      hostname: HOST,
      certKey,
      onChallenge: (t: string, k: string) => published.set(t, k),
      offChallenge: (t: string) => published.delete(t),
    };
    const first = await client(ca.url, { accountKey }).issue(hooks);
    await client(ca.url, { accountKey, accountUrl: first.accountUrl }).issue(hooks);
    assert.equal(ca.seen.newAccount, 1);
  } finally {
    ca.close();
  }
});

test('ACME: rateLimited is told apart, with its Retry-After', async () => {
  const ca = await fakeCa({ rateLimit: '7200' }, new Map());
  try {
    const err = await client(ca.url)
      .issue({ hostname: HOST, certKey, onChallenge() {}, offChallenge() {} })
      .then(
        () => null,
        (e: unknown) => e,
      );
    assert.ok(err instanceof AcmeError);
    assert.equal(err.kind, 'rateLimited');
    assert.equal(err.retryAfterMs, 7_200_000);
  } finally {
    ca.close();
  }
});

test('ACME: a failed HTTP-01 check is a validation failure', async () => {
  const ca = await fakeCa({ failValidation: 'connection' }, new Map());
  try {
    const err = await client(ca.url)
      .issue({ hostname: HOST, certKey, onChallenge() {}, offChallenge() {} })
      .then(
        () => null,
        (e: unknown) => e,
      );
    assert.ok(err instanceof AcmeError);
    assert.equal(err.kind, 'validation');
    assert.equal(err.type, 'connection');
  } finally {
    ca.close();
  }
});

test('ACME: an unreachable CA is "other"', async () => {
  const err = await client('http://127.0.0.1:9/dir', { requestTimeoutMs: 2000 })
    .issue({ hostname: HOST, certKey, onChallenge() {}, offChallenge() {} })
    .then(
      () => null,
      (e: unknown) => e,
    );
  assert.ok(err instanceof AcmeError);
  assert.equal(err.kind, 'other');
});

/* ------------------------------------------------------------------ *
 * The rules, with a fake issuer
 * ------------------------------------------------------------------ */

const DAY = 86_400_000;

function harness(start: Partial<AcmeState> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'acme-'));
  dirs.push(dir);
  // The site's key matches the test certificate, as an issued one would.
  copyFileSync(join(here, 'testdata', 'tls.key'), join(dir, 'tls.key'));
  let state: AcmeState = { ...emptyAcmeState(), ...start };
  let now = Date.parse('2026-12-21T00:00:00Z');
  let notAfter: number | null = null;
  let online = true;
  const plan: Array<{ ca?: CaId; error?: AcmeError }> = [];
  const calls: IssueRequest[] = [];
  const alerts: Array<Record<string, unknown> | null> = [];
  const audits: string[] = [];
  const certState = (): CertState =>
    existsSync(join(dir, 'cert.pem')) && notAfter != null
      ? {
          ok: notAfter > now,
          problem: notAfter > now ? null : 'expired',
          notAfter,
          issuer: 'x',
          spkiSha256: 'x',
        }
      : { ok: false, problem: 'missing', notAfter: null, issuer: null, spkiSha256: null };
  const m = new CertManager({
    dir,
    loadState: () => structuredClone(state),
    saveState: (s) => {
      state = structuredClone(s);
    },
    hostname: () => HOST,
    tunnelOnline: () => online,
    certState,
    certChanged: () => {
      notAfter = now + 90 * DAY;
    },
    issue: async (r) => {
      calls.push(r);
      const step = plan.shift();
      if (step?.error) throw step.error;
      return { certPem: CERT, accountUrl: `https://${r.ca}/acct/1` };
    },
    eab: async () => ({ kid: 'k', hmacKey: 'h' }),
    alert: (on, p) => alerts.push(on ? p : null),
    audit: (e) => audits.push(e),
    now: () => now,
  });
  return {
    m,
    dir,
    plan,
    calls,
    alerts,
    audits,
    get state() {
      return state;
    },
    setNow: (t: number) => (now = t),
    get now() {
      return now;
    },
    setNotAfter: (t: number | null) => (notAfter = t),
    setOnline: (v: boolean) => (online = v),
  };
}

const rateLimited = (retryMs: number | null = null) =>
  new AcmeError('rateLimited', 'too many', 'rateLimited', 429, retryMs);
const down = () => new AcmeError('other', 'cannot reach the CA');
const validation = () => new AcmeError('validation', 'connection refused', 'connection');

test("the first certificate comes from Let's Encrypt, with the site's own key", async () => {
  const h = harness();
  const keyBefore = readFileSync(join(h.dir, 'tls.key'), 'utf8');
  await h.m.tick();
  assert.deepEqual(
    h.calls.map((c) => c.ca),
    ['letsencrypt'],
  );
  assert.equal(h.state.ca, 'letsencrypt');
  assert.equal(h.state.accounts.letsencrypt, 'https://letsencrypt/acct/1');
  assert.equal(readFileSync(join(h.dir, 'cert.pem'), 'utf8'), CERT);
  assert.equal(readFileSync(join(h.dir, 'tls.key'), 'utf8'), keyBefore, 'the key is kept');
  assert.deepEqual(h.state.ownSpkis, [spkiSha256(crypto.createPrivateKey(keyBefore))]);
  assert.deepEqual(h.audits, ['relay_cert_issued']);
  assert.deepEqual(h.alerts, [null]);
  // Nothing more to do for the next 60 days.
  await h.m.tick();
  assert.equal(h.calls.length, 1);
});

test("rateLimited at Let's Encrypt: ZeroSSL in the same round", async () => {
  const h = harness();
  h.plan.push({ error: rateLimited(2 * DAY) });
  await h.m.tick();
  assert.deepEqual(
    h.calls.map((c) => c.ca),
    ['letsencrypt', 'zerossl'],
  );
  assert.equal(h.state.ca, 'zerossl');
  assert.equal(h.calls[1].directoryUrl, 'https://acme.zerossl.com/v2/DV90');
});

test("Let's Encrypt down: wait, then ZeroSSL after the third failure", async () => {
  const h = harness();
  h.plan.push({ error: down() });
  await h.m.tick();
  assert.deepEqual(
    h.calls.map((c) => c.ca),
    ['letsencrypt'],
  );
  assert.equal(h.state.failures, 1);
  assert.equal(h.state.nextAttemptAt, h.now + 3_600_000, '1 h backoff');
  assert.deepEqual(h.alerts, [], 'no alert yet: only one CA tried');
  // Not before the backoff is over...
  await h.m.tick();
  assert.equal(h.calls.length, 1);
  h.setNow(h.now + 3_600_000);
  h.plan.push({ error: down() });
  await h.m.tick();
  assert.equal(h.state.nextAttemptAt, h.now + 6 * 3_600_000, '6 h backoff');
  h.setNow(h.now + 6 * 3_600_000);
  h.plan.push({ error: down() });
  await h.m.tick();
  assert.deepEqual(
    h.calls.map((c) => c.ca),
    ['letsencrypt', 'letsencrypt', 'letsencrypt', 'zerossl'],
  );
  assert.equal(h.state.ca, 'zerossl');
});

test('a validation failure does not switch CA, and raises relay_cert_error', async () => {
  const h = harness();
  h.plan.push({ error: validation() });
  await h.m.tick();
  assert.deepEqual(
    h.calls.map((c) => c.ca),
    ['letsencrypt'],
  );
  assert.equal(h.state.lastError?.kind, 'validation');
  assert.equal(h.alerts.at(-1)?.reason, 'validation');
  // "Try now" ignores the backoff; success clears the alert.
  await h.m.tick(true);
  assert.equal(h.state.ca, 'letsencrypt');
  assert.equal(h.state.lastError, null);
  assert.equal(h.alerts.at(-1), null);
});

test('no attempt while the tunnel is down', async () => {
  const h = harness();
  h.setOnline(false);
  await h.m.tick(true);
  assert.equal(h.calls.length, 0);
});

test('renewal: the CA of the current certificate first, then the other', async () => {
  const h = harness({ ca: 'zerossl', issuedAt: 1 });
  await h.m.tick(); // first certificate in place
  const n = h.calls.length;
  h.setNow(h.now + 70 * DAY); // 20 days left: renewal is due
  h.plan.push({ error: down() });
  await h.m.tick();
  assert.deepEqual(
    h.calls.slice(n).map((c) => c.ca),
    ['zerossl', 'letsencrypt'],
  );
  assert.equal(h.state.ca, 'letsencrypt');
});

test('near expiry: alert, and retries no further apart than 6 h', async () => {
  const h = harness({ ca: 'letsencrypt' });
  await h.m.tick();
  h.setNow(h.now + 85 * DAY); // 5 days left
  h.plan.push({ error: down() }, { error: down() });
  await h.m.tick();
  assert.ok(h.alerts.some((a) => a?.reason === 'expiring'));
  assert.equal(h.state.failures, 1);
  h.state.failures = 2;
  h.setNow(h.now + 7 * 3_600_000);
  h.plan.push({ error: down() }, { error: down() });
  await h.m.tick();
  // A third failure would mean 24 h; with 5 days left it is 6 h.
  assert.equal(h.state.nextAttemptAt, h.now + 6 * 3_600_000);
});

test('a rate-limited CA goes last until its Retry-After has passed', () => {
  const now = 1000;
  const s = { ...emptyAcmeState(), blockedUntil: { letsencrypt: now + 10 } };
  assert.deepEqual(caOrder(s, now), ['zerossl', 'letsencrypt']);
  assert.deepEqual(caOrder(s, now + 10), ['letsencrypt', 'zerossl']);
});
