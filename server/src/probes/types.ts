// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Probe definitions: what a probe is, and the validation that turns untrusted
 * input (a POST/PUT body, or the stored JSON) into one.
 *
 * A probe actively tests one layer of the path, so a fault can be placed:
 *
 *   ping     — is the host reachable at the network layer, and how fast?
 *   dns      — does a name resolve (through the system resolver, or a given server)?
 *   dns_dual — the same name through the resolver in use AND a public baseline,
 *              which separates "my DNS server is broken" from "DNS is broken".
 *   tls      — does a TLS handshake complete with a valid certificate chain?
 *   traceroute — which hops does the path to a host take? Runs the system
 *              traceroute / tracert; slow, so its interval is at least a minute.
 *
 * Validation is strict on purpose: a ping target ends up as an argument to the
 * system `ping` binary. It is passed as argv (no shell), and here it is also
 * limited to hostname / IP characters with no leading dash, so it can never be
 * read as an option.
 */
import net from 'node:net';

export type ProbeType = 'ping' | 'dns' | 'dns_dual' | 'tls' | 'traceroute';
export const PROBE_TYPES: ProbeType[] = ['ping', 'dns', 'dns_dual', 'tls', 'traceroute'];
/** A route trace takes up to a minute and sends probes to every hop: never
 *  run it more often than this (seconds). */
export const MIN_TRACE_INTERVAL_S = 60;

export interface ProbeConfig {
  id: string;
  name: string;
  type: ProbeType;
  /** ping: host or IP. dns: the name to resolve. dns_dual: the name to resolve.
   *  tls: host or host:port. */
  target: string;
  /** dns: resolve through this server instead of the system resolver (IP).
   *  dns_dual: the resolver under test; blank = the system resolver. */
  server?: string;
  /** dns_dual only: the public resolver to compare against (IP). */
  baseline?: string;
  /** Seconds between runs. */
  interval: number;
  /** Seconds before a run is given up. */
  timeout: number;
  enabled: boolean;
}

export const DEFAULT_DNS_BASELINE = '1.1.1.1';
export const MIN_INTERVAL_S = 5;
export const MAX_INTERVAL_S = 86_400;
export const MIN_TIMEOUT_S = 1;
export const MAX_TIMEOUT_S = 30;
export const MAX_PROBES = 50;

/** The starter set offered by "add recommended probes": two public ping
 *  targets (two, so one provider's outage is not read as the internet being
 *  down) and one dual DNS check through the resolver in use. */
export const RECOMMENDED_PROBES: ReadonlyArray<Record<string, unknown>> = [
  { name: 'Cloudflare 1.1.1.1', type: 'ping', target: '1.1.1.1' },
  { name: 'Google 8.8.8.8', type: 'ping', target: '8.8.8.8' },
  { name: 'DNS www.starlink.com', type: 'dns_dual', target: 'www.starlink.com' },
];

const HOST_RE = /^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$/;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
export function isIpv4(v: string): boolean {
  const m = IPV4_RE.exec(v);
  return !!m && m.slice(1).every((o) => Number(o) <= 255);
}

/** A full IPv6 address as node:net parses it. A zone id (fe80::1%eth0) is
 *  refused: it is host-specific and the DNS resolver cannot use it. */
export function isIpv6(v: string): boolean {
  return !v.includes('%') && net.isIPv6(v);
}

export function isIp(v: string): boolean {
  return isIpv4(v) || isIpv6(v);
}

/** A hostname or an IP — nothing that could be an option or a shell token. */
export function isHostOrIp(v: string): boolean {
  if (isIp(v)) return true;
  // Digits and dots only, yet not a valid IPv4 address (999.1.1.1, 1.2.3): a
  // typo, not a hostname.
  if (/^[\d.]+$/.test(v)) return false;
  return HOST_RE.test(v);
}

/** Split a TLS target into host + port. Accepts `host`, `host:port`, and an
 *  https URL (only its host and port are used). */
export function parseTlsTarget(target: string): { host: string; port: number } | null {
  let t = target.trim();
  if (/^https?:\/\//i.test(t)) {
    try {
      const u = new URL(t);
      t = u.port ? `${u.hostname}:${u.port}` : u.hostname;
    } catch {
      return null;
    }
  }
  const m = /^(.+?)(?::(\d{1,5}))?$/.exec(t);
  if (!m) return null;
  const host = m[1];
  const port = m[2] ? Number(m[2]) : 443;
  if (!HOST_RE.test(host) && !isIpv4(host)) return null;
  if (port < 1 || port > 65535) return null;
  return { host, port };
}

