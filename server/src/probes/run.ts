// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Running one probe. Each function resolves to a ProbeResult and never throws.
 *
 * ping uses the system `ping` binary: Node has no ICMP without a raw socket,
 * which needs root. It is run with execFile (argv, no shell). ICMP is often
 * filtered, so a host that does not answer ping is tried over TCP before it is
 * called unreachable.
 *
 * Adapted from DishyWarden (MIT), src/core/probeRunner.ts.
 */
import { execFile } from 'node:child_process';
import { promises as dns } from 'node:dns';
import net from 'node:net';
import tls from 'node:tls';
import { parsePingStats, pingArgs } from './ping-parse.js';
import { traceAndRecord } from '../collector/traceroute.js';
import {
  DEFAULT_DNS_BASELINE,
  parseTlsTarget,
  type DnsFailureMode,
  type DnsOutcome,
  type ProbeConfig,
  type ProbeResult,
} from './types.js';

const PING_COUNT = 3;
/** Ports tried when ICMP gets no answer: any accepted connection proves the
 *  host is up. */
const TCP_FALLBACK_PORTS = [443, 80, 22, 53];
/** A user resolver this much slower than the baseline is worth a note (ms). */
const DNS_SLOW_DELTA_MS = 100;

/** Error codes that mean the DNS server itself was never reached. */
const DNS_UNREACHABLE_CODES = new Set([
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EADDRNOTAVAIL',
  'ENETDOWN',
  'EPIPE',
]);

/** Error codes raised before any query is sent: Node rejecting the server
 *  address or an argument, c-ares rejecting the name or failing to start. */
const DNS_CONFIG_CODES = new Set([
  'ERR_INVALID_IP_ADDRESS',
  'ERR_INVALID_ARG_TYPE',
  'ERR_INVALID_ARG_VALUE',
  'EBADNAME',
  'EBADQUERY',
  'EBADSTR',
  'EBADFAMILY',
  'EBADFLAGS',
  'EBADHINTS',
  'ENOTINITIALIZED',
  'EFILE',
  'ELOADIPHLPAPI',
  'EADDRGETNETWORKPARAMS',
]);

/** Unknown or missing codes count as `resolution`: better one DNS alert too
 *  many than a real fault filed under "probe target unavailable". */
export function classifyDnsError(code: string | undefined | null): DnsFailureMode {
  if (!code) return 'resolution';
  const c = String(code).toUpperCase();
  if (DNS_CONFIG_CODES.has(c)) return 'config';
  return DNS_UNREACHABLE_CODES.has(c) ? 'unreachable' : 'resolution';
}

function runPing(target: string, timeoutSec: number): Promise<{ stdout: string; code: number }> {
  return new Promise((resolve) => {
    execFile(
      'ping',
      pingArgs(target, PING_COUNT, timeoutSec),
      { timeout: (timeoutSec * PING_COUNT + 2) * 1000, windowsHide: true },
      (error, stdout) => {
        const raw = (error as { code?: unknown } | null)?.code;
        resolve({
          stdout: String(stdout ?? ''),
          code: typeof raw === 'number' ? raw : error ? 1 : 0,
        });
      },
    );
  });
}

