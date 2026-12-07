// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyAlert } from '../alerts/classify.js';
import { isLanHost } from '../alerts/target-scope.js';
import {
  DNS_FAILURE_TYPE,
  FAILURE_CONFIRM_COUNT,
  INTERNET_UNREACHABLE_TYPE,
  LAN_UNREACHABLE_TYPE,
  PROBE_ALERT_TYPES,
  PROBE_SOURCE_TYPE,
  evaluateProbeAlerts,
  internetDown,
} from './alerts.js';
import { parsePingStats, pingArgs } from './ping-parse.js';
import { classifyDnsError, combineDual, resolveVia } from './run.js';
import { ProbeScheduler } from './scheduler.js';
import {
  RECOMMENDED_PROBES,
  parseProbeList,
  parseTlsTarget,
  validateProbe,
  type DnsOutcome,
  type ProbeConfig,
  type ProbeResult,
  type ProbeState,
} from './types.js';

// --- validation ---------------------------------------------------------------

const valid = (input: Record<string, unknown>) => {
  const v = validateProbe(input, 'p1');
  assert.equal(v.ok, true, JSON.stringify(v));
  return (v as { probe: ProbeConfig }).probe;
};
const errorOf = (input: Record<string, unknown>) => {
  const v = validateProbe(input, 'p1');
  return v.ok ? null : v.error;
};

test('a valid probe is normalized with defaults and clamped timings', () => {
  assert.deepEqual(valid({ name: ' Public ping ', type: 'ping', target: '1.1.1.1' }), {
    id: 'p1',
    name: 'Public ping',
    type: 'ping',
    target: '1.1.1.1',
    interval: 60,
    timeout: 5,
    enabled: true,
  });
  const p = valid({ name: 'x', type: 'ping', target: 'example.com', interval: 1, timeout: 999 });
  assert.equal(p.interval, 5);
  assert.equal(p.timeout, 30);
  assert.equal(valid({ name: 'x', type: 'ping', target: 'a.b', enabled: false }).enabled, false);
});

test('a ping target can never be read as an option or a shell token', () => {
  for (const target of [
    '-f',
    '-c 100000 1.1.1.1',
    '--help',
    '1.1.1.1; rm -rf /',
    '1.1.1.1 && id',
    '$(id)',
    '`id`',
    'a|b',
    'host name',
    '',
    '999.1.1.1',
    ':::::',
  ]) {
    assert.equal(errorOf({ name: 'x', type: 'ping', target }), 'validation.probeTarget', target);
  }
  for (const target of ['1.1.1.1', 'example.com', 'my-host', '2606:4700:4700::1111', 'nas.local']) {
    assert.equal(errorOf({ name: 'x', type: 'ping', target }), null, target);
  }
});

test('type, name and DNS fields are checked', () => {
  assert.equal(errorOf({ name: 'x', type: 'icmp', target: '1.1.1.1' }), 'validation.probeType');
  assert.equal(errorOf({ name: '  ', type: 'ping', target: '1.1.1.1' }), 'validation.probeName');
  // A DNS probe resolves a name; an IP there is a server typed into the wrong box.
  assert.equal(errorOf({ name: 'x', type: 'dns', target: '8.8.8.8' }), 'validation.probeDnsName');
  assert.equal(
    errorOf({ name: 'x', type: 'dns', target: 'example.com', server: 'dns.google' }),
    'validation.probeDnsServer',
  );
  assert.equal(
    valid({ name: 'x', type: 'dns', target: 'example.com', server: '8.8.8.8' }).server,
    '8.8.8.8',
  );
  // Only real IPv6 addresses: colon-and-hex strings that merely look like one
  // used to pass, then failed at run time as if DNS were broken.
  for (const server of [':::::', '1:2', 'abcd:', '1::2::3', 'fe80::1%eth0', 'ffff:ffff:ffff']) {
    assert.equal(
      errorOf({ name: 'x', type: 'dns_dual', target: 'example.com', server }),
      'validation.probeDnsServer',
      server,
    );
    assert.equal(
      errorOf({ name: 'x', type: 'dns_dual', target: 'example.com', baseline: server }),
      'validation.probeDnsServer',
      server,
    );
  }
  for (const server of ['2606:4700:4700::1111', '::1', '::ffff:1.2.3.4']) {
    assert.equal(valid({ name: 'x', type: 'dns', target: 'example.com', server }).server, server);
  }
  // A DNS target that is an IPv6 address is still caught as an IP.
  assert.equal(errorOf({ name: 'x', type: 'dns', target: '::1' }), 'validation.probeDnsName');
  // The baseline defaults; a ping probe carries no DNS fields even if sent.
  assert.equal(valid({ name: 'x', type: 'dns_dual', target: 'example.com' }).baseline, '1.1.1.1');
  const ping = valid({
    name: 'x',
    type: 'ping',
    target: '1.1.1.1',
    server: '8.8.8.8',
    baseline: '9.9.9.9',
  });
  assert.equal('server' in ping, false);
  assert.equal('baseline' in ping, false);
});

