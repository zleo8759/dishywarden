// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Position-estimation module lifecycle: a background timer samples the
 * boresight history, runs the estimator (TLE -> SGP4 -> grid-search + LM),
 * persists + broadcasts the result, and a TTL cache serves /api/position.
 *
 * Seed priority: a recent good/fair previous estimate (tight, warm) -> else
 * the country/timezone box (cold-start grid search). gpsStats carries no
 * lat/lon on current firmware (policy), so it is a quality flag, not a seed.
 */
import { fetchStarlinkTle } from '../tle/fetcher.js';
import { appConfig } from '../config/index.js';
import { broadcast } from '../realtime/ws.js';
import { insertPositionEstimate, latestPositionEstimate } from '../db/dao.js';
import { buildSatrecs, type SatRec } from './geo.js';
import { estimatePosition } from './estimator.js';
import { collectWindow, countryBox, tleEpochMs } from './sampler.js';
import type { EstimateSeed, GeoBox, PositionEstimate, SatEcefCache } from './types.js';

let timer: NodeJS.Timeout | null = null;
let running = false;

let satrecs: SatRec[] = [];
let satNames: string[] = [];
let tleHash = '';
let tleAgeMs: number | null = null;
let tleFetchedAt = 0;
let ecefCache: SatEcefCache | null = null;

let lastEstimate: PositionEstimate | null = null;
let cachedEstimate: PositionEstimate | null = null;
let cacheExpires = 0;

/** Solver options mapped from config (re-read each run so env tweaks apply). */
function opts() {
  const p = appConfig.position;
  return {
    maxIters: p.maxIters,
    maxRounds: p.maxRounds,
    tol: p.convergeTolRad,
    lambda: p.lmLambdaInit,
    minHorizonDeg: p.horizonMarginDeg,
    minObs: p.minObs,
  };
}

/** Refresh the TLE set + satrecs every 2h (fetcher caches internally); age the set. */
async function ensureTle(): Promise<void> {
  const now = Date.now();
  if (satrecs.length > 0 && now - tleFetchedAt < 2 * 60 * 60 * 1000) return;
  const entries = await fetchStarlinkTle();
  if (entries.length === 0) {
    satrecs = [];
    satNames = [];
    tleHash = '';
    tleAgeMs = null;
    return;
  }
  const built = buildSatrecs(entries);
  satrecs = built.satrecs;
  satNames = built.names;
  if (built.hash !== tleHash) {
    ecefCache = null; // TLE changed -> cached sat ECEF positions are invalid
    tleHash = built.hash;
  }
  tleFetchedAt = now;
  // Set age: most-recent epoch across a sample (CelesTrak updates the set together).
  let maxEpoch = 0;
  for (let i = 0; i < Math.min(entries.length, 256); i++) {
    const e = tleEpochMs(entries[i].l1);
    if (e !== null && e > maxEpoch) maxEpoch = e;
  }
  tleAgeMs = maxEpoch > 0 ? now - maxEpoch : null;
}

/**
 * Why the feature is parked. The dish's gRPC API exposes NO satellite direction
 * or satellite ID (verified 2026-08): the alignmentStats boresight is the
 * physical mount direction, not the beam-to-sat direction (no lat/lon + azOff
 * makes it match any TLE satellite within ~1 deg), and desiredBoresight is a
 * constant install-aim. get_location / dish_get_context / dish_get_data / the
 * RSSI scan RPCs all return PermissionDenied — they need a signed-challenge
 * (AuthenticateRequest -> SignedData{data,signature}) auth the unauthenticated
 * grpcurl client cannot produce. With no satellite-direction input the TLE
 * least-squares estimator cannot run. The estimator + table stay dormant; flip
 * POSITION_ENABLED=true once a real satellite-direction source is wired in.
 */
const PARKED_REASON =
  'position estimation parked: the Starlink dish exposes no satellite direction or ID (boresight is the mount direction, not the beam; satellite/location/RSSI-scan RPCs require signed-challenge auth), so the TLE least-squares estimator has no usable input. Enable POSITION_ENABLED once a satellite-direction source is available.';

