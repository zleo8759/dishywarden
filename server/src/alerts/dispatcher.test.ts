// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AlertEventRow } from '../db/schema.js';
import type { NotifyChannel } from './notify-config.js';
import { classifyAlert } from './classify.js';
import {
  BACKLOG_SUMMARY_TYPE,
  MAX_AGE_MS,
  MAX_QUEUE_ROWS,
  NotifyDispatcher,
  aggregateByType,
  buildBacklogSummary,
  type NotifyQueueStore,
  type QueuedNotification,
} from './dispatcher.js';
import { channelHost, channelScope, isLanHost } from './target-scope.js';

const hook = (id: string, url: string, enabled = true): NotifyChannel => ({
  id,
  name: id,
  type: 'webhook',
  enabled,
  url,
  method: 'POST',
});
const PUBLIC = hook('pub', 'https://hooks.example.com/x');
const LAN = hook('lan', 'http://192.168.1.20:8123/api/webhook/abc');

const event = (type: string, ts = 1000, severity: AlertEventRow['severity'] = 'warning') =>
  ({ id: ts, ts, type, severity, state: 'firing', payload_json: null }) as AlertEventRow;

function setup(opts: { channels?: NotifyChannel[] } = {}) {
  const rows: QueuedNotification[] = [];
  let nextId = 1;
  const store: NotifyQueueStore = {
    enqueue: (row) => void rows.push({ id: nextId++, ...row }),
    pending: () => [...rows].sort((a, b) => a.queued_at - b.queued_at || a.id - b.id),
    remove: (ids) => {
      for (const id of ids) {
        const i = rows.findIndex((r) => r.id === id);
        if (i >= 0) rows.splice(i, 1);
      }
    },
    count: () => rows.length,
  };
  const ctx = {
    now: 10_000,
    online: true,
    /** Channel ids whose sends fail. */
    failing: new Set<string>(),
    probes: 0,
    sendCalls: 0,
    sent: [] as Array<{ channel: string; event: AlertEventRow }>,
    channels: opts.channels ?? [PUBLIC, LAN],
  };
  const d = new NotifyDispatcher({
    store,
    now: () => ctx.now,
    channels: () => ctx.channels,
    probe: async () => {
      ctx.probes++;
      return ctx.online;
    },
    send: async (ch, ev) => {
      ctx.sendCalls++;
      // A public target is unreachable while offline; a LAN one is not.
      if ((!ctx.online && channelScope(ch) === 'public') || ctx.failing.has(ch.id)) {
        return { ok: false, error: 'fetch failed' };
      }
      ctx.sent.push({ channel: ch.id, event: ev });
      return { ok: true };
    },
  });
  /** Let the un-awaited probe that follows a failed send settle. */
  const settle = () => new Promise((r) => setImmediate(r));
  return { d, ctx, rows, settle };
}

test('online: every channel is sent to and nothing is queued', async () => {
  const { d, ctx, rows } = setup();
  const out = await d.dispatch([PUBLIC, LAN], event('dns'));
  assert.deepEqual(
    out.map((o) => [o.channelId, o.scope, o.ok, o.queued]),
    [
      ['pub', 'public', true, false],
      ['lan', 'lan', true, false],
    ],
  );
  assert.equal(ctx.sent.length, 2);
  assert.equal(rows.length, 0);
  assert.equal(ctx.probes, 0); // no probing while everything works
});

test('offline: the LAN channel still gets the alert, the public one is queued', async () => {
  const { d, ctx, rows, settle } = setup();
  ctx.online = false;
  const out = await d.dispatch([PUBLIC, LAN], event('link_failure', 1000, 'critical'));
  await settle();
  assert.deepEqual(
    out.map((o) => [o.channelId, o.ok, o.queued]),
    [
      ['pub', false, true],
      ['lan', true, false],
    ],
  );
  assert.deepEqual(
    ctx.sent.map((s) => s.channel),
    ['lan'],
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].channel_id, 'pub');
  assert.equal(rows[0].alert_type, 'link_failure');
  assert.equal(rows[0].severity, 'critical');
  assert.equal(JSON.parse(rows[0].event_json).type, 'link_failure');
  assert.equal(d.internetState(), 'down');
});

test('once the internet is known to be down, public sends are not even attempted', async () => {
  const { d, ctx, rows, settle } = setup();
  ctx.online = false;
  await d.dispatch([PUBLIC], event('dns', 1000));
  await settle();
  const callsBefore = ctx.sendCalls;
  const out = await d.dispatch([PUBLIC], event('high_latency', 2000));
  assert.equal(out[0].queued, true);
  assert.equal(out[0].error, 'internet unreachable');
  assert.equal(ctx.sendCalls, callsBefore); // send() was not called at all
  assert.equal(rows.length, 2);
});

test('a failing LAN channel is reported but not queued', async () => {
  const { d, ctx, rows } = setup();
  ctx.failing.add('lan');
  const out = await d.dispatch([LAN], event('dns'));
  assert.deepEqual([out[0].ok, out[0].queued, out[0].error], [false, false, 'fetch failed']);
  assert.equal(rows.length, 0);
});

