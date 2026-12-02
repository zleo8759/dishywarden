// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ActiveAlertRow, AlertEventRow } from '../db/schema.js';
import { SERVER_SCOPE, alertDedupKey, createAlertLifecycle, type AlertStore } from './lifecycle.js';
import { buildOccurrences } from './occurrences.js';

/** In-memory stand-in for the alert tables. */
function fakeStore() {
  const events: AlertEventRow[] = [];
  const notified: AlertEventRow[] = [];
  const active = new Map<string, ActiveAlertRow>();
  let nextId = 1;
  const store: AlertStore = {
    insertAlertEvent(e, opts) {
      e.id = nextId++;
      events.push({ ...e });
      if (opts?.notify !== false) notified.push({ ...e });
    },
    getActiveAlert: (key) => active.get(key) ?? null,
    upsertActiveAlert: (row) => void active.set(row.dedup_key, { ...row }),
    deleteActiveAlert: (key) => void active.delete(key),
    listActiveAlerts: () => [...active.values()].sort((a, b) => a.fired_ts - b.fired_ts),
    adoptUnscopedActiveAlerts(deviceId) {
      let n = 0;
      for (const [key, row] of [...active]) {
        if (row.device_id != null) continue;
        active.delete(key);
        const scoped = alertDedupKey(deviceId, row.type);
        if (active.has(scoped)) continue;
        active.set(scoped, { ...row, dedup_key: scoped, device_id: deviceId });
        n++;
      }
      return n;
    },
  };
  return { store, events, notified, active };
}

function setup(initialDevice: string | null = 'dev-a') {
  const fake = fakeStore();
  const ctx = { device: initialDevice };
  const lc = createAlertLifecycle(fake.store, () => ctx.device);
  return { ...fake, ctx, lc };
}

const payloadOf = (e: AlertEventRow) => JSON.parse(e.payload_json ?? '{}');

test('raise fires once per device and stamps the device on the event', () => {
  const { lc, events, active } = setup();
  assert.equal(lc.raiseAlert('high_latency', 'warning', { ms: 250 }, 1000), true);
  assert.equal(lc.raiseAlert('high_latency', 'warning', { ms: 300 }, 2000), false);
  assert.equal(events.length, 1);
  assert.equal(events[0].device_id, 'dev-a');
  assert.equal(events[0].state, 'firing');
  const row = active.get('dev-a:high_latency');
  assert.equal(row?.fired_ts, 1000);
  assert.equal(row?.fired_id, events[0].id);
  assert.equal(row?.device_id, 'dev-a');
});

test('resolve writes one recovery row with the duration, then is a no-op', () => {
  const { lc, events, notified, active } = setup();
  lc.raiseAlert('high_latency', 'warning', { ms: 250 }, 1000);
  assert.equal(lc.resolveAlert('high_latency', 4000), true);
  assert.equal(lc.resolveAlert('high_latency', 5000), false);
  assert.equal(active.size, 0);
  assert.equal(events.length, 2);
  assert.equal(events[1].state, 'resolved');
  assert.equal(events[1].resolved_ts, 4000);
  assert.equal(events[1].severity, 'warning');
  assert.equal(events[1].device_id, 'dev-a');
  assert.deepEqual(payloadOf(events[1]), {
    resolved: true,
    firedTs: 1000,
    durationMs: 3000,
    fired: { ms: 250 },
  });
  assert.equal(notified.length, 2); // the fire and the recovery are both pushed
});

test('the same type on another device is a separate alert', () => {
  const { lc, ctx, active } = setup();
  lc.raiseAlert('link_failure', 'critical', null, 1000);
  ctx.device = 'dev-b';
  assert.equal(lc.raiseAlert('link_failure', 'critical', null, 2000), true);
  assert.deepEqual([...active.keys()].sort(), ['dev-a:link_failure', 'dev-b:link_failure']);
  // Resolving on dev-b leaves dev-a's alert alone.
  assert.equal(lc.resolveAlert('link_failure', 3000), true);
  assert.deepEqual([...active.keys()], ['dev-a:link_failure']);
});

test('closeDeviceAlerts closes a device silently and leaves others alone', () => {
  const { lc, ctx, events, notified, active } = setup();
  lc.raiseAlert('high_latency', 'warning', null, 1000);
  lc.raiseAlert('thermalThrottle', 'critical', null, 1500);
  ctx.device = 'dev-b';
  lc.raiseAlert('high_latency', 'warning', null, 2000);
  const pushedBefore = notified.length;

  assert.equal(lc.closeDeviceAlerts('dev-a', 'device_deactivated', 9000), 2);
  assert.deepEqual([...active.keys()], ['dev-b:high_latency']);
  assert.equal(notified.length, pushedBefore); // closing is not a recovery: nothing pushed

  const closed = events.filter((e) => e.state === 'resolved');
  assert.equal(closed.length, 2);
  for (const e of closed) {
    assert.equal(e.device_id, 'dev-a');
    assert.equal(e.resolved_ts, 9000);
    assert.equal(payloadOf(e).closedBy, 'device_deactivated');
  }
  assert.equal(lc.closeDeviceAlerts('dev-a', 'device_deactivated'), 0);
});

