// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import net from 'node:net';
import { networkInterfaces } from 'node:os';
import { hasLocalNetworks } from './auth/local-networks.js';
import { isLoopbackIp, zoneOf } from './auth/zone.js';
import { appConfig } from './config/index.js';
import { paths, restrictToOwner } from './paths.js';
import { relayMetaOf } from './relay/ingress.js';

/**
 * Where the web server listens, and the "sign-in from the local network" switch
 * that changes it while running: HOST is 0.0.0.0 when on, localhost when off,
 * kept in config.env so that it holds after a restart.
 */

export const LAN_HOST = '0.0.0.0';
export const LOCAL_HOST = 'localhost';

let server: Server | null = null;
let port = 0;
const sockets = new Set<net.Socket>();

function isLoopbackHost(host: string): boolean {
  return host.toLowerCase() === LOCAL_HOST || isLoopbackIp(host);
}

/** The address to bind for a HOST value. */
export function bindAddress(host: string): string {
  return host.toLowerCase() === LOCAL_HOST ? '127.0.0.1' : host;
}

/** Can other devices on the network reach this server directly? */
export function lanEnabled(): boolean {
  return !isLoopbackHost(appConfig.host);
}

/** Take over a server that is listening on bindAddress(appConfig.host). */
export async function manageListener(httpServer: Server): Promise<void> {
  server = httpServer;
  port = (httpServer.address() as net.AddressInfo).port;
  httpServer.on('connection', (socket: net.Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  // "localhost" is ::1 for some programs. This listener stays when the switch
  // moves the other one. Not where there is no IPv6, or HOST names one address.
  if (![LOCAL_HOST, LAN_HOST].includes(appConfig.host.toLowerCase())) return;
  const v6 = net.createServer({ allowHalfOpen: true, noDelay: true }, (socket) =>
    httpServer.emit('connection', socket),
  );
  await new Promise<void>((done) => {
    v6.once('error', () => done());
    v6.listen({ port, host: '::1' }, done);
  });
  v6.unref();
}

function listenOnce(host: string): Promise<void> {
  const s = server!;
  return new Promise((resolve, reject) => {
    const ok = () => {
      s.off('error', failed);
      resolve();
    };
    const failed = (e: Error) => {
      s.off('listening', ok);
      reject(e);
    };
    s.once('listening', ok);
    s.once('error', failed);
    s.listen({ port, host });
  });
}

/** The port was in use a moment ago — by us: give the system time to free it. */
async function listen(host: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      return await listenOnce(host);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE' || i === 4) throw e;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

/** Move the listener. Requests under way (the one that asked for this) go on. */
async function rebind(from: string, to: string): Promise<void> {
  if (!server || bindAddress(from) === bindAddress(to)) return;
  server.close();
  try {
    await listen(bindAddress(to));
  } catch (e) {
    await listen(bindAddress(from));
    throw e;
  }
  // Closing a listener leaves its connections open: end those from elsewhere.
  if (isLoopbackHost(to)) {
    for (const s of sockets) {
      if (!relayMetaOf(s) && !isLoopbackIp(s.remoteAddress)) s.destroy();
    }
  }
}

/** Set HOST in the text of a config.env; everything else stays as it is. */
export function withHost(text: string, host: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const line = /^[ \t]*(?:export[ \t]+)?HOST[ \t]*[=:][^\r\n]*/gm;
  if (line.test(text)) return text.replace(line, `HOST=${host}`);
  return text + (text && !text.endsWith('\n') ? eol : '') + `HOST=${host}${eol}`;
}

function saveHost(host: string): void {
  const file = paths.envFile;
  const tmp = `${file}.tmp`;
  // The file can hold passwords: the owner's alone from the first byte.
  try {
    const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    writeFileSync(tmp, withHost(text, host), { mode: 0o600 });
    restrictToOwner(tmp, 0o600);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  // Read by appConfig.host, and inherited by the process an update starts.
  process.env.HOST = host;
}

let last: Promise<unknown> = Promise.resolve();

/** Turn the switch. Rejects, with everything as before, when it cannot be done. */
export function setLanEnabled(on: boolean): Promise<void> {
  const run = async () => {
    if (on === lanEnabled()) return;
    // In a container with a published port, listening on loopback would shut out
    // everyone, the host included.
    if (hasLocalNetworks()) throw new Error('fixed by LOCAL_NETWORKS');
    const from = appConfig.host;
    const to = on ? LAN_HOST : LOCAL_HOST;
    saveHost(to);
    try {
      await rebind(from, to);
    } catch (e) {
      saveHost(from);
      throw e;
    }
  };
  const result = last.then(run);
  last = result.catch(() => {});
  return result;
}

/** Network cards of virtual machines and containers: no other device is there. */
const VIRTUAL = /^(docker|br-|veth|virbr|vmnet|vboxnet|cni|flannel)|vEthernet|VMware|VirtualBox/i;

/** Addresses to open from another device on the network; none while off. */
export function lanUrls(): string[] {
  if (!lanEnabled()) return [];
  const p = port || appConfig.port;
  const host = appConfig.host;
  if (host !== LAN_HOST && host !== '::')
    return [`http://${net.isIPv6(host) ? `[${host}]` : host}:${p}/`];
  return Object.entries(networkInterfaces())
    .filter(([name]) => !VIRTUAL.test(name))
    .flatMap(([, list]) => list ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))
    .filter((a) => zoneOf(a.address) === 'lan')
    .map((a) => `http://${a.address}:${p}/`);
}
