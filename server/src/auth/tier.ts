// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';
import { appConfig } from '../config/index.js';

export type Tier = 'normal' | 'advanced' | 'expert';

// In-memory session table: token -> tier (enough for Phase 1; persist later if needed)
const sessions = new Map<string, Tier>();

/** Current session tier. The client sends its token via the x-tier-token header. */
export function currentTier(req: { headers: Record<string, string | string[] | undefined> }): Tier {
  const raw = req.headers['x-tier-token'];
  const token = Array.isArray(raw) ? raw[0] : raw;
  return sessions.get(token ?? '') ?? 'normal';
}

/** Unlock expert mode with a password -> returns an expert token. */
export function unlockExpert(password: string): { ok: boolean; token?: string } {
  if (hash(password) !== hash(appConfig.tiers.expertPassword)) return { ok: false };
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, 'expert');
  return { ok: true, token };
}

/** Fastify preHandler: require a given tier. */
export function requireTier(t: Tier) {
  return (req: any, _reply: any, done: (err?: Error) => void) => {
    if (currentTier(req) === t) done();
    else done(new Error('insufficient tier'));
  };
}

function hash(s: string): string {
  return crypto.createHash('sha256').update(s).digest('hex');
}
