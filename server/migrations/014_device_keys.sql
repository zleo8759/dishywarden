-- Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
-- SPDX-License-Identifier: LGPL-3.0-or-later

-- Per-device tables keyed by (group_id, ts) instead of ts alone, so two devices
-- sampled in the same second do not collide.
--
-- Intentionally empty, for the same reason as 013: rebuilding the tables as
-- plain SQL could not survive being interrupted (a leftover *_new table made
-- every later start fail). ensureDeviceScopeSchema() in
-- server/src/db/connection.ts does it, per table, in a transaction, and
-- repairs what an interrupted run of the earlier SQL left behind.
SELECT 1;
