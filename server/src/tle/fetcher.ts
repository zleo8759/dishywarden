// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Starlink TLE fetcher with on-disk cache + bundled snapshot fallback.
 *
 * Primary source: celestrak.org NORAD gp.php (Starlink group). The backend
 * proxies it because celestrak sends no CORS headers. celestrak also gates
 * repeat requests per IP ("data has not updated ... once every 2 hours"), so a
 * locked/failed fetch falls back to the last on-disk cache, then to a bundled
 * snapshot. The 3D view always has real orbits and auto-upgrades to fresh TLE
 * once celestrak allows (within ~2h).
 */
import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from '../paths.js';

const TLE_URL = 'https://celestrak.org/NORAD/elements/gp.php?GROUP=starlink&FORMAT=tle';
const TTL_MS = 2 * 60 * 60 * 1000; // celestrak refreshes ~every 2h
const FAIL_BACKOFF_MS = 5 * 60 * 1000; // don't hammer celestrak on failure
const FETCH_TIMEOUT_MS = 60_000;

// The writable TLE cache lives in the per-user data dir
// (~/.config/sl-monitor/data/tle_cache.txt). The bundled snapshot is a
// read-only shipped asset, still resolved file-relative from this module so it
// travels with the package regardless of cwd.
const CACHE_FILE = paths.tleCache;
const SNAPSHOT_FILE = join(import.meta.dirname, '..', '..', 'data', 'starlink_tle_snapshot.txt');

export interface TleEntry {
  n: string; // satellite name
  l1: string; // TLE line 1
  l2: string; // TLE line 2
}

let memCache: { at: number; entries: TleEntry[] } | null = null;
let lastFail = 0;

/** Where the TLE set in use came from and when it was last updated. */
export interface TleInfo {
  /** live: fetched from celestrak by this process; cache: the last fetch kept
   *  on disk; snapshot: the set shipped with the software. */
  source: 'live' | 'cache' | 'snapshot';
  /** When the set was fetched (live / cache). The shipped snapshot has no
   *  fetch time, so this is the newest element epoch in it. Epoch ms. */
  updatedAt: number;
}
let tleInfo: TleInfo | null = null;

/** Info about the set last returned by fetchStarlinkTle(); null before the
 *  first call or when no set could be loaded. */
export function getTleInfo(): TleInfo | null {
  return tleInfo;
}

/** Epoch of one element set (TLE line 1, columns 19-32: YYDDD.DDDDDDDD) as
 *  epoch ms, or null when the field is unreadable. */
export function tleEpochMs(line1: string): number | null {
  const yy = Number(line1.slice(18, 20));
  const day = Number(line1.slice(20, 32));
  if (!Number.isFinite(yy) || !Number.isFinite(day) || day < 1 || day >= 367) return null;
  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  return Date.UTC(year, 0, 1) + (day - 1) * 86_400_000;
}

/** Newest element epoch of a set. */
export function newestEpochMs(entries: TleEntry[]): number | null {
  let max: number | null = null;
  for (const e of entries) {
    const t = tleEpochMs(e.l1);
    if (t != null && (max === null || t > max)) max = t;
  }
  return max;
}

/** Parse 3-line TLE groups (name / line1 / line2) into entries. */
function parseTle(text: string): TleEntry[] {
  const lines = text.split(/\r?\n/);
  const out: TleEntry[] = [];
  for (let i = 0; i + 2 < lines.length; i += 3) {
    const n = lines[i]?.trim();
    const l1 = lines[i + 1]?.trim();
    const l2 = lines[i + 2]?.trim();
    if (n && l1?.startsWith('1 ') && l2?.startsWith('2 ')) {
      out.push({ n, l1, l2 });
    }
  }
  return out;
}

/** Load the last on-disk fetch, else the bundled snapshot. */
function loadDisk(): TleEntry[] {
  for (const f of [CACHE_FILE, SNAPSHOT_FILE]) {
    try {
      const entries = parseTle(readFileSync(f, 'utf8'));
      if (entries.length) {
        tleInfo =
          f === CACHE_FILE
            ? { source: 'cache', updatedAt: statSync(f).mtimeMs }
            : { source: 'snapshot', updatedAt: newestEpochMs(entries) ?? statSync(f).mtimeMs };
        return entries;
      }
    } catch {
      // file missing or unreadable
    }
  }
  return [];
}

async function fetchCelestrak(): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(TLE_URL, {
      signal: ctrl.signal,
      headers: {
        // celestrak rejects bare/default UAs; identify the client.
        'User-Agent': 'DishyWarden/0.1 (+starlink-monitor)',
        Accept: 'text/plain',
      },
    });
    if (!res.ok) {
      throw new Error(`celestrak TLE HTTP ${res.status}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

/** Fetch the Starlink TLE set: live (cached) -> on-disk -> bundled snapshot. */
export async function fetchStarlinkTle(): Promise<TleEntry[]> {
  if (memCache && Date.now() - memCache.at < TTL_MS) {
    return memCache.entries;
  }
  // Retry celestrak only outside the failure backoff window.
  if (Date.now() - lastFail >= FAIL_BACKOFF_MS) {
    try {
      const text = await fetchCelestrak();
      const entries = parseTle(text);
      if (entries.length) {
        memCache = { at: Date.now(), entries };
        tleInfo = { source: 'live', updatedAt: memCache.at };
        try {
          mkdirSync(paths.dataDir, { recursive: true });
          writeFileSync(CACHE_FILE, text);
        } catch {
          // non-fatal: cache write failed
        }
        return entries;
      }
    } catch {
      lastFail = Date.now();
    }
  }
  const disk = loadDisk();
  if (!disk.length) tleInfo = null;
  return disk;
}
