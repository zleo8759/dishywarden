// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDishHistory, parseDishStatus, parseObstructionMap } from './parsers.js';

test('parseDishStatus reads the live get_status shape', () => {
  const s = parseDishStatus({
    apiVersion: '38',
    dishGetStatus: {
      deviceInfo: { id: 'ut-123', softwareVersion: '2026.11.01', countryCode: 'JP' },
      deviceState: { uptimeS: '86400' },
      obstructionStats: { currentlyObstructed: true, fractionObstructed: 0.25 },
      alerts: { thermalThrottle: true, motorsStow: false, bogus: 'yes' },
      downlinkThroughputBps: 1.5e7,
      uplinkThroughputBps: '2000000',
      popPingLatencyMs: 32.5,
      connectedRouters: ['Router-A', 'Router-B'],
      downstreamRouters: { 'Router-A': { role: 'CONTROLLER', lastSeen: '5000000' } },
    },
  });
  assert.equal(s.deviceId, 'ut-123');
  assert.equal(s.uptimeS, 86400); // int64 arrives as a string
  assert.equal(s.downlinkBps, 15_000_000);
  assert.equal(s.uplinkBps, 2_000_000);
  assert.equal(s.popPingLatencyMs, 32.5);
  assert.equal(s.currentlyObstructed, true);
  assert.equal(s.fractionObstructed, 0.25);
  assert.deepEqual(s.alerts, { thermalThrottle: true, motorsStow: false });
  assert.deepEqual(s.extra, {
    apiVersion: '38',
    softwareVersion: '2026.11.01',
    countryCode: 'JP',
  });
  assert.deepEqual(s.routers, [
    { name: 'Router-A', role: 'CONTROLLER', lastSeenMs: 5 },
    { name: 'Router-B', role: undefined, lastSeenMs: null },
  ]);
});

test('parseDishStatus leaves fields proto3 omitted as undefined', () => {
  const s = parseDishStatus({ dishGetStatus: { deviceState: {} } });
  assert.equal(s.downlinkBps, undefined);
  assert.equal(s.popPingDropRate, undefined);
  assert.equal(s.currentlyObstructed, undefined);
  assert.equal(s.snr, undefined);
  assert.deepEqual(s.alerts, {});
  assert.equal('extra' in s, false);
  assert.equal('routers' in s, false);
});

test('parseDishStatus never throws on junk input', () => {
  for (const junk of [null, undefined, 'x', 42, [], {}]) {
    const s = parseDishStatus(junk);
    assert.equal(typeof s.ts, 'number');
    assert.deepEqual(s.alerts, {});
  }
});

test('parseDishStatus keeps only whitelisted alignment fields', () => {
  const s = parseDishStatus({
    dishGetStatus: {
      alignmentStats: { tiltAngleDeg: 1.5, boresightAzimuthDeg: -12, secret: 1 },
      ned2dishQuaternion: { qScalar: 1, qX: 0, other: 9 },
    },
  });
  assert.deepEqual(s.extra, {
    alignmentStats: { tiltAngleDeg: 1.5, boresightAzimuthDeg: -12 },
    ned2dishQuaternion: { qScalar: 1, qX: 0 },
  });
});

test('parseDishStatus accepts the fallback nests: response.get_status and a bare payload', () => {
  const nested = parseDishStatus({ response: { get_status: { popPingLatencyMs: 40 } } });
  assert.equal(nested.popPingLatencyMs, 40);

  const bare = parseDishStatus({ popPingLatencyMs: 41, alerts: { roaming: true } });
  assert.equal(bare.popPingLatencyMs, 41);
  assert.deepEqual(bare.alerts, { roaming: true });
});

test('parseDishStatus prefers dishGetStatus, even when it is empty', () => {
  const s = parseDishStatus({
    dishGetStatus: {},
    response: { get_status: { popPingLatencyMs: 40 } },
    popPingLatencyMs: 41,
  });
  assert.equal(s.popPingLatencyMs, undefined);
});

test('parseObstructionMap and parseDishHistory accept their fallback nests', () => {
  const grid = { numRows: 1, numCols: 2, snr: [12, 0] };
  for (const resp of [
    { response: { get_obstruction_map: grid } },
    { response: { get_obstruction_detail: grid } },
    grid,
  ]) {
    assert.deepEqual(parseObstructionMap(resp).matrix, [[0, 1]]);
  }

  const history = { current: 2, downlinkThroughputBps: [10, 20] };
  for (const resp of [{ response: { get_history: history } }, history]) {
    assert.deepEqual(parseDishHistory(resp).downlinkBps, [10, 20]);
  }
});

