-- Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
-- SPDX-License-Identifier: LGPL-3.0-or-later

-- Reminders for alerts that stay active.
--
-- An alert is announced once when it fires and once when it recovers. A fault
-- that lasts for hours is easy to forget in between, so while it stays active a
-- reminder is pushed at a configurable interval (notify config `remindMs`).
--
--   reminded_ts  when the last reminder for this occurrence went out; NULL
--                until the first one (the interval then counts from fired_ts).
--   remind_count how many reminders this occurrence has had.
--
-- The row is deleted when the alert recovers, so both reset with each new
-- occurrence.
ALTER TABLE active_alert ADD COLUMN reminded_ts INTEGER;
ALTER TABLE active_alert ADD COLUMN remind_count INTEGER NOT NULL DEFAULT 0;
