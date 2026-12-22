// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/** Row types and table name constants matching migrations/001_init.sql. */

export interface MetricRow {
  ts: number;
  device_id: string | null;
  uptime_s: number | null;
  downlink_bps: number | null;
  uplink_bps: number | null;
  pop_ping_latency_ms: number | null;
  pop_ping_drop_rate: number | null;
  currently_obstructed: number; // 0/1
  fraction_obstructed: number | null;
  snr: number | null;
  temperature: number | null;
  power: number | null;
  alerts_json: string | null;
  extra_json: string | null;
}

export interface AlertEventRow {
  id?: number;
  ts: number;
  type: string;
  severity: 'info' | 'warning' | 'critical';
  payload_json: string | null;
  // Lifecycle (migration 007). Optional so existing call sites that only fire
  // need no change; insertAlertEvent defaults state to 'firing'. resolved_ts is
  // set only on the resolved row, carrying the moment the fault cleared.
  state?: 'firing' | 'resolved';
  resolved_ts?: number | null;
  /** Device group the event belongs to (migration 009). Null for rows written
   *  before that migration and for events tied to no device. */
  device_id?: string | null;
  /** 1 when the operator marked this occurrence as not a real fault (migration 012). */
  false_positive?: number;
}

/** One currently-firing state-based alert (active_alert registry, migration
 *  007). The single source of truth for "what is firing right now" — dedup_key
 *  ('<device_id>:<type>', or the bare type for a device-less alert) is the
 *  primary key, so a type can be active only once per device. Presence = live;
 *  deletion = resolved. */
export interface ActiveAlertRow {
  dedup_key: string;
  type: string;
  severity: 'info' | 'warning' | 'critical';
  fired_ts: number;
  fired_id?: number | null;
  payload_json: string | null;
  /** Owning device group (migration 009); null on pre-migration rows. */
  device_id?: string | null;
  /** Last reminder pushed for this occurrence (migration 015); null = none yet. */
  reminded_ts?: number | null;
  /** Reminders pushed for this occurrence (migration 015). */
  remind_count?: number;
}

/** A position_estimate row (terminal lat/lon from boresight least squares). */
export interface PositionEstimateRow {
  id?: number;
  ts_est: number;
  lat: number;
  lon: number;
  alt: number | null;
  az_offset: number | null;
  el_offset: number | null;
  rmse: number | null;
  quality: string;
  n_obs: number;
  window_start: number;
  window_end: number;
  tle_age_ms: number | null;
  seed: string | null;
  jacobian_rank: number | null;
  condition_number: number | null;
  matched_json: string | null;
  gps_json: string | null;
}

/** An obstruction_stats row (server-computed aggregate of the 123x123 matrix). */
export interface ObstructionStatsRow {
  ts: number;
  overall: number | null; // mean in-circle obstruction 0..1
  clear_pct: number | null; // fraction of in-circle cells <0.02
}

/** A dish_history row — one per-second sample from the get_history ring.
 *  Persisted by the collector's persistHistory() every collection interval; ts is rounded
 *  to the second so overlapping ring fetches dedup (PK on ts). Carries the
 *  complete 1 Hz power/throughput/loss series that metric_raw misses (its
 *  power is sparse under a flaky get_status). */
export interface DishHistoryRow {
  ts: number;
  downlink_bps: number | null;
  uplink_bps: number | null;
  power_in: number | null;
  pop_ping_latency_ms: number | null;
  pop_ping_drop_rate: number | null;
}

/** A sat_switch row — one satellite handover predicted from orbital data,
 *  written by the background sat-switch monitor (satellites/monitor.ts). `ts`
 *  is the 15 s-aligned switch moment (the key dedupes the monitor's overlapping
 *  re-evaluation windows); norad_id/name identify the newly-serving satellite.
 *  `confirmed` is 1 when latency (and SNR) showed a disruption at that moment,
 *  0 when the switch is predicted only; omitted on insert means confirmed. */
export interface SatSwitchRow {
  ts: number;
  norad_id: string;
  name: string | null;
  confirmed?: number;
}

/** A router_status row — one wifiGetStatus snapshot. The full payload is stored
 *  as JSON (the shape is firmware-variant; query specific fields via
 *  json_extract). One row per real fetch (~1 / 30 s, deduped in persistRouter). */
export interface RouterStatusRow {
  ts: number;
  payload_json: string;
}

/** A wifi_config row — one wifiGetConfig snapshot (the router's wifi_get_config
 *  RPC: SSID/BSSID/mesh topology/LAN-WAN MACs; a distinct RPC from get_status,
 *  not carried in wifiGetStatus). Deduped on change in persistWifiConfig so a row
 *  is written only when the config actually changes, not every fetch. */
export interface WifiConfigRow {
  ts: number;
  payload_json: string;
}

/** A managed device-connection group. Stored as JSON in the app_config KV
 *  table (not a dedicated table) — one per Starlink site. The active group's
 *  method + hosts drive the DeviceRegistry's provider selection.
 *
 *  Per method the user inputs host:port pairs, plus SSH auth for the ssh method
 *  (user/password OR a pasted private key + passphrase):
 *    grpc  -> dishHost:Port + routerHost:Port
 *    ssh   -> sshHost:Port (+ dish/router above) + sshAuth + sshUser +
 *             (sshPassword | sshPrivateKey + sshPassphrase)
 *    agent -> agentHost:Port + agentToken (the remote agent's token, optional)
 *  SSH auth is OPTIONAL per-group: blank fields fall back to env appConfig.ssh
 *  (SSH_USER/SSH_PASSWORD/SSH_PRIVATE_KEY_PATH/...), so an env-only deployment
 *  keeps working and a group may reuse the shared env creds or carry its own
 *  (a remote jump host with a different account). Secrets are never echoed by
 *  GET /api/devices — publicGroup masks them behind hasSsh* presence flags. */
export interface DeviceGroup {
  id: string;
  name: string;
  method: 'grpc' | 'ssh' | 'agent';
  dishHost: string;
  dishPort: number;
  routerHost: string;
  routerPort: number;
  // ssh method only — the jump host that can reach the dish/router LAN.
  sshHost?: string;
  sshPort?: number;
  // ssh auth (optional per-group; env appConfig.ssh is the fallback). sshAuthMode
  // picks which secret ssh2 uses; the inactive one is dropped at runner-build.
  sshAuthMode?: 'password' | 'key';
  sshUser?: string;
  sshPassword?: string; // password mode — masked in GET /api/devices
  sshPrivateKey?: string; // key mode (PEM content) — masked in GET /api/devices
  sshPassphrase?: string; // key mode — masked in GET /api/devices
  // agent method only — a remote instance of this same server, deployed where
  // it can reach the dish; the backend builds http://<agentHost>:<agentPort>.
  // agentToken is the remote agent's access token (required when the agent has
  // agent mode on); optional + masked in GET /api/devices, edit-keep-on-blank.
  agentHost?: string;
  agentPort?: number;
  agentToken?: string; // x-agent-token for the remote agent — masked in GET
  // agent method through the cloud relay (remote-access design §5.4, §7) —
  // set instead of agentHost/agentPort when the group was paired:
  agentUrl?: string; // https://<alias>.relay.<domain>
  agentKey?: string; // the API key, sealed with secret.key — never sent by GET
  agentKeyId?: string;
  agentKeyScopes?: ('read' | 'admin')[];
  agentPin?: string; // SHA-256 of the site certificate's SPKI, base64
}
