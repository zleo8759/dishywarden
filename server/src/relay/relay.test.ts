// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';

// The relay path end to end on one machine (remote-access design §6.4, §6.5):
// a stand-in for the cloud relay (WebSocket login + streams), the site's real
// tunnel, TLS entry point and access checks, and a visitor connecting over TLS.
// The stand-in speaks the same frames as ../CloudServer/server/relay.js.

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'relay-'));
process.env.HOME = dir;
process.env.DB_PATH = join(dir, 'test.db');
// No real certificate authority or crt.sh from a unit test.
process.env.RELAY_ACME = 'off';
process.env.RELAY_CT_CHECK = 'off';

const HOST = 'abcdefghijklmnop.relay.test';
const relayDir = join(dir, '.config', 'sl-monitor', 'relay');
mkdirSync(relayDir, { recursive: true });
copyFileSync(join(here, 'testdata', 'cert.pem'), join(relayDir, 'cert.pem'));
copyFileSync(join(here, 'testdata', 'tls.key'), join(relayDir, 'tls.key'));
const CA = readFileSync(join(here, 'testdata', 'cert.pem'));

const Fastify = (await import('fastify')).default;
const { installAccessControl } = await import('../auth/access.js');
const { checkConnectionOrigin } = await import('../auth/request-origin.js');
const { parseNetworks } = await import('../auth/zone.js');
const { closeDb } = await import('../db/connection.js');
const { setConfig } = await import('../db/dao.js');
const frames = await import('./frames.js');
const { identity } = await import('./identity.js');
const relay = await import('./index.js');
const { setChallenge } = await import('./ingress.js');
const { Tunnel } = await import('./tunnel.js');

const { FRAME, decodeFrame, encodeFrame, windowFrame, handshakeMessage } = frames;

/* ------------------------------------------------------------------ *
 * Stand-in for the cloud relay
 * ------------------------------------------------------------------ */

interface FakeStream {
  onData: (b: Buffer) => void;
  onEnd: () => void;
}

class FakeRelay {
  wss: WebSocketServer;
  port = 0;
  known = new Set<string>();
  tunnel: WebSocket | null = null;
  streams = new Map<number, FakeStream>();
  nextId = 1;
  logins = 0;

  constructor() {
    this.wss = new WebSocketServer({ port: 0, host: '127.0.0.1', path: '/api/v1/relay/connect' });
    this.wss.on('connection', (ws) => this.onConn(ws));
  }

  async ready(): Promise<void> {
    await new Promise<void>((r) => this.wss.once('listening', () => r()));
    this.port = (this.wss.address() as net.AddressInfo).port;
  }

  get url(): string {
    return `ws://127.0.0.1:${this.port}/api/v1/relay/connect`;
  }

  private onConn(ws: WebSocket): void {
    const challenge = crypto.randomBytes(32).toString('base64url');
    ws.send(JSON.stringify({ type: 'challenge', challenge, server_time: Date.now() }));
    let authed = false;
    ws.on('message', (data: Buffer, isBinary) => {
      if (!authed) {
        const m = JSON.parse(data.toString()) as { identity_pubkey: string; sig: string };
        const key = crypto.createPublicKey({
          key: Buffer.concat([
            Buffer.from('302a300506032b6570032100', 'hex'),
            Buffer.from(m.identity_pubkey, 'base64url'),
          ]),
          format: 'der',
          type: 'spki',
        });
        const good = crypto.verify(
          null,
          handshakeMessage(challenge, m.identity_pubkey),
          key,
          Buffer.from(m.sig, 'base64url'),
        );
        if (!good || !this.known.has(m.identity_pubkey)) {
          ws.send(
            JSON.stringify({ type: 'error', error: good ? 'unknown_identity' : 'bad_signature' }),
          );
          ws.close();
          return;
        }
        authed = true;
        this.logins++;
        this.tunnel = ws;
        ws.send(JSON.stringify({ type: 'ready', alias: 'abcdefghijklmnop', hostname: HOST }));
        return;
      }
      if (!isBinary) return;
      const f = decodeFrame(data);
      if (!f) return;
      if (f.type === FRAME.PING) return ws.send(encodeFrame(FRAME.PONG, 0));
      const s = this.streams.get(f.stream);
      if (!s) return;
      if (f.type === FRAME.DATA) {
        s.onData(Buffer.from(f.payload));
        ws.send(windowFrame(f.stream, f.payload.length));
      } else if (f.type === FRAME.CLOSE || f.type === FRAME.RESET) {
        this.streams.delete(f.stream);
        s.onEnd();
      }
    });
  }

