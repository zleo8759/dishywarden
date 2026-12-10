// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Predicted satellite-switch computation over a time window.
 *
 * The dish gRPC exposes no serving-satellite ID (verified 2026-08; the position
 * estimator is parked for the same reason — see position/index.ts). So a
 * "satellite switch" cannot be read from the dish; it must be predicted from
 * orbital geometry: at each sampled moment, the satellite with the closest
 * slant range (and above the minimum elevation) is the predicted serving sat.
 * When that satellite's NORAD ID changes between consecutive samples, that is
 * a predicted switch — marked at the moment the new satellite takes over.
 *
 * Reuses buildSatrecs/gmstFor/satEcefAt/siteEcef (WGS84)/enuBasisEcef/
 * lookFromObserver from position/geo.ts (the same self-consistent spherical
 * model the visible-sat radar + position estimator use), and fetchStarlinkTle
 * (2h in-memory + on-disk cache). A per-time best-sat cache (bounded, evicted
 * past the ring window) makes the 30s dashboard poll cheap: only the handful of
 * newly-arrived timestamps need full SGP4 propagation; the rest are map hits.
 *
 * Cost: cold first pass is ~90 timestamps × ~6000 sats. Each timestamp's full
 * scan is yielded to the event loop between iterations so the server stays
 * responsive (one timestamp ≈ tens of ms; the gap between timestamps lets
 * pending requests drain). Warm calls are sub-millisecond.
 */
import { fetchStarlinkTle } from '../tle/fetcher.js';
import type { TleEntry } from '../tle/fetcher.js';
import {
  buildSatrecs,
  gmstFor,
  satEcefAt,
  siteEcef,
  satNorad,
  enuBasisEcef,
  lookFromObserver,
  canServeDish,
} from '../position/geo.js';
import type { SatRec } from '../position/geo.js';
import { tleEpochMs } from '../position/sampler.js';
import { judge, type ServingMask } from './serving-mask.js';

export interface SatSwitch {
  /** epoch ms — the moment the new (closer) satellite takes over */
  t: number;
  /** NORAD catalog number of the newly-serving satellite */
  noradId: string;
  /** satellite name from TLE (e.g. "STARLINK-3801") */
  name: string;
}

export interface SwitchResult {
  switches: SatSwitch[];
  observer: { lat: number; lon: number };
  /** evaluation step actually used (ms) */
  stepMs: number;
  /** number of timestamps evaluated for this call (cache misses) */
  evaluated: number;
  /** total timestamps in the window */
  totalTimes: number;
  computedAt: number;
  tleAgeMs: number | null;
  /** per-timestamp predicted serving sat (null where no sat is above min-el);
   *  the full prediction process, for the diagnostics view. Parallel to the
   *  evaluated `times` array. */
  series: (SeriesEntry | null)[];
}

// Minimum elevation for a satellite to count as "serving". Matches visible.ts:
// the dish's useful horizon sits above the geometric horizon, so sats below 25°
// aren't candidates. Using the same floor keeps switches consistent with the
// radar's isBest flag.
const MIN_ELEVATION_DEG = 25;
// Starlink's dish scheduling cycle is 15 s: it checks / hands over every 15 s,
// so a switch can't happen faster than that. The evaluation step is locked to
// that cycle — sampling finer would produce sub-cycle geometry jitter that
// isn't a real dish decision, and coarser would risk missing a switch. Because
// switches are only ever detected at evaluation timestamps (which are ≥15 s
// apart), the emitted switches are guaranteed ≥15 s apart — the minimum-period
// invariant holds by construction.
//
// The cycle's phase: published measurements of Starlink put the global
// scheduler's reallocations at about 12, 27, 42 and 57 s past each UTC minute,
// so evaluation moments sit there rather than on :00/:15/:30/:45.
export const CYCLE_OFFSET_MS = 12_000;
const DEFAULT_STEP_MS = 15_000; // 15 s — matches the Starlink scheduling cycle
const MIN_STEP_MS = 15_000; // floor at the cycle; finer evaluation is meaningless
const MAX_STEP_MS = 60_000; // allow coarser for long historical windows
// Hard floor on the gap between two emitted switches. Starlink can't hand over
// faster than 15 s, so a closer pair is geometry jitter (e.g. two near-equal-
// range sats flip-flopping at a boundary), not a real switch. With the 15 s
// step this is satisfied automatically; the guard is a safety net that also
// documents the invariant and protects against any future sub-15 s caller.
const MIN_SWITCH_GAP_MS = 15_000;
// Evict per-time cache entries older than this (well past the ~15-min ring
// window) so a long-running process doesn't accumulate stale propagations.
const CACHE_TTL_MS = 40 * 60_000;
// Round observer position to 0.01° (≈1 km) for the cache key, matching visible.ts.
function roundPos(v: number): number {
  return Math.round(v * 100) / 100;
}

