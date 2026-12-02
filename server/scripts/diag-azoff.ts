// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Decisive test: is the actual boresight the satellite beam direction with a
// constant azimuth frame offset? For each (lat, lon) in a coarse grid, sweep
// azOff over the full circle and, WITH azOff applied during matching, find the
// nearest sat per obs. If the global minimum mean-separation drops below ~1 deg
// at some (lat, lon, azOff), the boresight IS the sat direction (absorb the
// offset) and a multi-azOff grid search will geolocate. If it stays ~5 deg for
// every azOff, the boresight is not the satellite direction.
//   npx tsx scripts/diag-azoff.ts
import '../src/env.js';
import { queryRange } from '../src/db/dao.js';
import { fetchStarlinkTle } from '../src/tle/fetcher.js';
import { buildSatrecs, buildEcefCache, observerEcef, enuBasisEcef, lookFromObserver, angularSeparation } from '../src/position/geo.js';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const MAX_SEP = 30 * DEG;

void (async () => {
  const tle = await fetchStarlinkTle();
  const { satrecs, hash } = buildSatrecs(tle);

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
  const sub = obs.length > 40
    ? Array.from({ length: 40 }, (_, i) => obs[Math.round((i * (obs.length - 1)) / 39)])
    : obs;
  console.log(`${obs.length} obs; ${sub.length} subsampled over ${(sub[sub.length - 1].ts - sub[0].ts) / 1000}s`);

  const times = sub.map((s) => s.ts);
  const cache = buildEcefCache(satrecs, times, hash);

  interface Cell { lat: number; lon: number; azOff: number; matched: number; meanSep: number }
  let best: Cell | null = null;
  const allBest: Cell[] = [];

  for (let lat = 26; lat <= 48; lat += 4) {
    for (let lon = -130; lon <= -90; lon += 4) {
      const o = observerEcef(lat, lon, 0);
      const basis = enuBasisEcef(lat, lon);
      // Precompute predicted (az, el) per (obs, candidate) once for this location.
      const pred: { az: number; el: number }[][] = []; // [obsIdx] -> [{az,el}]
      for (let k = 0; k < sub.length; k++) {
        const arr = cache.byT.get(sub[k].ts);
        const list: { az: number; el: number }[] = [];
        if (arr) for (let j = 0; j < arr.length; j++) {
          const s = arr[j];
          if (!s) { list.push({ az: NaN, el: NaN }); continue; }
          const la = lookFromObserver(s, o, basis);
          list.push({ az: la.az, el: la.el });
        }
        pred.push(list);
      }
      // Sweep azOff
      for (let a = 0; a < 360; a += 15) {
        const azOff = a * DEG;
        let matched = 0;
        let sumSep = 0;
        for (let k = 0; k < sub.length; k++) {
          const oa = sub[k].az + azOff;
          const oe = sub[k].el;
          let bestSep = Infinity;
          const list = pred[k];
          for (let j = 0; j < list.length; j++) {
            if (list[j].el <= -5 * DEG) continue;
            const sep = angularSeparation(oa, oe, list[j].az, list[j].el);
            if (sep < bestSep) bestSep = sep;
          }
          if (bestSep < MAX_SEP) { matched++; sumSep += bestSep; }
        }
        const meanSep = matched ? sumSep / matched : Infinity;
        const cell: Cell = { lat, lon, azOff: a, matched, meanSep };
        if (!best || meanSep < best.meanSep) { best = cell; }
        allBest.push(cell);
      }
    }
  }

  allBest.sort((a, b) => a.meanSep - b.meanSep);
  console.log('\nTop 12 (lat, lon, azOff) by mean separation:');
  for (const c of allBest.slice(0, 12)) {
    console.log(`  lat=${c.lat} lon=${c.lon} azOff=${c.azOff}  matched=${c.matched}/${sub.length}  meanSep=${(c.meanSep * RAD).toFixed(2)} deg`);
  }
  console.log(`\nglobal min meanSep = ${(best!.meanSep * RAD).toFixed(2)} deg @ lat=${best!.lat} lon=${best!.lon} azOff=${best!.azOff}`);
  if (best!.meanSep * RAD < 1.5) {
    console.log('=> SHARP match found: boresight IS the sat direction with a constant az offset.');
    console.log('   Implement multi-azOff grid search (match WITH azOff, not at 0) to geolocate.');
  } else {
    console.log('=> no sharp match for any azOff anywhere: boresight is NOT the satellite direction.');
    console.log('   Need a different satellite-direction data source.');
  }
  process.exit(0);
})();
