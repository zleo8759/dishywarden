// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Alert rule engine — turns a dish status sample into raise / resolve decisions.
 *
 * The dish's own alert flags (thermalThrottle, motorsStow, ...) are already
 * turned into alerts by the collector's flag-edge detection. The rules here add
 * what a flag cannot express: thresholds (latency, loss, temperature), derived
 * state (offline, service restricted) and cross-sample patterns (flapping,
 * stuck searching, reboots).
 *
 * Pure by design: no clock, no database, no network. The caller passes the
 * sample, the current time and a state object it keeps between samples, and
 * gets back the transitions to apply through alerts/lifecycle.ts. That keeps
 * every rule testable with plain objects.
 *
 * Rule conditions are adapted from DishyWarden (MIT), src/alerting/manager.ts,
 * with two deliberate differences:
 *
 *   - A field the dish did not report is "unknown", never 0. A rule only fires
 *     on a value that was actually reported, so missing telemetry cannot raise
 *     an alert.
 *   - A condition must hold for a while before it fires, and be clear for a
 *     while before it resolves (fireAfterMs / clearAfterMs). This server can
 *     poll every second; without the hold, one bad sample would fire and the
 *     next good one would resolve, flooding the alert log.
 */
import type { DishStatus } from '../grpc/client.js';
import type { FaultLevel } from './classify.js';
import { hasAlert, readServiceState } from '../dish/service-state.js';

// --- tunables ---------------------------------------------------------------

export interface RuleThresholds {
  /** PoP latency above this is high (ms). */
  highLatencyMs: number;
  /** PoP ping drop rate above this is severe loss (0..1). */
  highPacketLoss: number;
}

export const DEFAULT_RULE_THRESHOLDS: RuleThresholds = {
  highLatencyMs: 100,
  highPacketLoss: 0.05,
};

/** Window for counting ONLINE <-> not-ONLINE flips. */
export const LINK_FLIP_WINDOW_MS = 10 * 60_000;
/** This many flips inside the window count as frequent reconnects. */
export const LINK_FLIP_THRESHOLD = 3;
/** No flip for this long means the link has settled; the alert clears. */
export const LINK_FLIP_QUIET_MS = 5 * 60_000;
/** Searching for this long without getting online is a fault of its own. */
export const SEARCHING_STUCK_MS = 10 * 60_000;
/** Window for counting changes in the connected-router count. */
export const ROUTER_FLAP_WINDOW_MS = 10 * 60_000;
export const ROUTER_FLAP_THRESHOLD = 3;
export const ROUTER_FLAP_QUIET_MS = 5 * 60_000;
/** How long a detected reboot stays active before it clears on its own. */
export const REBOOT_HOLD_MS = 5 * 60_000;
/** Uptime must drop by more than this to count as a reboot (seconds). */
const REBOOT_UPTIME_SLACK_S = 5;

const MBPS = 1024 * 1024;
const LOW_THROUGHPUT_BPS = 5 * MBPS;
const LOW_SNR_DB = 5;
const WEATHER_SNR_DB = 15;
const HIGH_DISH_TEMP_C = 70;
const HIGH_PSU_TEMP_C = 80;
const SLOW_ETHERNET_MBPS = 500;
const MIN_GPS_SATS = 4;
const MAX_ATTITUDE_UNCERTAINTY_DEG = 3;

/** Hold for metrics that jitter sample to sample. */
const METRIC_HOLD = { fireAfterMs: 60_000, clearAfterMs: 60_000 };
/** Hold for things that legitimately take minutes after a boot (GPS cold
 *  start, attitude filter convergence). */
const SETTLE_HOLD = { fireAfterMs: 5 * 60_000, clearAfterMs: 60_000 };
const NO_HOLD = { fireAfterMs: 0, clearAfterMs: 0 };

// --- state kept between samples ---------------------------------------------

export interface RuleEngineState {
  /** Whether the previous sample was ONLINE; null before the first sample. */
  lastOnline: boolean | null;
  /** Timestamps of ONLINE <-> not-ONLINE flips inside the window. */
  linkFlips: number[];
  /** When the dish entered SEARCHING; null while it is not searching. */
  searchingSince: number | null;
  /** True once a connected router has been seen. Until then an absent router
   *  list means "unknown" (bypass mode, or firmware that does not report it). */
  routerSeen: boolean;
  lastRouterCount: number | null;
  routerCountChanges: number[];
  lastUptimeS: number | null;
  lastRebootTs: number | null;
  /** Per-rule hold bookkeeping: since when the condition has been true / false. */
  hold: Map<string, { trueSince: number | null; falseSince: number | null }>;
  /** Rule ids currently raised. Seeded from the registry after a restart. */
  firing: Set<string>;
}

