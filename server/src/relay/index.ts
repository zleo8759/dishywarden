// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import type { Server } from 'node:http';
import { getConfig, heartbeatUrl, insertAlertEvent, setConfig } from '../db/dao.js';
import { raiseServerAlert, resolveServerAlert, SERVER_SCOPE } from '../alerts/lifecycle.js';
import { broadcast } from '../realtime/ws.js';
import { audit } from '../auth/remote-auth.js';
import {
  acmeIssuer,
  CertManager,
  emptyAcmeState,
  type AcmeState,
  type AcmeStatus,
} from './acme.js';
import { certState, resetCertCache, secureContextFor, type CertState } from './certs.js';
import { CtChecker, emptyCtState, type CtState } from './ct.js';
import {
  identity,
  register,
  requestEab,
  savedRegistration,
  RELAY_DIR,
  type Registration,
} from './identity.js';
import { acceptTls, answerAcme, clearChallenge, setChallenge } from './ingress.js';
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
/** The tunnel has to be down this long before relay_tunnel_down fires. */
const TUNNEL_DOWN_ALERT_MS = 5 * 60_000;
const MONITOR_MS = 30_000;
const CERT_CHECK_MS = 5 * 60_000;
/** The first CT check waits this long after start: no network burst at boot. */
const CT_FIRST_DELAY_MS = 5 * 60_000;
const QUOTA_WARN_SHARE = 0.8;

export const RELAY_ALERT_TYPES = [
  'relay_tunnel_down',
  'relay_cert_error',
  'relay_quota_warning',
] as const;

let server: Server | null = null;
let tunnel: Tunnel | null = null;
let registerTimer: NodeJS.Timeout | null = null;
let registerAttempt = 0;
let registering: Promise<unknown> | null = null;
let registerError: { error: string; detail: string | null; ts: number } | null = null;
let monitorTimer: NodeJS.Timeout | null = null;
let startedAt = 0;
/** Since when the tunnel has not been online while remote access is on. */
let downSince: number | null = null;
let wasOnline = false;
let lastCertCheck = 0;

export interface RelayUsage {
  month: string;
  /** Bytes both ways this month. */
  used: number;
  limit: number;
  throttled: boolean;
  ts: number;
}
let usage: RelayUsage | null = null;

// ---------------------------------------------------------------- alerts

function syncAlert(type: string, payload: Record<string, unknown> | null): void {
  try {
    const now = Date.now();
    if (payload) {
      if (raiseServerAlert(type, 'warning', payload, now))
        broadcast({ type: 'event', data: { kind: 'alert', flag: type, ts: now } });
    } else if (resolveServerAlert(type, now)) {
      broadcast({ type: 'event', data: { kind: 'resolved', flag: type, ts: now } });
    }
  } catch (e) {
    console.error(`[relay] could not update ${type}`, e);
  }
}

function jsonConfig<T>(key: string, empty: () => T): T {
  try {
    const v = JSON.parse(getConfig(key) || 'null') as T | null;
    return v && typeof v === 'object' ? { ...empty(), ...v } : empty();
  } catch {
    return empty();
  }
}

const relayLog = (msg: string) => console.log(msg);

const certs = new CertManager({
  dir: RELAY_DIR,
  loadState: () => jsonConfig<AcmeState>('relay_acme', emptyAcmeState),
  saveState: (st) => setConfig('relay_acme', JSON.stringify(st)),
  hostname: () => relayHostname(),
  tunnelOnline: () => tunnel?.getStatus().state === 'online',
  certState: (h) => certState(h),
  certChanged: () => resetCertCache(),
  issue: acmeIssuer({ set: setChallenge, clear: clearChallenge }),
  eab: requestEab,
  alert: (on, payload) => syncAlert('relay_cert_error', on ? payload : null),
  audit: (event, detail) => audit(event, null, relayStatusAlias(), detail),
  log: relayLog,
});

const ct = new CtChecker({
  loadState: () => jsonConfig<CtState>('relay_ct', emptyCtState),
  saveState: (st) => setConfig('relay_ct', JSON.stringify(st)),
  hostname: () => relayHostname(),
  ownSpkis: () => jsonConfig<AcmeState>('relay_acme', emptyAcmeState).ownSpkis,
  onUnexpected: (found) => {
    // A point-in-time alert, once per certificate: it does not go away by itself.
    try {
      insertAlertEvent({
        ts: Date.now(),
        type: 'relay_cert_unexpected',
        severity: 'critical',
        device_id: SERVER_SCOPE,
        payload_json: JSON.stringify({ hostname: relayHostname(), ...found }),
      });
      broadcast({
        type: 'event',
        data: { kind: 'alert', flag: 'relay_cert_unexpected', ts: Date.now() },
      });
    } catch (e) {
      console.error('[relay] could not record relay_cert_unexpected', e);
    }
    audit('relay_cert_unexpected', null, relayStatusAlias(), found);
  },
});

const acmeOn = () => process.env.RELAY_ACME !== 'off';
const ctOn = () => process.env.RELAY_CT_CHECK !== 'off';

function relayStatusAlias(): string | null {
  return registration()?.alias ?? null;
}

