-- Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
-- SPDX-License-Identifier: LGPL-3.0-or-later

-- Persisted satellite switches, written by the background sat-switch monitor
-- (satellites/monitor.ts). Each row is one TLE-predicted switch — the 15 s tick
-- at which the closest above-min-elevation satellite changed NORAD ID — that
-- the latency ring (dish_history.pop_ping_latency_ms) confirmed as a real
-- handover (a brief latency spike at the switch moment). Only confirmed
-- switches are persisted; seamless / non-actualized handovers are not recorded.
--
-- The dish gRPC exposes no serving-satellite ID, so a switch is predicted from
-- orbital geometry (TLE + SGP4) and confirmed by the observed traffic
-- disruption. See satellites/switches.ts (computation) + monitor.ts (persist).
--
-- ts is the 15 s-aligned switch moment (epoch ms); PRIMARY KEY dedupes so the
-- monitor's overlapping re-evaluation windows never double-insert.
CREATE TABLE IF NOT EXISTS sat_switch (
  ts        INTEGER PRIMARY KEY,   -- switch moment (15 s tick, epoch ms)
  norad_id  TEXT NOT NULL,         -- NORAD catalog # of the newly-serving satellite
  name      TEXT                   -- satellite name from TLE (e.g. "STARLINK-3801")
);
CREATE INDEX IF NOT EXISTS idx_sat_switch_ts ON sat_switch(ts);
