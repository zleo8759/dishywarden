// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Diagnostic: scan the US/Pacific country box for the grid point where some
// satellite comes closest to the dish's reported boresight (az, el). If the
// minimum separation over the whole box is small (<~2 deg), the convention
// matches and the true location is near that grid point. If it stays large
// (>30 deg) everywhere, the dish's az/el are in a different frame (e.g.
// dish-body / pre-tilt) and need the ned2dishQuaternion transform first.
//   npx tsx scripts/diag-position.ts
import '../src/env.js';
import { queryRange } from '../src/db/dao.js';
import { fetchStarlinkTle } from '../src/tle/fetcher.js';
import { buildSatrecs, buildEcefCache, observerEcef, enuBasisEcef, lookFromObserver, angularSeparation } from '../src/position/geo.js';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

void (async () => {
  const tle = await fetchStarlinkTle();
  const { satrecs, names, hash } = buildSatrecs(tle);
  console.log(`TLE: ${satrecs.length} satrecs, age-hash=${hash}`);

  // Latest boresight sample (the dish's current pointing).
  const now = Date.now();
  const rows = queryRange(now - 60_000, now, 200);
  let obsAz = 0;
  let obsEl = 0;
  let obsTs = 0;
  for (const r of rows) {
    if (!r.extra_json) continue;
    const ex = JSON.parse(r.extra_json) as Record<string, unknown>;
    const az = Number(ex.boresightAzimuthDeg);
    const el = Number(ex.boresightElevationDeg);
    if (Number.isFinite(az) && Number.isFinite(el)) {
      obsAz = az * DEG;
      obsEl = el * DEG;
      obsTs = r.ts;
    }
  }
  if (!obsTs) {
    console.error('no boresight sample in the last 60s');
    process.exit(1);
  }
  console.log(`observed boresight: az=${(obsAz * RAD).toFixed(2)} deg, el=${(obsEl * RAD).toFixed(2)} deg, ts=${obsTs}`);

  const cache = buildEcefCache(satrecs, [obsTs], hash);
  const arr = cache.byT.get(obsTs)!;

  // Scan US/Pacific box; for each grid point find the nearest sat to the obs.
  const results: { lat: number; lon: number; sep: number; sat: string; pAz: number; pEl: number }[] = [];
  for (let lat = 24; lat <= 50; lat += 2) {
    for (let lon = -135; lon <= -105; lon += 2) {
      const obs = observerEcef(lat, lon, 0);
      const basis = enuBasisEcef(lat, lon);
      let bestSep = Infinity;
      let bestName = '';
      let bestAz = 0;
      let bestEl = 0;
      for (let i = 0; i < arr.length; i++) {
        const s = arr[i];
        if (!s) continue;
        const la = lookFromObserver(s, obs, basis);
        if (la.el <= -5 * DEG) continue;
        const sep = angularSeparation(obsAz, obsEl, la.az, la.el);
        if (sep < bestSep) {
          bestSep = sep;
          bestName = names[i] ?? String(i);
          bestAz = la.az;
          bestEl = la.el;
        }
      }
      results.push({ lat, lon, sep: bestSep, sat: bestName, pAz: bestAz, pEl: bestEl });
    }
  }
  results.sort((a, b) => a.sep - b.sep);
  console.log('\nClosest 10 grid points (where a sat best matches the observed boresight):');
  for (const r of results.slice(0, 10)) {
    console.log(
      `  lat=${r.lat} lon=${r.lon} sep=${(r.sep * RAD).toFixed(2)} deg  sat=${r.sat} ` +
        `predAz=${(r.pAz * RAD).toFixed(1)} predEl=${(r.pEl * RAD).toFixed(1)}`
    );
  }
  console.log(`\nmin separation over box: ${(results[0].sep * RAD).toFixed(2)} deg`);
  if (results[0].sep * RAD < 5) {
    console.log('=> convention MATCHES (a sat is near the boresight near the true location)');
  } else if (results[0].sep * RAD < 30) {
    console.log('=> partial match — possible but loose; may need convention tweak');
  } else {
    console.log('=> NO sat near the boresight anywhere in the box — the dish az/el are in a different frame');
    console.log('   (need ned2dishQuaternion -> NED transform, or a sign/offset convention fix)');
  }
  process.exit(0);
})();
