// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * The "site settings" view (remote-access design §7, decision 4): the settings
 * page of this server can show and change the settings of a site it is paired
 * with through the cloud relay. The page sends the same requests as for this
 * server, to `/api/agent/remote/<group id>/site/<route>`; this server sends
 * them on to the site with the group's API key, over the pinned connection,
 * and passes the reply back as it is.
 *
 * Only the routes in SITE_ROUTES go through: the settings the view shows
 * (alert rules, probes, notifications, the cloud heartbeat, data retention)
 * and the step-up. The site decides the rest: a read-only key gets
 * auth.keyScope, a change from outside without a recent code gets
 * auth.stepUpRequired — passed on as site.stepUpRequired, so the page asks for
 * the SITE's code and does not confuse it with a step-up for this server.
 * web/assets/js/core/api.js has the same list (a unit test keeps them equal).
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { getDeviceGroups } from '../db/dao.js';
import { agentForward } from '../grpc/agent-providers.js';
import { failure, storedRelaySpec } from './agent-pair-routes.js';

/** METHOD path, `:id` for one path segment. Keep in step with core/api.js. */
export const SITE_ROUTES = [
  'GET /api/auth/state',
  'POST /api/auth/step-up',
  'GET /api/config/alert-rules',
  'PUT /api/config/alert-rules',
  'GET /api/config/heartbeat',
  'PUT /api/config/heartbeat',
  'POST /api/tools/heartbeat/test',
  'POST /api/tools/heartbeat/health',
  'GET /api/config/retention',
  'PUT /api/config/retention',
  'GET /api/notifications',
  'PUT /api/notifications',
  'GET /api/notifications/queue',
  'GET /api/notifications/template',
  'POST /api/notifications/template/preview',
  'POST /api/notifications/test',
  'GET /api/probes',
  'POST /api/probes',
  'POST /api/probes/recommended',
  'PUT /api/probes/:id',
  'DELETE /api/probes/:id',
  'POST /api/probes/:id/run',
  'GET /api/probes/:id/history',
] as const;

const PATTERNS = SITE_ROUTES.map((r) => {
  const [method, path] = r.split(' ');
  const re = new RegExp('^' + path.replace(/:id/g, '[A-Za-z0-9_-]{1,64}') + '$');
  return { method, re };
});

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

/** Whether the view may send this request to a site. */
export function siteRouteAllowed(method: string, pathname: string): boolean {
  return PATTERNS.some((p) => p.method === method && p.re.test(pathname));
}

const PREFIX = /^\/api\/agent\/remote\/([^/?]+)\/site(\/api\/[^?]*)(\?.*)?$/;

function send(reply: FastifyReply, status: number, body: object) {
  return reply.code(status).send(body);
}

export function registerSiteRoutes(app: FastifyInstance): void {
  app.route({
    method: ['GET', 'POST', 'PUT', 'DELETE'],
    url: '/api/agent/remote/:id/site/*',
    config: { access: 'admin' },
    handler: async (req, reply) => {
      const m = PREFIX.exec(req.url);
      const method = req.method as Method;
      if (!m || !siteRouteAllowed(method, m[2]))
        return send(reply, 403, { data: null, error: 'site.notAllowed' });
      const id = decodeURIComponent(m[1]);
      const spec = storedRelaySpec(getDeviceGroups().find((g) => g.id === id));
      if (!spec) return send(reply, 404, { data: null, error: 'site.notPaired' });
      let res;
      try {
        res = await agentForward(
          spec,
          method,
          m[2] + (m[3] ?? ''),
          method === 'GET' || method === 'DELETE' ? undefined : (req.body ?? {}),
        );
      } catch (e) {
        return send(reply, 502, failure(e));
      }
      let j: { data?: unknown; error?: unknown; errorParams?: unknown } | null;
      try {
        j = JSON.parse(res.body.toString('utf8'));
      } catch {
        j = null;
      }
      if (!j || typeof j !== 'object')
        return send(reply, 502, {
          data: null,
          error: 'pair.unreachable',
          errorParams: { reason: `HTTP ${res.status}` },
        });
      // The site's step-up, not this server's (see above). A Bearer caller is
      // never asked to sign in; were it, that is not this browser's sign-in.
      if (j.error === 'auth.stepUpRequired') j = { ...j, error: 'site.stepUpRequired' };
      else if (j.error === 'auth.loginRequired') j = { ...j, error: 'auth.keyRevoked' };
      return send(reply, res.status, j);
    },
  });
}
