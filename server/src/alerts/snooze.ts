// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Alert snooze — muting the notifications of one alert type on one device.
 *
 * A snoozed alert is still detected, recorded and shown as active; only its
 * push notifications are withheld. Two modes:
 *
 *   temporary      — for a fixed time ("stop telling me about high latency for
 *                    an hour"). Covers every fire and recovery in the window,
 *                    which is the point for a fault that flaps.
 *   until_resolved — for the current occurrence only. The recovery is not
 *                    announced either (the operator already knows), and the
 *                    snooze ends with it, so the next occurrence notifies.
 *
 * This module is the pure part: validating a request and deciding, for one
 * event, whether to notify and whether the snooze is over. Storage is the DAO's.
 *
 * Concept from DishyWarden (MIT), where snooze is a flag on the alert row. Here
 * it is keyed by type + device instead, because alerts here are an append-only
 * log: the useful thing to mute is the type's next notifications — fires,
 * recoveries and the reminders of an alert that stays active (reminder.ts).
 */
import type { AlertEventRow } from '../db/schema.js';

export type SnoozeMode = 'temporary' | 'until_resolved';

export interface AlertSnoozeRow {
  dedup_key: string;
  type: string;
  device_id: string | null;
  mode: SnoozeMode;
  /** When a temporary snooze ends (epoch ms); null for until_resolved. */
  until_ts: number | null;
  created_ts: number;
}

export const MIN_SNOOZE_MS = 60_000;
export const MAX_SNOOZE_MS = 7 * 86_400_000;

/** Same key shape as active_alert.dedup_key. */
export function snoozeKey(deviceId: string | null | undefined, type: string): string {
  return deviceId ? `${deviceId}:${type}` : type;
}

export type SnoozeRequest = { ok: true; row: AlertSnoozeRow } | { ok: false; error: string };

/**
 * Build a snooze row from an API request.
 *
 * @param isActive whether the type is currently firing on that device — an
 *                 until_resolved snooze of something that is not firing would
 *                 never end, so it is refused.
 */
export function buildSnooze(
  input: { type?: unknown; mode?: unknown; durationMs?: unknown },
  deviceId: string | null,
  isActive: boolean,
  now: number = Date.now(),
): SnoozeRequest {
  const type = typeof input.type === 'string' ? input.type.trim() : '';
  if (!type || type.length > 100) return { ok: false, error: 'validation.snoozeType' };
  const base = { dedup_key: snoozeKey(deviceId, type), type, device_id: deviceId, created_ts: now };

  if (input.mode === 'until_resolved') {
    if (!isActive) return { ok: false, error: 'validation.snoozeNotActive' };
    return { ok: true, row: { ...base, mode: 'until_resolved', until_ts: null } };
  }
  if (input.mode === 'temporary') {
    const ms = Number(input.durationMs);
    if (!Number.isFinite(ms) || ms < MIN_SNOOZE_MS || ms > MAX_SNOOZE_MS) {
      return { ok: false, error: 'validation.snoozeDuration' };
    }
    return { ok: true, row: { ...base, mode: 'temporary', until_ts: now + Math.trunc(ms) } };
  }
  return { ok: false, error: 'validation.snoozeMode' };
}

/** True while a snooze is in force. */
export function isSnoozeActive(
  s: AlertSnoozeRow | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!s) return false;
  return s.mode === 'until_resolved' || (s.until_ts !== null && s.until_ts > now);
}

/**
 * What a snooze means for one event about to be pushed.
 *   notify — whether to push it.
 *   clear  — whether the snooze row is finished and should be deleted.
 */
export function snoozeDecision(
  s: AlertSnoozeRow | null | undefined,
  event: Pick<AlertEventRow, 'state'>,
  now: number = Date.now(),
): { notify: boolean; clear: boolean } {
  if (!s) return { notify: true, clear: false };
  if (s.mode === 'temporary') {
    return isSnoozeActive(s, now) ? { notify: false, clear: false } : { notify: true, clear: true };
  }
  // until_resolved: the recovery ends the snooze, and is itself not announced.
  return { notify: false, clear: event.state === 'resolved' };
}
