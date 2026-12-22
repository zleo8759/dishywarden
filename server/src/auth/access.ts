// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';
import type net from 'node:net';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { getAgentMode, getAgentToken } from '../db/dao.js';
import { trustedProxies } from './proxies.js';
import { relayMetaOf } from '../relay/ingress.js';
import { SESSION_COOKIE, cookieValue, sessionFor, stepUpValid } from './remote-auth.js';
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
 * - `admin`: changing what the server does (settings, rules, device groups).
 * - `local`: this computer only — stopping the service, updates, the
 *   administrator account, agent tokens.
 *
 * Who passes `read` and `admin` (remote-access design §4.2):
 * - this computer: always;
 * - the LAN (auth/zone.ts): with agent mode off, without logging in; with
 *   agent mode on, with the agent token or a login session;
 * - outside (`remote`): with a login session, a paired client's API key
 *   (auth/api-keys.ts), or the agent token while agent mode is on (never
 *   through the cloud relay). `admin` from outside with a session or a key
 *   also needs the authenticator checked in the last 10 minutes (step-up),
 *   else the answer is `auth.stepUpRequired` and the page (or the client)
 *   asks for a code and retries.
 *
 * An API key is checked by its scope everywhere it is sent: a `read` key never
 * changes settings, even from the LAN.
 *
 * The agent token keeps what it allowed before the login existed (it is how
 * another DishyWarden server reads this one). It is a 256-bit secret handed
 * out on this computer, so it is not asked for a step-up.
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
  | 'auth.stepUpRequired'
  | 'auth.keyRevoked'
  | 'auth.keyScope';

export interface AccessVerdict {
  ok: boolean;
  status?: 401 | 403;
  error?: AccessError;
}

/** Agent mode and token as stored; injectable for tests. */
export interface AgentCredentials {
  mode: () => boolean;
  token: () => string | null;
}

/** What a request presents. The session is looked up only when needed. */
export interface Presented {
  token?: string;
  session?: () => { step_up_at: number | null } | null;
  /** An Authorization: Bearer token was sent; `apiKey` looks it up. */
  bearer?: boolean;
  apiKey?: () => Pick<ApiKey, 'scopes' | 'step_up_at'> | null;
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
  presented: Presented = {},
  creds: AgentCredentials = storedCredentials,
  now = Date.now(),
): AccessVerdict {
  if (level === 'public' || zone === 'local') return { ok: true };
  if (level === 'local') return { ok: false, status: 403, error: 'auth.loopbackOnly' };
  // read / admin, from the LAN or from outside. The DB is read only past this
  // point, so the 1 Hz polling from this computer never touches it.
  // A key is held to its scope wherever it comes from, and a key that no
  // longer holds is refused rather than ignored, so the client learns why.
  if (presented.bearer) {
    const key = presented.apiKey?.() ?? null;
    if (!key) return { ok: false, status: 401, error: 'auth.keyRevoked' };
    if (!key.scopes.includes(level === 'admin' ? 'admin' : 'read'))
      return { ok: false, status: 403, error: 'auth.keyScope' };
    if (level === 'admin' && zone === 'remote' && !stepUpValid(key, now))
      return { ok: false, status: 401, error: 'auth.stepUpRequired' };
    return { ok: true };
  }
  const agentMode = creds.mode();
  if (zone === 'lan' && !agentMode) return { ok: true };
  if (agentMode && tokenMatches(presented.token, creds.token())) return { ok: true };
  const session = presented.session?.() ?? null;
  if (session) {
    if (level === 'admin' && zone === 'remote' && !stepUpValid(session, now))
      return { ok: false, status: 401, error: 'auth.stepUpRequired' };
    return { ok: true };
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
): Zone {
  // Through the cloud relay: from outside, always. Decided by the mark
  // relay/ingress.ts puts on the socket, not by any address or header.
  if (socket && relayMetaOf(socket)) return 'remote';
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
  /** Session lookup for a request; defaults to the cookie + database (requestSession). */
  session?: (req: FastifyRequest) => { step_up_at: number | null } | null;
  /** API key lookup for a request; defaults to the database (requestApiKey). */
  apiKey?: (req: FastifyRequest) => Pick<ApiKey, 'scopes' | 'step_up_at'> | null;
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
      // The agent token is for the LAN; from outside a paired client uses an
      // API key (design §5.4), so a token sent through the relay is ignored.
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
