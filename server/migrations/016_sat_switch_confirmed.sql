-- Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
-- SPDX-License-Identifier: LGPL-3.0-or-later

-- Keep every predicted satellite switch, not only the confirmed ones.
--
-- Until now the monitor stored a switch only when latency spiked at that moment
-- (+25 ms and x1.4 over the cycle before). A handover rarely disrupts traffic
-- that much, so the table stayed nearly empty and the dashboard chart showed no
-- switches at all. Now every switch predicted from orbital data is stored:
--
--   confirmed  1 when latency (and SNR, if sampled) showed a disruption at the
--              switch moment; 0 when it was predicted only. Rows written before
--              this migration were all confirmed, hence the default.
--
-- A predicted row is upgraded to confirmed if a later monitor run confirms it.
ALTER TABLE sat_switch ADD COLUMN confirmed INTEGER NOT NULL DEFAULT 1;
