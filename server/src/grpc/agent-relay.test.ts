// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import https from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';

// The client side of a site paired through the relay (remote-access design
// §5.4, §7), against a stand-in site over HTTPS with a test certificate:
// probing and pinning the certificate key, pairing through this server's
// routes, the stored group, data with the API key and x-device-id, the
// WebSocket pushes standing in for polls, filling a gap from /api/history,
// relay_pin_mismatch and trusting a new key, and giving the key back.

const dir = mkdtempSync(join(tmpdir(), 'agent-relay-'));
process.env.HOME = dir;
process.env.DB_PATH = join(dir, 'test.db');

const here = dirname(fileURLToPath(import.meta.url));
const CERT = readFileSync(join(here, '../relay/testdata/cert.pem'), 'utf8');
const KEY = readFileSync(join(here, '../relay/testdata/tls.key'), 'utf8');
const HOST = 'abcdefghijklmnop.relay.test';
const PIN = crypto
  .createHash('sha256')
  .update(crypto.createPublicKey(KEY).export({ type: 'spki', format: 'der' }))
  .digest('base64');

const transport = await import('./agent-transport.js');
transport.transportTestHooks.ca = [CERT];
transport.transportTestHooks.lookup = ((
  _host: string,
  opts: { all?: boolean },
  cb: (...a: unknown[]) => void,
) =>
  opts?.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)) as never;

const Fastify = (await import('fastify')).default;
const { installAccessControl } = await import('../auth/access.js');
const { parseNetworks, trustedProxyCheck } = await import('../auth/zone.js');
const { registerRoutes } = await import('../api/routes.js');
const { closeDb, getDb } = await import('../db/connection.js');
const dao = await import('../db/dao.js');
const { runWithDevice } = await import('../config/device-context.js');
const { deviceRegistry } = await import('../config/devices.js');
const providers = await import('./agent-providers.js');
const { closeAllLive } = await import('./agent-live.js');

// ---------------------------------------------------------------- the site

const TOKEN = `dwk_0123456789abcdef_${'A'.repeat(43)}`;
const site = {
  calls: [] as string[],
  pairBodies: [] as Record<string, unknown>[],
  unpaired: 0,
  history: [] as { ts: number }[],
  sockets: new Set<WebSocket>(),
  settings: [] as { method: string; search: string; body: Record<string, unknown> }[],
};

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => resolve(b ? JSON.parse(b) : {}));
  });
}

const sample = (ts: number, marker = 'http') => ({
  ts,
  deviceId: 'ut01',
  uptimeS: 100,
  downlinkBps: 1000,
  uplinkBps: 100,
  popPingLatencyMs: 30,
  popPingDropRate: 0,
  currentlyObstructed: false,
  fractionObstructed: 0,
  alerts: {},
  extra: { marker },
});

const server = https.createServer({ cert: CERT, key: KEY }, async (req, res) => {
  const url = new URL(req.url ?? '/', 'https://x');
  site.calls.push(`${req.method} ${url.pathname}`);
  const authed = req.headers.authorization === `Bearer ${TOKEN}`;
  if (url.pathname === '/api/version') return send(res, 200, { data: { version: '9.9.9' } });
  if (url.pathname === '/api/auth/state')
    return send(res, 200, { data: { enrolled: true, zone: 'remote' } });
  if (url.pathname === '/api/remote/pair') {
    const body = await readBody(req);
    site.pairBodies.push(body);
    if (body.code !== '123456')
      return send(res, 401, { data: null, error: 'auth.invalidCredentials' });
    return send(res, 200, {
      data: { keyId: '0123456789abcdef', token: TOKEN, scopes: body.scopes, expiresAt: null },
    });
  }
  if (!authed) return send(res, 401, { data: null, error: 'auth.keyRevoked' });
  if (url.pathname === '/api/remote/unpair') {
    site.unpaired++;
    return send(res, 200, { data: { revoked: true } });
  }
  // The site settings view (api/site-routes.ts): no x-device-id needed.
  if (
    url.pathname.startsWith('/api/config/alert-rules') ||
    url.pathname.startsWith('/api/probes/')
  ) {
    const body = req.method === 'GET' ? {} : await readBody(req);
    site.settings.push({ method: req.method ?? '', search: url.search, body });
    if (body.stale) return send(res, 401, { data: null, error: 'auth.stepUpRequired' });
    if (body.readOnly) return send(res, 403, { data: null, error: 'auth.keyScope' });
    return send(res, 200, { data: { from: 'site', method: req.method } });
  }
  if (url.pathname === '/api/devices')
    return send(res, 200, {
      data: {
        groups: [
          { id: 'r1', name: 'Cabin', method: 'grpc' },
          { id: 'r2', name: 'Barn', method: 'grpc' },
        ],
        activeIds: ['r1'],
        activeId: 'r1',
      },
    });
  // Data calls must say which group (the site's x-device-id hook).
  if (req.headers['x-device-id'] !== 'r1')
    return send(res, 400, { data: null, error: 'no x-device-id' });
  if (url.pathname === '/api/status') return send(res, 200, { data: sample(Date.now()) });
  if (url.pathname === '/api/history') {
    const from = Number(url.searchParams.get('from'));
    const to = Number(url.searchParams.get('to'));
    return send(res, 200, { data: site.history.filter((r) => r.ts >= from && r.ts <= to) });
  }
  send(res, 404, { data: null, error: 'notFound' });
});
const wss = new WebSocketServer({
  server,
  verifyClient: (info: { req: IncomingMessage }) =>
    info.req.headers.authorization === `Bearer ${TOKEN}`,
});
wss.on('connection', (ws) => {
  site.sockets.add(ws);
  ws.on('close', () => site.sockets.delete(ws));
});

