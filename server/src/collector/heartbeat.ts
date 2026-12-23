// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { lookup } from 'node:dns/promises';
import { ipv6FirstLookup } from './ipv6.js';
import { getActiveDeviceGroupIds, getConfig, heartbeatUrl, setConfig } from '../db/dao.js';
import { runWithDevice } from '../config/device-context.js';
import { broadcast } from '../realtime/ws.js';
import { resolveAlertOfType } from '../alerts/lifecycle.js';
import {
  extractPem,
  getServerKey,
  matchesPinnedKey,
  seal,
  serverKeySource,
  setFetchedServerKey,
} from '../heartbeat/crypto.js';
import {
  buildHeartbeat,
  buildRegister,
  getActiveDevice,
  heartbeatIntervalS,
} from '../heartbeat/payload.js';
import { dishIdOf, onDishIdChange } from '../heartbeat/dish-identity.js';
import { AuthLocks, isAuthRejection, type AuthLockInfo } from '../heartbeat/auth-lock.js';

/**
 * Encrypted heartbeat reporting to the heartbeat server
 * (docs/superpowers/api.yaml). heartbeat_url is the server base URL, e.g.
 * https://hb.example.com:8443; the two endpoints are:
 *   POST /api/v1/devices/register  — 201 { device_id, heartbeat_interval }
 *   POST /api/v1/heartbeat         — 200 { ack, server_time }
 * Both bodies are sealed into an EncryptedPayload (heartbeat/crypto.ts).
 *
 * An active device group is registered only once its dish has answered over
 * gRPC (first successful get_status this boot), and its device_code is derived
 * from the dish's own device ID (heartbeat/dish-identity.ts). Until then the
 * group is neither registered nor reported. This is with or without alert
 * push configured. Without push channels the register carries
 * no contacts and both notify flags false, so the server only tracks liveness.
 * Once push is configured, the register carries the push contacts and the
 * "heartbeat lost" choice (set on the alert push card), and the cloud server
 * sends that notification. Device faults are never notified by the cloud:
 * they go through the local alert push only (notify_on_fault is always false).
 *
 * Register is sent on the first cycle after boot, whenever its contents change,
 * and after a heartbeat is rejected with 400/404 (the server does not know this
 * device_code). The server keys liveness on a TTL of 3x ITS heartbeat_interval,
 * so the effective interval is min(operator setting, server suggestion).
 *
 * Config is re-read every tick, so PUT /api/config/heartbeat applies with no
 * restart. No local alert on failure — the remote side does the alerting.
 */

const TICK_MS = 5_000;
const POST_TIMEOUT_MS = 10_000;
const REGISTER_PATH = '/api/v1/devices/register';
const HEARTBEAT_PATH = '/api/v1/heartbeat';

/**
 * Outbound connections to the cloud server prefer IPv6 (with IPv4 fallback):
 * `ipv6FirstLookup` returns a name's IPv6 addresses before its IPv4 ones, and
 * autoSelectFamily makes the connector try them in that order, so IPv6 is used
 * when it works and IPv4 when it does not. Scoped to the cloud `cloudFetch`
 * calls below; DNS order for the rest of the process (probes, update check,
 * TLE fetch) is unchanged.
 */
const undici = await import('undici').catch(() => null);
// Without undici — only the sl-monitor transition package, which must declare
// the dependencies of the versions it upgrades (scripts/pack-transition.mjs) —
// the built-in fetch is used, without the IPv6 preference.
const cloudFetch = (undici?.fetch ?? fetch) as typeof import('undici').fetch;
const cloudDispatcher = undici
  ? new undici.Agent({ connect: { lookup: ipv6FirstLookup, autoSelectFamily: true } })
  : undefined;

let timer: NodeJS.Timeout | null = null;
let stopDishListener: (() => void) | null = null;
let lastRunTs = 0;
let running = false;
/** Per device group: fingerprint of the last register the server accepted this
 *  boot. Every active device is registered and reports under its own ID. */
const registeredFp = new Map<string, string>();
/** Server-suggested interval from the register response (seconds). */
let serverIntervalS: number | null = null;
/** Device IDs the server refused with 401 "device authentication failed":
 *  tried again only every AUTH_RETRY_MS (see heartbeat/auth-lock.ts). */
