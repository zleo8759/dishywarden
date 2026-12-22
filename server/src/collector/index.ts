// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { appConfig } from '../config/index.js';
import { deviceRegistry } from '../config/devices.js';
import { createDishStatusProvider, type DishStatus } from '../grpc/client.js';
import {
  insertMetric,
  insertAlertEvent,
  getConfig,
  getRuleConfig,
  latestSnr,
  latestDropRate,
  getActiveDeviceGroupId,
  getActiveDeviceGroupIds,
} from '../db/dao.js';
import { runWithDevice } from '../config/device-context.js';
import { broadcast } from '../realtime/ws.js';
import {
  persistHistory,
  persistRouter,
  persistWifiConfig,
  persistSnr,
  persistPower,
  seedHistoryTs,
} from './persist.js';
import { recordLinkFailure, markLinkOk } from './link-fail.js';
import { closeAllLive, closeLive } from '../grpc/agent-live.js';
import { noteDishId, forgetDishId } from '../heartbeat/dish-identity.js';
import { classifyAlert } from '../alerts/classify.js';
import { raiseAlert, resolveAlert, reconcileDeviceAlerts } from '../alerts/lifecycle.js';
import {
  createRuleEngineState,
  evaluateRules,
  isRuleId,
  type RuleConfig,
} from '../alerts/rules.js';

/**
 * Collector: polls Dishy status at a configurable interval -> write DB + broadcast WS + detect events.
 * Event detection (Phase 1 lite): suspected outage (throughput drop) and alert-flag rising edges.
 * The polling interval is read from the app_config DB table (key 'refresh_interval_ms') on every
 * restart; if not set, falls back to the SAMPLE_INTERVAL_MS env var (default 1000 ms).
 */
let timer: NodeJS.Timeout | null = null;
let snrTimer: NodeJS.Timeout | null = null; // SNR update timer (120s interval)
let currentIntervalMs: number | null = null;
const provider = createDishStatusProvider();

/** Lifecycle alert types that are neither dish flags nor rules. */
const NON_FLAG_TYPES = new Set(['link_failure', 'heartbeat_ping']);

/**
 * Collection state of one device. Every active device group is polled on the
 * same timer, each in its own async scope (runWithDevice), with its own state:
 * the last sample, the flag-edge baseline and the rule engine never mix
 * between devices.
 */
interface DeviceState {
  lastThroughput: number | undefined;
  prevAlerts: Record<string, boolean>;
  ruleState: ReturnType<typeof createRuleEngineState>;
  /** Most recent successful sample (same shape as the WS 'metric' frame). */
  latestStatus: DishStatus | null;
  /** A poll of this device is still in flight; the next tick skips it. */
  polling: boolean;
}
const devices = new Map<string, DeviceState>();

/** Rule thresholds + per-rule enable. Cached so a 1 s poll does not read the DB
 *  every sample; the settings API calls reloadAlertRuleConfig() after a change. */
let ruleConfig: RuleConfig | null = null;

export function reloadAlertRuleConfig(): void {
  ruleConfig = getRuleConfig();
}

/**
 * Start tracking a device group. Runs the first time a group is polled (server
 * start, or the group was just activated): closes alerts left by devices that
 * are no longer monitored, and rebuilds the flag-edge baseline + rule state
 * from what is still active on this one — so a restart neither re-fires a live
 * alert nor forgets to resolve one that cleared while the server was down.
 */
function enterDevice(deviceId: string): DeviceState {
  let active: string[] = [];
  try {
    active = reconcileDeviceAlerts(deviceId, Date.now(), getActiveDeviceGroupIds());
  } catch (e) {
    console.error('[collector] alert reconcile failed:', e);
  }
  const state: DeviceState = {
    lastThroughput: undefined,
    // The flag-edge baseline holds dish alert flags only. Rule alerts and the
    // collector's own types are resolved by their owners; seeding them here
    // would make the flag falling-edge pass resolve them on the first poll.
    prevAlerts: Object.fromEntries(
      active.filter((type) => !isRuleId(type) && !NON_FLAG_TYPES.has(type)).map((t) => [t, true]),
    ),
    ruleState: createRuleEngineState(active),
    latestStatus: null,
    polling: false,
  };
  devices.set(deviceId, state);
  return state;
}

/** Most recent successful sample of the current device (the one a request
 * selected, else the default). Backs /api/status so the HTTP seed matches the
 * live WS contract exactly — the camelCase DishStatus with parsed extra/alerts
 * + live routers, NOT the snake_case DB row (which serializes extra/alerts to
 * strings and drops routers). */
