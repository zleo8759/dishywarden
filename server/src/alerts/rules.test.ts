// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DishStatus } from '../grpc/client.js';
import { classifyAlert } from './classify.js';
import {
  ALERT_RULES,
  DEFAULT_RULE_CONFIG,
  NO_SCHEDULE_RULE,
  checkNoSchedule,
  createRuleEngineState,
  evaluateRules,
  isRuleId,
  listRules,
  parseRuleConfig,
  type RuleConfig,
  type RuleEngineState,
} from './rules.js';

const MIN = 60_000;
const router = [{ name: 'Router-A' }];

/** A healthy, online sample; override what a test is about. */
const sample = (over: Partial<DishStatus> = {}): DishStatus => ({
  ts: 0,
  state: 'ONLINE',
  uptimeS: 86_400,
  downlinkBps: 50e6,
  uplinkBps: 5e6,
  popPingLatencyMs: 30,
  popPingDropRate: 0,
  currentlyObstructed: false,
  fractionObstructed: 0,
  snr: 9,
  temperature: 40,
  alerts: {},
  routers: router,
  ...over,
});

/** Feed samples at the given times; collect every transition. */
function run(
  steps: Array<[number, Partial<DishStatus>]>,
  state: RuleEngineState = createRuleEngineState(),
  config: RuleConfig = DEFAULT_RULE_CONFIG,
) {
  const raised: string[] = [];
  const resolved: string[] = [];
  for (const [t, over] of steps) {
    const out = evaluateRules(sample(over), state, config, t);
    raised.push(...out.raise.map((r) => r.type));
    resolved.push(...out.resolve);
  }
  return { raised, resolved, state };
}

test('a healthy sample raises nothing, however long it lasts', () => {
  const { raised, resolved } = run([
    [0, {}],
    [30_000, {}],
    [10 * MIN, {}],
    [60 * MIN, {}],
  ]);
  assert.deepEqual(raised, []);
  assert.deepEqual(resolved, []);
});

test('a sample with no telemetry at all raises nothing', () => {
  const state = createRuleEngineState();
  for (const t of [0, MIN, 10 * MIN, 30 * MIN]) {
    const out = evaluateRules({ ts: t }, state, DEFAULT_RULE_CONFIG, t);
    assert.deepEqual(out, { raise: [], resolve: [] });
  }
});

test('every rule has classify metadata, and severities match', () => {
  for (const rule of [...ALERT_RULES, NO_SCHEDULE_RULE]) {
    const meta = classifyAlert(rule.id);
    assert.notEqual(meta.typeKey, 'alm.type.unknown', rule.id);
    assert.equal(meta.level, rule.severity, rule.id);
    assert.equal(isRuleId(rule.id), true);
  }
  assert.equal(isRuleId('thermalThrottle'), false);
  assert.equal(new Set(listRules().map((r) => r.id)).size, ALERT_RULES.length + 1);
});

test('a threshold rule fires only after the condition has held for a minute', () => {
  const high = { popPingLatencyMs: 250 };
  const { raised } = run([
    [0, high],
    [30_000, high],
  ]);
  assert.deepEqual(raised, []);

  const held = run([
    [0, high],
    [30_000, high],
    [MIN, high],
    [2 * MIN, high],
  ]);
  assert.deepEqual(held.raised, ['high_latency']); // once, not on every sample
});

test('one good sample in between restarts the hold', () => {
  const high = { popPingLatencyMs: 250 };
  const { raised } = run([
    [0, high],
    [40_000, {}],
    [50_000, high],
    [100_000, high],
  ]);
  assert.deepEqual(raised, []);
});

test('a firing rule resolves only after a minute clear, and a relapse keeps it firing', () => {
  const high = { popPingLatencyMs: 250 };
  const { raised, resolved } = run([
    [0, high],
    [MIN, high], // fires
    [MIN + 20_000, {}], // clear begins
    [MIN + 40_000, high], // relapse: still the same alert
    [3 * MIN, {}], // clear begins again
    [3 * MIN + 30_000, {}],
    [4 * MIN, {}], // clear for a minute -> resolves
  ]);
  assert.deepEqual(raised, ['high_latency']);
  assert.deepEqual(resolved, ['high_latency']);
});