const authLocks = new AuthLocks();

export interface HeartbeatStatus {
  registered: boolean;
  lastOkTs: number | null;
  /** Last reachability check of the cloud server (DNS + /healthz). Made in
   *  both modes; while cloud monitoring is off it is all the heartbeat does. */
  reach: {
    ts: number;
    /** The cloud server's name resolved. */
    dns: boolean;
    /** Its /healthz answered 200. */
    reachable: boolean;
    latencyMs: number | null;
    error: string | null;
  } | null;
  report: {
    ts: number;
    ok: boolean;
    kind: 'register' | 'heartbeat';
    status: number | null;
    error: string | null;
  } | null;
  /** The server refuses an active device's ID because its device secret does
   *  not match the one bound to that ID: the same dish is reported by another
   *  install, or this install lost its secret. null when no ID is refused. */
  authLocked: AuthLockInfo | null;
}
const status: HeartbeatStatus = {
  registered: false,
  lastOkTs: null,
  report: null,
  reach: null,
  authLocked: null,
};

const NOT_CONNECTED = 'waiting for a successful gRPC connection to the dish';

/** Active device groups whose dish has answered over gRPC this boot: only
 *  these are registered and report heartbeats. */
function connectedGroupIds(): string[] {
  return getActiveDeviceGroupIds().filter((id) => dishIdOf(id) != null);
}

/** Some active device group can register now (its dish answered over gRPC). */
export function canRegister(): boolean {
  return connectedGroupIds().length > 0;
}

function notConnectedReport(): void {
  status.report = {
    ts: Date.now(),
    ok: false,
    kind: 'register',
    status: null,
    error: NOT_CONNECTED,
  };
}

export function getHeartbeatStatus(): HeartbeatStatus {
  const codes = connectedGroupIds()
    .map((id) => runWithDevice(id, () => getActiveDevice()?.code ?? null))
    .filter((c): c is string => !!c);
  status.authLocked = authLocks.info(codes);
  return status;
}

/** Only https, except loopback http for a local test server. */
export function isAllowedHeartbeatUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

/** Base URL + endpoint path, tolerating a trailing slash on the base. */
function endpoint(base: string, path: string): string {
  return base.replace(/\/+$/, '') + path;
}

/** Interval actually used: never longer than the server's suggestion, since the
 *  server marks a device offline after 3x its own interval. */
export function effectiveIntervalS(): number {
  const mine = heartbeatIntervalS();
  return serverIntervalS ? Math.max(10, Math.min(mine, serverIntervalS)) : mine;
}

export interface PostResult {
  ok: boolean;
  status: number | null;
  json: Record<string, unknown> | null;
  error: string | null;
}

const PUBLIC_KEY_PATH = '/api/v1/public-key';
/** A fetched key is asked for again after this long, so a rotation is picked up. */
const KEY_MAX_AGE_MS = 24 * 3600_000;
/** After a failed fetch, wait this long before asking again. */
const KEY_RETRY_MS = 60_000;
let keyFetchedAt = 0;
let keyTriedAt = 0;
let keyLoaded = false;
let keyError: string | null = null;

/** Why there is no usable server key, when there is none. */
export function serverKeyError(): string | null {
  return keyError;
}

/**
 * Outcome of checking the key the server publishes against the key shipped
 * with the software:
 *   off        the package has no key, so there is nothing to check against;
 *   verified   the published key is the shipped one;
 *   mismatch   it is a different key — reporting stops;
 *   pending    there is a shipped key, but the published one could not be
 *              fetched (yet); the shipped key is used meanwhile.
 */
export type KeyCheck = 'off' | 'verified' | 'mismatch' | 'pending';
let keyCheck: KeyCheck | null = null;

export function serverKeyCheck(): KeyCheck | null {
  return keyCheck;
}