export function getLatestStatus(): DishStatus | null {
  const id = getActiveDeviceGroupId();
  const latestStatus = id ? (devices.get(id)?.latestStatus ?? null) : null;
  if (!latestStatus) return null;
  // Merge the last RECORDED SNR. get_status carries no scalar SNR, so
  // insertMetric() writes snr=null on every poll, and persistSnr() (every 120 s)
  // stamps only the row that is MAX(ts) at that instant — so latest() reads back
  // null within one poll interval and signal quality flickered between a value and
  // '--'. latestSnr() walks back over the null rows to the last measurement,
  // which stays stable for the whole 120 s window.
  const snr = latestSnr(latestStatus.deviceId);
  // Merge packet loss the same way: get_status lacks popPingDropRate (always null
  // on this firmware), so backfill the latest measured value from dish_history;
  // otherwise the live dashboard / network quality loss rate always reads '--'.
  const merged: DishStatus = snr != null ? { ...latestStatus, snr } : { ...latestStatus };
  if (merged.popPingDropRate == null) {
    const dr = latestDropRate();
    if (dr != null) merged.popPingDropRate = dr;
  }
  return merged;
}

/** Read the configured polling interval. DB key takes precedence; env fallback. */
export function resolveIntervalMs(): number {
  const v = getConfig('refresh_interval_ms');
  if (v) {
    const n = Number(v);
    if (Number.isFinite(n) && n >= 1000 && n <= 300_000) return n;
  }
  return appConfig.sampling.intervalMs;
}

/** Run `fn` once for every active device group, each in its own device scope. */
function forEachDevice<T>(fn: (id: string) => T): T[] {
  return getActiveDeviceGroupIds().map((id) => runWithDevice(id, () => fn(id)));
}

/** Poll every active device (concurrently) and forget devices that were
 *  deactivated since the last tick. */
async function pollAll(): Promise<void> {
  const ids = new Set(getActiveDeviceGroupIds());
  for (const id of devices.keys()) if (!ids.has(id)) devices.delete(id);
  await Promise.all(forEachDevice((id) => poll(id)));
}

/** A start that is still awaiting its first samples. Two groups activated in
 *  quick succession both call startCollector(); without this the second call
 *  would see no timer yet and start a second one. */
let starting: Promise<void> | null = null;

export async function startCollector(): Promise<void> {
  // Already running, or about to be (a group was just activated next to the
  // others): poll at once so the new group's data surfaces immediately instead
  // of on the next tick.
  if (starting) await starting;
  if (timer) {
    await pollAll();
    return;
  }
  // No active device group ⇒ stay idle: no polling, no mock, no DB writes, no
  // WS metric frames. Only an activated DB group (grpc/ssh/agent) starts
  // collection; the `.env` DISH_SOURCE no longer auto-triggers it.
  if (!getActiveDeviceGroupIds().length) {
    console.log('[collector] no active device group — idle');
    return;
  }
  starting = (async () => {
    await pollAll(); // await first samples so /api/status + /api/dashboard have data immediately
    currentIntervalMs = resolveIntervalMs();
    timer = setInterval(() => void pollAll(), currentIntervalMs);
    // Start SNR update timer (every 120 seconds to match obstruction map cache TTL)
    forEachDevice(() => void persistSnr()); // initial SNR fetch
    snrTimer = setInterval(() => forEachDevice(() => void persistSnr()), 120_000);
  })();
  try {
    await starting;
  } finally {
    starting = null;
  }
}

export function stopCollector(): void {
  if (timer) clearInterval(timer);
  if (snrTimer) clearInterval(snrTimer);
  timer = null;
  snrTimer = null;
  currentIntervalMs = null;
  // Clear the in-memory samples + event-detection state so the idle state is
  // honestly reflected (/api/status returns null → the dashboard shows the
  // "no data source configured" placeholder), and the next start reconciles
  // each device against the alert registry. The registry itself is left alone
  // here: a plain stop is also what a restart does, and active alerts must
  // survive that. Deactivating or deleting a group closes its alerts
  // explicitly (closeDeviceAlerts in the API routes).
  devices.clear();
  forgetDishId();
  closeAllLive();
}

/** Forget one device's in-memory state (it was deactivated); the collector
 *  stops altogether once no group is active. */
export function stopCollectingDevice(deviceId: string): void {
  devices.delete(deviceId);
  forgetDishId(deviceId);
  closeLive(deviceId);
  if (!getActiveDeviceGroupIds().length) stopCollector();
}

/** Update the polling interval dynamically (called from the settings API). */
export function updateCollectorInterval(ms: number): void {
  if (!Number.isFinite(ms) || ms < 1000 || ms > 300_000) return;
  if (ms === currentIntervalMs) return;
  if (timer) clearInterval(timer);
  currentIntervalMs = ms;
  timer = setInterval(() => void pollAll(), ms);
  console.log(`[collector] polling interval updated to ${ms} ms`);
}

