// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { getDb, reportStartupWork } from './connection.js';
import { contextDeviceId } from '../config/device-context.js';
import type {
  MetricRow,
  AlertEventRow,
  ActiveAlertRow,
  PositionEstimateRow,
  ObstructionStatsRow,
  DeviceGroup,
  DishHistoryRow,
  RouterStatusRow,
  WifiConfigRow,
  SatSwitchRow,
} from './schema.js';
import type { DishStatus } from '../grpc/client.js';
import type { PositionEstimate, Quality } from '../position/types.js';
import { classifyAlert, type FaultModule } from '../alerts/classify.js';
import { dispatchAlert } from '../alerts/push.js';
import { parseNotifyConfig, type NotifyConfig } from '../alerts/notify-config.js';
import { parseRuleConfig, type RuleConfig } from '../alerts/rules.js';
import type { QueuedNotification } from '../alerts/dispatcher.js';
import { snoozeDecision, snoozeKey, type AlertSnoozeRow } from '../alerts/snooze.js';
import {
  parseProbeList,
  validateProbe,
  type ProbeConfig,
  type ProbeResult,
} from '../probes/types.js';
import {
  summarizeSamples,
  type SummarySample,
  type TimelinePoint,
  type WindowSummary,
} from '../dish/timeline.js';

/**
 * Device scope of stored data.
 *
 * Everything the collector records from a dish (samples, the 1 Hz ring,
 * obstruction trend, router / wifi snapshots, satellite switches) is stamped
 * with the device group it was collected for, and every read returns only the
 * active group's rows — so two devices never share one history. Each group has
 * exactly one reported device ID, so this is separation by device ID.
 * Comparisons use `IS`, which also matches NULL: with no active group, reads
 * see the rows that belong to none.
 */
const DEVICE_TABLES = [
  'metric_raw',
  'dish_history',
  'obstruction_stats',
  'router_status',
  'wifi_config',
  'sat_switch',
] as const;

function scope(): string | null {
  return getActiveDeviceGroupId();
}

/**
 * Hand rows that have no owner to the active device group. Rows written before
 * data was separated by device have none; on a single-dish install they are
 * that dish's own history. Runs once (flag in app_config), and only when a
 * group is active — otherwise it waits for a later start.
 */
export function adoptUnscopedRows(): void {
  const group = scope();
  if (!group || getConfig('device_scope_adopted') === 'true') return;
  const db = getDb();
  // Rewrites every stored row once; the launcher must not mistake it for a hang.
  reportStartupWork('assigning stored data to the active device');
  db.transaction(() => {
    for (const t of DEVICE_TABLES) {
      db.prepare(`UPDATE ${t} SET group_id = ? WHERE group_id IS NULL`).run(group);
    }
  })();
  setConfig('device_scope_adopted', 'true');
}

// Prepared-statement cache (native prepared statements for the hot path)
let insMetric: ReturnType<ReturnType<typeof getDb>['prepare']> | null = null;

function insertMetricStmt() {
  if (!insMetric) {
    insMetric = getDb().prepare(
      `INSERT OR REPLACE INTO metric_raw
       (ts, device_id, uptime_s, downlink_bps, uplink_bps, pop_ping_latency_ms,
        pop_ping_drop_rate, currently_obstructed, fraction_obstructed, snr, temperature, power,
        alerts_json, extra_json, group_id)
       VALUES (@ts,@device_id,@uptime_s,@downlink_bps,@uplink_bps,@pop_ping_latency_ms,
               @pop_ping_drop_rate,@currently_obstructed,@fraction_obstructed,@snr,@temperature,@power,
               @alerts_json,@extra_json,@group_id)`,
    );
  }
  return insMetric;
}

/** Insert one sample (normalized DishStatus -> metric_raw). */
export function insertMetric(s: DishStatus): void {
  insertMetricStmt().run({
    ts: s.ts,
    device_id: s.deviceId ?? null,
    uptime_s: s.uptimeS ?? null,
    downlink_bps: s.downlinkBps ?? null,
    uplink_bps: s.uplinkBps ?? null,
    pop_ping_latency_ms: s.popPingLatencyMs ?? null,
    pop_ping_drop_rate: s.popPingDropRate ?? null,
    currently_obstructed: s.currentlyObstructed ? 1 : 0,
    fraction_obstructed: s.fractionObstructed ?? null,
    snr: s.snr ?? null,
    temperature: s.temperature ?? null,
    power: s.power ?? null,
    alerts_json: s.alerts ? JSON.stringify(s.alerts) : null,
    extra_json: s.extra ? JSON.stringify(s.extra) : null,
    group_id: scope(),
  });
}

/**
 * Store samples fetched from another server (a paired site's /api/history,
 * filling a gap after the link was down). Same table and key as insertMetric,
 * so a sample stored twice is stored once; group_id is this side's group.
 */
export function insertMetricRows(rows: MetricRow[]): number {
  const stmt = insertMetricStmt();
  const group = scope();
  let n = 0;
  getDb().transaction(() => {
    for (const r of rows) {
      if (!Number.isFinite(r?.ts)) continue;
      stmt.run({
        ts: r.ts,
        device_id: r.device_id ?? null,
        uptime_s: r.uptime_s ?? null,
        downlink_bps: r.downlink_bps ?? null,
        uplink_bps: r.uplink_bps ?? null,
        pop_ping_latency_ms: r.pop_ping_latency_ms ?? null,
        pop_ping_drop_rate: r.pop_ping_drop_rate ?? null,
        currently_obstructed: r.currently_obstructed ? 1 : 0,
        fraction_obstructed: r.fraction_obstructed ?? null,
        snr: r.snr ?? null,
        temperature: r.temperature ?? null,
        power: r.power ?? null,
        alerts_json: typeof r.alerts_json === 'string' ? r.alerts_json : null,
        extra_json: typeof r.extra_json === 'string' ? r.extra_json : null,
        group_id: group,
      });
      n++;
    }
  })();
  return n;
}

/** Range query (raw rows, server-side row limit). */
export function queryRange(startMs: number, endMs: number, limit = 5000): MetricRow[] {
  return getDb()
    .prepare(
      'SELECT * FROM metric_raw WHERE ts BETWEEN ? AND ? AND group_id IS ? ORDER BY ts ASC LIMIT ?',
    )
    .all(startMs, endMs, scope(), limit) as MetricRow[];
}

/** One bucket of the time-bucketed aggregate (AVG per metric). Same snake_case
 *  keys as MetricRow (so the frontend's rowsToPoints maps it unchanged) plus `n`
 *  (sample count in the bucket). `ts` is the bucket start (epoch ms). Averaged
 *  fields are null when the bucket had no non-null samples (SQLite AVG skips
 *  NULLs) — an honest gap, not a zero. */
export interface MetricAggRow {
  ts: number;
  downlink_bps: number | null;
  uplink_bps: number | null;
  pop_ping_latency_ms: number | null;
  pop_ping_drop_rate: number | null;
  power: number | null;
  n: number;
}

/** Time-bucketed aggregate of metric_raw over [fromMs, toMs]. Groups samples
 *  into `buckets` equal-width time buckets and returns one AVG row per bucket
 *  (so at most `buckets` rows regardless of raw count — keeps the payload + the
 *  chart point count bounded for 1w/1m spans). `bucketMs` is ceil(span/buckets)
 *  clamped to >= 1 s; the idx_metric_raw_ts index makes the range scan fast
 *  even over a full month (~86 K rows at the default 30 s cadence).
 *
 *  Bucket math uses INTEGER modulo (`ts - (ts % bucketMs)`), NOT division:
 *  SQLite's `/` on a bound parameter can fall back to REAL division (each raw
 *  ts lands in its own float-valued group → no aggregation, 86 K rows). Modulo
 *  with an explicit CAST forces integer bucket starts so rows in the same
 *  bucket collapse to one group. */
export function queryRangeAgg(fromMs: number, toMs: number, buckets: number): MetricAggRow[] {
  const span = Math.max(1, toMs - fromMs);
  const bucketMs = Math.max(1000, Math.ceil(span / Math.max(1, buckets)));
  return getDb()
    .prepare(
      `SELECT ts - (CAST(ts AS INTEGER) % CAST(@bucketMs AS INTEGER)) AS ts,
              AVG(downlink_bps)        AS downlink_bps,
              AVG(uplink_bps)          AS uplink_bps,
              AVG(pop_ping_latency_ms) AS pop_ping_latency_ms,
              AVG(pop_ping_drop_rate)  AS pop_ping_drop_rate,
              AVG(power)               AS power,
              COUNT(*)                 AS n
       FROM metric_raw
       WHERE ts BETWEEN @from AND @to AND group_id IS @group
       GROUP BY (ts - (CAST(ts AS INTEGER) % CAST(@bucketMs AS INTEGER)))
       ORDER BY ts ASC`,
    )
    .all({ bucketMs, from: fromMs, to: toMs, group: scope() }) as MetricAggRow[];
}

