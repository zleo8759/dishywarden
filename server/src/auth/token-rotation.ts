// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { getAgentToken, getConfig, setAgentToken, setConfig } from '../db/dao.js';
import { recheckConnections } from '../realtime/ws.js';
import { generateAgentToken } from './agent-access.js';
import { audit } from './remote-auth.js';

/**
 * The API token is replaced on schedule, every 7 days unless set otherwise, and
 * the sign-in link and QR code with it: a copy that got out stops being good for
 * signing in. Whoever is signed in stays so: browsers have sessions, paired
 * servers keys of their own, and LAN consoles see auth/consoles.ts.
 */

export const DEFAULT_ROTATE_DAYS = 7;
export const MAX_ROTATE_DAYS = 365;
const DAY_MS = 86_400_000;
const CHECK_MS = 60_000;
/** When the running period began; set with each token (dao setAgentToken). */
const SINCE = 'agent_token_since';

/** Days between two tokens; 0 = never replaced by itself. */
export function rotateDays(): number {
  const v = getConfig('agent_token_days');
  const n = v === null ? NaN : Number(v);
  return validRotateDays(n) ? n : DEFAULT_ROTATE_DAYS;
}

export function validRotateDays(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_ROTATE_DAYS;
}

/** A new period starts now, so a shorter one never replaces the token at once. */
export function setRotateDays(days: number, now = Date.now()): void {
  setConfig('agent_token_days', String(days));
  setConfig(SINCE, String(now));
}

/**
 * When the token is replaced next, or null when it is not. A token from before
 * this existed, or a date in the future (the clock was set back), counts from now.
 */
export function nextRotation(now = Date.now()): number | null {
  const days = rotateDays();
  if (!days) return null;
  let since = Number(getConfig(SINCE));
  if (!since || since > now) setConfig(SINCE, String((since = now)));
  return since + days * DAY_MS;
}

function due(now: number): boolean {
  const next = nextRotation(now);
  return next !== null && next <= now;
}

/** Replace the token when its time has come. True when it was. */
export async function rotateIfDue(now = Date.now()): Promise<boolean> {
  if (!due(now)) return false;
  const before = getAgentToken();
  const token = await generateAgentToken(); // may wait for the router
  // Replaced by hand, or the schedule changed, in the meantime.
  if (getAgentToken() !== before || !due(now)) return false;
  setAgentToken(token, now);
  audit('token_rotated', null);
  recheckConnections();
  return true;
}

let timer: NodeJS.Timeout | undefined;

export function startTokenRotation(): void {
  const check = () =>
    void rotateIfDue().catch((e) => console.error('[auth] replacing the token failed', e));
  check();
  // Looked at each minute rather than timed: a computer that slept past the
  // moment catches up right after.
  timer = setInterval(check, CHECK_MS);
  timer.unref();
}

export function stopTokenRotation(): void {
  clearInterval(timer);
}
