// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * The login page (login.html): password first, then the authenticator code.
 * The server keeps the limits (5 failures a minute per address, a lockout for
 * logins from outside); this page only shows what it answers.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  let challenge = null;
  let recovery = false;
  let busy = false;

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

  function show(id) {
    for (const s of ['step-password', 'step-code']) $(s).hidden = s !== id;
    const first = id === 'step-password' ? $('username') : $('code');
    if (first) first.focus();
  }

  function error(code) {
    const el = $('error');
    el.hidden = !code;
    el.textContent = code ? errText(code) : '';
  }

  function note(text) {
    $('note').hidden = false;
    $('note').textContent = text;
    show(null);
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

  function setRecovery(on) {
    recovery = on;
    const code = $('code');
    code.value = '';
    code.maxLength = on ? 11 : 6;
    code.inputMode = on ? 'text' : 'numeric';
    code.autocomplete = on ? 'off' : 'one-time-code';
    code.placeholder = on ? 'xxxxx-xxxxx' : '123456';
    $('code-label').textContent = t(on ? 'ra_enter_recovery' : 'ra_enter_code');
    $('use-recovery').textContent = t(on ? 'ra_use_code' : 'ra_use_recovery');
    code.focus();
  }

  async function start() {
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
    if (!state.enrolled) {
      note(t('ra_login_not_set'));
      return;
    }
    if (state.zone === 'remote' && !state.secure) {
      note(t('auth.httpsRequired'));
      return;
    }
    if (state.zone === 'lan') {
      $('zone-hint').hidden = false;
      $('zone-hint').textContent = t('ra_login_lan_hint');
    }
    setRecovery(false);
    show('step-password');
  }

  $('step-password').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    error(null);
    const r = await post('/api/auth/login', {
      username: $('username').value,
      password: $('password').value,
    });
    busy = false;
    if (r.error) {
      error(r.error);
      $('password').value = '';
      $('password').focus();
      return;
    }
    challenge = r.data.challenge;
    setRecovery(false);
    show('step-code');
  });

  $('step-code').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    error(null);
    const r = await post('/api/auth/login/totp', {
      challenge,
      code: $('code').value.trim(),
      remember: $('remember').checked,
    });
    busy = false;
    if (r.error) {
      // The challenge is gone (expired, or too many wrong codes): start over.
      if (r.error === 'auth.loginRequired') {
        challenge = null;
        $('password').value = '';
        show('step-password');
        error('auth.loginExpired');
        return;
      }
      error(r.error);
      $('code').value = '';
      $('code').focus();
      return;
    }
    $('password').value = '';
    location.replace(nextUrl());
  });

  $('use-recovery').addEventListener('click', () => setRecovery(!recovery));

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