  /** Open a stream; returns a function that sends to the site. */
  open(
    kind: 'tls' | 'acme-http',
    s: FakeStream,
    clientIp = '203.0.113.7',
  ): {
    send: (b: Buffer) => void;
    end: () => void;
  } {
    const id = this.nextId;
    this.nextId += 2;
    this.streams.set(id, s);
    const ws = this.tunnel!;
    ws.send(
      encodeFrame(
        FRAME.OPEN,
        id,
        Buffer.from(JSON.stringify({ kind, clientIp, clientPort: 40000 })),
      ),
    );
    return {
      send: (b) => {
        for (let o = 0; o < b.length; o += frames.MAX_CHUNK)
          ws.send(encodeFrame(FRAME.DATA, id, b.subarray(o, o + frames.MAX_CHUNK)));
      },
      end: () => ws.send(encodeFrame(FRAME.CLOSE, id)),
    };
  }

  /** A TCP port whose connections go through the tunnel as `tls` streams (as :4443 does). */
  async visitorPort(clientIp?: string): Promise<{ port: number; close: () => void }> {
    const srv = net.createServer((sock) => {
      if (this.tunnel?.readyState !== 1) return void sock.destroy();
      const st = this.open(
        'tls',
        { onData: (b) => sock.write(b), onEnd: () => sock.end() },
        clientIp,
      );
      sock.on('data', (b: Buffer) => st.send(b));
      sock.on('end', () => st.end());
      sock.on('error', () => {});
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    return { port: (srv.address() as net.AddressInfo).port, close: () => srv.close() };
  }

  close(): void {
    for (const c of this.wss.clients) c.terminate();
    this.wss.close();
  }
}

/* ------------------------------------------------------------------ *
 * The site
 * ------------------------------------------------------------------ */

const fake = new FakeRelay();
let app: Awaited<ReturnType<typeof buildApp>>;
let visitor: { port: number; close: () => void };

async function buildApp() {
  const a = Fastify();
  installAccessControl(a, {
    creds: { mode: () => false, token: () => null, remote: () => true },
    extraLan: parseNetworks(''),
    isTrustedProxy: () => false,
    session: () => null,
    onUndeclared: () => {},
  });
  // The Host / Origin check of index.ts.
  a.addHook('onRequest', (req, reply, done) => {
    const v = checkConnectionOrigin(req.socket, {
      host: req.headers.host,
      origin: req.headers.origin,
    });
    if (v.ok) return done();
    reply.code(403).send({ data: null, error: v.error });
  });
  a.get('/api/whoami', { config: { access: 'public' } }, async (req) => ({
    data: { zone: req.zone, ip: req.ip, protocol: req.protocol },
  }));
  a.get('/api/data', { config: { access: 'read' } }, async () => ({ data: 'secret' }));
  a.get('/api/big', { config: { access: 'public' } }, async () => 'x'.repeat(1_500_000));
  await a.listen({ port: 0, host: '127.0.0.1' });
  return a;
}

function get(
  path: string,
  opts: { host?: string; servername?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: '127.0.0.1',
        port: visitor.port,
        path,
        servername: opts.servername ?? HOST,
        ca: CA,
        headers: { host: opts.host ?? HOST, ...opts.headers },
        agent: false,
        timeout: 10_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }),
        );
      },
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.end();
  });
}

async function waitFor(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
}

before(async () => {
  await fake.ready();
  process.env.RELAY_URL = fake.url;
  app = await buildApp();
  const id = identity();
  fake.known.add(id.publicKey);
  // As if registration had happened already (the cloud side is tested in its own repo).
  setConfig(
    'relay_registration',
    JSON.stringify({
      alias: 'abcdefghijklmnop',
      hostname: HOST,
      publicKey: id.publicKey,
      ts: Date.now(),
    }),
  );
  setConfig('relay_enabled', '1');
  relay.startRelay(app.server);
  await waitFor(() => relay.relayStatus().tunnel?.state === 'online');
  visitor = await fake.visitorPort();
});

after(async () => {
  relay.stopRelay();
  visitor?.close();
  fake.close();
  await app?.close();
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

test('the status shows the tunnel online and the certificate in place', () => {
  const s = relay.relayStatus();
  assert.equal(s.enabled, true);
  assert.equal(s.hostname, HOST);
  assert.equal(s.url, `https://${HOST}/`);
  assert.equal(s.tunnel?.state, 'online');
  assert.equal(s.cert.ok, true);
  assert.match(s.cert.spkiSha256 ?? '', /^[A-Za-z0-9+/]{43}=$/);
});

test('a visitor through the relay is remote, whatever headers it sends', async () => {
  const r = await get('/api/whoami', {
    headers: { 'x-forwarded-for': '127.0.0.1', 'x-forwarded-proto': 'http' },
  });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body).data, {
    zone: 'remote',
    ip: '203.0.113.7',
    protocol: 'https',
  });
  const data = await get('/api/data');
  assert.equal(data.status, 401);
  assert.equal(JSON.parse(data.body).error, 'auth.loginRequired');
});