test('TLS targets accept host, host:port and an https URL', () => {
  assert.deepEqual(parseTlsTarget('example.com'), { host: 'example.com', port: 443 });
  assert.deepEqual(parseTlsTarget('example.com:8443'), { host: 'example.com', port: 8443 });
  assert.deepEqual(parseTlsTarget('https://example.com:8443/path?q=1'), {
    host: 'example.com',
    port: 8443,
  });
  assert.deepEqual(parseTlsTarget('https://example.com/'), { host: 'example.com', port: 443 });
  assert.deepEqual(parseTlsTarget('192.168.1.1:8443'), { host: '192.168.1.1', port: 8443 });
  assert.equal(parseTlsTarget('example.com:99999'), null);
  assert.equal(parseTlsTarget('-bad:443'), null);
  assert.equal(parseTlsTarget('a b'), null);
  assert.equal(
    errorOf({ name: 'x', type: 'tls', target: 'exa mple.com' }),
    'validation.probeTarget',
  );
});

test('parseProbeList drops entries that no longer validate', () => {
  const stored = JSON.stringify([
    {
      id: 'a',
      name: 'ok',
      type: 'ping',
      target: '1.1.1.1',
      interval: 30,
      timeout: 3,
      enabled: true,
    },
    { id: 'b', name: 'old loose entry', type: 'ping', target: '1.1.1.1; reboot' },
    { id: 'a', name: 'duplicate id', type: 'ping', target: '8.8.8.8' },
    { name: 'no id', type: 'ping', target: '8.8.8.8' },
    'junk',
  ]);
  assert.deepEqual(
    parseProbeList(stored).map((p) => p.id),
    ['a'],
  );
  assert.deepEqual(parseProbeList('not json'), []);
  assert.deepEqual(parseProbeList(null), []);
  assert.deepEqual(parseProbeList('{"a":1}'), []);
});

// --- ping parsing -------------------------------------------------------------

test('ping output is parsed on Linux, macOS and Windows', () => {
  const linux = `PING 1.1.1.1 (1.1.1.1) 56(84) bytes of data.
64 bytes from 1.1.1.1: icmp_seq=1 ttl=57 time=13.3 ms
--- 1.1.1.1 ping statistics ---
2 packets transmitted, 2 received, 0% packet loss, time 26ms
rtt min/avg/max/mdev = 13.337/15.151/16.965/1.814 ms`;
  assert.deepEqual(parsePingStats(linux), { rttMs: 15.151, lossRatio: 0 });

  const mac = `3 packets transmitted, 2 packets received, 33.3% packet loss
round-trip min/avg/max/stddev = 1.2/2.3/3.4/0.5 ms`;
  const macStats = parsePingStats(mac);
  assert.equal(macStats.rttMs, 2.3);
  assert.ok(Math.abs((macStats.lossRatio ?? 0) - 0.333) < 1e-9);

  const win = `Reply from 1.1.1.1: bytes=32 time=14ms TTL=57
Ping statistics for 1.1.1.1:
    Packets: Sent = 3, Received = 3, Lost = 0 (0% loss),
Approximate round trip times in milli-seconds:
    Minimum = 12ms, Maximum = 16ms, Average = 14ms`;
  assert.deepEqual(parsePingStats(win), { rttMs: 14, lossRatio: 0 });

  // Chinese Windows decoded as mojibake: only the ASCII structure survives.
  const winCn = `���� 1.1.1.1 ���: ��=32 ��=9ms TTL=57
    ���� = 3���� = 3��� = 0 (0% ��)
    �� = 8ms��� = 11ms��� = 9ms`;
  assert.deepEqual(parsePingStats(winCn), { rttMs: 9, lossRatio: 0 });

  const dead = `3 packets transmitted, 0 received, 100% packet loss, time 2031ms`;
  assert.deepEqual(parsePingStats(dead), { rttMs: null, lossRatio: 1 });
  assert.deepEqual(parsePingStats(''), { rttMs: null, lossRatio: null });
});

