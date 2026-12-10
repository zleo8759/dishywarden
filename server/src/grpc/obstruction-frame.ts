// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import type { ObstructionMap } from './client.js';

/** The dish's pointing direction: boresight azimuth (deg clockwise from
 *  north) and elevation (deg above the horizon). */
export interface Attitude {
  azDeg: number;
  elDeg: number;
}

const DEG = Math.PI / 180;
type Vec = [number, number, number]; // east, north, up

const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
function unit(a: Vec): Vec {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** Does this map need resampling before the zenith-centred, north-up,
 *  rim-at-horizon consumers can read it? */
export function needsEarthFrame(map: ObstructionMap): boolean {
  if (map.referenceFrame === 'FRAME_UT') return true;
  return map.maxThetaDeg !== undefined && map.maxThetaDeg !== 90;
}

/**
 * Resample an obstruction map into the frame every consumer assumes: a fisheye
 * of the sky with the zenith at the centre, north up, east right and the rim
 * at the horizon (elevation = 90° x (1 - r/R)).
 *
 * The dish's grid is a fisheye around its own axis out to `maxThetaDeg` (80°
 * on current firmware). With FRAME_UT that axis is the boresight and the top
 * of the grid points towards the boresight azimuth; with FRAME_EARTH it is the
 * zenith and the top is north. The UT convention was settled against the
 * Starlink app's obstruction view of a real dish (boresight 304° / 70°): of
 * the rotations and mirror images tried, only this one put the clear sky to
 * the north-east and the obstructions from south-east round to north-west,
 * as the app showed.
 *
 * Inverse mapping, nearest cell: each output cell looks up the source cell its
 * direction falls in, so the output has no holes. Sky outside the dish's view
 * (beyond maxThetaDeg) is -1, like any unmeasured cell. Returns a new map.
 */
export function toEarthFrame(map: ObstructionMap, attitude?: Attitude): ObstructionMap {
  const ut = map.referenceFrame === 'FRAME_UT';
  if (ut && !attitude) return map; // cannot place it; leave as reported
  const rows = map.rows;
  const cols = map.cols;
  const src = map.matrix;
  const cy = (rows - 1) / 2;
  const cx = (cols - 1) / 2;
  const R = Math.min(cy, cx);
  const maxTheta = (map.maxThetaDeg ?? 90) * DEG;

  const az = ut && attitude ? attitude.azDeg * DEG : 0;
  const el = ut && attitude ? attitude.elDeg * DEG : Math.PI / 2;
  // Dish axis, the grid's "up" (towards the boresight azimuth, perpendicular
  // to the axis) and its "right" (clockwise from up, seen from the dish).
  const n: Vec = [Math.cos(el) * Math.sin(az), Math.cos(el) * Math.cos(az), Math.sin(el)];
  const h: Vec = [Math.sin(az), Math.cos(az), 0];
  const hn = dot(h, n);
  const u = unit([h[0] - hn * n[0], h[1] - hn * n[1], h[2] - hn * n[2]]);
  const rt = cross(u, n);

  const matrix: number[][] = [];
  for (let r = 0; r < rows; r++) {
    const row: number[] = [];
    for (let c = 0; c < cols; c++) {
      const dx = c - cx;
      const dy = cy - r;
      const dist = Math.hypot(dx, dy);
      if (dist > R) {
        row.push(-1);
        continue;
      }
      const zen = (90 * DEG * dist) / R;
      const a = Math.atan2(dx, dy);
      const w: Vec = [Math.sin(zen) * Math.sin(a), Math.sin(zen) * Math.cos(a), Math.cos(zen)];
      const theta = Math.acos(Math.max(-1, Math.min(1, dot(w, n))));
      if (theta > maxTheta) {
        row.push(-1);
        continue;
      }
      const phi = Math.atan2(dot(w, rt), dot(w, u));
      const sd = (theta / maxTheta) * R;
      const sr = Math.round(cy - sd * Math.cos(phi));
      const sc = Math.round(cx + sd * Math.sin(phi));
      const v = src[sr]?.[sc];
      row.push(typeof v === 'number' && Number.isFinite(v) ? v : -1);
    }
    matrix.push(row);
  }
  return {
    ...map,
    matrix,
    referenceFrame: 'FRAME_EARTH',
    maxThetaDeg: 90,
    sourceFrame: map.referenceFrame ?? 'FRAME_EARTH',
    ...(ut && attitude
      ? { fov: { azDeg: attitude.azDeg, elDeg: attitude.elDeg, maxThetaDeg: maxTheta / DEG } }
      : {}),
  };
}

/** Boresight from a parsed status (alignmentStats first, then the top-level
 *  copies), or undefined when the dish does not report one. */
export function attitudeFromStatus(
  extra: Record<string, unknown> | undefined,
): Attitude | undefined {
  if (!extra) return undefined;
  const al = (extra.alignmentStats ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const azDeg = num(al.boresightAzimuthDeg) ?? num(extra.boresightAzimuthDeg);
  const elDeg = num(al.boresightElevationDeg) ?? num(extra.boresightElevationDeg);
  return azDeg !== undefined && elDeg !== undefined ? { azDeg, elDeg } : undefined;
}