/**
 * The server public key to encrypt with, or null when reporting must not go
 * ahead.
 *
 * The server publishes its key at GET <server>/api/v1/public-key (PEM text, or
 * JSON carrying it). What happens with it depends on whether the software
 * package contains a key (heartbeat/crypto.ts; HEARTBEAT_PUBKEY counts too):
 *   - it does: that key is used, and the published key is checked against it.
 *     A different published key means the server is not the one this package
 *     was built for (or its key was replaced), and nothing is reported. If the
 *     published key cannot be fetched, the shipped key is still used — only
 *     its owner can read what is encrypted to it.
 *   - it does not: no check; the published key is used as it comes and kept in
 *     app_config, so a restart without connectivity still has it. Trust then
 *     rests on the HTTPS connection to the fixed server name alone.
 * The published key is asked for again after a day, and at once with `force`
 * (after the server rejected a message, which is what a replaced key looks like).
 */
export async function ensureServerKey(base: string, force = false) {
  const pinned = serverKeySource() === 'env' || serverKeySource() === 'package';
  if (!keyLoaded) {
    keyLoaded = true;
    try {
      const saved = JSON.parse(getConfig('heartbeat_pubkey') || 'null') as {
        pem?: string;
        ts?: number;
        base?: string;
      } | null;
      if (!pinned && saved?.pem && saved.base === base) {
        setFetchedServerKey(saved.pem);
        keyFetchedAt = saved.ts ?? 0;
        keyCheck = 'off';
      }
    } catch {
      /* unusable cache: fetch again */
    }
  }
  const result = () => (keyCheck === 'mismatch' ? null : getServerKey());
  const now = Date.now();
  const fresh = keyFetchedAt > 0 && now - keyFetchedAt < KEY_MAX_AGE_MS;
  if ((fresh && !force) || now - keyTriedAt < (force ? 5_000 : KEY_RETRY_MS)) return result();
  keyTriedAt = now;
  try {
    const res = await cloudFetch(endpoint(base, PUBLIC_KEY_PATH), {
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
      dispatcher: cloudDispatcher,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const pem = extractPem(await res.text());
    if (!pem) throw new Error('no PEM public key in the response');
    if (pinned) {
      keyCheck = matchesPinnedKey(pem) ? 'verified' : 'mismatch';
      keyError =
        keyCheck === 'mismatch'
          ? 'the public key of the server does not match the key shipped with this software'
          : null;
    } else {
      setFetchedServerKey(pem);
      setConfig('heartbeat_pubkey', JSON.stringify({ pem, ts: now, base }));
      keyCheck = 'off';
      keyError = null;
    }
    keyFetchedAt = now;
  } catch (e) {
    const why = (e as Error).message.slice(0, 120);
    if (pinned) {
      // Could not compare this time; an earlier verdict stands.
      if (keyCheck !== 'verified' && keyCheck !== 'mismatch') keyCheck = 'pending';
    } else {
      // Keep a key fetched earlier: an unreachable key endpoint must not stop
      // reporting that still works.
      keyCheck = 'off';
      keyError = `public key not available from the server (${why})`;
    }
  }
  return result();
}

async function post(url: string, body: unknown, base: string): Promise<PostResult> {
  let key = null;
  try {
    key = await ensureServerKey(base);
  } catch (e) {
    keyError = (e as Error).message;
  }
  if (!key) {
    return { ok: false, status: null, json: null, error: keyError ?? 'no public key available' };
  }
  try {
    const res = await cloudFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(seal(body, key)),
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
      dispatcher: cloudDispatcher,
    });
    let json: Record<string, unknown> | null = null;
    try {
      json = (await res.json()) as Record<string, unknown>;
    } catch {
      /* empty or non-JSON reply */
    }
    const errText = typeof json?.error === 'string' ? json.error : `HTTP ${res.status}`;
    return { ok: res.ok, status: res.status, json, error: res.ok ? null : errText.slice(0, 200) };
  } catch (e) {
    return { ok: false, status: null, json: null, error: (e as Error).message.slice(0, 200) };
  }
}

function record(kind: 'register' | 'heartbeat', r: PostResult): void {
  const ts = Date.now();
  status.report = { ts, ok: r.ok, kind, status: r.status, error: r.error };
  if (r.ok) status.lastOkTs = ts;
}

function forgetRegistration(): void {
  registeredFp.clear();
  status.registered = false;
}

/** POST a sealed body to another endpoint of the cloud server (the relay
 *  registration, relay/identity.ts), with the same key handling as the
 *  heartbeat's own. */
