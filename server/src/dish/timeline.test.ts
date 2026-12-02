// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assessStaleness,
  buildStatusSlots,
  findGaps,
  gapToleranceMs,
  pickBucketMs,
  summarizeSamples,
  type TimelinePoint,
} from './timeline.js';

const TH = { highLatencyMs: 100, highPacketLoss: 0.1 };

function point(ts: number, over: Partial<TimelinePoint> = {}): TimelinePoint {
  return {
    ts,
    n: 1,
    latencyMs: 40,
    latencyMaxMs: 40,
    dropRate: 0,
    dropRateMax: 0,
    downBps: 1e6,
    downMaxBps: 1e6,
    upBps: 1e5,
    upMaxBps: 1e5,
    obstruction: 0,
    online: 1,
    booting: 0,
    ...over,
  };
}

test('pickBucketMs follows the poll interval until the point cap bites', () => {
  assert.equal(pickBucketMs(15 * 60_000, 30_000, 360), 30_000);
  assert.equal(pickBucketMs(24 * 3600_000, 30_000, 360), 240_000);
  assert.equal(pickBucketMs(3600_000, 1000, 360), 10_000);
});

test('gapToleranceMs never drops below three 30 s heartbeats', () => {
  assert.equal(gapToleranceMs(1000), 90_000);
  assert.equal(gapToleranceMs(60_000), 180_000);
  assert.equal(gapToleranceMs(30_000, 240_000), 720_000);
});

test('findGaps reports head, middle and tail gaps and ignores jitter', () => {
  const b = 30_000;
  const tol = gapToleranceMs(b, b);
  const from = 0;
  const to = 3600_000;
  // Samples from minute 10 to 20, a missed beat at 15, then silence from 20 to 40.
  const pts = [];
  for (let ts = 600_000; ts < 1_200_000; ts += b) if (ts !== 900_000) pts.push(point(ts));
  for (let ts = 2_400_000; ts < 3_000_000; ts += b) pts.push(point(ts));
  assert.deepEqual(findGaps(pts, from, to, b, tol), [
    { from: 0, to: 600_000 },
    { from: 1_200_000, to: 2_400_000 },
    { from: 3_000_000, to: 3_600_000 },
  ]);
});

test('findGaps treats a window without samples as one gap', () => {
  assert.deepEqual(findGaps([], 10, 20, 5, 1), [{ from: 10, to: 20 }]);
  assert.deepEqual(findGaps([], 20, 10, 5, 1), []);
});

test('buildStatusSlots lets the worst state win', () => {
  const pts = [
    point(0),
    point(30_000, { latencyMs: 180 }),
    point(60_000),
    point(90_000, { online: 0, downBps: 0 }),
    point(120_000, { online: 0, booting: 1 }),
    point(150_000, { dropRate: 0.4 }),
  ];
  const slots = buildStatusSlots(pts, [], 0, 180_000, 3, TH);
  assert.deepEqual(
    slots.map((s) => s.status),
    ['degraded', 'offline', 'degraded'],
  );
  assert.equal(slots[1].down, 1);
  assert.equal(slots[1].samples, 2);
});

test('buildStatusSlots: gaps are unknown, short holes repeat, leading holes are empty', () => {
  const b = 30_000;
  const pts = [point(120_000), point(180_000), point(600_000)];
  const gaps = findGaps(pts, 0, 660_000, b, gapToleranceMs(b, b));
  const slots = buildStatusSlots(pts, gaps, 0, 660_000, 22, TH);
  const st = slots.map((s) => s.status);
  assert.equal(st[0], 'unknown'); // head gap (0..120 s exceeds the tolerance)
  assert.equal(st[4], 'online');
  assert.equal(st[5], 'online'); // one missed beat carries the state forward
  assert.equal(st[6], 'online');
  assert.equal(st[10], 'unknown'); // inside the 210 s..600 s gap
  assert.equal(st[20], 'online');
  assert.equal(buildStatusSlots([], [], 0, 60_000, 2, TH)[0].status, 'empty');
});

test('assessStaleness needs a sample before anything can be stale', () => {
  assert.equal(assessStaleness(null, 1e9, 30_000).isStale, false);
  assert.equal(assessStaleness(1_000_000, 1_060_000, 30_000).isStale, false);
  const s = assessStaleness(1_000_000, 1_000_000 + 31 * 60_000, 30_000);
  assert.equal(s.isStale, true);
  assert.equal(s.silentMs, 31 * 60_000);
});

test('summarizeSamples: availability, outages and capped traffic', () => {
  const row = (ts: number, down: number, uptime = 5000) => ({
    ts,
    uptime_s: uptime,
    downlink_bps: down,
    uplink_bps: down / 10,
  });
  const rows = [
    row(0, 8e6),
    row(30_000, 8e6),
    row(60_000, 0), // outage 1
    row(90_000, 0),
    row(120_000, 8e6),
    // 2 h without samples: must not be counted as 2 h of traffic.
    row(120_000 + 7_200_000, 8e6),
    row(150_000 + 7_200_000, 0, 20), // booting: not an outage
    row(180_000 + 7_200_000, 8e6),
  ];
  const s = summarizeSamples(rows, 30_000);
  assert.equal(s.samples, 8);
  assert.equal(s.outages, 1);
  assert.equal(s.availability, 5 / 8);
  // 8 Mbit/s = 1 MB/s; online samples cover 30+30+60(capped)+30+30 s.
  assert.equal(s.downBytes, 180e6);
  assert.equal(s.upBytes, 18e6);
  assert.equal(s.firstTs, 0);
  assert.equal(s.lastTs, 180_000 + 7_200_000);
});

test('summarizeSamples on an empty window', () => {
  const s = summarizeSamples([], 30_000);
  assert.equal(s.availability, null);
  assert.equal(s.samples, 0);
  assert.equal(s.lastTs, null);
});
