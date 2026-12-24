// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';
import { getConfig, setConfig } from '../db/dao.js';

/**
 * Consoles that send the API token itself with every request (x-agent-token,
 * the agent method on the LAN). They have no session or key of their own, so a
 * token replaced on schedule would cut each of them off until someone enters the
 * new one there. Instead, a console that used a token keeps reading with it, from
 * the same address, for as long as it comes back at least every 30 days. The old
 * token is good for nothing else: signing in and pairing take the current one.
 * Regenerating by hand and "sign out everywhere" end all of this (revokeAll).
 */

const KEY = 'token_consoles';
export const CONSOLE_IDLE_MS = 30 * 86_400_000;
/** The last use is written at most this often, not on every poll. */
const TOUCH_EVERY_MS = 3_600_000;
const MAX_CONSOLES = 50;

interface Entry {
  ip: string;
  /** SHA-256 of the token it uses; never the token. */
  hash: string;
  at: number;
}

const hashOf = (token: string) => crypto.createHash('sha256').update(token).digest('hex');
const plainIp = (ip: string) => ip.replace(/^::ffff:/i, '');

function load(now: number): Entry[] {
  try {
    const list = JSON.parse(getConfig(KEY) ?? '[]') as Entry[];
    return Array.isArray(list) ? list.filter((e) => e.at > now - CONSOLE_IDLE_MS) : [];
  } catch {
    return [];
  }
}

function touch(list: Entry[], entry: Entry, now: number): void {
  const old = list.find((e) => e.ip === entry.ip && e.hash === entry.hash);
  if (old && Math.abs(now - old.at) < TOUCH_EVERY_MS) return;
  const rest = list.filter((e) => e !== old).sort((a, b) => b.at - a.at);
  setConfig(KEY, JSON.stringify([entry, ...rest].slice(0, MAX_CONSOLES)));
}

/** A console was let in with the current token. */
export function noteConsole(token: string, ip: string, now = Date.now()): void {
  touch(load(now), { ip: plainIp(ip), hash: hashOf(token), at: now }, now);
}

/** Did a console at this address use this token before it was replaced? */
export function consoleHolds(token: string, ip: string, now = Date.now()): boolean {
  const list = load(now);
  const entry = { ip: plainIp(ip), hash: hashOf(token), at: now };
  if (!list.some((e) => e.ip === entry.ip && e.hash === entry.hash)) return false;
  touch(list, entry, now);
  return true;
}

export function forgetConsoles(): void {
  if (getConfig(KEY)) setConfig(KEY, '[]');
}
