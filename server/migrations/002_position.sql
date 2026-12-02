-- Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
-- SPDX-License-Identifier: LGPL-3.0-or-later

-- Terminal position estimates (TLE -> SGP4 -> grid-search + LM least squares).
-- One row per completed estimate; matched[]/gps are JSON for round-trip.
CREATE TABLE IF NOT EXISTS position_estimate (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts_est INTEGER NOT NULL,          -- estimate time (epoch ms)
  lat REAL NOT NULL,               -- degrees
  lon REAL NOT NULL,               -- degrees
  alt REAL,                        -- meters (fixed 0 / unknown)
  az_offset REAL,                  -- degrees, solved frame convention
  el_offset REAL,                  -- degrees
  rmse REAL,                       -- radians, RMS angular residual
  quality TEXT NOT NULL,           -- good | fair | poor | no-data
  n_obs INTEGER NOT NULL,          -- matched observation count
  window_start INTEGER NOT NULL,   -- epoch ms
  window_end INTEGER NOT NULL,     -- epoch ms
  tle_age_ms INTEGER,              -- TLE set age (ms); null if unknown
  seed TEXT,                       -- gps | country | multistart | prev
  jacobian_rank INTEGER,           -- J^T J rank (0..4); 4 = fully observable
  condition_number REAL,           -- J^T J 2-norm condition; null if rank-deficient
  matched_json TEXT,               -- capped matched-sat debug table (JSON)
  gps_json TEXT                    -- gpsStats snapshot (valid/sats/converged)
);
CREATE INDEX IF NOT EXISTS idx_position_estimate_ts ON position_estimate(ts_est);
