// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Self-test for the position estimator: generate synthetic boresight
// observations FROM a known (lat, lon) via the forward model, then verify
// estimatePosition recovers that (lat, lon) to <~0.1 deg. This validates the
// residual / Jacobian / matching signs before any live dish data. Run:
//   npx tsx scripts/selftest-position.ts
import '../src/env.js';
import { fetchStarlinkTle } from '../src/tle/fetcher.js';
import {
  buildSatrecs,
  buildEcefCache,
  observerEcef,
  enuBasisEcef,
  lookFromObserver,
} from '../src/position/geo.js';
import { estimatePosition } from '../src/position/estimator.js';
import type { Observation, EstimateSeed, EstimateOptions } from '../src/position/types.js';

const RAD = 180 / Math.PI;
const DEG = Math.PI / 180;

void (async () => {
  const tle = await fetchStarlinkTle();
  if (tle.length === 0) {
    console.error('no TLE available (offline + no snapshot) — cannot self-test');
    process.exit(2);
  }
  const { satrecs, names, hash } = buildSatrecs(tle);
  console.log(`TLE: ${tle.length} entries -> ${satrecs.length} satrecs, hash=${hash}`);

  // Ground truth: Los Angeles (matches deviceInfo countryCode=US / utcOffset=-8h).
  const trueLat = 34.05;
  const trueLon = -118.24;
  const trueAlt = 0;
  const altKm = trueAlt / 1000;

  // 30 obs over 15 min, each from the highest-elevation sat at the truth.
  const t0 = Date.now() - 15 * 60 * 1000;
  const times: number[] = [];
  for (let i = 0; i < 30; i++) times.push(t0 + i * 30_000); // every 30 s
  const cache = buildEcefCache(satrecs, times, hash);
  const obsEcef = observerEcef(trueLat, trueLon, altKm);
  const basis = enuBasisEcef(trueLat, trueLon);
  const obs: Observation[] = [];
  for (const t of times) {
    const arr = cache.byT.get(t);
    if (!arr) continue;
    let bestIdx = -1;
    let bestEl = -Infinity;
    let bestAz = 0;
    for (let i = 0; i < arr.length; i++) {
      const s = arr[i];
      if (!s) continue;
      const la = lookFromObserver(s, obsEcef, basis);
      if (la.el > bestEl) {
        bestEl = la.el;
        bestIdx = i;
        bestAz = la.az;
      }
    }
    if (bestIdx >= 0 && bestEl > 10 * DEG) {
      obs.push({ ts: t, azObs: bestAz, elObs: bestEl });
    }
  }
  console.log(`generated ${obs.length} synthetic obs at (${trueLat}, ${trueLon})`);

  // Cold-start grid search: pass a box around the truth (no seed) and verify
  // the grid search + LM refine recover the truth. Simulates the country/timezone
  // box path (deviceInfo has no GPS lat/lon).
  const opts: EstimateOptions = {
    maxIters: 30,
    maxRounds: 5,
    tol: 1e-6,
    lambda: 1e-3,
    minHorizonDeg: -5,
    minObs: 10,
  };
  for (const half of [5, 10, 12]) {
    const { estimate } = estimatePosition({
      obs,
      satrecs,
      names,
      seeds: [],
      opts,
      tleHash: hash,
      tleAgeMs: 0,
      gps: null,
      cache,
      box: { latMin: trueLat - half, latMax: trueLat + half, lonMin: trueLon - half, lonMax: trueLon + half },
    });
    const dLat = estimate.lat - trueLat;
    const dLon = estimate.lon - trueLon;
    const errKm = Math.hypot(dLat * 111, dLon * 111 * Math.cos(trueLat * DEG));
    console.log(
      `box=±${half}deg -> lat=${estimate.lat.toFixed(3)} lon=${estimate.lon.toFixed(3)} ` +
        `azOff=${estimate.azOffset.toFixed(2)} elOff=${estimate.elOffset.toFixed(2)} ` +
        `rmseDeg=${(estimate.rmse * RAD).toFixed(3)} q=${estimate.quality} ` +
        `nObs=${estimate.nObs} seed=${estimate.seed} err=${errKm.toFixed(1)}km`
    );
  }
})();