test('raised alerts carry evidence and the rule severity', () => {
  const state = createRuleEngineState();
  const high = sample({ popPingDropRate: 0.4, currentlyObstructed: true });
  evaluateRules(high, state, DEFAULT_RULE_CONFIG, 0);
  const out = evaluateRules(high, state, DEFAULT_RULE_CONFIG, MIN);
  const loss = out.raise.find((r) => r.type === 'high_packet_loss');
  assert.equal(loss?.severity, 'critical');
  assert.deepEqual(loss?.evidence, { popPingDropRate: 0.4, threshold: 0.05, popPingLatencyMs: 30 });
  assert.ok(out.raise.some((r) => r.type === 'currentlyObstructed'));
});

test('thresholds come from the config', () => {
  const config = parseRuleConfig({ thresholds: { highLatencyMs: 300 } });
  const at250 = run(
    [
      [0, { popPingLatencyMs: 250 }],
      [MIN, { popPingLatencyMs: 250 }],
    ],
    createRuleEngineState(),
    config,
  );
  assert.deepEqual(at250.raised, []);
});

test('dish_offline fires for OFFLINE only, not for searching or booting', () => {
  const hold = (state: DishStatus['state']) =>
    run([
      [0, { state, downlinkBps: 0 }],
      [MIN, { state, downlinkBps: 0 }],
    ]).raised;
  assert.deepEqual(hold('OFFLINE'), ['dish_offline']);
  assert.deepEqual(hold('SEARCHING'), []);
  assert.deepEqual(hold('BOOTING'), []);
});

test('temperature, ethernet and service rules read reported values only', () => {
  const twice = (over: Partial<DishStatus>) =>
    run([
      [0, over],
      [MIN, over],
    ]).raised;
  assert.deepEqual(twice({ temperature: 75 }), ['high_temperature']);
  assert.deepEqual(twice({ temperature: undefined, psuTemperature: 85 }), ['high_temperature']);
  assert.deepEqual(twice({ ethSpeedMbps: 100 }), ['slow_ethernet']);
  assert.deepEqual(twice({ ethSpeedMbps: 1000 }), []);
  // The dish's own flag already alerts; the rule stays quiet to avoid a duplicate.
  assert.deepEqual(twice({ ethSpeedMbps: 100, alerts: { slowEthernetSpeeds: true } }), []);
  assert.deepEqual(twice({ classOfService: 'RESTRICTED' }), ['service_restricted']);
  assert.deepEqual(twice({ classOfService: 'SUSPENDED' }), ['account_suspended']);
  assert.deepEqual(twice({ disablementCode: 'NOT_ACTIVATED' }), ['service_not_activated']);
});

test('gnss and alignment need five minutes, and ignore firmware that reports neither', () => {
  const bad = { gpsValid: false, gpsSats: 2, attitudeEstimationState: 'FILTER_RESET' };
  assert.deepEqual(
    run([
      [0, bad],
      [4 * MIN, bad],
    ]).raised,
    [],
  );
  assert.deepEqual(
    run([
      [0, bad],
      [5 * MIN, bad],
    ]).raised.sort(),
    ['alignment_issue', 'gnss_positioning'],
  );
  // gpsValid undefined = no gpsStats reported: never an alert.
  assert.deepEqual(
    run([
      [0, {}],
      [10 * MIN, {}],
    ]).raised,
    [],
  );
  const uncertain = { extra: { alignmentStats: { attitudeUncertaintyDeg: 6 } } };
  assert.deepEqual(
    run([
      [0, uncertain],
      [5 * MIN, uncertain],
    ]).raised,
    ['alignment_issue'],
  );
});

