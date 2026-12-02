// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReminderEvent,
  isReminderEvent,
  isValidRemindMs,
  reminderDue,
  runReminders,
  type ReminderDeps,
} from './reminder.js';
import type { ActiveAlertRow, AlertEventRow } from '../db/schema.js';

const H = 3600_000;
const alert = (over: Partial<ActiveAlertRow> = {}): ActiveAlertRow => ({
  dedup_key: 'g1:high_latency',
  type: 'high_latency',
  severity: 'warning',
  fired_ts: 1_000_000,
  fired_id: 7,
  payload_json: JSON.stringify({ latencyMs: 250 }),
  device_id: 'g1',
  reminded_ts: null,
  remind_count: 0,
  ...over,
});

describe('reminderDue', () => {
  it('counts from the fire until the first reminder, then from the last one', () => {
    const a = alert();
    assert.equal(reminderDue(a, 3 * H, a.fired_ts + 3 * H - 1), false);
    assert.equal(reminderDue(a, 3 * H, a.fired_ts + 3 * H), true);
    const b = alert({ reminded_ts: a.fired_ts + 3 * H, remind_count: 1 });
    assert.equal(reminderDue(b, 3 * H, a.fired_ts + 5 * H), false);
    assert.equal(reminderDue(b, 3 * H, a.fired_ts + 6 * H), true);
  });

  it('is never due when reminders are off', () => {
    assert.equal(reminderDue(alert(), 0, Number.MAX_SAFE_INTEGER), false);
  });
});

describe('isValidRemindMs', () => {
  it('accepts 0 and 10 minutes to 7 days', () => {
    assert.equal(isValidRemindMs(0), true);
    assert.equal(isValidRemindMs(600_000), true);
    assert.equal(isValidRemindMs(7 * 24 * H), true);
    assert.equal(isValidRemindMs(599_999), false);
    assert.equal(isValidRemindMs(7 * 24 * H + 1), false);
    assert.equal(isValidRemindMs(NaN), false);
  });
});

describe('buildReminderEvent', () => {
  it('is a firing event carrying the fire time, duration and count', () => {
    const a = alert({ remind_count: 2 });
    const e = buildReminderEvent(a, a.fired_ts + 9 * H);
    assert.deepEqual(
      { id: e.id, type: e.type, severity: e.severity, state: e.state },
      { id: 7, type: 'high_latency', severity: 'warning', state: 'firing' },
    );
    assert.equal(e.device_id, 'g1');
    assert.deepEqual(JSON.parse(e.payload_json as string), {
      reminder: true,
      firedTs: a.fired_ts,
      durationMs: 9 * H,
      count: 3,
      fired: { latencyMs: 250 },
    });
    assert.equal(isReminderEvent(e), true);
    // The mark survives the offline queue, which stores the event as JSON.
    assert.equal(isReminderEvent(JSON.parse(JSON.stringify(e)) as AlertEventRow), true);
  });

  it('a fire and a recovery are not reminders', () => {
    assert.equal(isReminderEvent({ state: 'firing', payload_json: '{"latencyMs":250}' }), false);
    assert.equal(isReminderEvent({ state: 'firing', payload_json: null }), false);
    assert.equal(isReminderEvent({ state: 'resolved', payload_json: '{"reminder":true}' }), false);
    assert.equal(isReminderEvent({ state: 'firing', payload_json: 'not json' }), false);
  });
});

describe('runReminders', () => {
  function setup(rows: ActiveAlertRow[], over: Partial<ReminderDeps> = {}) {
    const sent: AlertEventRow[] = [];
    const marked: Array<[string, number]> = [];
    const deps: ReminderDeps = {
      remindMs: () => 3 * H,
      listActive: () => rows,
      isSnoozed: () => false,
      send: async (e) => {
        sent.push(e);
        return 1;
      },
      markReminded: (k, ts) => marked.push([k, ts]),
      now: () => 1_000_000 + 4 * H,
      ...over,
    };
    return { deps, sent, marked };
  }

  it('reminds only the alerts that are due', async () => {
    const due = alert();
    const fresh = alert({
      dedup_key: 'g1:obstructed',
      type: 'obstructed',
      fired_ts: 1_000_000 + 2 * H,
    });
    const { deps, sent, marked } = setup([due, fresh]);
    assert.equal(await runReminders(deps), 1);
    assert.deepEqual(
      sent.map((e) => e.type),
      ['high_latency'],
    );
    assert.deepEqual(marked, [['g1:high_latency', 1_000_000 + 4 * H]]);
  });

  it('does nothing when reminders are off', async () => {
    const { deps, sent } = setup([alert()], { remindMs: () => 0 });
    assert.deepEqual(await runReminders(deps), 0);
    assert.equal(sent.length, 0);
  });

  it('skips a snoozed alert without counting the reminder', async () => {
    const { deps, sent, marked } = setup([alert()], { isSnoozed: () => true });
    assert.equal(await runReminders(deps), 0);
    assert.equal(sent.length, 0);
    assert.equal(marked.length, 0);
  });

  it('does not count a reminder no channel accepted, so it is tried again', async () => {
    const { deps, marked } = setup([alert()], { send: async () => 0 });
    assert.equal(await runReminders(deps), 0);
    assert.equal(marked.length, 0);
  });

  it('one failing alert does not stop the others', async () => {
    const a = alert();
    const b = alert({ dedup_key: 'g1:obstructed', type: 'obstructed' });
    const { deps, marked } = setup([a, b], {
      send: async (e) => {
        if (e.type === 'high_latency') throw new Error('boom');
        return 2;
      },
    });
    assert.equal(await runReminders(deps), 1);
    assert.deepEqual(
      marked.map((m) => m[0]),
      ['g1:obstructed'],
    );
  });
});
