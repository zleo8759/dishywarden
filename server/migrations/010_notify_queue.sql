-- Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
-- SPDX-License-Identifier: LGPL-3.0-or-later

-- Offline notification queue (store and forward).
--
-- When this server has no route to the internet — the very fault a Starlink
-- monitor exists to report — a notification to a public channel (a hosted
-- webhook, a public SMTP server) cannot be delivered. Instead of being dropped,
-- or retried in a loop that blocks the alert path, it is parked here and
-- delivered once the internet is reachable again (alerts/dispatcher.ts).
--
-- One row = one alert for one channel. event_json is the alert_event row as it
-- would have been sent; alert_type and severity are copied out so a backlog can
-- be summarised without parsing every row. A row is deleted as soon as it is
-- delivered, superseded by a summary, or expired — there is no "sent" state to
-- garbage-collect.
CREATE TABLE IF NOT EXISTS notify_queue (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT NOT NULL,        -- notify_config channel id
  alert_type TEXT NOT NULL,
  severity   TEXT NOT NULL,        -- info | warning | critical
  event_json TEXT NOT NULL,        -- the AlertEventRow to deliver
  queued_at  INTEGER NOT NULL,     -- epoch ms
  reason     TEXT                  -- why it was not sent (for the settings page / logs)
);
CREATE INDEX IF NOT EXISTS idx_notify_queue_queued_at ON notify_queue(queued_at);
