// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import {
  historyProvider,
  routerStatusProvider,
  wifiConfigProvider,
  obstructionMapProvider,
} from '../grpc/providers.js';
import { deviceRegistry } from '../config/devices.js';
import {
  insertDishHistorySamples,
  insertRouterStatus,
  insertWifiConfig,
  insertAlertEvent,
  maxDishHistoryTs,
  getRuleConfig,
} from '../db/dao.js';
import { raiseAlert, resolveAlert } from '../alerts/lifecycle.js';
import { checkNoSchedule, isRuleEnabled, NO_SCHEDULE_RULE } from '../alerts/rules.js';
import { getDb } from '../db/connection.js';
import { broadcast } from '../realtime/ws.js';
import { recordLinkFailure } from './link-fail.js';

// Periodic persistence of the two on-demand-only data streams — dish history
// (the get_history 1 Hz ring) and router status (wifiGetStatus) — into the
// dish_history + router_status tables. Called fire-and-forget from the
// collector's poll() so the live metric WS broadcast + event detection never
// wait on a (possibly slow / 60 s) get_history fetch. The providers are the
// shared TTL-cached singletons, so calling them every poll (5 s..60 s) still
// does at most one real fetch per 30 s — concurrent callers coalesce, and the
// 1 s status poll on the same SSH link is never starved.

/** Per-device persistence state. Every function here runs inside the device
 *  scope of the poll that called it, so the state is looked up by the current
 *  device and two devices never share a watermark or a dedup gate. */
interface PersistState {
  /** Highest persisted history ts; seeded when the device is first polled so
   *  the first poll doesn't re-insert the whole ring. */
  lastHistoryTs: number;
  /** Last persisted router payload (dedup gate). The provider returns the same
   *  cached object within a 30 s window, so this skips near-identical re-writes
   *  when the poll cadence is faster than the provider TTL. */
  lastRouterJson: string;
  /** Last persisted wifi config payload (dedup gate). The config is
   *  slow-changing; a row is written only when it actually changes. */
  lastWifiConfigJson: string;
  /** Dedup set for dish-reported outage + eventLog start timestamps. The 30 s
   *  TTL-cached historyProvider re-serves the SAME outages[] every poll within a
   *  window, and the ring carries them until they age out — without this gate
   *  the same outage would be re-inserted every poll. A Map (insertion-ordered)
   *  so the oldest key can be evicted once the cap is hit. */
  seenKeys: Map<string, true>;
}
const states = new Map<string, PersistState>();

function dev(): PersistState {
  const id = deviceRegistry.getActiveSpec()?.groupId ?? '';
  let st = states.get(id);
  if (!st) {
    st = { lastHistoryTs: 0, lastRouterJson: '', lastWifiConfigJson: '', seenKeys: new Map() };
    states.set(id, st);
  }
  return st;
}

const SEEN_CAP = 2000;
function markSeen(key: string): boolean {
  const { seenKeys } = dev();
  if (seenKeys.has(key)) return true;
  seenKeys.set(key, true);
  if (seenKeys.size > SEEN_CAP) {
    const oldest = seenKeys.keys().next().value;
    if (oldest !== undefined) seenKeys.delete(oldest);
  }
  return false;
}

/** Persist dish-reported outages[] as alert_events (type outage_<CAUSE>), using
 *  the outage's own start time (not now) so the event lands when it happened.
 *  Deduped by start time. */
function persistOutageEvents(h: {
  outages?: Array<{ startMs: number; durationMs: number; endMs: number; cause: string }>;
}): void {
  if (!h.outages?.length) return;
  for (const o of h.outages) {
    if (markSeen(`outage:${o.startMs}`)) continue;
    const cause = (o.cause || 'unknown').toUpperCase();
    try {
      insertAlertEvent(
        {
          ts: o.startMs,
          type: `outage_${cause}`,
          severity: cause.includes('OBSTRUCT') ? 'warning' : 'info',
          device_id: deviceRegistry.getActiveSpec()?.groupId ?? null,
          payload_json: JSON.stringify({
            startMs: o.startMs,
            durationMs: o.durationMs,
            endMs: o.endMs,
            cause: o.cause,
          }),
        },
        // Recorded for the event lists, not pushed: an obstructed dish has
        // many short outages, and obstruction alerts already come from the
        // dish's alert flags and the rule engine.
        { notify: false },
      );
      broadcast({ type: 'event', data: { kind: 'outage', ts: o.startMs, cause: o.cause } });
    } catch {
      /* fire-and-forget — never break the persist path */
    }
  }
}

