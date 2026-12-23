// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// PUT /api/agent/access: the switches for remote login and agent mode, and the
// token they share. The cloud server is a local stand-in without the relay (404).

const dir = mkdtempSync(join(tmpdir(), 'agent-access-'));
process.env.HOME = dir;
process.env.DB_PATH = join(dir, 'test.db');

const cloud = createServer((_req, res) => {
  res.writeHead(404).end();
});
await new Promise<void>((r) => cloud.listen(0, '127.0.0.1', r));

const Fastify = (await import('fastify')).default;
const { installAccessControl } = await import('../auth/access.js');
const { registerRoutes } = await import('./routes.js');
const { closeDb } = await import('../db/connection.js');
const dao = await import('../db/dao.js');
const { relayEnabled, stopRelay } = await import('../relay/index.js');

after(() => {
  stopRelay();
  cloud.close();
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

test('switching on makes the token; off keeps it; a new one signs everyone out', async () => {
  dao.setConfig('heartbeat_url', `http://127.0.0.1:${(cloud.address() as { port: number }).port}`);
  const app = Fastify();
  installAccessControl(app);
  await registerRoutes(app);
  await app.ready();
  const put = async (payload: object, remoteAddress = '127.0.0.1') =>
    app.inject({ method: 'PUT', url: '/api/agent/access', remoteAddress, payload });

  assert.equal((await put({ remote: true }, '192.168.1.20')).statusCode, 403);
  const on = (await put({ remote: true })).json().data;
  assert.equal(on.remote, true);
  assert.equal(on.mode, false, 'the LAN stays open');
  assert.match(on.token, /^sl1\./);
  assert.equal(relayEnabled(), true, 'the cloud way in goes with it');

  // Another DishyWarden pairs, from the LAN.
  const pair = async (token: string) =>
    app.inject({
      method: 'POST',
      url: '/api/remote/pair',
      remoteAddress: '192.168.1.20',
      payload: { token, clientName: 'Office', scopes: ['read'] },
    });
  const key = (await pair(on.token)).json().data.token;
  const paired = () => dao.listAuthApiKeys().filter((k) => !k.revoked_at).length;
  assert.ok(key);
  assert.equal(paired(), 1);

  const off = (await put({ remote: false })).json().data;
  assert.deepEqual([off.remote, off.token], [false, on.token]);
  assert.equal(relayEnabled(), false);
  assert.equal(paired(), 1, 'paired clients survive an off and on');

  // Agent mode alone uses the same token and leaves remote login off.
  const agent = (await put({ mode: true })).json().data;
  assert.deepEqual(agent, { mode: true, remote: false, token: on.token });

  const fresh = (await put({ regenerate: true })).json().data;
  assert.notEqual(fresh.token, on.token);
  assert.deepEqual([fresh.mode, fresh.remote], [true, false], 'the switches stay');
  assert.equal(paired(), 0, 'clients of the old token are signed out');
  assert.equal((await pair(on.token)).json().error, 'auth.invalidToken');
  await app.close();
});
