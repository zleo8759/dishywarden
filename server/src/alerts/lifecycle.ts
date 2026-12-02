// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Alert lifecycle — the single fire-once / resolve-once seam for all
 * state-based alerts (alert flags, obstruction, link_failure, heartbeat_ping).
 *
 * Before this module, each alert source kept its own in-memory dedup state
 * (collector prevAlerts, link-fail/heartbeat throttles) that was lost on every
 * restart or device-group switch, and a fault that cleared was silently dropped
 * — no "recovered" row, no recovery notification. This centralizes both edges
 * against the persisted active_alert registry (migration 007):
 *
 *   raiseAlert(type)   — fire ONCE. If the type is already active, do nothing
 *                        (dedup, survives restart). Otherwise register it and
 *                        write a firing alert_event (which dispatches a notify).
 *   resolveAlert(type) — resolve ONCE. If the type is not active, do nothing.
 *                        Otherwise clear the registry row and write a resolved
 *                        alert_event (which dispatches a recovery notify).
 *
 * possible_outage is deliberately NOT routed through here — it is a one-shot
 * throughput spike with no natural recovery moment (see the plan / user choice).
 *
 * Both writes go through insertAlertEvent, so notifications (fire AND resolve)
 * reuse the existing dispatchAlert gates with no separate delivery path.
 *
 * Alerts are scoped to a device group (migration 009): the registry key is
 * '<deviceId>:<type>', so the same fault type can be live on one device without
 * shadowing another. Only one group is collected at a time, so when the active
 * group changes, the previous device's alerts are CLOSED (closeDeviceAlerts) —
 * a resolved row is written so the alert stops showing as active, but no
 * recovery is pushed, because nothing recovered: monitoring simply stopped.
 *
 * The logic is built over an injected AlertStore so it can be tested without a
 * database; the module-level functions below are that logic bound to the DAO
 * and the device registry.
 */
import {
  insertAlertEvent,
  getActiveAlert,
  upsertActiveAlert,
  deleteActiveAlert,
  listActiveAlerts,
  adoptUnscopedActiveAlerts,
} from '../db/dao.js';
import { deviceRegistry } from '../config/devices.js';
import type { ActiveAlertRow, AlertEventRow } from '../db/schema.js';

type Severity = AlertEventRow['severity'];

/** Why an alert was closed without the fault having recovered. */
export type CloseReason = 'device_deactivated' | 'device_switched' | 'device_deleted';

/** The persistence the lifecycle needs. The DAO satisfies it; tests pass a fake. */
export interface AlertStore {
  insertAlertEvent(e: AlertEventRow, opts?: { notify?: boolean }): void;
  getActiveAlert(dedupKey: string): ActiveAlertRow | null;
  upsertActiveAlert(row: ActiveAlertRow): void;
  deleteActiveAlert(dedupKey: string): void;
  listActiveAlerts(): ActiveAlertRow[];
  adoptUnscopedActiveAlerts(deviceId: string): number;
}

/**
 * Scope for alerts that belong to this server rather than to a device group —
 * probe alerts, which run with or without a dish. Stored in device_id like a
 * device, so the key, dedup and snooze logic are shared, but switching or
 * deactivating a device group never closes them.
 */
export const SERVER_SCOPE = '@server';

/** Registry key for an alert type on a device (bare type when device-less). */
export function alertDedupKey(deviceId: string | null | undefined, type: string): string {
  return deviceId ? `${deviceId}:${type}` : type;
}

export interface AlertLifecycle {
  raiseAlert(type: string, severity: Severity, payload?: unknown, ts?: number): boolean;
  resolveAlert(type: string, ts?: number): boolean;
  resolveAlertOfType(type: string, ts?: number): number;
  closeDeviceAlerts(deviceId: string, reason: CloseReason, ts?: number): number;
  /** `monitored`: every device group being collected (default: only this one). */
  reconcileDeviceAlerts(deviceId: string, ts?: number, monitored?: string[]): string[];
}

