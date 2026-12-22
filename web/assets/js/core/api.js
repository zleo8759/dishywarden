// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * DishyWarden HTTP client.
 *
 * Every API endpoint returns { data: ... } — this module unwraps that envelope
 * so callers always receive the inner payload. Errors are thrown as objects
 * with { code, message, status } for the UI to localize via t().
 */
const API = (() => {
  const BASE = '';

  // Login (remote-access design §11). A request from a browser that has to log
  // in and has not answers 401 auth.loginRequired: go to the login page, once,
  // and come back here afterwards. An admin change from outside more than 10
  // minutes after the last code answers auth.stepUpRequired: the app asks for
  // a code (setStepUpHandler) and the request is sent again.
  let stepUpHandler = null;
  let leaving = false;

  // The site settings view (remote-access design §7): while a paired site is
  // selected on the settings page, the requests for the settings it shows go
  // to that site, through this server: /api/agent/remote/<group>/site/<path>.
  // Keep in step with SITE_ROUTES in server/src/api/site-routes.ts (a unit test
  // compares them). GET /api/auth/state and POST /api/auth/step-up are
  // forwarded too, but only when asked for by name (sitePath): this page's own
  // sign-in state must not be replaced by the site's.
  // site-routes:begin
  const SITE_ROUTES = [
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
  ];
  // site-routes:end
  const SITE_PATTERNS = SITE_ROUTES.map((r) => {
    const [method, p] = r.split(' ');
    return { method, re: new RegExp('^' + p.replace(/:id/g, '[A-Za-z0-9_-]{1,64}') + '$') };
  });
  let site = '';
  const sitePath = (id, path) => '/api/agent/remote/' + encodeURIComponent(id) + '/site' + path;
  /** Where a request goes: { url, site } (site = '' for this server). */
  function target(method, path) {
    if (!site) return { url: path, site: '' };
    const pathname = path.split('?')[0];
    if (!SITE_PATTERNS.some((p) => p.method === method && p.re.test(pathname)))
      return { url: path, site: '' };
    return { url: sitePath(site, path), site };
  }
  /** The site a forwarded request was for, from its URL. */
  function siteOf(url) {
    const m = /^\/api\/agent\/remote\/([^/]+)\/site\//.exec(url);
    return m ? decodeURIComponent(m[1]) : '';
  }

  function goLogin() {
    if (leaving) return;
    if (/\/login\.html$/.test(location.pathname)) return;
    leaving = true;
    const back = location.pathname + location.search + location.hash;
    location.href = 'login.html?next=' + encodeURIComponent(back);
  }

  /** Ask for a code once for every request waiting on it; true when given.
   *  `forSite`: the code is the site's (the site settings view), not this server's. */
  const stepUpPendingFor = {};
  function askStepUp(forSite) {
    if (!stepUpHandler) return Promise.resolve(false);
    const k = forSite || '';
    if (!stepUpPendingFor[k]) {
      stepUpPendingFor[k] = Promise.resolve(stepUpHandler(k))
        .catch(() => false)
        .finally(() => {
          delete stepUpPendingFor[k];
        });
    }
    return stepUpPendingFor[k];
  }

  /** What to do about an auth error code: 'retry' after a step-up, else nothing. */
  async function onAuthError(code, url) {
    if (code === 'auth.loginRequired') goLogin();
    else if (code === 'auth.stepUpRequired' && (await askStepUp(''))) return 'retry';
    else if (code === 'site.stepUpRequired' && siteOf(url) && (await askStepUp(siteOf(url))))
      return 'retry';
    return null;
  }
  // The device group this browser is looking at (several can be active). Sent
  // with every request as X-Device-Id so the server answers for that device;
  // empty means the server's default device.
  let device = (typeof localStorage !== 'undefined' && localStorage.getItem('sl-device')) || '';
  const withDevice = (headers) => {
    if (device) headers['X-Device-Id'] = device;
    return headers;
  };

  /**
   * Thin fetch wrapper that unwraps { data } and normalises errors.
   * Never sends Content-Type on bodyless requests (Fastify 400 otherwise).
   */
  async function request(method, path, body, retried) {
    const to = target(method, path);
    const opts = { method, headers: to.site ? {} : withDevice({}) };
    if (body !== undefined && body !== null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }

    let res;
    try {
      res = await fetch(BASE + to.url, opts);
    } catch (e) {
      throw { code: 'NETWORK', message: e.message || 'Network error', status: 0 };
    }

    // 204 No Content — success with no body
    if (res.status === 204) return null;

    let payload;
    try {
      payload = await res.json();
    } catch (e) {
      payload = null;
    }

    if (!res.ok) {
      if (
        res.status === 401 &&
        !retried &&
        (await onAuthError(payload?.error, to.url)) === 'retry'
      ) {
        return request(method, path, body, true);
      }
      throw {
        code: payload?.error || 'HTTP_' + res.status,
        message: payload?.error || res.statusText,
        status: res.status,
        params: payload?.errorParams || {},
      };
    }

    // Unwrap { data } envelope — all API responses use this shape
    return payload?.data !== undefined ? payload.data : payload;
  }

  return {
    get(path) {
      return request('GET', path);
    },
    put(path, body) {
      return request('PUT', path, body);
    },
    /** Select the device to look at ('' = the server's default device). */
    setDevice(id) {
      device = id || '';
      if (device) localStorage.setItem('sl-device', device);
      else localStorage.removeItem('sl-device');
    },
    getDevice() {
      return device;
    },
    /** `path` with the selected device as a query parameter — for downloads and
     *  links, which cannot carry the header. */
    withDeviceQuery(path) {
      if (!device) return path;
      return path + (path.includes('?') ? '&' : '?') + 'device=' + encodeURIComponent(device);
    },
    post(path, body) {
      return request('POST', path, body);
    },
    del(path) {
      return request('DELETE', path);
    },
    /** fn(site) asks the user for an authenticator code — this server's, or
     *  with a site id the site's — and resolves true once accepted. */
    setStepUpHandler(fn) {
      stepUpHandler = fn;
    },
    /** Send the settings view's requests to this paired site ('' = this server). */
    setSite(id) {
      site = id || '';
    },
    getSite() {
      return site;
    },
    /** A path on a paired site, through this server (never rewritten again). */
    sitePath,

    /**
     * Envelope-preserving variant for endpoints that report VALIDATION failures
     * as HTTP 200 + { data: null, error: '<i18n key>' } rather than a 4xx —
     * /api/notifications and /api/devices both do this. request() would hand
     * back null and drop the key, leaving the UI unable to say *what* was wrong,
     * so those callers use this and localize `error` via t().
     *
     * Returns { data, error, status }; never throws.
     */
    async raw(method, path, body, retried) {
      const to = target(method, path);
      const opts = { method, headers: to.site ? {} : withDevice({}) };
      if (body !== undefined && body !== null) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
      }
      let res;
      try {
        res = await fetch(BASE + to.url, opts);
      } catch (e) {
        return { data: null, error: 'NETWORK', status: 0 };
      }
      let payload = null;
      try {
        payload = await res.json();
      } catch (e) {
        payload = null;
      }
      if (
        res.status === 401 &&
        !retried &&
        (await onAuthError(payload?.error, to.url)) === 'retry'
      ) {
        return this.raw(method, path, body, true);
      }
      const data = payload && payload.data !== undefined ? payload.data : payload;
      let error = (payload && payload.error) || null;
      if (!error && !res.ok) error = 'HTTP_' + res.status;
      // errorParams: the specifics behind an error key (a reason, a value).
      return { data, error, status: res.status, params: (payload && payload.errorParams) || null };
    },
  };
})();
