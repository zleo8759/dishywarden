// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Stopping the server from inside (POST /api/service/stop), next to the signal
 * path (`dishywarden stop` sends SIGTERM). index.ts registers its shutdown
 * routine here so the API layer does not have to import the entry module.
 */
import { readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from './paths.js';

let handler: (() => Promise<void>) | null = null;
let pending = false;
let stopping = false;

/** The server is shutting down (requested from the page, or by a signal). */
export function isStopping(): boolean {
  return stopping;
}

export function markStopping(): void {
  stopping = true;
}

export function setShutdownHandler(fn: () => Promise<void>): void {
  handler = fn;
}

/**
 * Run the registered shutdown after `delayMs`, so the HTTP reply that asked for
 * it still reaches the browser. False when nothing is registered; a second
 * request while one is pending is accepted and changes nothing.
 */
export function requestShutdown(delayMs = 300): boolean {
  if (!handler) return false;
  if (pending) return true;
  pending = true;
  stopping = true;
  const run = handler;
  setTimeout(() => {
    run().catch((e) => {
      console.error('[lifecycle] shutdown failed:', e);
      process.exit(1);
    });
  }, delayMs);
  return true;
}

/** Where scripts/service.mjs records the background service it started. */
export const serviceStateFile = join(paths.root, 'service.json');

/**
 * Whether the launcher's record (the text of service.json) names this
 * instance. Pure, so the ownership rule is tested without touching any file.
 */
export function isOwnServiceRecord(text: string, instance: string | null | undefined): boolean {
  if (!instance) return false;
  try {
    const saved = JSON.parse(text) as { instance?: unknown };
    return typeof saved?.instance === 'string' && saved.instance === instance;
  } catch {
    return false;
  }
}

/**
 * Remove the launcher's record of this process, so `dishywarden status` and the
 * next start see a clean slate. Only when the record names this instance: a
 * server started some other way (npm run dev, a container) must not delete the
 * record of a background service that is still running. Returns whether the
 * file was removed.
 *
 * The file is always the fixed service.json in the app directory; callers
 * cannot name another path, so this can never delete anything else.
 */
export function clearServiceState(instance: string | null | undefined): boolean {
  try {
    if (!isOwnServiceRecord(readFileSync(serviceStateFile, 'utf8'), instance)) return false;
    unlinkSync(serviceStateFile);
    return true;
  } catch {
    return false;
  }
}
