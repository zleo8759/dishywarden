// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import type { DishState } from '../dish/state.js';
import { deviceRegistry } from '../config/devices.js';
import {
  attitudeFromStatus,
  needsEarthFrame,
  toEarthFrame,
  type Attitude,
} from './obstruction-frame.js';
import {
  createSshDishStatusProvider,
  createSshObstructionMapProvider,
  createSshDishHistoryProvider,
} from './ssh-providers.js';
import {
  createAgentDishStatusProvider,
  createAgentObstructionMapProvider,
  createAgentDishHistoryProvider,
} from './agent-providers.js';

/**
 * Normalized Dishy status. Hides firmware field differences and serves as the
 * single contract for collector / storage / broadcast. Maps to metric_raw and
 * docs/phase1-scope-gaps.md.
 */

/** A connected mesh router (from get_status connectedRouters + downstreamRouters). */
export interface RouterInfo {
  name: string;
  role?: string; // CONTROLLER | NODE | ...
  lastSeenMs?: number | null; // downstreamRouters lastSeen (int64 ns -> ms); null if unknown
}

/** One entry of dishGetStatus.dishIssues. Extra keys are firmware-variant. */
export interface DishIssue {
  type: string;
  [key: string]: unknown;
}

export interface DishStatus {
  ts: number;
  deviceId?: string;
  uptimeS?: number;
  downlinkBps?: number;
  uplinkBps?: number;
  popPingLatencyMs?: number;
  popPingDropRate?: number;
  currentlyObstructed?: boolean;
  fractionObstructed?: number;
  snr?: number;
  temperature?: number;
  power?: number;
  alerts?: Record<string, boolean>; // thermalThrottle/motorsStow/...
  routers?: RouterInfo[]; // connected mesh routers (membership = connectedRouters)
  // --- health fields read by the alert rules. All optional: absent means the
  // dish did not report it (proto3 omits zero/false), never a made-up default. ---
  /** Connection state derived from the sample (dish/state.ts); the dish has no state enum. */
  state?: DishState;
  /** Power-supply temperature, °C. The dish temperature is `temperature`. */
  psuTemperature?: number;
  /** gpsStats.gpsValid. False when the dish reports gpsStats without a valid
   *  fix; undefined when it reports no gpsStats at all. */
  gpsValid?: boolean;
  /** gpsStats.gpsSats — satellites used for the fix (0 when gpsStats omits it). */
  gpsSats?: number;
  /** Negotiated Ethernet speed, Mbps. */
  ethSpeedMbps?: number;
  /** Seconds until the next scheduled satellite slot (0/absent = scheduled now). */
  secondsToFirstNonemptySlot?: number;
  /** alignmentStats.attitudeEstimationState, e.g. FILTER_CONVERGED. */
  attitudeEstimationState?: string;
  /** Service class: STANDARD / RESTRICTED / SUSPENDED / ... */
  classOfService?: string;
  /** Why service is disabled: NOT_ACTIVATED / SERVICE_RESTRICTED / ACCOUNT_SUSPENDED / ... */
  disablementCode?: string;
  /** Issues the dish itself lists; `type` is e.g. SERVICE_RESTRICTION. */
  dishIssues?: DishIssue[];
  extra?: Record<string, unknown>; // fallback for firmware-variant fields
}

export type DishStatusProvider = () => Promise<DishStatus>;

/**
 * 123x123 obstruction map. Served on demand (not every poll) since it is large
 * and changes slowly. Values are 0..1 (0 = clear sky, 1 = fully obstructed),
 * or -1 for a cell the dish has not measured (consumers skip those).
 * avgSnr is the mean of valid (>= 0) SNR measurements, only when the grid is in
 * dB; firmware that sends a normalized 0..1 grid leaves it undefined.
 */
export interface ObstructionMap {
  ts: number;
  rows: number; // 123
  cols: number; // 123
  matrix: number[][]; // [row][col]
  avgSnr?: number; // average SNR in dB (from valid measurements)
  minElevationDeg?: number; // dish-reported, informational
  maxThetaDeg?: number; // zenith angle at the grid rim, informational
  referenceFrame?: string; // FRAME_EARTH (north-up) | FRAME_UT (dish-relative)
  snrScale?: 'normalized' | 'db'; // how the SNR grid was read
  sourceFrame?: string; // frame the dish sent, when the matrix was resampled to FRAME_EARTH
  /** The dish's field of view used for the resample: its boresight and how far
   *  off it the dish maps (the original max_theta). Set for FRAME_UT maps. */
  fov?: { azDeg: number; elDeg: number; maxThetaDeg: number };
}

export type ObstructionMapProvider = () => Promise<ObstructionMap>;

/**
 * Rolling per-second dish history buffer (get_history). Served on demand via
 * /api/dish/history (not stored — it would explode metric_raw). `current` is
 * the ring write index; newest sample is at index `current-1`. `sampleTs`
 * aligns 1:1 with each array.
 *
 * `outages` + `eventLog` are the dish's own structured event arrays, carried
 * alongside the ring. The collector persists each as an alert_event (deduped by
 * start time) so the fault-alarm page can surface the dish's reported outages, not
 * just the collector's inferred ones.
 */

/** A get_history outages[] entry (the dish's own outage log). Field names are
 *  probed defensively in parseDishHistory — there are no .proto files in-repo,
 *  so the exact keys are discovered at runtime. `raw` preserves the original
 *  entry for the raw-JSON viewer. */
