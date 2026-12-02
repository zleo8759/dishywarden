-- Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
-- SPDX-License-Identifier: LGPL-3.0-or-later

-- Drop the unused device_info_cache table + add the wifi_config snapshot table.
-- device_info_cache was declared in 001_init but never written to (no INSERT
-- anywhere); device info is captured in metric_raw.extra_json instead. Drop it
-- so the schema has no dead tables.
-- wifi_config persists the router's wifi_get_config payload (SSID/BSSID/mesh
-- topology/LAN-WAN MACs) — a distinct RPC from get_status, not carried in
-- wifiGetStatus. Snapshots are written by the collector's persistWifiConfig
-- (dedup-on-change, so ~1 row per real config change, not per tick).

DROP TABLE IF EXISTS device_info_cache;

CREATE TABLE IF NOT EXISTS wifi_config (
  ts           INTEGER PRIMARY KEY,   -- fetch time (epoch ms)
  payload_json TEXT NOT NULL           -- full wifiGetConfig JSON (SSID/BSSID/mesh/...)
);
