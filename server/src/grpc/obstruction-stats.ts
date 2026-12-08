// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import type { ObstructionMap } from './client.js';

/**
 * Aggregate the 123x123 obstruction matrix into the same two scalars the
 * frontend dome overlay shows: `overall` (mean in-circle obstruction 0..1) and
 * `clearPct` (fraction of in-circle cells with obstruction < 0.02). The grid is
 * a fisheye sky hemisphere centered at (cy,cx); cells beyond the inscribed
 * circle are "below horizon" and excluded so corner cells don't skew the mean.
 * Cells the dish never measured (-1, including the geostationary avoidance
 * band) are excluded too: both figures are shares of the MEASURED sky.
 *
 * Pure port of computeStats() in web/assets/js/components/obstruction-stats.js
 * (overall + clearPct only — the 8-direction breakdown stays client-side live).
 * Kept in lockstep so the persisted history chart matches the live overlay.
 */
export function computeObstructionStats(map: ObstructionMap): {
  overall: number;
  clearPct: number;
} {
  const rows = map?.rows || 123;
  const cols = map?.cols || 123;
  const m = map?.matrix || [];
  const cy = (rows - 1) / 2;
  const cx = (cols - 1) / 2;
  const R = Math.min(cy, cx);
  let sum = 0;
  let count = 0;
  let clear = 0;
  for (let r = 0; r < rows; r++) {
    const row = m[r] || [];
    for (let c = 0; c < cols; c++) {
      const v = row[c];
      const dx = c - cx;
      const dy = -(r - cy);
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist > R) continue; // below horizon -> exclude
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) continue;
      sum += v;
      count++;
      if (v < 0.02) clear++;
    }
  }
  return {
    overall: count ? sum / count : 0,
    clearPct: count ? clear / count : 0,
  };
}