const clampInt = (v: unknown, min: number, max: number, fallback: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(Math.trunc(n), max)) : fallback;
};

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export type ProbeValidation = { ok: true; probe: ProbeConfig } | { ok: false; error: string };

/**
 * Validate and normalize one probe. `id` is supplied by the caller (a fresh id
 * on create, the existing one on edit). Errors are i18n keys, like the rest of
 * the settings API.
 */
export function validateProbe(input: Record<string, unknown>, id: string): ProbeValidation {
  const type = input.type as ProbeType;
  if (!PROBE_TYPES.includes(type)) return { ok: false, error: 'validation.probeType' };

  const name = str(input.name).slice(0, 60);
  if (!name) return { ok: false, error: 'validation.probeName' };

  const target = str(input.target);
  if (type === 'tls') {
    if (!parseTlsTarget(target)) return { ok: false, error: 'validation.probeTarget' };
  } else if (!isHostOrIp(target)) {
    return { ok: false, error: 'validation.probeTarget' };
  }

  const probe: ProbeConfig = {
    id,
    name,
    type,
    target,
    interval: clampInt(
      input.interval,
      type === 'traceroute' ? MIN_TRACE_INTERVAL_S : MIN_INTERVAL_S,
      MAX_INTERVAL_S,
      type === 'traceroute' ? 3600 : 60,
    ),
    timeout: clampInt(input.timeout, MIN_TIMEOUT_S, MAX_TIMEOUT_S, 5),
    enabled: input.enabled !== false,
  };

  if (type === 'dns' || type === 'dns_dual') {
    // A DNS probe resolves a name; an IP here is almost certainly a server
    // typed into the wrong field.
    if (isIp(target)) return { ok: false, error: 'validation.probeDnsName' };
    const server = str(input.server);
    if (server) {
      if (!isIp(server)) return { ok: false, error: 'validation.probeDnsServer' };
      probe.server = server;
    }
  }
  if (type === 'dns_dual') {
    const baseline = str(input.baseline) || DEFAULT_DNS_BASELINE;
    if (!isIp(baseline)) return { ok: false, error: 'validation.probeDnsServer' };
    probe.baseline = baseline;
  }
  return { ok: true, probe };
}

/** Read the stored probe list. Entries that no longer validate (hand-edited,
 *  or written by a version with looser rules) are dropped rather than run. */
export function parseProbeList(raw: string | null): ProbeConfig[] {
  let list: unknown;
  try {
    list = JSON.parse(raw || '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const out: ProbeConfig[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (item === null || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = str(rec.id);
    if (!id || seen.has(id)) continue;
    const v = validateProbe(rec, id);
    if (v.ok) {
      out.push(v.probe);
      seen.add(id);
    }
  }
  return out;
}

/** Result of one probe run. */
export interface ProbeResult {
  probeId: string;
  ok: boolean;
  /** Round-trip / resolve / handshake time in ms; null when the probe failed. */
  rttMs: number | null;
  error?: string;
  detail?: string;
  ts: number;
  /** DNS probes: why it failed (see classifyDnsError). */
  failureMode?: DnsFailureMode;
  /** dns_dual: the two resolvers' individual outcomes. */
  dual?: { user: DnsOutcome; baseline: DnsOutcome };
  /** traceroute: number of hops in the traced path. */
  hops?: number;
}

/**
 * Three ways a DNS probe fails, which mean different things:
 *   unreachable — the DNS server could not be reached at all (refused, no
 *                 route). The thing being measured is gone; this says nothing
 *                 about whether names resolve.
 *   resolution  — the server answered, or timed out, without resolving the
 *                 name (NXDOMAIN, SERVFAIL, timeout). The real DNS fault.
 *   config      — the query never left: the probe's own settings are wrong
 *                 (invalid server address, malformed name) or the local
 *                 resolver could not start. Says nothing about DNS health.
 */
export type DnsFailureMode = 'unreachable' | 'resolution' | 'config';

export interface DnsOutcome {
  ok: boolean;
  rttMs: number | null;
  error?: string;
  resolvedIp?: string;
  failureMode?: DnsFailureMode;
}

/** A probe's latest state. */
export interface ProbeState {
  probeId: string;
  last: ProbeResult | null;
  reachable: boolean;
  consecutiveFailures: number;
}