test('ping argv is per platform and always ends with the target as its own argument', () => {
  assert.deepEqual(pingArgs('1.1.1.1', 3, 5, 'linux'), ['-c', '3', '-W', '5', '1.1.1.1']);
  assert.deepEqual(pingArgs('1.1.1.1', 3, 5, 'darwin'), ['-c', '3', '-W', '5000', '1.1.1.1']);
  assert.deepEqual(pingArgs('1.1.1.1', 3, 5, 'win32'), ['-n', '3', '-w', '5000', '1.1.1.1']);
});

// --- DNS verdicts -------------------------------------------------------------

const okDns = (rttMs: number): DnsOutcome => ({ ok: true, rttMs, resolvedIp: '93.184.216.34' });
const badDns = (error: string): DnsOutcome => ({
  ok: false,
  rttMs: null,
  error,
  failureMode: classifyDnsError(error),
});

test('classifyDnsError separates an unreachable server from a failed resolution', () => {
  for (const code of ['ECONNREFUSED', 'ehostunreach', 'ENETUNREACH']) {
    assert.equal(classifyDnsError(code), 'unreachable', code);
  }
  for (const code of ['ENOTFOUND', 'ESERVFAIL', 'ETIMEOUT', 'ENODATA', undefined, null, '']) {
    assert.equal(classifyDnsError(code), 'resolution', String(code));
  }
  for (const code of ['ERR_INVALID_IP_ADDRESS', 'EBADNAME', 'ebadfamily', 'ENOTINITIALIZED']) {
    assert.equal(classifyDnsError(code), 'config', code);
  }
});

test('an invalid server address is a config failure, not a resolution failure', async () => {
  // setServers throws before any packet is sent; no network needed.
  const r = await resolveVia('example.com', ':::::', 1);
  assert.equal(r.ok, false);
  assert.equal(r.error, 'ERR_INVALID_IP_ADDRESS');
  assert.equal(r.failureMode, 'config');
});

test('combineDual reports a misconfigured probe as such', () => {
  const bad = badDns('ERR_INVALID_IP_ADDRESS');
  const mis = combineDual('p', bad, okDns(20), 1);
  assert.equal(mis.ok, false);
  assert.equal(mis.failureMode, 'config');
  assert.match(mis.detail ?? '', /misconfigured, no query sent/);
  assert.match(combineDual('p', okDns(20), bad, 1).detail ?? '', /baseline misconfigured/);
  assert.match(
    combineDual('p', badDns('ETIMEOUT'), bad, 1).detail ?? '',
    /baseline misconfigured so no comparison/,
  );
});

test('a misconfigured DNS probe raises neither DNS alert', () => {
  const v = evaluateProbeAlerts([dual], [failed(5, badDns('ERR_INVALID_IP_ADDRESS'), okDns(20))]);
  assert.equal(v.dnsFailure, null);
  assert.equal(v.sourceUnavailable, null);
  // A broken baseline is not "both failed": there is nothing to compare with.
  const nb = evaluateProbeAlerts(
    [dual],
    [failed(3, badDns('ETIMEOUT'), badDns('ERR_INVALID_IP_ADDRESS'))],
  );
  assert.equal(
    (nb.dnsFailure?.probes as Array<Record<string, unknown>>)[0].diagnosis,
    'no_baseline',
  );
});

