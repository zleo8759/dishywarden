// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Single source of truth for alert_event fault metadata. Extracted from the
 * inline classify() that used to live in routes.ts so the dashboard and the
 * fault-alarm page share one mapping.
 *
 * The backend never knows the user's locale (it lives in localStorage on the
 * frontend, never sent as a header/cookie), so the API returns i18n dot-KEYS
 * (typeKey/causeKey/solutionKey) and the frontend t() resolves them. Cause +
 * solution are derived at query time rather than stored, so updating this lookup
 * updates historical events too — no schema migration needed.
 */

export type FaultModule = 'system' | 'antenna' | 'router' | 'internet';
export type FaultLevel = 'info' | 'warning' | 'critical';

export interface AlertMeta {
  /** Which subsystem the fault belongs to (fault module). */
  module: FaultModule;
  /** Default severity (fault level) when the row carries none. The stored
   *  alert_event.severity is authoritative; this is the fallback. */
  level: FaultLevel;
  /** i18n key for the fault description column (the alert type name). */
  typeKey: string;
  /** i18n key for the fault cause column. */
  causeKey: string;
  /** i18n key for the suggested fix column. */
  solutionKey: string;
  /** True for point-in-time events (possible_outage, outage prefix family,
   *  dish_event): they describe a moment, not a state — no lifecycle, no recovery.
   *  They are stored with the default state='firing'; alerts/occurrences.ts uses
   *  this flag to report them as 'resolved' (the moment is already over). */
  pointInTime?: boolean;
}

/** Fallback for unrecognized types — mirrors the original classify() default. */
const UNKNOWN: AlertMeta = {
  module: 'system',
  level: 'info',
  typeKey: 'alm.type.unknown',
  causeKey: 'alm.cause.unknown',
  solutionKey: 'alm.solution.unknown',
};

/** Exact-match lookup keyed by alert_event.type. Covers every type the
 *  collector's detectEvents() emits (possible_outage + alert-flag rising edges),
 *  the dashboard's original CATEGORIES (speedtest/dns/connectivity), and the new
 *  link_failure type. Module assignments preserve the dashboard's prior
 *  classification so faultCounts stay consistent. */