function tcpConnect(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

async function tcpFallback(
  host: string,
  timeoutMs: number,
): Promise<{ port: number; rttMs: number } | null> {
  const perPort = Math.max(500, Math.min(2000, Math.floor(timeoutMs / TCP_FALLBACK_PORTS.length)));
  for (const port of TCP_FALLBACK_PORTS) {
    const started = Date.now();
    if (await tcpConnect(host, port, perPort)) return { port, rttMs: Date.now() - started };
  }
  return null;
}

async function probePing(p: ProbeConfig): Promise<ProbeResult> {
  const { stdout } = await runPing(p.target, p.timeout);
  const { rttMs, lossRatio } = parsePingStats(stdout);
  // Answered: some packets came back (a missing loss figure with an RTT line
  // still means replies were seen).
  if ((lossRatio !== null && lossRatio < 1) || (lossRatio === null && rttMs !== null)) {
    return {
      probeId: p.id,
      ok: true,
      rttMs,
      detail: lossRatio ? `packet loss ${Math.round(lossRatio * 100)}%` : undefined,
      ts: Date.now(),
    };
  }
  const tcp = await tcpFallback(p.target, p.timeout * 1000);
  if (tcp) {
    return {
      probeId: p.id,
      ok: true,
      rttMs: tcp.rttMs,
      detail: `no ICMP reply, TCP :${tcp.port} reachable`,
      ts: Date.now(),
    };
  }
  return {
    probeId: p.id,
    ok: false,
    rttMs: null,
    error: 'unreachable (ICMP and TCP)',
    ts: Date.now(),
  };
}

/** Resolve a name through one server (or the system resolver when null). */
export async function resolveVia(
  name: string,
  server: string | null,
  timeoutSec: number,
): Promise<DnsOutcome> {
  const started = Date.now();
  try {
    const resolver = new dns.Resolver({ timeout: timeoutSec * 1000, tries: 1 });
    if (server) resolver.setServers([server]);
    const addresses = await resolver.resolve4(name);
    return { ok: true, rttMs: Date.now() - started, resolvedIp: addresses[0] };
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    return {
      ok: false,
      rttMs: null,
      error: err?.code || err?.message || 'resolution failed',
      failureMode: classifyDnsError(err?.code),
    };
  }
}

async function probeDns(p: ProbeConfig): Promise<ProbeResult> {
  const r = await resolveVia(p.target, p.server ?? null, p.timeout);
  return {
    probeId: p.id,
    ok: r.ok,
    rttMs: r.rttMs,
    error: r.error,
    detail: r.ok ? `${p.target} -> ${r.resolvedIp}` : undefined,
    failureMode: r.failureMode,
    ts: Date.now(),
  };
}

/** Put the two resolvers' outcomes into one verdict. The probe's own ok /
 *  rtt / error follow the resolver under test; the baseline is the reference. */
export function combineDual(
  probeId: string,
  user: DnsOutcome,
  baseline: DnsOutcome,
  ts: number = Date.now(),
): ProbeResult {
  let detail: string;
  if (user.ok && baseline.ok) {
    const delta = (user.rttMs ?? 0) - (baseline.rttMs ?? 0);
    detail =
      delta > DNS_SLOW_DELTA_MS
        ? `resolver slower than baseline (+${Math.round(delta)} ms)`
        : 'both resolvers ok';
  } else if (user.failureMode === 'config') {
    detail = `probe misconfigured, no query sent (${user.error ?? 'invalid settings'})`;
  } else if (user.ok) {
    detail =
      baseline.failureMode === 'config'
        ? `resolver ok, baseline misconfigured (${baseline.error ?? 'invalid settings'})`
        : 'resolver ok, baseline failed';
  } else if (baseline.failureMode === 'config') {
    detail = `resolver failing, baseline misconfigured so no comparison (${baseline.error ?? 'invalid settings'})`;
  } else if (baseline.ok) {
    detail = 'resolver failing, baseline ok: the configured DNS server is the problem';
  } else if (user.failureMode === 'unreachable' && baseline.failureMode === 'unreachable') {
    detail = 'neither DNS server reachable';
  } else {
    detail = 'both resolvers failed: network fault, or the name does not exist';
  }
  return {
    probeId,
    ok: user.ok,
    rttMs: user.rttMs,
    error: user.error,
    detail,
    failureMode: user.failureMode,
    ts,
    dual: { user, baseline },
  };
}

async function probeDnsDual(p: ProbeConfig): Promise<ProbeResult> {
  const [user, baseline] = await Promise.all([
    resolveVia(p.target, p.server ?? null, p.timeout),
    resolveVia(p.target, p.baseline ?? DEFAULT_DNS_BASELINE, p.timeout),
  ]);
  return combineDual(p.id, user, baseline);
}

function probeTls(p: ProbeConfig): Promise<ProbeResult> {
  const target = parseTlsTarget(p.target);
  if (!target) {
    return Promise.resolve({
      probeId: p.id,
      ok: false,
      rttMs: null,
      error: 'invalid target',
      ts: Date.now(),
    });
  }
  const started = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r: Omit<ProbeResult, 'probeId' | 'ts'>) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ probeId: p.id, ts: Date.now(), ...r });
    };
    const socket = tls.connect(
      {
        host: target.host,
        port: target.port,
        // SNI must be a name; an IP target is checked against the certificate as-is.
        servername: net.isIP(target.host) ? undefined : target.host,
        // A bad certificate must fail the probe — that is what it is for.
        rejectUnauthorized: true,
        timeout: p.timeout * 1000,
      },
      () => {
        const cert = socket.getPeerCertificate();
        const issuer = cert?.issuer?.O || cert?.issuer?.CN || 'unknown';
        finish({ ok: true, rttMs: Date.now() - started, detail: `issuer ${issuer}` });
      },
    );
    socket.on('timeout', () =>
      finish({ ok: false, rttMs: null, error: `TLS handshake timed out (${p.timeout}s)` }),
    );
    socket.on('error', (e: Error & { code?: string }) =>
      finish({ ok: false, rttMs: null, error: e?.code || e?.message || 'TLS handshake failed' }),
    );
  });
}

/**
 * Route trace as a probe. It passes when the trace returns a path; the time
 * reported is the last hop that answered. The hop list itself is stored by
 * traceAndRecord for the diagnostics page's route card — the probe table shows
 * only the hop count. No alert rule reads this type.
 */
async function probeTraceroute(p: ProbeConfig): Promise<ProbeResult> {
  const hops = await traceAndRecord(p.target);
  const answered = hops.filter((h) => typeof h.rttMs === 'number');
  const ok = hops.length > 0;
  return {
    probeId: p.id,
    ok,
    rttMs: answered.length ? (answered[answered.length - 1].rttMs ?? null) : null,
    error: ok ? undefined : 'no route traced',
    detail: ok ? `${hops.length} hops` : undefined,
    hops: hops.length,
    ts: Date.now(),
  };
}

export async function runProbe(p: ProbeConfig): Promise<ProbeResult> {
  try {
    switch (p.type) {
      case 'ping':
        return await probePing(p);
      case 'dns':
        return await probeDns(p);
      case 'dns_dual':
        return await probeDnsDual(p);
      case 'tls':
        return await probeTls(p);
      case 'traceroute':
        return await probeTraceroute(p);
    }
  } catch (e) {
    const err = e as { code?: string; message?: string };
    return {
      probeId: p.id,
      ok: false,
      rttMs: null,
      error: err?.code || err?.message || 'probe error',
      ts: Date.now(),
    };
  }
}