test('combineDual follows the resolver under test and explains the pair', () => {
  const both = combineDual('p', okDns(20), okDns(15), 1);
  assert.deepEqual([both.ok, both.rttMs, both.detail], [true, 20, 'both resolvers ok']);
  assert.match(
    combineDual('p', okDns(400), okDns(20), 1).detail ?? '',
    /slower than baseline \(\+380 ms\)/,
  );

  const resolverDown = combineDual('p', badDns('ETIMEOUT'), okDns(20), 1);
  assert.equal(resolverDown.ok, false);
  assert.equal(resolverDown.failureMode, 'resolution');
  assert.match(resolverDown.detail ?? '', /configured DNS server is the problem/);

  // The baseline failing alone does not fail the probe.
  assert.equal(combineDual('p', okDns(20), badDns('ETIMEOUT'), 1).ok, true);

  const gone = combineDual('p', badDns('ECONNREFUSED'), badDns('ENETUNREACH'), 1);
  assert.equal(gone.failureMode, 'unreachable');
  assert.equal(gone.detail, 'neither DNS server reachable');
  assert.match(
    combineDual('p', badDns('ENOTFOUND'), badDns('ENOTFOUND'), 1).detail ?? '',
    /both resolvers failed/,
  );
});

// --- DNS alerts ---------------------------------------------------------------

const probe = (
  id: string,
  type: ProbeConfig['type'],
  target: string,
  extra: Partial<ProbeConfig> = {},
) =>
  ({
    id,
    name: id,
    type,
    target,
    interval: 60,
    timeout: 5,
    enabled: true,
    ...extra,
  }) as ProbeConfig;

const state = (probeId: string, failures: number, last?: Partial<ProbeResult>): ProbeState => ({
  probeId,
  reachable: failures === 0,
  consecutiveFailures: failures,
  last: { probeId, ok: failures === 0, rttMs: failures === 0 ? 10 : null, ts: 1, ...last },
});

const dual = probe('dns', 'dns_dual', 'example.com', { baseline: '1.1.1.1' });
const failed = (failures: number, user: DnsOutcome, baseline: DnsOutcome) =>
  state('dns', failures, combineDual('dns', user, baseline, 1));

test('dns_failure needs three failures in a row', () => {
  const two = evaluateProbeAlerts(
    [dual],
    [failed(FAILURE_CONFIRM_COUNT - 1, badDns('ETIMEOUT'), okDns(20))],
  );
  assert.equal(two.dnsFailure, null);
  const three = evaluateProbeAlerts(
    [dual],
    [failed(FAILURE_CONFIRM_COUNT, badDns('ETIMEOUT'), okDns(20))],
  );
  assert.deepEqual(three.dnsFailure, {
    probes: [
      {
        probe: 'dns',
        name: 'example.com',
        server: 'system',
        baseline: '1.1.1.1',
        error: 'ETIMEOUT',
        consecutiveFailures: 3,
        diagnosis: 'resolver_down',
        baselineError: undefined,
      },
    ],
  });
  assert.equal(three.sourceUnavailable, null);
});

test('both resolvers failing is diagnosed differently from one', () => {
  const v = evaluateProbeAlerts([dual], [failed(3, badDns('ESERVFAIL'), badDns('ETIMEOUT'))]);
  const entry = (v.dnsFailure?.probes as Array<Record<string, unknown>>)[0];
  assert.equal(entry.diagnosis, 'both_failed');
  assert.equal(entry.baselineError, 'ETIMEOUT');
});

test('an unreachable DNS server raises probe_source_unavailable, not dns_failure', () => {
  const v = evaluateProbeAlerts([dual], [failed(3, badDns('ECONNREFUSED'), okDns(20))]);
  assert.equal(v.dnsFailure, null);
  assert.equal((v.sourceUnavailable?.probes as unknown[]).length, 1);
});

