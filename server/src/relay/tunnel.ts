// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import WebSocket from 'ws';
import { FRAME, MAX_FRAME, decodeFrame, encodeFrame, handshakeMessage } from './frames.js';
import { StreamMux, type TunnelStream } from './mux.js';
import { sign, type Identity } from './identity.js';

/**
 * The tunnel to the cloud relay (remote-access design §6.4): one WebSocket,
 * logged in with the identity key, carrying every visitor's connection as a
 * stream. Reconnects on its own with exponential backoff (1 s to 60 s, with
 * jitter) until stopped.
 */

export type TunnelState = 'idle' | 'connecting' | 'online' | 'retrying';

export interface TunnelStatus {
  state: TunnelState;
  /** The alias the relay confirmed on the last login. */
  alias: string | null;
  since: number | null;
  lastError: string | null;
  /** When the next attempt is due, while retrying. */
  retryAt: number | null;
  streams: number;
}

export interface TunnelOptions {
  /** wss://host/api/v1/relay/connect */
  url: string;
  identity: () => Identity;
  onStream: (s: TunnelStream) => void;
  /** Called when the relay refuses our key: registration is needed. */
  onUnknownIdentity?: () => void;
  onState?: (s: TunnelStatus) => void;
  /** A JSON message from the relay after login (usage, quota). */
  onNotice?: (msg: Record<string, unknown>) => void;
  pingMs?: number;
  /** Pings in a row without a PONG before the tunnel is given up. */
  maxMissedPings?: number;
  minBackoffMs?: number;
  maxBackoffMs?: number;
  handshakeTimeoutMs?: number;
}

export class Tunnel {
  private ws: WebSocket | null = null;
  private mux: StreamMux | null = null;
  private stopped = true;
  private attempt = 0;
  private retryTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private missed = 0;
  private status: TunnelStatus = {
    state: 'idle',
    alias: null,
    since: null,
    lastError: null,
    retryAt: null,
    streams: 0,
  };

  constructor(private readonly opts: TunnelOptions) {}

  getStatus(): TunnelStatus {
    return { ...this.status, streams: this.mux?.size ?? 0 };
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.attempt = 0;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.teardown();
    this.set({ state: 'idle', since: null, retryAt: null });
  }

  /** Drop the current connection and connect again at once (after a new registration). */
  restart(): void {
    this.stop();
    this.start();
  }

  private set(patch: Partial<TunnelStatus>): void {
    this.status = { ...this.status, ...patch };
    this.opts.onState?.(this.getStatus());
  }

  private teardown(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    this.mux?.closeAll();
    this.mux = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.removeAllListeners();
      ws.on('error', () => {});
      try {
        ws.terminate();
      } catch {
        /* already gone */
      }
    }
  }

  private fail(reason: string): void {
    if (this.stopped || this.retryTimer) return;
    this.teardown();
    const min = this.opts.minBackoffMs ?? 1000;
    const max = this.opts.maxBackoffMs ?? 60_000;
    const base = Math.min(max, min * 2 ** Math.min(this.attempt, 16));
    // Full jitter on the upper half: many sites behind one outage do not all
    // come back in the same second.
    const delay = Math.round(base / 2 + Math.random() * (base / 2));
    this.attempt++;
    this.set({ state: 'retrying', lastError: reason, retryAt: Date.now() + delay, since: null });
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
    this.retryTimer.unref?.();
  }

  private connect(): void {
    if (this.stopped) return;
    this.set({ state: 'connecting', retryAt: null });
    let id: Identity;
    try {
      id = this.opts.identity();
    } catch (e) {
      this.fail(`identity: ${(e as Error).message}`);
      return;
    }
    const ws = new WebSocket(this.opts.url, {
      maxPayload: MAX_FRAME,
      handshakeTimeout: this.opts.handshakeTimeoutMs ?? 15_000,
      perMessageDeflate: false,
    });
    this.ws = ws;
    let phase: 'challenge' | 'ready' | 'open' = 'challenge';
    const loginTimer = setTimeout(
      () => this.fail('login timed out'),
      this.opts.handshakeTimeoutMs ?? 15_000,
    );
    loginTimer.unref?.();

    ws.on('message', (data: Buffer, isBinary: boolean) => {
      if (phase !== 'open') {
        if (isBinary) return this.fail('unexpected binary frame during login');
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
        } catch {
          return this.fail('bad login message');
        }
        if (msg.type === 'error') {
          clearTimeout(loginTimer);
          if (msg.error === 'unknown_identity') this.opts.onUnknownIdentity?.();
          return this.fail(`relay: ${String(msg.error ?? 'refused').slice(0, 80)}`);
        }
        if (
          phase === 'challenge' &&
          msg.type === 'challenge' &&
          typeof msg.challenge === 'string'
        ) {
          phase = 'ready';
          ws.send(
            JSON.stringify({
              type: 'auth',
              version: 1,
              identity_pubkey: id.publicKey,
              sig: sign(id, handshakeMessage(msg.challenge, id.publicKey)),
            }),
          );
          return;
        }
        if (phase === 'ready' && msg.type === 'ready') {
          clearTimeout(loginTimer);
          phase = 'open';
          this.attempt = 0;
          this.mux = new StreamMux((f) => this.sendFrame(f), this.opts.onStream);
          this.startPings();
          this.set({
            state: 'online',
            alias: typeof msg.alias === 'string' ? msg.alias : null,
            since: Date.now(),
            lastError: null,
          });
          return;
        }
        return this.fail('unexpected login message');
      }
      if (!isBinary) {
        // Notices from the relay (monthly usage, quota). Never fatal.
        try {
          const msg = JSON.parse(data.toString('utf8')) as unknown;
          if (msg && typeof msg === 'object') this.opts.onNotice?.(msg as Record<string, unknown>);
        } catch {
          /* not for us */
        }
        return;
      }
      const f = decodeFrame(data);
      if (!f) return this.fail('malformed frame');
      if (f.type === FRAME.PING) return this.sendFrame(encodeFrame(FRAME.PONG, 0, f.payload));
      if (f.type === FRAME.PONG) {
        this.missed = 0;
        return;
      }
      this.mux?.handle(f);
    });
    ws.on('close', (code, reason) => {
      clearTimeout(loginTimer);
      this.fail(`closed (${code}${reason.length ? ` ${reason.toString().slice(0, 60)}` : ''})`);
    });
    ws.on('error', (e) => {
      clearTimeout(loginTimer);
      this.fail(e.message.slice(0, 120));
    });
  }

  private sendFrame(f: Buffer): void {
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(f, { binary: true });
  }

  private startPings(): void {
    this.missed = 0;
    const every = this.opts.pingMs ?? 25_000;
    const maxMissed = this.opts.maxMissedPings ?? 3;
    this.pingTimer = setInterval(() => {
      if (this.missed >= maxMissed) return this.fail('relay stopped answering');
      this.missed++;
      this.sendFrame(encodeFrame(FRAME.PING, 0));
    }, every);
    this.pingTimer.unref?.();
  }
}