export interface DishOutage {
  startMs: number; // epoch ms (start timestamp * 1000)
  durationMs: number; // outage duration
  endMs: number; // startMs + durationMs
  cause: string; // raw cause/triggered string (e.g. 'OBSTRUCTION')
  raw: Record<string, unknown>;
}

/** A get_history eventLog[] entry (dish-side events). Probed defensively; `raw`
 *  preserves the original for the viewer. */
export interface DishEventLogEntry {
  ts: number; // epoch ms
  eventType: string; // raw event_type
  message: string; // raw message if present
  raw: Record<string, unknown>;
}

export interface DishHistory {
  ts: number;
  current: number;
  capacity: number;
  downlinkBps: number[];
  uplinkBps: number[];
  powerIn: number[];
  popPingLatencyMs: number[];
  popPingDropRate: number[];
  unstable: boolean[];
  sampleTs: number[];
  outages?: DishOutage[];
  eventLog?: DishEventLogEntry[];
}

export type DishHistoryProvider = () => Promise<DishHistory>;

/** Lazily build a provider once and reuse it — the TTL-cached obstruction /
 *  history providers MUST stay stable across calls or their cache never
 *  persists. Built on first use (after the DB is open); a live hot-swap is
 *  reflected via the registry's per-call runner + versioned cache, never by
 *  re-instantiating the provider here. */
function lazy<T>(make: () => T): () => T {
  let v: T | undefined;
  return () => v ?? (v = make());
}

const sshStatus = lazy(createSshDishStatusProvider);
const sshObstruction = lazy(createSshObstructionMapProvider);
const sshHistory = lazy(createSshDishHistoryProvider);
const agentStatus = lazy(createAgentDishStatusProvider);
const agentObstruction = lazy(createAgentObstructionMapProvider);
const agentHistory = lazy(createAgentDishHistoryProvider);

/**
 * Create a status provider. Returns ONE dispatch closure that, per call, reads
 * the live registry spec — so a hot-swap (group add/edit/activate) is picked up
 * on the next poll without re-creating the provider:
 *   null       -> throws (no active group — the collector is idle, so this path
 *                is only reached if an unguarded caller invokes it; callers
 *                gate on spec first)
 *   agent      -> HTTP proxy of the agent's /api/status
 *   grpc       -> native grpc-js straight to the dish (bundled descriptor set)
 *   ssh        -> grpcurl run on the jump host
 *                (the registry picks the runner; the provider logic is shared)
 */
export function createDishStatusProvider(): DishStatusProvider {
  return async () => {
    const spec = deviceRegistry.getActiveSpec();
    if (!spec) throw new Error('no active device group');
    const p = spec.method === 'agent' ? agentStatus() : sshStatus();
    return p();
  };
}

/**
 * Create an obstruction-map provider (served via /api/obstruction, polled).
 * Same per-call dispatch: throws on null / agent HTTP proxy / grpcurl. The
 * grpcurl + agent variants are versioned-TTL-cached, so a hot-swap flushes the
 * old map at once. Callers gate on spec (the route returns errmock on null).
 */
export function createObstructionMapProvider(): ObstructionMapProvider {
  return async () => {
    const spec = deviceRegistry.getActiveSpec();
    if (!spec) throw new Error('no active device group');
    // An agent resamples its own map before serving it.
    if (spec.method === 'agent') return agentObstruction()();
    return earthFrame(await sshObstruction()());
  };
}

/** Resampled maps, keyed by the cached raw map object, so the dish's status is
 *  read once per fetched map (every 120 s), not on every provider call. */
const earthFrameCache = new WeakMap<ObstructionMap, ObstructionMap>();

/** Resample a dish-frame (FRAME_UT) or narrower-than-90° map into the
 *  zenith-centred north-up frame all consumers use (obstruction-frame.ts).
 *  FRAME_UT needs the dish's boresight, taken from a fresh get_status; if the
 *  status or its boresight is unavailable the map is returned as reported. */
async function earthFrame(map: ObstructionMap): Promise<ObstructionMap> {
  if (!needsEarthFrame(map)) return map;
  const hit = earthFrameCache.get(map);
  if (hit) return hit;
  let attitude: Attitude | undefined;
  if (map.referenceFrame === 'FRAME_UT') {
    try {
      attitude = attitudeFromStatus((await sshStatus()()).extra);
    } catch {
      /* no status: leave the map in the dish's frame */
    }
    if (!attitude) return map; // not cached: try again on the next call
  }
  const out = toEarthFrame(map, attitude);
  earthFrameCache.set(map, out);
  return out;
}

/** Drop the in-memory obstruction-map cache (the versioned TTL closure on each
 *  transport's provider) so the next fetch reloads from the dish. Called after
 *  dish_clear_obstruction_map — the dish's map just changed, so the cached copy
 *  is stale and must not be served for the rest of the 120s TTL. Only the active
 *  transport's provider holds a populated cache; invalidating the other is a
 *  harmless no-op. */
export function clearObstructionCache(): void {
  if (!deviceRegistry.getActiveSpec()) return; // no active group — no transport cache to drop
  sshObstruction().invalidate();
  agentObstruction().invalidate();
}

/**
 * Create a history provider (served via /api/dish/history, on demand). Same
 * per-call dispatch: throws on null / agent HTTP proxy / grpcurl get_history.
 * Callers gate on spec (the route returns errmock on null).
 */
export function createDishHistoryProvider(): DishHistoryProvider {
  return async () => {
    const spec = deviceRegistry.getActiveSpec();
    if (!spec) throw new Error('no active device group');
    const p = spec.method === 'agent' ? agentHistory() : sshHistory();
    return p();
  };
}