/** One poll of device `deviceId`; runs inside that device's scope. */
async function poll(deviceId: string): Promise<void> {
  // Defensive bail: the group may have been deactivated or deleted between the
  // tick and here — then do nothing: no provider call, no DB write, no broadcast.
  if (!deviceRegistry.getActiveSpec()) return;
  let state = devices.get(deviceId);
  if (!state) {
    state = enterDevice(deviceId);
    // Seed the ring watermark so the first poll doesn't re-insert the whole
    // ring (it can hold hours of 1 Hz samples).
    await seedHistoryTs();
  }
  // A poll that outlasts the interval (slow link) is not doubled up.
  if (state.polling) return;
  state.polling = true;
  try {
    const s = await provider();
    // A successful get_status means the SSH/gRPC link is up — reset the
    // link-failure dedup state so the next failure is a fresh ok->fail edge.
    markLinkOk();
    // The dish answered: its ID is what the cloud registration is keyed on,
    // and registration waits for it (heartbeat/dish-identity.ts).
    noteDishId(deviceId, s.deviceId);
    state.latestStatus = s;
    detectEvents(s, state, deviceId);
    insertMetric(s);
    // groupId lets a browser that is looking at another device ignore the frame.
    broadcast({ type: 'metric', groupId: deviceId, data: s });
    // Persist the history ring + router status + wifi config fire-and-forget —
    // NOT awaited, so the metric broadcast + event detection never wait on a
    // get_history fetch that can take up to 60 s over the flaky SSH link. The
    // providers are the shared TTL-cached singletons, so this adds no extra
    // fetch load. persistPower is chained after persistHistory so it backfills
    // metric_raw.power from the just-written 1 Hz ring (get_status exposes no
    // power on current firmware); idempotent, so it only touches new null rows.
    void persistHistory().then(() => persistPower());
    void persistRouter();
    void persistWifiConfig();
  } catch (e) {
    console.error(`[collector] poll failed (${deviceId}):`, e);
    // Persist the link failure (deduped) so the fault-alarm page surfaces the #1
    // real fault instead of it vanishing into stderr.
    recordLinkFailure(e as Error, 'poll');
  } finally {
    state.polling = false;
  }
}

function detectEvents(s: DishStatus, state: DeviceState, deviceId: string): void {
  const cur = s.downlinkBps ?? 0;

  // Suspected outage: throughput drops from >5Mbps to <1Mbps
  const { lastThroughput } = state;
  if (lastThroughput !== undefined && lastThroughput > 5_000_000 && cur < 1_000_000) {
    insertAlertEvent({
      ts: s.ts,
      type: 'possible_outage',
      severity: 'warning',
      device_id: deviceId,
      payload_json: JSON.stringify({ before: lastThroughput, after: cur }),
    });
    broadcast({ type: 'event', data: { kind: 'possible_outage', ts: s.ts } });
  }
  state.lastThroughput = cur;

  // Alert flag edges, both directions, routed through the lifecycle seam so a
  // flag fires once and resolves once (dedup + recovery). pickAlerts (parse.ts)
  // keeps only flags whose value is true, so:
  //   - rising edge  = key present now, absent in prevAlerts  -> raiseAlert
  //   - falling edge = key present in prevAlerts, absent now  -> resolveAlert
  // The severity comes from the shared classify lookup (not a string-includes
  // heuristic) so info-level flags aren't stored as 'warning'. raise/resolve are
  // themselves idempotent against the active_alert registry — this edge check is
  // just to avoid a DB round-trip every poll for an unchanged flag.
  if (s.alerts) {
    const now = s.alerts;
    for (const [k, v] of Object.entries(now)) {
      if (v && !state.prevAlerts[k]) {
        if (raiseAlert(k, classifyAlert(k).level, null, s.ts)) {
          broadcast({ type: 'event', data: { kind: 'alert', flag: k, ts: s.ts } });
        }
      }
    }
    // Falling edge: any flag that was set last poll but is gone now has cleared.
    for (const k of Object.keys(state.prevAlerts)) {
      if (!now[k]) {
        if (resolveAlert(k, s.ts)) {
          broadcast({ type: 'event', data: { kind: 'resolved', flag: k, ts: s.ts } });
        }
      }
    }
    state.prevAlerts = { ...now };
  }

  applyRules(s, state);
}

/** Run the rule engine over a sample and apply its transitions. get_status has
 *  no scalar SNR, so the last recorded one (from the obstruction map, refreshed
 *  every 120 s) is merged in for the rules that read it. */
function applyRules(s: DishStatus, state: DeviceState): void {
  try {
    ruleConfig ??= getRuleConfig();
    const snr = s.snr ?? latestSnr(s.deviceId) ?? undefined;
    const { raise, resolve } = evaluateRules({ ...s, snr }, state.ruleState, ruleConfig, s.ts);
    for (const r of raise) {
      if (raiseAlert(r.type, r.severity, r.evidence, s.ts)) {
        broadcast({ type: 'event', data: { kind: 'alert', flag: r.type, ts: s.ts } });
      }
    }
    for (const type of resolve) {
      if (resolveAlert(type, s.ts)) {
        broadcast({ type: 'event', data: { kind: 'resolved', flag: type, ts: s.ts } });
      }
    }
  } catch (e) {
    console.error('[collector] rule evaluation failed:', e);
  }
}
