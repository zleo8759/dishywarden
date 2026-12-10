// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Pure forward model for position estimation: TLE -> SGP4 -> satellite ECEF,
 * plus the spherical-Earth geometry (observer ECEF, ENU basis, az/el, angular
 * separation) used by the estimator's residual + matching.
 *
 * Only SGP4 propagation (twoline2satrec / propagate / gstime / eciToEcf) comes
 * from satellite.js. The local geometry is hand-written and spherical so the
 * residual (observed LOS vs predicted LOS) is self-consistent (the same model
 * generates both sides). The dish's az/el is absolute (attitude filter
 * converged on live hardware); any constant frame error is absorbed by the
 * solver's azOff/elOff free parameters, so no quaternion transform is needed
 * for the core solve.
 */
import { twoline2satrec, propagate, gstime, eciToEcf, geodeticToEcf } from 'satellite.js';
import type { TleEntry } from '../tle/fetcher.js';
import type { SatEcefCache, Vec3 } from './types.js';

export const EARTH_RADIUS_KM = 6371; // mean radius (spherical model)
export type SatRec = ReturnType<typeof twoline2satrec>;
export type Gmst = ReturnType<typeof gstime>;

// --- satrec cache (keyed by a TLE-content hash so a refresh rebuilds) ---
let satrecCache: { hash: string; satrecs: SatRec[]; names: string[] } | null = null;

/** Cheap but change-sensitive hash over a TleEntry[] (samples first/mid/last). */
function tleHash(entries: TleEntry[]): string {
  let s = `${entries.length}|`;
  const idx = [0, Math.floor(entries.length / 2), entries.length - 1];
  for (const i of idx) {
    const e = entries[i];
    if (e) s += `${e.l1.slice(0, 24)}${e.l2.slice(2, 12)}`;
  }
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return String(h);
}

/** Build + cache satrec[] from the (cached) TLE set. */
export function buildSatrecs(entries: TleEntry[]): {
  satrecs: SatRec[];
  names: string[];
  hash: string;
} {
  const hash = tleHash(entries);
  if (satrecCache && satrecCache.hash === hash) {
    return { satrecs: satrecCache.satrecs, names: satrecCache.names, hash };
  }
  const satrecs: SatRec[] = [];
  const names: string[] = [];
  for (const e of entries) {
    try {
      satrecs.push(twoline2satrec(e.l1, e.l2));
      names.push(e.n);
    } catch {
      // skip a malformed TLE entry
    }
  }
  satrecCache = { hash, satrecs, names };
  return { satrecs, names, hash };
}

/** Greenwich mean sidereal time (radians) for a UTC epoch ms. */
export function gmstFor(tMs: number): Gmst {
  return gstime(new Date(tMs));
}

/**
 * Lowest altitude (km) of a satellite that can be serving. Starlink's working
 * shells are at about 340-570 km; below 300 km a satellite is being deorbited
 * or is still raising its orbit after launch. Those are the closest satellites
 * in the sky, so a closest-range pick would otherwise choose them (the TLE set
 * holds a couple of hundred at any time).
 */
export const MIN_SERVING_ALT_KM = 300;

/** Altitude (km) of an ECEF position above the spherical Earth used here. */
export function altitudeKm(ecef: Vec3): number {
  return Math.hypot(ecef.x, ecef.y, ecef.z) - EARTH_RADIUS_KM;
}

/**
 * Whether a satellite can be serving a dish: at a working altitude, and not a
 * Direct-to-Cell satellite (named "... [DTC]" in the TLE set, about 360 km
 * up), which serves phones rather than dishes. Both kinds are among the
 * closest in the sky, so a closest-range pick must leave them out.
 */
export function canServeDish(name: string, ecef: Vec3): boolean {
  return altitudeKm(ecef) >= MIN_SERVING_ALT_KM && !name.includes('[DTC]');
}

/** Propagate one sat to ECEF (km) at UTC ms; null if decayed/unavailable. */
export function satEcefAt(satrec: SatRec, tMs: number, gmst: Gmst): Vec3 | null {
  const pv = propagate(satrec, new Date(tMs), { communityDecayCheckEnabled: true });
  if (!pv || !pv.position) return null; // null/decayed sats propagate to {position:false}
  const ecf = eciToEcf(pv.position, gmst);
  return { x: ecf.x, y: ecf.y, z: ecf.z };
}

// --- spherical-Earth geometry (self-consistent with the 3-D residual) ---

/** Observer ECEF (km) for a geodetic (deg) + altitude (km), spherical Earth. */
export function observerEcef(latDeg: number, lonDeg: number, altKm: number): Vec3 {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const r = EARTH_RADIUS_KM + altKm;
  const cl = Math.cos(lat);
  const sl = Math.sin(lat);
  const co = Math.cos(lon);
  const so = Math.sin(lon);
  return { x: r * cl * co, y: r * cl * so, z: r * sl };
}

