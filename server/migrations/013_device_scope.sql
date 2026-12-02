-- Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
-- SPDX-License-Identifier: LGPL-3.0-or-later

-- Per-device data (group_id on the collector's tables).
--
-- This file is intentionally empty. The change is applied by
-- ensureDeviceScopeSchema() in server/src/db/connection.ts, which checks the
-- actual schema on every start and brings it to the target state. As plain SQL
-- (ALTER TABLE ... ADD COLUMN, CREATE INDEX on the 1 Hz table) it could not be
-- re-run: a start that was killed part-way — the launcher gives up after a
-- timeout, and indexing a large history takes longer than that — left the
-- columns in place without this migration being recorded, and every later
-- start failed on "duplicate column name". The file stays so the migration
-- numbering and the schema_migrations record remain as they were.
SELECT 1;
