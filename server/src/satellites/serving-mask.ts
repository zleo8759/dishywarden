// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Which directions a satellite can serve this dish from: inside the dish's
 * field of view and not on an obstructed cell of its obstruction map.
 *
 * The dish names no serving satellite, so the radar's best candidate and the
 * switch prediction pick one from orbital geometry. Without this mask that is
 * the closest satellite above 25° anywhere in the sky, including ones behind
 * the dish or behind the tree its own map shows. With it, those are left out.
 *
 * Built from the device's obstruction map after obstruction-frame.ts has put
 * it north-up with the rim at the horizon. A FRAME_UT map also carries the
 * dish's boresight and how far off it the dish maps (max_theta, 80° on current
 * firmware), which is the field of view used here. Unmeasured cells (-1) are
 * allowed: most of a young map is unmeasured, and it says nothing about them.
 * No map, or one still in the dish's frame, gives no mask (no filtering).
 */
import type { ObstructionMap } from '../grpc/client.js';
import { obstructionMapProvider } from '../grpc/providers.js';
import { deviceRegistry } from '../config/devices.js';
import { getActiveDeviceGroupId } from '../db/dao.js';
import { angularSeparation } from '../position/geo.js';

/** A cell at or above this obstruction level counts as blocked. Real maps
 *  are close to two-valued (clear near 0, blocked near 1). */
export const BLOCKED_LEVEL = 0.5;

export interface ServingMask {
  /** Stable per device: cache key for the per-tick picks made with it. */
  key: string;
  /** Fetch time of the map behind it. */
  ts: number;
  matrix: number[][];
  /** Boresight (radians) and field-of-view half-angle (radians), when known. */
  fov: { az: number; el: number; maxTheta: number } | null;
}

export type MaskVerdict = 'ok' | 'outOfView' | 'obstructed';

const DEG = Math.PI / 180;

/** Build a mask from a north-up obstruction map; null if it is not one. */
export function maskFromMap(
  map: ObstructionMap | null | undefined,
  key: string,
): ServingMask | null {
  if (!map || !Array.isArray(map.matrix) || !map.matrix.length) return null;
  // Still in the dish's frame (no boresight to place it): directions unknown.
  if (map.referenceFrame === 'FRAME_UT') return null;
  const fov = map.fov
    ? { az: map.fov.azDeg * DEG, el: map.fov.elDeg * DEG, maxTheta: map.fov.maxThetaDeg * DEG }
    : null;
  return { key, ts: map.ts, matrix: map.matrix, fov };
}

/** Obstruction level of the map cell a direction falls in (radians), -1 when
 *  unmeasured or outside the grid. Same fisheye as the frontend's sampleMatrix:
 *  zenith at the centre, north up, rim at the horizon. */
export function cellAt(matrix: number[][], az: number, el: number): number {
  const rows = matrix.length;
  const cols = matrix[0]?.length ?? rows;
  const cy = (rows - 1) / 2;
  const cx = (cols - 1) / 2;
  const R = Math.min(cy, cx);
  const dist = (R * (90 - el / DEG)) / 90;
  if (dist < 0 || dist > R) return -1;
  const r = Math.round(cy - dist * Math.cos(az));
  const c = Math.round(cx + dist * Math.sin(az));
  const v = matrix[r]?.[c];
  return typeof v === 'number' && Number.isFinite(v) ? v : -1;
}

/** Can a satellite at (az, el) (radians) serve this dish? */
export function judge(mask: ServingMask | null, az: number, el: number): MaskVerdict {
  if (!mask) return 'ok';
  if (mask.fov && angularSeparation(az, el, mask.fov.az, mask.fov.el) > mask.fov.maxTheta) {
    return 'outOfView';
  }
  return cellAt(mask.matrix, az, el) >= BLOCKED_LEVEL ? 'obstructed' : 'ok';
}

/**
 * The current device's mask, from the shared (120 s cached) obstruction map.
 * Never throws and never waits long: a map that is not ready within `waitMs`
 * gives null, so the satellite views fall back to unfiltered picks.
 */
export async function getServingMask(waitMs = 3000): Promise<ServingMask | null> {
  if (!deviceRegistry.getActiveSpec()) return null;
  const key = getActiveDeviceGroupId() ?? '';
  let timer: NodeJS.Timeout | undefined;
  try {
    const map = await Promise.race([
      obstructionMapProvider(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), waitMs);
      }),
    ]);
    return maskFromMap(map, key);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
