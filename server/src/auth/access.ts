// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import type net from 'node:net';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { getAgentToken, getRemoteLogin } from '../db/dao.js';
import { trustedProxies } from './proxies.js';
import { relayMetaOf } from '../relay/ingress.js';
import { SESSION_COOKIE, cookieValue, sessionFor, tokenMatches } from './remote-auth.js';
import { consoleHolds, noteConsole } from './consoles.js';
import { localNetworks } from './local-networks.js';
import { zoneMayLogIn } from './login-zones.js';
import { apiKeyFor, bearerOf, type ApiKey } from './api-keys.js';
import type { AuthSessionRow } from '../db/dao.js';
import { clientIpOf, parseNetworks, zoneOf, type Zone } from './zone.js';

/**
 * Who may call a route. Every /api route declares one in its route config
 * (`{ config: { access: 'read' } }`); one hook enforces it, so a route can no
 * longer be left open by forgetting a preHandler. A /api route without a
 * declaration is treated as `local` (deny by default) and logged at startup.
 *
 * - `public`: anyone (version, health check, the login endpoints).
 * - `read`: looking at data (status, history, alerts, settings as read).
 * - `admin`: changing what the server does (settings, rules, device groups);
 *   this computer only, like `local`: remote access is for looking.
 * - `local`: this computer only — stopping the service, updates, remote login
 *   and its token.
 *
 * Who passes `read`:
 * - this computer: always;
 * - anyone else, on the LAN or outside, only while remote login is on: with a
 *   login session, a paired client's key (auth/api-keys.ts), or the API token
 *   itself in x-agent-token (never through the cloud relay), which is how
 *   another DishyWarden server reads this one.
 */
export type Access = 'public' | 'read' | 'admin' | 'local';

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: Access;
  }
  interface FastifyRequest {
    /** Where the request comes from (auth/zone.ts), set in onRequest. */
    zone: Zone;
    /** The login session the request carries, once looked up (requestSession). */
    authSession: AuthSessionRow | null;
    authSessionLoaded: boolean;
    /** The API key the request carries (Authorization: Bearer), once looked up. */
    apiKey: ApiKey | null;
    apiKeyLoaded: boolean;
  }
}

export type AccessError =
  | 'auth.loopbackOnly'
  | 'auth.tokenRequired'
  | 'auth.loginRequired'
  | 'auth.remoteOff'
  | 'auth.keyRevoked';

export interface AccessVerdict {
  ok: boolean;
  status?: 401 | 403;
  error?: AccessError;
}

/** Remote login and the token as stored; injectable for tests. */
export interface AgentCredentials {
  token: () => string | null;
  remote: () => boolean;
  /** Consoles that keep reading with a token replaced on schedule (auth/consoles.ts). */
  consoles?: {
    note: (token: string, ip: string) => void;
    holds: (token: string, ip: string) => boolean;
  };
}

/** What a request presents. The session is looked up only when needed. */
export interface Presented {
  token?: string;
  /** The address the token came from. */
  ip?: string;
  session?: () => object | null;
  /** An Authorization: Bearer token was sent; `apiKey` looks it up. */
  bearer?: boolean;
  apiKey?: () => object | null;
}

const storedCredentials: AgentCredentials = {
  token: getAgentToken,
  remote: () => getRemoteLogin() === true,
  consoles: { note: noteConsole, holds: consoleHolds },
};

