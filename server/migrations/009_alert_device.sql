-- Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
-- SPDX-License-Identifier: LGPL-3.0-or-later

-- Scope alerts to the device group they were raised for.
--
-- Until now active_alert was keyed by alert type alone, so the registry could
-- not tell which device a fault belonged to: switching the active device group
-- left the previous device's faults "firing" forever, and a fault of the same
-- type on the new device was swallowed as a duplicate.
--
-- device_id is the device group id (app_config device_groups[].id) — not the
-- dish's own id, which is unknown exactly when the link is down. It is nullable:
-- rows written before this migration, and alerts that belong to no device, keep
-- NULL. active_alert.dedup_key becomes '<device_id>:<type>' for scoped rows; the
-- application rewrites pre-migration rows when their device is next activated
-- (alerts/lifecycle.ts, reconcileDeviceAlerts).
ALTER TABLE alert_event ADD COLUMN device_id TEXT;
ALTER TABLE active_alert ADD COLUMN device_id TEXT;
