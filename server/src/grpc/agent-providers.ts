// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { withDishState } from '../dish/state.js';
import { deviceRegistry } from '../config/devices.js';
import { withVersionedTtlCache, type VersionedTtlCache } from './ttl-cache.js';
import { PinMismatchError, httpRequest, type HttpResult } from './agent-transport.js';
import { liveStatus } from './agent-live.js';
import { raiseAlert, resolveAlert } from '../alerts/lifecycle.js';
import { broadcast } from '../realtime/ws.js';
import { getActiveDeviceGroupIds, insertMetricRows, latestMetricTs } from '../db/dao.js';
import type { MetricRow } from '../db/schema.js';
import type {
  DishStatusProvider,
  DishHistoryProvider,
  DishStatus,
  ObstructionMap,
  DishHistory,
} from './client.js';

// Agent-method providers. The agent is a remote instance of this same server,
// deployed where it can reach the dish (its own LAN, or via its own ssh/grpc
// config). The main backend proxies the agent's REST API instead of running
// grpcurl itself — so these providers HTTP-fetch the agent's /api/* endpoints,
// which return the exact same shapes (the agent IS this server). TTLs +
// versioned flush match the grpc/ssh providers, so obstruction/history hot-swap
// identically.
//
// Association is BY NAME: the local agent group's `name` must match a remote
// group's name on the agent, and that remote group must use the grpc method
// (see pickRemoteGroup). Before fetching data, the providers ensure that
// remote group is the agent's active group (GET /api/devices, find by name,
// POST .../activate if needed) — a deliberate side effect that switches the
// agent's active group, accepted because the name is the association key. The
// agent access token (when the agent has agent mode on) is sent as the
// x-agent-token header on every call.

/**
 * Connection bits for the agent method: where the other instance is, the local
 * group's id and name (the name is the remote-association key), and the
 * credentials. Either `host` + `port` (LAN, plain HTTP, optional agent token)
 * or `url` + `key` + `pin` (paired through the cloud relay: HTTPS pinned to
 * the site's certificate key, an API key; remote-access design §5.4, §7).
 */
export interface AgentSpec {
  groupId?: string;
  name: string;
  host?: string;
  port?: number;
  token?: string;
  url?: string;
  key?: string;
  pin?: string;
}

/** Where the remote instance is, for messages. */
export function agentTarget(s: AgentSpec): string {
  if (s.url) {
    try {
      return new URL(s.url).host;
    } catch {
      return s.url;
    }
  }
  return `${s.host ?? ''}:${s.port ?? ''}`;
}

/** Headers for an agent call: the credential the spec carries, and which
 *  remote group the call is about (x-device-id, see api/routes.ts). */
function agentHeaders(s: AgentSpec, remoteId?: string): Record<string, string> {
  const h: Record<string, string> = {};
  if (s.url) {
    if (s.key) h.Authorization = `Bearer ${s.key}`;
  } else if (s.token) h['x-agent-token'] = s.token;
  if (remoteId) h['x-device-id'] = remoteId;
  return h;
}

function baseUrl(s: AgentSpec): string {
  return s.url ? s.url.replace(/\/+$/, '') : `http://${s.host}:${s.port}`;
}

/** The envelope every route of the remote instance answers with. */
interface AgentEnvelope<T> {
  data?: T;
  error?: string;
  errorParams?: Record<string, unknown>;
}

/** Marks an error as one the remote instance reported about ITS side (its own
 *  dish link, its own config) — as opposed to this side failing to reach it. */
export const REMOTE_REPORTED = 'reported by the remote instance';

/**
 * The text of an error envelope from the remote instance. Its routes answer
 * with an i18n key in `error` and the specifics in `errorParams` — for a failed
 * activation, `errorParams.reason` holds what actually went wrong (the remote
 * could not reach its dish, and why). The key alone ("group.configInvalid")
 * says nothing an operator can act on, so the reason is carried along.
 */
export function agentErrorText(j: AgentEnvelope<unknown>): string {
  const key = String(j.error ?? 'error');
  const params = j.errorParams;
  const reason = params && typeof params.reason === 'string' ? params.reason.trim() : '';
  if (reason) return `${key}: ${reason} (${REMOTE_REPORTED})`;
  // Other parameters (a name, a limit) still beat the bare key.
  const rest = params && Object.keys(params).length ? ` ${JSON.stringify(params)}` : '';
  return `${key}${rest}`;
}

