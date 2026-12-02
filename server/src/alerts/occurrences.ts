// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Alert occurrences — the shape the alert centre and dashboard render.
 *
 * alert_event is an append-only log: a lifecycle fault writes a firing row and,
 * when it clears, a separate resolved row (migration 007). Shown raw, one fault
 * appears twice and its firing row keeps looking "firing" after it recovered.
 * This folds each firing/resolved pair into ONE occurrence with exactly two
 * statuses:
 *
 *   active   — the fault is still live (its firing row is the one registered
 *              in active_alert).
 *   resolved — everything else: faults that recovered, point-in-time events
 *              (possible_outage / outage_* / dish_event describe a moment that
 *              is already over), and pre-007 rows that never got a lifecycle.
 *
 * Severity is normalized to critical | warning | info.
 */
import type { ActiveAlertRow, AlertEventRow } from '../db/schema.js';
import { classifyAlert, FAULT_MODULES, type FaultLevel, type FaultModule } from './classify.js';
import { isSnoozeActive, snoozeKey, type AlertSnoozeRow, type SnoozeMode } from './snooze.js';

export type AlertStatus = 'active' | 'resolved';

export const ALERT_SEVERITIES: FaultLevel[] = ['critical', 'warning', 'info'];

export interface AlertOccurrence extends Omit<AlertEventRow, 'severity'> {
  severity: FaultLevel;
  status: AlertStatus;
  /** When the fault cleared; null while active and for point-in-time events. */
  resolvedTs: number | null;
  durationMs: number | null;
  module: FaultModule;
  typeKey: string;
  causeKey: string;
  solutionKey: string;
  pointInTime: boolean;
  /** The operator marked this occurrence as not a real fault. */
  falsePositive: boolean;
  /** Set on an active occurrence whose notifications are snoozed. */
  snooze: { mode: SnoozeMode; untilTs: number | null } | null;
}

/** The stored severity when it is one of the three levels, else the type's default. */
export function normalizeSeverity(severity: unknown, type: string): FaultLevel {
  return ALERT_SEVERITIES.includes(severity as FaultLevel)
    ? (severity as FaultLevel)
    : classifyAlert(type).level;
}

/** Per-severity tally plus its total. One of these per status, per module. */
export interface SeverityBreakdown {
  critical: number;
  warning: number;
  info: number;
  total: number;
}

/** One module's split by status, each status broken down by severity. */
export interface ModuleBreakdown {
  active: SeverityBreakdown;
  resolved: SeverityBreakdown;
  total: number;
}

export interface AlertSummary {
  /** Active occurrence count — kept flat for the existing tile binding. */
  active: number;
  /** Resolved occurrence count — kept flat for the existing tile binding. */
  resolved: number;
  /** Critical occurrences regardless of status — kept for the existing tile. */
  critical: number;
  /** Every counted occurrence in the window, active + resolved. Occurrences
   *  marked as false positives are left out of this and every other count. */
  total: number;
  /** Occurrences marked as false positives (not counted anywhere above). */
  falsePositives: number;
  /** Active occurrences by severity. */
  activeBySeverity: SeverityBreakdown;
  /** Resolved occurrences by severity. */
  resolvedBySeverity: SeverityBreakdown;
  /** Per fault module, each split by status then severity. Always carries all
   *  four FAULT_MODULES so the frontend can render a stable grid. */
  byModule: Record<FaultModule, ModuleBreakdown>;
}

const emptySeverity = (): SeverityBreakdown => ({
  critical: 0,
  warning: 0,
  info: 0,
  total: 0,
});

/**
 * Tally occurrences for the alert centre: active and resolved each broken down
 * by severity, plus the same split per fault module.
 *
 * Counted over occurrences (not raw alert_event rows), so a firing/resolved pair
 * contributes exactly one entry — the same records the table lists, which is why
 * every tile reconciles with its filter tab.
 */
export function summarizeOccurrences(list: AlertOccurrence[]): AlertSummary {
  const byModule = Object.fromEntries(
    FAULT_MODULES.map((m) => [m, { active: emptySeverity(), resolved: emptySeverity(), total: 0 }]),
  ) as Record<FaultModule, ModuleBreakdown>;

  const summary: AlertSummary = {
    active: 0,
    resolved: 0,
    critical: 0,
    total: 0,
    falsePositives: 0,
    activeBySeverity: emptySeverity(),
    resolvedBySeverity: emptySeverity(),
    byModule,
  };

  for (const o of list) {
    // Not a real fault, by the operator's judgement: keep it out of the tallies.
    if (o.falsePositive) {
      summary.falsePositives++;
      continue;
    }
    summary.total++;
    summary[o.status]++;
    if (o.severity === 'critical') summary.critical++;

    const bucket = o.status === 'active' ? summary.activeBySeverity : summary.resolvedBySeverity;
    bucket[o.severity]++;
    bucket.total++;

    // An unrecognized module would be a classify.ts bug, but guard anyway so a
    // stray type can never crash the summary endpoint.
    const mod = byModule[o.module];
    if (mod) {
      mod[o.status][o.severity]++;
      mod[o.status].total++;
      mod.total++;
    }
  }
  return summary;
}

