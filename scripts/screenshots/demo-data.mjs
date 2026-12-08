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

/** The time the demo starts: daytime activity is placed relative to it. */
const T0_S = Math.floor(Date.now() / 1000);

/**
 * Streaming sessions earlier in the day, as [start, end] in seconds before
 * T0: the last hour stays idle (as a dish mostly is), yet the 24 h usage
 * comes to a few GB, as in a real household.
 */
const SESSIONS = [
  [9.5 * 3600, 7.8 * 3600],
  [5.2 * 3600, 4.4 * 3600],
  [3.1 * 3600, 2.6 * 3600],
];

/**
 * One second of readings: the values a dish reports for that second. The
 * shapes follow a real, mostly idle dish: tens of kbps with a short burst
 * every few minutes, 25-35 ms latency with frequent jitter spikes, and loss
 * that is zero nearly all the time with brief spikes.
 */
export function readingAt(ms) {
  const s = Math.floor(ms / 1000);
  const ago = T0_S - s;

  // Throughput (bits/s). Idle background, with a few seconds of ~300 kbps
  // every few minutes (updates, sync, telemetry).
  let down = 12e3 + 22e3 * noise(s + 1) + 10e3 * smooth(s, 300, 2);
  let up = 18e3 + 30e3 * noise(s + 3) + 15e3 * smooth(s, 420, 4);
  const slot = Math.floor(s / 150);
  const burstAt = Math.floor(noise(slot + 5) * 140);
  if (noise(slot + 6) > 0.35 && s % 150 >= burstAt && s % 150 < burstAt + 5 + noise(slot + 7) * 6)
    down += 220e3 + 90e3 * noise(s + 8);
  if (noise(s + 9) > 0.985) up += 40e3 + 60e3 * noise(s + 10);
  // Earlier streaming: a few Mbps down in 2-6 s chunks, some up for a call.
  const streaming = SESSIONS.some(([from, to]) => ago <= from && ago > to);
  if (streaming) {
    down += (s % 4 < 2 ? 2.6e6 : 0.3e6) * (0.8 + 0.4 * noise(s + 12));
    up += 0.6e6 * (0.7 + 0.6 * noise(s + 13));
  }

  // Latency (ms): base drift, per-second jitter, a level per 15 s satellite
  // slot, frequent short spikes and an occasional big one.
  let latency =
    26 + 5 * smooth(s, 900, 14) + 4 * noise(s + 15) + 4 * noise(Math.floor(s / 15) + 16);
  // Spikes last a few seconds, so they still show once the chart averages.
  const k = Math.floor(s / 4);
  if (noise(k + 17) > 0.8) latency += (8 + 22 * noise(k + 18)) * (0.6 + 0.4 * noise(s + 18));
  if (noise(k + 19) > 0.985) latency += 35 + 35 * noise(k + 20);
  if (streaming) latency += 6 * noise(s + 21);

  // Loss: zero nearly always; a short spike a couple of times a minute
  // at most, and a rare larger one.
  let drop = 0;
  if (noise(s + 22) > 0.993) drop = 0.08 + 0.3 * noise(s + 23);
  if (noise(s + 24) > 0.99975) drop = 0.6 + 0.4 * noise(s + 25);

  const power = 31 + 3 * noise(s + 26) + (streaming ? 6 : 0) + (drop > 0.5 ? 0 : 0);
  return { downBps: down, upBps: up, latencyMs: latency, dropRate: drop, powerW: power };
}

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

/** Unit vector of a sky direction (degrees), east / north / up. */
function skyVec(az, el) {
  const a = (az * Math.PI) / 180,
    e = (el * Math.PI) / 180;
  return [Math.cos(e) * Math.sin(a), Math.cos(e) * Math.cos(a), Math.sin(e)];
}

/** The geostationary arc from latitude `lat`, as unit vectors (same maths as
 *  geoArc() in web/assets/js/pages/obstruction.js). */
function geoArcVecs(lat) {
  const p = (lat * Math.PI) / 180;
  const out = [];
  for (let d = -90; d <= 90; d += 1) {
    const dl = (d * Math.PI) / 180;
    const x = 42164 * Math.cos(dl) - 6371 * Math.cos(p),
      y = 42164 * Math.sin(dl),
      z = -6371 * Math.sin(p);
    const v = [y, -Math.sin(p) * x + Math.cos(p) * z, Math.cos(p) * x + Math.sin(p) * z];
    const len = Math.hypot(...v);
    out.push(v.map((k) => k / len));
  }
  return out;
}

/**
 * The dish's obstruction map: a 123 x 123 fisheye grid of SNR values (centre
 * zenith, edge horizon, north up). Clear sky reads about 13-15; a tree to the
 * north-west and a roof edge to the south-east read low. The band around the
 * geostationary arc, which Starlink never points into, is -1 (unknown), with
 * a ragged edge as on a real dish.
 */
export function obstructionMap() {
  const n = 123;
  const c = 61;
  const snr = new Array(n * n).fill(-1);
  const arc = geoArcVecs(OBSERVER.lat);
  // Angular distance (degrees) from the arc.
  const fromArc = (az, el) => {
    const s = skyVec(az, el);
    let best = -1;
    for (const a of arc) best = Math.max(best, a[0] * s[0] + a[1] * s[1] + a[2] * s[2]);
    return (Math.acos(Math.min(1, best)) * 180) / Math.PI;
  };
  for (let r = 0; r < n; r++) {
    for (let col = 0; col < n; col++) {
      const dx = col - c;
      const dy = c - r;
      const dist = Math.hypot(dx, dy);
      if (dist > c) continue;
      const el = 90 * (1 - dist / c);
      const az = (Math.atan2(dx, dy) * 180) / Math.PI + 360;
      const azm = az % 360;
      // The geostationary avoidance band: never measured.
      if (fromArc(azm, el) < 9 + 3 * noise(r * n + col)) continue;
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

/**
 * The obstruction figures derived from the map, the way the server does
 * (parsers.ts: SNR to an obstruction level; unknown cells are left out):
 * overall obstruction and the share of clear sky, of the measured sky.
 */
export function obstructionSummary() {
  const map = obstructionMap();
  const levels = [];
  for (let r = 0; r < map.rows; r++) {
    for (let c = 0; c < map.cols; c++) {
      if (Math.hypot(c - 61, 61 - r) <= 61) {
        const snr = map.snr[r * map.cols + c];
        if (snr >= 0) levels.push(Math.min(1, Math.max(0, 1 - snr / 12)));
      }
    }
  }
  const overall = levels.reduce((a, b) => a + b, 0) / levels.length;
  const clear = levels.filter((v) => v < 0.02).length / levels.length;
  return { overall, clear };
}

/**
 * The fraction of time obstructed the dish reports at `ms`: around the map's
 * overall figure, drifting a little over the hours, as the dish's rolling
 * window takes in more or fewer passes behind the tree.
 */
const OVERALL = obstructionSummary().overall;
export const fractionObstructedAt = (ms) =>
  OVERALL *
  (0.8 +
    0.3 * smooth(Math.floor(ms / 1000), 2400, 31) +
    0.12 * smooth(Math.floor(ms / 1000), 300, 32));
