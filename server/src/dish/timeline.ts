// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Dashboard timeline: what the live dashboard draws, derived from stored samples.
 *
 * The history tables only hold moments that have data. When collection stops
 * for half an hour, those minutes simply do not exist — a chart that joins the
 * neighbouring points draws "nothing happened", and the big numbers on top keep
 * showing the last good sample. So the gaps are worked out here, once, and the
 * line charts, the status strip and the "data is stale" banner all consume the
 * same answer and cannot contradict each other.
 *
 * Concept adapted from DishyWarden (MIT), src/renderer/components/Dashboard/
 * dataGaps.ts, StatusStrip.tsx and storage/telemetryStore.ts (summarize()).
 * Pure functions: the SQL lives in db/dao.ts.
 */

/** One time bucket of metric_raw (plus loss from the 1 Hz ring where needed). */
export interface TimelinePoint {
  /** Bucket start, epoch ms. */
  ts: number;
  /** Samples in the bucket. */
  n: number;
  latencyMs: number | null;
  latencyMaxMs: number | null;
  /** 0..1 */
  dropRate: number | null;
  dropRateMax: number | null;
  downBps: number | null;
  downMaxBps: number | null;
  upBps: number | null;
  upMaxBps: number | null;
  /** 0..1 */
  obstruction: number | null;
  /** Samples with traffic flowing (same test as dish/state.ts ONLINE). */
  online: number;
  /** Samples taken in the first minute after a boot. */
  booting: number;
}

export interface GapSpan {
  from: number;
  to: number;
}

export type SlotStatus = 'online' | 'degraded' | 'offline' | 'unknown' | 'empty';

/** One block of the status strip. */
export interface StatusSlot {
  from: number;
  to: number;
  status: SlotStatus;
  samples: number;
  /** Samples that were neither online nor booting. */
  down: number;
}

export interface DegradeThresholds {
  highLatencyMs: number;
  /** 0..1 */
  highPacketLoss: number;
}

/** Shortest collection heartbeat the gap rule assumes. A 1 s poll interval must
 *  not turn every hiccup into a gap. */
export const MIN_CADENCE_MS = 30_000;
/** Heartbeats that may be missed before the data counts as missing. */
export const GAP_TOLERANCE_FACTOR = 3;

/** Bucket width for a window: never finer than the poll interval, never more
 *  than `maxPoints` buckets. Whole seconds. */
export function pickBucketMs(spanMs: number, intervalMs: number, maxPoints: number): number {
  const byPoints = Math.ceil(Math.max(1, spanMs) / Math.max(1, maxPoints));
  return Math.max(1000, Math.ceil(Math.max(intervalMs, byPoints) / 1000) * 1000);
}

/** Adjacent samples further apart than this have data missing between them. */
export function gapToleranceMs(intervalMs: number, bucketMs = 0): number {
  return Math.max(MIN_CADENCE_MS, intervalMs, bucketMs) * GAP_TOLERANCE_FACTOR;
}

/**
 * Stretches without data inside [fromMs, toMs]: before the first bucket, between
 * buckets, and after the last one (the usual shape when collection has died).
 * `points` are ascending and only contain buckets that have samples.
 */
export function findGaps(
  points: Pick<TimelinePoint, 'ts'>[],
  fromMs: number,
  toMs: number,
  bucketMs: number,
  toleranceMs: number,
): GapSpan[] {
  if (!(toMs > fromMs)) return [];
  if (points.length === 0) return [{ from: fromMs, to: toMs }];
  const gaps: GapSpan[] = [];
  const first = points[0].ts;
  if (first - fromMs > toleranceMs) gaps.push({ from: fromMs, to: first });
  for (let i = 1; i < points.length; i++) {
    const prevEnd = points[i - 1].ts + bucketMs;
    const cur = points[i].ts;
    if (cur - points[i - 1].ts > toleranceMs) gaps.push({ from: prevEnd, to: cur });
  }
  const lastEnd = Math.min(toMs, points[points.length - 1].ts + bucketMs);
  if (toMs - lastEnd > toleranceMs) gaps.push({ from: lastEnd, to: toMs });
  return gaps;
}

function classify(p: TimelinePoint, th: DegradeThresholds): SlotStatus {
  if (p.n <= 0) return 'empty';
  if (p.n - p.online - p.booting > 0) return 'offline';
  if (p.booting > 0) return 'degraded';
  if (p.latencyMs != null && p.latencyMs > th.highLatencyMs) return 'degraded';
  if (p.dropRate != null && p.dropRate > th.highPacketLoss) return 'degraded';
  return 'online';
}