export function postToCloud(path: string, body: unknown): Promise<PostResult> {
  const base = heartbeatUrl();
  return post(endpoint(base, path), body, base);
}

/** Register if the server does not have our current details. Returns false
 *  when registration was needed and failed. */
async function ensureRegistered(base: string): Promise<boolean> {
  // The device ID belongs to the active device group: no group, no device.
  const device = getActiveDevice();
  if (!device) {
    status.report = {
      ts: Date.now(),
      ok: false,
      kind: 'register',
      status: null,
      error: 'no active device group',
    };
    return false;
  }
  // No register before the dish has answered over gRPC: the device ID is
  // derived from the dish's own ID.
  if (!device.code) {
    notConnectedReport();
    return false;
  }
  const reg = await buildRegister();
  if (reg.fingerprint === registeredFp.get(device.groupId)) return true;
  const r = await post(endpoint(base, REGISTER_PATH), reg.body, base);
  record('register', r);
  if (isAuthRejection(r)) authLocks.reject(device.code, Date.now());
  else if (r.ok) authLocks.accept(device.code);
  // A server that cannot open our message may have a new key: ask again, so
  // the next attempt uses it.
  if (r.status === 400 || r.status === 401 || r.status === 403) {
    await ensureServerKey(base, true).catch(() => null);
  }
  if (!r.ok) return false;
  registeredFp.set(device.groupId, reg.fingerprint);
  status.registered = getActiveDeviceGroupIds().every((id) => registeredFp.has(id));
  const iv = Number(r.json?.heartbeat_interval);
  serverIntervalS = Number.isFinite(iv) && iv > 0 ? iv : null;
  return true;
}

async function sendHeartbeat(base: string): Promise<PostResult> {
  const r = await post(endpoint(base, HEARTBEAT_PATH), buildHeartbeat(), base);
  record('heartbeat', r);
  // The server does not know this device_code (e.g. its DB was reset):
  // register again on the very next tick.
  if (r.status === 400 || r.status === 404) {
    forgetRegistration();
    lastRunTs = 0;
  }
  // Our secret no longer matches the one bound to this device ID (the
  // operator cleared it and another install bound first): register again
  // later, which tells whether the ID is still refused.
  const code = getActiveDevice()?.code;
  if (isAuthRejection(r) && code) {
    authLocks.reject(code, Date.now());
    forgetRegistration();
  }
  return r;
}

/** One reporting cycle of the current device: register when needed, then heartbeat. */
async function runCycle(base: string): Promise<PostResult | null> {
  // A refused device ID waits AUTH_RETRY_MS between attempts: retrying every
  // interval cannot fix it (only the server operator can) and floods the
  // server. The last report (the 401) stays as the status.
  const code = getActiveDevice()?.code;
  if (code && authLocks.blocked(code, Date.now())) {
    status.report = {
      ts: Date.now(),
      ok: false,
      kind: 'register',
      status: 401,
      error: 'device authentication failed',
    };
    return null;
  }
  if (!(await ensureRegistered(base))) return null;
  return sendHeartbeat(base);
}

/** One cycle for every active device group, each under its own device ID. One
 *  after the other: the status line shows the last result, and a failure of one
 *  device must not hide behind the success of the next — the first failure wins. */
async function runAllCycles(base: string): Promise<PostResult | null> {
  let last: PostResult | null = null;
  let failed: typeof status.report = null;
  for (const id of connectedGroupIds()) {
    last = await runWithDevice(id, () => runCycle(base));
    if (!last?.ok && !failed) failed = status.report;
  }
  if (failed) status.report = failed;
  return failed ? null : last;
}

/**
 * Register with the cloud server right now — called when the alert push
 * settings are saved, so the contacts and notify choices reach the server at
 * once instead of on the next tick.
 */
export async function registerNow(): Promise<{
  ok: boolean;
  status: number | null;
  error: string | null;
}> {
  forgetRegistration();
  // Saving the settings is the user's way to try a refused device ID now.
  authLocks.retryNow(Date.now());
  // Groups whose dish has not answered yet register by themselves once it does.
  const ids = connectedGroupIds();
  if (!ids.length) {
    notConnectedReport();
    return { ok: false, status: null, error: NOT_CONNECTED };
  }
  let ok = true;
  let failed: typeof status.report = null;
  for (const id of ids) {
    if (!(await runWithDevice(id, () => ensureRegistered(heartbeatUrl())))) {
      ok = false;
      failed ??= status.report;
    }
  }
  if (failed) status.report = failed;
  const rep = status.report;
  // The next tick follows up with the first heartbeat.
  if (ok) lastRunTs = 0;
  return { ok, status: rep?.status ?? null, error: ok ? null : (rep?.error ?? 'register failed') };
}

