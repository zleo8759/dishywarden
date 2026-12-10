// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import type {
  DishStatus,
  ObstructionMap,
  DishHistory,
  DishOutage,
  DishEventLogEntry,
  DishIssue,
  RouterInfo,
} from './client.js';
import { deriveDishState } from '../dish/state.js';

/**
 * grpcurl JSON parsers for the Starlink dish, hardened against a live dish.
 *
 * Verified shapes (SpaceX.API.Device.Device/Handle, reflection mode):
 *   get_status  -> { apiVersion, dishGetStatus: { deviceInfo, deviceState:{uptimeS},
 *                   obstructionStats, alerts, downlinkThroughputBps, uplinkThroughputBps,
 *                   popPingLatencyMs, ... } }
 *   get_history -> { apiVersion, dishGetHistory: { current, popPingDropRate[], popPingLatencyMs[],
 *                   downlinkThroughputBps[], uplinkThroughputBps[], powerIn[], outages[], eventLog } }
 *   dish_get_obstruction_map -> { apiVersion, dishGetObstructionMap: { numRows, numCols, snr[15129],
 *                   minElevationDeg, ... } }
 *
 * Quirks absorbed: int64 fields (uptimeS, current) arrive as JSON strings; proto3 omits
 * false/zero fields; the request field names (get_status, get_history, dish_get_obstruction_map)
 * differ from the response field names (dishGetStatus, dishGetHistory, dishGetObstructionMap).
 * Fallback nests (resp.response.get_*) cover alternate grpcurl/JSON configs.
 */

/** Safe numeric coercion; int64-as-string, finite numbers, numeric strings -> number; else undefined. */
function asNum(v: unknown): number | undefined {
  if (v === null || v === undefined) return undefined;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** Safe boolean coercion; only actual booleans pass through (proto3 omits false fields). */
function asBool(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined;
}

/** Safe string coercion for id-like fields. */
function asStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0
    ? v
    : v !== undefined && v !== null
      ? String(v)
      : undefined;
}

