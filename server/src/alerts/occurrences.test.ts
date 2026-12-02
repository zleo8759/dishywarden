// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ActiveAlertRow, AlertEventRow } from '../db/schema.js';
import { buildOccurrences, normalizeSeverity, summarizeOccurrences } from './occurrences.js';

const firing = (id: number, ts: number, type: string, extra: Partial<AlertEventRow> = {}) =>
  ({
    id,
    ts,
    type,
    severity: 'warning',
    payload_json: null,
    state: 'firing',
    ...extra,
  }) as AlertEventRow;

const resolved = (id: number, ts: number, type: string, firedTs?: number) =>
  ({
    id,
    ts,
    type,
    severity: 'warning',
    payload_json: firedTs === undefined ? null : JSON.stringify({ firedTs }),
    state: 'resolved',
  }) as AlertEventRow;

const activeRow = (type: string, firedTs: number, firedId: number | null): ActiveAlertRow => ({
  dedup_key: type,
  type,
  severity: 'warning',
  fired_ts: firedTs,
  fired_id: firedId,
  payload_json: null,
});

test('a firing row and its resolved row fold into one resolved occurrence', () => {
  const list = buildOccurrences(
    [firing(1, 1000, 'motorsStow'), resolved(2, 4000, 'motorsStow', 1000)],
    [],
  );
  assert.equal(list.length, 1);
  assert.equal(list[0].status, 'resolved');
  assert.equal(list[0].ts, 1000);
  assert.equal(list[0].resolvedTs, 4000);
  assert.equal(list[0].durationMs, 3000);
});

test('a firing row registered in active_alert is active, matched by id or by type+ts', () => {
  const byId = buildOccurrences([firing(7, 1000, 'motorsStow')], [activeRow('motorsStow', 999, 7)]);
  assert.equal(byId[0].status, 'active');
  assert.equal(byId[0].resolvedTs, null);
  assert.equal(byId[0].durationMs, null);

  const byKey = buildOccurrences(
    [firing(7, 1000, 'motorsStow')],
    [activeRow('motorsStow', 1000, null)],
  );
  assert.equal(byKey[0].status, 'active');
});

test('a firing row that is not registered as active counts as resolved', () => {
  const list = buildOccurrences([firing(1, 1000, 'motorsStow')], []);
  assert.equal(list[0].status, 'resolved');
  assert.equal(list[0].resolvedTs, null);
});

test('point-in-time events are never active, even if registered', () => {
  const list = buildOccurrences(
    [firing(1, 1000, 'possible_outage'), firing(2, 2000, 'outage_no_downlink')],
    [activeRow('possible_outage', 1000, 1), activeRow('outage_no_downlink', 2000, 2)],
  );
  assert.deepEqual(
    list.map((o) => [o.type, o.status, o.pointInTime]),
    [
      ['outage_no_downlink', 'resolved', true],
      ['possible_outage', 'resolved', true],
    ],
  );
});

test('a resolved row whose firing row is outside the window is dated at its fire time', () => {
  const list = buildOccurrences([resolved(2, 9000, 'motorsStow', 5000)], []);
  assert.equal(list.length, 1);
  assert.equal(list[0].ts, 5000);
  assert.equal(list[0].resolvedTs, 9000);
  assert.equal(list[0].durationMs, 4000);
});

test('a resolved row without a firedTs payload keeps its own timestamp', () => {
  const list = buildOccurrences([resolved(2, 9000, 'motorsStow')], []);
  assert.equal(list[0].ts, 9000);
  assert.equal(list[0].durationMs, 0);
});

test('occurrences come back newest first and carry classify metadata', () => {
  const list = buildOccurrences(
    [firing(1, 1000, 'motorsStow'), firing(2, 3000, 'link_failure'), firing(3, 2000, 'dns')],
    [],
  );
  assert.deepEqual(
    list.map((o) => o.ts),
    [3000, 2000, 1000],
  );
  assert.equal(list[0].module, 'internet');
  assert.equal(list[0].typeKey, 'alm.type.link_failure');
});

test('normalizeSeverity keeps a valid level and falls back to the type default', () => {
  assert.equal(normalizeSeverity('info', 'link_failure'), 'info');
  assert.equal(normalizeSeverity('fatal', 'link_failure'), 'critical');
  assert.equal(normalizeSeverity(undefined, 'no_such_type'), 'info');
});

test('summarizeOccurrences counts each occurrence once, by status, severity and module', () => {
  const list = buildOccurrences(
    [
      firing(1, 1000, 'link_failure', { severity: 'critical' }),
      firing(2, 2000, 'motorsStow'),
      resolved(3, 2500, 'motorsStow', 2000),
      firing(4, 3000, 'isHeating', { severity: 'info' }),
    ],
    [activeRow('link_failure', 1000, 1)],
  );
  const s = summarizeOccurrences(list);
  assert.equal(s.total, 3);
  assert.equal(s.active, 1);
  assert.equal(s.resolved, 2);
  assert.equal(s.critical, 1);
  assert.deepEqual(s.activeBySeverity, { critical: 1, warning: 0, info: 0, total: 1 });
  assert.deepEqual(s.resolvedBySeverity, { critical: 0, warning: 1, info: 1, total: 2 });
  assert.equal(s.byModule.internet.active.critical, 1);
  assert.equal(s.byModule.system.resolved.total, 2);
  assert.deepEqual(Object.keys(s.byModule).sort(), ['antenna', 'internet', 'router', 'system']);
});
