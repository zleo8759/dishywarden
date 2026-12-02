// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Diagnostic: full-window grid scan with the ACTUAL boresight. For each grid
// point in (a widened) lat/lon box, match every obs to its nearest above-horizon
// sat at the obs time (azOff=0), and report matched count + mean separation of
// matched obs. Replicates estimator.evalGridPoint so we can see whether the
// actual boresight is geolocatable at all, and where.
//   npx tsx scripts/diag-grid.ts
import '../src/env.js';
import { queryRange } from '../src/db/dao.js';
import { fetchStarlinkTle } from '../src/tle/fetcher.js';
import { buildSatrecs, buildEcefCache, observerEcef, enuBasisEcef, lookFromObserver, angularSeparation } from '../src/position/geo.js';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const MAX_SEP = 30 * DEG; // estimator MAX_SEP_RAD

void (async () => {
  const tle = await fetchStarlinkTle();
  const { satrecs, names, hash } = buildSatrecs(tle);

  const now = Date.now();
  const rows = queryRange(now - 240_000, now, 10000);
  const obs: { ts: number; az: number; el: number }[] = [];
  for (const r of rows) {
    if (!r.extra_json) continue;
    let ex: Record<string, unknown>;
    try { ex = JSON.parse(r.extra_json) as Record<string, unknown>; } catch { continue; }
    const az = Number(ex.boresightAzimuthDeg);
    const el = Number(ex.boresightElevationDeg);
    if (Number.isFinite(az) && Number.isFinite(el)) obs.push({ ts: r.ts, az: az * DEG, el: el * DEG });
  }
  // Decimate to <=40 evenly-spaced (mirror estimator.subsample)
  const sub = obs.length > 40
    ? Array.from({ length: 40 }, (_, i) => obs[Math.round((i * (obs.length - 1)) / 39)])
    : obs;
  console.log(`${obs.length} obs collected; ${sub.length} subsampled over ${(sub[sub.length - 1].ts - sub[0].ts) / 1000}s`);

  const times = sub.map((s) => s.ts);
  const cache = buildEcefCache(satrecs, times, hash);

  // Widened box: scan lon -135..-85 (UTC-8 box + spill into UTC-7 in case the
  // device offset is off by an hour), lat 24..49.
  const results: { lat: number; lon: number; matched: number; meanSep: number }[] = [];
  for (let lat = 24; lat <= 49; lat += 2) {
    for (let lon = -135; lon <= -85; lon += 2) {
      const o = observerEcef(lat, lon, 0);
      const basis = enuBasisEcef(lat, lon);
      let matched = 0;
      let sumSep = 0;
      for (let k = 0; k < sub.length; k++) {
        const arr = cache.byT.get(sub[k].ts);
        if (!arr) continue;
        let best = Infinity;
        for (let j = 0; j < arr.length; j++) {
          const s = arr[j];
          if (!s) continue;
          const la = lookFromObserver(s, o, basis);
          if (la.el <= -5 * DEG) continue;
          const sep = angularSeparation(sub[k].az, sub[k].el, la.az, la.el);
          if (sep < best) best = sep;
        }
        if (best < MAX_SEP) { matched++; sumSep += best; }
      }
      const meanSep = matched ? sumSep / matched : Infinity;
      results.push({ lat, lon, matched, meanSep });
    }
  }
  // Sort: most matched first, then lowest mean sep
  results.sort((a, b) => b.matched - a.matched || a.meanSep - b.meanSep);
  console.log('\nTop 12 grid points (by matched count, then mean sep):');
  for (const r of results.slice(0, 12)) {
    console.log(`  lat=${r.lat} lon=${r.lon}  matched=${r.matched}/${sub.length}  meanSep=${(r.meanSep * RAD).toFixed(2)} deg`);
  }
  const best = results[0];
  if (best.matched >= 10) {
    console.log(`\n=> ACTUAL boresight IS geolocatable near lat=${best.lat} lon=${best.lon} (${best.matched}/${sub.length} matched, meanSep ${(best.meanSep * RAD).toFixed(2)} deg).`);
    console.log('   If this lon is outside the country box, widen the box; else there is a bug in estimatePosition.');
  } else {
    console.log(`\n=> ACTUAL boresight does NOT match sats anywhere (best matched=${best.matched}/${sub.length}).`);
    console.log('   It is not the satellite direction; neither boresight field tracks a sat. Reconsider the data source.');
  }
  process.exit(0);
})();