test('the relay connection answers to the relay hostname only', async () => {
  const wrongHost = await get('/api/whoami', { host: 'localhost' });
  assert.equal(wrongHost.status, 403);
  assert.equal(JSON.parse(wrongHost.body).error, 'auth.badHost');
  const crossSite = await get('/api/whoami', { headers: { origin: 'https://evil.example' } });
  assert.equal(crossSite.status, 403);
  assert.equal(JSON.parse(crossSite.body).error, 'auth.crossOrigin');
  const sameSite = await get('/api/whoami', { headers: { origin: `https://${HOST}` } });
  assert.equal(sameSite.status, 200);
});

test('a direct connection may not use the relay hostname', async () => {
  const r = await app.inject({
    method: 'GET',
    url: '/api/whoami',
    remoteAddress: '127.0.0.1',
    headers: { host: HOST },
  });
  assert.equal(r.statusCode, 403);
  assert.equal(r.json().error, 'auth.badHost');
});

test('TLS for another name is refused', async () => {
  await assert.rejects(get('/api/whoami', { servername: 'other.example', host: 'other.example' }));
});

test('a large response arrives whole (flow control)', async () => {
  const r = await get('/api/big');
  assert.equal(r.status, 200);
  assert.equal(r.body.length, 1_500_000);
});

test('HTTP-01 checks are answered from the tunnel, not the web server', async () => {
  setChallenge('tok_en-1', 'tok_en-1.thumbprint');
  const ask = (path: string) =>
    new Promise<string>((resolve) => {
      let out = '';
      const st = fake.open('acme-http', {
        onData: (b) => (out += b.toString()),
        onEnd: () => resolve(out),
      });
      st.send(Buffer.from(`GET ${path} HTTP/1.1\r\nHost: ${HOST}\r\n\r\n`));
      st.end();
    });
  const ok = await ask('/.well-known/acme-challenge/tok_en-1');
  assert.match(ok, /^HTTP\/1\.1 200 /);
  assert.ok(ok.endsWith('\r\n\r\ntok_en-1.thumbprint'));
  assert.match(await ask('/.well-known/acme-challenge/unknown'), /^HTTP\/1\.1 404 /);
  assert.match(await ask('/api/whoami'), /^HTTP\/1\.1 404 /);
});

test('the tunnel reconnects after the relay drops it', async () => {
  const before = fake.logins;
  fake.tunnel?.terminate();
  await waitFor(() => fake.logins > before, 8000);
  await waitFor(() => relay.relayStatus().tunnel?.state === 'online');
  const r = await get('/api/whoami');
  assert.equal(r.status, 200);
});

test('a relay that does not know the key says so, and the tunnel backs off', async () => {
  const other = crypto.generateKeyPairSync('ed25519');
  const der = crypto.createPublicKey(other.privateKey).export({ type: 'spki', format: 'der' });
  let unknown = 0;
  const t = new Tunnel({
    url: fake.url,
    identity: () => ({
      privateKey: other.privateKey,
      publicKey: der.subarray(der.length - 32).toString('base64url'),
    }),
    onStream: () => {},
    onUnknownIdentity: () => unknown++,
    minBackoffMs: 50,
    maxBackoffMs: 100,
  });
  t.start();
  await waitFor(() => unknown > 0);
  await waitFor(() => t.getStatus().state === 'retrying');
  assert.match(t.getStatus().lastError ?? '', /unknown_identity/);
  t.stop();
  assert.equal(t.getStatus().state, 'idle');
});

test('usage notices from the relay show in the status and raise the quota alert at 80 %', async () => {
  const { listActiveAlerts } = await import('../db/dao.js');
  const quota = () => listActiveAlerts().find((a) => a.type === 'relay_quota_warning');
  const notice = (used: number, throttled = false) =>
    fake.tunnel!.send(
      JSON.stringify({ type: 'usage', month: '2026-12', used, limit: 1000, throttled }),
    );
  notice(500);
  await waitFor(() => relay.relayStatus().usage?.used === 500);
  assert.equal(quota(), undefined);
  notice(850);
  await waitFor(() => !!quota());
  assert.equal(relay.relayStatus().usage?.throttled, false);
  notice(1200, true);
  await waitFor(() => relay.relayStatus().usage?.throttled === true);
  // A new month: below the line again.
  notice(10);
  await waitFor(() => !quota());
  assert.equal(relay.relayStatus().tunnel?.state, 'online', 'a notice never breaks the tunnel');
});

test('switching the relay off closes the tunnel and forgets the hostname', async () => {
  await relay.setRelayEnabled(false);
  assert.equal(relay.relayHostname(), null);
  assert.equal(relay.relayStatus().tunnel, null);
  await assert.rejects(get('/api/whoami'));
});
