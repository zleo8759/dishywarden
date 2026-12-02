-- Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
-- SPDX-License-Identifier: LGPL-3.0-or-later

-- Traceroute history (traceroute_run). Every traceroute_interval seconds the timer
-- runs tracert / traceroute against traceroute_target and stores the parsed hop
-- list as one row. The diagnostics page's route-trace card reads the latest row on
-- entry instead of running a fresh trace.
--
-- The hop shape varies by platform/firmware (Windows tracert vs Unix traceroute)
-- and is only echoed back as a whole, never queried per hop in SQL, so it is stored
-- as a JSON array (TraceHop[]) rather than guessing columns for variable-length
-- per-hop data. One row = one complete trace.
-- Aged out by ts via maybePruneOldData(retention_days); the PK on ts makes range
-- deletes cheap.
CREATE TABLE IF NOT EXISTS traceroute_run (
  ts        INTEGER PRIMARY KEY,   -- trace completion time (epoch ms)
  target    TEXT NOT NULL,         -- trace target (IP / hostname)
  hops_json TEXT NOT NULL          -- TraceHop[] as JSON: [{hop,ip?,hostname?,rttMs?}]
);