/** Build the parked no-data estimate (carries the reason; not persisted). */
function parkedEstimate(): PositionEstimate {
  const now = Date.now();
  const win = collectWindow(now - 60_000, now, 10); // just for the gps quality flag
  const gps = win.gps
    ? { valid: win.gps.valid === true, sats: win.gps.sats, converged: win.gps.converged === true }
    : null;
  return {
    ts: now,
    lat: 0,
    lon: 0,
    alt: null,
    azOffset: 0,
    elOffset: 0,
    rmse: NaN,
    quality: 'no-data',
    nObs: 0,
    window: { start: now - 60_000, end: now },
    tleAgeMs: null,
    seed: 'parked',
    matched: [],
    jacobianRank: 0,
    conditionNumber: null,
    gps,
    reason: PARKED_REASON,
  };
}

/** Run one estimate cycle (sample -> solve -> persist -> broadcast -> cache). */
async function runEstimate(): Promise<void> {
  if (running) return;
  running = true;
  try {
    // Parked: emit the no-data + reason once and skip the (always-failing) grid
    // search. No TLE fetch, no matching — cheap, and honest about why.
    if (!appConfig.position.enabled) {
      const estimate = parkedEstimate();
      cachedEstimate = estimate;
      cacheExpires = Date.now() + appConfig.position.cacheTtlMs;
      broadcast({ type: 'position', data: estimate });
      return;
    }
    await ensureTle();
    if (satrecs.length === 0) return; // no TLE (offline + no snapshot)
    const now = Date.now();
    const win = collectWindow(now - appConfig.position.windowMs, now, appConfig.position.maxObs);
    if (win.obs.length < appConfig.position.minObs) return; // not enough samples yet

    // Seed priority: recent good/fair prev estimate -> warm (tight seed, no
    // grid); otherwise cold-start the country/timezone box (grid search).
    const seeds: EstimateSeed[] = [];
    let box: GeoBox | undefined = countryBox(win.countryCode, win.utcOffsetS) ?? undefined;
    const prev = lastEstimate;
    const warmRecent =
      prev &&
      (prev.quality === 'good' || prev.quality === 'fair') &&
      now - prev.ts < appConfig.position.estimateMs * 4;
    if (warmRecent) {
      seeds.push({
        lat: prev!.lat,
        lon: prev!.lon,
        alt: prev!.alt ?? 0,
        azOff: (prev!.azOffset * Math.PI) / 180,
        elOff: (prev!.elOffset * Math.PI) / 180,
        label: 'prev',
      });
      box = undefined; // tight seed -> skip the grid
    }
    const gps = win.gps
      ? { valid: win.gps.valid === true, sats: win.gps.sats, converged: win.gps.converged === true }
      : null;

    const { estimate, cache } = estimatePosition({
      obs: win.obs,
      satrecs,
      names: satNames,
      seeds,
      opts: opts(),
      tleHash,
      tleAgeMs,
      gps,
      cache: ecefCache ?? undefined,
      box,
    });
    ecefCache = cache;

    cachedEstimate = estimate;
    cacheExpires = now + appConfig.position.cacheTtlMs;
    if (estimate.quality !== 'no-data') {
      insertPositionEstimate(estimate);
      broadcast({ type: 'position', data: estimate });
      lastEstimate = estimate;
    }
  } catch (e) {
    // never crash the timer loop
    console.error('[position] estimate failed:', (e as Error).message);
  } finally {
    running = false;
  }
}

/** Current estimate (sync, TTL-cached; serves stale + background-refreshes). */
export function getPositionEstimate(): PositionEstimate | null {
  const now = Date.now();
  if (cachedEstimate && now >= cacheExpires) {
    void runEstimate(); // stale -> refresh in the background, serve the stale value now
    cacheExpires = now + appConfig.position.cacheTtlMs; // avoid a refresh stampede
  }
  return cachedEstimate;
}

/** On-demand refresh (recalc button); awaits a fresh estimate. */
export async function requestPositionRefresh(): Promise<PositionEstimate | null> {
  await runEstimate();
  return cachedEstimate;
}

/** Start the background estimate timer (resumes from the last DB estimate). */
export function startPositionModule(): void {
  if (timer) return;
  // Parked: emit the no-data + reason once, no recurring timer (no waste).
  if (!appConfig.position.enabled) {
    setTimeout(() => {
      void runEstimate();
    }, 5_000);
    return;
  }
  const r = latestPositionEstimate();
  lastEstimate = r && Date.now() - r.ts < appConfig.position.estimateMs * 4 ? r : null;
  setTimeout(() => {
    void runEstimate();
  }, 5_000); // first run shortly after boot (lets the collector fill the window)
  timer = setInterval(() => {
    void runEstimate();
  }, appConfig.position.estimateMs);
}

export function stopPositionModule(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