test('reconcile closes other devices and reports what is still active here', () => {
  const { lc, ctx, notified, active } = setup();
  lc.raiseAlert('high_latency', 'warning', null, 1000);
  ctx.device = 'dev-b';
  lc.raiseAlert('link_failure', 'critical', null, 2000);
  lc.raiseAlert('motorsStow', 'warning', null, 2500);
  const pushedBefore = notified.length;

  assert.deepEqual(lc.reconcileDeviceAlerts('dev-b', 5000).sort(), ['link_failure', 'motorsStow']);
  assert.deepEqual([...active.keys()].sort(), ['dev-b:link_failure', 'dev-b:motorsStow']);
  assert.equal(notified.length, pushedBefore);
});

test('server-scoped alerts survive a device switch, deactivation and reconcile', () => {
  const { store, lc, notified, active } = setup();
  const server = createAlertLifecycle(store, () => SERVER_SCOPE);
  lc.raiseAlert('link_failure', 'critical', null, 1000);
  assert.equal(server.raiseAlert('dns_failure', 'warning', { probes: [] }, 2000), true);
  assert.equal(server.raiseAlert('dns_failure', 'warning', null, 2500), false);
  const pushed = notified.length;

  assert.equal(lc.closeDeviceAlerts('dev-a', 'device_deactivated', 3000), 1);
  assert.deepEqual(lc.reconcileDeviceAlerts('dev-b', 4000), []);
  assert.deepEqual([...active.keys()], ['@server:dns_failure']);
  assert.equal(notified.length, pushed); // nothing closed, nothing announced

  // A device's own alert of the same type name would be a separate row.
  assert.equal(lc.raiseAlert('dns_failure', 'warning', null, 4500), true);
  assert.equal(server.resolveAlert('dns_failure', 5000), true);
  assert.deepEqual([...active.keys()], ['dev-a:dns_failure']);
});

test('reconcile adopts rows written before device scoping', () => {
  const { lc, store, active } = setup();
  store.upsertActiveAlert({
    dedup_key: 'thermalThrottle',
    type: 'thermalThrottle',
    severity: 'critical',
    fired_ts: 500,
    fired_id: 42,
    payload_json: null,
  });
  assert.deepEqual(lc.reconcileDeviceAlerts('dev-a'), ['thermalThrottle']);
  const row = active.get('dev-a:thermalThrottle');
  assert.equal(row?.device_id, 'dev-a');
  assert.equal(row?.fired_ts, 500);
  // The adopted alert dedups and resolves like any other.
  assert.equal(lc.raiseAlert('thermalThrottle', 'critical'), false);
  assert.equal(lc.resolveAlert('thermalThrottle', 900), true);
  assert.equal(active.size, 0);
});

test('an unadopted legacy row still dedups and resolves for the current device', () => {
  const { lc, store, active } = setup();
  store.upsertActiveAlert({
    dedup_key: 'link_failure',
    type: 'link_failure',
    severity: 'critical',
    fired_ts: 500,
    payload_json: null,
  });
  assert.equal(lc.raiseAlert('link_failure', 'critical', null, 600), false);
  assert.equal(lc.resolveAlert('link_failure', 700), true);
  assert.equal(active.size, 0);
});

test('resolveAlertOfType retires a type on every device', () => {
  const { lc, ctx, active } = setup();
  lc.raiseAlert('heartbeat_ping', 'critical', null, 1000);
  ctx.device = 'dev-b';
  lc.raiseAlert('heartbeat_ping', 'critical', null, 2000);
  lc.raiseAlert('high_latency', 'warning', null, 2000);
  assert.equal(lc.resolveAlertOfType('heartbeat_ping', 3000), 2);
  assert.deepEqual([...active.keys()], ['dev-b:high_latency']);
});

test('with no device the alert is keyed by its bare type', () => {
  const { lc, events, active } = setup(null);
  lc.raiseAlert('link_failure', 'critical', null, 1000);
  assert.deepEqual([...active.keys()], ['link_failure']);
  assert.equal(events[0].device_id, null);
  assert.equal(lc.resolveAlert('link_failure', 2000), true);
});

test('lifecycle rows fold into occurrences: active, recovered and closed', () => {
  const { lc, store, events } = setup();
  lc.raiseAlert('high_latency', 'warning', null, 1000);
  lc.resolveAlert('high_latency', 4000);
  lc.raiseAlert('motorsStow', 'warning', null, 5000);
  lc.raiseAlert('link_failure', 'critical', null, 6000);
  lc.closeDeviceAlerts('dev-a', 'device_deactivated', 8000);
  lc.raiseAlert('dish_offline', 'critical', null, 9000);

  const list = buildOccurrences(events, store.listActiveAlerts());
  assert.deepEqual(
    list.map((o) => [o.type, o.status, o.durationMs]),
    [
      ['dish_offline', 'active', null],
      ['link_failure', 'resolved', 2000],
      ['motorsStow', 'resolved', 3000],
      ['high_latency', 'resolved', 3000],
    ],
  );
});
