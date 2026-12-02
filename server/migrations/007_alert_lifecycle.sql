-- Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
-- SPDX-License-Identifier: LGPL-3.0-or-later

-- Alert lifecycle: fire/resolve state + an active-alert registry.
--
-- Until now alert_event was an append-only log with only a rising-edge INSERT
-- path — no resolve, no dedup, and all "is this still firing?" state lived in
-- scattered in-memory maps (collector prevAlerts, link-fail/heartbeat throttles)
-- that were lost on every restart or device-group switch. This migration makes
-- the DB the single source of truth for "what is currently firing", so a fault
-- fires once, resolves once, and survives a restart.
--
-- alert_event gains two dimensions while staying an append-only log: a `state`
-- (firing | resolved) and, for resolved rows, the moment the fault cleared.
-- Historical rows default to 'firing' so existing data and queries keep working
-- (SELECT * flows the new columns to /api/alerts/range untouched).
ALTER TABLE alert_event ADD COLUMN state TEXT NOT NULL DEFAULT 'firing'; -- firing | resolved
ALTER TABLE alert_event ADD COLUMN resolved_ts INTEGER;                  -- set only on resolved rows

-- active_alert is the registry: one row per currently-firing state-based alert.
-- dedup_key (PRIMARY KEY) is the alert `type` for now — each type can be active
-- only once at a time — so the primary key itself enforces "same alert does not
-- re-fire". A row's presence means the fault is live; deleting it means resolved.
-- possible_outage is deliberately NOT tracked here (it is a one-shot throughput
-- spike with no natural recovery moment).
CREATE TABLE IF NOT EXISTS active_alert (
  dedup_key    TEXT PRIMARY KEY,   -- currently = alert type
  type         TEXT NOT NULL,
  severity     TEXT NOT NULL,      -- info | warning | critical (as fired)
  fired_ts     INTEGER NOT NULL,   -- when the fault first fired (epoch ms)
  fired_id     INTEGER,            -- the alert_event.id of the firing row
  payload_json TEXT                -- payload captured at fire time
);
