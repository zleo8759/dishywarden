-- Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
-- SPDX-License-Identifier: LGPL-3.0-or-later

-- Periodic-collection tables: dish history ring (1 Hz) + router status snapshots.
-- Populated by the collector's persist* calls (one scheduled task at the
-- collection interval / refresh_interval_ms), reusing the already-TTL-cached providers
-- so the heavy get_history fetch stays at ~once / 30 s. Both tables are pruned
-- by maybePruneOldData (retention_days), and PK-indexed on ts for cheap range
-- scans + DELETE.

-- Per-second dish history samples (from the get_history ring). One row per
-- second; ts rounded to the second so overlapping ring fetches dedup. PK on ts
-- → INSERT OR IGNORE collapses repeats. 1 Hz → ~2.6 M rows/mo; governed by
-- retention_days. Complete 1 Hz power/loss — fills the gap left by metric_raw
-- (whose power is sparse under a flaky get_status).
CREATE TABLE IF NOT EXISTS dish_history (
  ts                   INTEGER PRIMARY KEY,   -- epoch ms, 1 Hz (ring sample time)
  downlink_bps         INTEGER,               -- downlink throughput (ring)
  uplink_bps           INTEGER,               -- uplink throughput (ring)
  power_in             REAL,                  -- power draw (ring; always present vs metric_raw)
  pop_ping_latency_ms  REAL,                  -- PoP latency (ring)
  pop_ping_drop_rate   REAL                   -- packet drop rate (ring)
);

-- Router get_status (wifiGetStatus) snapshots. Full payload as JSON — the
-- wifiGetStatus shape is firmware-variant, so storing the blob loses nothing
-- and needs no guessed columns (use json_extract to query specific fields).
-- One row per real fetch (~1 / 30 s via dedup in persistRouter), not per tick.
CREATE TABLE IF NOT EXISTS router_status (
  ts           INTEGER PRIMARY KEY,   -- fetch time (epoch ms)
  payload_json TEXT NOT NULL           -- full wifiGetStatus JSON
);