test('dns_failure is withheld when every public ping probe is down', () => {
  const pub = probe('pub', 'ping', '1.1.1.1');
  const pub2 = probe('pub2', 'ping', '8.8.8.8');
  const lan = probe('gw', 'ping', '192.168.1.1');
  const dnsDown = failed(3, badDns('ETIMEOUT'), badDns('ETIMEOUT'));

  const down = evaluateProbeAlerts(
    [dual, pub, pub2, lan],
    [dnsDown, state('pub', 4), state('pub2', 3), state('gw', 0)],
  );
  assert.equal(down.suppressed, true);
  assert.equal(down.dnsFailure, null);

  // One public ping still answering: the internet is up, so DNS is the finding.
  const partial = evaluateProbeAlerts(
    [dual, pub, pub2],
    [dnsDown, state('pub', 4), state('pub2', 0)],
  );
  assert.equal(partial.suppressed, false);
  assert.notEqual(partial.dnsFailure, null);

  // A dead LAN host says nothing about the internet.
  assert.equal(internetDown([lan], new Map([['gw', state('gw', 9)]])), false);
  // No ping probes at all: nothing to suppress on.
  assert.equal(evaluateProbeAlerts([dual], [dnsDown]).suppressed, false);
});

test('only enabled dual probes drive the DNS alerts, and a healthy one clears them', () => {
  const single = probe('dns', 'dns', 'example.com');
  assert.equal(
    evaluateProbeAlerts([single], [state('dns', 5, { error: 'ETIMEOUT' })]).dnsFailure,
    null,
  );
  const off = { ...dual, enabled: false };
  assert.equal(
    evaluateProbeAlerts([off], [failed(5, badDns('ETIMEOUT'), okDns(20))]).dnsFailure,
    null,
  );
  assert.deepEqual(evaluateProbeAlerts([dual], [state('dns', 0)]), {
    dnsFailure: null,
    sourceUnavailable: null,
    internetUnreachable: null,
    lanUnreachable: null,
    suppressed: false,
  });
  assert.deepEqual(evaluateProbeAlerts([dual], []).dnsFailure, null);
});

test('probe_source_unavailable is withheld too when the internet is down', () => {
  const pub = probe('pub', 'ping', '1.1.1.1');
  const noServer = failed(3, badDns('ENETUNREACH'), badDns('ENETUNREACH'));

  const down = evaluateProbeAlerts([dual, pub], [noServer, state('pub', 3)]);
  assert.equal(down.sourceUnavailable, null);
  assert.equal(down.suppressed, true);
  assert.notEqual(down.internetUnreachable, null);

  // Internet up: an unreachable DNS server is a finding of its own.
  const up = evaluateProbeAlerts([dual, pub], [noServer, state('pub', 0)]);
  assert.notEqual(up.sourceUnavailable, null);
  assert.equal(up.suppressed, false);
});

test('internet_unreachable needs every public ping probe confirmed down', () => {
  const pub = probe('pub', 'ping', '1.1.1.1');
  const pub2 = probe('pub2', 'ping', '8.8.8.8');
  const lan = probe('gw', 'ping', '192.168.1.1');

  const down = evaluateProbeAlerts(
    [pub, pub2, lan],
    [state('pub', 3, { error: 'unreachable' }), state('pub2', 5), state('gw', 0)],
  );
  assert.deepEqual(
    (down.internetUnreachable?.probes as Array<{ target: string }>).map((e) => e.target),
    ['1.1.1.1', '8.8.8.8'],
  );
  assert.equal(down.lanUnreachable, null);

  // One target still answering, or one not yet failed three times: not down.
  for (const second of [state('pub2', 0), state('pub2', 2)]) {
    const v = evaluateProbeAlerts([pub, pub2], [state('pub', 9), second]);
    assert.equal(v.internetUnreachable, null);
  }
  // A disabled probe is not evidence either way.
  const off = evaluateProbeAlerts(
    [pub, { ...pub2, enabled: false }],
    [state('pub', 3), state('pub2', 0)],
  );
  assert.notEqual(off.internetUnreachable, null);
  // No public ping probe: the internet is never declared down.
  assert.equal(evaluateProbeAlerts([lan], [state('gw', 9)]).internetUnreachable, null);
  // A probe that has not run yet is not down.
  assert.equal(evaluateProbeAlerts([pub], []).internetUnreachable, null);
});

