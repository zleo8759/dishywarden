// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import net from 'node:net';
import tls from 'node:tls';
import WebSocket, { type ClientOptions } from 'ws';
import { withDishState } from '../dish/state.js';
import type { DishStatus } from './client.js';
import { pinnedIdentityCheck, tlsExtras } from './agent-transport.js';

/**
 * Live samples from a site paired through the relay (remote-access design §7):
 * one WebSocket per agent group, subscribed to the site's `metric` pushes for
 * the remote group. While it delivers, the status provider takes the newest
 * push instead of asking GET /api/status every second, which is the bulk of
 * the relay traffic. When it is down or quiet the provider polls over HTTP as
 * before, and this reconnects in the background (2 s doubling to 60 s).
 *
 * A connection nobody has asked for in 2 minutes (the group was deactivated)
 * is closed.
 */

export interface LiveTarget {
  /** Local device group id. */
  groupId: string;
  url: string;
  key?: string;
  pin?: string;
  /** The site's id of the group whose pushes to take. */
  remoteId: string;
}

interface Live {
  sig: string;
  target: LiveTarget;
  ws: WebSocket | null;
  open: boolean;
  latest: { s: DishStatus; at: number } | null;
  retryMs: number;
  timer: NodeJS.Timeout | null;
  lastUse: number;
  lastError: string | null;
}

const lives = new Map<string, Live>();
const IDLE_MS = 120_000;
const RETRY_MIN_MS = 2_000;
const RETRY_MAX_MS = 60_000;
let sweeper: NodeJS.Timeout | null = null;

function signature(t: LiveTarget): string {
  return [t.url, t.pin ?? '', t.key ?? '', t.remoteId].join('\n');
}

export function wsUrlOf(base: string): string {
  const u = new URL(base);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = '/ws';
  u.search = '';
  return u.toString();
}

function connect(l: Live): void {
  l.timer = null;
  const t = l.target;
  let ws: WebSocket;
  try {
    ws = new WebSocket(wsUrlOf(t.url), {
      headers: t.key ? { Authorization: `Bearer ${t.key}` } : {},
      // Our own TLS connect: ws's typing of checkServerIdentity (a boolean)
      // is not what tls.connect takes (an Error to refuse).
      createConnection: ((opts: tls.ConnectionOptions) =>
        tls.connect({
          ...opts,
          path: undefined,
          servername: opts.servername || (net.isIP(opts.host ?? '') ? undefined : opts.host),
          checkServerIdentity: pinnedIdentityCheck(t.pin),
          ...tlsExtras(),
        })) as unknown as ClientOptions['createConnection'],
      handshakeTimeout: 15_000,
      maxPayload: 8 * 1024 * 1024,
      perMessageDeflate: false,
    });
  } catch (e) {
    l.lastError = (e as Error).message;
    schedule(l);
    return;
  }
  l.ws = ws;
  ws.on('open', () => {
    l.open = true;
    l.retryMs = RETRY_MIN_MS;
    l.lastError = null;
  });
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    let m: { type?: string; groupId?: string; data?: DishStatus };
    try {
      m = JSON.parse(String(data));
    } catch {
      return;
    }
    if (m.type === 'metric' && m.groupId === t.remoteId && m.data && Number.isFinite(m.data.ts))
      l.latest = { s: withDishState(m.data), at: Date.now() };
  });
  ws.on('unexpected-response', (_req, res) => {
    l.lastError = `HTTP ${res.statusCode}`;
  });
  ws.on('error', (e) => {
    l.lastError = e.message;
  });
  ws.on('close', (code) => {
    if (l.ws !== ws) return;
    l.ws = null;
    l.open = false;
    if (code === 4401) l.lastError = 'credentials no longer accepted (4401)';
    if (lives.get(t.groupId) === l) schedule(l);
  });
}

function schedule(l: Live): void {
  if (l.timer || Date.now() - l.lastUse > IDLE_MS) {
    if (!l.timer) drop(l);
    return;
  }
  l.timer = setTimeout(() => connect(l), l.retryMs);
  l.timer.unref();
  l.retryMs = Math.min(l.retryMs * 2, RETRY_MAX_MS);
}

function drop(l: Live): void {
  if (l.timer) clearTimeout(l.timer);
  l.timer = null;
  const ws = l.ws;
  l.ws = null;
  l.open = false;
  ws?.terminate();
  if (lives.get(l.target.groupId) === l) lives.delete(l.target.groupId);
}

function sweep(): void {
  const now = Date.now();
  for (const l of [...lives.values()]) if (now - l.lastUse > IDLE_MS) drop(l);
  if (!lives.size && sweeper) {
    clearInterval(sweeper);
    sweeper = null;
  }
}

/**
 * The newest pushed sample for this group if it is at most `maxAgeMs` old,
 * else null (poll instead). Opens or re-opens the subscription as needed.
 */
export function liveStatus(target: LiveTarget, maxAgeMs: number): DishStatus | null {
  const sig = signature(target);
  let l = lives.get(target.groupId);
  if (l && l.sig !== sig) {
    drop(l);
    l = undefined;
  }
  if (!l) {
    l = {
      sig,
      target,
      ws: null,
      open: false,
      latest: null,
      retryMs: RETRY_MIN_MS,
      timer: null,
      lastUse: Date.now(),
      lastError: null,
    };
    lives.set(target.groupId, l);
    connect(l);
    if (!sweeper) {
      sweeper = setInterval(sweep, 30_000);
      sweeper.unref();
    }
  }
  l.lastUse = Date.now();
  return l.latest && Date.now() - l.latest.at <= maxAgeMs ? l.latest.s : null;
}

/** For the status page: is the subscription up, and why not. */
export function liveState(groupId: string): { open: boolean; lastError: string | null } | null {
  const l = lives.get(groupId);
  return l ? { open: l.open, lastError: l.lastError } : null;
}

/** Close one group's subscription (deactivated, deleted, re-paired). */
export function closeLive(groupId: string): void {
  const l = lives.get(groupId);
  if (l) drop(l);
}

export function closeAllLive(): void {
  for (const l of [...lives.values()]) drop(l);
}