/**
 * Liveness check of the heartbeat server: GET /healthz (docs/superpowers/api.yaml).
 * Needs no key and sends nothing about this device, so it tells "server
 * unreachable" apart from "key or registration problem". Any 200 counts; the
 * body differs between server versions.
 */
export async function checkHeartbeatHealth(
  base: string,
): Promise<{ ok: boolean; status: number | null; latencyMs: number | null; error: string | null }> {
  const started = Date.now();
  try {
    const res = await cloudFetch(endpoint(base, '/healthz'), {
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
      dispatcher: cloudDispatcher,
    });
    await res.arrayBuffer().catch(() => null);
    return {
      ok: res.status === 200,
      status: res.status,
      latencyMs: Date.now() - started,
      error: null,
    };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string; message?: string } };
    return {
      ok: false,
      status: null,
      latencyMs: null,
      error: err.cause?.code || err.cause?.message || err.message,
    };
  }
}

/** Manual test from the settings page: the same register + heartbeat path. */
export async function sendTestHeartbeat(
  base: string,
): Promise<{ ok: boolean; status: number | null; error: string | null }> {
  const r = await runCycle(base);
  const last = r ?? status.report;
  return { ok: !!r?.ok, status: last?.status ?? null, error: last?.error ?? null };
}

/**
 * Is the cloud server reachable at all: resolve its name and ask its /healthz.
 * Runs alongside each report and tells "server down" apart from "report
 * rejected" in the status.
 */
async function checkReachability(base: string): Promise<void> {
  let dns = false;
  let error: string | null = null;
  try {
    await lookup(new URL(base).hostname);
    dns = true;
  } catch (e) {
    error = (e as NodeJS.ErrnoException).code || (e as Error).message;
  }
  const health = dns ? await checkHeartbeatHealth(base) : null;
  status.reach = {
    ts: Date.now(),
    dns,
    reachable: !!health?.ok,
    latencyMs: health?.latencyMs ?? null,
    error: health ? (health.ok ? null : (health.error ?? `HTTP ${health.status}`)) : error,
  };
}

function tick(): void {
  if (running) return;
  const base = heartbeatUrl();
  if (!isAllowedHeartbeatUrl(base)) return;
  // Always on: no device group, no device to report.
  if (!getActiveDeviceGroupIds().length) return;
  // Nothing to register until a dish has answered over gRPC; check again on
  // the next tick rather than waiting a whole interval.
  if (!connectedGroupIds().length) {
    notConnectedReport();
    return;
  }
  const now = Date.now();
  if (now - lastRunTs < effectiveIntervalS() * 1000) return;
  lastRunTs = now;
  running = true;
  void checkReachability(base).catch(() => null);
  runAllCycles(base)
    .catch((e) => console.error('[heartbeat] report failed:', (e as Error).message))
    .finally(() => {
      running = false;
    });
}

export function startHeartbeatMonitor(): void {
  if (timer) return;
  // The old ping mode is gone; close a heartbeat_ping alert left firing by it
  // so it does not stay "active" forever.
  try {
    if (resolveAlertOfType('heartbeat_ping') > 0) {
      broadcast({
        type: 'event',
        data: { kind: 'resolved', flag: 'heartbeat_ping', ts: Date.now() },
      });
    }
  } catch {
    /* never block boot on this */
  }
  // A dish answered over gRPC for the first time (or another dish is now behind
  // a group): register on the next tick instead of after a whole interval.
  stopDishListener = onDishIdChange(() => {
    lastRunTs = 0;
  });
  timer = setInterval(tick, TICK_MS);
  // Register right after boot, once the dish has answered.
  setTimeout(tick, 1_000);
}

export function stopHeartbeatMonitor(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  stopDishListener?.();
  stopDishListener = null;
  authLocks.clear();
}
