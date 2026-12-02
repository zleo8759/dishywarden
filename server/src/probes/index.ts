// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Probe service: the scheduler bound to storage, the WebSocket feed and the
 * alert lifecycle. Probes belong to the server, not to a device group, so they
 * run whether or not a dish is being collected, and their alerts are raised in
 * the server scope: activating or deactivating a device group leaves them be.
 */
import { getProbes, insertProbeResult } from '../db/dao.js';
import { broadcast } from '../realtime/ws.js';
import { raiseServerAlert, resolveServerAlert } from '../alerts/lifecycle.js';
import {
  DNS_FAILURE_TYPE,
  INTERNET_UNREACHABLE_TYPE,
  LAN_UNREACHABLE_TYPE,
  PROBE_SOURCE_TYPE,
  evaluateProbeAlerts,
} from './alerts.js';
import { runProbe } from './run.js';
import { ProbeScheduler } from './scheduler.js';
import type { ProbeConfig, ProbeResult, ProbeState } from './types.js';

const scheduler = new ProbeScheduler({
  run: runProbe,
  onResult(result, state, probe) {
    try {
      insertProbeResult(result);
    } catch (e) {
      console.error('[probes] could not store result:', e);
    }
    broadcast({ type: 'probe', data: { ...state, name: probe.name, probeType: probe.type } });
    applyProbeAlerts();
  },
});

/** Bring the probe alerts in line with the current probe states. Raise and
 *  resolve are idempotent, so this runs after every result. */
function applyProbeAlerts(): void {
  try {
    const verdict = evaluateProbeAlerts(scheduler.getProbes(), scheduler.getStates());
    const now = Date.now();
    const sync = (
      type: string,
      evidence: Record<string, unknown> | null,
      severity: 'warning' | 'critical' = 'warning',
    ) => {
      if (evidence) {
        if (raiseServerAlert(type, severity, evidence, now)) {
          broadcast({ type: 'event', data: { kind: 'alert', flag: type, ts: now } });
        }
      } else if (resolveServerAlert(type, now)) {
        broadcast({ type: 'event', data: { kind: 'resolved', flag: type, ts: now } });
      }
    };
    // While suppressed (the internet itself is down) an already-raised
    // DNS alert is left as it is: the DNS fault has not gone away, and
    // resolving it here would announce a recovery that did not happen.
    if (!verdict.suppressed) {
      sync(DNS_FAILURE_TYPE, verdict.dnsFailure);
      sync(PROBE_SOURCE_TYPE, verdict.sourceUnavailable);
    }
    sync(INTERNET_UNREACHABLE_TYPE, verdict.internetUnreachable, 'critical');
    sync(LAN_UNREACHABLE_TYPE, verdict.lanUnreachable);
  } catch (e) {
    console.error('[probes] alert evaluation failed:', e);
  }
}

export function startProbes(): void {
  scheduler.apply(getProbes());
  scheduler.start();
}

export function stopProbes(): void {
  scheduler.stop();
}

/** Pick up a changed probe list (after a create / edit / delete). */
export function reloadProbes(): void {
  scheduler.apply(getProbes());
  applyProbeAlerts();
}

export function getProbeStates(): ProbeState[] {
  return scheduler.getStates();
}

export function runProbeNow(id: string): Promise<ProbeResult | null> {
  return scheduler.runNow(id);
}

export type { ProbeConfig, ProbeResult, ProbeState };