/** Latest sample. */
export function latest(): MetricRow | undefined {
  return getDb()
    .prepare('SELECT * FROM metric_raw WHERE group_id IS ? ORDER BY ts DESC LIMIT 1')
    .get(scope()) as MetricRow | undefined;
}

/** Raw shape of one timeline bucket (see queryTimeline). */
interface TimelineBucketRow {
  ts: number;
  n: number;
  latency: number | null;
  latency_max: number | null;
  loss: number | null;
  loss_max: number | null;
  down: number | null;
  down_max: number | null;
  up: number | null;
  up_max: number | null;
  obstruction: number | null;
  online: number;
  booting: number;
}

/**
 * Time-bucketed samples for the live dashboard: averages for the curves, maxima
 * for the peaks, and per-bucket online/booting counts for the status strip
 * (same test as dish/state.ts: booting in the first minute of uptime, online
 * when downlink traffic flows).
 *
 * get_status carries no packet loss on current firmware, so metric_raw's loss
 * column is mostly empty; buckets without it take the loss of the 1 Hz
 * dish_history ring over the same bucket. Buckets with no metric_raw sample are
 * absent — the caller reads those holes as gaps.
 */
export function queryTimeline(fromMs: number, toMs: number, bucketMs: number): TimelinePoint[] {
  const db = getDb();
  const args = {
    bucketMs: Math.max(1000, Math.round(bucketMs)),
    from: fromMs,
    to: toMs,
    group: scope(),
  };
  const bucket = '(ts - (CAST(ts AS INTEGER) % CAST(@bucketMs AS INTEGER)))';
  const rows = db
    .prepare(
      `SELECT ${bucket} AS ts,
              COUNT(*)                 AS n,
              AVG(pop_ping_latency_ms) AS latency,
              MAX(pop_ping_latency_ms) AS latency_max,
              AVG(pop_ping_drop_rate)  AS loss,
              MAX(pop_ping_drop_rate)  AS loss_max,
              AVG(downlink_bps)        AS down,
              MAX(downlink_bps)        AS down_max,
              AVG(uplink_bps)          AS up,
              MAX(uplink_bps)          AS up_max,
              AVG(fraction_obstructed) AS obstruction,
              SUM(CASE WHEN COALESCE(uptime_s, 0) > 0 AND uptime_s < 60 THEN 1 ELSE 0 END) AS booting,
              SUM(CASE WHEN NOT (COALESCE(uptime_s, 0) > 0 AND uptime_s < 60)
                        AND COALESCE(downlink_bps, 0) > 0 THEN 1 ELSE 0 END) AS online
       FROM metric_raw
       WHERE ts BETWEEN @from AND @to AND group_id IS @group
       GROUP BY ${bucket}
       ORDER BY ts ASC`,
    )
    .all(args) as TimelineBucketRow[];
  const ring = new Map<number, { loss: number | null; loss_max: number | null }>();
  if (rows.some((r) => r.loss == null)) {
    const ringRows = db
      .prepare(
        `SELECT ${bucket} AS ts,
                AVG(pop_ping_drop_rate) AS loss,
                MAX(pop_ping_drop_rate) AS loss_max
         FROM dish_history
         WHERE ts BETWEEN @from AND @to AND pop_ping_drop_rate IS NOT NULL
           AND group_id IS @group
         GROUP BY ${bucket}`,
      )
      .all(args) as Array<{ ts: number; loss: number | null; loss_max: number | null }>;
    for (const r of ringRows) ring.set(r.ts, r);
  }
  return rows.map((r) => {
    const fill = r.loss == null ? ring.get(r.ts) : undefined;
    return {
      ts: r.ts,
      n: r.n,
      latencyMs: r.latency,
      latencyMaxMs: r.latency_max,
      dropRate: fill ? fill.loss : r.loss,
      dropRateMax: fill ? fill.loss_max : r.loss_max,
      downBps: r.down,
      downMaxBps: r.down_max,
      upBps: r.up,
      upMaxBps: r.up_max,
      obstruction: r.obstruction,
      online: r.online ?? 0,
      booting: r.booting ?? 0,
    };
  });
}

/** Newest stored sample time, null when the table is empty. */
export function latestMetricTs(): number | null {
  const row = getDb()
    .prepare('SELECT MAX(ts) AS ts FROM metric_raw WHERE group_id IS ?')
    .get(scope()) as { ts: number | null } | undefined;
  return row?.ts ?? null;
}

/**
 * Availability, outage count and traffic over [fromMs, toMs].
 *
 * Traffic comes from the 1 Hz dish_history ring when it covers the window (one
 * row per second, so the sum of rates is the volume); otherwise it is estimated
 * from the poll samples, which is coarser.
 */
