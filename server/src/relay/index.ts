// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import type { Server } from 'node:http';
import { getConfig, heartbeatUrl, setConfig } from '../db/dao.js';
import { certState, secureContextFor, type CertState } from './certs.js';
import { identity, register, savedRegistration, type Registration } from './identity.js';
import { acceptTls, answerAcme } from './ingress.js';
import { Tunnel, type TunnelStatus } from './tunnel.js';
import type { TunnelStream } from './mux.js';

/**
 * Remote access through the cloud relay (remote-access design §6): switched on
 * and off on this computer only. While on, the site keeps a tunnel open to the
 * relay and answers on its relay hostname, https://<alias>.relay.<cloud>.
 */

const CONNECT_PATH = '/api/v1/relay/connect';
/** After a failed registration, try again after this long (doubling, capped). */
const REGISTER_RETRY_MIN_MS = 60_000;
const REGISTER_RETRY_MAX_MS = 30 * 60_000;

let server: Server | null = null;
let tunnel: Tunnel | null = null;
let registerTimer: NodeJS.Timeout | null = null;
let registerAttempt = 0;
let registering: Promise<unknown> | null = null;
let registerError: { error: string; detail: string | null; ts: number } | null = null;

export function relayEnabled(): boolean {
  return getConfig('relay_enabled') === '1';
}

/** wss://<cloud server>/api/v1/relay/connect; RELAY_URL replaces it (tests, a test relay). */
export function relayUrl(): string {
  const override = (process.env.RELAY_URL || '').trim();
  if (override) return override;
  const base = heartbeatUrl().replace(/\/+$/, '');
  return base.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:') + CONNECT_PATH;
}

/** The registration of the current identity key, if any. */
function registration(): Registration | null {
  try {
    return savedRegistration(identity().publicKey);
  } catch {
    return null;
  }
}

/** The relay hostname this site answers to right now: only while remote access
 *  through the relay is on and registered. The Host check lets this name in for
 *  connections that came through the relay, and for those only. */
export function relayHostname(): string | null {
  if (!relayEnabled()) return null;
  return registration()?.hostname ?? null;
}

function onStream(s: TunnelStream): void {
  if (s.info.kind === 'acme-http') return answerAcme(s);
  const host = relayHostname();
  if (!server || !host) return void s.destroy();
  acceptTls(s, server, host, secureContextFor(host));
}

function scheduleRegister(): void {
  if (registerTimer || !relayEnabled()) return;
  const delay = Math.min(REGISTER_RETRY_MAX_MS, REGISTER_RETRY_MIN_MS * 2 ** registerAttempt);
  registerAttempt++;
  registerTimer = setTimeout(() => {
    registerTimer = null;
    void ensureRegisteredAndConnect();
  }, delay);
  registerTimer.unref?.();
}

/** Register when needed, then (re)open the tunnel. */
async function ensureRegisteredAndConnect(rotate = false): Promise<void> {
  if (!relayEnabled()) return;
  if (registering) {
    await registering;
    return;
  }
  const run = (async () => {
    if (rotate || !registration()) {
      const r = await register(rotate);
      if (!r.ok) {
        registerError = { error: r.error, detail: r.detail ?? null, ts: Date.now() };
        scheduleRegister();
        return;
      }
      registerError = null;
      registerAttempt = 0;
      tunnel?.restart();
    }
    if (!relayEnabled()) return;
    tunnel ??= new Tunnel({
      url: relayUrl(),
      identity: () => identity(),
      onStream,
      // The relay does not know our key (alias removed, or registered from
      // elsewhere since): register again and reconnect.
      onUnknownIdentity: () => {
        setConfig('relay_registration', 'null');
        tunnel?.stop();
        scheduleRegister();
      },
    });
    tunnel.start();
  })();
  registering = run;
  try {
    await run;
  } finally {
    registering = null;
  }
}

/** Start at boot (after the HTTP server listens). Does nothing while switched off. */
export function startRelay(httpServer: Server): void {
  server = httpServer;
  if (relayEnabled()) void ensureRegisteredAndConnect();
}

export function stopRelay(): void {
  if (registerTimer) clearTimeout(registerTimer);
  registerTimer = null;
  tunnel?.stop();
  tunnel = null;
}

export async function setRelayEnabled(on: boolean): Promise<void> {
  setConfig('relay_enabled', on ? '1' : '0');
  if (!on) {
    stopRelay();
    registerError = null;
    registerAttempt = 0;
    return;
  }
  registerAttempt = 0;
  if (registerTimer) clearTimeout(registerTimer);
  registerTimer = null;
  await ensureRegisteredAndConnect();
}

/** Ask the cloud server for a new alias; the old address stops working. */
export async function rotateRelayAlias(): Promise<{ ok: boolean; error: string | null }> {
  if (!relayEnabled()) return { ok: false, error: 'relay.off' };
  await ensureRegisteredAndConnect(true);
  return registerError ? { ok: false, error: registerError.error } : { ok: true, error: null };
}

export interface RelayStatus {
  enabled: boolean;
  alias: string | null;
  hostname: string | null;
  url: string | null;
  tunnel: TunnelStatus | null;
  register: { error: string; detail: string | null; ts: number } | null;
  cert: CertState;
}

export function relayStatus(): RelayStatus {
  const reg = registration();
  const host = reg?.hostname ?? null;
  return {
    enabled: relayEnabled(),
    alias: reg?.alias ?? null,
    hostname: host,
    url: host ? `https://${host}/` : null,
    tunnel: tunnel?.getStatus() ?? null,
    register: registerError,
    cert: certState(host),
  };
}