const LOOKUP: Record<string, AlertMeta> = {
  // router / local network
  possible_outage: {
    module: 'router',
    level: 'warning',
    typeKey: 'alm.type.possible_outage',
    causeKey: 'alm.cause.possible_outage',
    solutionKey: 'alm.solution.possible_outage',
    pointInTime: true,
  },
  popPingDrop: {
    module: 'router',
    level: 'warning',
    typeKey: 'alm.type.popPingDrop',
    causeKey: 'alm.cause.popPingDrop',
    solutionKey: 'alm.solution.popPingDrop',
  },
  throughputDrop: {
    module: 'router',
    level: 'warning',
    typeKey: 'alm.type.throughputDrop',
    causeKey: 'alm.cause.throughputDrop',
    solutionKey: 'alm.solution.throughputDrop',
  },
  slowEthernetSpeeds: {
    module: 'router',
    level: 'warning',
    typeKey: 'alm.type.slowEthernetSpeeds',
    causeKey: 'alm.cause.slowEthernetSpeeds',
    solutionKey: 'alm.solution.slowEthernetSpeeds',
  },
  // system / dish hardware
  thermalShutdown: {
    module: 'system',
    level: 'critical',
    typeKey: 'alm.type.thermalShutdown',
    causeKey: 'alm.cause.thermalShutdown',
    solutionKey: 'alm.solution.thermalShutdown',
  },
  thermalThrottle: {
    module: 'system',
    level: 'critical',
    typeKey: 'alm.type.thermalThrottle',
    causeKey: 'alm.cause.thermalThrottle',
    solutionKey: 'alm.solution.thermalThrottle',
  },
  motorsStow: {
    module: 'system',
    level: 'warning',
    typeKey: 'alm.type.motorsStow',
    causeKey: 'alm.cause.motorsStow',
    solutionKey: 'alm.solution.motorsStow',
  },
  mastNotNearby: {
    module: 'system',
    level: 'warning',
    typeKey: 'alm.type.mastNotNearby',
    causeKey: 'alm.cause.mastNotNearby',
    solutionKey: 'alm.solution.mastNotNearby',
  },
  isHeating: {
    module: 'system',
    level: 'info',
    typeKey: 'alm.type.isHeating',
    causeKey: 'alm.cause.isHeating',
    solutionKey: 'alm.solution.isHeating',
  },
  roaming: {
    module: 'system',
    level: 'info',
    typeKey: 'alm.type.roaming',
    causeKey: 'alm.cause.roaming',
    solutionKey: 'alm.solution.roaming',
  },
  installPending: {
    module: 'system',
    level: 'info',
    typeKey: 'alm.type.installPending',
    causeKey: 'alm.cause.installPending',
    solutionKey: 'alm.solution.installPending',
  },
  isPowerSaveIdle: {
    module: 'system',
    level: 'info',
    typeKey: 'alm.type.isPowerSaveIdle',
    causeKey: 'alm.cause.isPowerSaveIdle',
    solutionKey: 'alm.solution.isPowerSaveIdle',
  },
  movingFastWhileNotMobile: {
    module: 'system',
    level: 'warning',
    typeKey: 'alm.type.movingFastWhileNotMobile',
    causeKey: 'alm.cause.movingFastWhileNotMobile',
    solutionKey: 'alm.solution.movingFastWhileNotMobile',
  },
  unexpectedLocation: {
    module: 'system',
    level: 'warning',
    typeKey: 'alm.type.unexpectedLocation',
    causeKey: 'alm.cause.unexpectedLocation',
    solutionKey: 'alm.solution.unexpectedLocation',
  },
  // antenna / obstruction
  currentlyObstructed: {
    module: 'antenna',
    level: 'warning',
    typeKey: 'alm.type.currentlyObstructed',
    causeKey: 'alm.cause.currentlyObstructed',
    solutionKey: 'alm.solution.currentlyObstructed',
  },
  obstruction: {
    module: 'antenna',
    level: 'warning',
    typeKey: 'alm.type.obstruction',
    causeKey: 'alm.cause.obstruction',
    solutionKey: 'alm.solution.obstruction',
  },
  obstructionMapReset: {
    module: 'antenna',
    level: 'info',
    typeKey: 'alm.type.obstructionMapReset',
    causeKey: 'alm.cause.obstructionMapReset',
    solutionKey: 'alm.solution.obstructionMapReset',
  },
  // internet / WAN reachability
  link_failure: {
    module: 'internet',
    level: 'critical',
    typeKey: 'alm.type.link_failure',
    causeKey: 'alm.cause.link_failure',
    solutionKey: 'alm.solution.link_failure',
  },
  heartbeat_ping: {
    module: 'internet',
    level: 'critical',
    typeKey: 'alm.type.heartbeat_ping',
    causeKey: 'alm.cause.heartbeat_ping',
    solutionKey: 'alm.solution.heartbeat_ping',
  },
  speedtest: {
    module: 'internet',
    level: 'info',
    typeKey: 'alm.type.speedtest',
    causeKey: 'alm.cause.speedtest',
    solutionKey: 'alm.solution.speedtest',
  },
  dns: {
    module: 'internet',
    level: 'warning',
    typeKey: 'alm.type.dns',
    causeKey: 'alm.cause.dns',
    solutionKey: 'alm.solution.dns',
  },
  connectivity: {
    module: 'internet',
    level: 'warning',
    typeKey: 'alm.type.connectivity',
    causeKey: 'alm.cause.connectivity',
    solutionKey: 'alm.solution.connectivity',
  },
  // rule-engine alerts (alerts/rules.ts) + the remaining dish flag
  dish_offline: {
    module: 'antenna',
    level: 'critical',
    typeKey: 'alm.type.dish_offline',
    causeKey: 'alm.cause.dish_offline',
    solutionKey: 'alm.solution.dish_offline',
  },
  high_latency: {
    module: 'internet',
    level: 'warning',
    typeKey: 'alm.type.high_latency',
    causeKey: 'alm.cause.high_latency',
    solutionKey: 'alm.solution.high_latency',
  },
  high_packet_loss: {
    module: 'internet',
    level: 'critical',
    typeKey: 'alm.type.high_packet_loss',
    causeKey: 'alm.cause.high_packet_loss',
    solutionKey: 'alm.solution.high_packet_loss',
  },
  alignment_issue: {
    module: 'antenna',
    level: 'warning',
    typeKey: 'alm.type.alignment_issue',
    causeKey: 'alm.cause.alignment_issue',
    solutionKey: 'alm.solution.alignment_issue',
  },
  gnss_positioning: {
    module: 'antenna',
    level: 'warning',
    typeKey: 'alm.type.gnss_positioning',
    causeKey: 'alm.cause.gnss_positioning',
    solutionKey: 'alm.solution.gnss_positioning',
  },
  slow_ethernet: {
    module: 'router',
    level: 'warning',
    typeKey: 'alm.type.slow_ethernet',
    causeKey: 'alm.cause.slow_ethernet',
    solutionKey: 'alm.solution.slow_ethernet',
  },
  router_flapping: {
    module: 'router',
    level: 'warning',
    typeKey: 'alm.type.router_flapping',
    causeKey: 'alm.cause.router_flapping',
    solutionKey: 'alm.solution.router_flapping',
  },
  low_throughput: {
    module: 'internet',
    level: 'warning',
    typeKey: 'alm.type.low_throughput',
    causeKey: 'alm.cause.low_throughput',
    solutionKey: 'alm.solution.low_throughput',
  },
  low_snr: {
    module: 'antenna',
    level: 'warning',
    typeKey: 'alm.type.low_snr',
    causeKey: 'alm.cause.low_snr',
    solutionKey: 'alm.solution.low_snr',
  },
  severe_weather: {
    module: 'antenna',
    level: 'warning',
    typeKey: 'alm.type.severe_weather',
    causeKey: 'alm.cause.severe_weather',
    solutionKey: 'alm.solution.severe_weather',
  },
  high_temperature: {
    module: 'system',
    level: 'warning',
    typeKey: 'alm.type.high_temperature',
    causeKey: 'alm.cause.high_temperature',
    solutionKey: 'alm.solution.high_temperature',
  },
  dish_reboot: {
    module: 'system',
    level: 'warning',
    typeKey: 'alm.type.dish_reboot',
    causeKey: 'alm.cause.dish_reboot',
    solutionKey: 'alm.solution.dish_reboot',
  },
  router_offline: {
    module: 'router',
    level: 'critical',
    typeKey: 'alm.type.router_offline',
    causeKey: 'alm.cause.router_offline',
    solutionKey: 'alm.solution.router_offline',
  },
  frequent_searching: {
    module: 'antenna',
    level: 'warning',
    typeKey: 'alm.type.frequent_searching',
    causeKey: 'alm.cause.frequent_searching',
    solutionKey: 'alm.solution.frequent_searching',
  },
  service_restricted: {
    module: 'system',
    level: 'critical',
    typeKey: 'alm.type.service_restricted',
    causeKey: 'alm.cause.service_restricted',
    solutionKey: 'alm.solution.service_restricted',
  },
  service_not_activated: {
    module: 'system',
    level: 'critical',
    typeKey: 'alm.type.service_not_activated',
    causeKey: 'alm.cause.service_not_activated',
    solutionKey: 'alm.solution.service_not_activated',
  },
  account_suspended: {
    module: 'system',
    level: 'critical',
    typeKey: 'alm.type.account_suspended',
    causeKey: 'alm.cause.account_suspended',
    solutionKey: 'alm.solution.account_suspended',
  },
  no_satellite_schedule: {
    module: 'antenna',
    level: 'warning',
    typeKey: 'alm.type.no_satellite_schedule',
    causeKey: 'alm.cause.no_satellite_schedule',
    solutionKey: 'alm.solution.no_satellite_schedule',
  },
  movingFastInHelloMobile: {
    module: 'system',
    level: 'warning',
    typeKey: 'alm.type.movingFastInHelloMobile',
    causeKey: 'alm.cause.movingFastInHelloMobile',
    solutionKey: 'alm.solution.movingFastInHelloMobile',
  },
  // probe-driven alerts (probes/alerts.ts)
  dns_failure: {
    module: 'internet',
    level: 'warning',
    typeKey: 'alm.type.dns_failure',
    causeKey: 'alm.cause.dns_failure',
    solutionKey: 'alm.solution.dns_failure',
  },
  probe_source_unavailable: {
    module: 'internet',
    level: 'warning',
    typeKey: 'alm.type.probe_source_unavailable',
    causeKey: 'alm.cause.probe_source_unavailable',
    solutionKey: 'alm.solution.probe_source_unavailable',
  },
  internet_unreachable: {
    module: 'internet',
    level: 'critical',
    typeKey: 'alm.type.internet_unreachable',
    causeKey: 'alm.cause.internet_unreachable',
    solutionKey: 'alm.solution.internet_unreachable',
  },
  lan_unreachable: {
    module: 'internet',
    level: 'warning',
    typeKey: 'alm.type.lan_unreachable',
    causeKey: 'alm.cause.lan_unreachable',
    solutionKey: 'alm.solution.lan_unreachable',
  },
  // remote access (auth/remote-auth.ts): events, not states
  remote_login: {
    module: 'system',
    level: 'info',
    typeKey: 'alm.type.remote_login',
    causeKey: 'alm.cause.remote_login',
    solutionKey: 'alm.solution.remote_login',
    pointInTime: true,
  },
  remote_login_failed_burst: {
    module: 'system',
    level: 'warning',
    typeKey: 'alm.type.remote_login_failed_burst',
    causeKey: 'alm.cause.remote_login_failed_burst',
    solutionKey: 'alm.solution.remote_login_failed_burst',
    pointInTime: true,
  },
  // agent group paired through the relay (grpc/agent-providers.ts): the
  // site's certificate key is not the one recorded when pairing
  relay_pin_mismatch: {
    module: 'internet',
    level: 'critical',
    typeKey: 'alm.type.relay_pin_mismatch',
    causeKey: 'alm.cause.relay_pin_mismatch',
    solutionKey: 'alm.solution.relay_pin_mismatch',
  },
  // Settings changed from outside (auth/config-audit.ts): once per series of
  // changes by the same administrator or paired client.
  remote_config_changed: {
    module: 'system',
    level: 'info',
    typeKey: 'alm.type.remote_config_changed',
    causeKey: 'alm.cause.remote_config_changed',
    solutionKey: 'alm.solution.remote_config_changed',
    pointInTime: true,
  },
  // relay (relay/index.ts): remote access through the cloud relay
  relay_tunnel_down: {
    module: 'system',
    level: 'warning',
    typeKey: 'alm.type.relay_tunnel_down',
    causeKey: 'alm.cause.relay_tunnel_down',
    solutionKey: 'alm.solution.relay_tunnel_down',
  },
  relay_cert_error: {
    module: 'system',
    level: 'warning',
    typeKey: 'alm.type.relay_cert_error',
    causeKey: 'alm.cause.relay_cert_error',
    solutionKey: 'alm.solution.relay_cert_error',
  },
  relay_quota_warning: {
    module: 'system',
    level: 'warning',
    typeKey: 'alm.type.relay_quota_warning',
    causeKey: 'alm.cause.relay_quota_warning',
    solutionKey: 'alm.solution.relay_quota_warning',
  },
  relay_cert_unexpected: {
    module: 'system',
    level: 'critical',
    typeKey: 'alm.type.relay_cert_unexpected',
    causeKey: 'alm.cause.relay_cert_unexpected',
    solutionKey: 'alm.solution.relay_cert_unexpected',
    pointInTime: true,
  },
  // Summary pushed for alerts that waited in the offline queue
  // (alerts/dispatcher.ts). Sent to channels only — never stored in alert_event.
  notify_backlog: {
    module: 'internet',
    level: 'info',
    typeKey: 'alm.type.notify_backlog',
    causeKey: 'alm.cause.notify_backlog',
    solutionKey: 'alm.solution.notify_backlog',
    pointInTime: true,
  },
  // dish-reported event log (get_history eventLog)
  dish_event: {
    module: 'system',
    level: 'info',
    typeKey: 'alm.type.dishEvent',
    causeKey: 'alm.cause.dishEvent',
    solutionKey: 'alm.solution.dishEvent',
    pointInTime: true,
  },
};