test('parseDishStatus reads the health fields the alert rules use', () => {
  const s = parseDishStatus({
    dishGetStatus: {
      deviceInfo: { dishTemperature: 41.5, powerSupplyTemperature: 55 },
      deviceState: { uptimeS: '7200' },
      downlinkThroughputBps: 2e7,
      gpsStats: { gpsValid: true, gpsSats: 14 },
      ethSpeedMbps: 1000,
      secondsToFirstNonemptySlot: 3,
      alignmentStats: { attitudeEstimationState: 'FILTER_CONVERGED' },
      classOfService: 'RESTRICTED',
      disablementCode: 'SERVICE_RESTRICTED',
      dishIssues: [{ type: 'SERVICE_RESTRICTION', detail: 'x' }, { detail: 'no type' }],
    },
  });
  assert.equal(s.state, 'ONLINE');
  assert.equal(s.temperature, 41.5);
  assert.equal(s.psuTemperature, 55);
  assert.equal(s.gpsValid, true);
  assert.equal(s.gpsSats, 14);
  assert.equal(s.ethSpeedMbps, 1000);
  assert.equal(s.secondsToFirstNonemptySlot, 3);
  assert.equal(s.attitudeEstimationState, 'FILTER_CONVERGED');
  assert.equal(s.classOfService, 'RESTRICTED');
  assert.equal(s.disablementCode, 'SERVICE_RESTRICTED');
  assert.deepEqual(s.dishIssues, [
    { type: 'SERVICE_RESTRICTION', detail: 'x' },
    { type: 'UNKNOWN', detail: 'no type' },
  ]);
  // The untyped copies in `extra` stay, for the pages that already read them.
  assert.equal(s.extra?.classOfService, 'RESTRICTED');
  assert.deepEqual(s.extra?.gps, { gpsValid: true, gpsSats: 14 });
});

test('parseDishStatus omits health fields the dish did not report', () => {
  const s = parseDishStatus({ dishGetStatus: { deviceState: { uptimeS: '7200' } } });
  for (const key of [
    'psuTemperature',
    'gpsValid',
    'gpsSats',
    'ethSpeedMbps',
    'secondsToFirstNonemptySlot',
    'attitudeEstimationState',
    'classOfService',
    'disablementCode',
    'dishIssues',
  ]) {
    assert.equal(key in s, false, key);
  }
  // gpsStats present: proto3 omits false/0, so the missing fields read as defaults.
  const noFix = parseDishStatus({ dishGetStatus: { gpsStats: { gpsSats: 2 } } });
  assert.equal(noFix.gpsValid, false);
  assert.equal(noFix.gpsSats, 2);
  const empty = parseDishStatus({ dishGetStatus: { gpsStats: {} } });
  assert.equal(empty.gpsValid, false);
  assert.equal(empty.gpsSats, 0);
});

test('parseDishStatus derives the connection state from the sample', () => {
  const state = (dishGetStatus: Record<string, unknown>) =>
    parseDishStatus({ dishGetStatus }).state;
  assert.equal(state({ deviceState: { uptimeS: '20' } }), 'BOOTING');
  assert.equal(state({ deviceState: { uptimeS: '7200' }, downlinkThroughputBps: 1e6 }), 'ONLINE');
  assert.equal(state({ deviceState: { uptimeS: '7200' }, connectedRouters: ['R'] }), 'SEARCHING');
  assert.equal(state({ deviceState: { uptimeS: '7200' } }), 'OFFLINE');
  assert.equal(state({}), 'SEARCHING');
});

test('parseDishStatus prefers a top-level temperature over deviceInfo.dishTemperature', () => {
  const s = parseDishStatus({
    dishGetStatus: { temperature: 30, deviceInfo: { dishTemperature: 41 } },
  });
  assert.equal(s.temperature, 30);
});

test('parseObstructionMap maps the SNR grid to 0..1 obstruction', () => {
  const m = parseObstructionMap({
    dishGetObstructionMap: { numRows: 2, numCols: 2, snr: [12, 6, 0, -1] },
  });
  assert.equal(m.rows, 2);
  assert.equal(m.cols, 2);
  // 12 dB = clear, 6 dB = half, 0 dB = fully obstructed, -1 = unmeasured stays
  // -1: never measured is not clear (e.g. the geostationary avoidance band).
  assert.deepEqual(m.matrix, [
    [0, 0.5],
    [1, -1],
  ]);
  assert.equal(m.avgSnr, 6); // mean of the measured cells only (12, 6, 0)
});

test('parseObstructionMap reads a normalized 0..1 grid (current firmware)', () => {
  const m = parseObstructionMap({
    dishGetObstructionMap: { numRows: 2, numCols: 2, snr: [1, 0.25, 0, -1] },
  });
  // 1 = full signal, 0 = obstructed; NOT dB against 12 (which would make 1 -> 0.917).
  assert.deepEqual(m.matrix, [
    [0, 0.75],
    [1, -1],
  ]);
  // A normalized grid has no dB average: it must not feed the SNR readout or
  // the low-SNR rule (0.4 "dB" would raise it on every sample).
  assert.equal(m.avgSnr, undefined);
});

test('parseObstructionMap clamps a legacy obstructionMatrix and pads short grids', () => {
  const m = parseObstructionMap({
    dishGetObstructionMap: { numRows: 2, numCols: 2, obstructionMatrix: [1.5, -0.5, 0.3] },
  });
  assert.deepEqual(m.matrix, [
    [1, 0],
    [0.3, 0],
  ]);
  assert.equal(m.avgSnr, undefined);
});

