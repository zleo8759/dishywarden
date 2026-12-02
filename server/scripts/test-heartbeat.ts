// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Heartbeat client test against a local mock of the server API
// (docs/superpowers/api.yaml). The mock decrypts EncryptedPayload with plain
// Node crypto, written from the spec, not from the client code.
//
//   cd server && npx tsx scripts/test-heartbeat.ts
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'sl-hb-'));
process.env.DB_PATH = path.join(tmp, 'hb.db');

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
process.env.HEARTBEAT_PUBKEY = publicKey.export({ type: 'spki', format: 'pem' }).toString();

const { seal, getServerKey } = await import('../src/heartbeat/crypto.js');
const { setConfig } = await import('../src/db/dao.js');
const { getInstallId } = await import('../src/heartbeat/payload.js');
const hb = await import('../src/collector/heartbeat.js');

/** Spec decryption: RSA-OAEP-SHA256 -> AES key; AES-256-GCM, tag at the end. */
function decrypt(p: { encrypted_key: string; encrypted_data: string; nonce: string }): any {
  const key = crypto.privateDecrypt(
    { key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(p.encrypted_key, 'base64'),
  );
  assert.equal(key.length, 32, 'AES-256 key');
  const nonce = Buffer.from(p.nonce, 'base64');
  assert.equal(nonce.length, 12, '12-byte GCM nonce');
  const data = Buffer.from(p.encrypted_data, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  d.setAuthTag(data.subarray(-16));
  return JSON.parse(Buffer.concat([d.update(data.subarray(0, -16)), d.final()]).toString('utf8'));
}

// --- mock server ---
const devices = new Map<string, any>();
const log: Array<{ path: string; body: any }> = [];
const server = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const send = (code: number, json: unknown) =>
      res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(json));
    let body: any;
    try {
      const env = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      assert.deepEqual(Object.keys(env).sort(), ['encrypted_data', 'encrypted_key', 'nonce']);
      body = decrypt(env);
    } catch {
      return send(400, { error: 'decryption failed' });
    }
    log.push({ path: req.url ?? '', body });
    if (req.url === '/api/v1/devices/register') {
      devices.set(body.device_code, body);
      return send(201, { device_id: devices.size, heartbeat_interval: 30 });
    }
    if (req.url === '/api/v1/heartbeat') {
      if (!devices.has(body.device_code)) return send(404, { error: 'device not found' });
      return send(200, { ack: true, server_time: Math.floor(Date.now() / 1000) });
    }
    send(404, { error: 'not found' });
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

// 1. Envelope round-trips; tampering is rejected by GCM.
const env = seal({ a: 1 }, getServerKey()!);
assert.deepEqual(decrypt(env), { a: 1 });
const bad = Buffer.from(env.encrypted_data, 'base64');
bad[0] ^= 1;
assert.throws(() => decrypt({ ...env, encrypted_data: bad.toString('base64') }));

// 2. First cycle: register, then heartbeat, with spec field names.
setConfig('heartbeat_interval', '60');
setConfig(
  'heartbeat_notify',
  JSON.stringify({ offline: true, fault: true, contacts: { email: 'ops@example.com', webhookUrl: '' } }),
);
let r = await hb.sendTestHeartbeat(base);
assert.equal(r.ok, true, `first cycle ok (${r.error})`);
assert.deepEqual(log.map((l) => l.path), ['/api/v1/devices/register', '/api/v1/heartbeat']);
const reg = log[0].body;
assert.equal(reg.device_code, getInstallId());
assert.match(reg.device_code, /^[0-9a-f-]{36}$/);
assert.equal(reg.notify_on_offline, true);
assert.equal(reg.notify_on_fault, true);
assert.deepEqual(reg.notify_methods, ['email']);
assert.equal(reg.email_address, 'ops@example.com');
assert.equal(reg.webhook_url, undefined, 'blank webhook not sent');
const beat = log[1].body;
assert.equal(beat.device_code, reg.device_code);
assert.ok(Math.abs(beat.timestamp - Date.now() / 1000) < 5, 'timestamp in Unix seconds');
assert.equal(beat.status, 'ok', 'fault reporting on -> status sent');
assert.equal(hb.effectiveIntervalS(), 30, 'server suggestion caps the 60 s setting');

// 3. Unchanged details: heartbeat only, no re-register.
log.length = 0;
r = await hb.sendTestHeartbeat(base);
assert.deepEqual(log.map((l) => l.path), ['/api/v1/heartbeat']);

// 4. Fault reporting off -> no status field.
setConfig('heartbeat_notify', JSON.stringify({ offline: true, fault: false, contacts: {} }));
log.length = 0;
await hb.sendTestHeartbeat(base);
assert.equal(log.at(-1)!.body.status, undefined);
assert.equal(log[0].path, '/api/v1/devices/register', 'notify change re-registers');

// 5. Server forgot us (404) -> next cycle registers again.
devices.clear();
log.length = 0;
r = await hb.sendTestHeartbeat(base);
assert.equal(r.status, 404);
assert.equal(hb.getHeartbeatStatus().registered, false);
log.length = 0;
r = await hb.sendTestHeartbeat(base);
assert.equal(r.ok, true);
assert.deepEqual(log.map((l) => l.path), ['/api/v1/devices/register', '/api/v1/heartbeat']);

// 6. URL policy: https only, plus loopback http for local testing.
assert.equal(hb.isAllowedHeartbeatUrl('https://hb.example.com:8443'), true);
assert.equal(hb.isAllowedHeartbeatUrl('http://hb.example.com'), false);

console.log('heartbeat client: all checks passed');
// Drop fetch's keep-alive sockets before exiting; process.exit() while they are
// still closing trips a libuv assertion on Windows.
server.closeAllConnections();
await new Promise<void>((r) => server.close(() => r()));
(await import('../src/db/connection.js')).closeDb();
rmSync(tmp, { recursive: true, force: true });
process.exitCode = 0;