function firedTsOf(resolvedRow: AlertEventRow): number | null {
  try {
    const p = JSON.parse(resolvedRow.payload_json || '{}') as { firedTs?: unknown };
    return typeof p.firedTs === 'number' ? p.firedTs : null;
  } catch {
    return null;
  }
}

/**
 * Fold alert_event rows (any order) into occurrences, newest first. A resolved
 * row whose firing row fell outside the queried window still yields an
 * occurrence, dated at its original fire time.
 */
export function buildOccurrences(
  rows: AlertEventRow[],
  active: ActiveAlertRow[],
  snoozes: AlertSnoozeRow[] = [],
  now: number = Date.now(),
): AlertOccurrence[] {
  const snoozeByKey = new Map(
    snoozes.filter((s) => isSnoozeActive(s, now)).map((s) => [s.dedup_key, s]),
  );
  const activeIds = new Set(active.map((a) => a.fired_id).filter((id) => id != null));
  const activeKeys = new Set(active.map((a) => `${a.type}|${a.fired_ts}`));

  const resolvedByKey = new Map<string, AlertEventRow>();
  const unmatched: AlertEventRow[] = [];
  for (const r of rows) {
    if (r.state !== 'resolved') continue;
    const firedTs = firedTsOf(r);
    if (firedTs != null) resolvedByKey.set(`${r.type}|${firedTs}`, r);
    else unmatched.push(r);
  }

  const out: AlertOccurrence[] = [];
  const make = (
    r: AlertEventRow,
    ts: number,
    status: AlertStatus,
    resolvedTs: number | null,
  ): AlertOccurrence => {
    const meta = classifyAlert(r.type);
    const snooze =
      status === 'active' ? snoozeByKey.get(snoozeKey(r.device_id, r.type)) : undefined;
    return {
      ...r,
      ts,
      severity: normalizeSeverity(r.severity, r.type),
      status,
      resolvedTs,
      durationMs: resolvedTs != null ? Math.max(0, resolvedTs - ts) : null,
      module: meta.module,
      typeKey: meta.typeKey,
      causeKey: meta.causeKey,
      solutionKey: meta.solutionKey,
      pointInTime: meta.pointInTime === true,
      falsePositive: r.false_positive === 1,
      snooze: snooze ? { mode: snooze.mode, untilTs: snooze.until_ts } : null,
    };
  };

  for (const r of rows) {
    if (r.state === 'resolved') continue;
    const key = `${r.type}|${r.ts}`;
    const resolved = resolvedByKey.get(key);
    if (resolved) resolvedByKey.delete(key);
    const isActive =
      !resolved &&
      !classifyAlert(r.type).pointInTime &&
      ((r.id != null && activeIds.has(r.id)) || activeKeys.has(key));
    const occ = make(r, r.ts, isActive ? 'active' : 'resolved', resolved ? resolved.ts : null);
    // The label may sit on either row of the pair.
    if (resolved?.false_positive === 1) occ.falsePositive = true;
    out.push(occ);
  }
  // Resolved rows left over had their firing row outside the window.
  for (const r of [...resolvedByKey.values(), ...unmatched]) {
    out.push(make(r, firedTsOf(r) ?? r.ts, 'resolved', r.ts));
  }
  return out.sort((a, b) => b.ts - a.ts);
}

/**
 * Add the firing rows of still-active alerts to a window's rows.
 *
 * A time-range query only returns events that happened inside the window, so a
 * fault that fired before it and is still live would be missing from the list —
 * and from the "active" count, which then disagrees with the nav badge. An
 * active fault is current by definition, whatever the window, so its firing row
 * is always included. `matches` applies the same type / severity filter the
 * window query used. Rows already present are not duplicated.
 */
export function mergeActiveFiringRows(
  rows: AlertEventRow[],
  activeFiringRows: AlertEventRow[],
  matches: (r: AlertEventRow) => boolean = () => true,
): AlertEventRow[] {
  const have = new Set(rows.map((r) => r.id));
  const extra = activeFiringRows.filter(
    (r) => r.state !== 'resolved' && !have.has(r.id) && matches(r),
  );
  return extra.length ? [...rows, ...extra] : rows;
}

/** How many faults are live right now: active occurrences, not counting ones
 *  the operator marked as false positives. The single definition behind the nav
 *  badge, the dashboard tile and the alert page's "active" tile. */
export function countActive(list: AlertOccurrence[]): number {
  return list.filter((o) => o.status === 'active' && !o.falsePositive).length;
}
