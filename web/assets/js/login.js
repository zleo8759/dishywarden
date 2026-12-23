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
   * The token of a sign-in link (login.html#token=…, also as a QR code). Taken
   * out of the address at once, so it stays neither there nor in the history.
   */
  function takeLinkToken() {
    const m = /^#token=(\S+)$/.exec(location.hash);
    if (!m) return '';
    history.replaceState(null, '', location.pathname + location.search);
    return m[1];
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

  function note(text) {
    $('note').hidden = false;
    $('note').textContent = text;
    $('login').hidden = true;
  }

  async function post(path, body) {
    let res;
    try {
      res = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        credentials: 'same-origin',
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
    return { data: payload?.data };
  }

  async function start() {
    const linkToken = takeLinkToken();
    fill();
    let state = null;
    try {
      const res = await fetch('/api/auth/state', { cache: 'no-store' });
      state = (await res.json())?.data;
    } catch (e) {
      note(errText('NETWORK'));
      return;
    }
    if (!state) {
      note(errText('NETWORK'));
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
    $('login').hidden = false;
    $('token').focus();
    if (linkToken) signIn(linkToken);
  }

  async function signIn(token) {
    if (busy) return;
    busy = true;
    error(null);
    const r = await post('/api/auth/login', { token, remember: $('remember').checked });
    busy = false;
    $('token').value = '';
    if (r.error) {
      error(r.error);
      $('token').focus();
      return;
    }
    location.replace(nextUrl());
  }

  $('login').addEventListener('submit', (e) => {
    e.preventDefault();
    signIn($('token').value.trim());
  });

  // A link opened in the tab that already shows this page: only the hash changes.
  window.addEventListener('hashchange', () => {
    const token = takeLinkToken();
    if (token && !$('login').hidden) signIn(token);
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