/** Narrow an unknown to a record-like object, else an empty object (never undefined). */
function asObj(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

/** The first candidate that is actually an object, else an empty object. Used
 *  to pick a response's payload node: asObj() alone never returns null, so a
 *  `??` chain over asObj() calls would always stop at its first branch. */
function firstObj(...vals: unknown[]): Record<string, unknown> {
  for (const v of vals) {
    if (v !== null && typeof v === 'object') return v as Record<string, unknown>;
  }
  return {};
}

/** Coerce to a number array (missing/invalid entries -> 0). */
function numArr(v: unknown): number[] {
  return Array.isArray(v) ? (v as unknown[]).map((x) => asNum(x) ?? 0) : [];
}

/** Pick the first defined value from a list (camelCase / snake_case / nests). */
function first<T>(...vals: Array<T | undefined>): T | undefined {
  for (const v of vals) if (v !== undefined && v !== null) return v;
  return undefined;
}

/**
 * Per-pixel SNR -> 0..1 obstruction. Higher SNR = clearer sky. A negative SNR
 * (-1) marks a pixel the dish has never measured and stays -1 ("no data"):
 * sky it has not looked at yet, and the band around the geostationary arc
 * that Starlink never points into. Counting those as clear inflated "clear
 * view" and drew sky nobody measured as clear.
 *
 * Two scales exist. Current firmware sends a normalized 0..1 quality per pixel
 * (1 = full signal, 0 = obstructed; starlink-grpc-tools draws it the same
 * way). Reading that as dB against a 12 dB reference made every measured cell
 * at least 92 % obstructed (a real dish: map mean 0.3 -> 97.5 %, while the dish
 * itself reported 43 %). A grid whose largest measured value is <= 1.5 is taken
 * as normalized; anything larger keeps the dB reading (REF_SNR ~ clear sky).
 */
const REF_SNR_DB = 12;
const NORMALIZED_MAX = 1.5;
const OBSTRUCTION_NO_DATA = -1;
function snrToObstruction(snr: number, ref: number): number {
  if (!Number.isFinite(snr) || snr < 0) return OBSTRUCTION_NO_DATA;
  return Math.min(1, Math.max(0, 1 - snr / ref));
}

/** GPS epoch (1980-01-06) in Unix ms, less the 18 leap seconds since. */
const GPS_TO_UNIX_MS = 315_964_800_000 - 18_000;
/** An outage start in ms on either the Unix or the GPS clock (firmware is not
 *  documented on which). The two readings are ten years apart and an outage
 *  in the dish's ring is recent, so the one nearer to now is the right one. */
function outageEpochMs(ms: number): number {
  const now = Date.now();
  const gps = ms + GPS_TO_UNIX_MS;
  return Math.abs(gps - now) < Math.abs(ms - now) ? gps : ms;
}

/**
 * Parse a get_status response into the normalized DishStatus contract.
 * Throughput/ping/alerts/obstructionStats live directly under dishGetStatus;
 * deviceState holds only uptimeS on current firmware.
 */
export function parseDishStatus(resp: unknown): DishStatus {
  const r = asObj(resp);
  const response = asObj(r.response);
  const root = firstObj(r.dishGetStatus, response.get_status, r);

  const deviceState = asObj(root.deviceState);
  const obs = asObj(
    first(root.obstructionStats, root.obstruction_stats, deviceState.obstructionStats),
  );
  const alertsRaw = asObj(first(root.alerts, deviceState.alerts));
  const info = asObj(first(root.deviceInfo, root.device_info));

  // Alerts: keep only boolean-valued flags. Names like thermalThrottle /
  // thermalShutdown / motorsStow / mastNotNearby drive collector severity;
  // obstructionMapReset (a latched flag) is also carried through.
  const alerts: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(alertsRaw)) {
    const b = asBool(v);
    if (b !== undefined) alerts[k] = b;
  }

  const extra: Record<string, unknown> = {};
  if (r.apiVersion !== undefined) extra.apiVersion = asStr(r.apiVersion);
  if (info.softwareVersion !== undefined) extra.softwareVersion = info.softwareVersion;
  if (info.countryCode !== undefined) extra.countryCode = info.countryCode;
  if (info.hardwareVersion !== undefined) extra.hardwareVersion = info.hardwareVersion;
  if (info.bootcount !== undefined) extra.bootcount = info.bootcount;
  if (info.utcOffsetS !== undefined) extra.utcOffsetS = info.utcOffsetS;
  if (root.isSnrAboveNoiseFloor !== undefined)
    extra.isSnrAboveNoiseFloor = root.isSnrAboveNoiseFloor;
  if (root.boresightElevationDeg !== undefined)
    extra.boresightElevationDeg = root.boresightElevationDeg;
  if (root.boresightAzimuthDeg !== undefined) extra.boresightAzimuthDeg = root.boresightAzimuthDeg;
  if (root.disablementCode !== undefined) extra.disablementCode = root.disablementCode;
  if (root.mobilityClass !== undefined) extra.mobilityClass = root.mobilityClass;
  if (root.classOfService !== undefined) extra.classOfService = root.classOfService;
  // GPS stats carry no lat/lon on current firmware (policy) -> quality flag only.
  const gpsStats = first(root.gpsStats);
  if (gpsStats !== undefined) extra.gps = gpsStats;
  // Alignment / attitude. On a fixed-mount dish (hasActuators=NO) the physical
  // boresight (boresightAz/ElevDeg) is the near-constant mount direction, while
  // desiredBoresightAz/ElevDeg is the CONSTANT install-target aim — verified
  // rock-stable over 32 s on live firmware (NOT a beam that tracks a moving
  // satellite, despite an earlier note here). dish/calibration.ts computes the
  // manual-aim plan from current (boresight) vs recommended (desiredBoresight);
  // tilt + attitude uncertainty are carried for reading confidence. (The TLE
  // position estimator stays parked — no sat-direction input; see position/index.ts.)
  const align = asObj(first(root.alignmentStats));
  if (Object.keys(align).length) {
    const a: Record<string, unknown> = {};
    if (align.hasActuators !== undefined) a.hasActuators = align.hasActuators;
    if (align.attitudeUncertaintyDeg !== undefined)
      a.attitudeUncertaintyDeg = align.attitudeUncertaintyDeg;
    if (align.tiltAngleDeg !== undefined) a.tiltAngleDeg = align.tiltAngleDeg;
    if (align.attitudeEstimationState !== undefined)
      a.attitudeEstimationState = align.attitudeEstimationState;
    if (align.boresightAzimuthDeg !== undefined) a.boresightAzimuthDeg = align.boresightAzimuthDeg;
    if (align.boresightElevationDeg !== undefined)
      a.boresightElevationDeg = align.boresightElevationDeg;
    if (align.desiredBoresightAzimuthDeg !== undefined)
      a.desiredBoresightAzimuthDeg = align.desiredBoresightAzimuthDeg;
    if (align.desiredBoresightElevationDeg !== undefined)
      a.desiredBoresightElevationDeg = align.desiredBoresightElevationDeg;
    if (Object.keys(a).length) extra.alignmentStats = a;
  }
  const quat = asObj(first(root.ned2dishQuaternion));
  if (Object.keys(quat).length) {
    const q: Record<string, unknown> = {};
    for (const k of ['qScalar', 'qX', 'qY', 'qZ']) {
      if (quat[k] !== undefined) q[k] = quat[k];
    }
    if (Object.keys(q).length) extra.ned2dishQuaternion = q;
  }

  // Connected mesh routers. connectedRouters is an array of name strings (the
  // authoritative membership list); downstreamRouters is a name -> { role,
  // lastSeen(ns int64) } map that enriches each entry. lastSeenMs is the int64
  // ns / 1e6 (sub-ms precision loss is fine); null when the map lacks it.
  let routers: RouterInfo[] | undefined;
  const connectedArr = Array.isArray(root.connectedRouters) ? root.connectedRouters : undefined;
  if (connectedArr !== undefined) {
    const downstream = asObj(root.downstreamRouters);
    const list: RouterInfo[] = [];
    for (const n of connectedArr) {
      const name = asStr(n);
      if (!name) continue;
      const d = asObj(downstream[name]);
      const role = asStr(d.role);
      const ns = asNum(d.lastSeen);
      list.push({ name, role, lastSeenMs: ns !== undefined ? ns / 1e6 : null });
    }
    routers = list; // possibly [] -> empty mesh (still broadcast as empty)
  }

  // WAN IPv6 is NOT in the dish's get_status / get_device_info (verified — the
  // network-interface RPCs that would carry it are auth-locked / Unimplemented).
  // The terminal's public WAN IPv6 lives on the ROUTER's get_status response
  // (wifiGetStatus.ipv6WanAddresses), fetched on-demand by /api/locate/ip over
  // the dedicated router SSH link — not modeled in this dish status contract.

  // Health fields for the alert rules. Each is left undefined when the dish did
  // not report it, so a rule can tell "not reported" from "reported as zero".
  // gpsStats present => proto3 defaults apply to what it omits (an invalid fix
  // arrives as a missing gpsValid). gpsStats absent => GPS is simply not reported.
  const gpsReported = root.gpsStats !== null && typeof root.gpsStats === 'object';
  const gps = asObj(first(root.gpsStats));
  const classOfService = typeof root.classOfService === 'string' ? root.classOfService : undefined;
  const disablementCode =
    typeof root.disablementCode === 'string' ? root.disablementCode : undefined;
  const attitudeEstimationState =
    typeof align.attitudeEstimationState === 'string' ? align.attitudeEstimationState : undefined;
  let dishIssues: DishIssue[] | undefined;
  if (Array.isArray(root.dishIssues)) {
    dishIssues = (root.dishIssues as unknown[]).map((entry) => {
      const issue = asObj(entry);
      return { ...issue, type: typeof issue.type === 'string' ? issue.type : 'UNKNOWN' };
    });
  }
  const health = {
    psuTemperature: asNum(first(info.powerSupplyTemperature, root.powerSupplyTemperature)),
    gpsValid: gpsReported ? (asBool(gps.gpsValid) ?? false) : undefined,
    gpsSats: gpsReported ? (asNum(gps.gpsSats) ?? 0) : undefined,
    ethSpeedMbps: asNum(root.ethSpeedMbps),
    secondsToFirstNonemptySlot: asNum(root.secondsToFirstNonemptySlot),
    attitudeEstimationState,
    classOfService,
    disablementCode,
    dishIssues,
  };

  const uptimeS = asNum(first(deviceState.uptimeS, root.uptimeS));
  const downlinkBps = asNum(
    first(
      root.downlinkThroughputBps,
      root.downlink_throughput_bps,
      deviceState.downlinkThroughputBps,
    ),
  );

  return {
    ts: Date.now(),
    deviceId: asStr(info.id),
    uptimeS,
    downlinkBps,
    uplinkBps: asNum(
      first(root.uplinkThroughputBps, root.uplink_throughput_bps, deviceState.uplinkThroughputBps),
    ),
    popPingLatencyMs: asNum(
      first(root.popPingLatencyMs, root.pop_ping_latency_ms, deviceState.popPingLatencyMs),
    ),
    popPingDropRate: asNum(
      first(root.popPingDropRate, root.pop_ping_drop_rate, deviceState.popPingDropRate),
    ),
    // proto3 leaves a false bool out of the message, so with obstructionStats
    // present, a missing flag means "not obstructed right now". Without the
    // stats there is nothing to say (undefined).
    currentlyObstructed:
      asBool(first(obs.currentlyObstructed, obs.currently_obstructed)) ??
      (Object.keys(obs).length > 0 ? false : undefined),
    fractionObstructed: asNum(
      first(obs.fractionObstructed, obs.fraction_obstructed, root.fractionObstructed),
    ),
    // No scalar SNR in get_status; isSnrAboveNoiseFloor (boolean) is stashed in extra, not here.
    snr: asNum(root.snr),
    temperature: asNum(first(root.temperature, deviceState.temperature, info.dishTemperature)),
    power: asNum(first(root.power, root.powerIn)),
    alerts,
    state: deriveDishState({ uptimeS, downlinkBps, routers }),
    ...Object.fromEntries(Object.entries(health).filter(([, v]) => v !== undefined)),
    ...(Object.keys(extra).length ? { extra } : {}),
    ...(routers !== undefined ? { routers } : {}),
  };
}

