// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Reminders for alerts that stay active.
 *
 * The three notifications of one fault:
 *
 *   new       — pushed at once when the alert fires (lifecycle.raiseAlert).
 *   reminder  — pushed again every `remindMs` while it is still active, so a
 *               fault that lasts for hours is not forgotten after one message.
 *   resolved  — pushed when it recovers, with how long it lasted.
 *
 * A reminder is a notification only: nothing is written to alert_event, the
 * alert list shows the same single occurrence. It passes the same gates as any
 * push (master switch, severity floor, quiet hours, channel routing, snooze)
 * but not the per-type dedup interval, which exists to merge a flapping fault's
 * repeated fires, not to hold back a reminder that is already hours apart.
 *
 * A reminder that no channel accepted (quiet hours, push disabled, snoozed) is
 * not counted: it is tried again on the next tick, so it goes out as soon as
 * the gate opens rather than a whole interval later.
 *
 * Concept from DishyWarden (MIT), src/alerting/manager.ts
 * startUpdateNotificationCheck + database.ts getAlertsNeedingUpdate (an update
 * every 3 hours while an alert is ongoing). The interval is configurable here.
 */
import type { ActiveAlertRow, AlertEventRow } from '../db/schema.js';

/** Default interval: 3 hours, as in DishyWarden. */
export const DEFAULT_REMIND_MS = 3 * 3600_000;
/** Shortest interval that can be configured (0 turns reminders off). */
export const MIN_REMIND_MS = 10 * 60_000;
export const MAX_REMIND_MS = 7 * 86_400_000;

/** A configured interval is valid when it is 0 (off) or within the bounds. */
export function isValidRemindMs(ms: number): boolean {
  return Number.isFinite(ms) && (ms === 0 || (ms >= MIN_REMIND_MS && ms <= MAX_REMIND_MS));
}

/** True when an active alert has gone a whole interval without a notification. */
export function reminderDue(a: ActiveAlertRow, remindMs: number, now: number): boolean {
  if (!(remindMs > 0)) return false;
  return now - (a.reminded_ts ?? a.fired_ts) >= remindMs;
}

/** The event pushed as a reminder. It is sent, never stored in alert_event. */
export function buildReminderEvent(a: ActiveAlertRow, now: number): AlertEventRow {
  let fired: unknown = null;
  if (a.payload_json) {
    try {
      fired = JSON.parse(a.payload_json);
    } catch {
      fired = a.payload_json;
    }
  }
  return {
    id: a.fired_id ?? undefined,
    ts: now,
    type: a.type,
    severity: a.severity,
    state: 'firing',
    device_id: a.device_id ?? null,
    payload_json: JSON.stringify({
      reminder: true,
      firedTs: a.fired_ts,
      durationMs: Math.max(0, now - a.fired_ts),
      count: (a.remind_count ?? 0) + 1,
      fired,
    }),
  };
}

/** Whether an event is a reminder (see buildReminderEvent). Read from the
 *  payload so the mark survives the offline queue, which stores events as JSON. */
export function isReminderEvent(event: Pick<AlertEventRow, 'state' | 'payload_json'>): boolean {
  if (event.state === 'resolved' || !event.payload_json) return false;
  try {
    const p = JSON.parse(event.payload_json) as { reminder?: unknown } | null;
    return !!p && typeof p === 'object' && p.reminder === true;
  } catch {
    return false;
  }
}

export interface ReminderDeps {
  /** Interval in ms; 0 = reminders off. */
  remindMs(): number;
  listActive(): ActiveAlertRow[];
  /** True while notifications of this alert are snoozed. */
  isSnoozed(a: ActiveAlertRow): boolean;
  /** Push the event; resolves to how many channels took it (sent or queued). */
  send(event: AlertEventRow): Promise<number>;
  markReminded(dedupKey: string, ts: number): void;
  now?: () => number;
}

/**
 * Push a reminder for every active alert that is due. Never throws.
 * @returns how many reminders went out.
 */
export async function runReminders(deps: ReminderDeps): Promise<number> {
  let sent = 0;
  try {
    const remindMs = deps.remindMs();
    if (!(remindMs > 0)) return 0;
    const now = (deps.now ?? Date.now)();
    for (const a of deps.listActive()) {
      if (!reminderDue(a, remindMs, now)) continue;
      try {
        if (deps.isSnoozed(a)) continue;
        if ((await deps.send(buildReminderEvent(a, now))) > 0) {
          deps.markReminded(a.dedup_key, now);
          sent++;
        }
      } catch (e) {
        console.error(`[alerts] reminder for ${a.type} failed:`, e);
      }
    }
  } catch (e) {
    console.error('[alerts] reminder check failed:', e);
  }
  return sent;
}
