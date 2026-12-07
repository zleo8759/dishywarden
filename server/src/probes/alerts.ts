// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Alerts from probe state. Pure: given the probes and their latest states,
 * say which of the probe alerts should be active and with what evidence. The
 * caller applies the verdict through the alert lifecycle, which makes raising
 * and resolving idempotent.
 *
 *   dns_failure              — a dual DNS probe has failed several times in a
 *                              row because names do not resolve.
 *   probe_source_unavailable — it failed because the DNS server it tests could
 *                              not be reached at all. That is a different fault
 *                              ("the server is gone", not "DNS is broken"), so
 *                              it gets its own alert instead of a misleading one.
 *   (neither)                — it failed because its own settings are wrong
 *                              (failureMode 'config'): no query was sent.
 *
 *   internet_unreachable     — every ping probe aimed at the public internet
 *                              is down. One failing target among several is
 *                              that target's problem, not the connection's.
 *   lan_unreachable          — a ping probe aimed at the local network (router,
 *                              gateway, NAS) is down. Separates "the house
 *                              network is broken" from "the dish is broken".
 *
 * Dependency suppression: when every ping probe aimed at the public internet is
 * down, the internet is down and failing DNS is a symptom, not a finding —
 * dns_failure and probe_source_unavailable are both withheld
 * (internet_unreachable already tells the story).
 *
 * Both alerts are one-per-type, not one-per-probe: the lifecycle keys alerts by
 * type, so several failing probes show up as one alert listing all of them.
 *
 * Adapted from DishyWarden (MIT), checkDnsProbe / triggerDnsAlert in
 * src/alerting/manager.ts.
 */
import { isLanHost } from '../alerts/target-scope.js';
import type { ProbeConfig, ProbeState } from './types.js';

/** Consecutive failures before a probe counts as down. */
export const FAILURE_CONFIRM_COUNT = 3;

export const DNS_FAILURE_TYPE = 'dns_failure';
export const PROBE_SOURCE_TYPE = 'probe_source_unavailable';
export const INTERNET_UNREACHABLE_TYPE = 'internet_unreachable';
export const LAN_UNREACHABLE_TYPE = 'lan_unreachable';

/** Every alert type raised from probes. They live in the server scope. */
export const PROBE_ALERT_TYPES: ReadonlySet<string> = new Set([
  DNS_FAILURE_TYPE,
  PROBE_SOURCE_TYPE,
  INTERNET_UNREACHABLE_TYPE,
  LAN_UNREACHABLE_TYPE,
]);

export type DnsDiagnosis =
  /** The resolver in use fails while the public baseline works. */
  | 'resolver_down'
  /** Both fail: the network, or the name itself. */
  | 'both_failed'
  /** The resolver fails and the baseline is misconfigured: no comparison. */
  | 'no_baseline';

export interface ProbeAlertVerdict {
  /** Evidence when dns_failure should be active, else null. */
  dnsFailure: Record<string, unknown> | null;
  /** Evidence when probe_source_unavailable should be active, else null. */
  sourceUnavailable: Record<string, unknown> | null;
  /** Evidence when internet_unreachable should be active, else null. */
  internetUnreachable: Record<string, unknown> | null;
  /** Evidence when lan_unreachable should be active, else null. */
  lanUnreachable: Record<string, unknown> | null;
  /** True when the DNS alerts were withheld because the internet itself is down. */
  suppressed: boolean;
}

function confirmedDown(state: ProbeState | undefined): boolean {
  return !!state && !state.reachable && state.consecutiveFailures >= FAILURE_CONFIRM_COUNT;
}

/** True when there is at least one public ping probe and all of them are down. */
export function internetDown(probes: ProbeConfig[], states: Map<string, ProbeState>): boolean {
  const publicPings = probes.filter((p) => p.enabled && p.type === 'ping' && !isLanHost(p.target));
  return publicPings.length > 0 && publicPings.every((p) => confirmedDown(states.get(p.id)));
}

export function evaluateProbeAlerts(
  probes: ProbeConfig[],
  stateList: ProbeState[],
): ProbeAlertVerdict {
  const states = new Map(stateList.map((s) => [s.probeId, s]));
  const failing: Array<Record<string, unknown>> = [];
  const unreachable: Array<Record<string, unknown>> = [];

  for (const p of probes) {
    if (!p.enabled || p.type !== 'dns_dual') continue;
    const st = states.get(p.id);
    if (!confirmedDown(st) || !st?.last) continue;
    const { last } = st;
    const entry = {
      probe: p.name,
      name: p.target,
      server: p.server ?? 'system',
      baseline: p.baseline,
      error: last.error,
      consecutiveFailures: st.consecutiveFailures,
    };
    // The probe's own settings are wrong: no query was sent, so there is
    // nothing to say about DNS. The probes page shows the error.
    if (last.failureMode === 'config') continue;
    if (last.failureMode === 'unreachable') {
      unreachable.push(entry);
    } else {
      const base = last.dual?.baseline;
      const diagnosis: DnsDiagnosis = base?.ok
        ? 'resolver_down'
        : base?.failureMode === 'config'
          ? 'no_baseline'
          : 'both_failed';
      failing.push({ ...entry, diagnosis, baselineError: last.dual?.baseline.error });
    }
  }

  const pingEntry = (p: ProbeConfig) => {
    const st = states.get(p.id);
    return {
      probe: p.name,
      target: p.target,
      error: st?.last?.error,
      consecutiveFailures: st?.consecutiveFailures,
    };
  };
  const pings = probes.filter((p) => p.enabled && p.type === 'ping');
  const netDown = internetDown(probes, states);
  const lanDown = pings.filter((p) => isLanHost(p.target) && confirmedDown(states.get(p.id)));

  const suppressed = netDown && (failing.length > 0 || unreachable.length > 0);
  return {
    internetUnreachable: netDown
      ? { probes: pings.filter((p) => !isLanHost(p.target)).map(pingEntry) }
      : null,
    lanUnreachable: lanDown.length > 0 ? { probes: lanDown.map(pingEntry) } : null,
    dnsFailure: failing.length > 0 && !suppressed ? { probes: failing } : null,
    sourceUnavailable: unreachable.length > 0 && !suppressed ? { probes: unreachable } : null,
    suppressed,
  };
}
