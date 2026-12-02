// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { withDishState } from '../dish/state.js';
import { deviceRegistry } from '../config/devices.js';
import { withVersionedTtlCache, type VersionedTtlCache } from './ttl-cache.js';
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

/** Connection bits for the agent method: the agent's host + port, the local
 *  group's name (the remote-association key), and the agent access token. */
export interface AgentSpec {
  host: string;
  port: number;
  name: string;
  token?: string;
}

/** Headers for an agent call — sends x-agent-token only when a token is set. */
function agentHeaders(token?: string): Record<string, string> {
  const h: Record<string, string> = { Accept: 'application/json' };
  if (token) h['x-agent-token'] = token;
  return h;
}

/** Extract a readable reason from a fetch() throw — Node wraps the real cause
 *  (ECONNREFUSED, ETIMEDOUT, …) in error.cause; the top-level message is just
 *  "fetch failed", which is honest but opaque. */
function fetchCause(e: unknown): string {
  const cause = (e as { cause?: { code?: string; message?: string } })?.cause;
  if (cause?.message) return cause.message;
  if (cause?.code) return cause.code;
  return (e as Error)?.message || 'fetch failed';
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

/** One call to the agent's REST API, unwrapped from the { data } envelope (the
 *  agent responds with the same envelope as this server). Throws on a network
 *  failure, an HTTP error or an error envelope — honest, no fabricated
 *  fallback. */
async function agentCall<T>(
  method: 'GET' | 'POST',
  host: string,
  port: number,
  path: string,
  token?: string,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`http://${host}:${port}` + path, { method, headers: agentHeaders(token) });
  } catch (e) {
    throw new Error(`[agent] ${path}: ${fetchCause(e)} (remote ${host}:${port} unreachable)`);
  }
  // An error status can still carry an envelope that says why.
  const j = (await res.json().catch(() => null)) as AgentEnvelope<T> | null;
  if (j && j.error) throw new Error(`[agent] ${path}: ${agentErrorText(j)}`);
  if (!res.ok) throw new Error(`[agent] ${path}: HTTP ${res.status}`);
  if (!j || j.data === undefined) throw new Error(`[agent] ${path}: no data`);
  return j.data as T;
}

/** GET a JSON payload from the agent's REST API. */
export function agentFetch<T>(
  host: string,
  port: number,
  path: string,
  token?: string,
): Promise<T> {
  return agentCall<T>('GET', host, port, path, token);
}

/** POST to the agent's REST API (the activate call). */
export function agentPost<T>(host: string, port: number, path: string, token?: string): Promise<T> {
  return agentCall<T>('POST', host, port, path, token);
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

// Cached "which remote group is active on the agent" so we don't list the
// agent's groups every poll. Keyed by (host,port,name) + the registry version
// (a hot-swap re-checks). 30 s TTL catches a remote-side switch within half a
// minute. If the agent's active group already matches the name, the activate
// POST is skipped (no-op).
let remoteActiveCache: { key: string; remoteId: string; ver: number; ts: number } | null = null;

/** Ensure the remote agent has the group named `name` active, so the agent's
 *  /api/status serves THAT group's data. Lists the agent's groups, finds the
 *  match, activates it if needed (side effect: switches the agent's active
 *  group — accepted). Throws honestly if no remote group has the name or the
 *  activate call fails. */
export async function ensureRemoteGroupActive(
  host: string,
  port: number,
  name: string,
  token?: string,
): Promise<string> {
  const ver = deviceRegistry.version();
  const key = `${host}:${port}:${name}`;
  const now = Date.now();
  if (
    remoteActiveCache &&
    remoteActiveCache.key === key &&
    remoteActiveCache.ver === ver &&
    now - remoteActiveCache.ts < 30_000
  ) {
    return remoteActiveCache.remoteId;
  }
  const d = await agentFetch<{ groups: RemoteGroup[]; activeId: string | null }>(
    host,
    port,
    '/api/devices',
    token,
  );
  // Checked before the activate call: a group that is refused must not be made
  // the agent's active group on the way to refusing it.
  const remote = pickRemoteGroup(d.groups, name, `${host}:${port}`);
  if (d.activeId !== remote.id) {
    await agentPost<{ activeId: string }>(
      host,
      port,
      `/api/devices/${encodeURIComponent(remote.id)}/activate`,
      token,
    );
  }
  remoteActiveCache = { key, remoteId: remote.id, ver, ts: now };
  return remote.id;
}

/** Agent dish-status provider: GET <agent>/api/status. Not TTL-cached — the
 *  collector's own polling cadence caps the call rate, same as the grpc/ssh
 *  path (the agent's /api/status is already an in-memory latest value). */
export const createAgentDishStatusProvider = (): DishStatusProvider => async () => {
  const s = spec();
  await ensureRemoteGroupActive(s.host, s.port, s.name, s.token);
  // An agent on an older version sends no `state`; derive it from the sample.
  return withDishState(await agentFetch<DishStatus>(s.host, s.port, '/api/status', s.token));
};

/** Agent obstruction-map provider: GET <agent>/api/obstruction, 120s versioned
 *  TTL — coalesces callers + serves stale on a flaky link to the agent, and
 *  flushes on a group hot-swap. */
export const createAgentObstructionMapProvider = (): VersionedTtlCache<ObstructionMap> =>
  withVersionedTtlCache(
    async () => {
      const s = spec();
      await ensureRemoteGroupActive(s.host, s.port, s.name, s.token);
      return agentFetch<ObstructionMap>(s.host, s.port, '/api/obstruction', s.token);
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
      await ensureRemoteGroupActive(s.host, s.port, s.name, s.token);
      return agentFetch<DishHistory>(s.host, s.port, '/api/dish/history', s.token);
    },
    30_000,
    () => deviceRegistry.version(),
    () => deviceRegistry.scopeKey(),
  );
