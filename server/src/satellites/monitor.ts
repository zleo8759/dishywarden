// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Background satellite-switch monitor.
 *
 * Continuously predicts satellite switches from TLE orbital geometry (the dish
 * gRPC exposes no serving-satellite ID — see position/index.ts's parked note for
 * why), confirms each against the persisted latency ring (dish_history), and
 * writes every predicted switch to the sat_switch table, flagged confirmed or
 * not, so the dashboard can read them from the DB instead of computing on demand.
 *
 * Lifecycle mirrors the position module: a setInterval timer started at boot
 * (index.ts), a reentrancy guard + try/finally so the loop never crashes, idle
 * skip when there's no observer position set. The observer position is the one
 * piece the dish can't give us — it comes from PUT /api/config/observer, which
 * the settings page (and dashboard) sync from the browser's sl-lat/sl-lon.
 *
 * Each run re-evaluates a rolling ~90 s window (6 × 15 s ticks). The per-time
 * best-sat cache in switches.ts makes this cheap (only the 1–2 newest ticks
 * need fresh SGP4; the rest are map hits), and the ts PRIMARY KEY on sat_switch
 * dedupes the overlap so a switch confirmed across two runs is written once.
 * The overlap also covers collector lag: a switch whose latency data hasn't
 * landed yet gets confirmed on the next run once dish_history catches up.
 */
import { runWithDevice } from '../config/device-context.js';
import { getActiveDeviceGroupIds } from '../db/dao.js';
import { getSatelliteSwitches } from './switches.js';
import { getServingMask } from './serving-mask.js';
import { getConfig } from '../db/dao.js';
import { queryDishHistoryRange, queryMetricSnrRange, insertSatSwitch } from '../db/dao.js';
import { broadcast } from '../realtime/ws.js';

const CADENCE_MS = 30_000; // match the collector + dashboard poll cadence
// Re-evaluation window: 6 × 15 s ticks. Wide enough that a switch lands in 2–3
// consecutive runs (covering collector lag) before aging out; cache makes the
// extra ticks free.
const WINDOW_MS = 90_000;

// Latency-spike confirmation (ported from the frontend heuristic, now reading
// the persisted dish_history ring server-side — single source of truth). A real
// handover briefly disrupts traffic, spiking popPingLatencyMs at the switch
// moment. Ticks now sit on Starlink's reallocation moments (:12/:27/:42/:57,
// switches.ts CYCLE_OFFSET_MS), so the window is only a few seconds around the
// tick (allowing for the ring's 1 Hz timestamps). The old ±15 s window covered
// an unknown phase, so one spike confirmed two neighbouring ticks. The baseline
// is the stretch before the window; its median shrugs off the previous tick's
// brief spike.
const SPIKE_BEFORE_S = 4; // spike window extends this far before the tick
const SPIKE_AFTER_S = 6; // …and this far after (disruption is brief)
const BASE_LEN_S = 15; // baseline window length (the clean cycle before the spike)
const SPIKE_DELTA_MS = 25; // absolute rise over baseline to count as a spike
const SPIKE_RATIO = 1.4; // relative rise over baseline (handles low + high baselines)

// SNR is sampled sparsely (roughly every 120 s), so it is optional confirmation:
// when fresh samples exist, a handover must include a material SNR drop; when
// samples are absent or stale, latency remains the authoritative confirmation.
const SNR_BEFORE_S = 150;
const SNR_AFTER_S = 90;
const SNR_MAX_AGE_S = 240;
const SNR_DELTA_DB = 1.5;
const SNR_RATIO = 0.85;

let timer: NodeJS.Timeout | null = null;
let running = false;

/** Read the persisted observer position from app_config. null when unset (the
 *  monitor idles — no switches are recorded until the operator sets a site). */
export function getObserverPos(): { lat: number; lon: number } | null {
  const lat = Number(getConfig('observer_lat'));
  const lon = Number(getConfig('observer_lon'));
  if (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  ) {
    return { lat, lon };
  }
  return null;
}

/** Confirm a TLE-predicted switch tick against the persisted latency ring.
 *  Returns true (spike confirmed), false (latency says no disruption), or null
 *  (insufficient latency data to judge yet — the caller keeps the candidate in
 *  the window for a later run, once dish_history catches up). */
