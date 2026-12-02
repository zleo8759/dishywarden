// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ActiveAlertRow, AlertEventRow } from '../db/schema.js';
import {
  buildOccurrences,
  countActive,
  mergeActiveFiringRows,
  summarizeOccurrences,
} from './occurrences.js';
import {
  MAX_SNOOZE_MS,
  MIN_SNOOZE_MS,
  buildSnooze,
  isSnoozeActive,
  snoozeDecision,
  snoozeKey,
  type AlertSnoozeRow,
} from './snooze.js';

const NOW = 1_000_000;
const HOUR = 3600_000;

const temporary = (untilTs: number, type = 'high_latency', device: string | null = 'dev-a') =>
  ({
    dedup_key: snoozeKey(device, type),
    type,
    device_id: device,
    mode: 'temporary',
    until_ts: untilTs,
    created_ts: NOW,
  }) as AlertSnoozeRow;

const untilResolved = (type = 'high_latency', device: string | null = 'dev-a') =>
  ({
    dedup_key: snoozeKey(device, type),
    type,
    device_id: device,
    mode: 'until_resolved',
    until_ts: null,
    created_ts: NOW,
  }) as AlertSnoozeRow;

test('snoozeKey matches the alert registry key', () => {
  assert.equal(snoozeKey('dev-a', 'dns'), 'dev-a:dns');
  assert.equal(snoozeKey(null, 'dns'), 'dns');
});

test('a temporary snooze is built with its end time', () => {
  const v = buildSnooze(
    { type: ' high_latency ', mode: 'temporary', durationMs: HOUR },
    'dev-a',
    false,
    NOW,
  );
  assert.deepEqual(v, {
    ok: true,
    row: {
      dedup_key: 'dev-a:high_latency',
      type: 'high_latency',
      device_id: 'dev-a',
      mode: 'temporary',
      until_ts: NOW + HOUR,
      created_ts: NOW,
    },
  });
});

test('a temporary snooze does not need the alert to be firing', () => {
  // Muting a flapping type between two of its fires is the main use.
  assert.equal(
    buildSnooze({ type: 'dns', mode: 'temporary', durationMs: HOUR }, null, false, NOW).ok,
    true,
  );
});

test('snooze requests are validated', () => {
  const err = (input: Record<string, unknown>, active = true) => {
    const v = buildSnooze(input, 'dev-a', active, NOW);
    return v.ok ? null : v.error;
  };
  assert.equal(err({ mode: 'temporary', durationMs: HOUR }), 'validation.snoozeType');
  assert.equal(err({ type: 'dns', mode: 'forever' }), 'validation.snoozeMode');
  assert.equal(err({ type: 'dns', mode: 'temporary' }), 'validation.snoozeDuration');
  assert.equal(
    err({ type: 'dns', mode: 'temporary', durationMs: MIN_SNOOZE_MS - 1 }),
    'validation.snoozeDuration',
  );
  assert.equal(
    err({ type: 'dns', mode: 'temporary', durationMs: MAX_SNOOZE_MS + 1 }),
    'validation.snoozeDuration',
  );
  assert.equal(
    err({ type: 'dns', mode: 'temporary', durationMs: 'soon' }),
    'validation.snoozeDuration',
  );
  assert.equal(err({ type: 'dns', mode: 'temporary', durationMs: MAX_SNOOZE_MS }), null);
  // until_resolved on something that is not firing would never end.
  assert.equal(err({ type: 'dns', mode: 'until_resolved' }, false), 'validation.snoozeNotActive');
  assert.equal(err({ type: 'dns', mode: 'until_resolved' }, true), null);
});

test('a temporary snooze mutes fires and recoveries until it expires', () => {
  const s = temporary(NOW + HOUR);
  assert.deepEqual(snoozeDecision(s, { state: 'firing' }, NOW + 1), {
    notify: false,
    clear: false,
  });
  assert.deepEqual(snoozeDecision(s, { state: 'resolved' }, NOW + 1), {
    notify: false,
    clear: false,
  });
  // Still in force after a recovery: the next fire in the window stays muted.
  assert.deepEqual(snoozeDecision(s, { state: 'firing' }, NOW + HOUR - 1), {
    notify: false,
    clear: false,
  });
  // Expired: notify again and drop the row.
  assert.deepEqual(snoozeDecision(s, { state: 'firing' }, NOW + HOUR), {
    notify: true,
    clear: true,
  });
});