test('low_snr and severe_weather apply to an online link', () => {
  const lowSnr = { snr: 3 };
  assert.deepEqual(
    run([
      [0, lowSnr],
      [MIN, lowSnr],
    ]).raised,
    ['low_snr'],
  );
  assert.deepEqual(
    run([
      [0, { snr: undefined }],
      [MIN, { snr: undefined }],
    ]).raised,
    [],
  );
  const weather = { popPingDropRate: 0.3 };
  assert.deepEqual(
    run([
      [0, weather],
      [MIN, weather],
    ]).raised.sort(),
    ['high_packet_loss', 'severe_weather'],
  );
  // The same loss behind an obstruction is not weather.
  const blocked = { popPingDropRate: 0.3, fractionObstructed: 0.2 };
  assert.deepEqual(
    run([
      [0, blocked],
      [MIN, blocked],
    ]).raised,
    ['high_packet_loss'],
  );
});

test('low_throughput is off by default and skips a limited service', () => {
  const slow = { downlinkBps: 1e6 };
  const steps: Array<[number, Partial<DishStatus>]> = [
    [0, slow],
    [MIN, slow],
  ];
  assert.deepEqual(run(steps).raised, []);

  const on = parseRuleConfig({ enabled: { low_throughput: true } });
  assert.deepEqual(run(steps, createRuleEngineState(), on).raised, ['low_throughput']);

  const restricted = steps.map(
    ([t, o]) => [t, { ...o, classOfService: 'RESTRICTED' }] as [number, Partial<DishStatus>],
  );
  assert.deepEqual(run(restricted, createRuleEngineState(), on).raised, ['service_restricted']);
});

test('disabling a rule resolves it at once and keeps it quiet', () => {
  const high = { popPingLatencyMs: 250 };
  const state = createRuleEngineState();
  run(
    [
      [0, high],
      [MIN, high],
    ],
    state,
  );
  assert.ok(state.firing.has('high_latency'));

  const off = parseRuleConfig({ enabled: { high_latency: false } });
  const after = run(
    [
      [MIN + 1000, high],
      [5 * MIN, high],
    ],
    state,
    off,
  );
  assert.deepEqual(after.resolved, ['high_latency']);
  assert.deepEqual(after.raised, []);
});

test('frequent_searching fires on three flips in ten minutes and clears once settled', () => {
  const off = { state: 'SEARCHING' as const, downlinkBps: 0 };
  const { raised, resolved, state } = run([
    [0, {}],
    [MIN, off], // flip 1
    [2 * MIN, {}], // flip 2
    [3 * MIN, off], // flip 3 -> fires
    [4 * MIN, {}], // flip 4
    [8 * MIN, {}],
    [9 * MIN + 1000, {}], // five minutes since the last flip -> clears
  ]);
  assert.deepEqual(raised, ['frequent_searching']);
  assert.deepEqual(resolved, ['frequent_searching']);
  assert.equal(state.firing.has('frequent_searching'), false);
});

test('frequent_searching also fires when the dish searches for ten minutes straight', () => {
  const off = { state: 'SEARCHING' as const, downlinkBps: 0 };
  const { raised, resolved } = run([
    [0, off],
    [9 * MIN, off],
    [10 * MIN, off], // stuck
    [11 * MIN, {}], // back online
  ]);
  assert.deepEqual(raised, ['frequent_searching']);
  assert.deepEqual(resolved, ['frequent_searching']);
});

test('router_offline needs a router to have been seen first', () => {
  // Bypass mode / firmware that never lists routers: no alert, ever.
  const never = run([
    [0, { routers: undefined }],
    [MIN, { routers: undefined }],
    [5 * MIN, { routers: undefined }],
  ]);
  assert.deepEqual(never.raised, []);

  // Seen, then gone (proto3 drops the empty list) while the link is up.
  const gone = run([
    [0, {}],
    [MIN, { routers: undefined }],
    [2 * MIN, { routers: undefined }],
  ]);
  assert.deepEqual(gone.raised, ['router_offline']);
});