/**
 * Observer ECEF (km) on the WGS84 ellipsoid, for looking at REAL satellite
 * positions (the visible-sat radar, switch prediction). observerEcef() puts a
 * geodetic latitude on a sphere, which is 16-21 km off the true ground point
 * at mid latitudes: 1-3° of error in a satellite's az/el, and at 40° N about
 * one closest-range pick in nine went to a different satellite. The position
 * estimator keeps the spherical model (its residual is self-consistent).
 */
export function siteEcef(latDeg: number, lonDeg: number, altKm: number): Vec3 {
  const p = geodeticToEcf({
    latitude: (latDeg * Math.PI) / 180,
    longitude: (lonDeg * Math.PI) / 180,
    height: altKm,
  } as Parameters<typeof geodeticToEcf>[0]);
  return { x: p.x, y: p.y, z: p.z };
}

/** NORAD catalog number of a parsed TLE, read from the satrec itself so it can
 *  never fall out of step with the entries array. */
export function satNorad(satrec: SatRec): string {
  const n = String((satrec as { satnum?: unknown }).satnum ?? '').trim();
  return n || '—';
}

/** ENU basis columns (E, N, U) in ECEF for a geodetic observer (deg). */
export function enuBasisEcef(
  latDeg: number,
  lonDeg: number,
): {
  e: Vec3;
  n: Vec3;
  u: Vec3;
} {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const sl = Math.sin(lat);
  const cl = Math.cos(lat);
  const so = Math.sin(lon);
  const co = Math.cos(lon);
  return {
    e: { x: -so, y: co, z: 0 },
    n: { x: -sl * co, y: -sl * so, z: cl },
    u: { x: cl * co, y: cl * so, z: sl },
  };
}

/** ENU unit vector [E,N,U] for an az/el (radians; az clockwise from north). */
export function enuUnit(az: number, el: number): Vec3 {
  const ce = Math.cos(el);
  return { x: ce * Math.sin(az), y: ce * Math.cos(az), z: Math.sin(el) };
}

/**
 * Predicted az/el/range of a satellite (ECEF km) as seen from an observer
 * ECEF + ENU basis. az clockwise from north, el above horizon (radians),
 * range in km. Derived from the (satEcef - obs) vector projected onto ENU.
 */
export function lookFromObserver(
  satEcef: Vec3,
  obs: Vec3,
  basis: { e: Vec3; n: Vec3; u: Vec3 },
): { az: number; el: number; range: number } {
  const d = { x: satEcef.x - obs.x, y: satEcef.y - obs.y, z: satEcef.z - obs.z };
  const range = Math.hypot(d.x, d.y, d.z);
  const e = d.x * basis.e.x + d.y * basis.e.y + d.z * basis.e.z;
  const n = d.x * basis.n.x + d.y * basis.n.y + d.z * basis.n.z;
  const u = d.x * basis.u.x + d.y * basis.u.y + d.z * basis.u.z;
  const el = Math.atan2(u, Math.hypot(e, n));
  const az = Math.atan2(e, n); // east over north -> clockwise from north
  return { az, el, range };
}

/** Angular separation (radians) between two (az, el) directions, via 3-D dot. No wraparound. */
export function angularSeparation(az1: number, el1: number, az2: number, el2: number): number {
  const a = enuUnit(az1, el1);
  const b = enuUnit(az2, el2);
  const dot = a.x * b.x + a.y * b.y + a.z * b.z;
  return Math.acos(Math.min(1, Math.max(-1, dot)));
}

/**
 * Build (or extend) the per-time sat-ECEF cache. Reused across all solver
 * rounds since SGP4 positions are fixed per (sat, t). Invalidated by tleHash.
 */
export function buildEcefCache(
  satrecs: SatRec[],
  times: number[],
  tleHash: string,
  prev?: SatEcefCache,
): SatEcefCache {
  if (prev && prev.tleHash === tleHash) {
    for (const t of times) {
      if (!prev.byT.has(t)) prev.byT.set(t, propagateAllAt(satrecs, t));
    }
    return prev;
  }
  const byT = new Map<number, (Vec3 | null)[]>();
  for (const t of times) byT.set(t, propagateAllAt(satrecs, t));
  return { tleHash, byT };
}

/** Propagate every satrec to ECEF at one time (one gmst computation). */
function propagateAllAt(satrecs: SatRec[], tMs: number): (Vec3 | null)[] {
  const gmst = gmstFor(tMs);
  const out: (Vec3 | null)[] = new Array(satrecs.length);
  for (let i = 0; i < satrecs.length; i++) out[i] = satEcefAt(satrecs[i], tMs, gmst);
  return out;
}