export function createRuleEngineState(firing: Iterable<string> = []): RuleEngineState {
  return {
    lastOnline: null,
    linkFlips: [],
    searchingSince: null,
    routerSeen: false,
    lastRouterCount: null,
    routerCountChanges: [],
    lastUptimeS: null,
    lastRebootTs: null,
    hold: new Map(),
    firing: new Set([...firing].filter((id) => RULE_IDS.has(id))),
  };
}

// --- rule definitions -------------------------------------------------------

interface RuleContext {
  now: number;
  state: RuleEngineState;
  thresholds: RuleThresholds;
}

export interface AlertRule {
  /** alert_event.type. Must have an entry in alerts/classify.ts. */
  id: string;
  severity: FaultLevel;
  /** False for rules that are too noisy to enable without the operator opting in. */
  defaultEnabled: boolean;
  fireAfterMs: number;
  clearAfterMs: number;
  /** Evidence for the alert payload when the condition holds, else null. */
  check(s: DishStatus, ctx: RuleContext): Record<string, unknown> | null;
}

const recent = (stamps: number[], now: number, windowMs: number): number[] =>
  stamps.filter((t) => now - t <= windowMs);

const mbps = (bps: number | undefined): number | undefined =>
  bps === undefined ? undefined : Math.round((bps / MBPS) * 10) / 10;

