// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The API token replaced on schedule: when, and who stays connected.

const dir = mkdtempSync(join(tmpdir(), 'token-rotation-'));
process.env.HOME = process.env.USERPROFILE = dir;
process.env.DB_PATH = join(dir, 'test.db');

const Fastify = (await import('fastify')).default;
const { installAccessControl } = await import('./access.js');
const { registerRoutes } = await import('../api/routes.js');
const { closeDb } = await import('../db/connection.js');
const dao = await import('../db/dao.js');
const { consoleHolds, CONSOLE_IDLE_MS } = await import('./consoles.js');
const { nextRotation, rotateDays, rotateIfDue } = await import('./token-rotation.js');
const { stopRelay } = await import('../relay/index.js');

const DAY = 86_400_000;
const app = Fastify();
installAccessControl(app);
await registerRoutes(app);
await app.ready();
dao.setRemoteLogin(true);

after(async () => {
  await app.close();
  stopRelay();
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const put = async (payload: object, remoteAddress = '127.0.0.1') =>
  app.inject({ method: 'PUT', url: '/api/agent/access', remoteAddress, payload });
const post = async (url: string, payload: object) =>
  app.inject({ method: 'POST', url, remoteAddress: '192.168.1.20', payload });
const read = async (headers: Record<string, string>, remoteAddress = '192.168.1.20') =>
  (await app.inject({ url: '/api/devices', remoteAddress, headers })).statusCode;

test('every 7 days unless set; a token from before counts from now', async () => {
  const now = Date.now();
  dao.setConfig('agent_token', 'sl1.before-this-existed');
  assert.equal(rotateDays(), 7);
  assert.equal(nextRotation(now), now + 7 * DAY);
  assert.equal(await rotateIfDue(now + 7 * DAY - 1), false);
  assert.equal(dao.getAgentToken(), 'sl1.before-this-existed');
  assert.equal(await rotateIfDue(now + 7 * DAY), true);
  assert.match(dao.getAgentToken()!, /^sl1\./);
  assert.notEqual(dao.getAgentToken(), 'sl1.before-this-existed');
  assert.equal(nextRotation(now + 7 * DAY), now + 14 * DAY);
  // The clock was set back: no token that waits for a far-off date.
  assert.equal(nextRotation(now), now + 7 * DAY);
});

test('the period is set at this computer and starts anew; 0 switches it off', async () => {
  assert.equal((await put({ rotateDays: 1 }, '192.168.1.20')).statusCode, 403);
  const token = dao.getAgentToken();
  dao.setConfig('agent_token_since', String(Date.now() - 6 * DAY));
  const one = (await put({ rotateDays: 1 })).json().data;
  assert.equal(one.rotateDays, 1);
  assert.ok(one.nextRotateAt > Date.now() + DAY - 60_000);
  assert.equal(await rotateIfDue(), false, 'a shorter period does not replace it at once');
  for (const bad of [-1, 1.5, 366, '7', null])
    assert.equal((await put({ rotateDays: bad })).json().data.rotateDays, 1);
  const off = (await put({ rotateDays: 0 })).json().data;
  assert.deepEqual([off.rotateDays, off.nextRotateAt], [0, null]);
  assert.equal(await rotateIfDue(Date.now() + 999 * DAY), false);
  assert.equal(dao.getAgentToken(), token);
  await put({ rotateDays: 7 });
});

test('clients stay signed in, the old token signs nobody in; by hand all are out', async () => {
  const old = dao.getAgentToken()!;
  const login = await post('/api/auth/login', { token: old, remember: true });
  const cookie = { cookie: String(login.headers['set-cookie']).split(';')[0] };
  const key = (await post('/api/remote/pair', { token: old, clientName: 'Office' })).json().data;
  const bearer = { authorization: `Bearer ${key.token}` };
  const lanConsole = { 'x-agent-token': old };
  const all = async () => [await read(cookie), await read(bearer), await read(lanConsole)];
  assert.deepEqual(await all(), [200, 200, 200]);

  assert.equal(await rotateIfDue(Date.now() + 8 * DAY), true);
  dao.setConfig('agent_token_since', String(Date.now()));
  assert.deepEqual(await all(), [200, 200, 200]);
  assert.equal(await read(lanConsole, '192.168.1.99'), 401, 'only where it was used before');
  assert.equal((await post('/api/auth/login', { token: old })).json().error, 'auth.invalidToken');
  assert.equal(
    (await post('/api/remote/pair', { token: old, clientName: 'X' })).json().error,
    'auth.invalidToken',
  );
  assert.equal(await read({ 'x-agent-token': dao.getAgentToken()! }, '192.168.1.99'), 200);

  await put({ regenerate: true });
  assert.deepEqual(await all(), [401, 401, 401]);
});

test('a console that stays away for 30 days needs the new token', async () => {
  const token = dao.getAgentToken()!;
  assert.equal(await read({ 'x-agent-token': token }, '192.168.1.30'), 200);
  assert.equal(consoleHolds(token, '192.168.1.30', Date.now() + CONSOLE_IDLE_MS - 60_000), true);
  assert.equal(consoleHolds(token, '::ffff:192.168.1.30', Date.now()), true);
  assert.equal(consoleHolds(token, '192.168.1.30', Date.now() + 3 * CONSOLE_IDLE_MS), false);
});
