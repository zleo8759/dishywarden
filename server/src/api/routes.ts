// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { randomBytes } from 'node:crypto';
import { runWithDevice } from '../config/device-context.js';
import { appVersion } from '../version.js';
import {
  checkForUpdate,
  getUpdateSettings,
  installKind,
  setUpdateSettings,
  startUpgrade,
  updateStatus,
} from '../update/index.js';
import { clearServiceState, requestShutdown } from '../lifecycle.js';
import type { FastifyInstance } from 'fastify';
import {
  getHeartbeatStatus,
  isAllowedHeartbeatUrl,
  sendTestHeartbeat,
  checkHeartbeatHealth,
  registerNow,
  canRegister,
  ensureServerKey,
  serverKeyCheck,
} from '../collector/heartbeat.js';
import {
  effectiveHeartbeatContacts,
  getHeartbeatNotify,
  getActiveDevice,
  heartbeatIntervalS,
} from '../heartbeat/payload.js';
import { runTraceroute, getLastTraceroute } from '../collector/traceroute.js';
import {
  queryRange,
  queryRangeAgg,
  queryAlerts,
  queryAlertsRange,
  queryAlertsAgg,
  queryAvailability,
  listActiveAlerts,
  getDashboardStats,
  heartbeatUrl,
  queryTimeline,
  querySummary,
  latestMetricTs,
  getConfig,
  setConfig,
  getNotifyConfig,
  setNotifyConfig,
  getRuleConfig,
  setRuleConfig,
  listAlertSnoozes,
  upsertAlertSnooze,
  deleteAlertSnooze,
  getAlertEvent,
  setAlertFalsePositive,
  getAlertEventsByIds,
  getProbes,
  setProbes,
  queryProbeResults,
  insertObstructionStats,
  queryObstructionStatsRange,
  queryObstructionOutages,
  queryDishHistoryRange,
  queryDishHistoryAgg,
  querySatSwitches,
  queryRouterStatusRange,
  queryWifiConfigRange,
  getDeviceGroups,
  setDeviceGroups,
  getActiveDeviceGroupId,
  getActiveDeviceGroupIds,
  getDefaultDeviceGroupId,
  activateDeviceGroup,
  deactivateDeviceGroup,
  getAgentToken,
  getRemoteLogin,
  setAgentToken,
  setRemoteLogin,
} from '../db/dao.js';
import { classifyAlert, FAULT_MODULES } from '../alerts/classify.js';
import {
  assessStaleness,
  buildStatusSlots,
  findGaps,
  gapToleranceMs,
  pickBucketMs,
  type WindowSummary,
} from '../dish/timeline.js';
import {
  buildOccurrences,
  countActive,
  mergeActiveFiringRows,
  normalizeSeverity,
  summarizeOccurrences,
} from '../alerts/occurrences.js';
import {
  publicNotifyConfig,
  mergeNotifyConfig,
  validateNotifyConfig,
} from '../alerts/notify-config.js';
import { isNotifyLang } from '../alerts/messages.js';
import {
  setCachedNotifyConfig,
  setPushUiLang,
  dispatchAlert,
  notifyQueueStatus,
} from '../alerts/push.js';
import {
  WEBHOOK_TEMPLATE_VARIABLES,
  DEFAULT_WEBHOOK_TEMPLATE,
  WEBHOOK_TEMPLATE_MAX_LENGTH,
  checkWebhookTemplate,
  isJson,
} from '../alerts/webhook-template.js';
import { computeObstructionStats } from '../grpc/obstruction-stats.js';
import {
  getLatestStatus,
  resolveIntervalMs,
  startCollector,
  stopCollectingDevice,
  reloadAlertRuleConfig,
} from '../collector/index.js';
import { closeDeviceAlerts, resolveAlert, SERVER_SCOPE } from '../alerts/lifecycle.js';
import { PROBE_ALERT_TYPES } from '../probes/alerts.js';
import { buildSnooze, snoozeKey } from '../alerts/snooze.js';
import { getProbeStates, reloadProbes, runProbeNow } from '../probes/index.js';
import { MAX_PROBES, RECOMMENDED_PROBES, validateProbe } from '../probes/types.js';
import { isRuleEnabled, listRules, parseRuleConfig } from '../alerts/rules.js';
import { currentTier, unlockExpert, requireTier } from '../auth/tier.js';
import {
  createDishStatusProvider,
  createObstructionMapProvider,
  clearObstructionCache,
} from '../grpc/client.js';
import { historyProvider, routerStatusProvider, wifiConfigProvider } from '../grpc/providers.js';
import { deviceRegistry } from '../config/devices.js';
import {
  REMOTE_REPORTED,
  agentFetch,
  agentPinMismatch,
  clearAgentPinMismatch,
  ensureRemoteGroupActive,
} from '../grpc/agent-providers.js';
import { generateAgentToken } from '../auth/agent-access.js';
import {
  nextRotation,
  rotateDays,
  setRotateDays,
  validRotateDays,
} from '../auth/token-rotation.js';
import { audit, revokeAll } from '../auth/remote-auth.js';
import { recheckConnections } from '../realtime/ws.js';
import { hasLocalNetworks } from '../auth/local-networks.js';
import { lanEnabled, lanUrls, setLanEnabled } from '../listen.js';
import { setRelayEnabled } from '../relay/index.js';
import { ctxOf } from './auth-routes.js';
import { fetchStarlinkTle } from '../tle/fetcher.js';
import { getVisibleSatellites } from '../satellites/visible.js';
import { getSatelliteSwitches } from '../satellites/switches.js';
import { getServingMask } from '../satellites/serving-mask.js';
import { getObserverPos } from '../satellites/monitor.js';
import { getPositionEstimate, requestPositionRefresh } from '../position/index.js';
import { computeCalibrationPlan } from '../dish/calibration.js';
import type { DeviceGroup } from '../db/schema.js';
import { registerAuthRoutes } from './auth-routes.js';
import { registerRelayRoutes } from './relay-routes.js';
import { registerRemoteRoutes } from './remote-routes.js';
import {
  registerAgentPairRoutes,
  storedRelaySpec,
  takePairing,
  unpairQuietly,
} from './agent-pair-routes.js';
import { PinMismatchError, normalizeSiteUrl, probeCertificate } from '../grpc/agent-transport.js';
import { closeLive, liveState } from '../grpc/agent-live.js';
import { seal } from '../auth/seal.js';

const obstructionProvider = createObstructionMapProvider();
// historyProvider + routerStatusProvider are the shared TTL-cached singletons
// (grpc/providers.ts) — the collector's periodic persist* calls and these
// on-demand routes share ONE cache each, so the flaky SSH link sees at most
// one get_history / getRouterStatus fetch per 30 s, not one per caller.

// Last-good values for stale-while-revalidate. Once a single refresh succeeds,
// /api/obstruction + /api/dish/history serve this value instantly (even past
// TTL) and refresh in the background — so the panels show real hardware data,
// not a loading placeholder, whenever the flaky SSH link stalls a fresh fetch.
// Obstruction changes slowly (trees/buildings); the per-second ring is only
// seconds stale. Both are honest data, never fabricated.
// One slot per device group: the device a request selected (or the default one).
type ObstructionValue = Awaited<ReturnType<typeof obstructionProvider>>;
type HistoryValue = Awaited<ReturnType<typeof historyProvider>>;
const obstructionByDevice = new Map<string, ObstructionValue>();
const historyByDevice = new Map<string, HistoryValue>();
const deviceKey = () => getActiveDeviceGroupId() ?? '';
const lastObstruction = () => obstructionByDevice.get(deviceKey()) ?? null;
const lastDishHistory = () => historyByDevice.get(deviceKey()) ?? null;
function setLastObstruction(v: ObstructionValue | null): void {
  if (v) obstructionByDevice.set(deviceKey(), v);
  else obstructionByDevice.delete(deviceKey());
}
function setLastDishHistory(v: HistoryValue): void {
  historyByDevice.set(deviceKey(), v);
}

/** Capture the latest obstruction map for stale-while-revalidate, and persist
 *  its matrix-derived overall + clearPct into obstruction_stats. INSERT OR
 *  REPLACE on ts collapses identical matrices within the provider's TTL window
 *  into one row (no plateau). A storage error is swallowed so the warm-up loop
 *  never breaks — the live panels still get the captured map. */
function captureObstruction(v: ObstructionValue): void {
  setLastObstruction(v);
  try {
    const { overall, clearPct } = computeObstructionStats(v);
    insertObstructionStats(v.ts, overall, clearPct);
  } catch {
    /* never let storage break the obstruction warm-up */
  }
}

// Background warm-up, every 30 s and once at start, for every active device
// group (each in its own device scope). The providers' TTL caches coalesce
// concurrent callers onto one fetch and serve stale-on-error; this loop
// additionally captures the value so the on-demand routes can serve it without
// awaiting a (possibly stalled) refresh. captureObstruction also persists the
// matrix-derived overall + clearPct so the antenna page can plot a history
// consistent with the live dome overlay. No active group ⇒ nothing is fetched.
function warmUp(): void {
  for (const id of getActiveDeviceGroupIds()) {
    runWithDevice(id, () => {
      obstructionProvider()
        .then(captureObstruction)
        .catch(() => {});
      historyProvider()
        .then(setLastDishHistory)
        .catch(() => {});
    });
  }
  // Drop what was captured for devices that are no longer active.
  const active = new Set(getActiveDeviceGroupIds());
  for (const m of [obstructionByDevice, historyByDevice]) {
    for (const id of m.keys()) if (!active.has(id)) m.delete(id);
  }
}
// unref: the listening server keeps the process alive; the timer alone must not
// (a test that only registers the routes would never exit).
setInterval(warmUp, 30_000).unref();
warmUp();

/** Cap a gRPC call so a blocking RPC (e.g. get_device_info) can never hang the
 * request nor starve the 1 s collector polls that share the same SSH link.
 * Resolves to {error} on timeout or failure so the raw view stays honest and
 * never leaves the client pending. */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T | { error: string }> {
  const timer = new Promise<{ error: string }>((resolve) => {
    setTimeout(() => resolve({ error: `${label} timed out after ${ms}ms` }), ms);
  });
  return Promise.race([p, timer]).catch((e: unknown) => ({ error: (e as Error).message }));
}

/** Connection methods offered in the device-management UI. */
type DeviceMethod = 'grpc' | 'ssh' | 'agent';

/** Generate a short, unique group id (8 hex chars, crypto-strong). Collision-
 *  checked against existing ids so a homelab with a handful of groups never gets
 *  a duplicate; the pair (dish IP, group id) uniquely pins a group for later
 *  multi-site management. Short on purpose so it's referenceable in the UI / by
 *  IP + id (a full UUID is unwieldy to read or type). */
function generateGroupId(taken: Set<string>): string {
  for (let i = 0; i < 32; i++) {
    const id = randomBytes(4).toString('hex');
    if (!taken.has(id)) return id;
  }
  // Astronomically unlikely fallback: force uniqueness with a time suffix.
  return randomBytes(4).toString('hex') + Date.now().toString(36).slice(-4);
}

/** Validate + normalize a device-group payload from the client. Returns the
 *  cleaned DeviceGroup (the caller's id is kept on edit, minted on create) or
 *  a Chinese error string for the UI. method defaults to grpc; ssh requires a
 *  jump host + port + optional auth (env fallback); agent requires an agent
 *  host + port + optional token (the remote server's API token). Group names must be unique across all groups — the name
 *  doubles as the agent remote-association key, so a duplicate would make the
 *  by-name lookup on the agent ambiguous. */