/**
 * Parse a dish_get_obstruction_map response into a numRows x numCols 0..1 matrix.
 * The dish returns a flat `snr` grid (123*123 = 15129); each entry is mapped
 * SNR -> obstruction. Legacy `obstructionMatrix` (already 0..1) is used as a
 * fallback if `snr` is absent. Also calculates avgSnr (dB) from valid (>= 0)
 * measurements of a dB grid; a normalized 0..1 grid has no dB average.
 */
export function parseObstructionMap(resp: unknown): ObstructionMap {
  const r = asObj(resp);
  const response = asObj(r.response);
  const node = firstObj(
    r.dishGetObstructionMap,
    response.get_obstruction_map,
    response.get_obstruction_detail,
    r,
  );

  const rows = asNum(first(node.numRows, node.num_rows)) ?? 123;
  const cols = asNum(first(node.numCols, node.num_cols)) ?? 123;

  // Prefer the SNR grid (modern firmware); fall back to a pre-scaled obstructionMatrix.
  const snrArr = Array.isArray(node.snr) ? numArr(node.snr) : undefined;
  const obstructionArr = Array.isArray(node.obstructionMatrix)
    ? numArr(node.obstructionMatrix)
    : undefined;

  // Measured cells only (SNR >= 0). avgSnr is a dB figure (it feeds the SNR
  // readout and the low-SNR rule), so a normalized 0..1 grid yields none.
  let avgSnr: number | undefined;
  let ref = REF_SNR_DB;
  if (snrArr) {
    const validSnr = snrArr.filter((s) => Number.isFinite(s) && s >= 0);
    const max = validSnr.reduce((m, v) => Math.max(m, v), 0);
    if (validSnr.length > 0 && max <= NORMALIZED_MAX) {
      ref = 1;
    } else if (validSnr.length > 0) {
      avgSnr = validSnr.reduce((sum, v) => sum + v, 0) / validSnr.length;
    }
  }

  const matrix: number[][] = [];
  for (let i = 0; i < rows; i++) {
    const row: number[] = [];
    for (let j = 0; j < cols; j++) {
      const idx = i * cols + j;
      let v: number;
      if (snrArr) {
        v = snrToObstruction(snrArr[idx] ?? -1, ref);
      } else if (obstructionArr) {
        v = Math.min(1, Math.max(0, obstructionArr[idx] ?? 0));
      } else {
        v = 0;
      }
      row.push(v);
    }
    matrix.push(row);
  }

  // Geometry the dish reports with the grid. Not used in the maths yet: kept so
  // the real values can be checked (EARTH = north-up, UT = relative to the dish;
  // max_theta_deg = zenith angle at the rim, which may be less than 90°).
  const minElevationDeg = asNum(first(node.minElevationDeg, node.min_elevation_deg));
  const maxThetaDeg = asNum(first(node.maxThetaDeg, node.max_theta_deg));
  const referenceFrame = asStr(first(node.mapReferenceFrame, node.map_reference_frame));

  return {
    ts: Date.now(),
    rows,
    cols,
    matrix,
    avgSnr,
    ...(minElevationDeg !== undefined ? { minElevationDeg } : {}),
    ...(maxThetaDeg !== undefined ? { maxThetaDeg } : {}),
    ...(referenceFrame !== undefined ? { referenceFrame } : {}),
    ...(snrArr ? { snrScale: ref === 1 ? 'normalized' : 'db' } : {}),
  };
}