/** The rule itself, for an HTTP request or a WebSocket handshake. */
export function decideAccess(
  level: Access,
  zone: Zone,
  presented: Presented = {},
  creds: AgentCredentials = storedCredentials,
): AccessVerdict {
  if (level === 'public' || zone === 'local') return { ok: true };
  if (level !== 'read') return { ok: false, status: 403, error: 'auth.loopbackOnly' };
  // read, from the LAN or from outside. The DB is read only past this
  // point, so the 1 Hz polling from this computer never touches it.
  const mayLogIn = zoneMayLogIn(zone, creds.remote());
  // A key that no longer holds is refused rather than ignored, so the client
  // learns why.
  if (presented.bearer) {
    if (!mayLogIn) return { ok: false, status: 401, error: 'auth.remoteOff' };
    if (!presented.apiKey?.()) return { ok: false, status: 401, error: 'auth.keyRevoked' };
    return { ok: true };
  }
  if (mayLogIn) {
    const { token, ip } = presented;
    if (tokenMatches(token, creds.token())) {
      if (token && ip) creds.consoles?.note(token, ip);
      return { ok: true };
    }
    if (presented.session?.()) return { ok: true };
    if (token && ip && creds.consoles?.holds(token, ip)) return { ok: true };
  }
  return {
    ok: false,
    status: 401,
    error: presented.token ? 'auth.tokenRequired' : 'auth.loginRequired',
  };
}

/** The login session a request carries (cookie dw_session), looked up once. */
export function requestSession(req: FastifyRequest): AuthSessionRow | null {
  if (!req.authSessionLoaded) {
    req.authSessionLoaded = true;
    req.authSession = sessionFor(cookieValue(req.headers.cookie, SESSION_COOKIE), { ip: req.ip });
  }
  return req.authSession;
}

/** The API key a request carries (Authorization: Bearer dwk_…), looked up once. */
export function requestApiKey(req: FastifyRequest): ApiKey | null {
  if (!req.apiKeyLoaded) {
    req.apiKeyLoaded = true;
    req.apiKey = apiKeyFor(bearerOf(req.headers.authorization), { ip: req.ip });
  }
  return req.apiKey;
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
  socket?: unknown,
  local?: net.BlockList,
): Zone {
  // Through the cloud relay: from outside, always. Decided by the mark
  // relay/ingress.ts puts on the socket, not by any address or header.
  if (socket && relayMetaOf(socket)) return 'remote';
  const fromProxy = !!socketAddress && isTrustedProxy(socketAddress);
  if (fromProxy && !headerValue(forwardedFor)) return 'remote';
  return zoneOf(clientIpOf(socketAddress, forwardedFor, isTrustedProxy), extraLan, local);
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
  local?: net.BlockList;
  isTrustedProxy?: (address: string) => boolean;
  /** Session lookup for a request; defaults to the cookie + database (requestSession). */
  session?: (req: FastifyRequest) => object | null;
  /** API key lookup for a request; defaults to the database (requestApiKey). */
  apiKey?: (req: FastifyRequest) => object | null;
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
  const local = opts.local ?? localNetworks();
  const isTrustedProxy = opts.isTrustedProxy ?? trustedProxies();
  const onUndeclared =
    opts.onUndeclared ??
    ((method: string, url: string) =>
      console.warn(
        `[access] ${method} ${url} declares no access level; allowing this computer only`,
      ));

  const session = opts.session ?? requestSession;
  const apiKey = opts.apiKey ?? requestApiKey;

  app.decorateRequest('zone', 'remote');
  app.decorateRequest('authSession', null);
  app.decorateRequest('authSessionLoaded', false);
  app.decorateRequest('apiKey', null);
  app.decorateRequest('apiKeyLoaded', false);
  app.addHook('onRequest', (req, _reply, done) => {
    if (relayMetaOf(req.socket)) {
      // Forwarding headers mean nothing on a relay connection: the visitor
      // wrote them. Dropped before anything (req.ip, req.protocol) reads them.
      // The token is traded for a session or a key there (each client shows in
      // the list), so one sent with every request through the relay is ignored.
      for (const h of [
        'x-forwarded-for',
        'x-forwarded-proto',
        'x-forwarded-host',
        'forwarded',
        'x-agent-token',
      ])
        delete req.headers[h];
    }
    req.zone = zoneOfConnection(
      req.socket.remoteAddress,
      req.headers['x-forwarded-for'],
      isTrustedProxy,
      extraLan,
      req.socket,
      local,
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
        {
          token: headerValue(req.headers['x-agent-token']),
          ip: req.ip,
          session: () => session(req),
          bearer: !!bearerOf(req.headers.authorization),
          apiKey: () => apiKey(req),
        },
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
