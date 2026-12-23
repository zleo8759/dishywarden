// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, unlinkSync, openSync, closeSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const launcher = fileURLToPath(new URL('./start.mjs', import.meta.url));
const dist = fileURLToPath(new URL('../server/dist/', import.meta.url));
const root = path.join(homedir(), '.config/sl-monitor');
const stateFile = path.join(root, 'service.json');
const logFile = path.join(root, 'logs/server.log');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function readState() {
  try {
    return JSON.parse(readFileSync(stateFile, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}
function clearState(instance) {
  if (readState()?.instance === instance) unlinkSync(stateFile);
}
async function running(saved) {
  if (!saved) return false;
  try {
    const response = await fetch(saved.url + '/health', { signal: AbortSignal.timeout(2000) });
    const health = await response.json();
    return health.ok && health.pid === saved.pid && health.instance === saved.instance;
  } catch {
    return false;
  }
}
async function stop() {
  const saved = readState();
  if (!(await running(saved))) {
    if (saved) {
      try {
        process.kill(saved.pid, 0);
        throw new Error(
          'Recorded process is alive but identity is unverified; refusing to stop it.',
        );
      } catch (err) {
        if (err.code !== 'ESRCH') throw err;
      }
      clearState(saved.instance);
    }
    console.log('Stopped');
    return;
  }
  process.kill(saved.pid, 'SIGTERM');
  for (let i = 0; i < 40; i++) {
    try {
      process.kill(saved.pid, 0);
    } catch (err) {
      if (err.code !== 'ESRCH') throw err;
      clearState(saved.instance);
      console.log('Stopped');
      return;
    }
    await delay(250);
  }
  throw new Error('Service did not stop within 10 seconds.');
}
// How long a start may take. The first one after unpacking or an upgrade reads
// thousands of files, which a virus scanner or a slow disk can stretch far
// beyond the usual second or two.
const START_LIMIT_MS = 45_000;
// The Windows launcher gives up on this whole command after 60 s, also the
// launchers of older versions, which an upgrade does not replace.
const COMMAND_LIMIT_MS = 55_000;
async function start(debug) {
  const saved = readState();
  if (await running(saved)) {
    // The URL is printed so the Windows exe launcher can open it in the browser.
    console.log(`Already running ${saved.url} (PID ${saved.pid})`);
    return;
  }
  await import(pathToFileURL(path.join(dist, 'env.js')).href);
  const { appConfig } = await import(pathToFileURL(path.join(dist, 'config/index.js')).href);
  const host = ['0.0.0.0', '::'].includes(appConfig.host) ? 'localhost' : appConfig.host;
  const url = `http://${host.includes(':') ? '[' + host + ']' : host}:${appConfig.port}`;
  mkdirSync(path.dirname(logFile), { recursive: true });
  const instance = randomUUID();
  const log = openSync(logFile, 'a');
  const child = spawn(process.execPath, [launcher, '--service-worker'], {
    cwd: dist,
    detached: true,
    windowsHide: true,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      SL_MONITOR_DEBUG: debug ? 'true' : 'false',
      SL_MONITOR_INSTANCE: instance,
    },
    stdio: ['ignore', log, log, 'ipc'],
  });
  closeSync(log);
  try {
    // Normally the service reports ready within seconds. After an upgrade it may
    // first have to convert the database, which on a large history takes longer
    // than any reasonable start-up timeout — and killing it then only makes the
    // next start do the same work again. So once the service says it is doing
    // that ('progress'), it is given a little more time and, if still busy, is
    // left running: it starts answering as soon as the conversion is done.
    let upgrading = false;
    await new Promise((resolve, reject) => {
      let timeout = setTimeout(
        () => reject(new Error(`Service startup timed out after ${START_LIMIT_MS / 1000} s.`)),
        START_LIMIT_MS,
      );
      const fail = (err) => {
        clearTimeout(timeout);
        reject(err);
      };
      child.once('error', fail);
      child.once('exit', (code) => fail(new Error(`Service exited (${code}).`)));
      child.on('message', (message) => {
        if (message?.type === 'progress') {
          if (upgrading) return;
          upgrading = true;
          clearTimeout(timeout);
          const left = COMMAND_LIMIT_MS - process.uptime() * 1000;
          timeout = setTimeout(resolve, Math.min(30_000, Math.max(0, left)));
          return;
        }
        clearTimeout(timeout);
        if (message?.type === 'ready') {
          upgrading = false;
          resolve();
        } else reject(new Error('Unexpected startup message.'));
      });
    });
    child.removeAllListeners('exit');
    child.removeAllListeners('message');
    if (upgrading) {
      console.log(
        'The database is being upgraded; the page will be reachable once that is done ' +
          `(progress in ${logFile}).`,
      );
    }
    writeFileSync(stateFile, JSON.stringify({ pid: child.pid, instance, url }) + '\n', {
      mode: 0o600,
    });
    child.disconnect();
    child.unref();
    console.log(`Started ${url} (PID ${child.pid})\nLog: ${logFile}`);
  } catch (err) {
    child.kill();
    if (child.connected) child.disconnect();
    child.unref();
    throw new Error(`${err.message} See ${logFile}`);
  }
}
export async function manageService(command, debug) {
  if (command === 'stop') await stop();
  else if (command === 'status') {
    const saved = readState();
    if (await running(saved)) console.log(`Running ${saved.url} (PID ${saved.pid})`);
    else {
      console.log('Stopped (or unreachable)');
      process.exitCode = 1;
    }
  } else {
    if (command === 'restart') await stop();
    await start(debug);
  }
}
