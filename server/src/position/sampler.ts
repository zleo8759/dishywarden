// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Collects boresight observations + device seed info from the metric_raw
 * history. The dish's boresight az/el and deviceInfo (countryCode, utcOffsetS)
 * and gpsStats are persisted (deg / plain JSON) in extra_json by parsers.ts;
 * here they are read back, converted to radians, and decimated.
 */
import { queryRange } from '../db/dao.js';
import type { GeoBox, Observation } from './types.js';

const DEG = Math.PI / 180;

export interface DeviceSeed {
  countryCode: string | null;
  utcOffsetS: number | null;
  gps: { valid: boolean | null; sats: number | null; converged: boolean | null } | null;
}

export interface SampleWindow extends DeviceSeed {
  obs: Observation[];
}

function asNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Evenly-spaced decimation to <=max rows (preserves time spread). */
function decimate<T extends { ts: number }>(rows: T[], max: number): T[] {
  if (rows.length <= max) return rows;
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(rows[Math.round((i * (rows.length - 1)) / (max - 1))]);
  return out;
}

/** Read the metric window [from, to] -> boresight observations + device seed info. */
export function collectWindow(from: number, to: number, maxObs: number): SampleWindow {
  const rows = queryRange(from, to, 10000);
  let countryCode: string | null = null;
  let utcOffsetS: number | null = null;
  let gps: DeviceSeed['gps'] = null;
  const all: Observation[] = [];
  for (const r of rows) {
    if (!r.extra_json) continue;
    let ex: Record<string, unknown>;
    try {
      ex = JSON.parse(r.extra_json) as Record<string, unknown>;
    } catch {
      continue;
    }
    const azDeg = asNum(ex.boresightAzimuthDeg);
    const elDeg = asNum(ex.boresightElevationDeg);
    if (azDeg !== null && elDeg !== null) {
      all.push({ ts: r.ts, azObs: azDeg * DEG, elObs: elDeg * DEG });
    }
    // deviceInfo fields are captured flat into extra by parsers.ts; take the
    // first non-null (they are stable per boot, so any row suffices).
    if (countryCode === null && ex.countryCode !== undefined) countryCode = String(ex.countryCode);
    if (utcOffsetS === null && ex.utcOffsetS !== undefined) utcOffsetS = asNum(ex.utcOffsetS);
    // gpsStats captured as extra.gps = {...} by parsers.ts (no lat/lon, only
    // valid/sats/convergence -> a quality flag, not a seed).
    const g = ex.gps;
    if (gps === null && g && typeof g === 'object') {
      const go = g as Record<string, unknown>;
      gps = {
        valid: typeof go.gpsValid === 'boolean' ? go.gpsValid : null,
        sats: asNum(go.gpsSats),
        converged:
          typeof go.pntFilterConvergenceState === 'string'
            ? go.pntFilterConvergenceState === 'FILTER_CONVERGED'
            : null,
      };
    }
  }
  return { obs: decimate(all, maxObs), countryCode, utcOffsetS, gps };
}

// Country -> continental latitude band (degrees). Small map; an unknown country
// falls back to the global populated band. Longitude is constrained by the UTC
// offset (timezone), not by country.
const COUNTRY_LAT: Record<string, [number, number]> = {
  US: [24, 50],
  CA: [42, 70],
  GB: [50, 59],
  DE: [47, 55],
  FR: [42, 51],
  AU: [-44, -10],
  JP: [30, 46],
  CN: [18, 48],
  RU: [41, 70],
  BR: [-34, 5],
  IN: [6, 36],
  ZA: [-35, -22],
  MX: [14, 33],
  NZ: [-47, -34],
  KR: [33, 39],
  ID: [-11, 6],
  TH: [5, 20],
  VN: [8, 24],
  PH: [5, 19],
  CL: [-56, -17],
  AR: [-55, -22],
};
const GLOBAL_LAT: [number, number] = [-56, 70];

/** Build a coarse lat/lon box from deviceInfo country + UTC offset (seconds). */
export function countryBox(country: string | null, utcOffsetS: number | null): GeoBox | null {
  if (utcOffsetS === null || !Number.isFinite(utcOffsetS)) return null;
  // UTC offset hours -> central meridian: UTC-8 -> -120 deg longitude.
  const tzCenter = (utcOffsetS / 3600) * 15;
  const entry = country ? COUNTRY_LAT[country] : undefined;
  const lat: [number, number] = entry ?? GLOBAL_LAT;
  return {
    latMin: lat[0],
    latMax: lat[1],
    lonMin: tzCenter - 15,
    lonMax: tzCenter + 15,
  };
}

/** Parse the epoch (ms) from a TLE line 1; null if malformed. */
export function tleEpochMs(l1: string): number | null {
  // TLE L1: cols 19-20 (0-idx 18..20) = 2-digit year; 21-32 (20..32) = day-of-year.
  const yr = parseInt(l1.slice(18, 20), 10);
  const day = parseFloat(l1.slice(20, 32));
  if (!Number.isFinite(yr) || !Number.isFinite(day)) return null;
  const full = yr < 57 ? 2000 + yr : 1900 + yr; // pre-/post-1957 pivot
  return Date.UTC(full, 0, 1) + (day - 1) * 86_400_000;
}