/** alignmentStats.attitudeUncertaintyDeg — carried in `extra` by the parser. */
function attitudeUncertaintyDeg(s: DishStatus): number | undefined {
  const align = s.extra?.alignmentStats as { attitudeUncertaintyDeg?: unknown } | undefined;
  const v = align?.attitudeUncertaintyDeg;
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

export const ALERT_RULES: AlertRule[] = [
  {
    // The dish answers gRPC but has no downlink and no router. An unreachable
    // dish is link_failure, raised by the collector, not this.
    id: 'dish_offline',
    severity: 'critical',
    defaultEnabled: true,
    ...METRIC_HOLD,
    check: (s) => (s.state === 'OFFLINE' ? { state: s.state, uptimeS: s.uptimeS } : null),
  },
  {
    id: 'high_latency',
    severity: 'warning',
    defaultEnabled: true,
    ...METRIC_HOLD,
    check: (s, { thresholds }) =>
      s.popPingLatencyMs !== undefined && s.popPingLatencyMs > thresholds.highLatencyMs
        ? {
            popPingLatencyMs: s.popPingLatencyMs,
            thresholdMs: thresholds.highLatencyMs,
            popPingDropRate: s.popPingDropRate,
          }
        : null,
  },
  {
    id: 'high_packet_loss',
    severity: 'critical',
    defaultEnabled: true,
    ...METRIC_HOLD,
    check: (s, { thresholds }) =>
      s.popPingDropRate !== undefined && s.popPingDropRate > thresholds.highPacketLoss
        ? {
            popPingDropRate: s.popPingDropRate,
            threshold: thresholds.highPacketLoss,
            popPingLatencyMs: s.popPingLatencyMs,
          }
        : null,
  },
  {
    id: 'currentlyObstructed',
    severity: 'warning',
    defaultEnabled: true,
    ...METRIC_HOLD,
    check: (s) =>
      s.currentlyObstructed === true
        ? { currentlyObstructed: true, fractionObstructed: s.fractionObstructed }
        : null,
  },
  {
    id: 'alignment_issue',
    severity: 'warning',
    defaultEnabled: true,
    ...SETTLE_HOLD,
    check: (s) => {
      const uncertainty = attitudeUncertaintyDeg(s);
      const notConverged =
        s.attitudeEstimationState !== undefined && s.attitudeEstimationState !== 'FILTER_CONVERGED';
      const uncertain = uncertainty !== undefined && uncertainty > MAX_ATTITUDE_UNCERTAINTY_DEG;
      return notConverged || uncertain
        ? {
            attitudeEstimationState: s.attitudeEstimationState,
            attitudeUncertaintyDeg: uncertainty,
          }
        : null;
    },
  },
  {
    // gpsValid is undefined when the dish sends no gpsStats at all, so a
    // firmware without GPS reporting never trips this.
    id: 'gnss_positioning',
    severity: 'warning',
    defaultEnabled: true,
    ...SETTLE_HOLD,
    check: (s) =>
      s.gpsValid !== undefined && (s.gpsValid === false || (s.gpsSats ?? 0) < MIN_GPS_SATS)
        ? { gpsValid: s.gpsValid, gpsSats: s.gpsSats ?? 0 }
        : null,
  },
  {
    // The dish's own slowEthernetSpeeds flag already raises an alert; this
    // covers a low negotiated speed the flag did not report.
    id: 'slow_ethernet',
    severity: 'warning',
    defaultEnabled: true,
    ...NO_HOLD,
    check: (s) =>
      s.ethSpeedMbps !== undefined &&
      s.ethSpeedMbps > 0 &&
      s.ethSpeedMbps < SLOW_ETHERNET_MBPS &&
      !hasAlert(s, 'slowEthernetSpeeds')
        ? { ethSpeedMbps: s.ethSpeedMbps, downlinkMbps: mbps(s.downlinkBps) }
        : null,
  },
  {
    id: 'router_flapping',
    severity: 'warning',
    defaultEnabled: true,
    ...NO_HOLD,
    check: (s, { now, state }) => {
      const changes = recent(state.routerCountChanges, now, ROUTER_FLAP_WINDOW_MS);
      if (changes.length < ROUTER_FLAP_THRESHOLD) return null;
      const last = changes[changes.length - 1];
      return now - last <= ROUTER_FLAP_QUIET_MS
        ? { changeCount: changes.length, routerCount: state.lastRouterCount, state: s.state }
        : null;
    },
  },
  {
    // Off by default: throughput measures what the network is being used for,
    // not what the link could carry, so an idle network would trip this.
    id: 'low_throughput',
    severity: 'warning',
    defaultEnabled: false,
    ...METRIC_HOLD,
    check: (s) => {
      // Under a service limit, low throughput is the effect, not the fault.
      if (readServiceState(s).limited) return null;
      return s.state === 'ONLINE' && (s.downlinkBps ?? 0) < LOW_THROUGHPUT_BPS
        ? {
            downlinkMbps: mbps(s.downlinkBps ?? 0),
            uplinkMbps: mbps(s.uplinkBps),
            popPingLatencyMs: s.popPingLatencyMs,
          }
        : null;
    },
  },
  {
    id: 'low_snr',
    severity: 'warning',
    defaultEnabled: true,
    ...METRIC_HOLD,
    check: (s) =>
      s.state === 'ONLINE' && s.snr !== undefined && s.snr < LOW_SNR_DB
        ? {
            snr: s.snr,
            popPingDropRate: s.popPingDropRate,
            fractionObstructed: s.fractionObstructed,
          }
        : null,
  },
  {
    // Partial loss with a clear view of the sky is most likely weather. Near
    // total loss is a disconnect, and loss with an obstruction is the obstruction.
    id: 'severe_weather',
    severity: 'warning',
    defaultEnabled: true,
    ...METRIC_HOLD,
    check: (s) => {
      if (s.state !== 'ONLINE') return null;
      const drop = s.popPingDropRate ?? 0;
      const partialLoss = drop > 0.1 && drop < 0.95;
      const lowSnr = (s.snr ?? 0) < WEATHER_SNR_DB;
      const clearSky = s.currentlyObstructed !== true && (s.fractionObstructed ?? 0) < 0.05;
      return partialLoss && lowSnr && clearSky
        ? { popPingDropRate: drop, snr: s.snr, fractionObstructed: s.fractionObstructed }
        : null;
    },
  },
  {
    id: 'high_temperature',
    severity: 'warning',
    defaultEnabled: true,
    ...METRIC_HOLD,
    check: (s) =>
      (s.temperature !== undefined && s.temperature > HIGH_DISH_TEMP_C) ||
      (s.psuTemperature !== undefined && s.psuTemperature > HIGH_PSU_TEMP_C)
        ? { temperature: s.temperature, psuTemperature: s.psuTemperature }
        : null,
  },
  {
    // The dish restarted: its uptime went backwards. A firmware update does
    // this too, so one reboot is a warning; repeated ones point at PoE / power.
    id: 'dish_reboot',
    severity: 'warning',
    defaultEnabled: true,
    ...NO_HOLD,
    check: (s, { now, state }) =>
      state.lastRebootTs !== null && now - state.lastRebootTs <= REBOOT_HOLD_MS
        ? { rebootDetectedTs: state.lastRebootTs, uptimeS: s.uptimeS }
        : null,
  },
  {
    // A router was attached earlier and is gone now, while the dish still has
    // a link. Never fires before a router has been seen.
    id: 'router_offline',
    severity: 'critical',
    defaultEnabled: true,
    ...METRIC_HOLD,
    check: (s, { state }) =>
      state.routerSeen &&
      state.lastRouterCount === 0 &&
      (s.state === 'ONLINE' || s.state === 'SEARCHING')
        ? { routerCount: 0, state: s.state, ethSpeedMbps: s.ethSpeedMbps }
        : null,
  },
  {
    id: 'frequent_searching',
    severity: 'warning',
    defaultEnabled: true,
    ...NO_HOLD,
    check: (s, { now, state }) => {
      const flips = recent(state.linkFlips, now, LINK_FLIP_WINDOW_MS);
      const lastFlip = flips[flips.length - 1];
      if (flips.length >= LINK_FLIP_THRESHOLD && now - lastFlip <= LINK_FLIP_QUIET_MS) {
        return { reason: 'flapping', flipCount: flips.length, state: s.state };
      }
      if (state.searchingSince !== null && now - state.searchingSince >= SEARCHING_STUCK_MS) {
        return { reason: 'stuck_searching', searchingSince: state.searchingSince, state: s.state };
      }
      return null;
    },
  },
  {
    id: 'service_restricted',
    severity: 'critical',
    defaultEnabled: true,
    ...NO_HOLD,
    check: (s) => {
      const st = readServiceState(s);
      return st.restricted
        ? { classOfService: st.classOfService, disablementCode: st.disablementCode }
        : null;
    },
  },
  {
    // installPending has its own flag alert; this is the explicit disablement code.
    id: 'service_not_activated',
    severity: 'critical',
    defaultEnabled: true,
    ...NO_HOLD,
    check: (s) =>
      s.disablementCode === 'NOT_ACTIVATED' ? { disablementCode: s.disablementCode } : null,
  },
  {
    id: 'account_suspended',
    severity: 'critical',
    defaultEnabled: true,
    ...NO_HOLD,
    check: (s) => {
      const st = readServiceState(s);
      return st.suspended
        ? { classOfService: st.classOfService, disablementCode: st.disablementCode }
        : null;
    },
  },
];

/**
 * The one rule that is not driven by status samples: the dish could not be
 * scheduled onto a satellite. Its evidence is the outage list in get_history,
 * so the collector's history path evaluates it (checkNoSchedule) and raises /
 * resolves it directly; evaluateRules never touches it.
 */
export const NO_SCHEDULE_RULE = {
  id: 'no_satellite_schedule',
  severity: 'warning' as FaultLevel,
  defaultEnabled: true,
};

/** get_history returns past outages in a sliding window, so an outage being
 *  listed does not mean it is happening now. Only one that ended within this
 *  window (or is still running) counts as current. */
export const OUTAGE_FRESH_WINDOW_MS = 2 * 60_000;

/** Evidence for a current NO_SCHEDULE outage, else null. */
export function checkNoSchedule(
  outages: Array<{ startMs: number; durationMs: number; cause: string }> | undefined,
  now: number = Date.now(),
): Record<string, unknown> | null {
  const fresh = (outages ?? []).filter(
    (o) =>
      (o.cause || '').toUpperCase().includes('SCHEDULE') &&
      o.startMs + o.durationMs >= now - OUTAGE_FRESH_WINDOW_MS,
  );
  if (fresh.length === 0) return null;
  return {
    outageCount: fresh.length,
    totalDurationMs: fresh.reduce((sum, o) => sum + o.durationMs, 0),
    latestStartMs: Math.max(...fresh.map((o) => o.startMs)),
  };
}

const RULE_IDS = new Set([...ALERT_RULES.map((r) => r.id), NO_SCHEDULE_RULE.id]);

/** True for an alert type owned by the rule engine (or the outage rule). */
export function isRuleId(type: string): boolean {
  return RULE_IDS.has(type);
}

/** Every configurable rule with its default, in definition order — for the settings API. */
export function listRules(): Array<{ id: string; severity: FaultLevel; defaultEnabled: boolean }> {
  return [...ALERT_RULES, NO_SCHEDULE_RULE].map((r) => ({
    id: r.id,
    severity: r.severity,
    defaultEnabled: r.defaultEnabled,
  }));
}

// --- config -----------------------------------------------------------------

export interface RuleConfig {
  thresholds: RuleThresholds;
  /** Per-rule override of defaultEnabled. A rule not listed uses its default. */
  enabled: Record<string, boolean>;
}

export const DEFAULT_RULE_CONFIG: RuleConfig = {
  thresholds: DEFAULT_RULE_THRESHOLDS,
  enabled: {},
};

export function isRuleEnabled(
  rule: { id: string; defaultEnabled: boolean },
  config: RuleConfig,
): boolean {
  return config.enabled[rule.id] ?? rule.defaultEnabled;
}

/** Build a RuleConfig from untrusted input (the stored JSON, or a PUT body).
 *  Out-of-range and unknown values fall back to the defaults, so a bad value
 *  can never disable alerting or make a rule fire constantly. */
export function parseRuleConfig(raw: unknown): RuleConfig {
  const obj = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const t =
    obj.thresholds !== null && typeof obj.thresholds === 'object'
      ? (obj.thresholds as Record<string, unknown>)
      : {};
  const num = (v: unknown, min: number, max: number, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : fallback;

  const enabled: Record<string, boolean> = {};
  if (obj.enabled !== null && typeof obj.enabled === 'object') {
    for (const [id, v] of Object.entries(obj.enabled as Record<string, unknown>)) {
      if (RULE_IDS.has(id) && typeof v === 'boolean') enabled[id] = v;
    }
  }
  return {
    thresholds: {
      highLatencyMs: num(t.highLatencyMs, 10, 5000, DEFAULT_RULE_THRESHOLDS.highLatencyMs),
      highPacketLoss: num(t.highPacketLoss, 0.001, 1, DEFAULT_RULE_THRESHOLDS.highPacketLoss),
    },
    enabled,
  };
}

// --- evaluation -------------------------------------------------------------

export interface RuleRaise {
  type: string;
  severity: FaultLevel;
  evidence: Record<string, unknown>;
}

export interface RuleTransitions {
  raise: RuleRaise[];
  resolve: string[];
}

/** Fold one sample into the cross-sample state (flips, router count, reboots). */
function observe(s: DishStatus, state: RuleEngineState, now: number): void {
  if (s.state !== undefined) {
    const online = s.state === 'ONLINE';
    if (state.lastOnline !== null && state.lastOnline !== online) state.linkFlips.push(now);
    state.lastOnline = online;
    if (s.state === 'SEARCHING') state.searchingSince ??= now;
    else state.searchingSince = null;
  }
  state.linkFlips = recent(state.linkFlips, now, LINK_FLIP_WINDOW_MS);

  // proto3 omits an empty router list, so "no routers" and "not reported" look
  // the same. Treat a missing list as zero only once a router has been seen.
  if (s.routers !== undefined && s.routers.length > 0) state.routerSeen = true;
  const count = s.routers !== undefined ? s.routers.length : state.routerSeen ? 0 : null;
  if (count !== null) {
    if (state.lastRouterCount !== null && state.lastRouterCount !== count) {
      state.routerCountChanges.push(now);
    }
    state.lastRouterCount = count;
  }
  state.routerCountChanges = recent(state.routerCountChanges, now, ROUTER_FLAP_WINDOW_MS);

  if (s.uptimeS !== undefined) {
    if (state.lastUptimeS !== null && s.uptimeS < state.lastUptimeS - REBOOT_UPTIME_SLACK_S) {
      state.lastRebootTs = now;
    }
    state.lastUptimeS = s.uptimeS;
  }
}

/**
 * Evaluate every rule against one sample.
 *
 * Mutates `state` (cross-sample history, hold timers, the firing set) and
 * returns the transitions to apply. A rule that is disabled while raised is
 * resolved at once.
 */
export function evaluateRules(
  s: DishStatus,
  state: RuleEngineState,
  config: RuleConfig = DEFAULT_RULE_CONFIG,
  now: number = Date.now(),
): RuleTransitions {
  observe(s, state, now);
  const out: RuleTransitions = { raise: [], resolve: [] };
  const ctx: RuleContext = { now, state, thresholds: config.thresholds };

  for (const rule of ALERT_RULES) {
    const firing = state.firing.has(rule.id);
    if (!isRuleEnabled(rule, config)) {
      state.hold.delete(rule.id);
      if (firing) {
        state.firing.delete(rule.id);
        out.resolve.push(rule.id);
      }
      continue;
    }

    let evidence: Record<string, unknown> | null;
    try {
      evidence = rule.check(s, ctx);
    } catch {
      continue; // a broken rule must not stop the others, nor flip its own state
    }

    const hold = state.hold.get(rule.id) ?? { trueSince: null, falseSince: null };
    state.hold.set(rule.id, hold);
    if (evidence) {
      hold.trueSince ??= now;
      hold.falseSince = null;
      if (!firing && now - hold.trueSince >= rule.fireAfterMs) {
        state.firing.add(rule.id);
        out.raise.push({ type: rule.id, severity: rule.severity, evidence });
      }
    } else {
      hold.falseSince ??= now;
      hold.trueSince = null;
      if (firing && now - hold.falseSince >= rule.clearAfterMs) {
        state.firing.delete(rule.id);
        out.resolve.push(rule.id);
      }
    }
  }
  return out;
}