test('router_flapping counts changes in the connected-router count', () => {
  const two = { routers: [...router, { name: 'Router-B' }] };
  const { raised, resolved } = run([
    [0, {}],
    [MIN, two],
    [2 * MIN, {}],
    [3 * MIN, two], // third change -> fires
    [7 * MIN, two],
    [8 * MIN + 1000, two], // quiet for five minutes -> clears
  ]);
  assert.deepEqual(raised, ['router_flapping']);
  assert.deepEqual(resolved, ['router_flapping']);
});

test('dish_reboot fires when uptime goes backwards and clears after five minutes', () => {
  const { raised, resolved } = run([
    [0, { uptimeS: 5000 }],
    [30_000, { uptimeS: 5030 }],
    [MIN, { uptimeS: 90 }], // rebooted
    [3 * MIN, { uptimeS: 210 }],
    [6 * MIN + 1000, { uptimeS: 390 }],
  ]);
  assert.deepEqual(raised, ['dish_reboot']);
  assert.deepEqual(resolved, ['dish_reboot']);
});

test('state seeded from the registry resolves an alert that cleared during a restart', () => {
  const state = createRuleEngineState(['high_latency', 'thermalThrottle', 'link_failure']);
  assert.deepEqual([...state.firing], ['high_latency']); // only rule ids are kept
  const { raised, resolved } = run(
    [
      [0, {}],
      [MIN, {}],
    ],
    state,
  );
  assert.deepEqual(raised, []);
  assert.deepEqual(resolved, ['high_latency']);
});

test('a seeded alert that is still true is not raised a second time', () => {
  const high = { popPingLatencyMs: 250 };
  const { raised, resolved } = run(
    [
      [0, high],
      [MIN, high],
      [5 * MIN, high],
    ],
    createRuleEngineState(['high_latency']),
  );
  assert.deepEqual(raised, []);
  assert.deepEqual(resolved, []);
});

test('parseRuleConfig keeps valid values and falls back on anything else', () => {
  assert.deepEqual(parseRuleConfig(null), DEFAULT_RULE_CONFIG);
  assert.deepEqual(parseRuleConfig('junk'), DEFAULT_RULE_CONFIG);
  const cfg = parseRuleConfig({
    thresholds: { highLatencyMs: 250, highPacketLoss: 7 },
    enabled: { low_throughput: true, high_latency: 'no', not_a_rule: false },
  });
  assert.equal(cfg.thresholds.highLatencyMs, 250);
  assert.equal(cfg.thresholds.highPacketLoss, 0.05); // 7 is out of range
  assert.deepEqual(cfg.enabled, { low_throughput: true });
  assert.equal(
    parseRuleConfig({ thresholds: { highLatencyMs: -1 } }).thresholds.highLatencyMs,
    100,
  );
});

test('checkNoSchedule counts only current NO_SCHEDULE outages', () => {
  const now = 1_000_000_000;
  assert.equal(checkNoSchedule(undefined, now), null);
  assert.equal(
    checkNoSchedule([{ startMs: now - 10 * MIN, durationMs: 5000, cause: 'NO_SCHEDULE' }], now),
    null, // ended long ago; still listed only because history is a sliding window
  );
  assert.equal(
    checkNoSchedule([{ startMs: now - 10_000, durationMs: 5000, cause: 'OBSTRUCTED' }], now),
    null,
  );
  assert.deepEqual(
    checkNoSchedule(
      [
        { startMs: now - 90_000, durationMs: 4000, cause: 'NO_SCHEDULE' },
        { startMs: now - 20_000, durationMs: 60_000, cause: 'no_schedule' }, // still running
        { startMs: now - 30 * MIN, durationMs: 1000, cause: 'NO_SCHEDULE' },
      ],
      now,
    ),
    { outageCount: 2, totalDurationMs: 64_000, latestStartMs: now - 20_000 },
  );
});