test('a send that throws is contained and queued', async () => {
  const rows: QueuedNotification[] = [];
  const d = new NotifyDispatcher({
    store: {
      enqueue: (r) => void rows.push({ id: 1, ...r }),
      pending: () => rows,
      remove: () => {},
      count: () => rows.length,
    },
    probe: async () => true,
    channels: () => [PUBLIC],
    send: async () => {
      throw new Error('boom');
    },
  });
  const out = await d.dispatch([PUBLIC], event('dns'));
  assert.deepEqual([out[0].ok, out[0].queued, out[0].error], [false, true, 'boom']);
  assert.equal(rows.length, 1);
});

test('flush does nothing while the internet is still down', async () => {
  const { d, ctx, rows, settle } = setup();
  ctx.online = false;
  await d.dispatch([PUBLIC], event('dns'));
  await settle();
  assert.equal(await d.flush(), 0);
  assert.equal(rows.length, 1);
  assert.equal(ctx.sent.length, 0);
});

test('on recovery a single queued alert is delivered as itself', async () => {
  const { d, ctx, rows, settle } = setup();
  ctx.online = false;
  await d.dispatch([PUBLIC], event('link_failure', 1234, 'critical'));
  await settle();
  ctx.online = true;
  ctx.now += 120_000;
  assert.equal(await d.flush(), 1);
  assert.equal(rows.length, 0);
  assert.equal(ctx.sent.length, 1);
  assert.equal(ctx.sent[0].event.type, 'link_failure');
  assert.equal(ctx.sent[0].event.ts, 1234);
  assert.equal(d.internetState(), 'up');
});

test('on recovery several queued alerts become one summary per channel', async () => {
  const other = hook('pub2', 'https://other.example.net/y');
  const { d, ctx, rows, settle } = setup({ channels: [PUBLIC, other, LAN] });
  ctx.online = false;
  await d.dispatch([PUBLIC, other], event('currentlyObstructed', 1000));
  await settle();
  ctx.now = 20_000;
  await d.dispatch([PUBLIC], event('high_packet_loss', 2000, 'critical'));
  ctx.now = 30_000;
  await d.dispatch([PUBLIC], event('currentlyObstructed', 3000));
  assert.equal(rows.length, 4);

  ctx.online = true;
  ctx.now = 600_000;
  assert.equal(await d.flush(), 4);
  assert.equal(rows.length, 0);
  assert.equal(ctx.sent.length, 2); // one message per channel, not four

  const summary = ctx.sent.find((s) => s.channel === 'pub')!.event;
  assert.equal(summary.type, BACKLOG_SUMMARY_TYPE);
  assert.equal(summary.severity, 'critical'); // the highest in the backlog
  assert.equal(summary.ts, 600_000);
  assert.deepEqual(JSON.parse(summary.payload_json!), {
    queuedCount: 3,
    from: 10_000,
    to: 30_000,
    groups: [
      { type: 'currentlyObstructed', count: 2 },
      { type: 'high_packet_loss', count: 1 },
    ],
  });
  // The other channel had one alert waiting, so it gets that alert itself.
  assert.equal(ctx.sent.find((s) => s.channel === 'pub2')!.event.type, 'currentlyObstructed');
});

test('a channel that still fails keeps its rows and is retried with a growing pause', async () => {
  const { d, ctx, rows } = setup();
  ctx.failing.add('pub');
  await d.dispatch([PUBLIC], event('dns'));
  assert.equal(rows.length, 1);

  ctx.now = 100_000;
  assert.equal(await d.flush(), 0); // attempt 1 fails
  const probesAfterFirst = ctx.probes;
  ctx.now = 130_000;
  assert.equal(await d.flush(), 0); // inside the 60 s pause: no attempt at all
  assert.equal(ctx.probes, probesAfterFirst);
  ctx.now = 161_000;
  assert.equal(await d.flush(), 0); // attempt 2 fails -> pause doubles to 120 s
  ctx.now = 250_000;
  assert.equal(await d.flush(), 0); // still pausing
  assert.equal(rows.length, 1);

  ctx.failing.clear();
  ctx.now = 290_000;
  assert.equal(await d.flush(), 1);
  assert.equal(rows.length, 0);
});

test('rows for a channel that was removed, disabled or moved to the LAN are dropped', async () => {
  const { d, ctx, rows } = setup();
  ctx.failing.add('pub');
  await d.dispatch([PUBLIC], event('dns'));
  assert.equal(rows.length, 1);
  ctx.channels = [hook('pub', PUBLIC.type === 'webhook' ? PUBLIC.url : '', false), LAN];
  ctx.now += 120_000;
  assert.equal(await d.flush(), 0);
  assert.equal(rows.length, 0);
  assert.equal(ctx.sent.length, 0);
});