function validateDeviceGroup(
  input: Partial<DeviceGroup>,
  id: string,
  groups: DeviceGroup[],
): { ok: true; group: DeviceGroup } | { ok: false; error: string } {
  const method = (input.method ?? 'grpc') as DeviceMethod;
  if (method !== 'grpc' && method !== 'ssh' && method !== 'agent') {
    return { ok: false, error: 'validation.methodInvalid' };
  }
  const name = (input.name ?? '').trim();
  if (!name) return { ok: false, error: 'validation.groupNameEmpty' };
  const dishHost = (input.dishHost ?? '').trim();
  const routerHost = (input.routerHost ?? '').trim();
  const dishPort = Number(input.dishPort ?? 9200);
  const routerPort = Number(input.routerPort ?? 9000);
  // dish + router host:port are required for grpc + ssh (the backend dials the
  // dish/router directly). The agent method proxies another server that already
  // knows the dish, so it only needs the agent host:port — dish/router stay blank.
  if (method !== 'agent') {
    if (!dishHost) return { ok: false, error: 'validation.dishIpRequired' };
    if (!routerHost) return { ok: false, error: 'validation.routerIpRequired' };
    if (!Number.isFinite(dishPort) || dishPort < 1 || dishPort > 65535)
      return { ok: false, error: 'validation.dishPortRange' };
    if (!Number.isFinite(routerPort) || routerPort < 1 || routerPort > 65535)
      return { ok: false, error: 'validation.routerPortRange' };
  }

  const g: DeviceGroup = { id, name, method, dishHost, dishPort, routerHost, routerPort };

  if (method === 'ssh') {
    // Jump host + port (required). Auth (user/password/key) is OPTIONAL
    // per-group: blank fields fall back to env appConfig.ssh, so an env-only
    // deployment keeps working; a group may also carry its own creds (a remote
    // site with a different account). Secrets are masked by publicGroup.
    const sshHost = (input.sshHost ?? '').trim();
    if (!sshHost) return { ok: false, error: 'validation.sshHostRequired' };
    const sshPort = input.sshPort ? Number(input.sshPort) : 22;
    if (!Number.isFinite(sshPort) || sshPort < 1 || sshPort > 65535)
      return { ok: false, error: 'validation.sshPortRange' };
    g.sshHost = sshHost;
    g.sshPort = sshPort;
    const authMode: 'password' | 'key' = input.sshAuthMode === 'key' ? 'key' : 'password';
    g.sshAuthMode = authMode;
    const sshUser = (input.sshUser ?? '').trim();
    if (sshUser) g.sshUser = sshUser;
    if (authMode === 'password') {
      // Password auth: store the password only if provided (else env fallback).
      // On edit the caller merges the stored password before validating, so an
      // edit touching only host:port keeps the saved secret.
      const pw = typeof input.sshPassword === 'string' ? input.sshPassword : '';
      if (pw) g.sshPassword = pw;
    } else {
      // Key auth: store the pasted PEM + optional passphrase if provided.
      const key = typeof input.sshPrivateKey === 'string' ? input.sshPrivateKey.trim() : '';
      if (key) g.sshPrivateKey = key;
      const ph = typeof input.sshPassphrase === 'string' ? input.sshPassphrase : '';
      if (ph) g.sshPassphrase = ph;
    }
  }

  if (method === 'agent' && input.agentUrl) {
    // Through the cloud relay: the address, key and fingerprint come from a
    // pairing (resolveRelayFields), never straight from the request.
    const url = normalizeSiteUrl(input.agentUrl);
    if (!url) return { ok: false, error: 'pair.badUrl' };
    if (!input.agentKey || !input.agentPin) return { ok: false, error: 'pair.required' };
    g.agentUrl = url;
    g.agentKey = input.agentKey;
    g.agentKeyId = input.agentKeyId;
    g.agentKeyScopes = input.agentKeyScopes;
    g.agentPin = input.agentPin;
  } else if (method === 'agent') {
    // agentHost + agentPort only — the backend builds http://<host>:<port>.
    // The agent token is optional (only required if the remote agent has agent
    // mode on); stored as-is, masked in GET, edit-keep-on-blank like ssh creds.
    const agentHost = (input.agentHost ?? '').trim();
    if (!agentHost) return { ok: false, error: 'validation.agentHostRequired' };
    const agentPort = Number(input.agentPort ?? 8731);
    if (!Number.isFinite(agentPort) || agentPort < 1 || agentPort > 65535)
      return { ok: false, error: 'validation.agentPortRange' };
    g.agentHost = agentHost;
    g.agentPort = agentPort;
    const agentToken = typeof input.agentToken === 'string' ? input.agentToken.trim() : '';
    if (agentToken) g.agentToken = agentToken;
  }

  // Names must be unique across all groups: the name is the agent remote-
  // association key (a duplicate would make the by-name lookup on the agent
  // ambiguous), and global uniqueness is good hygiene regardless of method.
  if (groups.some((x) => x.id !== id && x.name === name)) {
    return { ok: false, error: 'group.nameExists' };
  }

  return { ok: true, group: g };
}

const RELAY_FIELDS = ['agentUrl', 'agentKey', 'agentKeyId', 'agentKeyScopes', 'agentPin'] as const;
type RelayFields = Pick<DeviceGroup, (typeof RELAY_FIELDS)[number]>;

/**
 * The relay fields a saved group gets. They are never taken from the request
 * itself: a new pairing (`agentPairing`, api/agent-pair-routes.ts) sets them,
 * `agentMode: 'lan'` clears them, otherwise an edit keeps what was stored.
 */
function resolveRelayFields(
  body: Record<string, unknown>,
  existing: DeviceGroup | null,
): { ok: true; fields: RelayFields } | { ok: false; error: string } {
  const none: RelayFields = {
    agentUrl: undefined,
    agentKey: undefined,
    agentKeyId: undefined,
    agentKeyScopes: undefined,
    agentPin: undefined,
  };
  const method = body.method ?? existing?.method;
  if (method !== 'agent' || body.agentMode === 'lan') return { ok: true, fields: none };
  if (body.agentPairing !== undefined) {
    const p = takePairing(body.agentPairing);
    if (!p) return { ok: false, error: 'pair.expired' };
    return {
      ok: true,
      fields: {
        agentUrl: p.url,
        agentKey: seal(p.token),
        agentKeyId: p.keyId,
        agentKeyScopes: p.scopes,
        agentPin: p.pin,
      },
    };
  }
  if (existing?.agentUrl) {
    const kept = {} as RelayFields;
    for (const f of RELAY_FIELDS) (kept as Record<string, unknown>)[f] = existing[f];
    return { ok: true, fields: kept };
  }
  return { ok: true, fields: none };
}

/** A device group with secrets stripped and replaced by presence flags, for the
 *  GET /api/devices response. The edit form reads the flags to show "saved; leave
 *  blank to keep" without ever receiving the saved password / private key / agent token. */
type PublicDeviceGroup = Omit<
  DeviceGroup,
  'sshPassword' | 'sshPrivateKey' | 'sshPassphrase' | 'agentToken' | 'agentKey'
> & {
  hasSshPassword: boolean;
  hasSshPrivateKey: boolean;
  hasSshPassphrase: boolean;
  hasAgentToken: boolean;
  hasAgentKey: boolean;
  /** The site showed another certificate key than the paired one. */
  agentPinMismatch: { actual: string; ts: number } | null;
  /** The site's live pushes (WebSocket), while the group is collected. */
  agentLive: { open: boolean; lastError: string | null } | null;
};

/** Shape a device group for the GET /api/devices response. SSH secrets (password,
 *  private key, passphrase) + the agent token are never echoed — only whether
 *  each is set, so the edit form can prompt "leave blank to keep". Returns a
 *  fresh object so the caller can't mutate the stored group. */
function publicGroup(g: DeviceGroup): PublicDeviceGroup {
  const { sshPassword, sshPrivateKey, sshPassphrase, agentToken, agentKey, ...rest } = g;
  return {
    ...rest,
    hasSshPassword: !!sshPassword,
    hasSshPrivateKey: !!sshPrivateKey,
    hasSshPassphrase: !!sshPassphrase,
    hasAgentToken: !!agentToken,
    hasAgentKey: !!agentKey,
    agentPinMismatch: g.agentUrl ? agentPinMismatch(g.id) : null,
    agentLive: g.agentUrl ? liveState(g.id) : null,
  };
}

/** The firing rows of every alert that is active right now. */
function activeFiringRows(active = listActiveAlerts()) {
  return getAlertEventsByIds(
    active.map((a) => a.fired_id).filter((id): id is number => typeof id === 'number'),
  );
}

/** Alert occurrences for a time window. Faults that are still active are always
 *  included, even when they fired before the window — see mergeActiveFiringRows. */
function occurrencesInRange(
  from: number,
  to: number,
  limit: number,
  type?: string,
  severity?: string,
) {
  const active = listActiveAlerts();
  const rows = mergeActiveFiringRows(
    queryAlertsRange(from, to, limit, type, severity),
    activeFiringRows(active),
    (r) => (!type || r.type === type) && (!severity || r.severity === severity),
  );
  return buildOccurrences(rows, active, listAlertSnoozes());
}

/** Faults live right now (false positives excluded) — the nav badge number. */
function activeAlertCount(): number {
  const active = listActiveAlerts();
  return countActive(buildOccurrences(activeFiringRows(active), active));
}

/** Register REST routes. */
/** 24 h summary for the dashboard. It reads a day of samples, and the dashboard
 *  asks on every refresh, so the result is kept for half a minute. */
let summaryCache: { at: number; group: string | null; value: WindowSummary } | null = null;
function dashboardSummary(now: number, intervalMs: number): WindowSummary {
  // Per device: after a device switch the old device's summary must not linger.
  const group = getActiveDeviceGroupId();
  if (
    !summaryCache ||
    summaryCache.group !== group ||
    now - summaryCache.at > 30_000 ||
    now < summaryCache.at
  ) {
    summaryCache = { at: now, group, value: querySummary(now - 24 * 3600_000, now, intervalMs) };
  }
  return summaryCache.value;
}

/** The current device's agent connection, for the on-demand agent routes. */
function agentSpecOrThrow() {
  const s = deviceRegistry.getAgentSpec();
  if (!s) throw new Error('[agent] the device group has no agent address');
  return s;
}