/** A usage notice from the relay: { type: 'usage', month, used, limit, throttled }. */
function onNotice(msg: Record<string, unknown>): void {
  if (msg.type !== 'usage') return;
  const used = Number(msg.used);
  const limit = Number(msg.limit);
  if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) return;
  usage = {
    month: String(msg.month ?? '').slice(0, 7),
    used,
    limit,
    throttled: msg.throttled === true,
    ts: Date.now(),
  };
  const over = usage.throttled || used >= limit * QUOTA_WARN_SHARE;
  syncAlert(
    'relay_quota_warning',
    over
      ? { month: usage.month, used, limit, throttled: usage.throttled, hostname: relayHostname() }
      : null,
  );
}

function onTunnelState(st: TunnelStatus): void {
  if (st.state === 'online') {
    downSince = null;
    if (!wasOnline) {
      wasOnline = true;
      audit('relay_tunnel_up', null, st.alias);
      syncAlert('relay_tunnel_down', null);
      // The CA can reach us now: get a certificate if one is due.
      if (acmeOn()) void certs.tick();
    }
    return;
  }
  if (downSince == null && relayEnabled()) downSince = Date.now();
  if (wasOnline) {
    wasOnline = false;
    audit('relay_tunnel_down', null, st.alias, { error: st.lastError });
  }
}

/** Every 30 s while on: the tunnel-down alert, the certificate, the CT check. */
function monitor(): void {
  if (!relayEnabled()) return;
  const now = Date.now();
  // Not a fault: the cloud server has no relay (yet), or no dish to register
  // with. Remote login works without it; the settings page says why.
  const waiting =
    registerError?.error === 'relay.notOpen' || registerError?.error === 'relay.noDevice';
  if (downSince != null && !waiting && now - downSince >= TUNNEL_DOWN_ALERT_MS) {
    const st = tunnel?.getStatus();
    syncAlert('relay_tunnel_down', {
      since: downSince,
      error: st?.lastError ?? registerError?.error ?? null,
      hostname: relayHostname(),
    });
  }
  if (acmeOn() && now - lastCertCheck >= CERT_CHECK_MS) {
    lastCertCheck = now;
    void certs.tick();
  }
  if (ctOn() && now - startedAt >= CT_FIRST_DELAY_MS) void ct.check();
}

function startMonitor(): void {
  if (monitorTimer) return;
  monitorTimer = setInterval(monitor, MONITOR_MS);
  monitorTimer.unref?.();
}

function stopMonitor(): void {
  if (monitorTimer) clearInterval(monitorTimer);
  monitorTimer = null;
}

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
      // A new name needs its own certificate (same key), without waiting out
      // the old name's backoff. It is requested once the tunnel is back.
      const st = jsonConfig<AcmeState>('relay_acme', emptyAcmeState);
      setConfig('relay_acme', JSON.stringify({ ...st, nextAttemptAt: null, failures: 0 }));
    }
    if (!relayEnabled()) return;
    tunnel ??= new Tunnel({
      url: relayUrl(),
      identity: () => identity(),
      onStream,
      onState: onTunnelState,
      onNotice,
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
  startedAt = Date.now();
  if (relayEnabled()) {
    downSince = Date.now();
    startMonitor();
    void ensureRegisteredAndConnect();
  }
}

export function stopRelay(): void {
  if (registerTimer) clearTimeout(registerTimer);
  registerTimer = null;
  stopMonitor();
  tunnel?.stop();
  tunnel = null;
  wasOnline = false;
}

export async function setRelayEnabled(on: boolean): Promise<void> {
  setConfig('relay_enabled', on ? '1' : '0');
  if (!on) {
    stopRelay();
    registerError = null;
    registerAttempt = 0;
    downSince = null;
    usage = null;
    // Switched off on purpose: none of these is a fault any more.
    for (const t of RELAY_ALERT_TYPES) syncAlert(t, null);
    return;
  }
  downSince ??= Date.now();
  startMonitor();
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
  acme: AcmeStatus & { enabled: boolean };
  usage: RelayUsage | null;
  ct: { enabled: boolean; lastOkAt: number | null; lastError: string | null; unexpected: number };
}

/** Get a certificate now, whatever the backoff says (local "try now"). */
export async function renewRelayCert(): Promise<{ ok: boolean; error: string | null }> {
  if (!relayEnabled()) return { ok: false, error: 'relay.off' };
  if (!relayHostname()) return { ok: false, error: 'relay.notRegistered' };
  if (tunnel?.getStatus().state !== 'online') return { ok: false, error: 'relay.offline' };
  await certs.tick(true);
  const st = certState(relayHostname());
  return st.ok ? { ok: true, error: null } : { ok: false, error: 'relay.certFailed' };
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
    acme: { ...certs.status(), enabled: acmeOn() },
    usage,
    ct: (() => {
      const c = jsonConfig<CtState>('relay_ct', emptyCtState);
      return {
        enabled: ctOn(),
        lastOkAt: c.lastOkAt,
        lastError: c.lastError,
        unexpected: c.unexpected.length,
      };
    })(),
  };
}