export function querySummary(fromMs: number, toMs: number, intervalMs: number): WindowSummary {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT ts, uptime_s, downlink_bps, uplink_bps FROM metric_raw
       WHERE ts BETWEEN ? AND ? AND group_id IS ? ORDER BY ts ASC`,
    )
    .all(fromMs, toMs, scope()) as SummarySample[];
  const summary = summarizeSamples(rows, intervalMs);
  const ring = db
    .prepare(
      `SELECT COUNT(*) AS n, SUM(downlink_bps) AS down, SUM(uplink_bps) AS up
       FROM dish_history WHERE ts BETWEEN ? AND ? AND group_id IS ?`,
    )
    .get(fromMs, toMs, scope()) as
    { n: number; down: number | null; up: number | null } | undefined;
  if (ring && ring.n > 0) {
    summary.downBytes = (ring.down ?? 0) / 8;
    summary.upBytes = (ring.up ?? 0) / 8;
  }
  return summary;
}

/** Newest sample that actually carries an SNR. get_status exposes no scalar
 *  SNR, so insertMetric() writes snr=null on every poll row and persistSnr()
 *  (every 120 s) stamps only the row that is MAX(ts) at that instant — the
 *  stamped row stops being the newest within one poll interval. latest() would
 *  therefore read null ~75 % of the time (the signal-quality value flickering to
 *  '--'); this walks back over the null rows to the last recorded measurement.
 *  Backward scan stops after a few rows, so idx_metric_raw_ts keeps it cheap. */
export function latestSnr(deviceId?: string | null): number | null {
  const db = getDb();
  // Scope to the CURRENT device. metric_raw is keyed (ts, device_id), so an
  // unscoped read would surface the PREVIOUS dish's last SNR as this one's for
  // up to a persistSnr cycle after a group switch. (latest() has no device
  // filter either, but its snr is null ~75 % of the time, so a stale value
  // rarely showed — this reader would otherwise always show one.)
  const sql =
    'SELECT snr FROM metric_raw WHERE snr IS NOT NULL AND group_id IS ?' +
    (deviceId ? ' AND device_id = ?' : '') +
    ' ORDER BY ts DESC LIMIT 1';
  const row = (deviceId ? db.prepare(sql).get(scope(), deviceId) : db.prepare(sql).get(scope())) as
    { snr: number | null } | undefined;
  return row?.snr ?? null;
}

/** Latest non-null packet-loss rate (a 0..1 fraction). Current firmware's get_status
 *  lacks popPingDropRate, but get_history's ring has it — the latency trend's loss
 *  curve comes from there. The live dashboard / network quality must backfill from
 *  here, otherwise loss always reads '--'. Takes the newest non-null value in
 *  dish_history of the active device group. */
export function latestDropRate(): number | null {
  const row = getDb()
    .prepare(
      'SELECT pop_ping_drop_rate AS dr FROM dish_history ' +
        'WHERE pop_ping_drop_rate IS NOT NULL AND group_id IS ? ORDER BY ts DESC LIMIT 1',
    )
    .get(scope()) as { dr: number | null } | undefined;
  return row?.dr ?? null;
}

/** Delete time-series rows older than cutoffMs across every time-stamped
 *  table. Each table is indexed on its timestamp column (metric_raw/
 *  alert_event/obstruction_stats on ts; position_estimate on ts_est) so the
 *  range DELETE stays cheap even at full month scale (~86K metric_raw rows).
 *  Table/column names are hardcoded constants (not user input), so they're
 *  safe to interpolate — SQLite can't bind DDL identifiers as parameters.
 *  Returns per-table deleted counts for logging. */
export function pruneOldData(cutoffMs: number): Record<string, number> {
  const db = getDb();
  const tables: Array<[string, string]> = [
    ['metric_raw', 'ts'],
    ['alert_event', 'ts'],
    ['obstruction_stats', 'ts'],
    ['position_estimate', 'ts_est'],
    ['dish_history', 'ts'],
    ['router_status', 'ts'],
    ['wifi_config', 'ts'],
    ['sat_switch', 'ts'],
    ['traceroute_run', 'ts'],
    ['probe_result', 'ts'],
  ];
  const counts: Record<string, number> = {};
  for (const [tbl, col] of tables) {
    const r = db.prepare(`DELETE FROM ${tbl} WHERE ${col} < ?`).run(cutoffMs);
    counts[tbl] = r.changes;
  }
  return counts;
}

/** Read retention_days from app_config; if set (> 0), prune rows older than
 *  now - retention. No-op when unset or 0 — the safe default so an existing
 *  deployment never silently loses data until the operator opts in. Returns the
 *  cutoff used (epoch ms), or null when no prune ran. Called periodically by
 *  the retention timer in index.ts and immediately on PUT /api/config/retention. */
export function maybePruneOldData(): number | null {
  const v = getConfig('retention_days');
  const days = v ? Number(v) : 0;
  if (!Number.isFinite(days) || days <= 0) return null;
  const cutoff = Date.now() - days * 86_400_000;
  pruneOldData(cutoff);
  return cutoff;
}

// --- obstruction_stats (matrix-derived aggregate history for the antenna chart) ---

let insObs: ReturnType<ReturnType<typeof getDb>['prepare']> | null = null;

function insertObstructionStatsStmt() {
  if (!insObs) {
    insObs = getDb().prepare(
      'INSERT OR REPLACE INTO obstruction_stats (ts, overall, clear_pct, group_id) VALUES (@ts,@overall,@clear_pct,@group_id)',
    );
  }
  return insObs;
}

/** Insert one obstruction aggregate sample (matrix-derived overall + clearPct). */
export function insertObstructionStats(ts: number, overall: number, clearPct: number): void {
  insertObstructionStatsStmt().run({ ts, overall, clear_pct: clearPct, group_id: scope() });
}

/** Range query over obstruction_stats (antenna history chart). */
export function queryObstructionStatsRange(
  from: number,
  to: number,
  limit = 5000,
): ObstructionStatsRow[] {
  return getDb()
    .prepare(
      'SELECT * FROM obstruction_stats WHERE ts BETWEEN ? AND ? AND group_id IS ? ORDER BY ts ASC LIMIT ?',
    )
    .all(from, to, scope(), limit) as ObstructionStatsRow[];
}

/** The dish's own outages whose cause is an obstruction (alert_event rows of
 *  type outage_OBSTRUCTED etc., written by persistOutageEvents with the group
 *  id in device_id), newest first, for the obstruction page's recent events. */
export function queryObstructionOutages(
  limit = 10,
): Array<{ ts: number; durationMs: number | null }> {
  const rows = getDb()
    .prepare(
      // GROUP BY ts: the seen-set that dedupes outages is in memory, so an
      // outage still in the dish's ring is written again after a restart.
      "SELECT ts, MAX(payload_json) AS payload_json FROM alert_event WHERE type LIKE 'outage\\_%OBSTRUCT%' ESCAPE '\\' AND device_id IS ? GROUP BY ts ORDER BY ts DESC LIMIT ?",
    )
    .all(scope(), limit) as Array<{ ts: number; payload_json: string | null }>;
  return rows.map((r) => {
    let durationMs: number | null = null;
    try {
      const p = JSON.parse(r.payload_json ?? 'null') as { durationMs?: unknown } | null;
      const d = Number(p?.durationMs);
      if (Number.isFinite(d) && d >= 0) durationMs = d;
    } catch {
      /* malformed payload: keep the time, drop the duration */
    }
    return { ts: r.ts, durationMs };
  });
}

// --- dish_history (per-second ring samples, persisted by the collector) ---

let insDishHistory: ReturnType<ReturnType<typeof getDb>['prepare']> | null = null;

function insertDishHistoryStmt() {
  if (!insDishHistory) {
    insDishHistory = getDb().prepare(
      `INSERT OR IGNORE INTO dish_history
       (ts, downlink_bps, uplink_bps, power_in, pop_ping_latency_ms, pop_ping_drop_rate, group_id)
       VALUES (@ts,@downlink_bps,@uplink_bps,@power_in,@pop_ping_latency_ms,@pop_ping_drop_rate,
               @group_id)`,
    );
  }
  return insDishHistory;
}

/** Insert a batch of per-second ring samples in one transaction. INSERT OR IGNORE
 *  on the ts PK dedups overlapping ring fetches (samples rounded to the second
 *  by the caller). A no-op batch is skipped so the transaction isn't touched. */
export function insertDishHistorySamples(rows: DishHistoryRow[]): void {
  if (!rows.length) return;
  const stmt = insertDishHistoryStmt();
  const group = scope();
  const run = getDb().transaction((batch: DishHistoryRow[]) => {
    for (const r of batch) stmt.run({ ...r, group_id: group });
  });
  run(rows);
}

/** Newest persisted history ts — seeds lastHistoryTs on boot so the first poll
 *  doesn't re-insert the whole ring. null when the table is empty. */
export function maxDishHistoryTs(): number | null {
  const r = getDb()
    .prepare('SELECT MAX(ts) AS m FROM dish_history WHERE group_id IS ?')
    .get(scope()) as { m: number | null } | undefined;
  return r?.m ?? null;
}

/** Range query over dish_history (raw 1 Hz rows, server-side limit). Mirrors
 *  queryRange — short ranges only; long ranges use queryDishHistoryAgg. */
export function queryDishHistoryRange(from: number, to: number, limit = 5000): DishHistoryRow[] {
  return getDb()
    .prepare(
      'SELECT * FROM dish_history WHERE ts BETWEEN ? AND ? AND group_id IS ? ORDER BY ts ASC LIMIT ?',
    )
    .all(from, to, scope(), limit) as DishHistoryRow[];
}

/** Read persisted scalar SNR samples for a short confirmation window. */
export function queryMetricSnrRange(
  from: number,
  to: number,
  limit = 5000,
): { ts: number; snr: number }[] {
  return getDb()
    .prepare(
      'SELECT ts, snr FROM metric_raw WHERE ts BETWEEN ? AND ? AND snr IS NOT NULL AND group_id IS ? ORDER BY ts ASC LIMIT ?',
    )
    .all(from, to, scope(), limit) as { ts: number; snr: number }[];
}

// ---- sat_switch (predicted satellite handovers, confirmed or not) ----
// Written by the background monitor (satellites/monitor.ts); read by the
// dashboard via /api/satellites/switches/history. The (group_id, ts) key
// dedupes the monitor's overlapping re-evaluation windows across restarts.

/** Persist one switch. A switch already stored at this ts is left alone,
 *  except that a predicted one becomes confirmed when this row is confirmed
 *  (never the other way). Returns whether a row was inserted or upgraded. */
export function insertSatSwitch(row: SatSwitchRow): boolean {
  const res = getDb()
    .prepare(
      `INSERT INTO sat_switch (ts, norad_id, name, group_id, confirmed) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (group_id, ts) DO UPDATE
         SET confirmed = 1, norad_id = excluded.norad_id, name = excluded.name
         WHERE excluded.confirmed = 1 AND sat_switch.confirmed = 0`,
    )
    .run(row.ts, row.norad_id, row.name ?? null, scope(), row.confirmed === 0 ? 0 : 1);
  return res.changes > 0;
}

/** Newest persisted switch ts — the monitor's watermark so it can skip ticks it
 *  already recorded (defensive; INSERT OR IGNORE already dedupes). null when the
 *  table is empty. */
export function maxSatSwitchTs(): number | null {
  const r = getDb()
    .prepare('SELECT MAX(ts) AS m FROM sat_switch WHERE group_id IS ?')
    .get(scope()) as { m: number | null } | undefined;
  return r?.m ?? null;
}

/** Range query over sat_switch — stored switches in [from, to], oldest
 *  first (the chart plots left-to-right). Mirrors queryDishHistoryRange. */
export function querySatSwitches(from: number, to: number, limit = 5000): SatSwitchRow[] {
  return getDb()
    .prepare(
      'SELECT * FROM sat_switch WHERE ts BETWEEN ? AND ? AND group_id IS ? ORDER BY ts ASC LIMIT ?',
    )
    .all(from, to, scope(), limit) as SatSwitchRow[];
}

/** Aggregated dish_history row — same shape as DishHistoryRow plus `n`. */
export interface DishHistoryAggRow {
  ts: number;
  downlink_bps: number | null;
  uplink_bps: number | null;
  power_in: number | null;
  pop_ping_latency_ms: number | null;
  pop_ping_drop_rate: number | null;
  n: number;
}

/** Time-bucketed AVG of dish_history over [fromMs, toMs]. Mirrors queryRangeAgg
 *  — integer-modulo bucket math (NOT division) so rows in the same bucket
 *  collapse to one group. Required for long ranges: 1 Hz → ~2.6 M rows/mo, so a
 *  raw return would explode the payload. The PK index makes the range scan fast. */
export function queryDishHistoryAgg(
  fromMs: number,
  toMs: number,
  buckets: number,
): DishHistoryAggRow[] {
  const span = Math.max(1, toMs - fromMs);
  const bucketMs = Math.max(1000, Math.ceil(span / Math.max(1, buckets)));
  return getDb()
    .prepare(
      `SELECT ts - (CAST(ts AS INTEGER) % CAST(@bucketMs AS INTEGER)) AS ts,
              AVG(downlink_bps)        AS downlink_bps,
              AVG(uplink_bps)          AS uplink_bps,
              AVG(power_in)            AS power_in,
              AVG(pop_ping_latency_ms) AS pop_ping_latency_ms,
              AVG(pop_ping_drop_rate)  AS pop_ping_drop_rate,
              COUNT(*)                 AS n
       FROM dish_history
       WHERE ts BETWEEN @from AND @to AND group_id IS @group
       GROUP BY (ts - (CAST(ts AS INTEGER) % CAST(@bucketMs AS INTEGER)))
       ORDER BY ts ASC`,
    )
    .all({ bucketMs, from: fromMs, to: toMs, group: scope() }) as DishHistoryAggRow[];
}

// --- router_status (wifiGetStatus snapshots, persisted by the collector) ---

let insRouterStatus: ReturnType<ReturnType<typeof getDb>['prepare']> | null = null;

function insertRouterStatusStmt() {
  if (!insRouterStatus) {
    insRouterStatus = getDb().prepare(
      'INSERT OR REPLACE INTO router_status (ts, payload_json, group_id) VALUES (@ts, @payload_json, @group_id)',
    );
  }
  return insRouterStatus;
}

/** Insert one router status snapshot (full wifiGetStatus JSON). INSERT OR REPLACE
 *  on ts — the caller dedups by payload so this is ~1 row per real fetch. */
export function insertRouterStatus(ts: number, payloadJson: string): void {
  insertRouterStatusStmt().run({ ts, payload_json: payloadJson, group_id: scope() });
}

/** Range query over router_status (snapshots for a history view). */
export function queryRouterStatusRange(from: number, to: number, limit = 5000): RouterStatusRow[] {
  return getDb()
    .prepare(
      'SELECT ts, payload_json FROM router_status WHERE ts BETWEEN ? AND ? AND group_id IS ? ORDER BY ts ASC LIMIT ?',
    )
    .all(from, to, scope(), limit) as RouterStatusRow[];
}

// --- traceroute_run (timed traceroute results, see collector/traceroute.ts) ---

let insTrace: ReturnType<ReturnType<typeof getDb>['prepare']> | null = null;

function insertTracerouteRunStmt() {
  if (!insTrace) {
    insTrace = getDb().prepare(
      'INSERT OR REPLACE INTO traceroute_run (ts, target, hops_json) VALUES (@ts,@target,@hops_json)',
    );
  }
  return insTrace;
}

/** Store one trace result. hops is saved as a whole JSON frame (its shape varies by
 *  platform and it is only echoed back as a whole). */
export function insertTracerouteRun(ts: number, target: string, hopsJson: string): void {
  insertTracerouteRunStmt().run({ ts, target, hops_json: hopsJson });
}

/** Latest trace result, echoed when the diagnostics page opens (still readable
 *  after a restart wipes the in-memory cache). */
export function latestTracerouteRun(): { ts: number; target: string; hops_json: string } | null {
  const row = getDb()
    .prepare('SELECT ts, target, hops_json FROM traceroute_run ORDER BY ts DESC LIMIT 1')
    .get() as { ts: number; target: string; hops_json: string } | undefined;
  return row ?? null;
}

// --- wifi_config (wifi_get_config snapshots, persisted by the collector) ---

let insWifiConfig: ReturnType<ReturnType<typeof getDb>['prepare']> | null = null;

function insertWifiConfigStmt() {
  if (!insWifiConfig) {
    insWifiConfig = getDb().prepare(
      'INSERT OR REPLACE INTO wifi_config (ts, payload_json, group_id) VALUES (@ts, @payload_json, @group_id)',
    );
  }
  return insWifiConfig;
}

/** Insert one wifi config snapshot (full wifiGetConfig JSON). The caller dedups
 *  on payload change, so this is ~1 row per real config change. */
export function insertWifiConfig(ts: number, payloadJson: string): void {
  insertWifiConfigStmt().run({ ts, payload_json: payloadJson, group_id: scope() });
}

/** Range query over wifi_config (snapshots for a history view). */
export function queryWifiConfigRange(from: number, to: number, limit = 5000): WifiConfigRow[] {
  return getDb()
    .prepare(
      'SELECT ts, payload_json FROM wifi_config WHERE ts BETWEEN ? AND ? AND group_id IS ? ORDER BY ts ASC LIMIT ?',
    )
    .all(from, to, scope(), limit) as WifiConfigRow[];
}

export function insertAlertEvent(e: AlertEventRow, opts?: { notify?: boolean }): void {
  // state/resolved_ts are optional on the row (migration 007): default to a
  // firing row so every existing fire-only call site is unchanged. A resolved
  // row carries state='resolved' + resolved_ts, and dispatchAlert renders it as
  // a recovery notification — so resolve notifications reuse this same path.
  const row = {
    ...e,
    state: e.state ?? 'firing',
    resolved_ts: e.resolved_ts ?? null,
    device_id: e.device_id ?? null,
  };
  const res = getDb()
    .prepare(
      'INSERT INTO alert_event (ts, type, severity, payload_json, state, resolved_ts, device_id) VALUES (@ts,@type,@severity,@payload_json,@state,@resolved_ts,@device_id)',
    )
    .run(row);
  // Attach the auto-incremented id before dispatch so downstream push payloads
  // (webhook/email) can correlate the alert back to this DB row. Previously the
  // fire-and-forget dispatch fired with id undefined, so payloads carried id: null.
  e.id = Number(res.lastInsertRowid);
  // A snooze on this type mutes the push but never the record. This is the one
  // place every alert_event passes through — lifecycle alerts and point-in-time
  // events alike — so it is where the snooze is applied. A snooze that this
  // event ends (expired, or until_resolved meeting its recovery) is removed.
  let snoozed = false;
  try {
    const key = snoozeKey(row.device_id, e.type);
    const decision = snoozeDecision(getAlertSnooze(key), row);
    snoozed = !decision.notify;
    if (decision.clear) deleteAlertSnooze(key);
  } catch {
    /* a snooze lookup failure must not cost the notification */
  }
  // notify:false records the row without pushing it — used when an alert is
  // closed because monitoring stopped, which is not a recovery worth announcing.
  if (opts?.notify === false || snoozed) return;
  // Phase 2: fan the just-persisted event out to email/webhook channels.
  // Fire-and-forget — never awaits nor throws, so the collector's write path
  // is never blocked or destabilized by a slow/broken push (mirrors the
  // fire-and-forget ethos of link-fail.ts and persist.ts). Passes the resolved
  // row (with state) so the message builders can render "recovered".
  try {
    void dispatchAlert({ ...e, state: row.state, resolved_ts: row.resolved_ts });
  } catch {
    /* never let push break the write */
  }
}

// --- active_alert registry (migration 007) ---
// The single source of truth for "what is firing right now". lifecycle.ts is
// the only caller; it reads/writes these to enforce fire-once / resolve-once.

/** Return the active (currently-firing) alert for a dedup key, or null. */
export function getActiveAlert(dedupKey: string): ActiveAlertRow | null {
  const row = getDb().prepare('SELECT * FROM active_alert WHERE dedup_key = ?').get(dedupKey) as
    ActiveAlertRow | undefined;
  return row ?? null;
}

/** Insert (or replace) an active-alert row. Called when a fault first fires. */
export function upsertActiveAlert(row: ActiveAlertRow): void {
  getDb()
    .prepare(
      'INSERT OR REPLACE INTO active_alert (dedup_key, type, severity, fired_ts, fired_id, payload_json, device_id) VALUES (@dedup_key,@type,@severity,@fired_ts,@fired_id,@payload_json,@device_id)',
    )
    .run({ ...row, fired_id: row.fired_id ?? null, device_id: row.device_id ?? null });
}

/** Remove an active-alert row. Called when a fault resolves. */
export function deleteActiveAlert(dedupKey: string): void {
  getDb().prepare('DELETE FROM active_alert WHERE dedup_key = ?').run(dedupKey);
}

/** Record that a reminder for an active alert went out (alerts/reminder.ts). */
export function markActiveAlertReminded(dedupKey: string, ts: number): void {
  getDb()
    .prepare(
      'UPDATE active_alert SET reminded_ts = ?, remind_count = remind_count + 1 WHERE dedup_key = ?',
    )
    .run(ts, dedupKey);
}

/** All currently-firing alerts — used by boot reconciliation to rebuild the
 *  collector's edge baseline and close alerts that cleared while offline. */
export function listActiveAlerts(): ActiveAlertRow[] {
  return getDb().prepare('SELECT * FROM active_alert ORDER BY fired_ts').all() as ActiveAlertRow[];
}

/** Give pre-migration-009 registry rows (device_id NULL, dedup_key = bare type)
 *  to a device: stamp the device id and rewrite the key to '<device>:<type>'.
 *  A row whose scoped key already exists is dropped instead — the scoped row is
 *  the newer one. Returns how many rows were adopted. */
export function adoptUnscopedActiveAlerts(deviceId: string): number {
  const db = getDb();
  const run = db.transaction(() => {
    db.prepare(
      `DELETE FROM active_alert
        WHERE device_id IS NULL
          AND EXISTS (SELECT 1 FROM active_alert s WHERE s.dedup_key = ? || ':' || active_alert.type)`,
    ).run(deviceId);
    return db
      .prepare(
        `UPDATE active_alert SET device_id = ?, dedup_key = ? || ':' || type WHERE device_id IS NULL`,
      )
      .run(deviceId, deviceId).changes;
  });
  return run();
}

// --- app_config KV ---

/** Get a config value by key. Returns null if not set. */
export function getConfig(key: string): string | null {
  const row = getDb().prepare('SELECT value_json FROM app_config WHERE key = ?').get(key) as
    { value_json: string } | undefined;
  return row?.value_json ?? null;
}

/** The cloud monitoring (heartbeat) server. */
export const DEFAULT_HEARTBEAT_URL = 'https://cloud.dishywarden.com';

/** Base URL of the cloud monitoring server. It is not a user setting; the
 *  HEARTBEAT_URL environment variable exists for testing against another
 *  server, like HEARTBEAT_PUBKEY for its key. An address saved by an older
 *  version (app_config heartbeat_url) is ignored. */
export function heartbeatUrl(): string {
  return (process.env.HEARTBEAT_URL || '').trim() || DEFAULT_HEARTBEAT_URL;
}

/** Set a config value. Upserts the key. */
export function setConfig(key: string, value: string): void {
  getDb()
    .prepare('INSERT OR REPLACE INTO app_config (key, value_json) VALUES (?, ?)')
    .run(key, value);
}

/** Remove a config key. */
export function deleteConfig(key: string): void {
  getDb().prepare('DELETE FROM app_config WHERE key = ?').run(key);
}

// --- notify config (alert-push channels + rules, stored as JSON in app_config) ---

/** The persisted notify config. Stored as JSON under 'notify_config' (mirrors
 *  device_groups). A missing/corrupt blob falls back to safe defaults (push
 *  disabled) inside parseNotifyConfig — never throws, so a bad value can't
 *  crash boot or the poll loop. */
export function getNotifyConfig(): NotifyConfig {
  return parseNotifyConfig(getConfig('notify_config'));
}

/** Persist the notify config. The caller (routes) merges + validates before
 *  calling; this just serializes the typed blob to the KV store. */
export function setNotifyConfig(cfg: NotifyConfig): void {
  setConfig('notify_config', JSON.stringify(cfg));
}

// --- device groups (managed connection profiles; stored as JSON in app_config) ---

/** All managed device groups. Empty array if none configured yet. */
export function getDeviceGroups(): DeviceGroup[] {
  const j = getConfig('device_groups');
  if (!j) return [];
  try {
    const arr = JSON.parse(j) as DeviceGroup[];
    return Array.isArray(arr) ? arr : [];
  } catch {
    /* corrupt JSON — treat as no groups rather than crashing the poll */ return [];
  }
}

/** Replace the full set of device groups. */
export function setDeviceGroups(groups: DeviceGroup[]): void {
  setConfig('device_groups', JSON.stringify(groups));
}

/**
 * Active device groups.
 *
 * Several groups can be active at once; every active group is polled in the
 * background. `active_device_groups` holds their ids (JSON list). One of them
 * is the default device (`active_device_group`, the key from when only one
 * group could be active): what a request that names no device looks at, and
 * what a remote server using this one as an agent gets.
 */
export function getActiveDeviceGroupIds(): string[] {
  const raw = getConfig('active_device_groups');
  let ids: string[] | null = null;
  if (raw !== null) {
    try {
      const v = JSON.parse(raw);
      if (Array.isArray(v)) ids = v.filter((x): x is string => typeof x === 'string' && !!x);
    } catch {
      /* corrupt — fall back to the single-device key */
    }
  }
  if (ids === null) {
    // Written by a version that had one active group.
    const single = getConfig('active_device_group');
    ids = single ? [single] : [];
  }
  const known = new Set(getDeviceGroups().map((g) => g.id));
  return [...new Set(ids)].filter((id) => known.has(id));
}

function writeActive(ids: string[], defaultId: string | null): void {
  setConfig('active_device_groups', JSON.stringify(ids));
  setConfig('active_device_group', defaultId ?? '');
}

/** The default device: the stored one while it is active, else the first
 *  active group, else null. */
export function getDefaultDeviceGroupId(): string | null {
  const ids = getActiveDeviceGroupIds();
  const stored = getConfig('active_device_group');
  return stored && ids.includes(stored) ? stored : (ids[0] ?? null);
}

/** Make a group active (collected in the background) and the default device. */
export function activateDeviceGroup(id: string): void {
  const ids = getActiveDeviceGroupIds();
  writeActive(ids.includes(id) ? ids : [...ids, id], id);
}

/** Stop collecting a group. The default device moves to another active group
 *  when this was it. */
export function deactivateDeviceGroup(id: string): void {
  const ids = getActiveDeviceGroupIds().filter((x) => x !== id);
  const stored = getConfig('active_device_group');
  writeActive(ids, stored && stored !== id && ids.includes(stored) ? stored : (ids[0] ?? null));
}

/**
 * The device the current work is for: the device of the async scope
 * (config/device-context.ts — a collector poll, or the device a browser
 * selected), else the default device. null when no group is active.
 */
export function getActiveDeviceGroupId(): string | null {
  return contextDeviceId() ?? getDefaultDeviceGroupId();
}

/** Single-device form, kept for first-run seeding: make `id` the only active
 *  group, or with null deactivate everything. */
export function setActiveDeviceGroupId(id: string | null): void {
  writeActive(id ? [id] : [], id);
}

// --- agent access (this server acting as a remote agent) ---
// When agent mode is on, the proxied data routes require an x-agent-token
// header from non-loopback callers; loopback (the agent's own dashboard) is
// always exempt (see auth/agent-access.ts). The token is a shared secret
// minted on first enable — the operator copies it from the settings page and
// pastes it into the connecting server's agent group.

/** Whether this server exposes itself as a remote agent (token-gated). */
export function getAgentMode(): boolean {
  return getConfig('agent_mode') === 'true';
}

/** Enable/disable agent mode (does not touch an existing token, so toggling
 *  off+on is non-destructive — use regenerate to rotate the token). */
export function setAgentMode(on: boolean): void {
  setConfig('agent_mode', on ? 'true' : 'false');
}

/** The agent access token (null until first enabled). */
export function getAgentToken(): string | null {
  return getConfig('agent_token');
}

/** Store the agent access token. */
export function setAgentToken(token: string): void {
  setConfig('agent_token', token);
}

/** Query recent alert events, optionally filtered by severity and time window. */
export function queryAlerts(since: number, limit = 50): AlertEventRow[] {
  return getDb()
    .prepare('SELECT * FROM alert_event WHERE ts >= ? ORDER BY ts DESC LIMIT ?')
    .all(since, limit) as AlertEventRow[];
}

/** Dashboard aggregate stats: fault count, reboot count, boot time. */
export function getDashboardStats(): {
  faultCount: number;
  rebootCount: number;
  bootTime: number | null;
} {
  const db = getDb();
  const alertRow = db.prepare('SELECT COUNT(*) as n FROM alert_event').get() as
    { n: number } | undefined;
  const latest = db
    .prepare(
      'SELECT extra_json, uptime_s FROM metric_raw WHERE group_id IS ? ORDER BY ts DESC LIMIT 1',
    )
    .get(scope()) as { extra_json: string | null; uptime_s: number | null } | undefined;
  let rebootCount = 0;
  let bootTime: number | null = null;
  if (latest) {
    try {
      const extra = JSON.parse(latest.extra_json || '{}');
      rebootCount = extra.bootcount ?? 0;
    } catch {
      /* ignore parse errors */
    }
    if (latest.uptime_s != null) {
      bootTime = Date.now() - latest.uptime_s * 1000;
    }
  }
  return { faultCount: alertRow?.n ?? 0, rebootCount, bootTime };
}

/** Range query over alert_event with optional type/severity filters. Mirrors
 *  queryRange's BETWEEN+ORDER+LIMIT, with a dynamically built WHERE for the
 *  optional filters. Ordered DESC (newest first) for the fault list. */
export function queryAlertsRange(
  from: number,
  to: number,
  limit = 500,
  type?: string,
  severity?: string,
): AlertEventRow[] {
  const where: string[] = ['ts BETWEEN ? AND ?'];
  const params: unknown[] = [from, to];
  if (type) {
    where.push('type = ?');
    params.push(type);
  }
  if (severity) {
    where.push('severity = ?');
    params.push(severity);
  }
  params.push(limit);
  return getDb()
    .prepare(`SELECT * FROM alert_event WHERE ${where.join(' AND ')} ORDER BY ts DESC LIMIT ?`)
    .all(...params) as AlertEventRow[];
}

/** One (bucket, module, severity) tuple of the alert-count aggregation. `ts` is
 *  the bucket start (epoch ms), `n` the event count in that bucket. */
export interface AlertAggRow {
  ts: number;
  module: FaultModule;
  severity: string;
  n: number;
}

/** Time-bucketed alert_event count over [fromMs, toMs], split by module +
 *  severity. Mirrors queryRangeAgg's integer-modulo bucket math. SQL groups by
 *  (bucket, type, severity) — the module is a TS derivation (not a column), so
 *  the DAO post-maps type -> module via classifyAlert and collapses multiple
 *  types that share a module into one (bucket, module, severity) row. Resolved
 *  rows are skipped so a fault's firing/resolved pair counts once. Returns at
 *  most `buckets` distinct bucket starts. */
export function queryAlertsAgg(fromMs: number, toMs: number, buckets: number): AlertAggRow[] {
  const span = Math.max(1, toMs - fromMs);
  const bucketMs = Math.max(1000, Math.ceil(span / Math.max(1, buckets)));
  const raw = getDb()
    .prepare(
      `SELECT ts - (CAST(ts AS INTEGER) % CAST(@bucketMs AS INTEGER)) AS ts,
              type, severity, COUNT(*) AS n
       FROM alert_event
       WHERE ts BETWEEN @from AND @to AND state != 'resolved'
       GROUP BY (ts - (CAST(ts AS INTEGER) % CAST(@bucketMs AS INTEGER))), type, severity
       ORDER BY ts ASC`,
    )
    .all({ bucketMs, from: fromMs, to: toMs }) as Array<{
    ts: number;
    type: string;
    severity: string;
    n: number;
  }>;
  const map = new Map<string, AlertAggRow>();
  for (const r of raw) {
    const module = classifyAlert(r.type).module;
    const key = `${r.ts}|${module}|${r.severity}`;
    const ex = map.get(key);
    if (ex) ex.n += r.n;
    else map.set(key, { ts: r.ts, module, severity: r.severity, n: r.n });
  }
  return [...map.values()].sort((a, b) => a.ts - b.ts);
}

/** One bucket of the availability aggregation from dish_history.pop_ping_drop_rate.
 *  dish_history is 1 Hz, so outageSamples * 1000 = unavailable ms. */
export interface AvailabilityRow {
  ts: number; // bucket start (epoch ms)
  totalSamples: number; // measured 1 Hz samples in the bucket
  outageSamples: number; // samples with drop rate >= threshold
  unavailableMs: number; // outageSamples * 1000 (1 Hz)
  availabilityPct: number; // (1 - outage/total) * 100
  avgDropRate: number | null; // AVG(pop_ping_drop_rate) for context
}

/** Time-bucketed availability / fault-duration over dish_history. Per bucket:
 *  count samples whose pop_ping_drop_rate >= threshold (full-outage seconds by
 *  default) and derive % available + unavailable ms. Only non-null drop-rate
 *  seconds are counted (a null sample is "no data", not "available"). Mirrors
 *  queryDishHistoryAgg's bucket math. */
export function queryAvailability(
  fromMs: number,
  toMs: number,
  buckets: number,
  threshold = 1.0,
): AvailabilityRow[] {
  const span = Math.max(1, toMs - fromMs);
  const bucketMs = Math.max(1000, Math.ceil(span / Math.max(1, buckets)));
  const rows = getDb()
    .prepare(
      `SELECT ts - (CAST(ts AS INTEGER) % CAST(@bucketMs AS INTEGER)) AS ts,
              COUNT(*) AS totalSamples,
              SUM(CASE WHEN pop_ping_drop_rate >= @threshold THEN 1 ELSE 0 END) AS outageSamples,
              AVG(pop_ping_drop_rate) AS avgDropRate
       FROM dish_history
       WHERE ts BETWEEN @from AND @to AND pop_ping_drop_rate IS NOT NULL
         AND group_id IS @group
       GROUP BY (ts - (CAST(ts AS INTEGER) % CAST(@bucketMs AS INTEGER)))
       ORDER BY ts ASC`,
    )
    .all({ bucketMs, from: fromMs, to: toMs, threshold, group: scope() }) as Array<{
    ts: number;
    totalSamples: number;
    outageSamples: number;
    avgDropRate: number | null;
  }>;
  return rows.map((r) => {
    const total = r.totalSamples || 0;
    const out = r.outageSamples || 0;
    return {
      ts: r.ts,
      totalSamples: total,
      outageSamples: out,
      unavailableMs: out * 1000,
      availabilityPct: total > 0 ? (1 - out / total) * 100 : 100,
      avgDropRate: r.avgDropRate,
    };
  });
}

// --- position_estimate ---

let insPosition: ReturnType<ReturnType<typeof getDb>['prepare']> | null = null;

function insertPositionStmt() {
  if (!insPosition) {
    insPosition = getDb().prepare(
      `INSERT INTO position_estimate
       (ts_est, lat, lon, alt, az_offset, el_offset, rmse, quality, n_obs,
        window_start, window_end, tle_age_ms, seed, jacobian_rank, condition_number,
        matched_json, gps_json)
       VALUES (@ts_est,@lat,@lon,@alt,@az_offset,@el_offset,@rmse,@quality,@n_obs,
               @window_start,@window_end,@tle_age_ms,@seed,@jacobian_rank,@condition_number,
               @matched_json,@gps_json)`,
    );
  }
  return insPosition;
}

/** Insert one position estimate (PositionEstimate -> position_estimate row). */
export function insertPositionEstimate(e: PositionEstimate): void {
  insertPositionStmt().run({
    ts_est: e.ts,
    lat: e.lat,
    lon: e.lon,
    alt: e.alt,
    az_offset: e.azOffset,
    el_offset: e.elOffset,
    rmse: Number.isFinite(e.rmse) ? e.rmse : null,
    quality: e.quality,
    n_obs: e.nObs,
    window_start: e.window.start,
    window_end: e.window.end,
    tle_age_ms: e.tleAgeMs,
    seed: e.seed,
    jacobian_rank: e.jacobianRank,
    condition_number: e.conditionNumber,
    matched_json: e.matched.length ? JSON.stringify(e.matched) : null,
    gps_json: e.gps ? JSON.stringify(e.gps) : null,
  });
}

/** Map a position_estimate row back to a PositionEstimate. */
function rowToEstimate(r: PositionEstimateRow): PositionEstimate {
  return {
    ts: r.ts_est,
    lat: r.lat,
    lon: r.lon,
    alt: r.alt,
    azOffset: r.az_offset ?? 0,
    elOffset: r.el_offset ?? 0,
    rmse: r.rmse ?? NaN,
    quality: r.quality as Quality,
    nObs: r.n_obs,
    window: { start: r.window_start, end: r.window_end },
    tleAgeMs: r.tle_age_ms,
    seed: (r.seed as PositionEstimate['seed']) ?? 'multistart',
    matched: r.matched_json ? (JSON.parse(r.matched_json) as PositionEstimate['matched']) : [],
    jacobianRank: r.jacobian_rank ?? 0,
    conditionNumber: r.condition_number,
    gps: r.gps_json ? (JSON.parse(r.gps_json) as PositionEstimate['gps']) : null,
  };
}

/** Latest position estimate (for warm-start seed + /api/position on boot). */
export function latestPositionEstimate(): PositionEstimate | null {
  const r = getDb()
    .prepare('SELECT * FROM position_estimate ORDER BY ts_est DESC LIMIT 1')
    .get() as PositionEstimateRow | undefined;
  return r ? rowToEstimate(r) : null;
}

/** Range query over position estimates (for a history endpoint). */
export function queryPositionRange(from: number, to: number, limit = 500): PositionEstimate[] {
  const rows = getDb()
    .prepare(
      'SELECT * FROM position_estimate WHERE ts_est BETWEEN ? AND ? ORDER BY ts_est ASC LIMIT ?',
    )
    .all(from, to, limit) as PositionEstimateRow[];
  return rows.map(rowToEstimate);
}

// --- alert_snooze + false-positive label (migration 012) ---

export function getAlertSnooze(dedupKey: string): AlertSnoozeRow | null {
  const row = getDb().prepare('SELECT * FROM alert_snooze WHERE dedup_key = ?').get(dedupKey) as
    AlertSnoozeRow | undefined;
  return row ?? null;
}

export function upsertAlertSnooze(row: AlertSnoozeRow): void {
  getDb()
    .prepare(
      'INSERT OR REPLACE INTO alert_snooze (dedup_key, type, device_id, mode, until_ts, created_ts) VALUES (@dedup_key,@type,@device_id,@mode,@until_ts,@created_ts)',
    )
    .run(row);
}

export function deleteAlertSnooze(dedupKey: string): boolean {
  return getDb().prepare('DELETE FROM alert_snooze WHERE dedup_key = ?').run(dedupKey).changes > 0;
}

/** Snoozes still in force. Expired temporary rows are deleted on the way. */
export function listAlertSnoozes(now: number = Date.now()): AlertSnoozeRow[] {
  const db = getDb();
  db.prepare("DELETE FROM alert_snooze WHERE mode = 'temporary' AND until_ts <= ?").run(now);
  return db.prepare('SELECT * FROM alert_snooze ORDER BY created_ts').all() as AlertSnoozeRow[];
}

export function getAlertEvent(id: number): AlertEventRow | null {
  const row = getDb().prepare('SELECT * FROM alert_event WHERE id = ?').get(id) as
    AlertEventRow | undefined;
  return row ?? null;
}

/** alert_event rows by id (used to load the firing rows of active alerts). */
export function getAlertEventsByIds(ids: number[]): AlertEventRow[] {
  if (ids.length === 0) return [];
  const marks = ids.map(() => '?').join(',');
  return getDb()
    .prepare(`SELECT * FROM alert_event WHERE id IN (${marks})`)
    .all(...ids) as AlertEventRow[];
}

/** Label (or un-label) one alert_event row as a false positive. */
export function setAlertFalsePositive(id: number, value: boolean): boolean {
  return (
    getDb()
      .prepare('UPDATE alert_event SET false_positive = ? WHERE id = ?')
      .run(value ? 1 : 0, id).changes > 0
  );
}

// --- notify_queue (offline notification queue, migration 010) ---
// Read and written only by alerts/dispatcher.ts, through the store handed to
// the push engine at boot (alerts/index.ts).

export function enqueueNotification(row: Omit<QueuedNotification, 'id'>): void {
  getDb()
    .prepare(
      'INSERT INTO notify_queue (channel_id, alert_type, severity, event_json, queued_at, reason) VALUES (@channel_id,@alert_type,@severity,@event_json,@queued_at,@reason)',
    )
    .run(row);
}

/** Every waiting notification, oldest first. */
export function pendingNotifications(): QueuedNotification[] {
  return getDb()
    .prepare('SELECT * FROM notify_queue ORDER BY queued_at ASC, id ASC')
    .all() as QueuedNotification[];
}

export function removeNotifications(ids: number[]): void {
  if (ids.length === 0) return;
  const db = getDb();
  const del = db.prepare('DELETE FROM notify_queue WHERE id = ?');
  db.transaction((list: number[]) => {
    for (const id of list) del.run(id);
  })(ids);
}

export function countPendingNotifications(): number {
  const row = getDb().prepare('SELECT COUNT(*) AS n FROM notify_queue').get() as { n: number };
  return row.n;
}

// --- probes: definitions (app_config 'probes') + results (probe_result, migration 011) ---

/** The stored probe list. Entries that fail validation are left out. */
export function getProbes(): ProbeConfig[] {
  return parseProbeList(getConfig('probes'));
}

export function setProbes(probes: ProbeConfig[]): void {
  setConfig('probes', JSON.stringify(probes));
}

/**
 * Route tracing used to be a setting of its own (traceroute_enabled / _target /
 * _interval); it is a probe type now. An install that had it enabled gets one
 * equivalent probe, once, so the diagnostics page keeps tracing after the
 * upgrade. A former "manual only" interval (0) becomes hourly.
 */
export function migrateTracerouteSetting(): void {
  if (getConfig('traceroute_migrated') === 'true') return;
  setConfig('traceroute_migrated', 'true');
  if (getConfig('traceroute_enabled') !== 'true') return;
  const probes = getProbes();
  if (probes.some((p) => p.type === 'traceroute')) return;
  const iv = parseInt(getConfig('traceroute_interval') || '', 10);
  const v = validateProbe(
    {
      name: 'Route trace',
      type: 'traceroute',
      target: getConfig('traceroute_target') || '1.1.1.1',
      interval: Number.isFinite(iv) && iv > 0 ? iv : 3600,
    },
    'ptrace' + Date.now().toString(36),
  );
  if (v.ok) setProbes([...probes, v.probe]);
}

export function insertProbeResult(r: ProbeResult): void {
  getDb()
    .prepare(
      'INSERT INTO probe_result (ts, probe_id, ok, rtt_ms, error, detail, extra_json) VALUES (@ts,@probe_id,@ok,@rtt_ms,@error,@detail,@extra_json)',
    )
    .run({
      ts: r.ts,
      probe_id: r.probeId,
      ok: r.ok ? 1 : 0,
      rtt_ms: r.rttMs,
      error: r.error ?? null,
      detail: r.detail ?? null,
      extra_json: r.dual ? JSON.stringify({ dual: r.dual, failureMode: r.failureMode }) : null,
    });
}

export interface ProbeResultRow {
  ts: number;
  probe_id: string;
  ok: number;
  rtt_ms: number | null;
  error: string | null;
  detail: string | null;
}

/** One probe's results in a time range, oldest first. */
export function queryProbeResults(
  probeId: string,
  from: number,
  to: number,
  limit = 5000,
): ProbeResultRow[] {
  return getDb()
    .prepare(
      'SELECT ts, probe_id, ok, rtt_ms, error, detail FROM probe_result WHERE probe_id = ? AND ts BETWEEN ? AND ? ORDER BY ts ASC LIMIT ?',
    )
    .all(probeId, from, to, limit) as ProbeResultRow[];
}

// --- alert rule config (thresholds + per-rule enable), one JSON blob in app_config ---

/** The stored alert-rule config, or the defaults when unset / corrupt. */
export function getRuleConfig(): RuleConfig {
  let raw: unknown = null;
  try {
    raw = JSON.parse(getConfig('alert_rules') || 'null');
  } catch {
    /* corrupt — fall back to defaults */
  }
  return parseRuleConfig(raw);
}

export function setRuleConfig(cfg: RuleConfig): void {
  setConfig('alert_rules', JSON.stringify(cfg));
}

// --- remote access: administrator account, sessions, audit log (migration 018) ---

export interface AuthUserRow {
  id: number;
  username: string;
  pw_hash: string;
  totp_secret_enc: string | null;
  totp_last_step: number | null;
  failed_count: number;
  locked_until: number | null;
  lock_count: number;
  created_at: number;
  updated_at: number;
}

/** The administrator, or null before one is set up. */
export function getAuthUser(): AuthUserRow | null {
  return (getDb().prepare('SELECT * FROM auth_user WHERE id = 1').get() as AuthUserRow) ?? null;
}

/** Create the administrator, or change the username and password. */
export function upsertAuthUser(username: string, pwHash: string, now = Date.now()): void {
  getDb()
    .prepare(
      `INSERT INTO auth_user (id, username, pw_hash, created_at, updated_at) VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET username = excluded.username, pw_hash = excluded.pw_hash,
         updated_at = excluded.updated_at`,
    )
    .run(username, pwHash, now, now);
}

/** Bind an authenticator (sealed secret) and replace the recovery codes, in one transaction. */
export function setAuthTotp(secretEnc: string, codeHashes: string[], now = Date.now()): void {
  const db = getDb();
  db.transaction(() => {
    db.prepare(
      'UPDATE auth_user SET totp_secret_enc = ?, totp_last_step = NULL, updated_at = ? WHERE id = 1',
    ).run(secretEnc, now);
    db.prepare('DELETE FROM auth_recovery_code').run();
    const ins = db.prepare('INSERT INTO auth_recovery_code (code_hash) VALUES (?)');
    for (const h of codeHashes) ins.run(h);
  })();
}

/** Remove the account, its recovery codes and every session. */
export function deleteAuthUser(): void {
  const db = getDb();
  db.transaction(() => {
    db.prepare('DELETE FROM auth_user').run();
    db.prepare('DELETE FROM auth_recovery_code').run();
    db.prepare('DELETE FROM auth_session').run();
    // Paired clients were let in by this account; without it they have no owner.
    db.prepare('UPDATE auth_api_key SET revoked_at = ? WHERE revoked_at IS NULL').run(Date.now());
  })();
}

/** Record an accepted TOTP step, refusing one at or before the last (replay). */
export function advanceTotpStep(step: number): boolean {
  const r = getDb()
    .prepare(
      'UPDATE auth_user SET totp_last_step = ? WHERE id = 1 AND (totp_last_step IS NULL OR totp_last_step < ?)',
    )
    .run(step, step);
  return r.changes === 1;
}

export function setAuthFailures(
  failedCount: number,
  lockedUntil: number | null,
  lockCount: number,
): void {
  getDb()
    .prepare('UPDATE auth_user SET failed_count = ?, locked_until = ?, lock_count = ? WHERE id = 1')
    .run(failedCount, lockedUntil, lockCount);
}

export interface RecoveryCodeRow {
  id: number;
  code_hash: string;
  used_at: number | null;
}

export function listUnusedRecoveryCodes(): RecoveryCodeRow[] {
  return getDb()
    .prepare('SELECT id, code_hash, used_at FROM auth_recovery_code WHERE used_at IS NULL')
    .all() as RecoveryCodeRow[];
}

/** Mark a recovery code used. False when it already was (a concurrent login). */
export function useRecoveryCode(id: number, now = Date.now()): boolean {
  return (
    getDb()
      .prepare('UPDATE auth_recovery_code SET used_at = ? WHERE id = ? AND used_at IS NULL')
      .run(now, id).changes === 1
  );
}

export interface AuthSessionRow {
  id_hash: string;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
  step_up_at: number | null;
  ip: string | null;
  user_agent: string | null;
  remember: number;
}

export function insertAuthSession(row: AuthSessionRow): void {
  getDb()
    .prepare(
      `INSERT INTO auth_session (id_hash, created_at, last_seen_at, expires_at, step_up_at, ip, user_agent, remember)
       VALUES (@id_hash, @created_at, @last_seen_at, @expires_at, @step_up_at, @ip, @user_agent, @remember)`,
    )
    .run(row);
}

export function getAuthSession(idHash: string): AuthSessionRow | null {
  return (
    (getDb().prepare('SELECT * FROM auth_session WHERE id_hash = ?').get(idHash) as
      AuthSessionRow | undefined) ?? null
  );
}

export function listAuthSessions(): AuthSessionRow[] {
  return getDb()
    .prepare('SELECT * FROM auth_session ORDER BY last_seen_at DESC')
    .all() as AuthSessionRow[];
}

export function touchAuthSession(idHash: string, now: number, ip: string | null): void {
  getDb()
    .prepare('UPDATE auth_session SET last_seen_at = ?, ip = COALESCE(?, ip) WHERE id_hash = ?')
    .run(now, ip, idHash);
}

export function stepUpAuthSession(idHash: string, now: number): void {
  getDb().prepare('UPDATE auth_session SET step_up_at = ? WHERE id_hash = ?').run(now, idHash);
}

export function deleteAuthSession(idHash: string): boolean {
  return getDb().prepare('DELETE FROM auth_session WHERE id_hash = ?').run(idHash).changes > 0;
}

/** Delete the sessions whose hash starts with `prefix` (the id shown in the session list). */
export function deleteAuthSessionByPrefix(prefix: string): number {
  if (!/^[0-9a-f]{8,64}$/.test(prefix)) return 0;
  return getDb()
    .prepare('DELETE FROM auth_session WHERE substr(id_hash, 1, ?) = ?')
    .run(prefix.length, prefix).changes;
}

export function deleteAllAuthSessions(): number {
  return getDb().prepare('DELETE FROM auth_session').run().changes;
}

/** Revoke every API key's step-up, so admin writes ask for a code again. */
export function clearApiKeyStepUps(): void {
  getDb().prepare('UPDATE auth_api_key SET step_up_at = NULL').run();
}

export interface AuthApiKeyRow {
  key_id: string;
  secret_hash: string;
  name: string;
  /** JSON array: ["read"] or ["read","admin"]. */
  scopes: string;
  step_up_at: number | null;
  created_at: number;
  expires_at: number | null;
  last_used_at: number | null;
  last_used_ip: string | null;
  revoked_at: number | null;
}

export function insertAuthApiKey(row: AuthApiKeyRow): void {
  getDb()
    .prepare(
      `INSERT INTO auth_api_key (key_id, secret_hash, name, scopes, step_up_at, created_at, expires_at, last_used_at, last_used_ip, revoked_at)
       VALUES (@key_id, @secret_hash, @name, @scopes, @step_up_at, @created_at, @expires_at, @last_used_at, @last_used_ip, @revoked_at)`,
    )
    .run(row);
}

export function getAuthApiKey(keyId: string): AuthApiKeyRow | null {
  return (
    (getDb().prepare('SELECT * FROM auth_api_key WHERE key_id = ?').get(keyId) as
      AuthApiKeyRow | undefined) ?? null
  );
}

/** Every key, newest first; revoked ones too, for the record. */
export function listAuthApiKeys(): AuthApiKeyRow[] {
  return getDb()
    .prepare('SELECT * FROM auth_api_key ORDER BY revoked_at IS NOT NULL, created_at DESC')
    .all() as AuthApiKeyRow[];
}

export function touchAuthApiKey(keyId: string, now: number, ip: string | null): void {
  getDb()
    .prepare(
      'UPDATE auth_api_key SET last_used_at = ?, last_used_ip = COALESCE(?, last_used_ip) WHERE key_id = ?',
    )
    .run(now, ip, keyId);
}

export function stepUpAuthApiKey(keyId: string, now: number): void {
  getDb().prepare('UPDATE auth_api_key SET step_up_at = ? WHERE key_id = ?').run(now, keyId);
}

/** Revoke a key. False when there is no such live key. */
export function revokeAuthApiKey(keyId: string, now: number): boolean {
  return (
    getDb()
      .prepare(
        'UPDATE auth_api_key SET revoked_at = ?, step_up_at = NULL WHERE key_id = ? AND revoked_at IS NULL',
      )
      .run(now, keyId).changes > 0
  );
}

export interface AuthLogRow {
  id?: number;
  ts: number;
  event: string;
  zone: string | null;
  ip: string | null;
  user_agent: string | null;
  subject: string | null;
  detail: string | null;
}

export function insertAuthLog(row: AuthLogRow): void {
  getDb()
    .prepare(
      'INSERT INTO auth_log (ts, event, zone, ip, user_agent, subject, detail) VALUES (@ts, @event, @zone, @ip, @user_agent, @subject, @detail)',
    )
    .run(row);
}

export function listAuthLog(limit = 200): AuthLogRow[] {
  return getDb()
    .prepare('SELECT * FROM auth_log ORDER BY ts DESC, id DESC LIMIT ?')
    .all(Math.max(1, Math.min(1000, limit))) as AuthLogRow[];
}

/** Drop audit entries older than the cutoff and sessions past their limit. */
export function pruneAuthData(logCutoffMs: number, now = Date.now()): void {
  const db = getDb();
  db.prepare('DELETE FROM auth_log WHERE ts < ?').run(logCutoffMs);
  db.prepare('DELETE FROM auth_session WHERE expires_at < ?').run(now);
  // Revoked or expired keys stay listed as long as the audit log keeps them.
  db.prepare('DELETE FROM auth_api_key WHERE COALESCE(revoked_at, expires_at) < ?').run(
    logCutoffMs,
  );
}