export async function registerRoutes(app: FastifyInstance): Promise<void> {
  // Which device a request is about. A browser looking at one of several
  // active devices names it in the x-device-id header (or ?device=); the
  // request then runs in that device's scope, so every handler below — status,
  // history, obstruction, alerts scope, the providers — answers for it without
  // knowing. Only active groups can be selected; anything else, or no header,
  // means the default device, which is also what an older client and a remote
  // server using this one as an agent get.
  app.addHook('onRequest', (req, _reply, done) => {
    const header = req.headers['x-device-id'];
    const query = (req.query as { device?: unknown } | undefined)?.device;
    const wanted = typeof header === 'string' ? header : typeof query === 'string' ? query : '';
    if (wanted && getActiveDeviceGroupIds().includes(wanted)) runWithDevice(wanted, done);
    else done();
  });

  // Remote login (api/auth-routes.ts).
  registerAuthRoutes(app);
  registerRelayRoutes(app);
  registerRemoteRoutes(app);
  registerAgentPairRoutes(app);

  app.get('/api/version', { config: { access: 'public' } }, async () => ({
    data: { version: appVersion },
  }));
  app.get('/health', { config: { access: 'public' } }, async () => ({
    ok: true,
    ts: Date.now(),
    pid: process.pid,
    instance: process.env.SL_MONITOR_INSTANCE ?? null,
  }));

  // Stop this server from the settings page. Loopback only: a browser on another
  // machine could not start it again. The reply goes out first, then the same
  // teardown as SIGTERM runs; the launcher's service record is cleared so
  // `dishywarden status` reports it stopped. Login autostart is left as it is.
  app.post('/api/service/stop', { config: { access: 'local' } }, async () => {
    if (!requestShutdown()) return { data: null, error: 'service.stopUnavailable' };
    clearServiceState(process.env.SL_MONITOR_INSTANCE);
    console.log('[service] stop requested from the settings page');
    return { data: { stopping: true } };
  });

  app.get('/api/status', { config: { access: 'read' } }, async () => ({
    data: getLatestStatus() ?? null,
  }));

  app.get('/api/history', { config: { access: 'read' } }, async (req) => {
    const q = req.query as { from?: string; to?: string; limit?: string; buckets?: string };
    const to = Number(q.to ?? Date.now());
    const from = Number(q.from ?? to - 3_600_000);
    // Aggregated path (long ranges like 1w/1m): `buckets` collapses metric_raw
    // into N time-bucketed AVG rows so the payload + chart point count stay
    // bounded instead of returning tens of thousands of raw rows. Without
    // `buckets` the raw + limit path is used (dashboard ring, settings CSV
    // export, short-range charts) — backward compatible.
    const buckets = Number(q.buckets ?? 0);
    if (buckets > 0) return { data: queryRangeAgg(from, to, buckets) };
    const limit = Number(q.limit ?? 1000);
    return { data: queryRange(from, to, limit) };
  });

  // 123x123 obstruction map. Stale-while-revalidate: if we have any matrix
  // (even an expired one), serve it instantly and refresh in the background —
  // the map changes slowly so a stale matrix is real data, not a placeholder.
  // Only the very first load (nothing cached yet) awaits, capped at 20s so a
  // slow large-payload fetch over the contended SSH link never hangs the
  // request. Matrix values are 0..1 (0 = clear, 1 = obstructed).
  app.get('/api/obstruction', { config: { access: 'read' } }, async () => {
    const spec = deviceRegistry.getActiveSpec();
    if (!spec) return { data: null, error: 'errmock.obstruction' };
    if (lastObstruction()) {
      obstructionProvider()
        .then((v) => {
          setLastObstruction(v);
        })
        .catch(() => {});
      return { data: lastObstruction(), stale: true };
    }
    const r = await withTimeout(obstructionProvider(), 20_000, 'obstruction');
    if ('error' in r) return { data: null, loading: true };
    setLastObstruction(r);
    return { data: r };
  });

  // Obstruction aggregate history (matrix-derived overall + clearPct over time).
  // Mirrors /api/history: ?from=&to=&limit= on the obstruction_stats table. The
  // values match the live dome overlay by construction (same in-circle logic).
  app.get('/api/obstruction/history', { config: { access: 'read' } }, async (req) => {
    const q = req.query as { from?: string; to?: string; limit?: string };
    const to = Number(q.to ?? Date.now());
    const from = Number(q.from ?? to - 3_600_000); // default last 1h
    const limit = Number(q.limit ?? 5000);
    return { data: queryObstructionStatsRange(from, to, limit) };
  });

  // Recent obstruction outages (the dish's outages[] with an OBSTRUCT* cause),
  // newest first: {ts, durationMs}. Feeds "Recent obstruction events".
  app.get('/api/obstruction/outages', { config: { access: 'read' } }, async (req) => {
    const q = req.query as { limit?: string };
    const n = Number(q.limit ?? 10);
    const limit = Number.isFinite(n) ? Math.min(Math.max(1, Math.floor(n)), 100) : 10;
    return { data: queryObstructionOutages(limit) };
  });

  // Clear the dish's learned obstruction map (the dish_clear_obstruction_map gRPC
  // command — "dishClearObstructionMap"), then drop the server's cached matrix +
  // SWR copy so the next poll re-fetches the post-clear (mostly-clear) map
  // instead of serving the stale one for the rest of the 120s TTL. The dish
  // re-accumulates obstruction data over the following hours. It changes the
  // dish's state, so it is 'admin'
  // (auth/access.ts), like every other write.
  app.post('/api/obstruction/clear', { config: { access: 'admin' } }, async () => {
    const spec = deviceRegistry.getActiveSpec();
    if (spec) {
      try {
        // Another server's dish: changed on that server only.
        if (spec.method === 'agent') return { data: null, error: 'auth.loopbackOnly' };
        const runner = deviceRegistry.getRunner('dish');
        await runner.call({ dish_clear_obstruction_map: {} });
      } catch (e) {
        return { data: null, error: (e as Error).message };
      }
    }
    // Command sent (or mock no-op): drop the cached matrix + kick a fresh fetch
    // so the next /api/obstruction poll finds a warm, post-clear value.
    clearObstructionCache();
    setLastObstruction(null);
    obstructionProvider()
      .then(captureObstruction)
      .catch(() => {});
    return { data: { ok: true, loading: true } };
  });

  // Dish rolling per-second history buffer (get_history). Same stale-while-
  // revalidate as obstruction: serve the last ring instantly + refresh in the
  // background; only the first load awaits (capped 15s). Not stored (would
  // explode metric_raw). The parser unrolls the ring into chronological
  // (oldest->newest) order, so the arrays plot directly.
  app.get('/api/dish/history', { config: { access: 'read' } }, async () => {
    const spec = deviceRegistry.getActiveSpec();
    if (!spec) return { data: null, error: 'errmock.history' };
    if (lastDishHistory()) {
      historyProvider()
        .then((v) => {
          setLastDishHistory(v);
        })
        .catch(() => {});
      return { data: lastDishHistory(), stale: true };
    }
    const r = await withTimeout(historyProvider(), 15_000, 'dish_history');
    if ('error' in r) return { data: null, loading: true };
    setLastDishHistory(r);
    return { data: r };
  });

  // Persisted dish history range (from dish_history, the 1 Hz ring snapshots the
  // collector writes every collection interval). Mirrors /api/history: raw rows for short
  // ranges, `buckets` AVG-aggregation for long ones (1 Hz → ~2.6 M rows/mo, so a
  // raw return would explode the payload). The live /api/dish/history ring stays
  // the source for the dashboard power/loss curves (complete + current); this
  // endpoint serves historical ranges beyond the ring's window.
  app.get('/api/dish/history/range', { config: { access: 'read' } }, async (req) => {
    const q = req.query as { from?: string; to?: string; limit?: string; buckets?: string };
    const to = Number(q.to ?? Date.now());
    const from = Number(q.from ?? to - 3_600_000);
    const buckets = Number(q.buckets ?? 0);
    if (buckets > 0) return { data: queryDishHistoryAgg(from, to, buckets) };
    const limit = Number(q.limit ?? 5000);
    return { data: queryDishHistoryRange(from, to, limit) };
  });

  // Antenna azimuth calibration — manual-aim plan for a fixed-mount dish (no
  // actuators). Reads the collector's latest in-memory status (same source as
  // /api/status, so the same 'read' access level applies) and computes the
  // rotation from the current mount direction (boresightAzimuthDeg) to the
  // constant install-target aim (desiredBoresightAzimuthDeg). Gated on
  // hasActuators === 'HAS_ACTUATORS_NO': a motorized dish self-aims, so the plan
  // is N/A. No fetch, no DB — pure computation over alignmentStats.
  app.get('/api/dish/calibration', { config: { access: 'read' } }, async () => {
    const s = getLatestStatus();
    const align = (s?.extra as Record<string, unknown> | undefined)?.alignmentStats as
      Record<string, unknown> | undefined;
    if (!align) {
      return { data: null, error: 'cal.noAlignmentData', reason: 'no-alignment-data' };
    }
    return { data: computeCalibrationPlan(align) };
  });

  // Starlink TLE set (proxied + cached; celestrak sends no CORS headers).
  // Frontend propagates with satellite.js SGP4 for the 3D constellation view.
  app.get('/api/tle', { config: { access: 'read' } }, async () => {
    try {
      return { data: await fetchStarlinkTle() };
    } catch (e) {
      return { data: [], error: (e as Error).message };
    }
  });

  // Visible satellites from TLE + SGP4 at an observer position.
  // Accepts ?lat=XX&lon=YY&limit=100. Cached 30 s in-memory.
  app.get('/api/satellites/visible', { config: { access: 'read' } }, async (req) => {
    const q = req.query as { lat?: string; lon?: string; limit?: string };
    const lat = Number(q.lat);
    const lon = Number(q.lon);
    const limit = Number(q.limit ?? 100);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180
    ) {
      return { data: null, error: 'sat.needLatLon', reason: 'invalid-position' };
    }
    try {
      const r = await getVisibleSatellites(lat, lon, Math.min(limit, 200), await getServingMask());
      if (!r) return { data: null, error: 'sat.tleUnavailable', reason: 'no-tle' };
      return { data: r };
    } catch (e) {
      return { data: null, error: (e as Error).message };
    }
  });

  // Predicted satellite switches over [from, to]. Serves the dashboard's
  // latency+loss chart markers: the dish exposes no serving-satellite ID, so a
  // switch is predicted as the moment the closest above-min-elevation satellite
  // changes (orbital geometry from TLE + the observer position the frontend
  // passes — same ?lat=&lon= source as /api/satellites/visible). No agent token
  // (matches /api/satellites/visible); position is the only sensitive input and
  // it's user-supplied. The per-time best-sat cache makes the 30s poll cheap.
  app.get('/api/satellites/switches', { config: { access: 'read' } }, async (req) => {
    const q = req.query as {
      lat?: string;
      lon?: string;
      from?: string;
      to?: string;
      step?: string;
    };
    const lat = Number(q.lat);
    const lon = Number(q.lon);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180
    ) {
      return { data: null, error: 'sat.needLatLon', reason: 'invalid-position' };
    }
    const to = Number(q.to ?? Date.now());
    const from = Number(q.from ?? to - 15 * 60_000);
    const step = Number(q.step ?? 0);
    try {
      const r = await getSatelliteSwitches(
        lat,
        lon,
        from,
        to,
        step || undefined,
        await getServingMask(),
      );
      if (!r) return { data: null, error: 'sat.tleUnavailable', reason: 'no-tle' };
      return { data: r };
    } catch (e) {
      return { data: null, error: (e as Error).message };
    }
  });

  // Persisted (DB-backed) switches over [from, to], each flagged confirmed or
  // predicted. Serves the dashboard markers after the move to continuous
  // monitoring: the background monitor (satellites/monitor.ts) predicts
  // switches, checks each against latency / SNR and writes them all to
  // sat_switch, so the dashboard reads the history here
  // instead of recomputing per request. No lat/lon (the monitor already used the
  // server-side observer position) and no agent token (operator-only data, same
  // sensitivity as the on-demand endpoint). `from` defaults to the ring span so a
  // bare call returns the chart window.
  app.get('/api/satellites/switches/history', { config: { access: 'read' } }, async (req) => {
    const q = req.query as { from?: string; to?: string };
    const to = Number(q.to ?? Date.now());
    const from = Number(q.from ?? to - 15 * 60_000);
    if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) {
      return { data: null, error: 'sat.needLatLon', reason: 'invalid-range' };
    }
    try {
      const rows = querySatSwitches(from, to, 5000);
      return {
        data: {
          switches: rows.map((r) => ({
            t: r.ts,
            noradId: r.norad_id,
            name: r.name,
            confirmed: r.confirmed !== 0,
          })),
          // The monitor idles without a site: say so, so the chart can tell
          // "no switches" apart from "not looking for any".
          observerSet: getObserverPos() !== null,
        },
      };
    } catch (e) {
      return { data: null, error: (e as Error).message };
    }
  });

  app.get('/api/tier', { config: { access: 'public' } }, async (req) => ({
    tier: currentTier(req),
  }));

  app.post('/api/auth/unlock', { config: { access: 'read' } }, async (req) => {
    const { password } = (req.body ?? {}) as { password?: string };
    return unlockExpert(password ?? '');
  });

  // Terminal position estimate (TLE -> SGP4 -> grid-search + LM least squares).
  // TTL-cached; the background timer refreshes; stale values are served + refreshed.
  app.get('/api/position', { config: { access: 'read' } }, async () => ({
    data: getPositionEstimate(),
  }));

  // On-demand refresh (recalc button); awaits a fresh estimate.
  app.post('/api/position/refresh', { config: { access: 'admin' } }, async () => {
    await requestPositionRefresh();
    return { data: getPositionEstimate() };
  });

  // IP geolocation — mode 2 ("IP geolocation") of the settings lat/lon picker. Proxies
  // a free no-key geocoder (ip-api.com) server-side with no IP in the path, so
  // ip-api geolocates the caller's public IP — in practice this server's WAN
  // egress (the browser is usually on the same LAN/localhost, so the server WAN
  // is the only geolocatable caller IP). The Starlink router's WAN IPv6 was
  // tried (wifiGetStatus.ipv6WanAddresses) but it geolocates to the Starlink
  // POP, not the terminal's site, so caller-IP is closer to the real spot. Free
  // endpoint is HTTP-only + no CORS -> proxy stays server-side. Honest on miss.
  app.get('/api/locate/ip', { config: { access: 'read' } }, async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8_000);
    try {
      const res = await fetch(
        `http://ip-api.com/json/?fields=status,message,query,lat,lon,city,countryCode,timezone`,
        { signal: ctrl.signal, headers: { 'User-Agent': 'DishyWarden/0.1 (+starlink-monitor)' } },
      );
      if (!res.ok)
        return { data: null, error: 'locate.ipApiHttpFailed', errorParams: { status: res.status } };
      const j = (await res.json()) as {
        status?: string;
        message?: string;
        query?: string;
        lat?: number;
        lon?: number;
        city?: string;
        countryCode?: string;
        timezone?: string;
      };
      if (j.status !== 'success') return { data: null, error: j.message || 'ip-api failed' };
      return {
        data: {
          lat: j.lat,
          lon: j.lon,
          city: j.city,
          country: j.countryCode,
          ip: j.query,
          timezone: j.timezone,
          source: 'ip',
        },
      };
    } catch (e) {
      return { data: null, error: (e as Error).message };
    } finally {
      clearTimeout(timer);
    }
  });

  // Starlink router WiFi config (wifi_get_config over the router's LAN gRPC on
  // :9000, plaintext — a separate target from the dish). Exposes SSID/BSSID,
  // feeding the M7 wifi page and WiFi-based geolocation (mode 2 of the lat/lon
  // picker). Branches on method: agent → proxy the agent's /api/wifi/config
  // (already returns wifiConfig); grpc/ssh → the dedicated router runner (not
  // the shared dish runner) so the call never queues behind the 1s status poll.
  // Bring-up: runs the full RPC (25s) so real grpcurl stderr surfaces for an
  // unreachable router — re-cap with withTimeout once stable.
  app.get('/api/wifi/config', { config: { access: 'read' } }, async () => {
    const spec = deviceRegistry.getActiveSpec();
    if (!spec) return { data: null, error: 'errmock.wifiConfig' };
    if (spec.method === 'agent') {
      try {
        const s = agentSpecOrThrow();
        return { data: await agentFetch(s, '/api/wifi/config', await ensureRemoteGroupActive(s)) };
      } catch (e) {
        return { data: null, error: (e as Error).message };
      }
    }
    try {
      // grpc/ssh → the shared TTL-cached wifiConfigProvider (one fetch / 60 s,
      // shared with the collector's persistWifiConfig). The agent branch above
      // proxies the agent's /api/wifi/config instead.
      const data = await wifiConfigProvider();
      return { data };
    } catch (e) {
      return { data: null, error: (e as Error).message };
    }
  });

  // Persisted wifi config history (wifiGetConfig snapshots written by the
  // collector's persistWifiConfig, deduped so a row is written only on a real
  // config change — SSID rename, mesh node added, etc.). Returns {ts,
  // payload_json} rows; query SSID/BSSID via json_extract on payload_json.
  // Mirrors /api/router/status/history: ?from=&to=&limit=.
  app.get('/api/wifi/config/history', { config: { access: 'read' } }, async (req) => {
    const q = req.query as { from?: string; to?: string; limit?: string };
    const to = Number(q.to ?? Date.now());
    const from = Number(q.from ?? to - 3_600_000); // default last 1h
    const limit = Number(q.limit ?? 5000);
    return { data: queryWifiConfigRange(from, to, limit) };
  });

  // M9 queue/QoS params (HTB/CAKE) from the router's get_status
  // (wifiGetStatus.config.wanAckSuppression). The dish's get_status has no such
  // fields; the router does. Branches on method: agent → proxy the agent's
  // /api/router/queue (already extracts wanAckSuppression); grpc/ssh → the
  // cached router-status provider — one fetch per 30 s shared with future
  // M6/M7/clients endpoints (the "merge mergeable data into one call" rule),
  // stale-on-error, never fabricated. The dedicated router link + its exec
  // timeout cap the cold first fetch.
  app.get('/api/router/queue', { config: { access: 'read' } }, async () => {
    const spec = deviceRegistry.getActiveSpec();
    if (!spec) return { data: null, error: 'errmock.queue' };
    if (spec.method === 'agent') {
      try {
        const s = agentSpecOrThrow();
        return { data: await agentFetch(s, '/api/router/queue', await ensureRemoteGroupActive(s)) };
      } catch (e) {
        return { data: null, error: (e as Error).message };
      }
    }
    type WanAckSuppression = {
      htbAckQueueRate?: number;
      htbAckQueueCeil?: number;
      cakeQueueBandwidth?: number;
      cakeAckFilterAggressive?: boolean;
    };
    let r: unknown;
    try {
      r = await routerStatusProvider();
    } catch (e) {
      return { data: null, error: (e as Error).message };
    }
    const wan = (
      r as { wifiGetStatus?: { config?: { wanAckSuppression?: WanAckSuppression } } } | undefined
    )?.wifiGetStatus?.config?.wanAckSuppression;
    if (!wan) return { data: null, error: 'router.noWanAck' };
    return {
      data: {
        htbAckQueueRate: wan.htbAckQueueRate,
        htbAckQueueCeil: wan.htbAckQueueCeil,
        cakeQueueBandwidth: wan.cakeQueueBandwidth,
        cakeAckFilterAggressive: wan.cakeAckFilterAggressive,
      },
    };
  });

  // Persisted router status history (wifiGetStatus snapshots written by the
  // collector's persistRouter every collection interval, deduped ~1 row / real fetch).
  // Returns {ts, payload_json} rows; query specific fields via json_extract on
  // payload_json. Mirrors /api/obstruction/history: ?from=&to=&limit=.
  app.get('/api/router/status/history', { config: { access: 'read' } }, async (req) => {
    const q = req.query as { from?: string; to?: string; limit?: string };
    const to = Number(q.to ?? Date.now());
    const from = Number(q.from ?? to - 3_600_000); // default last 1h
    const limit = Number(q.limit ?? 5000);
    return { data: queryRouterStatusRange(from, to, limit) };
  });

  // Raw gRPC developer view (transparent; read-only). Returns the unparsed
  // get_status + get_device_info JSON for the raw-JSON viewer. 5 s memo so the
  // panel does not hammer the link. Branches on the active method:
  //   mock  -> hint (no live data)
  //   agent -> proxy the agent's /api/raw (already {get_status, get_device_info})
  //   grpc/ssh -> grpcurl over the dish runner, both RPCs in parallel + capped
  // Each RPC is capped so a blocking call can never hang the view or starve
  // the 1 s collector that shares the SSH link.
  let rawCache: { ts: number; data: unknown } | null = null;
  app.get('/api/raw', { config: { access: 'read' } }, async () => {
    const now = Date.now();
    if (rawCache && now - rawCache.ts < 5_000) return { data: rawCache.data };
    const spec = deviceRegistry.getActiveSpec();
    const out: Record<string, unknown> = {};
    if (!spec) {
      out.note = 'errmock.raw';
    } else if (spec.method === 'agent') {
      try {
        const s = agentSpecOrThrow();
        Object.assign(out, await agentFetch(s, '/api/raw', await ensureRemoteGroupActive(s)));
      } catch (e) {
        out.error = (e as Error).message;
      }
    } else {
      const runner = deviceRegistry.getRunner('dish');
      const [statusResponse, deviceInfoResponse] = await Promise.all([
        withTimeout(runner.getStatus(), 8_000, 'get_status'),
        withTimeout(runner.call({ get_device_info: {} }), 8_000, 'get_device_info'),
      ]);
      out.get_status = statusResponse;
      out.get_device_info = deviceInfoResponse;
    }
    rawCache = { ts: now, data: out };
    return { data: out };
  });

  // Expert-only example: raw gRPC debug entry
  app.get(
    '/api/debug/raw',
    { config: { access: 'read' }, preHandler: requireTier('expert') },
    async () => ({
      data: 'raw grpc debug endpoint (expert only)',
    }),
  );

  // Traceroute — running and parsing live in collector/traceroute.ts, shared by
  // this manual endpoint and the timer (including the 5-minute cache). This route
  // only gates on "is it enabled" and fills in the default target.
  app.get('/api/tools/traceroute', { config: { access: 'read' } }, async (req, reply) => {
    // Route tracing is a network probe type (settings > alerting > probes). A
    // trace sends probes outward, is slow and may trip carrier policies, so the
    // manual run here is allowed only once such a probe exists and is enabled —
    // that probe is the operator's "yes, trace routes". Otherwise 403 rather
    // than a silent empty result, so the frontend can say where to add one.
    const probe = getProbes().find((p) => p.type === 'traceroute' && p.enabled);
    if (!probe) {
      reply.code(403);
      return { error: 'traceroute.disabled' };
    }
    const q = req.query as { target?: string; maxHops?: string };
    // No target given: trace to the probe's target.
    const hops = await runTraceroute(q.target || probe.target, Number(q.maxHops ?? 15));
    return { data: hops };
  });

  // Latest trace result (from either the manual or the timed path; see lastStatus
  // in collector/traceroute.ts). Read-only cache, no probes sent, so no gate is
  // needed — the diagnostics page fetches it on entry to fill the card without a
  // button click. data is null when there is no result yet.
  app.get('/api/tools/traceroute/last', { config: { access: 'read' } }, async () => ({
    data: getLastTraceroute(),
  }));

  // Updates (update/index.ts): the latest version comes from the npm registry.
  // check — look now; status — what the settings page shows; apply — install
  // the version found (stops the service, which comes back as the new version).
  // Reading is open like the other status routes; changing settings and
  // installing are loopback-only: they replace the program on this machine.
  app.get('/api/update/check', { config: { access: 'read' } }, async () => {
    const c = await checkForUpdate();
    return { data: { ...c, installKind: installKind() } };
  });
  app.get('/api/update/status', { config: { access: 'read' } }, async () => ({
    data: updateStatus(),
  }));
  app.put('/api/config/update', { config: { access: 'local' } }, async (req) => {
    const body = (req.body ?? {}) as { auto?: unknown };
    setUpdateSettings({ auto: typeof body.auto === 'boolean' ? body.auto : undefined });
    return { data: getUpdateSettings() };
  });
  app.post('/api/update/apply', { config: { access: 'local' } }, async () => {
    // Look again first: the button may be pressed long after the last check.
    await checkForUpdate();
    const r = startUpgrade();
    return r.started ? { data: { started: true } } : { data: null, error: r.error };
  });

  // Encrypted heartbeat reporting (dead-man switch), driven by
  // collector/heartbeat.ts, which re-reads these app_config keys every tick so a
  // PUT applies with no restart. The register message carries the site's IP (not
  // its lat/lon), so GET (which any LAN client may read) exposes only the settings and
  // status; the contacts are addresses, not secrets. `hasKey` tells the UI when
  // no server public key is configured and reporting cannot work.
  app.get('/api/config/heartbeat', { config: { access: 'read' } }, async () => {
    let hasKey = false;
    try {
      // Registration is always on, so the key is fetched from the server on demand.
      hasKey = (await ensureServerKey(heartbeatUrl())) != null;
    } catch {
      /* malformed key — report as missing */
    }
    return {
      data: {
        url: heartbeatUrl(),
        // The device ID of the active device group, derived from its dish's
        // gRPC device ID: null without a group or before the dish answered.
        deviceId: getActiveDevice()?.code ?? null,
        deviceGroup: getActiveDevice()?.name ?? null,
        interval: heartbeatIntervalS(),
        notify: getHeartbeatNotify(),
        // Where the cloud notifies: taken from the push channels; empty when
        // push is off or no channel has an email address / https webhook.
        // Empty too while cloud heartbeat detection is off.
        effectiveContacts: getHeartbeatNotify().offline ? effectiveHeartbeatContacts() : {},
        hasKey,
        // off | verified | mismatch | pending (see collector/heartbeat.ts)
        keyCheck: serverKeyCheck(),
        status: getHeartbeatStatus(),
      },
    };
  });

  app.put('/api/config/heartbeat', { config: { access: 'admin' } }, async (req) => {
    const body = (req.body ?? {}) as {
      interval?: number;
      notify?: { offline?: boolean };
    };
    // Where the cloud notifies is not saved here: it is taken from the push
    // channels (effectiveHeartbeatContacts).
    let notifyJson: string | undefined;
    if (body.notify !== undefined) {
      notifyJson = JSON.stringify({
        offline: body.notify.offline === true,
      });
    }
    if (body.interval !== undefined) {
      const n = Number(body.interval);
      setConfig(
        'heartbeat_interval',
        String(Number.isFinite(n) ? Math.max(10, Math.min(Math.trunc(n), 3600)) : 60),
      );
    }
    if (notifyJson !== undefined) setConfig('heartbeat_notify', notifyJson);
    // Registration is always on: re-register now so the notify choices and
    // the push contacts reach the cloud server at once. The settings are saved
    // either way; the result is reported.
    return { data: { ok: true, register: canRegister() ? await registerNow() : null } };
  });

  // The language picked in the browser, reported by the page on load and on every
  // pick. Local alert pushes (email/webhook, alerts/push.ts pushLang) and the cloud
  // server's notifications (heartbeat/payload.ts cloudLang) are written in it; a
  // change re-registers at once so the next cloud email uses it.
  app.put('/api/config/ui-lang', { config: { access: 'admin' } }, async (req) => {
    const lang = ((req.body ?? {}) as { lang?: unknown }).lang;
    if (!isNotifyLang(lang)) return { data: null, error: 'validation.notifyLang' };
    if (getConfig('ui_lang') !== lang) {
      setConfig('ui_lang', lang);
      setPushUiLang(lang);
      if (canRegister()) void registerNow().catch(() => null);
    }
    return { data: { ok: true } };
  });

  // Send one encrypted test message (registering first if needed). The server
  // must accept type "test" without counting it as a liveness heartbeat.
  app.post('/api/tools/heartbeat/test', { config: { access: 'admin' } }, async () => {
    const url = heartbeatUrl();
    if (!isAllowedHeartbeatUrl(url)) return { data: null, error: 'validation.hbUrl' };
    try {
      if (!(await ensureServerKey(url))) return { data: null, error: 'hb_nokey' };
    } catch {
      return { data: null, error: 'hb_nokey' };
    }
    const r = await sendTestHeartbeat(url);
    return { data: { ok: r.ok, status: r.status, error: r.error } };
  });

  // Health check of the heartbeat server (its GET /healthz). Works without the
  // server key, so it answers "is the address right and reachable" on its own.
  app.post('/api/tools/heartbeat/health', { config: { access: 'admin' } }, async () => {
    const url = heartbeatUrl();
    if (!isAllowedHeartbeatUrl(url)) return { data: null, error: 'validation.hbUrl' };
    return { data: await checkHeartbeatHealth(url) };
  });

  // Probes — active checks of one network layer each (ping / dns / dns_dual /
  // tls), defined here and run by the scheduler in probes/. Definitions are one
  // JSON list in app_config; every write is validated (a ping target becomes an
  // argument to the system ping binary) and re-applied to the scheduler at once.
  // Reads are 'read' like the other status routes; writes and on-demand runs are
  // 'admin', since a probe makes this server open connections on request.
  app.get('/api/probes', { config: { access: 'read' } }, async () => {
    const states = new Map(getProbeStates().map((s) => [s.probeId, s]));
    return {
      data: getProbes().map((p) => ({
        ...p,
        state: states.get(p.id) ?? {
          probeId: p.id,
          last: null,
          reachable: false,
          consecutiveFailures: 0,
        },
      })),
    };
  });

  app.post('/api/probes', { config: { access: 'admin' } }, async (req) => {
    const probes = getProbes();
    if (probes.length >= MAX_PROBES) return { data: null, error: 'validation.probeLimit' };
    const taken = new Set(probes.map((p) => p.id));
    let id: string;
    do id = 'p' + randomBytes(4).toString('hex');
    while (taken.has(id));
    const v = validateProbe((req.body ?? {}) as Record<string, unknown>, id);
    if (!v.ok) return { data: null, error: v.error };
    setProbes([...probes, v.probe]);
    reloadProbes();
    return { data: v.probe };
  });

  // Add the recommended starter probes that are not there yet (same type and
  // target counts as there). Safe to call again: it adds nothing twice.
  app.post('/api/probes/recommended', { config: { access: 'admin' } }, async () => {
    const probes = getProbes();
    const taken = new Set(probes.map((p) => p.id));
    const added: typeof probes = [];
    for (const preset of RECOMMENDED_PROBES) {
      if (probes.some((p) => p.type === preset.type && p.target === preset.target)) continue;
      if (probes.length + added.length >= MAX_PROBES) break;
      let id: string;
      do id = 'p' + randomBytes(4).toString('hex');
      while (taken.has(id));
      taken.add(id);
      const v = validateProbe(preset, id);
      if (v.ok) added.push(v.probe);
    }
    if (added.length) {
      setProbes([...probes, ...added]);
      reloadProbes();
    }
    return { data: { added: added.length } };
  });

  app.put('/api/probes/:id', { config: { access: 'admin' } }, async (req) => {
    const { id } = req.params as { id: string };
    const probes = getProbes();
    const idx = probes.findIndex((p) => p.id === id);
    if (idx < 0) return { data: null, error: 'probe.notFound' };
    // A partial body edits the stored probe; the merged result is validated as a whole.
    const v = validateProbe(
      { ...probes[idx], ...((req.body ?? {}) as Record<string, unknown>) },
      id,
    );
    if (!v.ok) return { data: null, error: v.error };
    probes[idx] = v.probe;
    setProbes(probes);
    reloadProbes();
    return { data: v.probe };
  });

  app.delete('/api/probes/:id', { config: { access: 'admin' } }, async (req) => {
    const { id } = req.params as { id: string };
    const probes = getProbes();
    if (!probes.some((p) => p.id === id)) return { data: null, error: 'probe.notFound' };
    setProbes(probes.filter((p) => p.id !== id));
    reloadProbes();
    return { data: { ok: true } };
  });

  // Run one probe now, outside its schedule, and return the result.
  app.post('/api/probes/:id/run', { config: { access: 'admin' } }, async (req) => {
    const { id } = req.params as { id: string };
    const result = await runProbeNow(id);
    return result ? { data: result } : { data: null, error: 'probe.notFound' };
  });

  // One probe's stored results (default: the last 24 h).
  app.get('/api/probes/:id/history', { config: { access: 'read' } }, async (req) => {
    const { id } = req.params as { id: string };
    const q = req.query as { from?: string; to?: string; limit?: string };
    const to = Number(q.to ?? Date.now());
    const from = Number(q.from ?? to - 24 * 3600_000);
    const limit = Math.max(1, Math.min(Number(q.limit ?? 5000) || 5000, 20_000));
    if (!Number.isFinite(from) || !Number.isFinite(to)) return { data: [] };
    return { data: queryProbeResults(id, from, to, limit) };
  });

  // Unified dashboard endpoint — returns status + aggregate stats + fault counts
  // in one call so the frontend doesn't need multiple round-trips.
  app.get('/api/dashboard', { config: { access: 'read' } }, async () => {
    try {
      const status = getLatestStatus();
      const stats = getDashboardStats();
      // Per-module fault counts with severity breakdown. Module classification
      // is the shared classifyAlert() (single source of truth with /api/alerts/*).
      // NOTE: this counts every fault that FIRED in the window, recovered or
      // not — it's a 24h fault tally, not a live count. Skipping state
      // 'resolved' only drops the second row of a pair; the firing row of an
      // already-recovered fault still counts. Anything that needs "how many
      // are wrong right now" must use activeCount below instead.
      const alerts = queryAlerts(Date.now() - 24 * 3600_000, 200);
      const faultCounts: Record<
        string,
        { critical: number; warning: number; info: number; total: number }
      > = {};
      for (const m of FAULT_MODULES) {
        faultCounts[m] = { critical: 0, warning: 0, info: 0, total: 0 };
      }
      for (const a of alerts) {
        // A resolved row is the second half of a fault already counted by its firing row.
        if (a.state === 'resolved') continue;
        const bucket = faultCounts[classifyAlert(a.type).module];
        if (bucket) {
          bucket[normalizeSeverity(a.severity, a.type)]++;
          bucket.total++;
        }
      }
      // Faults live RIGHT NOW: one per unresolved fault in the lifecycle registry,
      // minus the ones marked as false positives — the same number the alert
      // page's "active" tile shows, independent of any time window.
      const activeCount = activeAlertCount();
      // `status` is the last SUCCESSFUL poll, kept in memory while gRPC / SSH
      // polls keep failing — on its own it reads "ONLINE, uptime > 0" forever.
      // Say how old it is so the overview can stop calling a dead link healthy.
      const stale = assessStaleness(status?.ts ?? null, Date.now(), resolveIntervalMs());
      return { data: { status, stats, faultCounts, activeCount, stale } };
    } catch (e) {
      return { data: null, error: (e as Error).message };
    }
  });

  // Dashboard aggregate stats (fault count, reboot count, boot time).
  // Everything the live dashboard draws over a time window, from one source so
  // the charts, the status strip and the "data is stale" banner agree: bucketed
  // samples, the stretches without data, the status blocks, the age of the
  // newest sample and a 24 h summary (availability / outages / traffic).
  app.get('/api/dashboard/timeline', { config: { access: 'read' } }, async (req) => {
    const q = req.query as { from?: string; to?: string; points?: string; slots?: string };
    try {
      const now = Date.now();
      const num = (v: string | undefined, fallback: number) => {
        const n = Number(v);
        return v !== undefined && Number.isFinite(n) ? n : fallback;
      };
      const to = Math.min(num(q.to, now), now);
      const from = Math.min(num(q.from, to - 3_600_000), to - 60_000);
      const maxPoints = Math.min(720, Math.max(30, Math.round(num(q.points, 360))));
      const intervalMs = resolveIntervalMs();
      const bucketMs = pickBucketMs(to - from, intervalMs, maxPoints);
      const toleranceMs = gapToleranceMs(intervalMs, bucketMs);
      const points = queryTimeline(from, to, bucketMs);
      const gaps = findGaps(points, from, to, bucketMs, toleranceMs);
      // A block never covers less than one bucket, or empty blocks would alternate with full ones.
      const slots = Math.max(
        1,
        Math.min(Math.round(num(q.slots, 48)), 120, Math.floor((to - from) / bucketMs)),
      );
      const { highLatencyMs, highPacketLoss } = getRuleConfig().thresholds;
      return {
        data: {
          from,
          to,
          bucketMs,
          intervalMs,
          toleranceMs,
          points,
          gaps,
          strip: buildStatusSlots(points, gaps, from, to, slots, { highLatencyMs, highPacketLoss }),
          stale: assessStaleness(latestMetricTs(), now, intervalMs),
          summary: dashboardSummary(now, intervalMs),
        },
      };
    } catch (e) {
      return { data: null, error: (e as Error).message };
    }
  });
  app.get('/api/dashboard/stats', { config: { access: 'read' } }, async () => {
    try {
      return { data: getDashboardStats() };
    } catch (e) {
      return { data: null, error: (e as Error).message };
    }
  });

  // Recent alerts for the dashboard faults panel, as the same occurrences as
  // /api/alerts/range (see alerts/occurrences.ts) so both tables render from one
  // shape instead of the frontend carrying its own copy of the type -> label lookup.
  app.get('/api/alerts', { config: { access: 'read' } }, async (req) => {
    const q = req.query as { limit?: string; since?: string };
    const limit = Math.min(Number(q.limit ?? 50), 200);
    const since = Number(q.since ?? Date.now() - 24 * 3600_000);
    try {
      // A fault can take two rows (firing + resolved), so over-fetch before folding.
      const rows = queryAlerts(since, limit * 2);
      return {
        data: buildOccurrences(rows, listActiveAlerts(), listAlertSnoozes()).slice(0, limit),
      };
    } catch (e) {
      return { data: [], error: (e as Error).message };
    }
  });

  // --- fault alarm page — time-range queryable fault views ---

  // Fault list with time-range + optional type/severity filters, as occurrences
  // (one row per fault, status active | resolved; see alerts/occurrences.ts)
  // carrying module/type/cause/solution i18n keys resolved by the frontend t().
  // Mirrors /api/history's from/to pattern. cause/solution are derived at query
  // time so updating classifyAlert updates historical events too.
  app.get('/api/alerts/range', { config: { access: 'read' } }, async (req) => {
    const q = req.query as {
      from?: string;
      to?: string;
      limit?: string;
      type?: string;
      severity?: string;
    };
    const to = Number(q.to ?? Date.now());
    const from = Number(q.from ?? to - 24 * 3600_000);
    // Cap high enough that the fault list's client-side module/severity filters
    // (applied after this fetch) still see a representative set — the table is
    // paginated, and a human rarely scans past a few thousand rows.
    const limit = Math.min(Number(q.limit ?? 5000), 5000);
    try {
      return { data: occurrencesInRange(from, to, limit, q.type, q.severity) };
    } catch (e) {
      return { data: [], error: (e as Error).message };
    }
  });

  // The nav badge number, on its own: cheap enough to poll from any page, so the
  // badge does not depend on the dashboard having been loaded recently.
  app.get('/api/alerts/active-count', { config: { access: 'read' } }, async () => ({
    data: { active: activeAlertCount() },
  }));

  // --- snooze + false-positive marking ---
  // Snooze mutes the notifications of one alert type on the active device (the
  // alert is still recorded and shown). Reads are gated like the alert list;
  // writes are 'admin', since muting alerts is an operator decision.
  /** Which scope a type's snooze lives in: the server scope for probe and
   *  relay alerts (they belong to no device), otherwise the active device group. */
  const snoozeScope = (type: string): string | null =>
    PROBE_ALERT_TYPES.has(type) || type.startsWith('relay_')
      ? SERVER_SCOPE
      : (deviceRegistry.getActiveSpec()?.groupId ?? null);

  app.get('/api/alerts/snoozes', { config: { access: 'read' } }, async () => ({
    data: listAlertSnoozes(),
  }));

  app.post('/api/alerts/snooze', { config: { access: 'admin' } }, async (req) => {
    const body = (req.body ?? {}) as { type?: unknown; mode?: unknown; durationMs?: unknown };
    const type = typeof body.type === 'string' ? body.type.trim() : '';
    const scope = snoozeScope(type);
    const isActive = listActiveAlerts().some(
      (a) => a.type === type && (a.device_id ?? null) === scope,
    );
    const v = buildSnooze(body, scope, isActive);
    if (!v.ok) return { data: null, error: v.error };
    upsertAlertSnooze(v.row);
    return { data: v.row };
  });

  app.delete('/api/alerts/snooze', { config: { access: 'admin' } }, async (req) => {
    const type = ((req.query as { type?: string }).type ?? '').trim();
    const removed = deleteAlertSnooze(snoozeKey(snoozeScope(type), type));
    return { data: { removed } };
  });

  // Label one alert_event row as a false positive (or clear the label). The
  // lifecycle is untouched: the alert stays in the log, flagged, and is left out
  // of the summary counts. Marking an alert that is still firing also snoozes it
  // until it resolves — the operator has said it is not real, so stop pushing it.
  app.post('/api/alerts/:id/false-positive', { config: { access: 'admin' } }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const value = ((req.body ?? {}) as { value?: unknown }).value !== false;
    const event = Number.isInteger(id) ? getAlertEvent(id) : null;
    if (!event) return { data: null, error: 'alert.notFound' };
    setAlertFalsePositive(id, value);
    let snoozed = false;
    if (value) {
      const stillFiring = listActiveAlerts().find((a) => a.fired_id === id);
      if (stillFiring) {
        const v = buildSnooze(
          { type: stillFiring.type, mode: 'until_resolved' },
          stillFiring.device_id ?? null,
          true,
        );
        if (v.ok) {
          upsertAlertSnooze(v.row);
          snoozed = true;
        }
      }
    }
    return { data: { id, falsePositive: value, snoozed } };
  });

  // Time-bucketed fault-event count (fault event trend), split by module + severity.
  // Mirrors /api/history's buckets param — long ranges aggregate into N buckets.
  app.get('/api/alerts/agg', { config: { access: 'read' } }, async (req) => {
    const q = req.query as { from?: string; to?: string; buckets?: string };
    const to = Number(q.to ?? Date.now());
    const from = Number(q.from ?? to - 24 * 3600_000);
    const buckets = Number(q.buckets ?? 800);
    try {
      return { data: queryAlertsAgg(from, to, buckets) };
    } catch (e) {
      return { data: [], error: (e as Error).message };
    }
  });

  // Fault-duration / availability (fault rate stats) from dish_history packet-loss.
  // % available + unavailable ms per time bucket; threshold configurable
  // (default 1.0 = a fully-dropped second counts as an outage second).
  app.get('/api/alerts/availability', { config: { access: 'read' } }, async (req) => {
    const q = req.query as { from?: string; to?: string; buckets?: string; threshold?: string };
    const to = Number(q.to ?? Date.now());
    const from = Number(q.from ?? to - 24 * 3600_000);
    const buckets = Number(q.buckets ?? 800);
    const threshold = Number(q.threshold ?? 1.0);
    try {
      return { data: queryAvailability(from, to, buckets, threshold) };
    } catch (e) {
      return { data: [], error: (e as Error).message };
    }
  });

  // Fault summary counts (fault stats) — per-module × severity grid over a time
  // range. Mirrors the dashboard's faultCounts but with a from/to filter the
  // dashboard lacks (it's always last-24h).
  app.get('/api/alerts/stats', { config: { access: 'read' } }, async (req) => {
    const q = req.query as { from?: string; to?: string };
    const to = Number(q.to ?? Date.now());
    const from = Number(q.from ?? to - 24 * 3600_000);
    try {
      const rows = queryAlertsRange(from, to, 10000);
      const stats: Record<
        string,
        { critical: number; warning: number; info: number; total: number }
      > = {};
      for (const m of FAULT_MODULES) {
        stats[m] = { critical: 0, warning: 0, info: 0, total: 0 };
      }
      for (const r of rows) {
        // Count each fault once: skip the resolved half of a firing/resolved pair.
        if (r.state === 'resolved') continue;
        const bucket = stats[classifyAlert(r.type).module];
        if (bucket) {
          bucket[normalizeSeverity(r.severity, r.type)]++;
          bucket.total++;
        }
      }
      return { data: stats };
    } catch (e) {
      return { data: null, error: (e as Error).message };
    }
  });

  // Alert-centre summary tiles, counted over the same occurrences the table lists
  // (one per fault, in the selected time window) so each tile matches its filter:
  //   active   — occurrences still live
  //   critical — occurrences with severity critical, active or resolved
  //   resolved — occurrences no longer live (incl. point-in-time events)
  // Plus activeBySeverity / resolvedBySeverity (each status split critical |
  // warning | info) and byModule (the same split per fault module). Unlike
  // /api/alerts/stats, which tallies raw rows across both statuses, this counts
  // occurrences — see alerts/occurrences.ts summarizeOccurrences().
  app.get('/api/alerts/summary', { config: { access: 'read' } }, async (req) => {
    const q = req.query as { from?: string; to?: string };
    const to = Number(q.to ?? Date.now());
    const from = Number(q.from ?? to - 24 * 3600_000);
    try {
      const list = occurrencesInRange(from, to, 10000);
      return { data: summarizeOccurrences(list) };
    } catch (e) {
      return { data: null, error: (e as Error).message };
    }
  });

  // System config — get/set refresh interval (applied to collector polling).
  // Alert rules: thresholds + per-rule enable. GET lists every rule with its
  // default and effective state; PUT merges the given thresholds / enabled map
  // into the stored config (out-of-range values fall back to defaults) and the
  // collector picks it up on its next sample.
  const ruleConfigView = () => {
    const cfg = getRuleConfig();
    return {
      thresholds: cfg.thresholds,
      rules: listRules().map((r) => ({ ...r, enabled: isRuleEnabled(r, cfg) })),
    };
  };
  app.get('/api/config/alert-rules', { config: { access: 'read' } }, async () => ({
    data: ruleConfigView(),
  }));

  app.put('/api/config/alert-rules', { config: { access: 'admin' } }, async (req) => {
    const body = (req.body ?? {}) as { thresholds?: unknown; enabled?: unknown };
    const cur = getRuleConfig();
    const asRecord = (v: unknown): Record<string, unknown> =>
      v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {};
    setRuleConfig(
      parseRuleConfig({
        thresholds: { ...cur.thresholds, ...asRecord(body.thresholds) },
        enabled: { ...cur.enabled, ...asRecord(body.enabled) },
      }),
    );
    reloadAlertRuleConfig();
    return { data: ruleConfigView() };
  });

  app.get('/api/config/refresh', { config: { access: 'read' } }, async () => {
    const v = getConfig('refresh_interval_ms');
    return { data: { intervalMs: v ? Number(v) : null } };
  });

  app.put('/api/config/refresh', { config: { access: 'admin' } }, async (req) => {
    const b = (req.body ?? {}) as { intervalMs?: number };
    const ms = Number(b.intervalMs ?? 30000);
    if (!Number.isFinite(ms) || ms < 1000 || ms > 300_000) {
      return { data: null, error: 'validation.intervalMsRange' };
    }
    setConfig('refresh_interval_ms', String(ms));
    // Update the collector's polling interval dynamically
    const { updateCollectorInterval } = await import('../collector/index.js');
    updateCollectorInterval(ms);
    return { data: { intervalMs: ms } };
  });

  // Observer position (lat/lon of the terminal site). The dish gRPC exposes no
  // position and no serving-satellite ID, so the background sat-switch monitor
  // needs an observer site to predict handovers from orbital geometry. The
  // settings page (and dashboard, on load) sync the browser's sl-lat/sl-lon
  // here; the monitor reads it via getConfig('observer_lat'/'observer_lon').
  // Mirrors /api/config/refresh's validate→setConfig→no-hot-apply shape (the
  // monitor picks up the new position on its next 30s cycle). Persisted in the
  // app_config KV table, so it survives restarts and is shared across clients.
  app.get('/api/config/observer', { config: { access: 'read' } }, async () => {
    const lat = getConfig('observer_lat');
    const lon = getConfig('observer_lon');
    return {
      data: {
        lat: lat != null && Number.isFinite(Number(lat)) ? Number(lat) : null,
        lon: lon != null && Number.isFinite(Number(lon)) ? Number(lon) : null,
      },
    };
  });

  app.put('/api/config/observer', { config: { access: 'admin' } }, async (req) => {
    const b = (req.body ?? {}) as { lat?: number; lon?: number };
    const lat = Number(b.lat);
    const lon = Number(b.lon);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180
    ) {
      return { data: null, error: 'sat.needLatLon', reason: 'invalid-position' };
    }
    setConfig('observer_lat', String(lat));
    setConfig('observer_lon', String(lon));
    return { data: { lat, lon } };
  });

  // Data retention — max age (days) of stored time-series rows (metric_raw +
  // alert_event + obstruction_stats + position_estimate). 0 /
  // unset = keep forever (the safe default). PUT applies immediately (prunes
  // old rows now) and a periodic timer in index.ts keeps it trimmed afterward.
  app.get('/api/config/retention', { config: { access: 'read' } }, async () => {
    const v = getConfig('retention_days');
    const days = v ? Number(v) : 0;
    return { data: { retentionDays: Number.isFinite(days) && days > 0 ? days : 0 } };
  });

  app.put('/api/config/retention', { config: { access: 'admin' } }, async (req) => {
    const b = (req.body ?? {}) as { retentionDays?: number };
    const days = Number(b.retentionDays ?? 0);
    if (!Number.isFinite(days) || days < 0 || days > 3650) {
      return { data: null, error: 'validation.retentionDaysRange' };
    }
    setConfig('retention_days', String(days));
    // Apply now so the operator sees old data go; the timer keeps it trimmed.
    if (days > 0) {
      const { maybePruneOldData } = await import('../db/dao.js');
      maybePruneOldData();
    }
    return { data: { retentionDays: days } };
  });

  // --- alert-push notifications (email + webhook) ---
  // Stored as one JSON blob in app_config key 'notify_config' (mirrors
  // device_groups — no dedicated table). GET masks secrets (hasSmtpPassword /
  // hasSecret); PUT merges with edit-keep-on-blank secrets + assigns ids to new
  // channels, then hot-swaps the engine's in-memory cache. The test endpoint
  // forces a synthetic critical event through every channel (bypassing the
  // severity/DND/rate-limit gates) so the operator can verify each channel end
  // to end. Access 'agent' — same level as device groups (this config holds
  // SMTP passwords + webhook secrets).
  app.get('/api/notifications', { config: { access: 'read' } }, async () => ({
    data: publicNotifyConfig(getNotifyConfig()),
  }));

  app.put('/api/notifications', { config: { access: 'admin' } }, async (req) => {
    const existing = getNotifyConfig();
    const merged = mergeNotifyConfig(existing, (req.body ?? {}) as Record<string, unknown>);
    // Assign an id to any channel the client sent without one (new channels).
    // Mirrors generateGroupId's collision-checked 8-hex id.
    const taken = new Set(merged.channels.filter((c) => c.id).map((c) => c.id));
    for (const c of merged.channels) {
      if (!c.id) {
        for (let i = 0; i < 32; i++) {
          const id = randomBytes(4).toString('hex');
          if (!taken.has(id)) {
            c.id = id;
            taken.add(id);
            break;
          }
        }
      }
    }
    const v = validateNotifyConfig(merged);
    if (!v.ok) return { data: null, error: v.error };
    setNotifyConfig(merged);
    setCachedNotifyConfig(merged); // hot-swap the engine cache (rebuilds transporters)
    return { data: publicNotifyConfig(merged) };
  });

  // Force a test push through every channel. Bypasses the noise gates so a
  // disabled config or a below-floor severity still sends — the point is to
  // verify each channel works. Returns per-channel ok/error for the UI. Does
  // NOT persist a test row to alert_event (test pushes aren't real faults).
  // Body { channelId } tests one stored channel; no body tests them all.
  // Offline queue status: how many notifications are waiting for the internet
  // to come back, and whether the engine currently believes it is reachable.
  app.get('/api/notifications/queue', { config: { access: 'read' } }, async () => ({
    data: notifyQueueStatus(),
  }));

  // Webhook template helper for the settings form: the variable list (no body),
  // or a render of the given template against sample values so the operator
  // sees the exact body — and any JSON error — before saving.
  app.get('/api/notifications/template', { config: { access: 'read' } }, async () => ({
    data: {
      variables: WEBHOOK_TEMPLATE_VARIABLES,
      maxLength: WEBHOOK_TEMPLATE_MAX_LENGTH,
      defaultTemplate: DEFAULT_WEBHOOK_TEMPLATE,
    },
  }));

  app.post('/api/notifications/template/preview', { config: { access: 'read' } }, async (req) => {
    const { template } = (req.body ?? {}) as { template?: unknown };
    if (typeof template !== 'string') return { data: null, error: 'validation.notifyTemplateJson' };
    const { problem, unknownVars, preview } = checkWebhookTemplate(template);
    return {
      data: {
        ok: problem === null,
        problem,
        unknownVars,
        preview,
        contentType: isJson(preview) ? 'application/json' : 'text/plain; charset=utf-8',
      },
    };
  });

  app.post('/api/notifications/test', { config: { access: 'admin' } }, async (req) => {
    const raw = (req.body as { channelId?: unknown } | null)?.channelId;
    const channelId = typeof raw === 'string' && raw ? raw : undefined;
    const ev = {
      ts: Date.now(),
      type: 'test',
      severity: 'critical' as const,
      payload_json: JSON.stringify({ test: true, source: 'manual' }),
    };
    const results = await dispatchAlert(ev, { force: true, channelId });
    return { data: { ok: true, results } };
  });

  /** Verify the active group's config with one real fetch. Dish status is NOT
   *  TTL-cached, so this is a live probe: SSH connect + grpcurl + dish RPC for
   *  ssh, a direct grpc-js RPC for grpc; agent HTTP reachability + by-name remote group for agent.
   *  Throws with a descriptive message if the config doesn't actually work, so
   *  the activate route can reject the switch and keep the previous group.
   *
   *  Timeout is 40s (was 20s) to accommodate first-time gRPC reflection which
   *  can take 10-20s + the actual get_status call. SSH is usually faster (~5s)
   *  but a cold SSH handshake over a slow link can also approach 10s. The user
   *  is waiting on the UI button, so a longer timeout is friendlier than a
   *  premature failure that forces a retry (which would succeed instantly on
   *  the cached reflection). */
  async function verifyGroupConfig(): Promise<void> {
    const spec = deviceRegistry.getActiveSpec();
    if (!spec) return; // mock / no group — nothing to verify (not reached for a DB group)
    const probe = createDishStatusProvider()();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const msg =
          spec.method === 'grpc'
            ? 'Activation timed out after 40s. If this is the first activation, gRPC reflection may need more time — please try again (it will be faster).'
            : 'Activation timed out after 40s. Check network connectivity and try again.';
        reject(new Error(msg));
      }, 40_000); // increased from 20s to 40s
    });
    try {
      await Promise.race([probe, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // --- device-group management (multi-site connection profiles) ---
  // Each group = {dish, router, method} + per-method creds. The active group
  // drives the DeviceRegistry (provider selection + runner build); no active
  // group => the collector stays idle (no env-fallback, no mock). Stored as
  // JSON in the app_config KV table (no dedicated table / migration). Add/edit
  // only PERSIST the config — they do NOT touch the live registry, so an edit
  // to the active group is staged but not applied until the user re-activates
  // (the active group's live config stays as it was at last activation).
  // Activate is the live hot-swap: it tentatively switches + rebuilds, VERIFYs
  // the config with one real fetch, and on failure reverts to the previous
  // active group so a broken config never takes the dashboard down. Validation
  // errors return Chinese strings.
  app.get('/api/devices', { config: { access: 'read' } }, async () => ({
    // activeIds: every group being collected; activeId: the default device
    // (kept for clients that know one active group only).
    data: {
      groups: getDeviceGroups().map(publicGroup),
      activeIds: getActiveDeviceGroupIds(),
      activeId: getDefaultDeviceGroupId(),
    },
  }));

  app.post('/api/devices', { config: { access: 'admin' } }, async (req) => {
    const groups = getDeviceGroups();
    const body = (req.body ?? {}) as Record<string, unknown>;
    const relay = resolveRelayFields(body, null);
    if (!relay.ok) return { data: null, error: relay.error };
    const input = { ...body } as Partial<DeviceGroup>;
    for (const f of RELAY_FIELDS) delete input[f];
    const v = validateDeviceGroup(
      { ...input, ...relay.fields },
      generateGroupId(new Set(groups.map((g) => g.id))),
      groups,
    );
    if (!v.ok) return { data: null, error: v.error };
    groups.push(v.group);
    setDeviceGroups(groups);
    // A newly added group is NOT active — persist only, no registry rebuild
    // (the active group is unchanged). The user activates it explicitly.
    return { data: publicGroup(v.group) };
  });

  app.put('/api/devices/:id', { config: { access: 'admin' } }, async (req) => {
    const id = (req.params as { id: string }).id;
    const groups = getDeviceGroups();
    const idx = groups.findIndex((g) => g.id === id);
    if (idx < 0) return { data: null, error: 'group.notFound' };
    // The active group can't be edited in place — the operator must deactivate
    // first (stop the runner, go idle), then edit, then re-activate (which
    // verifies the new config). Editing an active group would otherwise leave
    // the runner on the old config while the DB holds the new one — a
    // confusing intermediate state the deactivate→edit→activate flow avoids.
    // The frontend also disables the edit button on the active row.
    if (getActiveDeviceGroupIds().includes(id)) {
      return { data: null, error: 'group.deactivateFirst' };
    }
    const existing = groups[idx];
    const body = (req.body ?? {}) as Record<string, unknown>;
    const relay = resolveRelayFields(body, existing);
    if (!relay.ok) return { data: null, error: relay.error };
    const input = { ...body } as Partial<DeviceGroup>;
    for (const f of RELAY_FIELDS) delete input[f];
    // Secrets are masked in GET, so the edit form sends a secret only when the
    // user typed a new one. Merge: keep the stored password/key/passphrase when
    // the edit omits them (an edit touching only host:port must not wipe the
    // saved creds). The active auth mode decides which secret is kept; the
    // inactive one is cleared so a mode switch (password↔key) drops the old one.
    const mode: 'password' | 'key' =
      input.sshAuthMode === 'key' ? 'key' : (existing.sshAuthMode ?? 'password');
    const merged: Partial<DeviceGroup> = {
      ...existing,
      ...input,
      sshAuthMode: mode,
      sshUser: (input.sshUser ?? '').trim() || existing.sshUser,
      sshPassword:
        mode === 'password'
          ? typeof input.sshPassword === 'string' && input.sshPassword
            ? input.sshPassword
            : existing.sshPassword
          : undefined,
      sshPrivateKey:
        mode === 'key'
          ? typeof input.sshPrivateKey === 'string' && input.sshPrivateKey.trim()
            ? input.sshPrivateKey
            : existing.sshPrivateKey
          : undefined,
      sshPassphrase:
        mode === 'key'
          ? typeof input.sshPassphrase === 'string' && input.sshPassphrase
            ? input.sshPassphrase
            : existing.sshPassphrase
          : undefined,
      // Agent token edit-keep: a blank incoming token keeps the stored one; a
      // non-blank one replaces it. Undefined on non-agent methods.
      agentToken:
        typeof input.agentToken === 'string' && input.agentToken.trim()
          ? input.agentToken
          : existing.agentToken,
      ...relay.fields,
    };
    const v = validateDeviceGroup(merged, id, groups);
    if (!v.ok) return { data: null, error: v.error };
    groups[idx] = v.group;
    setDeviceGroups(groups);
    // Re-paired or switched to the LAN: the old key goes back to the site.
    if (existing.agentKeyId && existing.agentKeyId !== v.group.agentKeyId) {
      const old = storedRelaySpec(existing);
      if (old) void unpairQuietly(old);
      clearAgentPinMismatch(id);
      closeLive(id);
    }
    // Edit only PERSISTS the new config — no registry rebuild. If this group
    // is the active one, its live config stays as last activated until the user
    // re-activates (which verifies + applies). Prevents a half-edited/broken
    // config from disrupting the live dashboard on save.
    return { data: publicGroup(v.group) };
  });

  app.delete('/api/devices/:id', { config: { access: 'admin' } }, async (req) => {
    const id = (req.params as { id: string }).id;
    const groups = getDeviceGroups();
    const next = groups.filter((g) => g.id !== id);
    if (next.length === groups.length) return { data: null, error: 'group.notFound' };
    // Capture before mutation: an active group has to leave the active set and
    // the collector first; deleting a non-active group changes nothing running.
    const wasActive = getActiveDeviceGroupIds().includes(id);
    if (wasActive) deactivateDeviceGroup(id);
    setDeviceGroups(next);
    // A group paired through the relay gives its key back to the site.
    const paired = storedRelaySpec(groups.find((g) => g.id === id));
    if (paired) void unpairQuietly(paired);
    clearAgentPinMismatch(id);
    closeLive(id);
    deviceRegistry.rebuild();
    if (wasActive) {
      // The other active groups keep being collected.
      stopCollectingDevice(id);
      // Nothing watches this device any more: close its alerts so they stop
      // showing as active (no recovery is pushed — nothing recovered).
      closeDeviceAlerts(id, 'device_deleted');
    }
    return { data: { ok: true } };
  });

  // Trust the site's new certificate key (relay_pin_mismatch): the person
  // confirmed the fingerprint the site shows. The server looks again itself
  // and takes the key only if the site presents exactly that one now.
  app.post('/api/devices/:id/agent-pin', { config: { access: 'admin' } }, async (req) => {
    const id = (req.params as { id: string }).id;
    const pin = (req.body as { pin?: unknown } | undefined)?.pin;
    const groups = getDeviceGroups();
    const g = groups.find((x) => x.id === id);
    if (!g) return { data: null, error: 'group.notFound' };
    if (!g.agentUrl) return { data: null, error: 'pair.required' };
    let seen: string;
    try {
      seen = (await probeCertificate(new URL(g.agentUrl))).spki;
    } catch (e) {
      return {
        data: null,
        error: 'pair.unreachable',
        errorParams: { reason: (e as Error).message },
      };
    }
    if (typeof pin !== 'string' || pin !== seen)
      return { data: null, error: 'pair.pinNotSeen', errorParams: { actual: seen } };
    g.agentPin = pin;
    setDeviceGroups(groups);
    deviceRegistry.rebuild();
    clearAgentPinMismatch(id);
    closeLive(id);
    if (getActiveDeviceGroupIds().includes(id))
      runWithDevice(id, () => resolveAlert('relay_pin_mismatch'));
    console.log(`[agent] ${g.name}: now trusting the site's key ${pin}`);
    return { data: publicGroup(g) };
  });

  // Test a device group's connection without activating it. Returns detailed
  // diagnostic info to help the user troubleshoot before committing to activate.
  // The test is non-destructive: tentatively builds the group's runner, tries
  // one get_status call (60s timeout to account for first-time gRPC reflection),
  // then tears down without touching the active group. If the test succeeds the
  // user can activate confidently; if it fails the diagnostic details guide fixes.
  app.post('/api/devices/:id/test', { config: { access: 'admin' } }, async (req) => {
    const id = (req.params as { id: string }).id;
    const group = getDeviceGroups().find((g) => g.id === id);
    if (!group) return { data: null, error: 'group.notFound' };

    const startMs = Date.now();
    const diagnostics: Record<string, unknown> = {
      groupId: id,
      groupName: group.name,
      method: group.method,
      testStarted: new Date().toISOString(),
    };

    // The test runs in the scope of THIS group — the registry builds its runner
    // for it and the provider talks to it — without changing which groups are
    // active, so the running collector is not disturbed.
    return runWithDevice(id, async () => {
      try {
        if (group.method === 'grpc' || group.method === 'ssh') {
          diagnostics.dishTarget = `${group.dishHost}:${group.dishPort}`;
          diagnostics.routerTarget = `${group.routerHost}:${group.routerPort}`;
          if (group.method === 'ssh' && group.sshHost) {
            diagnostics.sshJumpHost = `${group.sshHost}:${group.sshPort || 22}`;
          }
        } else if (group.method === 'agent') {
          diagnostics.agentTarget = group.agentUrl ?? `${group.agentHost}:${group.agentPort}`;
        }

        // Test with a longer timeout (60s) to accommodate first-time gRPC reflection
        // which can take 10-20s. The real activate uses 20s (assumes reflection is
        // already cached on retry), but a test must survive the cold-start.
        const probe = createDishStatusProvider()();
        const timeout = new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error('connection test timed out after 60s')), 60_000);
        });

        const status = await Promise.race([probe, timeout]);
        const elapsedMs = Date.now() - startMs;

        // Success: the group can reach the dish and parse a response.
        diagnostics.success = true;
        diagnostics.elapsedMs = elapsedMs;
        diagnostics.deviceId = status.deviceId || null;
        diagnostics.uptimeS = status.uptimeS || null;
        diagnostics.downlinkBps = status.downlinkBps || null;

        return {
          data: {
            ok: true,
            message: { key: 'connTest.passed', params: { sec: (elapsedMs / 1000).toFixed(1) } },
            diagnostics,
          },
        };
      } catch (e) {
        const err = e as Error;
        const elapsedMs = Date.now() - startMs;
        diagnostics.success = false;
        diagnostics.elapsedMs = elapsedMs;
        diagnostics.error = err.message;

        // Categorize the error to guide the user toward a fix.
        // The suggestion is an i18n key plus params so the frontend renders it in
        // the user's language (see tf() in i18n.js).
        let category = 'unknown';
        let suggestion: { key: string; params?: Record<string, string> } | null = null;
        const msg = err.message.toLowerCase();

        // SSH transport failure FIRST: the TCP connection was made but the SSH
        // protocol never got going (wrong port, not an sshd, dropped pre-auth).
        // This has to precede both the timeout and the generic 'ssh' branches —
        // "Timed out while waiting for handshake" contains "timed out", and every
        // SshClient error carries an '[ssh]' prefix, so either would otherwise
        // swallow it and blame credentials for a failure that happened before any
        // credential was offered.
        if (e instanceof PinMismatchError) {
          category = 'agent_pin_mismatch';
          suggestion = { key: 'connTest.sug.agentPinMismatch' };
        } else if (msg.includes('auth.keyrevoked')) {
          category = 'agent_key_revoked';
          suggestion = { key: 'connTest.sug.agentKeyRevoked' };
        } else if (msg.includes('not connected to it')) {
          category = 'relay_site_offline';
          suggestion = { key: 'connTest.sug.relaySiteOffline' };
        } else if (msg.includes('certificate not trusted')) {
          category = 'agent_cert_untrusted';
          suggestion = { key: 'connTest.sug.agentCertUntrusted' };
        } else if (msg.includes('agent mode requires')) {
          // Checked first: the message names the offending method ("ssh"), which
          // the ssh branches below would otherwise claim.
          category = 'agent_method';
          suggestion = { key: 'connTest.sug.agentMethod' };
        } else if (msg.includes(REMOTE_REPORTED)) {
          // The agent was reached and answered; what failed is on its side (its
          // link to its own dish). Checked before the branches below, which would
          // read "refused" / "timed out" in the reason as this side failing to
          // reach the agent, and point at the wrong machine.
          category = 'agent_remote_failed';
          suggestion = { key: 'connTest.sug.agentRemoteFailed' };
        } else if (msg.includes('handshake') || msg.includes('econnreset')) {
          category = 'ssh_handshake_failed';
          suggestion = {
            key: 'connTest.sug.sshHandshakeFailed',
            params: { target: `${group.sshHost ?? ''}:${group.sshPort ?? 22}` },
          };
        } else if (
          msg.includes('econnrefused') ||
          msg.includes('connection refused') ||
          msg.includes('ehostunreach') ||
          msg.includes('enetunreach')
        ) {
          category = 'connection_refused';
          suggestion = {
            key: 'connTest.sug.connectionRefused',
            // For ssh groups the refused socket is the jump host, and for agent
            // groups it is the agent — naming the dish here sent operators to
            // check the wrong address.
            params: {
              target:
                group.method === 'ssh'
                  ? `${group.sshHost ?? ''}:${group.sshPort ?? 22}`
                  : group.method === 'agent'
                    ? (group.agentUrl ?? `${group.agentHost ?? ''}:${group.agentPort ?? ''}`)
                    : `${group.dishHost}:${group.dishPort}`,
            },
          };
        } else if (msg.includes('enotfound') || msg.includes('getaddrinfo')) {
          category = 'dns_failed';
          suggestion = { key: 'connTest.sug.dnsFailed', params: { host: group.dishHost } };
        } else if (msg.includes('timeout') || msg.includes('timed out')) {
          category = 'timeout';
          if (group.method === 'grpc' && elapsedMs > 50_000) {
            suggestion = { key: 'connTest.sug.reflectionTimeout' };
          } else {
            suggestion = { key: 'connTest.sug.timeout' };
          }
        } else if (msg.includes('reflection')) {
          category = 'reflection_failed';
          suggestion = { key: 'connTest.sug.reflectionFailed' };
        } else if (
          msg.includes('enoent') ||
          msg.includes('command not found') ||
          msg.includes('grpcurl')
        ) {
          category = 'grpcurl_missing';
          suggestion = { key: 'connTest.sug.grpcurlMissing' };
        } else if (msg.includes('all configured authentication methods failed')) {
          // Genuine auth rejection: the handshake completed and the server turned
          // our credentials (or our auth methods) down.
          category = 'ssh_auth_failed';
          suggestion = { key: 'connTest.sug.sshFailed' };
        } else if (msg.includes('ssh') || msg.includes('authentication')) {
          category = 'ssh_failed';
          suggestion = { key: 'connTest.sug.sshFailed' };
        } else if (msg.includes('agent') || msg.includes('remote')) {
          category = 'agent_failed';
          suggestion = { key: 'connTest.sug.agentFailed' };
        }

        diagnostics.errorCategory = category;
        diagnostics.suggestion = suggestion;

        return {
          data: {
            ok: false,
            message: { key: 'connTest.failed', params: { error: err.message } },
            diagnostics,
          },
        };
      }
    });
  });

  // Activate a group: it joins the groups collected in the background and
  // becomes the default device. Other active groups stay active.
  app.post('/api/devices/:id/activate', { config: { access: 'admin' } }, async (req) => {
    const id = (req.params as { id: string }).id;
    if (!getDeviceGroups().some((g) => g.id === id)) return { data: null, error: 'group.notFound' };
    // VERIFY with one real fetch, in this group's scope, before committing. A
    // broken config (wrong host / bad creds / unreachable agent / no matching
    // remote group name) is refused and nothing changes.
    try {
      await runWithDevice(id, () => verifyGroupConfig());
    } catch (e) {
      return {
        data: null,
        error: 'group.configInvalid',
        errorParams: { reason: (e as Error).message },
      };
    }
    activateDeviceGroup(id);
    void startCollector(); // idle → running, or poll the newly active group at once
    return { data: { activeId: id, activeIds: getActiveDeviceGroupIds() } };
  });

  // Deactivate one group (`/api/devices/:id/deactivate`), or without an id the
  // default device (the form older clients use). Its collection stops — no
  // polling, no DB writes — while the other active groups carry on.
  // Deactivating is always safe (no live probe needed), and it's the escape
  // hatch when a group's config is broken (a re-activation would be rejected
  // by the verify step).
  const deactivate = (id: string | null) => {
    if (id && getActiveDeviceGroupIds().includes(id)) {
      deactivateDeviceGroup(id);
      deviceRegistry.rebuild();
      stopCollectingDevice(id);
      // Monitoring stopped, so the device's alerts are closed rather than left
      // "active" with nothing to ever resolve them.
      closeDeviceAlerts(id, 'device_deactivated');
    }
    return { data: { activeId: getDefaultDeviceGroupId(), activeIds: getActiveDeviceGroupIds() } };
  };
  app.post('/api/devices/:id/deactivate', { config: { access: 'admin' } }, async (req) =>
    deactivate((req.params as { id: string }).id),
  );
  app.post('/api/devices/deactivate', { config: { access: 'admin' } }, async () =>
    deactivate(getDefaultDeviceGroupId()),
  );

  // Remote login and the API token, shown on this computer only. 'local': whoever
  // holds the token may use this server, but not read or change the token, nor
  // open the door to the outside.
  const accessState = () => ({
    remote: getRemoteLogin() === true,
    token: getAgentToken(),
    lan: lanEnabled(),
    lanUrls: lanUrls(),
    // A container with a published port: who can reach it is decided there.
    lanFixed: hasLocalNetworks(),
    rotateDays: rotateDays(),
    nextRotateAt: nextRotation(),
  });
  app.get('/api/agent/access', { config: { access: 'local' } }, async () => ({
    data: accessState(),
  }));

  app.put('/api/agent/access', { config: { access: 'local' } }, async (req, reply) => {
    const body = (req.body ?? {}) as {
      remote?: unknown;
      regenerate?: unknown;
      lan?: unknown;
      rotateDays?: unknown;
    };
    const ctx = ctxOf(req);
    // Reachable from the local network: moves the listener and sets HOST.
    if (typeof body.lan === 'boolean' && body.lan !== lanEnabled()) {
      try {
        await setLanEnabled(body.lan);
        audit(body.lan ? 'lan_on' : 'lan_off', ctx);
      } catch (e) {
        console.error('[listen] switching the local network failed', e);
        return reply.code(500).send({ data: accessState(), error: 'auth.lanFailed' });
      }
    }
    if (validRotateDays(body.rotateDays) && body.rotateDays !== rotateDays()) {
      setRotateDays(body.rotateDays);
      audit('token_schedule', ctx, null, { days: body.rotateDays });
    }
    const wasRemote = getRemoteLogin() === true;
    const remote = typeof body.remote === 'boolean' ? body.remote : wasRemote;
    // Switching off keeps the token, so an accidental off+on breaks no client;
    // `regenerate` is the explicit change, and signs out every client.
    if (body.regenerate === true || !getAgentToken()) {
      const token = await generateAgentToken();
      setAgentToken(token);
      revokeAll();
      audit('token_new', ctx);
    }
    if (remote !== wasRemote) {
      setRemoteLogin(remote);
      audit(remote ? 'remote_on' : 'remote_off', ctx);
      // The way in through the cloud server goes with it. Not awaited: it
      // registers over the internet, and the page shows its state.
      void setRelayEnabled(remote).catch((e) => console.error('[relay] switching failed', e));
    }
    recheckConnections();
    return { data: accessState() };
  });
}
