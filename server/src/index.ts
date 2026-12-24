// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Load the user config.env (~/.config/sl-monitor/config.env) into process.env
// before config reads any env vars. Imported first so its side effect runs
// before the config/index.js module body evaluates.
import './env.js';
import { isStopping, markStopping, setShutdownHandler } from './lifecycle.js';
import { readFileSync } from 'node:fs';
import { ensureUserDirs } from './paths.js';
import Fastify from 'fastify';
import { appConfig } from './config/index.js';
import { openDb, closeDb } from './db/connection.js';
import {
  adoptUnscopedRows,
  maybePruneOldData,
  migrateTracerouteSetting,
  pruneAuthData,
} from './db/dao.js';
import { prepareRemoteLogin } from './auth/agent-access.js';
import { startTokenRotation, stopTokenRotation } from './auth/token-rotation.js';
import { AUTH_LOG_KEEP_MS } from './auth/remote-auth.js';
import { initWs } from './realtime/ws.js';
import { registerRoutes } from './api/routes.js';
import { startCollector, stopCollector } from './collector/index.js';
import { initAlerts, stopAlerts } from './alerts/index.js';
import { deviceRegistry } from './config/devices.js';
import { initializeDefaultDevice } from './config/default-device.js';
import { startPositionModule, stopPositionModule } from './position/index.js';
import { startSatSwitchMonitor, stopSatSwitchMonitor } from './satellites/monitor.js';
import { startHeartbeatMonitor, stopHeartbeatMonitor } from './collector/heartbeat.js';
import { registerStatic } from './static.js';
import { bindAddress, manageListener } from './listen.js';
import { installApiCompression } from './compression.js';
import { checkConnectionOrigin, hostName, parseAllowedHosts } from './auth/request-origin.js';
import { startRelay, stopRelay } from './relay/index.js';
import { installAccessControl } from './auth/access.js';
import { trustedProxies } from './auth/proxies.js';
import { secretKey } from './auth/secret-key.js';
import { startProbes, stopProbes } from './probes/index.js';
import { startUpdateChecker, stopUpdateChecker } from './update/index.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Retention pruner handle (set in main, cleared on shutdown). Holds the
// interval id so SIGINT/SIGTERM can stop it cleanly alongside the collector.
let retentionTimer: NodeJS.Timeout | undefined;

