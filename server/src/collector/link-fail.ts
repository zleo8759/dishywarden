// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { broadcast } from '../realtime/ws.js';
import { raiseAlert, resolveAlert } from '../alerts/lifecycle.js';

/**
 * Link-failure capture for the collector. The flaky SSH/gRPC link is the
 * system's #1 real-world fault, yet until now every timeout / connect error /
 * socket drop was only console.error'd — never persisted.
 *
 * This routes both edges through the shared alert lifecycle (raiseAlert /
 * resolveAlert against the persisted active_alert registry, migration 007)
 * instead of the old in-memory dedup:
 *   - ok -> fail : raiseAlert('link_failure') — fires ONCE. While the link
 *     stays down every poll re-calls this, but the registry suppresses the
 *     duplicate, so a flapping/sustained outage never floods the table and
 *     never re-notifies ("do not re-report an alert until the fault recovers"). Survives restart — the
 *     registry, not a lost in-memory flag, is authoritative.
 *   - fail -> ok : resolveAlert('link_failure') — writes a resolved row + fires
 *     a recovery notification, and clears the registry so the next failure is a
 *     fresh fire ("restore the related state once the fault recovers").
 * Fire-and-forget: storage errors are swallowed so the poll loop is never
 * destabilized.
 */

/** Record an SSH/gRPC link failure as a critical alert_event. Dedup + restart-
 *  safety come from the active_alert registry (raiseAlert is idempotent while
 *  the fault is already firing). Never throws. */
export function recordLinkFailure(e: Error, stage: string): void {
  const now = Date.now();
  try {
    // raiseAlert returns true only on the ok->fail edge (first fire); a repeat
    // while still firing returns false, so we broadcast the WS frame once too.
    const fired = raiseAlert(
      'link_failure',
      'critical',
      { stage, message: (e?.message || String(e)).slice(0, 300) },
      now,
    );
    if (fired) {
      broadcast({ type: 'event', data: { kind: 'link_failure', ts: now, stage } });
    }
  } catch {
    /* fire-and-forget — never block the poll loop */
  }
}

/** Mark the link healthy again (called on a successful poll). Resolves the
 *  active link_failure (recovery notification + registry cleared) exactly once;
 *  a no-op when the link was already up. */
export function markLinkOk(): void {
  const now = Date.now();
  try {
    if (resolveAlert('link_failure', now)) {
      broadcast({ type: 'event', data: { kind: 'resolved', flag: 'link_failure', ts: now } });
    }
  } catch {
    /* fire-and-forget — never block the poll loop */
  }
}
