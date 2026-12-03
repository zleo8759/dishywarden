// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Simulated dish readings for the README screenshots. Every value is a pure
// function of the time, so the history written into the database beforehand
// and the live answers of the mock dish join up without a seam.

/** Repeatable noise in [0, 1) for an integer (a simple integer hash). */
function noise(n) {
  let x = (n | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

/** Noise that changes smoothly over `period` seconds. */
function smooth(sec, period, seed) {
  const i = Math.floor(sec / period);
  const f = sec / period - i;
  const w = f * f * (3 - 2 * f);
  return noise(i * 7919 + seed) * (1 - w) + noise((i + 1) * 7919 + seed) * w;
}

export const DEVICE = {
  id: 'ut01000000-00000000-00d3m0a1',
  hardwareVersion: 'rev4_prod1',
  softwareVersion: '2026.11.18.mr48210',
  countryCode: 'US',
  router: 'Router-01000000000000000000D3M0',
};

/** Seconds the dish has been up at time `ms` (booted about three days ago). */
export const uptimeAt = (ms) => Math.floor(ms / 1000 - BOOT_S);
const BOOT_S = Math.floor(Date.now() / 1000) - 3 * 86400 - 4 * 3600 - 17 * 60;

/** One second of readings: the values a dish reports for that second. */
export function readingAt(ms) {
  const s = Math.floor(ms / 1000);
  const busy = smooth(s, 900, 1); // slow swings in demand
  const down = 95e6 + 150e6 * busy + 45e6 * (smooth(s, 40, 2) - 0.5) + 20e6 * noise(s);
  const up = 9e6 + 14e6 * smooth(s, 600, 3) + 4e6 * noise(s + 11);
  // Latency: a gentle drift, jitter, and a short climb every so often.
  const bump =
    noise(Math.floor(s / 180) + 5) > 0.9 ? 30 * Math.sin(((s % 180) / 180) * Math.PI) : 0;
  const latency = 27 + 9 * smooth(s, 1200, 4) + 6 * noise(s + 23) + bump;
  // Loss: next to nothing, with a brief spike now and then.
  const drop = noise(s + 37) > 0.992 ? 0.01 + 0.03 * noise(s + 41) : 0.0008 * noise(s + 43);
  const power = 38 + 14 * busy + 3 * noise(s + 47);
  return { downBps: down, upBps: up, latencyMs: latency, dropRate: drop, powerW: power };
}

export const FRACTION_OBSTRUCTED = 0.012;

export const ALIGNMENT = {
  hasActuators: 'HAS_ACTUATORS_NO',
  tiltAngleDeg: 24.6,
  boresightAzimuthDeg: 7.8,
  boresightElevationDeg: 65.4,
  desiredBoresightAzimuthDeg: 9.1,
  desiredBoresightElevationDeg: 65.1,
  attitudeEstimationState: 'FILTER_CONVERGED',
  attitudeUncertaintyDeg: 0.7,
};

/**
 * The dish's obstruction map: a 123 x 123 fisheye grid of SNR values (centre
 * zenith, edge horizon, north up). Clear sky reads about 13-15; a tree to the
 * north-west and a roof edge to the south-east read low; part of the low sky
 * the dish has not looked at yet is -1 (unknown).
 */
export function obstructionMap() {
  const n = 123;
  const c = 61;
  const snr = new Array(n * n).fill(-1);
  for (let r = 0; r < n; r++) {
    for (let col = 0; col < n; col++) {
      const dx = col - c;
      const dy = c - r;
      const dist = Math.hypot(dx, dy);
      if (dist > c) continue;
      const el = 90 * (1 - dist / c);
      const az = (Math.atan2(dx, dy) * 180) / Math.PI + 360;
      const azm = az % 360;
      // Unseen low sky in the south-west.
      if (el < 22 && azm > 185 && azm < 250 && noise(r * n + col) > 0.25) continue;
      let v = 13 + 2 * noise(r * n + col + 101);
      // Tree: north-west, up to about 32 degrees, ragged top.
      const treeTop = 30 + 6 * Math.sin((azm - 290) / 6);
      if (azm > 288 && azm < 334 && el < treeTop) v = 3 + 6 * noise(r * n + col + 202);
      // Roof edge: south-east, low.
      if (azm > 118 && azm < 146 && el < 11) v = 5 + 5 * noise(r * n + col + 303);
      // A few isolated low readings (wires, a pole).
      if (noise(r * n + col + 404) > 0.9965) v = 8 + 3 * noise(r * n + col + 505);
      snr[r * n + col] = Math.round(v * 100) / 100;
    }
  }
  return { rows: n, cols: n, snr };
}

/** Observer location used for the satellites radar. */
export const OBSERVER = { lat: 47.61, lon: -122.33 };