test('lan_unreachable lists each LAN ping probe that is confirmed down', () => {
  const gw = probe('gw', 'ping', '192.168.1.1');
  const nas = probe('nas', 'ping', 'nas.local');
  const pub = probe('pub', 'ping', '1.1.1.1');

  const v = evaluateProbeAlerts([gw, nas, pub], [state('gw', 3), state('nas', 0), state('pub', 0)]);
  assert.deepEqual(
    (v.lanUnreachable?.probes as Array<{ probe: string }>).map((e) => e.probe),
    ['gw'],
  );
  assert.equal(v.internetUnreachable, null);

  assert.equal(evaluateProbeAlerts([gw], [state('gw', 2)]).lanUnreachable, null);
  // A public target down does not count as a LAN fault.
  assert.equal(evaluateProbeAlerts([pub], [state('pub', 9)]).lanUnreachable, null);
});

test('the recommended probes are valid and include two public ping targets', () => {
  const made = RECOMMENDED_PROBES.map((preset, i) => validateProbe(preset, 'r' + i));
  assert.ok(made.every((v) => v.ok));
  const probes = made.flatMap((v) => (v.ok ? [v.probe] : []));
  assert.equal(probes.filter((p) => p.type === 'ping' && !isLanHost(p.target)).length, 2);
  assert.ok(probes.some((p) => p.type === 'dns_dual'));
});

test('the probe alert types are classified', () => {
  assert.deepEqual(
    [...PROBE_ALERT_TYPES].sort(),
    [DNS_FAILURE_TYPE, INTERNET_UNREACHABLE_TYPE, LAN_UNREACHABLE_TYPE, PROBE_SOURCE_TYPE].sort(),
  );
  for (const type of PROBE_ALERT_TYPES) {
    const meta = classifyAlert(type);
    assert.equal(meta.typeKey, `alm.type.${type}`);
    assert.equal(meta.module, 'internet');
  }
});

// --- scheduler ----------------------------------------------------------------

function harness() {
  const outcome = new Map<string, boolean>();
  const runs: string[] = [];
  const results: Array<{ id: string; ok: boolean; failures: number }> = [];
  let hold: Promise<void> | null = null;
  const s = new ProbeScheduler({
    async run(p) {
      runs.push(p.id);
      if (hold) await hold;
      const ok = outcome.get(p.id) ?? true;
      return { probeId: p.id, ok, rttMs: ok ? 5 : null, ts: Date.now() };
    },
    onResult(result, st) {
      results.push({ id: result.probeId, ok: result.ok, failures: st.consecutiveFailures });
    },
  });
  /** Let pending promise callbacks run (the mocked clock does not do that). */
  const drain = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  return {
    s,
    outcome,
    runs,
    results,
    drain,
    block() {
      let release!: () => void;
      hold = new Promise<void>((r) => (release = r));
      return () => {
        hold = null;
        release();
      };
    },
  };
}

test('enabled probes run at once and then on their own interval', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const h = harness();
  h.s.apply([
    probe('fast', 'ping', '1.1.1.1', { interval: 10 }),
    probe('slow', 'ping', '8.8.8.8', { interval: 30 }),
    probe('off', 'ping', '9.9.9.9', { enabled: false }),
  ]);
  h.s.start();
  await h.drain();
  assert.deepEqual(h.runs, ['fast', 'slow']);
  t.mock.timers.tick(10_000);
  await h.drain();
  t.mock.timers.tick(10_000);
  await h.drain();
  t.mock.timers.tick(10_000);
  await h.drain();
  assert.equal(h.runs.filter((r) => r === 'fast').length, 4);
  assert.equal(h.runs.filter((r) => r === 'slow').length, 2);
  assert.equal(h.runs.includes('off'), false);
  h.s.stop();
  t.mock.timers.tick(60_000);
  await h.drain();
  assert.equal(h.runs.filter((r) => r === 'fast').length, 4); // nothing after stop
});

