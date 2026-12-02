// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { getAgentMode, getAgentToken } from '../db/dao.js';
import { gatherAgentTokenInfo, sealAgentToken } from './agent-token.js';

// Agent access = this server acting as a remote agent for another instance of
// the monitor. The operator enables agent mode in settings; a token is minted
// and shown (loopback only) for them to paste into the connecting server's
// agent group. The remote group is then associated BY NAME (the local agent
// group's `name` must match a group name on the agent) — see agent-providers.
//
// Gating model (loopback exemption, per the operator's choice): a request from
// 127.0.0.1 / ::1 (the agent's own dashboard / collector / settings page) is
// always exempt. When agent mode is OFF, there is no gating at all — the server
// stays open to its LAN as before (so the default LAN-IP browser access to the
// viewer's own dashboard keeps working; do not enable agent mode on a server
// whose LAN you don't trust). When agent mode is ON, a non-loopback caller must
// send x-agent-token matching the stored token, else 401. The token is a read
// credential for the proxied data routes — the agent-access SETTINGS routes
// (read/rotate the token) are loopback-only, so a remote caller (even with a
// valid token) cannot change or view the token itself.

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** Is the request from the agent's own host? Loopback is the trusted local
 *  case (the operator's browser, the local collector, the settings page). */
export function isLoopback(ip: string | undefined | null): boolean {
  return !!ip && LOOPBACK.has(ip);
}

/** Mint a fresh agent access token: the site's lat/lon and WAN IPv4/IPv6,
 *  AES-GCM sealed with a per-token nonce (see agent-token.ts). */
export async function generateAgentToken(): Promise<string> {
  return sealAgentToken(await gatherAgentTokenInfo());
}

/** Fastify preHandler for the proxied data routes (status / obstruction /
 *  dish/history / raw / wifi/config / router/queue / devices / activate).
 *  Loopback passes always; agent mode OFF passes always (no gating); otherwise a
 *  non-loopback caller must send x-agent-token matching the stored token. The
 *  DB read (mode + token) happens only on the non-loopback path so the frequent
 *  local poll never touches the DB. */
export async function requireAgentToken(req: any, reply: any): Promise<void> {
  if (isLoopback(req.ip)) return;
  if (!getAgentMode()) return;
  const raw = req.headers['x-agent-token'];
  const sent = Array.isArray(raw) ? raw[0] : raw;
  if (sent && sent === getAgentToken()) return;
  reply.code(401).send({ data: null, error: 'auth.tokenRequired' });
}

/** Fastify preHandler for the local-only agent-access settings routes. Only
 *  loopback may read or change the token — a remote caller (even with a valid
 *  agent token) is rejected: the token gates data reads, not admin access. */
export async function requireLoopback(req: any, reply: any): Promise<void> {
  if (isLoopback(req.ip)) return;
  reply.code(403).send({ data: null, error: 'auth.loopbackOnly' });
}