const RANK: Record<SlotStatus, number> = {
  empty: 0,
  unknown: 0,
  online: 1,
  degraded: 2,
  offline: 3,
};

/**
 * Status strip: `slots` equal blocks over the window, each coloured by the worst
 * state seen in it — one dropped sample is still a drop, so this is not a
 * majority vote. A block without samples is 'unknown' when it lies in a gap
 * (collection was not running, the state cannot be known); a shorter hole
 * repeats the block before it; 'empty' means nothing has been seen yet.
 */
export function buildStatusSlots(
  points: TimelinePoint[],
  gaps: GapSpan[],
  fromMs: number,
  toMs: number,
  slots: number,
  thresholds: DegradeThresholds,
): StatusSlot[] {
  if (slots <= 0 || !(toMs > fromMs)) return [];
  const slotMs = (toMs - fromMs) / slots;
  const out: StatusSlot[] = Array.from({ length: slots }, (_, i) => ({
    from: Math.round(fromMs + i * slotMs),
    to: Math.round(fromMs + (i + 1) * slotMs),
    status: 'empty' as SlotStatus,
    samples: 0,
    down: 0,
  }));
  for (const p of points) {
    if (p.ts < fromMs || p.ts > toMs) continue;
    const slot = out[Math.min(slots - 1, Math.max(0, Math.floor((p.ts - fromMs) / slotMs)))];
    const status = classify(p, thresholds);
    if (RANK[status] > RANK[slot.status]) slot.status = status;
    slot.samples += p.n;
    slot.down += Math.max(0, p.n - p.online - p.booting);
  }
  let prev: SlotStatus = 'empty';
  for (const slot of out) {
    if (slot.samples === 0) {
      const mid = (slot.from + slot.to) / 2;
      const inGap = gaps.some((g) => mid >= g.from && mid < g.to);
      slot.status = inGap ? 'unknown' : prev === 'unknown' ? 'unknown' : prev;
    }
    prev = slot.status;
  }
  return out;
}

export interface Staleness {
  /** Newest stored sample, null when there is none at all. */
  lastTs: number | null;
  silentMs: number;
  isStale: boolean;
  toleranceMs: number;
}

/** How old the newest sample is. Without any sample there is nothing to be
 *  stale: an unconfigured install is not a broken one. */
export function assessStaleness(
  lastTs: number | null,
  nowMs: number,
  intervalMs: number,
): Staleness {
  const toleranceMs = gapToleranceMs(intervalMs);
  if (lastTs == null) return { lastTs: null, silentMs: 0, isStale: false, toleranceMs };
  const silentMs = Math.max(0, nowMs - lastTs);
  return { lastTs, silentMs, isStale: silentMs > toleranceMs, toleranceMs };
}

/** A stored sample, as far as the summary needs it. */
export interface SummarySample {
  ts: number;
  uptime_s: number | null;
  downlink_bps: number | null;
  uplink_bps: number | null;
}

export interface WindowSummary {
  samples: number;
  /** Share of samples with traffic flowing, 0..1; null without samples. */
  availability: number | null;
  /** Online -> not-online transitions. Booting does not count as a drop. */
  outages: number;
  /** Traffic estimated from the samples themselves (bytes). */
  downBytes: number;
  upBytes: number;
  firstTs: number | null;
  lastTs: number | null;
}

/**
 * Summary of a window of samples (ascending). Traffic is rate x the time to the
 * next sample, capped at twice the poll interval, so the hours across a
 * shutdown are not counted as continuous traffic.
 */
export function summarizeSamples(rows: SummarySample[], intervalMs: number): WindowSummary {
  const out: WindowSummary = {
    samples: rows.length,
    availability: null,
    outages: 0,
    downBytes: 0,
    upBytes: 0,
    firstTs: rows.length ? rows[0].ts : null,
    lastTs: rows.length ? rows[rows.length - 1].ts : null,
  };
  if (!rows.length) return out;
  const capMs = Math.max(1000, intervalMs) * 2;
  let online = 0;
  let wasOnline = false;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const up = r.uptime_s ?? 0;
    const booting = up > 0 && up < 60;
    const isOnline = !booting && (r.downlink_bps ?? 0) > 0;
    if (isOnline) online++;
    else if (wasOnline && !booting) out.outages++;
    if (!booting) wasOnline = isOnline;
    const next = i + 1 < rows.length ? rows[i + 1].ts : r.ts + intervalMs;
    const dtS = Math.min(capMs, Math.max(0, next - r.ts)) / 1000;
    out.downBytes += ((r.downlink_bps ?? 0) * dtS) / 8;
    out.upBytes += ((r.uplink_bps ?? 0) * dtS) / 8;
  }
  out.availability = online / rows.length;
  return out;
}
