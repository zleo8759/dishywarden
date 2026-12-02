// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { execFile } from 'node:child_process';
import { reverse as dnsReverse } from 'node:dns';
import { insertTracerouteRun, latestTracerouteRun } from '../db/dao.js';
import { broadcast } from '../realtime/ws.js';

/**
 * Traceroute (traceroute / tracert) module. It has two jobs:
 *   1) runTraceroute() — run one system trace and parse it into a hop list. Both
 *      the manual GET /api/tools/traceroute endpoint and the timer below call it,
 *      so there is only one copy of the logic.
 *   2) Timer — when traceroute_enabled=true and an interval is configured, trace
 *      automatically on that interval and cache the latest result in status for
 *      GET /api/config/traceroute (the diagnostics page shows the latest path
 *      without a button click). Off by default; when off the timer idles.
 *
 * Config is re-read every tick, so PUT /api/config/traceroute takes effect without
 * a restart. Tracing is slow (seconds per hop), so the timer ticks at a fixed 10 s
 * and checks traceroute_interval to decide whether a run is due, avoiding wasted
 * CPU on long intervals.
 */

export interface TraceHop {
  hop: number;
  ip?: string;
  hostname?: string;
  rttMs?: number;
}

/** Trace result cache, shared by manual and timed runs: repeating the same target
 *  within 5 minutes hits the cache. */
const traceCache = new Map<string, { ts: number; hops: TraceHop[] }>();
const CACHE_TTL_MS = 5 * 60_000;

/** Latest result, echoed by GET /api/config/traceroute. */
export interface TracerouteStatus {
  ts: number;
  target: string;
  hops: TraceHop[];
}
let lastStatus: TracerouteStatus | null = null;
export function getTracerouteStatus(): TracerouteStatus | null {
  return lastStatus;
}

export const DEFAULT_TRACE_TARGET = '1.1.1.1';

/** Keep only hostname/IP characters and strip leading dashes so the value can't be
 *  parsed as a command option. The command goes to execFile as argv (no shell), so
 *  this is an extra line of defence. */
export function sanitizeTraceTarget(raw: string | null | undefined): string {
  const t = (raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9.\-:]/g, '')
    .replace(/^-+/, '');
  return t || DEFAULT_TRACE_TARGET;
}

/**
 * Run one trace. maxHops is clamped to 1..30. The result is cached and updates
 * lastStatus. Never throws — returns an empty hop list on failure.
 */
export function runTraceroute(rawTarget: string, maxHopsRaw = 15): Promise<TraceHop[]> {
  const target = sanitizeTraceTarget(rawTarget);
  const maxHops = Math.max(1, Math.min(Number(maxHopsRaw) || 15, 30));

  const ck = target + '|' + maxHops;
  const cached = traceCache.get(ck);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return Promise.resolve(cached.hops);
  }

  // tracert on Windows, traceroute everywhere else.
  const isWin = process.platform === 'win32';
  // argv form, no shell; stderr isn't parsed, so no redirect is needed.
  const [bin, args]: [string, string[]] = isWin
    ? ['tracert', ['-d', '-h', String(maxHops), '-w', '3000', target]]
    : ['traceroute', ['-n', '-m', String(maxHops), '-w', '3', target]];

  return new Promise((resolve) => {
    execFile(bin, args, { timeout: maxHops * 5000 + 5000, windowsHide: true }, (_err, stdout) => {
      const hops = parseTrace(stdout || '');
      // Trace in numeric mode, then fill in reverse DNS (PTR) names in parallel; failures don't affect the result.
      void annotateHostnames(hops).then(() => {
        traceCache.set(ck, { ts: Date.now(), hops });
        lastStatus = { ts: Date.now(), target, hops };
        resolve(hops);
      });
    });
  });
}

/** Average a set of RTTs (ms). Returns undefined for an empty array. */
function avgRtt(rtts: number[]): number | undefined {
  return rtts.length > 0 ? rtts.reduce((a, b) => a + b, 0) / rtts.length : undefined;
}

/** Reverse DNS (PTR) lookup for one IP. Never throws: failure, timeout or no record
 *  all return undefined. The trace itself runs in numeric mode (-d/-n) and lookups
 *  happen afterwards, which keeps the output format stable to parse and fills in
 *  hostnames in parallel once the path is known, without slowing the trace. */
const PTR_TIMEOUT_MS = 2000;
function resolvePtr(ip: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: string | undefined) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    const timer = setTimeout(() => finish(undefined), PTR_TIMEOUT_MS);
    try {
      dnsReverse(ip, (err, names) => {
        clearTimeout(timer);
        finish(!err && names && names.length ? names[0] : undefined);
      });
    } catch {
      clearTimeout(timer);
      finish(undefined);
    }
  });
}

/** Fill in hostname (reverse DNS) for a set of hops in parallel. Each IP is resolved
 *  once; timed-out rows (no IP) are skipped. Mutates and returns the same array. */