export function createAlertLifecycle(
  store: AlertStore,
  currentDeviceId: () => string | null,
): AlertLifecycle {
  /** The live row for a type on the current device. Falls back to a bare-type
   *  row written before migration 009 that no device has adopted yet. */
  function findActive(type: string): ActiveAlertRow | null {
    const deviceId = currentDeviceId();
    const scoped = store.getActiveAlert(alertDedupKey(deviceId, type));
    if (scoped || !deviceId || deviceId === SERVER_SCOPE) return scoped;
    const bare = store.getActiveAlert(type);
    return bare && bare.device_id == null ? bare : null;
  }

  /** Write the resolved row for an active alert and clear its registry row. */
  function finish(active: ActiveAlertRow, ts: number, closedBy?: CloseReason): void {
    const firedPayload = active.payload_json ? safeParse(active.payload_json) : null;
    store.insertAlertEvent(
      {
        ts,
        type: active.type,
        severity: active.severity,
        state: 'resolved',
        resolved_ts: ts,
        device_id: active.device_id ?? null,
        payload_json: JSON.stringify({
          resolved: true,
          firedTs: active.fired_ts,
          durationMs: Math.max(0, ts - active.fired_ts),
          fired: firedPayload,
          ...(closedBy ? { closedBy } : {}),
        }),
      },
      // A close is not a recovery — record it, but do not announce it.
      closedBy ? { notify: false } : undefined,
    );
    store.deleteActiveAlert(active.dedup_key);
  }

  return {
    /**
     * Fire an alert if it is not already active on the current device.
     * Idempotent: a second call for a type that is still firing is a no-op
     * (this is the dedup — "do not raise the same alert twice").
     *
     * @returns true if a new alert fired, false if it was already active.
     */
    raiseAlert(type, severity, payload, ts = Date.now()) {
      if (findActive(type)) return false; // already firing — dedup
      const deviceId = currentDeviceId();
      const payloadJson = payload != null ? JSON.stringify(payload) : null;
      const event: AlertEventRow = {
        ts,
        type,
        severity,
        payload_json: payloadJson,
        state: 'firing',
        device_id: deviceId,
      };
      // insertAlertEvent sets event.id from the INSERT, then dispatches the notify.
      store.insertAlertEvent(event);
      store.upsertActiveAlert({
        dedup_key: alertDedupKey(deviceId, type),
        type,
        severity,
        fired_ts: ts,
        fired_id: event.id ?? null,
        payload_json: payloadJson,
        device_id: deviceId,
      });
      return true;
    },

    /**
     * Resolve an active alert on the current device. Idempotent: resolving a
     * type that is not active is a no-op (resolve-once). Writes a resolved
     * alert_event carrying the fault's duration + original fire time, then
     * clears the registry row. The resolved row reuses the fired severity so it
     * clears the same notification gates the fire did.
     *
     * @returns true if an alert was resolved, false if nothing was active.
     */
    resolveAlert(type, ts = Date.now()) {
      const active = findActive(type);
      if (!active) return false; // not firing — nothing to resolve
      finish(active, ts);
      return true;
    },

    /** Resolve every active alert of a type, whichever device owns it. For
     *  retiring an alert type that no code raises any more. */
    resolveAlertOfType(type, ts = Date.now()) {
      const rows = store.listActiveAlerts().filter((a) => a.type === type);
      for (const row of rows) finish(row, ts);
      return rows.length;
    },

    /** Close every active alert of a device that is no longer monitored. The
     *  alerts stop counting as active, and no recovery notification is sent. */
    closeDeviceAlerts(deviceId, reason, ts = Date.now()) {
      const rows = store.listActiveAlerts().filter((a) => a.device_id === deviceId);
      for (const row of rows) finish(row, ts, reason);
      return rows.length;
    },

    /**
     * Make the registry consistent with `deviceId` being the monitored device:
     * adopt rows from before migration 009, and close alerts left behind by a
     * device that is no longer monitored (deactivated, or a crash while one was).
     *
     * @returns the alert types still active on this device, so the caller can
     *          rebuild its edge baseline after a restart.
     */
    reconcileDeviceAlerts(deviceId, ts = Date.now(), monitored = [deviceId]) {
      store.adoptUnscopedActiveAlerts(deviceId);
      const keep = new Set(monitored);
      const mine: string[] = [];
      for (const row of store.listActiveAlerts()) {
        if (row.device_id === deviceId) mine.push(row.type);
        // Server-scoped alerts are not any device's to close, and neither are
        // those of the other devices that are still monitored.
        else if (row.device_id !== SERVER_SCOPE && !keep.has(row.device_id ?? '')) {
          finish(row, ts, 'device_switched');
        }
      }
      return mine;
    },
  };
}

const lifecycle = createAlertLifecycle(
  {
    insertAlertEvent,
    getActiveAlert,
    upsertActiveAlert,
    deleteActiveAlert,
    listActiveAlerts,
    adoptUnscopedActiveAlerts,
  },
  () => deviceRegistry.getActiveSpec()?.groupId ?? null,
);

/** The same lifecycle for server-scoped alerts (see SERVER_SCOPE). */
const serverLifecycle = createAlertLifecycle(
  {
    insertAlertEvent,
    getActiveAlert,
    upsertActiveAlert,
    deleteActiveAlert,
    listActiveAlerts,
    adoptUnscopedActiveAlerts,
  },
  () => SERVER_SCOPE,
);
export const raiseServerAlert = serverLifecycle.raiseAlert;
export const resolveServerAlert = serverLifecycle.resolveAlert;

export const raiseAlert = lifecycle.raiseAlert;
export const resolveAlert = lifecycle.resolveAlert;
export const resolveAlertOfType = lifecycle.resolveAlertOfType;
export const closeDeviceAlerts = lifecycle.closeDeviceAlerts;
export const reconcileDeviceAlerts = lifecycle.reconcileDeviceAlerts;

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}
