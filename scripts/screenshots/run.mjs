// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Take the README screenshots (docs/images/<lang>/*.png) from the real app
// running against a simulated dish:
//
//   npm run build && node scripts/screenshots/run.mjs [lang ...]
//   node scripts/screenshots/run.mjs --serve   steps 1-3 only: keep the demo
//                                              running (http://127.0.0.1:18731)
//                                              until stopped, to look at it or
//                                              to point shoot.mjs at it
//
// 1. a throwaway profile (HOME, database) in the temp folder, seeded with one
//    gRPC device group pointing at the mock dish, a day of history and an
//    observer location — nothing in your own ~/.config/sl-monitor is touched;
// 2. the mock dish and router (mock-dish.mjs) on 127.0.0.1;
// 3. the built server (server/dist) on 127.0.0.1:18731, with cloud heartbeat
//    and update checks pointed at a dead local port so nothing leaves the box;
// 4. shoot.mjs in a Playwright container (Docker, image built from the
//    Dockerfile here on first use) with the host network.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEVICE,
  fractionObstructedAt,
  obstructionSummary,
  OBSERVER,
  obstructionMap,
  readingAt,
  uptimeAt,
} from './demo-data.mjs';
import { startMockDish } from './mock-dish.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const LANGS = ['en', 'zh', 'ja', 'ko', 'vi', 'fr', 'de'];
const serveOnly = process.argv.includes('--serve');
const args = process.argv.slice(2).filter((a) => a !== '--serve');
const langs = args.length ? args : LANGS;
const bad = langs.filter((l) => !LANGS.includes(l));
if (bad.length) throw new Error(`Unknown language: ${bad.join(', ')} (have ${LANGS.join(', ')})`);

const IMAGE = process.env.SL_SHOT_IMAGE || 'sl-monitor-shot:1';
const PORT = 18731;
const DISH_PORT = 19200;
const ROUTER_PORT = 19000;
const GROUP = 'demo-site';
const dist = path.join(root, 'server/dist');
if (!fs.existsSync(path.join(dist, 'index.js'))) throw new Error('Run "npm run build" first.');

const log = (m) => console.log(m);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-shot-'));
Object.assign(process.env, {
  HOME: home,
  USERPROFILE: home,
  DB_PATH: path.join(home, 'demo.db'),
  PORT: String(PORT),
  HOST: '127.0.0.1',
  HEARTBEAT_URL: 'http://127.0.0.1:9',
  UPDATE_REGISTRY: 'http://127.0.0.1:9',
  SL_MONITOR_DEBUG: 'false',
});

