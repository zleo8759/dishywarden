-- Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
-- SPDX-License-Identifier: LGPL-3.0-or-later

-- Obstruction aggregate history: one row per distinct obstruction-map sample
-- (matrix parse ts). overall = mean in-circle obstruction 0..1; clear_pct =
-- fraction of in-circle cells < 0.02. Computed server-side from the same
-- in-circle logic as the frontend dome (computeObstructionStats) so the history
-- chart matches the live overlay. INSERT OR REPLACE on ts makes identical
-- matrices within the provider's TTL window collapse to one row (no plateau).
CREATE TABLE IF NOT EXISTS obstruction_stats (
  ts        INTEGER PRIMARY KEY,   -- epoch ms (matrix parse time)
  overall   REAL,                  -- mean in-circle obstruction 0..1
  clear_pct REAL                   -- fraction of in-circle cells <0.02
);
CREATE INDEX IF NOT EXISTS idx_obstruction_stats_ts ON obstruction_stats(ts);