/**
 * Parse a get_history response into the dish's rolling per-second buffer.
 * `current` (int64, arrives as string) is the monotonic sample count; arrays
 * are capacity-long. Newest sample sits at array index (current-1) % capacity.
 * No `seconds[]` array on current firmware -> derive 1Hz timestamps from ring
 * position: ageSeconds[j] = ((current-1-j) mod capacity).
 */
export function parseDishHistory(resp: unknown): DishHistory {
  const r = asObj(resp);
  const response = asObj(r.response);
  const h = firstObj(r.dishGetHistory, response.get_history, r);

  const dl = numArr(first(h.downlinkThroughputBps, h.downlink_throughput_bps));
  const ul = numArr(first(h.uplinkThroughputBps, h.uplink_throughput_bps));
  const pw = numArr(first(h.powerIn, h.power_in));
  const pl = numArr(first(h.popPingLatencyMs, h.pop_ping_latency_ms));
  const dr = numArr(first(h.popPingDropRate, h.pop_ping_drop_rate));

  const ringCap = dl.length;
  const current = asNum(h.current) ?? 0;
  const nowMs = Date.now();

  const secondsRaw = first(h.seconds);
  const seconds = Array.isArray(secondsRaw) ? numArr(secondsRaw) : [];
  const useEpochSeconds =
    seconds.length === ringCap &&
    asNum(seconds[0]) !== undefined &&
    (asNum(seconds[0]) as number) > 1_000_000_000;

  // Reorder the ring buffer into chronological order (oldest -> newest) so the
  // frontend can plot directly. Real sample count: full ring once current >=
  // ringCap, else the partial count. Oldest sample sits at ring index
  // (current % ringCap) when full, else 0.
  const n = Math.min(current, ringCap);
  const startIdx = current >= ringCap ? ((current % ringCap) + ringCap) % ringCap : 0;

  const downlinkBps: number[] = [];
  const uplinkBps: number[] = [];
  const powerIn: number[] = [];
  const popPingLatencyMs: number[] = [];
  const popPingDropRate: number[] = [];
  const unstable: boolean[] = [];
  const sampleTs: number[] = [];
  for (let i = 0; i < n; i++) {
    const src = (startIdx + i) % ringCap; // chronological walk through the ring
    downlinkBps.push(dl[src]);
    uplinkBps.push(ul[src]);
    powerIn.push(pw[src]);
    popPingLatencyMs.push(pl[src]);
    popPingDropRate.push(dr[src]);
    // `unstable` is not emitted on current firmware; derive from drop rate
    // (>= 0.6 is the common "second was unstable" threshold).
    unstable.push((dr[src] ?? 0) >= 0.6);
    if (useEpochSeconds) {
      sampleTs.push((asNum(seconds[src]) ?? 0) * 1000);
    } else {
      // 1Hz assumption: oldest (i=0) is n-1 seconds back, newest (i=n-1) is now.
      sampleTs.push(nowMs - (n - 1 - i) * 1000);
    }
  }

  // Extract outages[] + eventLog[] — the dish's own structured event log,
  // carried alongside the ring. The exact field names vary by firmware and
  // there are no .proto files in-repo (reflection is primary), so probe
  // camelCase + snake_case variants defensively. Unrecognized entries yield
  // empty arrays (no fake data); `raw` preserves the original for the viewer.
  // Real firmware (dish.protoset DishOutage) sends start_timestamp_ns and
  // duration_ns, i.e. startTimestampNs / durationNs after the JSON-name rewrite;
  // these were not read before, so no outage was ever recorded from a real dish.
  // The older second/ms spellings stay as fallbacks (> 1e12 = already ms).
  const outagesArr = Array.isArray(first(h.outages, h.outagesList, h.outageList))
    ? (first(h.outages, h.outagesList, h.outageList) as unknown[])
    : [];
  const outages: DishOutage[] = [];
  for (const entry of outagesArr) {
    const o = asObj(entry);
    const startNs = asNum(first(o.startTimestampNs, o.start_timestamp_ns));
    const startS = asNum(
      first(o.startTimestamp, o.start_timestamp, o.startTime, o.start_time, o.timestamp),
    );
    const durNs = asNum(first(o.durationNs, o.duration_ns));
    const durMs =
      durNs !== undefined ? durNs / 1e6 : asNum(first(o.durationMs, o.duration_ms, o.duration));
    const cause = asStr(first(o.cause, o.triggered, o.outageCause, o.type)) ?? 'unknown';
    let startMs: number | undefined;
    if (startNs !== undefined) startMs = outageEpochMs(startNs / 1e6);
    else if (startS !== undefined) startMs = startS > 1e12 ? startS : startS * 1000;
    if (startMs !== undefined) {
      const d = Math.max(0, Math.round(durMs ?? 0));
      startMs = Math.round(startMs);
      outages.push({ startMs, durationMs: d, endMs: startMs + d, cause, raw: o });
    }
  }

  const eventLogArr = Array.isArray(first(h.eventLog, h.eventLogList))
    ? (first(h.eventLog, h.eventLogList) as unknown[])
    : [];
  const eventLog: DishEventLogEntry[] = [];
  for (const entry of eventLogArr) {
    const o = asObj(entry);
    const tsS = asNum(first(o.timestamp, o.timestampS, o.ts, o.unixTimestamp));
    const eventType = asStr(first(o.eventType, o.event_type, o.type)) ?? 'unknown';
    const message = asStr(first(o.message, o.description)) ?? '';
    if (tsS !== undefined) {
      const ts = tsS > 1e12 ? tsS : tsS * 1000;
      eventLog.push({ ts, eventType, message, raw: o });
    }
  }

  return {
    ts: nowMs,
    current: Math.round(current),
    capacity: n,
    downlinkBps,
    uplinkBps,
    powerIn,
    popPingLatencyMs,
    popPingDropRate,
    unstable,
    sampleTs,
    outages,
    eventLog,
  };
}