test('an until-resolved snooze ends with the recovery, which is not announced', () => {
  const s = untilResolved();
  assert.deepEqual(snoozeDecision(s, { state: 'firing' }, NOW), { notify: false, clear: false });
  assert.deepEqual(snoozeDecision(s, { state: 'resolved' }, NOW), { notify: false, clear: true });
  // Never expires by time alone.
  assert.equal(isSnoozeActive(s, NOW + 365 * 24 * HOUR), true);
});

test('no snooze means notify', () => {
  assert.deepEqual(snoozeDecision(null, { state: 'firing' }), { notify: true, clear: false });
  assert.equal(isSnoozeActive(null), false);
  assert.equal(isSnoozeActive(temporary(NOW - 1), NOW), false);
  assert.equal(isSnoozeActive(temporary(NOW + 1), NOW), true);
});

// --- occurrences: snooze + false-positive -------------------------------------

const firing = (id: number, ts: number, type: string, extra: Partial<AlertEventRow> = {}) =>
  ({
    id,
    ts,
    type,
    severity: 'warning',
    payload_json: null,
    state: 'firing',
    device_id: 'dev-a',
    false_positive: 0,
    ...extra,
  }) as AlertEventRow;

const resolvedRow = (
  id: number,
  ts: number,
  type: string,
  firedTs: number,
  extra: Partial<AlertEventRow> = {},
) =>
  ({
    id,
    ts,
    type,
    severity: 'warning',
    payload_json: JSON.stringify({ firedTs }),
    state: 'resolved',
    device_id: 'dev-a',
    false_positive: 0,
    ...extra,
  }) as AlertEventRow;

const activeRow = (type: string, firedTs: number, firedId: number): ActiveAlertRow => ({
  dedup_key: `dev-a:${type}`,
  type,
  severity: 'warning',
  fired_ts: firedTs,
  fired_id: firedId,
  payload_json: null,
  device_id: 'dev-a',
});

test('an active occurrence shows its snooze; a resolved one never does', () => {
  const rows = [
    firing(1, 1000, 'high_latency'),
    firing(2, 2000, 'motorsStow'),
    firing(3, 500, 'dns'),
    resolvedRow(4, 900, 'dns', 500),
  ];
  const active = [activeRow('high_latency', 1000, 1), activeRow('motorsStow', 2000, 2)];
  const snoozes = [temporary(NOW + HOUR, 'high_latency'), temporary(NOW + HOUR, 'dns')];
  const list = buildOccurrences(rows, active, snoozes, NOW);
  const by = Object.fromEntries(list.map((o) => [o.type, o]));
  assert.deepEqual(by.high_latency.snooze, { mode: 'temporary', untilTs: NOW + HOUR });
  assert.equal(by.motorsStow.snooze, null); // active, not snoozed
  assert.equal(by.dns.snooze, null); // snoozed type, but this occurrence is over
});

test('an expired snooze, or one for another device, is not shown', () => {
  const rows = [firing(1, 1000, 'high_latency')];
  const active = [activeRow('high_latency', 1000, 1)];
  assert.equal(buildOccurrences(rows, active, [temporary(NOW - 1)], NOW)[0].snooze, null);
  assert.equal(
    buildOccurrences(rows, active, [temporary(NOW + HOUR, 'high_latency', 'dev-b')], NOW)[0].snooze,
    null,
  );
  assert.deepEqual(buildOccurrences(rows, active, [untilResolved()], NOW)[0].snooze, {
    mode: 'until_resolved',
    untilTs: null,
  });
});