// ---- 1. Seed the database ------------------------------------------------------
async function seed() {
  const mod = (p) => import(pathToFileURL(path.join(dist, p)).href);
  const { openDb, getDb, closeDb } = await mod('db/connection.js');
  const { setConfig, setDeviceGroups } = await mod('db/dao.js');
  openDb();
  setConfig('default_device_seeded', '1');
  setDeviceGroups([
    {
      id: GROUP,
      name: 'Home',
      method: 'grpc',
      dishHost: '127.0.0.1',
      dishPort: DISH_PORT,
      routerHost: '127.0.0.1',
      routerPort: ROUTER_PORT,
    },
  ]);
  setConfig('active_device_groups', JSON.stringify([GROUP]));
  setConfig('active_device_group', GROUP);
  setConfig('refresh_interval_ms', '1000');
  setConfig('observer_lat', String(OBSERVER.lat));
  setConfig('observer_lon', String(OBSERVER.lon));

  // A day of samples: every 5 s, the last hour every second (the poll rate).
  const db = getDb();
  const metric = db.prepare(
    `INSERT INTO metric_raw (ts, device_id, uptime_s, downlink_bps, uplink_bps, pop_ping_latency_ms,
       pop_ping_drop_rate, currently_obstructed, fraction_obstructed, snr, temperature, power,
       alerts_json, extra_json, group_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, '{}', NULL, ?)`,
  );
  const map = obstructionMap();
  const measured = map.snr.filter((v) => v >= 0);
  const avgSnr = measured.reduce((a, b) => a + b, 0) / measured.length;
  const now = Date.now();
  db.transaction(() => {
    for (let ts = now - 86_400_000; ts < now; ts += ts < now - 3_600_000 ? 5000 : 1000) {
      const r = readingAt(ts);
      metric.run(
        ts,
        DEVICE.id,
        uptimeAt(ts),
        r.downBps,
        r.upBps,
        r.latencyMs,
        r.dropRate,
        r.dropRate > 0.5 ? 1 : 0,
        fractionObstructedAt(ts),
        avgSnr,
        r.powerW,
        GROUP,
      );
    }
  })();

  // The dish's own 1 Hz history ring for the same day: the 24 h usage figure
  // is summed from it whenever it has rows (dao.ts querySummary).
  const ring = db.prepare(
    `INSERT OR IGNORE INTO dish_history (ts, downlink_bps, uplink_bps, power_in,
       pop_ping_latency_ms, pop_ping_drop_rate, group_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  db.transaction(() => {
    const start = Math.floor((now - 86_400_000) / 1000) * 1000;
    for (let ts = start; ts < now - 1000; ts += 1000) {
      const r = readingAt(ts);
      ring.run(
        ts,
        Math.round(r.downBps),
        Math.round(r.upBps),
        r.powerW,
        r.latencyMs,
        r.dropRate,
        GROUP,
      );
    }
  })();

  // The obstruction trend: one row per map (about every 2 minutes), drifting
  // with the dish's own figure.
  const { overall, clear } = obstructionSummary();
  const obs = db.prepare(
    'INSERT OR REPLACE INTO obstruction_stats (ts, overall, clear_pct, group_id) VALUES (?, ?, ?, ?)',
  );
  db.transaction(() => {
    for (let ts = now - 86_400_000; ts < now - 120_000; ts += 120_000) {
      const f = fractionObstructedAt(ts) / overall;
      obs.run(ts, overall * f, Math.min(1, clear + overall * (1 - f)), GROUP);
    }
  })();
  closeDb();
  log(`=> Seeded ${home} (history, device group, observer)`);
}

// ---- 2-4. Mock dish, server, screenshots --------------------------------------------
function ensureImage() {
  if (spawnSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore' }).status === 0) return;
  log(`=> Building the screenshot image ${IMAGE} (once)...`);
  const r = spawnSync('docker', ['build', '-t', IMAGE, here], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('docker build failed');
}

async function waitFor(url, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(2000) })).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${url} did not answer within ${ms / 1000} s`);
}

let server;
let stopDish;
try {
  if (!serveOnly) ensureImage();
  await seed();
  stopDish = await startMockDish({ dishPort: DISH_PORT, routerPort: ROUTER_PORT });
  log(`=> Mock dish on 127.0.0.1:${DISH_PORT}, router on :${ROUTER_PORT}`);
  server = spawn(
    process.execPath,
    [path.join(root, 'scripts/start.mjs'), 'start', '--foreground'],
    {
      cwd: root,
      env: process.env,
      stdio: ['ignore', 'inherit', 'inherit'],
    },
  );
  await waitFor(`http://127.0.0.1:${PORT}/health`, 60_000);
  // Let the collector poll a while and the obstruction map cache fill.
  if (serveOnly) {
    log(`=> Demo running at http://127.0.0.1:${PORT} (Ctrl-C to stop)`);
    await new Promise((r) => {
      process.once('SIGINT', r);
      process.once('SIGTERM', r);
    });
  } else {
    log('=> Server up; letting it collect for 40 s...');
    await new Promise((r) => setTimeout(r, 40_000));

    const out = path.join(root, 'docs/images');
    fs.mkdirSync(out, { recursive: true });
    const uid =
      typeof process.getuid === 'function' ? [`-u`, `${process.getuid()}:${process.getgid()}`] : [];
    const r = spawnSync(
      'docker',
      [
        'run',
        '--rm',
        '--network',
        'host',
        ...uid,
        '-e',
        'HOME=/tmp',
        '-v',
        `${out}:/out`,
        '-v',
        `${path.join(here, 'shoot.mjs')}:/opt/shot/shoot.mjs:ro`,
        IMAGE,
        'node',
        '/opt/shot/shoot.mjs',
        `http://127.0.0.1:${PORT}`,
        '/out',
        ...langs,
      ],
      { stdio: 'inherit' },
    );
    if (r.status !== 0) throw new Error('taking the screenshots failed');
    log(`=> Screenshots in ${out}`);
  }
} finally {
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await new Promise((r) => server.once('exit', r));
  }
  if (stopDish) await stopDish();
  fs.rmSync(home, { recursive: true, force: true });
}