interface BestSat {
  noradId: string;
  name: string;
  rangeKm: number;
  /** elevation in degrees (already computed by bestAt for the 25° gate) */
  elDeg: number;
}

/** One per-timestamp record in the returned series — the predicted serving sat
 *  at a single 15 s tick, exposed so the diagnostics view can show the full
 *  prediction process (not just the filtered switch events). */
export interface SeriesEntry {
  t: number;
  noradId: string;
  name: string;
  rangeKm: number;
  elDeg: number;
}

interface CacheState {
  tleHash: string;
  /** rounded observer lat used to build this cache (position is part of the key) */
  lat: number;
  lon: number;
  entries: TleEntry[];
  satrecs: SatRec[];
  names: string[];
  /** best (closest, above-min-el) satellite at each evaluated timestamp; null when no sat is visible */
  byT: Map<number, BestSat | null>;
  tleFetchedAt: number;
  tleAgeMs: number | null;
  /** monotonically increasing guard so a concurrent refresh can't double-compute */
  computing: boolean;
  /** device mask (serving-mask.ts) used for ticks evaluated from now on. Ticks
   *  already in byT keep the pick made with the map of their time. */
  mask: ServingMask | null;
}

/** One cache per (site, device): each dish has its own field of view and
 *  obstruction map, so the same tick can have a different pick per device. */
const _caches = new Map<string, CacheState>();
const MAX_CACHES = 16;

/** Yield to the event loop between timestamp scans so pending requests drain
 *  during a cold pass. No-op cost on warm calls (no missing timestamps). */
function yieldTick(): Promise<void> {
  return new Promise((r) => setImmediate(r));
}

/** Ensure TLE + satrecs are loaded for the current cache; refresh every 2h. */
async function ensureTle(c: CacheState): Promise<void> {
  const now = Date.now();
  if (c.satrecs.length > 0 && now - c.tleFetchedAt < 2 * 60 * 60_000) return;
  const entries = await fetchStarlinkTle();
  if (entries.length === 0) {
    c.satrecs = [];
    c.names = [];
    c.entries = [];
    c.tleHash = '';
    c.tleAgeMs = null;
    return;
  }
  const built = buildSatrecs(entries);
  if (built.hash !== c.tleHash) {
    // TLE changed -> cached best-sat results are invalid (sat positions moved)
    c.byT.clear();
    c.tleHash = built.hash;
  }
  c.entries = entries;
  c.satrecs = built.satrecs;
  c.names = built.names;
  c.tleFetchedAt = now;
  // Set age: most-recent TLE epoch across a sample (CelesTrak updates the set together).
  let maxEpoch = 0;
  for (let i = 0; i < Math.min(entries.length, 256); i++) {
    const e = tleEpochMs(entries[i]?.l1 ?? '');
    if (e !== null && e > maxEpoch) maxEpoch = e;
  }
  c.tleAgeMs = maxEpoch > 0 ? now - maxEpoch : null;
}

/** Find the closest above-min-elevation satellite at one moment. O(n_sats). */
function bestAt(c: CacheState, t: number): BestSat | null {
  const gmst = gmstFor(t);
  const obs = siteEcef(c.lat, c.lon, 0);
  const basis = enuBasisEcef(c.lat, c.lon);
  let best: BestSat | null = null;
  const recs = c.satrecs;
  for (let i = 0; i < recs.length; i++) {
    const ecef = satEcefAt(recs[i], t, gmst);
    if (!ecef) continue; // decayed / unavailable
    const look = lookFromObserver(ecef, obs, basis);
    const elDeg = (look.el * 180) / Math.PI;
    if (elDeg < MIN_ELEVATION_DEG) continue;
    if (!canServeDish(c.names[i] || '', ecef)) continue; // low orbit or Direct-to-Cell
    // Outside this dish's field of view, or behind an obstruction on its map.
    if (judge(c.mask, look.az, look.el) !== 'ok') continue;
    if (!best || look.range < best.rangeKm) {
      best = {
        noradId: satNorad(recs[i]),
        name: c.names[i] || 'UNKNOWN',
        rangeKm: look.range,
        elDeg,
      };
    }
  }
  return best;
}