/** Persist dish-reported eventLog[] entries as alert_events (type dish_event).
 *  Deduped by timestamp. Not broadcast (eventLog can be high-volume; the
 *  outage broadcast above is the actionable one). */
function persistEventLogEvents(h: {
  eventLog?: Array<{ ts: number; eventType: string; message: string }>;
}): void {
  if (!h.eventLog?.length) return;
  for (const ev of h.eventLog) {
    if (markSeen(`event:${ev.ts}`)) continue;
    try {
      insertAlertEvent({
        ts: ev.ts,
        type: 'dish_event',
        severity: 'info',
        device_id: deviceRegistry.getActiveSpec()?.groupId ?? null,
        payload_json: JSON.stringify({ eventType: ev.eventType, message: ev.message }),
      });
    } catch {
      /* fire-and-forget — never break the persist path */
    }
  }
}

/** Raise / resolve no_satellite_schedule from the outage list: active while a
 *  NO_SCHEDULE outage is current, resolved once none is. The lifecycle makes
 *  both calls idempotent, so this is safe to run on every history fetch. */
function checkScheduleOutage(h: {
  outages?: Array<{ startMs: number; durationMs: number; cause: string }>;
}): void {
  try {
    const now = Date.now();
    const enabled = isRuleEnabled(NO_SCHEDULE_RULE, getRuleConfig());
    const evidence = enabled ? checkNoSchedule(h.outages, now) : null;
    if (evidence) {
      if (raiseAlert(NO_SCHEDULE_RULE.id, NO_SCHEDULE_RULE.severity, evidence, now)) {
        broadcast({ type: 'event', data: { kind: 'alert', flag: NO_SCHEDULE_RULE.id, ts: now } });
      }
    } else if (resolveAlert(NO_SCHEDULE_RULE.id, now)) {
      broadcast({ type: 'event', data: { kind: 'resolved', flag: NO_SCHEDULE_RULE.id, ts: now } });
    }
  } catch {
    /* fire-and-forget — never break the persist path */
  }
}

/** Seed the current device's lastHistoryTs from the DB. Called when the
 *  collector first polls a device. */
export async function seedHistoryTs(): Promise<void> {
  dev().lastHistoryTs = (await maxDishHistoryTs()) ?? 0;
}

/** Pull the (cached) ring and persist only samples newer than lastHistoryTs.
 *  ts is rounded to the second so overlapping ring fetches assign the same ts
 *  to the same physical second → INSERT OR IGNORE dedups cleanly. Errors are
 *  swallowed so a flaky link never breaks the collector poll. */
export async function persistHistory(): Promise<void> {
  // Bail when unconfigured — the collector is idle and historyProvider would
  // throw on a null spec. poll() already bails before reaching here, but guard
  // defensively so a future caller can't trigger a spurious link-failure record.
  if (!deviceRegistry.getActiveSpec()) return;
  try {
    const h = await historyProvider();
    // Persist dish-reported outages + eventLog (independent of the ring
    // samples; deduped by start time inside). Done before the ring-early-return
    // so an empty ring doesn't skip them.
    persistOutageEvents(h);
    persistEventLogEvents(h);
    checkScheduleOutage(h);
    const n = h.sampleTs.length;
    if (!n) return;
    const st = dev();
    const samples = [];
    for (let i = 0; i < n; i++) {
      const ts = Math.round(h.sampleTs[i] / 1000) * 1000;
      if (ts <= st.lastHistoryTs) continue;
      samples.push({
        ts,
        downlink_bps: h.downlinkBps[i],
        uplink_bps: h.uplinkBps[i],
        power_in: h.powerIn[i],
        pop_ping_latency_ms: h.popPingLatencyMs[i],
        pop_ping_drop_rate: h.popPingDropRate[i],
      });
    }
    if (samples.length) {
      insertDishHistorySamples(samples);
      // samples are appended in chronological order (ring is unrolled oldest->
      // newest), so the last is the newest.
      st.lastHistoryTs = samples[samples.length - 1].ts;
    }
  } catch (e) {
    console.error('[collector] persistHistory failed:', e);
    // get_history runs over the same flaky SSH link — a timeout here is a link
    // failure too (deduped with the poll-side capture in link-fail.ts).
    recordLinkFailure(e as Error, 'persistHistory');
  }
}

/** Persist one router status snapshot. Only ssh/grpc have a router runner
 *  (agent has none — agent exposes only the extracted /api/router/queue, not
 *  raw wifiGetStatus; no active group has no spec at all), so skip those. Dedup
 *  by payload string so one row is written per real fetch (~1 / 30 s), not per
 *  poll tick. */
