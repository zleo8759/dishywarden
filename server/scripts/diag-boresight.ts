// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Diagnostic: over the observation window, compare the variation of the
// *actual* boresight (mount direction, expected near-constant on a fixed dish)
// vs the *desired* boresight (commanded beam = satellite direction, expected to
// track the sat and vary). The field that varies meaningfully is the one the
// estimator must key off.
//   npx tsx scripts/diag-boresight.ts
import '../src/env.js';
import { queryRange } from '../src/db/dao.js';
import { fetchStarlinkTle } from '../src/tle/fetcher.js';
import { buildSatrecs, buildEcefCache, observerEcef, enuBasisEcef, lookFromObserver, angularSeparation } from '../src/position/geo.js';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

void (async () => {
  const now = Date.now();
  const rows = queryRange(now - 240_000, now, 10000);

  interface Pt { ts: number; aAz: number; aEl: number; dAz: number; dEl: number }
  const pts: Pt[] = [];
  for (const r of rows) {
    if (!r.extra_json) continue;
    let ex: Record<string, unknown>;
    try {
      ex = JSON.parse(r.extra_json) as Record<string, unknown>;
    } catch {
      continue;
    }
    // actual boresight (root-level, captured by parsers :102-103)
    const aAz = Number(ex.boresightAzimuthDeg);
    const aEl = Number(ex.boresightElevationDeg);
    // desired boresight (inside alignmentStats)
    const align = ex.alignmentStats as Record<string, unknown> | undefined;
    const dAz = Number(align?.desiredBoresightAzimuthDeg);
    const dEl = Number(align?.desiredBoresightElevationDeg);
    if (Number.isFinite(aAz) && Number.isFinite(dAz)) {
      pts.push({ ts: r.ts, aAz, aEl, dAz, dEl });
    }
  }
  if (!pts.length) {
    console.error('no rows with both boresight + desiredBoresight yet (need fresh data after parsers change + restart)');
    process.exit(1);
  }
  console.log(`${pts.length} samples over ${(pts[pts.length - 1].ts - pts[0].ts) / 1000}s`);

  const std = (xs: number[]) => {
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    return { mean: m, sd: Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length) };
  };
  const aAzS = std(pts.map((p) => p.aAz));
  const aElS = std(pts.map((p) => p.aEl));
  const dAzS = std(pts.map((p) => p.dAz));
  const dElS = std(pts.map((p) => p.dEl));
  console.log('\nactual boresight (mount):  az mean=' + aAzS.mean.toFixed(2) + ' sd=' + aAzS.sd.toFixed(2) + '  el mean=' + aElS.mean.toFixed(2) + ' sd=' + aElS.sd.toFixed(2));
  console.log('desired boresight (beam):  az mean=' + dAzS.mean.toFixed(2) + ' sd=' + dAzS.sd.toFixed(2) + '  el mean=' + dElS.mean.toFixed(2) + ' sd=' + dElS.sd.toFixed(2));

  // Sample ~8 timestamps evenly across the window
  const step = Math.max(1, Math.floor(pts.length / 8));
  console.log('\nts          actual(az,el)   desired(az,el)');
  for (let i = 0; i < pts.length; i += step) {
    const p = pts[i];
    console.log(`${p.ts}  a=(${p.aAz.toFixed(1)}, ${p.aEl.toFixed(1)})  d=(${p.dAz.toFixed(1)}, ${p.dEl.toFixed(1)})`);
  }

  // For each timestamp, at the candidate location lat=28 lon=-105, find the
  // nearest sat to the DESIRED boresight and print the separation. A continuous
  // small separation means the desired boresight tracks the sat there.
  const tle = await fetchStarlinkTle();
  const { satrecs, names, hash } = buildSatrecs(tle);
  const times = pts.filter((_, i) => i % step === 0).map((p) => p.ts);
  const cache = buildEcefCache(satrecs, times, hash);
  const obs = observerEcef(28, -105, 0);
  const basis = enuBasisEcef(28, -105);
  console.log('\n@ lat=28 lon=-105  — nearest sat to DESIRED boresight over time:');
  let ci = 0;
  for (let i = 0; i < pts.length; i += step) {
    const p = pts[i];
    const arr = cache.byT.get(p.ts);
    if (!arr) continue;
    let best = Infinity;
    let name = '';
    for (let j = 0; j < arr.length; j++) {
      const s = arr[j];
      if (!s) continue;
      const la = lookFromObserver(s, obs, basis);
      if (la.el <= -5 * DEG) continue;
      const sep = angularSeparation(p.dAz * DEG, p.dEl * DEG, la.az, la.el);
      if (sep < best) { best = sep; name = names[j] ?? String(j); }
    }
    console.log(`  ts=${p.ts}  desired=(${p.dAz.toFixed(1)},${p.dEl.toFixed(1)})  nearest sat=${name}  sep=${(best * RAD).toFixed(2)} deg`);
    ci++;
  }

  if (dAzS.sd > aAzS.sd * 2) {
    console.log('\n=> DESIRED boresight varies more (tracks the sat). Use desiredBoresight* for the estimator.');
  } else if (aAzS.sd > dAzS.sd * 2) {
    console.log('\n=> ACTUAL boresight varies more (unexpected). Investigate.');
  } else {
    console.log('\n=> both vary similarly; check the @-location nearest-sat separations to decide.');
  }
  process.exit(0);
})();