function confirmByLatency(tickMs: number): boolean | null {
  const baseStart = tickMs - (SPIKE_BEFORE_S + BASE_LEN_S) * 1000;
  const baseEnd = tickMs - SPIKE_BEFORE_S * 1000;
  const spikeEnd = tickMs + SPIKE_AFTER_S * 1000;
  // One query spans both windows; partition client-side by timestamp.
  const rows = queryDishHistoryRange(baseStart, spikeEnd, 2000);
  const baseVals: number[] = [];
  const peakVals: number[] = [];
  for (const r of rows) {
    const v = r.pop_ping_latency_ms;
    if (typeof v !== 'number' || !Number.isFinite(v)) continue; // gap sample
    if (r.ts >= baseStart && r.ts < baseEnd) baseVals.push(v);
    else if (r.ts >= baseEnd && r.ts <= spikeEnd) peakVals.push(v);
  }
  if (!baseVals.length || !peakVals.length) return null; // no data to judge yet
  const base = median(baseVals);
  let peak = -Infinity;
  for (const v of peakVals) if (v > peak) peak = v;
  if (!Number.isFinite(base) || !Number.isFinite(peak)) return null;
  return peak >= base + SPIKE_DELTA_MS && peak >= base * SPIKE_RATIO;
}

/** Confirm a predicted handover by a contemporaneous SNR drop.
 * null means SNR is unavailable/stale and the caller should fall back to
 * latency-only confirmation; false means SNR is available but contradicts it.
 */
function confirmBySnr(tickMs: number): boolean | null {
  const rows = queryMetricSnrRange(tickMs - SNR_BEFORE_S * 1000, tickMs + SNR_AFTER_S * 1000, 200);
  const valid = rows.filter((r) => Number.isFinite(r.snr) && r.snr >= 0);
  if (!valid.length) return null;
  const newest = valid[valid.length - 1];
  if (tickMs - newest.ts > SNR_MAX_AGE_S * 1000) return null;

  const base = valid.filter((r) => r.ts < tickMs).map((r) => r.snr);
  const peak = valid.filter((r) => r.ts >= tickMs).map((r) => r.snr);
  if (!base.length || !peak.length) return null;
  const baseline = median(base);
  const minimum = Math.min(...peak);
  if (!Number.isFinite(baseline) || !Number.isFinite(minimum)) return null;
  return minimum <= baseline - SNR_DELTA_DB && minimum <= baseline * SNR_RATIO;
}

/** A predicted switch counts as confirmed when latency spiked at its moment
 *  and SNR, when it was sampled, does not contradict that. SNR is read only
 *  when latency already agrees. */
export function isConfirmed(latency: boolean | null, snr: () => boolean | null): boolean {
  return latency === true && snr() !== false;
}

function median(arr: number[]): number {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** One monitor cycle: predict switches in the rolling window, confirm each by
 *  latency, persist the confirmed. Idles when no observer position is set. */
async function runMonitor(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const pos = getObserverPos();
    if (!pos) return; // no site set — idle (honest, not an error)
    const now = Date.now();
    const from = now - WINDOW_MS;
    // Each active device gets its own prediction (its field of view and
    // obstruction map decide which satellites it can use) and its own
    // confirmation against its latency / SNR.
    for (const groupId of getActiveDeviceGroupIds()) {
      await runWithDevice(groupId, async () => {
        const mask = await getServingMask();
        const result = await getSatelliteSwitches(pos.lat, pos.lon, from, now, undefined, mask);
        if (!result || !result.switches.length) return;
        for (const sw of result.switches) {
          // Every predicted switch is stored; confirmed when latency spiked and
          // SNR (if sampled) does not contradict it. No latency data yet (null)
          // stores it as predicted, and a later run in the window can still
          // upgrade it once dish_history catches up.
          const confirmed = isConfirmed(confirmByLatency(sw.t), () => confirmBySnr(sw.t));
          const changed = insertSatSwitch({
            ts: sw.t,
            norad_id: sw.noradId,
            name: sw.name ?? null,
            confirmed: confirmed ? 1 : 0,
          });
          if (changed && confirmed) {
            // Surface confirmed switches live so a dashboard can react without
            // waiting for its poll. Predicted ones arrive every 15-45 s and are
            // not worth a frame each.
            broadcast({
              type: 'event',
              data: { kind: 'sat_switch', ts: sw.t, noradId: sw.noradId, name: sw.name, groupId },
            });
          }
        }
      });
    }
  } catch (e) {
    console.error('[sat-switch] monitor failed:', (e as Error).message);
  } finally {
    running = false;
  }
}

/** Start the background monitor (idempotent). First run shortly after boot so
 *  switches appear quickly once a position + TLE are available. */
export function startSatSwitchMonitor(): void {
  if (timer) return;
  setTimeout(() => {
    void runMonitor();
  }, 10_000); // first run 10 s after boot (lets TLE + collector warm up)
  timer = setInterval(() => {
    void runMonitor();
  }, CADENCE_MS);
}

/** Stop the background monitor (shutdown). */
export function stopSatSwitchMonitor(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