async function main(): Promise<void> {
  console.log(`[start] program loaded after ${process.uptime().toFixed(1)} s`);
  ensureUserDirs();
  openDb();
  // Creates ~/.config/sl-monitor/secret.key, or moves the key an earlier
  // version kept in the database there (auth/secret-key.ts).
  secretKey();
  prepareRemoteLogin();
  if (initializeDefaultDevice()) deviceRegistry.rebuild();
  // Rows stored before data was separated by device go to the active group.
  adoptUnscopedRows();
  // The old route-trace setting becomes a probe (one time).
  migrateTracerouteSetting();
  initAlerts();

  const debug = process.env.SL_MONITOR_DEBUG === 'true';
  const app = Fastify({
    logger: { level: debug ? 'debug' : 'warn' },
    disableRequestLogging: !debug,
    // While closing, Fastify would answer every request with a bare JSON 503.
    // The hook below answers instead, with a page a person can read.
    return503OnClosing: false,
    // Believe X-Forwarded-For only from the proxies listed in TRUSTED_PROXIES
    // (none by default), so req.ip — and the access zone — is the real client.
    trustProxy: trustedProxies(),
  });
  // Before any route: the access hook only sees routes registered after it.
  installAccessControl(app);
  installApiCompression(app);
  // Shutting down (stopped from the settings page, or by a signal): a browser
  // that reloads in these last moments gets the "service is not running" page
  // (the same one the service worker shows once nothing answers at all); API
  // and health calls get a plain 503 so nothing mistakes this for a live server.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const webRoot = path.resolve(here, '../../web');
  let offlinePage = '<!doctype html><title>Stopped</title><p>The service has been stopped.</p>';
  try {
    offlinePage = readFileSync(path.join(webRoot, 'offline.html'), 'utf8');
  } catch {
    /* the fallback above */
  }
  // Keep other sites' pages out (see auth/request-origin.ts): every request
  // must be addressed to a name this server goes by, and API calls must come
  // from this server's own pages. Opening the app from a link on another site
  // stays possible — that is a page load, not an API call.
  const extraHosts = parseAllowedHosts(process.env.ALLOWED_HOSTS);
  const header = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  app.addHook('onRequest', (req, reply, done) => {
    const url = req.url.split('?')[0];
    const guarded = url.startsWith('/api/') || url === '/ws';
    const verdict = checkConnectionOrigin(
      req.socket,
      {
        host: header(req.headers.host),
        origin: guarded ? header(req.headers.origin) : undefined,
        fetchSite: guarded ? header(req.headers['sec-fetch-site']) : undefined,
      },
      extraHosts,
    );
    if (verdict.ok) return done();
    if (guarded || verdict.error !== 'auth.badHost') {
      reply.code(403).send({ data: null, error: verdict.error });
      return;
    }
    // Someone opening the app under a name the server does not know (a DNS
    // name for this machine, a reverse proxy): say what to do about it.
    reply
      .code(403)
      .type('text/plain; charset=utf-8')
      .send(
        `This server does not answer to the name "${hostName(header(req.headers.host))}".\n\n` +
          'Open it by IP address or as localhost, or add the name to ALLOWED_HOSTS in\n' +
          '~/.config/sl-monitor/config.env (comma separated) and restart the service.\n',
      );
  });
  app.addHook('onRequest', (req, reply, done) => {
    if (!isStopping()) return done();
    const url = req.url.split('?')[0];
    if (url.startsWith('/api/') || url === '/health' || url === '/ws') {
      reply.code(503).send({ data: null, error: 'service.stopping' });
    } else {
      reply
        .code(503)
        .header('Retry-After', '5')
        .header('Cache-Control', 'no-store')
        .type('text/html; charset=utf-8')
        .send(offlinePage);
    }
  });
  await registerRoutes(app);
  // Serve the vanilla web/ frontend (zero-dep static handler; /api + /ws win).
  await registerStatic(app, webRoot);

  await app.listen({ port: appConfig.port, host: bindAddress(appConfig.host) });
  initWs(app.server);
  await manageListener(app.server);
  // Remote access through the cloud relay, when switched on (relay/index.ts).
  startRelay(app.server);
  // A new API token every 7 days, or as set (auth/token-rotation.ts).
  startTokenRotation();
  if (process.send) process.send({ type: 'ready' });
  console.log(`[start] ready after ${process.uptime().toFixed(1)} s`);

  // Registered before the collector starts: its first poll can wait a long time
  // on an unreachable dish, and a stop request in that window must still close
  // the database cleanly.
  let stopping = false;
  const shutdown = async () => {
    // A signal and POST /api/service/stop can both ask; tear down once.
    if (stopping) return;
    stopping = true;
    markStopping();
    stopCollector();
    stopPositionModule();
    stopSatSwitchMonitor();
    stopHeartbeatMonitor();
    stopAlerts();
    stopProbes();
    stopUpdateChecker();
    stopRelay();
    stopTokenRotation();
    if (retentionTimer) clearInterval(retentionTimer);
    deviceRegistry.closeAll();
    closeDb();
    // An open browser tab keeps its WebSocket, and close() waits for it; do not
    // let that hold the process past a few seconds.
    setTimeout(() => process.exit(0), 3000).unref();
    await app.close();
    process.exit(0);
  };
  setShutdownHandler(shutdown);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await startCollector();
  startPositionModule();
  // Background sat-switch monitor: predicts handovers from TLE geometry,
  // latency-confirms them against dish_history, and persists to sat_switch so
  // the dashboard reads confirmed switches from the DB. Idles until an observer
  // position is set (PUT /api/config/observer, synced from the browser).
  startSatSwitchMonitor();

  // Encrypted heartbeat reporting (dead-man switch): registers at once, always on
  startHeartbeatMonitor();

  // Network probes (ping / DNS / TLS), each on its own interval. They belong to
  // the server rather than a device group, so they run with or without a dish.
  startProbes();

  // Look for newer versions (and install them, when the settings say so).
  startUpdateChecker();

  // Retention pruner — trims time-series tables older than retention_days (set
  // via /api/config/retention; 0/unset = keep forever, the safe default so an
  // existing deployment never silently loses data). Runs once on boot then every
  // 10 min; each per-table DELETE is indexed on ts so it stays cheap even at
  // full month scale (~86K metric_raw rows). Errors are logged, never crash.
  // The login audit log is kept 90 days and ended sessions are dropped, whatever
  // retention_days says (auth/remote-auth.ts).
  const pruneAll = () => {
    maybePruneOldData();
    pruneAuthData(Date.now() - AUTH_LOG_KEEP_MS);
  };
  pruneAll();
  retentionTimer = setInterval(() => {
    try {
      pruneAll();
    } catch (e) {
      console.error('[retention] prune failed', e);
    }
  }, 10 * 60_000);

  console.log(`DishyWarden server on http://${appConfig.host}:${appConfig.port}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
