-- Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
-- SPDX-License-Identifier: LGPL-3.0-or-later

-- Phase 1 initial schema: maps the metrics in docs/phase1-scope-gaps.md.
-- better-sqlite3 applies migrations in filename order (see connection.ts).

-- Realtime metric raw table (one row = one sample)
CREATE TABLE IF NOT EXISTS metric_raw (
  ts                    INTEGER NOT NULL,            -- epoch ms
  device_id             TEXT,
  uptime_s              INTEGER,                     -- uptime
  downlink_bps          INTEGER,                     -- downlink throughput
  uplink_bps            INTEGER,                     -- uplink throughput
  pop_ping_latency_ms   REAL,                        -- PoP latency
  pop_ping_drop_rate    REAL,                        -- packet drop rate
  currently_obstructed  INTEGER,                     -- currently obstructed (0/1)
  fraction_obstructed   REAL,                        -- obstruction fraction
  snr                   REAL,                        -- SNR (filled after reflection confirms field)
  temperature           REAL,                        -- temperature (reflection; fallback to alerts.isHeating)
  power                 REAL,                        -- power (filled after reflection confirms field)
  alerts_json           TEXT,                        -- full alert flags JSON (thermalThrottle/motorsStow/...)
  extra_json            TEXT,                        -- fallback for firmware-variant fields
  PRIMARY KEY (ts, device_id)
);
CREATE INDEX IF NOT EXISTS idx_metric_raw_ts ON metric_raw(ts);

-- Satellite switch events (Phase 1 lite; deep analysis deferred to Phase 3)
CREATE TABLE IF NOT EXISTS switch_event (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  ts             INTEGER NOT NULL,
  sat_id_before  TEXT,                              -- filled if satellite ID is readable
  sat_id_after   TEXT,
  detected_by    TEXT                               -- 'sat_id' | 'throughput_drop' | 'pop_ping'
);
CREATE INDEX IF NOT EXISTS idx_switch_event_ts ON switch_event(ts);

-- Alert / event log (Phase 1: outage / overheating / abnormal disconnect / alert flags)
CREATE TABLE IF NOT EXISTS alert_event (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           INTEGER NOT NULL,
  type         TEXT NOT NULL,
  severity     TEXT NOT NULL,                       -- info | warning | critical
  payload_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_alert_event_ts ON alert_event(ts);

-- Device info cache
CREATE TABLE IF NOT EXISTS device_info_cache (
  key        TEXT PRIMARY KEY,
  value_json TEXT,
  ts         INTEGER
);

-- App config / permissions (KV)
CREATE TABLE IF NOT EXISTS app_config (
  key        TEXT PRIMARY KEY,
  value_json TEXT
);