test('alerts older than a day are dropped, not delivered', async () => {
  const { d, ctx, rows, settle } = setup();
  ctx.online = false;
  await d.dispatch([PUBLIC], event('dns', 1000));
  await settle();
  ctx.now += MAX_AGE_MS - 1000;
  await d.dispatch([PUBLIC], event('high_latency', 2000));
  ctx.online = true;
  ctx.now += 2000; // the first is now past a day, the second is fresh
  assert.equal(await d.flush(), 1);
  assert.equal(ctx.sent.length, 1);
  assert.equal(ctx.sent[0].event.type, 'high_latency');
  assert.equal(rows.length, 0);
});

test('the queue is capped: the oldest rows go first', async () => {
  const { d, ctx, rows, settle } = setup();
  ctx.online = false;
  await d.dispatch([PUBLIC], event('first', 1));
  await settle();
  for (let i = 0; i < MAX_QUEUE_ROWS; i++) {
    ctx.now += 1;
    await d.dispatch([PUBLIC], event('later', 2 + i));
  }
  assert.equal(rows.length, MAX_QUEUE_ROWS + 1);
  await d.flush(); // still offline: prunes, delivers nothing
  assert.equal(rows.length, MAX_QUEUE_ROWS);
  assert.equal(
    rows.some((r) => r.alert_type === 'first'),
    false,
  );
});

test('an empty queue resets what is believed about the internet', async () => {
  const { d, ctx, settle } = setup();
  ctx.online = false;
  await d.dispatch([PUBLIC], event('dns'));
  await settle();
  assert.equal(d.internetState(), 'down');
  ctx.online = true;
  ctx.now += 120_000;
  await d.flush();
  await d.flush(); // queue now empty
  assert.equal(d.internetState(), 'unknown');
  assert.equal(d.pendingCount(), 0);
});

test('concurrent flushes do not deliver twice', async () => {
  const { d, ctx, settle } = setup();
  ctx.online = false;
  await d.dispatch([PUBLIC], event('dns'));
  await settle();
  ctx.online = true;
  ctx.now += 120_000;
  const [a, b] = await Promise.all([d.flush(), d.flush()]);
  assert.equal(a + b, 1);
  assert.equal(ctx.sent.length, 1);
});

test('aggregateByType orders by count, then name', () => {
  assert.deepEqual(
    aggregateByType([
      { alert_type: 'b' },
      { alert_type: 'a' },
      { alert_type: 'c' },
      { alert_type: 'c' },
    ]),
    [
      { type: 'c', count: 2 },
      { type: 'a', count: 1 },
      { type: 'b', count: 1 },
    ],
  );
});

test('the backlog summary type is classified and is never shown as active', () => {
  const meta = classifyAlert(BACKLOG_SUMMARY_TYPE);
  assert.equal(meta.typeKey, 'alm.type.notify_backlog');
  assert.equal(meta.pointInTime, true);
  const s = buildBacklogSummary(
    [
      {
        id: 1,
        channel_id: 'pub',
        alert_type: 'dns',
        severity: 'info',
        event_json: '{}',
        queued_at: 5,
        reason: null,
      },
    ],
    99,
  );
  assert.equal(s.severity, 'info');
  assert.equal(s.id, undefined); // not an alert_event row
});

test('isLanHost recognises local addresses and names', () => {
  for (const h of [
    '192.168.1.10',
    '10.0.0.5',
    '172.16.0.1',
    '172.31.255.1',
    '127.0.0.1',
    '169.254.1.1',
    'localhost',
    'homeassistant',
    'nas.local',
    'ha.lan',
    'printer.home.arpa',
    '::1',
    '[::1]',
    'fd12:3456::1',
    'fe80::1',
  ]) {
    assert.equal(isLanHost(h), true, h);
  }
  for (const h of [
    '',
    '8.8.8.8',
    '172.32.0.1',
    '172.15.0.1',
    '100.64.0.1',
    'hooks.example.com',
    'api.telegram.org',
    '2606:4700:4700::1111',
  ]) {
    assert.equal(isLanHost(h), false, h);
  }
});

test('channelScope reads the webhook host or the SMTP server', () => {
  assert.equal(channelScope(LAN), 'lan');
  assert.equal(channelScope(PUBLIC), 'public');
  assert.equal(channelHost(hook('x', 'http://[fd00::5]:8080/h')), '[fd00::5]');
  assert.equal(channelScope(hook('x', 'http://[fd00::5]:8080/h')), 'lan');
  assert.equal(channelScope(hook('x', 'not a url')), 'public'); // unusable: let the queue catch it
  const mail = (smtpHost: string): NotifyChannel => ({
    id: 'm',
    name: 'm',
    type: 'email',
    enabled: true,
    smtpHost,
    smtpPort: 25,
    secure: false,
    from: 'a@b.co',
    to: 'c@d.co',
  });
  assert.equal(channelScope(mail('mailrelay')), 'lan');
  assert.equal(channelScope(mail('smtp.gmail.com')), 'public');
});