/** Prefix families for dynamic types the collector emits with a suffix (the
 *  suffix is preserved in payload_json for the raw viewer):
 *    outage_<CAUSE>  (get_history outages[], e.g. outage_OBSTRUCTION)
 *  Each maps to one meta; the cause/solution text is generic, the specific
 *  cause lives in the row's payload_json. eventLog entries use the exact
 *  'dish_event' LOOKUP entry above, not a prefix family. */
const PREFIXES: Array<{ prefix: string; meta: AlertMeta }> = [
  {
    prefix: 'outage',
    meta: {
      module: 'router',
      level: 'warning',
      typeKey: 'alm.type.outage',
      causeKey: 'alm.cause.outage',
      solutionKey: 'alm.solution.outage',
      pointInTime: true,
    },
  },
];

/** Resolve an alert_event.type to its metadata. Exact match first, then the
 *  dynamic prefix families, then the unknown fallback. Never throws. */
export function classifyAlert(type: string): AlertMeta {
  if (type) {
    const exact = LOOKUP[type];
    if (exact) return exact;
    for (const p of PREFIXES) {
      if (type === p.prefix || type.startsWith(p.prefix)) return p.meta;
    }
  }
  return UNKNOWN;
}

/** The four fault modules in display order (matches the dashboard grid). */
export const FAULT_MODULES: FaultModule[] = ['system', 'antenna', 'router', 'internet'];