export async function persistRouter(): Promise<void> {
  try {
    const spec = deviceRegistry.getActiveSpec();
    if (!spec || spec.method === 'agent') return;
    const r = await routerStatusProvider();
    const json = JSON.stringify(r);
    const st = dev();
    if (json === st.lastRouterJson) return;
    st.lastRouterJson = json;
    insertRouterStatus(Date.now(), json);
  } catch (e) {
    console.error('[collector] persistRouter failed:', e);
  }
}

/** Persist one wifi config snapshot (the router's wifi_get_config payload:
 *  SSID/BSSID/mesh topology/MACs — a distinct RPC from get_status, not in
 *  wifiGetStatus). Only ssh/grpc (same guard as persistRouter). Dedup by
 *  payload string so a row is written only when the config actually changes —
 *  WiFi config is near-static, so this is very low volume. */
export async function persistWifiConfig(): Promise<void> {
  try {
    const spec = deviceRegistry.getActiveSpec();
    if (!spec || spec.method === 'agent') return;
    const cfg = await wifiConfigProvider();
    const json = JSON.stringify(cfg);
    const st = dev();
    if (json === st.lastWifiConfigJson) return;
    st.lastWifiConfigJson = json;
    insertWifiConfig(Date.now(), json);
  } catch (e) {
    console.error('[collector] persistWifiConfig failed:', e);
  }
}

/** Calculate average SNR from obstruction map and update the latest metric_raw
 *  record. Called periodically (e.g., every 2 minutes) to supplement the status
 *  poll with SNR data. The obstruction map is large (15129 values) and slow-
 *  changing, so it's fetched on-demand with a 120 s TTL cache, not on every
 *  1 s poll. SNR values of -1 indicate unmeasured cells and are excluded from
 *  the average. */
export async function persistSnr(): Promise<void> {
  try {
    const spec = deviceRegistry.getActiveSpec();
    if (!spec || spec.method === 'agent') return;

    const map = await obstructionMapProvider();
    if (!map?.avgSnr || !Number.isFinite(map.avgSnr)) return;

    // Update the most recent metric_raw record with the SNR value
    const db = getDb();
    const stmt = db.prepare(`
      UPDATE metric_raw
      SET snr = ?
      WHERE group_id IS ?
        AND ts = (SELECT MAX(ts) FROM metric_raw WHERE group_id IS ?)
    `);
    stmt.run(map.avgSnr, spec.groupId, spec.groupId);
  } catch (e) {
    console.error('[collector] persistSnr failed:', e);
  }
}

/** Backfill metric_raw.power from the 1Hz dish_history ring. get_status exposes
 *  no power field on current firmware (so metric_raw.power is null at insert;
 *  see schema.ts note "its power is sparse under a flaky get_status"), but
 *  get_history carries per-second power_in. Match each null-power metric_raw row
 *  to the nearest-prior dish_history row's power_in and write it back — so the
 *  unified metric_raw table carries power too (dashboard/stats queries no longer
 *  have to special-case dish_history).
 *
 *  Idempotent: the WHERE power IS NULL guard means re-runs only touch rows not
 *  yet backfilled, so this converges as dish_history grows and never rewrites
 *  good data. Mirrors persistSnr's periodic-UPDATE pattern, but — unlike
 *  persistSnr, which only touches the latest row (the reason snr stays sparse)
 *  — this fills the whole series. Runs in agent mode too: persistHistory writes
 *  dish_history in every mode, so the power source is always present. */
export async function persistPower(): Promise<void> {
  try {
    const spec = deviceRegistry.getActiveSpec();
    if (!spec) return;
    const db = getDb();
    // Only backfill up to the newest dish_history sample — a metric_raw row newer
    // than the ring has no source yet (the get_history fetch lags the status
    // poll); it'll be filled on a later poll once the ring catches up.
    const maxHist = db
      .prepare('SELECT MAX(ts) AS mx FROM dish_history WHERE group_id IS ?')
      .get(spec.groupId) as { mx: number | null } | undefined;
    if (!maxHist || maxHist.mx == null) return;
    db.prepare(
      `
      UPDATE metric_raw
      SET power = (
        SELECT power_in FROM dish_history
        WHERE dish_history.ts <= metric_raw.ts
          AND dish_history.group_id IS metric_raw.group_id
        ORDER BY dish_history.ts DESC
        LIMIT 1
      )
      WHERE power IS NULL AND ts <= ? AND group_id IS ?`,
    ).run(maxHist.mx, spec.groupId);
  } catch (e) {
    console.error('[collector] persistPower failed:', e);
  }
}