test('parseObstructionMap defaults to an all-clear 123x123 grid', () => {
  const m = parseObstructionMap({});
  assert.equal(m.rows, 123);
  assert.equal(m.matrix.length, 123);
  assert.equal(m.matrix[122].length, 123);
  assert.equal(m.matrix[61][61], 0);
});

test('parseDishHistory unrolls a full ring into chronological order', () => {
  // capacity 4, 6 samples written: slots hold samples [5th, 6th, 3rd, 4th].
  const h = parseDishHistory({
    dishGetHistory: {
      current: '6',
      downlinkThroughputBps: [50, 60, 30, 40],
      uplinkThroughputBps: [5, 6, 3, 4],
      powerIn: [1, 1, 1, 1],
      popPingLatencyMs: [20, 20, 20, 20],
      popPingDropRate: [0, 1, 0, 0.6],
    },
  });
  assert.equal(h.current, 6);
  assert.equal(h.capacity, 4);
  assert.deepEqual(h.downlinkBps, [30, 40, 50, 60]);
  assert.deepEqual(h.uplinkBps, [3, 4, 5, 6]);
  assert.deepEqual(h.unstable, [false, true, false, true]);
  // 1 Hz timestamps, newest sample stamped "now".
  assert.equal(h.sampleTs[3], h.ts);
  assert.deepEqual(
    h.sampleTs.map((t) => h.ts - t),
    [3000, 2000, 1000, 0],
  );
});

test('parseDishHistory returns only the written part of a partial ring', () => {
  const h = parseDishHistory({
    dishGetHistory: {
      current: 2,
      downlinkThroughputBps: [10, 20, 0, 0],
      uplinkThroughputBps: [1, 2, 0, 0],
      powerIn: [],
      popPingLatencyMs: [],
      popPingDropRate: [],
    },
  });
  assert.equal(h.capacity, 2);
  assert.deepEqual(h.downlinkBps, [10, 20]);
});

test('parseDishHistory uses epoch seconds when the dish supplies them', () => {
  const h = parseDishHistory({
    dishGetHistory: {
      current: 2,
      downlinkThroughputBps: [10, 20],
      seconds: [1_800_000_000, 1_800_000_001],
    },
  });
  assert.deepEqual(h.sampleTs, [1_800_000_000_000, 1_800_000_001_000]);
});

test('parseDishHistory normalizes outages and the event log', () => {
  const h = parseDishHistory({
    dishGetHistory: {
      current: 0,
      outages: [
        { startTimestamp: '1800000000', durationMs: 2500, cause: 'OBSTRUCTED' },
        { start_timestamp: 1_800_000_000_000, duration_ms: 100 },
        { cause: 'NO_START' },
      ],
      eventLog: [{ timestamp: 1_800_000_000, eventType: 'REBOOT', message: 'manual' }, {}],
    },
  });
  const outages = h.outages ?? [];
  const eventLog = h.eventLog ?? [];
  assert.equal(outages.length, 2);
  assert.equal(outages[0].startMs, 1_800_000_000_000);
  assert.equal(outages[0].endMs, 1_800_000_002_500);
  assert.equal(outages[0].cause, 'OBSTRUCTED');
  assert.equal(outages[1].startMs, 1_800_000_000_000); // already in ms
  assert.equal(outages[1].cause, 'unknown');
  assert.equal(eventLog.length, 1);
  assert.equal(eventLog[0].ts, 1_800_000_000_000);
  assert.equal(eventLog[0].eventType, 'REBOOT');
});

test('parseDishHistory reads the real DishOutage fields (ns, Unix or GPS clock)', () => {
  const now = Date.now();
  const unixNs = String(now - 60_000) + '000000';
  const gpsNs = String(now - 120_000 - (315_964_800_000 - 18_000)) + '000000';
  const h = parseDishHistory({
    dishGetHistory: {
      current: 0,
      outages: [
        { cause: 'OBSTRUCTED', startTimestampNs: unixNs, durationNs: '2500000000' },
        {
          cause: 'NO_SCHEDULE',
          startTimestampNs: gpsNs,
          durationNs: '1000000000',
          didSwitch: true,
        },
      ],
    },
  });
  const o = h.outages ?? [];
  assert.equal(o.length, 2);
  assert.ok(Math.abs(o[0].startMs - (now - 60_000)) < 5);
  assert.equal(o[0].durationMs, 2500);
  assert.equal(o[0].cause, 'OBSTRUCTED');
  assert.ok(Math.abs(o[1].startMs - (now - 120_000)) < 5);
  assert.equal(o[1].durationMs, 1000);
});

test('parseDishHistory tolerates an empty response', () => {
  const h = parseDishHistory(null);
  assert.equal(h.capacity, 0);
  assert.deepEqual(h.downlinkBps, []);
  assert.deepEqual(h.outages, []);
});
