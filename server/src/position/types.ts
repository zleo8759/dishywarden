// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Shared types for the position-estimation feature.
 *
 * Conventions:
 *   - All angles inside the solver are RADIANS; degrees only at the I/O
 *     boundary (DishStatus.extra, API response, DB row).
 *   - ECEF vectors are kilometres; ENU unit vectors are dimensionless.
 *   - Azimuth is clockwise from true north; elevation is above the horizon.
 */

/** 3-D vector (ECEF km, or an ENU unit vector — dimensionless in that case). */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** One boresight observation: UTC ms + dish-reported az/el (radians). */
export interface Observation {
  ts: number;
  azObs: number;
  elObs: number;
}

export type Quality = 'good' | 'fair' | 'poor' | 'no-data';

/** An observation matched to its nearest satellite (post-matching). */
export interface MatchedObs extends Observation {
  satIndex: number;
  satName: string;
  azPred: number; // radians, predicted az of the matched sat at the solution
  elPred: number; // radians
  rangeSat: number; // km, slant range
  angularErr: number; // radians, separation obs vs pred
}

/** A completed position estimate (API + WS payload, DB row source). */
export interface PositionEstimate {
  ts: number; // estimate time (epoch ms)
  lat: number; // degrees
  lon: number; // degrees
  alt: number | null; // meters (fixed 0 / gps alt; null = unknown)
  azOffset: number; // degrees, solved frame convention (absorbs the dish's signed az)
  elOffset: number; // degrees
  rmse: number; // radians, RMS angular residual
  quality: Quality;
  nObs: number;
  window: { start: number; end: number };
  tleAgeMs: number | null;
  seed: 'gps' | 'country' | 'multistart' | 'prev' | 'parked';
  matched: MatchedObs[]; // capped debug table (~50)
  jacobianRank: number;
  conditionNumber: number | null;
  gps: { valid: boolean; sats: number | null; converged: boolean } | null;
  /** Why the estimate is no-data (parked / no TLE / too few obs). Absent when real. */
  reason?: string;
}

/** Initial guess for the least-squares solver. */
export interface EstimateSeed {
  lat: number; // degrees
  lon: number; // degrees
  alt: number; // metres
  azOff: number; // radians
  elOff: number; // radians
  label: 'gps' | 'country' | 'multistart' | 'prev';
}

export interface EstimateOptions {
  maxIters: number;
  maxRounds: number;
  tol: number; // radians
  lambda: number; // LM damping init
  minHorizonDeg: number; // include sats with predicted el > this
  minObs: number; // minimum matched obs for a non-no-data estimate
}

/** Lat/lon bounding box (degrees) for the cold-start grid search. */
export interface GeoBox {
  latMin: number;
  latMax: number;
  lonMin: number;
  lonMax: number;
}

/**
 * Cached satellite ECEF positions keyed by observation time. Valid only for a
 * given TLE set; a TLE refresh must invalidate the whole cache (tleHash).
 */
export interface SatEcefCache {
  tleHash: string;
  byT: Map<number, (Vec3 | null)[]>; // tMs -> per-satIndex ECEF (null = decayed)
}
