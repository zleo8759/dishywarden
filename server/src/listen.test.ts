// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'listen-'));
process.env.HOME = process.env.USERPROFILE = dir;
process.env.HOST = 'localhost';
const { paths } = await import('./paths.js');
const { appConfig } = await import('./config/index.js');
const { bindAddress, lanEnabled, lanUrls, manageListener, setLanEnabled, withHost } =
  await import('./listen.js');

mkdirSync(paths.root, { recursive: true });
const server = http.createServer((_req, res) => res.end('ok'));
await new Promise<void>((r) => server.listen(0, bindAddress(appConfig.host), r));
const port = (server.address() as net.AddressInfo).port;
await manageListener(server);
after(() => {
  server.close();
  server.closeAllConnections();
  rmSync(dir, { recursive: true, force: true });
});

const bound = () => (server.address() as net.AddressInfo).address;
const get = (host: string) =>
  new Promise<string>((resolve) => {
    http
      .get({ host, port, agent: false }, (res) => resolve(String(res.resume().statusCode)))
      .on('error', (e) => resolve((e as NodeJS.ErrnoException).code ?? 'error'));
  });
const own = Object.values(networkInterfaces())
  .flat()
  .find((a) => a && a.family === 'IPv4' && !a.internal)?.address;

test('only the HOST line of config.env changes', () => {
  assert.equal(withHost('', 'localhost'), 'HOST=localhost\n');
  assert.equal(withHost('PORT=1', '0.0.0.0'), 'PORT=1\nHOST=0.0.0.0\n');
  assert.equal(
    withHost('# HOST=x\r\nSSH_HOST=a\r\nHOST = localhost # c\r\nDISH_HOST=b\r\n', '0.0.0.0'),
    '# HOST=x\r\nSSH_HOST=a\r\nHOST=0.0.0.0\r\nDISH_HOST=b\r\n',
  );
});

test('the switch moves the listener, both ways, and is saved', async () => {
  writeFileSync(paths.envFile, 'SSH_PASSWORD=secret\nHOST=localhost\n');
  assert.equal(lanEnabled(), false);
  assert.deepEqual(lanUrls(), []);
  await setLanEnabled(true);
  assert.equal(bound(), '0.0.0.0');
  assert.equal(appConfig.host, '0.0.0.0');
  assert.equal(readFileSync(paths.envFile, 'utf8'), 'SSH_PASSWORD=secret\nHOST=0.0.0.0\n');
  if (process.platform !== 'win32') assert.equal(statSync(paths.envFile).mode & 0o777, 0o600);
  assert.equal(await get('127.0.0.1'), '200');
  if (own) assert.equal(await get(own), '200');

  // A connection from the network ends with the switch, one from here does not.
  const open = async (host: string) => {
    const s = net.connect(port, host);
    s.on('error', () => {});
    await new Promise((r) => s.once('connect', r));
    s.write('GET / HTTP/1.1\r\nHost: x\r\n'); // unfinished: a request under way
    await new Promise((r) => setTimeout(r, 50));
    return s;
  };
  const here = await open('127.0.0.1');
  const there = own ? await open(own) : null;
  const ended = there && new Promise((r) => there.once('close', r));
  await setLanEnabled(false);
  await ended;
  assert.equal(here.destroyed, false);
  const answer = new Promise((r) => here.once('data', (d) => r(String(d).slice(0, 15))));
  here.write('\r\n');
  assert.equal(await answer, 'HTTP/1.1 200 OK');
  here.destroy();

  assert.equal(bound(), '127.0.0.1');
  assert.match(readFileSync(paths.envFile, 'utf8'), /^HOST=localhost$/m);
  assert.equal(await get('127.0.0.1'), '200');
  if (own) assert.equal(await get(own), 'ECONNREFUSED');
});

test('quick on and off ends in the last state', async () => {
  await Promise.all([setLanEnabled(true), setLanEnabled(false), setLanEnabled(true)]);
  assert.equal(bound(), '0.0.0.0');
  await setLanEnabled(false);
  assert.equal(bound(), '127.0.0.1');
});

test('nothing changes when the setting cannot be saved', async () => {
  rmSync(paths.envFile, { force: true });
  mkdirSync(paths.envFile); // a folder in its place
  await assert.rejects(setLanEnabled(true));
  assert.equal(lanEnabled(), false);
  assert.equal(await get('127.0.0.1'), '200');
  rmSync(paths.envFile, { recursive: true });
});

test('nothing changes when the port is taken on another address', { skip: !own }, async () => {
  const other = net.createServer();
  await new Promise<void>((r) => other.listen(port, own, r));
  await assert.rejects(setLanEnabled(true), { code: 'EADDRINUSE' });
  assert.equal(lanEnabled(), false);
  assert.equal(bound(), '127.0.0.1');
  assert.equal(await get('127.0.0.1'), '200');
  assert.match(readFileSync(paths.envFile, 'utf8'), /^HOST=localhost$/m);
  await new Promise((r) => other.close(r));
});
