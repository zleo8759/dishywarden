-- Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
-- SPDX-License-Identifier: LGPL-3.0-or-later

-- Probe results (probes/scheduler.ts). One row per probe run: reachable or not,
-- round-trip time, and the error / detail text. The probe definitions themselves
-- live in app_config ('probes'), like device groups and notify channels.
--
-- probe_id is the config id, not a foreign key: results outlive an edited or
-- deleted probe until retention ages them out (maybePruneOldData, by ts).
-- extra_json carries the per-resolver breakdown of a dual DNS probe.
CREATE TABLE IF NOT EXISTS probe_result (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ts         INTEGER NOT NULL,      -- probe completion time (epoch ms)
  probe_id   TEXT NOT NULL,
  ok         INTEGER NOT NULL,      -- 0/1
  rtt_ms     REAL,                  -- null when the probe failed
  error      TEXT,
  detail     TEXT,
  extra_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_probe_result_probe_ts ON probe_result(probe_id, ts);
CREATE INDEX IF NOT EXISTS idx_probe_result_ts ON probe_result(ts);