/** An error envelope from the remote instance, with its key kept for callers. */
export class AgentReplyError extends Error {
  constructor(
    message: string,
    readonly key: string,
    readonly status: number,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------- pinning

/** Groups whose site presented another certificate key, for the settings page. */
const pinMismatches = new Map<string, { actual: string; ts: number }>();

export function agentPinMismatch(groupId: string): { actual: string; ts: number } | null {
  return pinMismatches.get(groupId) ?? null;
}

/** relay_pin_mismatch: raised while the site's key is not the paired one
 *  (collected groups only), resolved when a call gets through again. */
function notePin(s: AgentSpec, e: unknown): void {
  if (!s.groupId || !s.url) return;
  const collected = getActiveDeviceGroupIds().includes(s.groupId);
  const now = Date.now();
  if (e instanceof PinMismatchError) {
    const first = !pinMismatches.has(s.groupId);
    pinMismatches.set(s.groupId, { actual: e.actual, ts: now });
    if (first) console.warn(e.message);
    if (
      collected &&
      raiseAlert(
        'relay_pin_mismatch',
        'critical',
        {
          site: agentTarget(s),
          expected: e.expected,
          actual: e.actual,
        },
        now,
      )
    )
      broadcast({ type: 'event', data: { kind: 'alert', flag: 'relay_pin_mismatch', ts: now } });
  } else if (e === null && pinMismatches.delete(s.groupId) && collected) {
    if (resolveAlert('relay_pin_mismatch', now))
      broadcast({ type: 'event', data: { kind: 'resolved', flag: 'relay_pin_mismatch', ts: now } });
  }
}

/** Forget a group's mismatch (re-trusted, re-paired or deleted). */
export function clearAgentPinMismatch(groupId: string): void {
  pinMismatches.delete(groupId);
}

// ---------------------------------------------------------------- calls

/** One call to the agent's REST API, unwrapped from the { data } envelope (the
 *  agent responds with the same envelope as this server). Throws on a network
 *  failure, an HTTP error or an error envelope — honest, no fabricated
 *  fallback. */
async function agentCall<T>(
  s: AgentSpec,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  opts: { remoteId?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<T> {
  let res: HttpResult;
  try {
    res = await httpRequest(new URL(baseUrl(s) + path), {
      method,
      headers: agentHeaders(s, opts.remoteId),
      body: opts.body,
      pin: s.url ? s.pin : undefined,
      timeoutMs: opts.timeoutMs,
    });
  } catch (e) {
    notePin(s, e);
    if (e instanceof PinMismatchError) throw e;
    const where = s.url ? 'site' : 'remote';
    throw new Error(
      `[agent] ${path}: ${(e as Error).message} (${where} ${agentTarget(s)} unreachable)`,
    );
  }
  notePin(s, null);
  // An error status can still carry an envelope that says why.
  let j: AgentEnvelope<T> | null = null;
  try {
    j = JSON.parse(res.body.toString('utf8')) as AgentEnvelope<T>;
  } catch {
    j = null;
  }
  if (j && j.error)
    throw new AgentReplyError(`[agent] ${path}: ${agentErrorText(j)}`, String(j.error), res.status);
  if (res.status < 200 || res.status >= 300) throw new Error(`[agent] ${path}: HTTP ${res.status}`);
  if (!j || j.data === undefined) throw new Error(`[agent] ${path}: no data`);
  return j.data as T;
}

/** GET a JSON payload from the agent's REST API. */
export function agentFetch<T>(s: AgentSpec, path: string, remoteId?: string): Promise<T> {
  return agentCall<T>(s, 'GET', path, { remoteId });
}

/** POST to the agent's REST API. */
export function agentPost<T>(
  s: AgentSpec,
  path: string,
  remoteId?: string,
  body?: unknown,
): Promise<T> {
  return agentCall<T>(s, 'POST', path, { remoteId, body: body ?? {} });
}

/**
 * A call whose reply is passed on as it is (the site settings view,
 * api/site-routes.ts): the status and body come back unparsed. Failing to
 * reach the site, or a changed certificate key, still throws.
 */
export async function agentForward(
  s: AgentSpec,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<HttpResult> {
  try {
    const res = await httpRequest(new URL(baseUrl(s) + path), {
      method,
      headers: agentHeaders(s),
      body,
      pin: s.url ? s.pin : undefined,
    });
    notePin(s, null);
    return res;
  } catch (e) {
    notePin(s, e);
    throw e;
  }
}

/** Any call, for the pairing and unpairing routes. */
export function agentRequest<T>(
  s: AgentSpec,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  return agentCall<T>(s, method, path, { body });
}

/** Resolve the active agent spec or throw — called only when method is agent. */
function spec(): AgentSpec {
  const s = deviceRegistry.getAgentSpec();
  if (!s) throw new Error('[agent] no active agent group configured');
  return s;
}

/** A device group as the agent's GET /api/devices lists it. */
export interface RemoteGroup {
  id: string;
  name: string;
  method?: string;
}

/**
 * Find the remote group this agent group is associated with (by name) and
 * check that it can be used. The remote group must use the grpc method: the
 * agent then reads the dish itself with native grpc-js. An ssh group on the
 * agent would add a jump host and grpcurl behind the proxy, and an agent group
 * would chain to yet another agent — two more hops whose failures this side
 * could neither see nor name. Throws with the reason otherwise.
 */
export function pickRemoteGroup(
  groups: RemoteGroup[] | undefined,
  name: string,
  where: string,
): RemoteGroup {
  const remote = (groups || []).find((g) => g.name === name);
  if (!remote) throw new Error(`[agent] no device group named "${name}" on remote ${where}`);
  if (remote.method !== 'grpc') {
    throw new Error(
      `[agent] remote group "${name}" on ${where} uses the ${remote.method ?? 'unknown'} method; ` +
        'agent mode requires the grpc method on the remote instance',
    );
  }
  return remote;
}

// Cached "which remote group to read" so we don't list the agent's groups
// every poll. Keyed by the target + name + the registry version (a hot-swap
// re-checks). 30 s TTL catches a remote-side switch within half a minute.
const remoteCache = new Map<string, { remoteId: string; ver: number; ts: number }>();

/**
 * Find the remote group to read and make sure the remote instance serves it.
 *
 * - LAN (host/port): lists the agent's groups, finds the match, activates it
 *   if needed (side effect: switches the agent's active group — accepted, the
 *   name is the association key).
 * - Through the relay: the group must already be active on the site, and is
 *   named on every call with x-device-id. Activating is a settings change
 *   (`admin`, a step-up from outside), which a collector polling every second
 *   cannot do — and should not: it would switch what the site's own
 *   dashboard shows.
 *
 * Throws honestly if no remote group has the name or it cannot be used.
 */
export async function ensureRemoteGroupActive(s: AgentSpec): Promise<string> {
  const ver = deviceRegistry.version();
  const key = `${baseUrl(s)}|${s.name}`;
  const now = Date.now();
  const hit = remoteCache.get(key);
  if (hit && hit.ver === ver && now - hit.ts < 30_000) return hit.remoteId;
  const d = await agentFetch<{
    groups: RemoteGroup[];
    activeId: string | null;
    activeIds?: string[];
  }>(s, '/api/devices');
  // Checked before the activate call: a group that is refused must not be made
  // the agent's active group on the way to refusing it.
  const remote = pickRemoteGroup(d.groups, s.name, agentTarget(s));
  const active = d.activeIds ?? (d.activeId ? [d.activeId] : []);
  if (s.url) {
    if (!active.includes(remote.id))
      throw new Error(
        `[agent] device group "${s.name}" is not active on ${agentTarget(s)}; ` +
          `activate it on the site (${REMOTE_REPORTED})`,
      );
  } else if (d.activeId !== remote.id && !active.includes(remote.id)) {
    await agentPost<{ activeId: string }>(
      s,
      `/api/devices/${encodeURIComponent(remote.id)}/activate`,
    );
  }
  remoteCache.set(key, { remoteId: remote.id, ver, ts: now });
  if (remoteCache.size > 64) remoteCache.delete(remoteCache.keys().next().value!);
  return remote.id;
}

// ---------------------------------------------------------------- gap filling

/** Gap after which the samples in between are fetched from the remote instance. */
export const BACKFILL_GAP_MS = 10_000;
/** How far back a gap is filled. */
export const BACKFILL_MAX_MS = 24 * 3_600_000;
const BACKFILL_PAGE = 2_000;
const lastSampleTs = new Map<string, number>();
const filling = new Set<string>();

/**
 * Fetch the samples the remote instance recorded while this side could not
 * reach it (GET /api/history), so the charts have no hole. Runs in the
 * background, one at a time per group, in the scope of the caller's group.
 */
async function backfill(
  s: AgentSpec,
  remoteId: string,
  fromTs: number,
  toTs: number,
): Promise<void> {
  const gid = s.groupId ?? '';
  if (filling.has(gid)) return;
  filling.add(gid);
  let from = Math.max(fromTs + 1, toTs - BACKFILL_MAX_MS);
  let stored = 0;
  try {
    for (let page = 0; page < 100 && from < toTs; page++) {
      const rows = await agentFetch<MetricRow[]>(
        s,
        `/api/history?from=${from}&to=${toTs - 1}&limit=${BACKFILL_PAGE}`,
        remoteId,
      );
      if (!Array.isArray(rows) || !rows.length) break;
      stored += insertMetricRows(rows);
      if (rows.length < BACKFILL_PAGE) break;
      from = rows[rows.length - 1]!.ts + 1;
    }
    if (stored) console.log(`[agent] ${agentTarget(s)}: filled a gap with ${stored} samples`);
  } catch (e) {
    console.warn(`[agent] ${agentTarget(s)}: could not fill the gap: ${(e as Error).message}`);
  } finally {
    filling.delete(gid);
  }
}

/** Note a sample; start a backfill when it follows a gap. */
function noteSample(s: AgentSpec, remoteId: string, ts: number): void {
  if (!s.groupId) return;
  const prev = lastSampleTs.get(s.groupId) ?? latestMetricTs();
  lastSampleTs.set(s.groupId, Math.max(ts, prev ?? 0));
  if (prev && ts - prev > BACKFILL_GAP_MS) void backfill(s, remoteId, prev, ts);
}

// ---------------------------------------------------------------- providers

/** How old a pushed sample may be and still stand in for a poll. */
const LIVE_MAX_AGE_MS = 3_000;

/** Agent dish-status provider: GET <agent>/api/status. Not TTL-cached — the
 *  collector's own polling cadence caps the call rate, same as the grpc/ssh
 *  path (the agent's /api/status is already an in-memory latest value).
 *  Through the relay the site's WebSocket pushes stand in for the poll while
 *  they arrive (grpc/agent-live.ts). */
export const createAgentDishStatusProvider = (): DishStatusProvider => async () => {
  const s = spec();
  const remoteId = await ensureRemoteGroupActive(s);
  let status: DishStatus | null = null;
  if (s.url && s.groupId) {
    status = liveStatus(
      { groupId: s.groupId, url: s.url, key: s.key, pin: s.pin, remoteId },
      LIVE_MAX_AGE_MS,
    );
  }
  // An agent on an older version sends no `state`; derive it from the sample.
  status ??= withDishState(await agentFetch<DishStatus>(s, '/api/status', remoteId));
  if (s.url && status) noteSample(s, remoteId, status.ts);
  return status;
};

/** Agent obstruction-map provider: GET <agent>/api/obstruction, 120s versioned
 *  TTL — coalesces callers + serves stale on a flaky link to the agent, and
 *  flushes on a group hot-swap. */
export const createAgentObstructionMapProvider = (): VersionedTtlCache<ObstructionMap> =>
  withVersionedTtlCache(
    async () => {
      const s = spec();
      return agentFetch<ObstructionMap>(s, '/api/obstruction', await ensureRemoteGroupActive(s));
    },
    120_000,
    () => deviceRegistry.version(),
    () => deviceRegistry.scopeKey(),
  );

/** Agent dish-history provider: GET <agent>/api/dish/history, 30s versioned TTL. */
export const createAgentDishHistoryProvider = (): DishHistoryProvider =>
  withVersionedTtlCache(
    async () => {
      const s = spec();
      return agentFetch<DishHistory>(s, '/api/dish/history', await ensureRemoteGroupActive(s));
    },
    30_000,
    () => deviceRegistry.version(),
    () => deviceRegistry.scopeKey(),
  );