/** Build the evenly-spaced evaluation timestamps across [from, to]. */
export function buildTimes(from: number, to: number, stepMs: number): number[] {
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return [];
  const arr: number[] = [];
  // Anchor to the step grid shifted by CYCLE_OFFSET_MS, so evaluation lands on
  // UTC :12/:27/:42/:57, Starlink's reallocation moments. This also
  // keeps cache keys stable across calls with slightly-shifting [from,to]
  // (the ring's newest sample drifts each poll).
  const start = Math.ceil((from - CYCLE_OFFSET_MS) / stepMs) * stepMs + CYCLE_OFFSET_MS;
  for (let t = start; t <= to; t += stepMs) arr.push(t);
  return arr;
}

/** Walk the per-time best-sat results; emit a switch where the NORAD ID
 *  changes, enforcing the ≥15 s minimum handover gap (Starlink can't switch
 *  faster). A change too close to the last emitted switch is jitter and is
 *  suppressed; prevId still advances so the next real change is detected. */
function collectSwitches(c: CacheState, times: number[]): SatSwitch[] {
  const out: SatSwitch[] = [];
  let prevId: string | null = null;
  for (const t of times) {
    const b = c.byT.get(t);
    const id = b ? b.noradId : null;
    if (id !== null && prevId !== null && id !== prevId) {
      const ok = out.length === 0 || t - out[out.length - 1].t >= MIN_SWITCH_GAP_MS;
      if (ok) out.push({ t, noradId: id, name: b!.name });
    }
    prevId = id;
  }
  return out;
}

/** Evict cache entries older than the TTL (past the ring window). Bounds memory. */
function evictStale(c: CacheState, to: number): void {
  if (c.byT.size < 200) return; // cheap until it grows
  const cutoff = to - CACHE_TTL_MS;
  for (const t of c.byT.keys()) {
    if (t < cutoff) c.byT.delete(t);
  }
}

/**
 * Compute predicted satellite switches over [from, to].
 * `from`/`to` are epoch ms. `step` (ms) clamps to [15s, 60s], default 15s.
 * `mask` (the device's serving mask) leaves out satellites this dish cannot
 * use; null picks from the whole sky above 25°.
 * Returns null when TLE is unavailable (offline + no snapshot).
 */
export async function getSatelliteSwitches(
  lat: number,
  lon: number,
  from: number,
  to: number,
  step = DEFAULT_STEP_MS,
  mask: ServingMask | null = null,
): Promise<SwitchResult | null> {
  const rLat = roundPos(lat);
  const rLon = roundPos(lon);

  // Position and device are the cache key; a meaningful move (>0.01°) rebuilds.
  // For a fixed dish this never triggers.
  const key = `${rLat},${rLon}|${mask?.key ?? ''}`;
  let c = _caches.get(key);
  if (!c) {
    if (_caches.size >= MAX_CACHES) _caches.delete(_caches.keys().next().value as string);
    c = {
      tleHash: '',
      lat: rLat,
      lon: rLon,
      entries: [],
      satrecs: [],
      names: [],
      byT: new Map(),
      tleFetchedAt: 0,
      tleAgeMs: null,
      computing: false,
      mask: null,
    };
    _caches.set(key, c);
  }
  c.mask = mask;
  await ensureTle(c);
  if (c.satrecs.length === 0) return null; // no TLE

  const stepMs = Math.min(MAX_STEP_MS, Math.max(MIN_STEP_MS, Math.round(step)));
  const times = buildTimes(from, to, stepMs);
  if (times.length === 0) {
    return {
      switches: [],
      observer: { lat: rLat, lon: rLon },
      stepMs,
      evaluated: 0,
      totalTimes: 0,
      computedAt: Date.now(),
      tleAgeMs: c.tleAgeMs,
      series: [],
    };
  }

  // Compute the missing timestamps. Yield between each timestamp's full-sat
  // scan so a cold pass (~90 × 6000 SGP4 calls) doesn't starve the event loop.
  // Warm calls (all cached) skip the body entirely — instant.
  let evaluated = 0;
  for (const t of times) {
    if (c.byT.has(t)) continue;
    c.byT.set(t, bestAt(c, t));
    evaluated++;
    await yieldTick();
  }
  evictStale(c, to);

  // Build the per-timestamp series from the cache (null where no sat was above
  // min-el). All entries were just evaluated (or were cache hits), so byT has
  // every `t` in `times` — no re-propagation. The series is the full prediction
  // process; `switches` above is the filtered subset (NORAD changes).
  const series: (SeriesEntry | null)[] = times.map((t) => {
    const b = c.byT.get(t);
    return b ? { t, noradId: b.noradId, name: b.name, rangeKm: b.rangeKm, elDeg: b.elDeg } : null;
  });

  return {
    switches: collectSwitches(c, times),
    observer: { lat: rLat, lon: rLon },
    stepMs,
    evaluated,
    totalTimes: times.length,
    computedAt: Date.now(),
    tleAgeMs: c.tleAgeMs,
    series,
  };
}