async function annotateHostnames(hops: TraceHop[]): Promise<TraceHop[]> {
  const uniqueIps = [...new Set(hops.map((h) => h.ip).filter((ip): ip is string => !!ip))];
  const ptr = new Map<string, string | undefined>();
  await Promise.all(uniqueIps.map(async (ip) => ptr.set(ip, await resolvePtr(ip))));
  for (const h of hops) {
    if (h.ip) {
      const name = ptr.get(h.ip);
      // A PTR equal to the IP (some resolvers echo the IP when there's no record) counts as no hostname.
      if (name && name !== h.ip) h.hostname = name;
    }
  }
  return hops;
}

/**
 * Parse tracert / traceroute output into a hop list. The two platforms order their
 * columns **differently**, so they must be parsed separately:
 *
 *   Windows tracert -d: the IP is at the **end of the line**, after three RTT columns
 *     "  1     2 ms     1 ms     1 ms  192.168.1.1"
 *     "  2     *        *        *     Request timed out."   <- timeout row, no IP
 *   Unix traceroute -n: the IP follows the hop number, then the RTTs
 *     " 1  192.168.1.1  1.234 ms  1.567 ms  1.890 ms"
 *     " 2  * * *"                                            <- timeout row, no IP
 *
 * A single regex used to cover both, and on Windows it took the first RTT number as
 * the IP (the IP column showed a latency).
 */
function parseTrace(stdout: string): TraceHop[] {
  return process.platform === 'win32' ? parseWinTrace(stdout) : parseUnixTrace(stdout);
}

/** Windows tracert -d: hop number first, three RTT columns, IP last. */
function parseWinTrace(stdout: string): TraceHop[] {
  const hops: TraceHop[] = [];
  if (!stdout) return hops;
  for (const line of stdout.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(.*\S)\s*$/);
    if (!m) continue; // skip headers, "Tracing route", "Trace complete." and other non-hop lines
    const hop = parseInt(m[1], 10);
    const rest = m[2];
    // RTT columns look like "2 ms" / "<1 ms"; timeouts are "*". Average all ms values.
    const times = rest.match(/[<]?\d+\s*ms/g);
    const rtts = times ? times.map((t) => parseFloat(t.replace('<', ''))) : [];
    // IP is last: -d disables reverse lookup, so the final token is an IPv4/IPv6 address or the timeout message.
    const tail = rest.trim().split(/\s+/).pop() || '';
    const ip = /^[0-9a-fA-F:.]+$/.test(tail) && /[.:]/.test(tail) ? tail : undefined;
    hops.push({ hop, ip, rttMs: avgRtt(rtts) });
  }
  return hops;
}

/** Unix traceroute -n: hop number, IP, then each RTT in order. */
function parseUnixTrace(stdout: string): TraceHop[] {
  const hops: TraceHop[] = [];
  if (!stdout) return hops;
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = trimmed.match(/^(\d+)\s+(\S+)\s*(.*)$/);
    if (!m) continue;
    const hop = parseInt(m[1], 10);
    const ip = m[2] === '*' ? undefined : m[2];
    const times = m[3].match(/([\d.]+)\s*ms/g);
    const rtts = times ? times.map((t) => parseFloat(t)) : [];
    hops.push({ hop, ip, rttMs: avgRtt(rtts) });
  }
  return hops;
}

/* ---- scheduled runner ---- */

/**
 * Trace the route to `rawTarget` and record the run: one row (the whole hop
 * list) so the diagnostics page can read the latest path even after a restart,
 * and a WS frame so an open diagnostics page refreshes at once. An empty result
 * is stored too — "ran but got no path" — so an older success is not echoed
 * back misleadingly. This is what a `traceroute` probe runs (probes/run.ts).
 */
export async function traceAndRecord(rawTarget: string): Promise<TraceHop[]> {
  const target = sanitizeTraceTarget(rawTarget);
  const hops = await runTraceroute(target, 15);
  const ts = Date.now();
  try {
    insertTracerouteRun(ts, target, JSON.stringify(hops));
  } catch {
    /* a failed insert must not break the probe */
  }
  broadcast({ type: 'event', data: { kind: 'traceroute', ts, target, hops } });
  return hops;
}

/** Latest trace result: the in-memory cache first (this process just ran one), else
 *  the newest database row (memory is empty after a restart but history remains).
 *  The diagnostics page uses it to fill the card on entry. */
export function getLastTraceroute(): TracerouteStatus | null {
  if (lastStatus) return lastStatus;
  const row = latestTracerouteRun();
  if (!row) return null;
  let hops: TraceHop[] = [];
  try {
    const parsed = JSON.parse(row.hops_json);
    if (Array.isArray(parsed)) hops = parsed;
  } catch {
    /* treat corrupt JSON as an empty result */
  }
  return { ts: row.ts, target: row.target, hops };
}
