-- Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
-- SPDX-License-Identifier: LGPL-3.0-or-later

-- Operator controls over alert noise: snooze and false-positive marking.
--
-- alert_snooze mutes NOTIFICATIONS for one alert type on one device. The alert
-- is still detected, recorded and shown — only the push is withheld. It is a
-- table of its own rather than columns on active_alert because a timed snooze
-- must outlive the alert: a flapping fault resolves and fires again inside the
-- snooze window, and each new fire has to find the snooze still in place.
--
--   mode = 'temporary'      until_ts is when the snooze ends.
--   mode = 'until_resolved' until_ts is NULL; the row is removed when the alert
--                           resolves, so the next occurrence notifies again.
--
-- dedup_key matches active_alert: '<device_id>:<type>', or the bare type.
CREATE TABLE IF NOT EXISTS alert_snooze (
  dedup_key  TEXT PRIMARY KEY,
  type       TEXT NOT NULL,
  device_id  TEXT,
  mode       TEXT NOT NULL,        -- temporary | until_resolved
  until_ts   INTEGER,              -- epoch ms; NULL for until_resolved
  created_ts INTEGER NOT NULL
);

-- false_positive is a label on one alert_event row: the operator judged that
-- this occurrence was not a real fault. It does not change the alert lifecycle;
-- labelled occurrences are flagged in the alert list and left out of the summary
-- counts.
ALTER TABLE alert_event ADD COLUMN false_positive INTEGER NOT NULL DEFAULT 0;