test('the false-positive label is read from either row of a fire/recover pair', () => {
  const onFiring = buildOccurrences(
    [firing(1, 1000, 'dns', { false_positive: 1 }), resolvedRow(2, 2000, 'dns', 1000)],
    [],
  );
  assert.equal(onFiring[0].falsePositive, true);
  const onResolved = buildOccurrences(
    [firing(1, 1000, 'dns'), resolvedRow(2, 2000, 'dns', 1000, { false_positive: 1 })],
    [],
  );
  assert.equal(onResolved[0].falsePositive, true);
  assert.equal(buildOccurrences([firing(1, 1000, 'dns')], [])[0].falsePositive, false);
  // Rows from before the column existed carry no value at all.
  const legacy = firing(1, 1000, 'dns');
  delete legacy.false_positive;
  assert.equal(buildOccurrences([legacy], [])[0].falsePositive, false);
});

test('false positives are left out of every summary count', () => {
  const list = buildOccurrences(
    [
      firing(1, 1000, 'link_failure', { severity: 'critical' }),
      firing(2, 2000, 'link_failure', { severity: 'critical', false_positive: 1 }),
      resolvedRow(3, 2500, 'link_failure', 2000, { severity: 'critical' }),
      firing(4, 3000, 'motorsStow', { false_positive: 1 }),
      firing(5, 4000, 'dns'),
    ],
    [activeRow('link_failure', 1000, 1), activeRow('motorsStow', 3000, 4)],
  );
  assert.equal(list.length, 4);
  const s = summarizeOccurrences(list);
  assert.equal(s.falsePositives, 2);
  assert.equal(s.total, 2);
  assert.equal(s.active, 1);
  assert.equal(s.resolved, 1);
  assert.equal(s.critical, 1);
  assert.equal(s.byModule.system.total, 0); // motorsStow was the only system alert
  assert.equal(s.byModule.internet.total, 2);
  assert.equal(s.activeBySeverity.total + s.resolvedBySeverity.total, s.total);
});

// --- active alerts vs. the time window ---------------------------------------

test('a fault that fired before the window but is still active is listed', () => {
  const old = firing(1, 100, 'link_failure', { severity: 'critical' });
  const inWindow = [firing(5, 5000, 'dns'), resolvedRow(6, 6000, 'dns', 5000)];
  const active = [activeRow('link_failure', 100, 1)];

  // Window rows alone: the live fault is invisible and nothing counts as active.
  assert.equal(countActive(buildOccurrences(inWindow, active)), 0);

  const rows = mergeActiveFiringRows(inWindow, [old]);
  const list = buildOccurrences(rows, active);
  assert.deepEqual(
    list.map((o) => [o.type, o.status]),
    [
      ['dns', 'resolved'],
      ['link_failure', 'active'],
    ],
  );
  assert.equal(countActive(list), 1);
  assert.equal(summarizeOccurrences(list).active, 1);
});

test('mergeActiveFiringRows neither duplicates rows nor ignores the filter', () => {
  const a = firing(1, 100, 'link_failure', { severity: 'critical' });
  const b = firing(2, 200, 'motorsStow');
  assert.equal(mergeActiveFiringRows([a], [a]).length, 1);
  assert.deepEqual(
    mergeActiveFiringRows([], [a, b], (r) => r.type === 'motorsStow').map((r) => r.id),
    [2],
  );
  // A resolved row is never an "active firing row", whatever it is passed as.
  assert.equal(mergeActiveFiringRows([], [resolvedRow(3, 300, 'dns', 100)]).length, 0);
  const same = [a];
  assert.equal(mergeActiveFiringRows(same, []), same);
});

test('the active count leaves out false positives and matches the summary', () => {
  const list = buildOccurrences(
    [
      firing(1, 1000, 'link_failure', { severity: 'critical' }),
      firing(2, 2000, 'motorsStow', { false_positive: 1 }),
      firing(3, 3000, 'dns'),
    ],
    [activeRow('link_failure', 1000, 1), activeRow('motorsStow', 2000, 2)],
  );
  assert.equal(countActive(list), 1);
  assert.equal(countActive(list), summarizeOccurrences(list).active);
});