let port = 0;
let SITE = '';

// ---------------------------------------------------------------- this server

let app: Awaited<ReturnType<typeof buildApp>>;
async function buildApp() {
  const a = Fastify();
  installAccessControl(a, {
    creds: { mode: () => false, token: () => null },
    extraLan: parseNetworks(''),
    isTrustedProxy: trustedProxyCheck(parseNetworks('')),
    onUndeclared: () => {},
  });
  await registerRoutes(a);
  await a.ready();
  return a;
}
const local = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, remoteAddress: '127.0.0.1', ...(payload ? { payload } : {}) });

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as { port: number }).port;
  SITE = `https://${HOST}:${port}`;
  app = await buildApp();
});

after(async () => {
  closeAllLive();
  transport.closeAgentConnections();
  for (const ws of site.sockets) ws.terminate();
  await new Promise((r) => server.close(r));
  await app.close();
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const waitFor = async (cond: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
};

let groupId = '';

test('transport: the pin is checked after the CA, and a wrong one refuses the connection', async () => {
  const cert = await transport.probeCertificate(new URL(SITE));
  assert.equal(cert.spki, PIN);
  assert.match(cert.subject, /abcdefghijklmnop\.relay\.test/);

  const ok = await transport.httpRequest(new URL(`${SITE}/api/version`), { pin: PIN });
  assert.equal(ok.status, 200);
  await assert.rejects(
    transport.httpRequest(new URL(`${SITE}/api/version`), { pin: 'x'.repeat(43) + '=' }),
    (e: unknown) => e instanceof transport.PinMismatchError && e.actual === PIN,
  );
  // Without the test CA the certificate is not trusted, pin or no pin.
  const saved = transport.transportTestHooks.ca;
  transport.transportTestHooks.ca = [];
  transport.closeAgentConnections();
  await assert.rejects(transport.probeCertificate(new URL(SITE)), /certificate not trusted/);
  transport.transportTestHooks.ca = saved;
  transport.closeAgentConnections();

  assert.equal(transport.normalizeSiteUrl(`${HOST}`), `https://${HOST}`);
  assert.equal(transport.normalizeSiteUrl(`https://${HOST}:8443/`), `https://${HOST}:8443`);
  for (const bad of ['http://x.test', 'https://u:p@x.test', 'https://x.test/api', 'ftp://x', 5])
    assert.equal(transport.normalizeSiteUrl(bad), null, String(bad));
});

test('pairing through the routes stores a sealed key and the pin, never shown', async () => {
  const probe = await local('POST', '/api/agent/remote/probe', { url: SITE });
  assert.equal(probe.json().error ?? null, null, probe.body);
  assert.equal(probe.json().data.cert.spki, PIN);
  assert.equal(probe.json().data.enrolled, true);

  const wrong = await local('POST', '/api/agent/remote/pair', {
    url: SITE,
    pin: PIN,
    username: 'admin',
    password: 'pw',
    code: '000000',
  });
  assert.equal(wrong.json().error, 'auth.invalidCredentials');
  // The pin the person confirmed is the one used: another one fails before
  // the password leaves this server.
  const sent = site.pairBodies.length;
  const other = await local('POST', '/api/agent/remote/pair', {
    url: SITE,
    pin: 'y'.repeat(43) + '=',
    username: 'admin',
    password: 'pw',
    code: '123456',
  });
  assert.equal(other.json().error, 'pair.pinChanged');
  assert.equal(site.pairBodies.length, sent);

  const r = await local('POST', '/api/agent/remote/pair', {
    url: SITE,
    pin: PIN,
    username: 'admin',
    password: 'pw',
    code: '123456',
    allowAdmin: false,
    clientName: 'Office',
  });
  const d = r.json().data;
  assert.ok(d?.pairingId, r.body);
  assert.deepEqual(site.pairBodies.at(-1)!.scopes, ['read']);
  assert.equal(site.pairBodies.at(-1)!.clientName, 'Office');
  assert.deepEqual(
    d.groups.map((g: { name: string; active: boolean }) => [g.name, g.active]),
    [
      ['Cabin', true],
      ['Barn', false],
    ],
  );
  assert.ok(!r.body.includes(TOKEN));

  // The request cannot set the relay fields itself.
  const forged = await local('POST', '/api/devices', {
    name: 'Forged',
    method: 'agent',
    agentUrl: SITE,
    agentKey: 'x',
    agentPin: PIN,
  });
  assert.equal(forged.json().error, 'validation.agentHostRequired');

  const save = await local('POST', '/api/devices', {
    name: 'Cabin',
    method: 'agent',
    agentPairing: d.pairingId,
  });
  assert.equal(save.json().error ?? null, null, save.body);
  const g = save.json().data;
  groupId = g.id;
  assert.equal(g.agentUrl, SITE);
  assert.equal(g.agentPin, PIN);
  assert.equal(g.hasAgentKey, true);
  assert.equal(g.agentKey, undefined);
  // A pairing is used once.
  const again = await local('POST', '/api/devices', {
    name: 'Cabin2',
    method: 'agent',
    agentPairing: d.pairingId,
  });
  assert.equal(again.json().error, 'pair.expired');
  // Stored sealed.
  const stored = dao.getDeviceGroups().find((x) => x.id === groupId)!;
  assert.match(stored.agentKey!, /^s1\./);
  assert.ok(!JSON.stringify(stored).includes(TOKEN));
  // An edit that does not touch the pairing keeps it.
  const edit = await local('PUT', `/api/devices/${groupId}`, { name: 'Cabin', method: 'agent' });
  assert.equal(edit.json().data.agentPin, PIN, edit.body);
});

test('data: key and x-device-id on every call; pushes stand in for polls; gaps are filled', async () => {
  dao.activateDeviceGroup(groupId);
  deviceRegistry.rebuild();
  const status = providers.createAgentDishStatusProvider();
  // Something stored a minute ago: the first sample after it starts a backfill.
  const now = Date.now();
  site.history = [10, 20, 30, 40, 50].map((s) => ({ ...rowOf(now - 60_000 + s * 1000) }));
  runWithDevice(groupId, () => dao.insertMetric(sample(now - 60_000) as never));

  const first = await runWithDevice(groupId, () => status());
  assert.equal((first.extra as { marker: string }).marker, 'http');
  await waitFor(() => countRows(now - 59_000, now) >= 5);

  // The WebSocket is up: a push for the group stands in for the next poll.
  await waitFor(() => site.sockets.size === 1);
  const polls = site.calls.filter((c) => c === 'GET /api/status').length;
  for (const ws of site.sockets) {
    ws.send(JSON.stringify({ type: 'metric', groupId: 'r2', data: sample(Date.now(), 'other') }));
    ws.send(JSON.stringify({ type: 'metric', groupId: 'r1', data: sample(Date.now(), 'push') }));
  }
  await new Promise((r) => setTimeout(r, 100));
  const pushed = await runWithDevice(groupId, () => status());
  assert.equal((pushed.extra as { marker: string }).marker, 'push');
  assert.equal(site.calls.filter((c) => c === 'GET /api/status').length, polls);
});

test('a changed certificate key: refused, relay_pin_mismatch, trusted again on confirmation', async () => {
  closeAllLive();
  transport.closeAgentConnections();
  const groups = dao.getDeviceGroups();
  groups.find((g) => g.id === groupId)!.agentPin = 'z'.repeat(43) + '=';
  dao.setDeviceGroups(groups);
  deviceRegistry.rebuild();
  const status = providers.createAgentDishStatusProvider();
  await assert.rejects(
    runWithDevice(groupId, () => status()),
    (e: unknown) => e instanceof transport.PinMismatchError,
  );
  const active = dao.listActiveAlerts().map((a) => a.dedup_key);
  assert.ok(active.includes(`${groupId}:relay_pin_mismatch`), active.join());
  const listed = (await local('GET', '/api/devices')).json().data.groups;
  assert.equal(listed.find((g: { id: string }) => g.id === groupId).agentPinMismatch.actual, PIN);

  // Trusting a key the site does not present is refused.
  const bad = await local('POST', `/api/devices/${groupId}/agent-pin`, {
    pin: 'q'.repeat(43) + '=',
  });
  assert.equal(bad.json().error, 'pair.pinNotSeen');
  const ok = await local('POST', `/api/devices/${groupId}/agent-pin`, { pin: PIN });
  assert.equal(ok.json().data?.agentPin, PIN, ok.body);
  assert.ok(!dao.listActiveAlerts().some((a) => a.dedup_key === `${groupId}:relay_pin_mismatch`));
  const back = await runWithDevice(groupId, () => status());
  assert.ok(back.ts > 0);
});

test('site settings: listed routes go to the site with the key, the rest are refused', async () => {
  const base = `/api/agent/remote/${groupId}/site`;
  const got = await local('GET', `${base}/api/config/alert-rules`);
  assert.equal(got.statusCode, 200, got.body);
  assert.deepEqual(got.json().data, { from: 'site', method: 'GET' });
  const put = await local('PUT', `${base}/api/config/alert-rules`, { thresholds: { a: 1 } });
  assert.equal(put.json().data.method, 'PUT');
  assert.deepEqual(site.settings.at(-1)!.body, { thresholds: { a: 1 } });
  // The query string goes along.
  await local('GET', `${base}/api/probes/p1/history?from=5&to=9`);
  assert.equal(site.settings.at(-1)!.search, '?from=5&to=9');

  // The site's errors come back as they are; its step-up is named as the site's.
  const stale = await local('PUT', `${base}/api/config/alert-rules`, { stale: true });
  assert.equal(stale.statusCode, 401);
  assert.equal(stale.json().error, 'site.stepUpRequired');
  const ro = await local('PUT', `${base}/api/config/alert-rules`, { readOnly: true });
  assert.equal(ro.statusCode, 403);
  assert.equal(ro.json().error, 'auth.keyScope');

  // Not in the list: never sent.
  const seen = site.calls.length;
  for (const [m, u] of [
    ['GET', `${base}/api/devices`],
    ['DELETE', `${base}/api/config/alert-rules`],
    ['POST', `${base}/api/remote/unpair`],
    ['PUT', `${base}/api/probes/..%2Fdevices`],
  ] as const) {
    const r = await local(m, u, m === 'GET' || m === 'DELETE' ? undefined : {});
    assert.equal(r.statusCode, 403, `${m} ${u}`);
    assert.equal(r.json().error, 'site.notAllowed');
  }
  assert.equal(site.calls.length, seen);
  const nope = await local('GET', '/api/agent/remote/nope/site/api/config/alert-rules');
  assert.equal(nope.statusCode, 404);
  assert.equal(nope.json().error, 'site.notPaired');
});

test('deleting the group gives the key back to the site', async () => {
  dao.deactivateDeviceGroup(groupId);
  const before = site.unpaired;
  const del = await local('DELETE', `/api/devices/${groupId}`);
  assert.equal(del.json().data?.ok, true, del.body);
  await waitFor(() => site.unpaired === before + 1);
});

function rowOf(ts: number) {
  return {
    ts,
    device_id: 'ut01',
    uptime_s: 1,
    downlink_bps: 2,
    uplink_bps: 3,
    pop_ping_latency_ms: 4,
    pop_ping_drop_rate: 0,
    currently_obstructed: 0,
    fraction_obstructed: 0,
    snr: null,
    temperature: null,
    power: null,
    alerts_json: null,
    extra_json: null,
    group_id: 'r1',
  };
}

function countRows(from: number, to: number): number {
  return (
    getDb()
      .prepare('SELECT COUNT(*) AS n FROM metric_raw WHERE group_id = ? AND ts BETWEEN ? AND ?')
      .get(groupId, from, to) as { n: number }
  ).n;
}
