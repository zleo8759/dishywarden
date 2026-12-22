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
  let stepUpPending = null;
  let leaving = false;

  function goLogin() {
    if (leaving) return;
    if (/\/login\.html$/.test(location.pathname)) return;
    leaving = true;
    const back = location.pathname + location.search + location.hash;
    location.href = 'login.html?next=' + encodeURIComponent(back);
  }

  /** Ask for a code once for every request waiting on it; true when given. */
  function askStepUp() {
    if (!stepUpHandler) return Promise.resolve(false);
    if (!stepUpPending) {
      stepUpPending = Promise.resolve(stepUpHandler())
        .catch(() => false)
        .finally(() => {
          stepUpPending = null;
        });
    }
    return stepUpPending;
  }

  /** What to do about an auth error code: 'retry' after a step-up, else nothing. */
  async function onAuthError(code) {
    if (code === 'auth.loginRequired') goLogin();
    else if (code === 'auth.stepUpRequired' && (await askStepUp())) return 'retry';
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
    const opts = { method, headers: withDevice({}) };
    if (body !== undefined && body !== null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }

    let res;
    try {
      res = await fetch(BASE + path, opts);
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
      if (res.status === 401 && !retried && (await onAuthError(payload?.error)) === 'retry') {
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
    /** fn() asks the user for an authenticator code and resolves true once accepted. */
    setStepUpHandler(fn) {
      stepUpHandler = fn;
    },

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
      const opts = { method, headers: withDevice({}) };
      if (body !== undefined && body !== null) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
      }
      let res;
      try {
        res = await fetch(BASE + path, opts);
      } catch (e) {
        return { data: null, error: 'NETWORK', status: 0 };
      }
      let payload = null;
      try {
        payload = await res.json();
      } catch (e) {
        payload = null;
      }
      if (res.status === 401 && !retried && (await onAuthError(payload?.error)) === 'retry') {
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
