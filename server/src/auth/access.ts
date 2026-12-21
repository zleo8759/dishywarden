// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';
import type net from 'node:net';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { getAgentMode, getAgentToken } from '../db/dao.js';
import { trustedProxies } from './proxies.js';
import { clientIpOf, parseNetworks, zoneOf, type Zone } from './zone.js';

/**
 * Who may call a route. Every /api route declares one in its route config
 * (`{ config: { access: 'agent' } }`); one hook enforces it, so a route can no
 * longer be left open by forgetting a preHandler. A /api route without a
 * declaration is treated as `local` (deny by default) and logged at startup.
 *
 * - `public`: anyone (version, health check, the tier probe).
 * - `agent`: this computer always; the LAN without credentials while agent
 *   mode is off; with agent mode on, the LAN and everything else need the
 *   agent token (x-agent-token). Remote callers (not loopback, not a private
 *   network) are refused without the token even while agent mode is off —
 *   before this, a server listening on a public address (IPv6, HOST=0.0.0.0)
 *   was open to anyone.
 * - `local`: this computer only (what requireLoopback used to do).
 *
 * Phase 2 of the remote-access design (docs/superpowers/plans/
 * 2026-12-18-remote-access.md) adds a login and splits `agent` into `read` and
 * `admin`; this file is where that happens.
 */
export type Access = 'public' | 'agent' | 'local';

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: Access;
  }
  interface FastifyRequest {
    /** Where the request comes from (auth/zone.ts), set in onRequest. */
    zone: Zone;
  }
}

export interface AccessVerdict {
  ok: boolean;
  status?: 401 | 403;
  error?: 'auth.loopbackOnly' | 'auth.tokenRequired' | 'auth.remoteDenied';
}

/** Agent mode and token as stored; injectable for tests. */
export interface AgentCredentials {
  mode: () => boolean;
  token: () => string | null;
}

const storedCredentials: AgentCredentials = { mode: getAgentMode, token: getAgentToken };

/** Constant-time comparison of a presented token with the stored one. */
export function tokenMatches(sent: string | undefined, stored: string | null): boolean {
  if (!sent || !stored) return false;
  const a = crypto.createHash('sha256').update(sent).digest();
  const b = crypto.createHash('sha256').update(stored).digest();
  return crypto.timingSafeEqual(a, b);
}

/** The rule itself, for an HTTP request or a WebSocket handshake. */
export function decideAccess(
  level: Access,
  zone: Zone,
  sentToken: string | undefined,
  creds: AgentCredentials = storedCredentials,
): AccessVerdict {
  if (level === 'public' || zone === 'local') return { ok: true };
  if (level === 'local') return { ok: false, status: 403, error: 'auth.loopbackOnly' };
  // level === 'agent', from the LAN or from outside. The DB is read only on
  // this path, so the 1 Hz local polling never touches it.
  if (creds.mode()) {
    return tokenMatches(sentToken, creds.token())
      ? { ok: true }
      : { ok: false, status: 401, error: 'auth.tokenRequired' };
  }
  return zone === 'lan' ? { ok: true } : { ok: false, status: 401, error: 'auth.remoteDenied' };
}

/** The first value of a header that may repeat. */
export function headerValue(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/**
 * The zone of a connection, from its socket address and X-Forwarded-For. A
 * trusted proxy's X-Forwarded-For names the client (the same rule Fastify's
 * trustProxy applies to req.ip); a request from a trusted proxy WITHOUT the
 * header is `remote`, never the proxy's own (possibly loopback) zone.
 */
export function zoneOfConnection(
  socketAddress: string | undefined,
  forwardedFor: string | string[] | undefined,
  isTrustedProxy: (address: string) => boolean,
  extraLan?: net.BlockList,
): Zone {
  const fromProxy = !!socketAddress && isTrustedProxy(socketAddress);
  if (fromProxy && !headerValue(forwardedFor)) return 'remote';
  return zoneOf(clientIpOf(socketAddress, forwardedFor, isTrustedProxy), extraLan);
}

/** Is this route path one that must declare its access? */
export function isGuardedPath(url: string): boolean {
  return url.startsWith('/api/') || url === '/ws';
}

let extraLanCache: net.BlockList | null = null;

/** TRUSTED_NETWORKS: extra ranges that count as LAN (comma separated CIDRs). */
export function extraLanNetworks(): net.BlockList {
  if (!extraLanCache) {
    extraLanCache = parseNetworks(process.env.TRUSTED_NETWORKS, (e) =>
      console.warn(`[access] TRUSTED_NETWORKS: ignoring "${e}" (not an address or CIDR)`),
    );
  }
  return extraLanCache;
}

export interface InstallOptions {
  creds?: AgentCredentials;
  extraLan?: net.BlockList;
  isTrustedProxy?: (address: string) => boolean;
  /** Called for each /api route registered without an access level. */
  onUndeclared?: (method: string, url: string) => void;
}

/**
 * Install zone detection and access enforcement. Call before any route is
 * registered: routes added earlier are not seen by the onRoute hook.
 */
export function installAccessControl(app: FastifyInstance, opts: InstallOptions = {}): void {
  const creds = opts.creds ?? storedCredentials;
  const extraLan = opts.extraLan ?? extraLanNetworks();
  const isTrustedProxy = opts.isTrustedProxy ?? trustedProxies();
  const onUndeclared =
    opts.onUndeclared ??
    ((method: string, url: string) =>
      console.warn(
        `[access] ${method} ${url} declares no access level; allowing this computer only`,
      ));

  app.decorateRequest('zone', 'remote');
  app.addHook('onRequest', (req, _reply, done) => {
    req.zone = zoneOfConnection(
      req.socket.remoteAddress,
      req.headers['x-forwarded-for'],
      isTrustedProxy,
      extraLan,
    );
    done();
  });

  app.addHook('onRoute', (route) => {
    // Fastify adds a HEAD twin for each GET; it inherits the GET's config.
    const method = Array.isArray(route.method) ? route.method.join(',') : route.method;
    let level = route.config?.access;
    if (!level) {
      if (!isGuardedPath(route.url)) return; // static files etc.
      if (method !== 'HEAD') onUndeclared(method, route.url);
      level = 'local';
    }
    if (level === 'public') return;
    const guard = async (req: FastifyRequest, reply: FastifyReply) => {
      const verdict = decideAccess(
        level,
        req.zone,
        headerValue(req.headers['x-agent-token']),
        creds,
      );
      if (!verdict.ok)
        return reply.code(verdict.status ?? 403).send({ data: null, error: verdict.error });
    };
    const existing = route.preHandler;
    route.preHandler = existing
      ? [guard, ...(Array.isArray(existing) ? existing : [existing])]
      : guard;
  });
}