test('consecutive failures count up and reset on success', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const h = harness();
  h.outcome.set('p', false);
  h.s.apply([probe('p', 'ping', '1.1.1.1', { interval: 10 })]);
  h.s.start();
  await h.drain();
  t.mock.timers.tick(10_000);
  await h.drain();
  t.mock.timers.tick(10_000);
  await h.drain();
  assert.deepEqual(
    h.results.map((r) => r.failures),
    [1, 2, 3],
  );
  assert.equal(h.s.getStates()[0].reachable, false);
  h.outcome.set('p', true);
  t.mock.timers.tick(10_000);
  await h.drain();
  assert.deepEqual(h.s.getStates()[0].consecutiveFailures, 0);
  assert.equal(h.s.getStates()[0].reachable, true);
  h.s.stop();
});

test('a slow probe is not started again while it is still running', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const h = harness();
  const release = h.block();
  h.s.apply([probe('p', 'ping', '1.1.1.1', { interval: 10 })]);
  h.s.start();
  await h.drain();
  t.mock.timers.tick(10_000);
  t.mock.timers.tick(10_000);
  await h.drain();
  assert.equal(h.runs.length, 1);
  release();
  await h.drain();
  t.mock.timers.tick(10_000);
  await h.drain();
  assert.equal(h.runs.length, 2);
  h.s.stop();
});

test('editing a probe drops its state; an unchanged probe keeps it', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const h = harness();
  h.outcome.set('a', false);
  h.outcome.set('b', false);
  const a = probe('a', 'ping', '1.1.1.1', { interval: 10 });
  const b = probe('b', 'ping', '8.8.8.8', { interval: 10 });
  h.s.apply([a, b]);
  h.s.start();
  await h.drain();
  t.mock.timers.tick(10_000);
  await h.drain();
  assert.deepEqual(
    h.s.getStates().map((s) => s.consecutiveFailures),
    [2, 2],
  );

  const release = h.block(); // hold the re-run that apply() starts
  h.s.apply([a, { ...b, target: '9.9.9.9' }]);
  assert.deepEqual(
    h.s.getStates().map((s) => [s.probeId, s.consecutiveFailures, s.last === null]),
    [
      ['a', 2, false],
      ['b', 0, true],
    ],
  );
  release();
  await h.drain();
  h.s.stop();
});

test('a result that arrives after the list changed is discarded', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const h = harness();
  const release = h.block();
  h.s.apply([probe('p', 'ping', '1.1.1.1')]);
  h.s.start();
  await h.drain();
  h.s.apply([]); // probe deleted while its run is in flight
  release();
  await h.drain();
  assert.deepEqual(h.results, []);
  assert.deepEqual(h.s.getStates(), []);
  h.s.stop();
});

test('runNow runs one probe on demand and records it', async () => {
  const h = harness();
  h.outcome.set('p', false);
  h.s.apply([probe('p', 'ping', '1.1.1.1')]);
  const r = await h.s.runNow('p');
  assert.equal(r?.ok, false);
  assert.equal(h.s.getStates()[0].consecutiveFailures, 1);
  assert.equal(await h.s.runNow('missing'), null);
});

test('a run that throws is recorded as a failure, and a throwing handler is contained', async () => {
  const s = new ProbeScheduler({
    async run() {
      throw new Error('spawn ping ENOENT');
    },
    onResult() {
      throw new Error('handler bug');
    },
  });
  s.apply([probe('p', 'ping', '1.1.1.1')]);
  s.start();
  for (let i = 0; i < 5; i++) await Promise.resolve();
  s.stop();
  const st = s.getStates()[0];
  assert.equal(st.reachable, false);
  assert.equal(st.last?.error, 'spawn ping ENOENT');
});
