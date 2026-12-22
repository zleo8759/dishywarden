// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Settings changed from outside (remote-access design §8): every `admin`
 * request from the remote zone that changed something is written to the audit
 * log as `config_changed` — which route, which top-level fields (names only,
 * never values: the body can hold an SMTP password or a webhook token), and
 * who (the signed-in administrator, or the paired client and its key). The
 * first change of a series also raises `remote_config_changed` (info); further
 * changes by the same person or client within 10 minutes are only logged, so
 * saving a settings tab, which sends several requests, notifies once.
 *
 * Sign-in, step-up, sessions and keys have their own audit events; tests and
 * "run now" buttons change nothing; neither counts here.
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { getAuthUser } from '../db/dao.js';
import { headerValue, requestApiKey, requestSession } from './access.js';
import { alertEvent, audit } from './remote-auth.js';

/** admin routes that change no setting. */
const NOT_CHANGES = new Set([
  'POST /api/notifications/test',
  'POST /api/probes/:id/run',
  'POST /api/tools/heartbeat/test',
  'POST /api/tools/heartbeat/health',
  'POST /api/devices/:id/test',
  'POST /api/position/refresh',
]);
/** Prefixes with their own audit events (sign-in, keys) or that act elsewhere
 *  (this server pairing with, or changing, another site). */
const OWN_EVENTS = ['/api/auth/', '/api/remote/', '/api/agent/remote/'];

export const ALERT_QUIET_MS = 10 * 60_000;
const lastAlert = new Map<string, number>();

/** The top-level field names of a JSON body, for the audit log. */
export function fieldNames(body: unknown): string[] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return [];
  return Object.keys(body)
    .filter((k) => /^[A-Za-z0-9_.-]{1,40}$/.test(k))
    .slice(0, 20);
}

/** Whether a reply body says the request was refused ({ error }). */
function refused(payload: unknown): boolean {
  if (typeof payload !== 'string') return false;
  try {
    const j = JSON.parse(payload) as { error?: unknown };
    return !!j && typeof j === 'object' && !!j.error;
  } catch {
    return false;
  }
}

/** The route as declared, "PUT /api/probes/:id", or null when it does not count. */
export function changeRoute(req: FastifyRequest): string | null {
  if (req.zone !== 'remote') return null;
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return null;
  const opts = req.routeOptions;
  if ((opts?.config as { access?: string } | undefined)?.access !== 'admin') return null;
  const url = opts.url ?? '';
  if (OWN_EVENTS.some((p) => url.startsWith(p))) return null;
  const route = `${req.method} ${url}`;
  return NOT_CHANGES.has(route) ? null : route;
}

export function installRemoteChangeAudit(app: FastifyInstance): void {
  app.addHook('onSend', async (req, reply, payload) => {
    if (reply.statusCode >= 400) return payload;
    const route = changeRoute(req);
    if (!route || refused(payload)) return payload;
    try {
      noteChange(req, route);
    } catch (e) {
      console.error('[auth] could not record a remote settings change', e);
    }
    return payload;
  });
}

function noteChange(req: FastifyRequest, route: string): void {
  const now = Date.now();
  const key = req.headers.authorization ? requestApiKey(req) : null;
  const session = key ? null : requestSession(req);
  const username = getAuthUser()?.username ?? null;
  const subject = key ? key.keyId : session ? username : null;
  const params = (req.params ?? {}) as Record<string, unknown>;
  const target = typeof params.id === 'string' ? params.id.slice(0, 64) : undefined;
  const detail: Record<string, unknown> = { route, fields: fieldNames(req.body) };
  if (target) detail.target = target;
  if (key) detail.client = key.name;
  const ctx = {
    zone: req.zone,
    ip: req.ip ?? null,
    userAgent: headerValue(req.headers['user-agent']) ?? null,
    now,
  };
  audit('config_changed', ctx, subject, detail);

  const who = key ? `key:${key.keyId}` : `user:${subject ?? ''}`;
  const last = lastAlert.get(who);
  if (last !== undefined && now - last < ALERT_QUIET_MS) return;
  lastAlert.set(who, now);
  if (lastAlert.size > 200) lastAlert.delete(lastAlert.keys().next().value!);
  alertEvent('remote_config_changed', 'info', ctx, {
    route,
    fields: detail.fields,
    ...(key ? { client: key.name } : { username }),
  });
}

/** For tests: forget when the last alerts were raised. */
export function resetRemoteChangeAlerts(): void {
  lastAlert.clear();
}
