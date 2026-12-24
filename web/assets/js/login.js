// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * The login page (login.html): the API token gives this browser a session.
 * The server keeps the limits (5 failures a minute per address); this page
 * only shows what it answers.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  let busy = false;

  /**
   * The token of a sign-in link (login.html#token=…, also as a QR code). It
   * stays in the address until the server has answered, so that reloading a page
   * stuck on a slow link tries again; then it goes, from the history too.
   */
  function linkToken() {
    return /^#token=(\S+)$/.exec(location.hash)?.[1] || '';
  }

  function dropLinkToken() {
    if (linkToken()) history.replaceState(null, '', location.pathname + location.search);
  }

  /** Where to go once signed in: a path on this server, nothing else. */
  function nextUrl() {
    const n = new URLSearchParams(location.search).get('next') || '/';
    return n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/\\') ? n : '/';
  }

  function fill() {
    document.documentElement.lang = typeof SL !== 'undefined' && SL?.lang ? SL.lang : initialLang();
    document.querySelectorAll('[data-t]').forEach((el) => {
      el.textContent = t(el.getAttribute('data-t'));
    });
    document.title = t('ra_login_title') + ' — DishyWarden';
  }

  function error(code) {
    const el = $('error');
    el.hidden = !code;
    el.textContent = code ? errText(code) : '';
  }

  function note(text, canRetry = false) {
    $('note').hidden = false;
    $('note').textContent = text;
    $('login').hidden = true;
    $('retry').hidden = !canRetry;
  }

  function showForm() {
    $('note').hidden = $('retry').hidden = true;
    $('login').hidden = false;
    $('token').focus();
  }

  /** No answer, or one from something in between: worth another try. */
  const isNetworkError = (code) => code === 'NETWORK' || /^HTTP_5/.test(code);

  /** Repeat a request that got no answer: 4 tries, 1, 2 and 4 s apart. */
  async function persist(request) {
    for (let i = 0; ; i++) {
      const r = await request();
      if (!r.error || !isNetworkError(r.error) || i === 3) return r;
      await new Promise((done) => setTimeout(done, 1000 * 2 ** i));
    }
  }

  async function request(path, options) {
    let res;
    try {
      res = await fetch(path, {
        cache: 'no-store',
        credentials: 'same-origin',
        signal: AbortSignal.timeout(30_000),
        ...options,
      });
    } catch (e) {
      return { error: 'NETWORK' };
    }
    let payload = null;
    try {
      payload = await res.json();
    } catch (e) {
      payload = null;
    }
    if (!res.ok || payload?.error) return { error: payload?.error || 'HTTP_' + res.status };
    // Cut off on the way: no answer either.
    if (!payload?.data) return { error: 'NETWORK' };
    return { data: payload.data };
  }

  const post = (path, body) =>
    request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  async function start() {
    fill();
    // From a link or QR code: say so, instead of an empty field to fill in.
    if (linkToken()) note(t('ra_signing_in'));
    const { data: state } = await persist(() => request('/api/auth/state'));
    if (!state) {
      note(errText('NETWORK'), true);
      return;
    }
    if (state.authenticated || !state.loginRequired) {
      location.replace(nextUrl());
      return;
    }
    if (!state.enabled) {
      note(t('ra_login_not_set'));
      return;
    }
    if (state.zone === 'remote' && !state.secure) {
      note(t('auth.httpsRequired'));
      return;
    }
    if (linkToken()) signInByLink();
    else showForm();
  }

  /** Sign in with the link's token; the form only comes up when it is refused. */
  async function signInByLink() {
    if (busy) return;
    busy = true;
    error(null);
    note(t('ra_signing_in'));
    const token = linkToken();
    // Remembered: whoever scans a code should not need it again tomorrow.
    const r = await persist(() => post('/api/auth/login', { token, remember: true }));
    busy = false;
    if (r.error && isNetworkError(r.error)) {
      note(errText('NETWORK'), true);
      return;
    }
    dropLinkToken();
    if (r.error) {
      showForm();
      error(r.error);
      return;
    }
    location.replace(nextUrl());
  }

  async function signIn(token) {
    if (busy) return;
    busy = true;
    error(null);
    const r = await post('/api/auth/login', { token, remember: $('remember').checked });
    busy = false;
    if (r.error) {
      // Not the token's fault: leave it there for the next try.
      if (!isNetworkError(r.error)) $('token').value = '';
      error(isNetworkError(r.error) ? 'NETWORK' : r.error);
      $('token').focus();
      return;
    }
    $('token').value = '';
    location.replace(nextUrl());
  }

  $('login').addEventListener('submit', (e) => {
    e.preventDefault();
    signIn($('token').value.trim());
  });

  $('retry').addEventListener('click', () => start());

  // A link opened in the tab that already shows this page: only the hash changes.
  window.addEventListener('hashchange', () => {
    if (linkToken()) signInByLink();
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
