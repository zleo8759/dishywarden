-- Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
-- SPDX-License-Identifier: LGPL-3.0-or-later

-- metric_raw.snr is meant in dB. Before this version, firmware that sends the
-- obstruction map as a normalized 0..1 quality had its map mean stored here as
-- if it were dB (e.g. 0.3), which showed as "SNR 0.3 dB" and kept the low-SNR
-- rule (< 5 dB) raised. A real online dish is never at or below 1 dB, so values
-- in 0..1 are those normalized means: clear them so latestSnr() stops reading
-- them. Re-runnable.
UPDATE metric_raw SET snr = NULL WHERE snr IS NOT NULL AND snr >= 0 AND snr <= 1;
