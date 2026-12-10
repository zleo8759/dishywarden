// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Visible satellite computation: TLE → SGP4 → az/el/range for all satellites
 * visible from a given observer position. Cached 30 s (satellites move slowly;
 * TLE data is separately cached for 2 h).
 *
 * The dish gRPC exposes no satellite direction or ID, so we cannot identify
 * which satellite is "serving" — the "best" candidate is simply the one with
 * the closest slant range (highest elevation is a secondary sort), among those
 * that can serve a dish (geo.ts canServeDish) and, when the dish's obstruction
 * map is available, lie inside its field of view on an unobstructed cell
 * (serving-mask.ts).
 */
import { fetchStarlinkTle, getTleInfo } from '../tle/fetcher.js';
import type { TleEntry } from '../tle/fetcher.js';
import {
  buildSatrecs,
  gmstFor,
  satEcefAt,
  siteEcef,
  satNorad,
  enuBasisEcef,
  lookFromObserver,
  canServeDish,
} from '../position/geo.js';
import type { SatRec } from '../position/geo.js';
import { judge, type MaskVerdict, type ServingMask } from './serving-mask.js';

export interface VisibleSat {
  /** Satellite name from TLE (e.g. "STARLINK-3801") */
  name: string;
  /** NORAD catalog number extracted from TLE line 1 columns 3–7 */
  noradId: string;
  /** Azimuth degrees (0 = N, 90 = E, clockwise) */
  az: number;
  /** Elevation degrees (0 = horizon, 90 = zenith) */
  el: number;
  /** Slant range km */
  rangeKm: number;
  /** Best candidate flag (closest approach) */
  isBest: boolean;
  /** Cannot be serving a dish (deorbiting, raising its orbit, or a
   *  Direct-to-Cell satellite): never the best candidate. */
  nonServing: boolean;
  /** This dish's view of it (serving-mask.ts): outside its field of view or
   *  on an obstructed cell of its map is never the best candidate. 'ok' when
   *  no mask is available. */
  view: MaskVerdict;
}

export interface VisibleResult {
  satellites: VisibleSat[];
  observer: { lat: number; lon: number };
  totalVisible: number;
  /** Satellites above the horizon (any elevation, any kind). */
  totalAboveHorizon: number;
  totalTle: number;
  computedAt: number;
  /** Time since the TLE set was last updated (ms). */
  tleAgeMs: number;
  /** When the TLE set was last updated (epoch ms), null when unknown. */
  tleUpdatedAt: number | null;
  /** live | cache | snapshot (tle/fetcher.ts), null when unknown. */
  tleSource: string | null;
}

interface CacheEntry {
  at: number;
  key: string;
  result: VisibleResult;
}

const CACHE_TTL_MS = 30_000; // 30 s satellite position cache

// Minimum elevation for a satellite to count as "visible" on the radar. The
// dish's useful horizon sits above the geometric horizon (obstructions, trees,
// the dish's own low-elevation mask), so satellites at single-digit elevation
// aren't worth showing — 25° keeps the radar to sats high enough to matter.
const MIN_ELEVATION_DEG = 25;

let _cache: CacheEntry | null = null;

/**
 * Compute visible satellites from a given observer position.
 * Returns null if TLE data is unavailable.
 */
export async function getVisibleSatellites(
  lat: number,
  lon: number,
  limit = 100,
  mask: ServingMask | null = null,
): Promise<VisibleResult | null> {
  // Round to 0.01° for cache key (≈1 km, good enough for 30 s cache)
  const rLat = Math.round(lat * 100) / 100;
  const rLon = Math.round(lon * 100) / 100;
  const cacheKey = `${rLat},${rLon},${limit},${mask ? `${mask.key}@${mask.ts}` : ''}`;

  if (_cache && _cache.key === cacheKey && Date.now() - _cache.at < CACHE_TTL_MS) {
    return _cache.result;
  }

  // Fetch TLE data (2 h in-memory + on-disk cache inside fetchStarlinkTle)
  const entries: TleEntry[] = await fetchStarlinkTle();
  if (!entries || entries.length === 0) return null;

  const tle = getTleInfo();
  const { satrecs, names } = buildSatrecs(entries);

  const now = Date.now();
  const gmst = gmstFor(now);
  const obs = siteEcef(lat, lon, 0);
  const basis = enuBasisEcef(lat, lon);

  const visible: {
    satrec: SatRec;
    name: string;
    noradId: string;
    az: number;
    el: number;
    rangeKm: number;
    nonServing: boolean;
    view: MaskVerdict;
  }[] = [];
  let aboveHorizon = 0;

  for (let i = 0; i < satrecs.length; i++) {
    const ecef = satEcefAt(satrecs[i], now, gmst);
    if (!ecef) continue; // decayed or unavailable

    const look = lookFromObserver(ecef, obs, basis);
    const elDeg = (look.el * 180) / Math.PI;
    if (elDeg >= 0) aboveHorizon++;
    if (elDeg < MIN_ELEVATION_DEG) continue; // below the minimum elevation (25°)

    visible.push({
      satrec: satrecs[i],
      name: names[i] || 'UNKNOWN',
      noradId: satNorad(satrecs[i]),
      az: ((look.az * 180) / Math.PI + 360) % 360, // normalize to 0–360
      el: elDeg,
      rangeKm: look.range,
      nonServing: !canServeDish(names[i] || '', ecef),
      view: judge(mask, look.az, look.el),
    });
  }

  // Sort sats that can serve a dish first, then by closest range (ascending),
  // secondary by highest elevation (descending).
  const usable = (v: { nonServing: boolean; view: MaskVerdict }) =>
    !v.nonServing && v.view === 'ok';
  visible.sort((a, b) => {
    if (usable(a) !== usable(b)) return usable(a) ? -1 : 1;
    if (a.nonServing !== b.nonServing) return a.nonServing ? 1 : -1;
    if (Math.abs(a.rangeKm - b.rangeKm) > 1) return a.rangeKm - b.rangeKm;
    return b.el - a.el;
  });

  const topN = visible.slice(0, Math.min(limit, visible.length));

  const result: VisibleResult = {
    satellites: topN.map((v, i) => ({
      name: v.name,
      noradId: v.noradId,
      az: Math.round(v.az * 10) / 10,
      el: Math.round(v.el * 10) / 10,
      rangeKm: Math.round(v.rangeKm * 10) / 10,
      isBest: i === 0 && usable(v),
      nonServing: v.nonServing,
      view: v.view,
    })),
    observer: { lat: rLat, lon: rLon },
    totalVisible: visible.length,
    totalAboveHorizon: aboveHorizon,
    totalTle: entries.length,
    computedAt: now,
    tleAgeMs: tle ? Math.max(0, now - tle.updatedAt) : 0,
    tleUpdatedAt: tle?.updatedAt ?? null,
    tleSource: tle?.source ?? null,
  };

  _cache = { at: Date.now(), key: cacheKey, result };
  return result;
}
