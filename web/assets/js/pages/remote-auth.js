// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Remote login, the page side:
 *   - who is looking (GET /api/auth/state) and the header's sign-out button,
 *   - the settings section: the switch, the API token it creates and agent mode
 *     (this computer only), the way in through the cloud relay, the clients that
 *     are signed in, and the log.
 */

/** Recent audit entries shown in settings. */
const AUTH_LOG_LIMIT = 50;

function remoteAuth() {
  return {
    /* ---- state ---- */
    auth: null, // GET /api/auth/state
    remoteLogin: false, // GET /api/agent/access, with agentMode / agentToken (index.html)
    accessBusy: false,
    authSessions: [], // signed-in browsers
    authKeys: [], // GET /api/remote/keys: paired DishyWarden servers
    authLog: [],

    relay: null, // GET /api/relay
    relayBusy: false,
    _relayPoll: null,

    /* ---- who is looking ---- */

    async _initAuth() {
      await this._loadAuthState();
    },

    async _loadAuthState() {
      const r = await API.raw('GET', '/api/auth/state');
      if (!r.error) this.auth = r.data;
      return this.auth;
    },

    /** Signed in with a session (only then is there anything to sign out of). */
    authSignedIn() {
      return !!this.auth?.authenticated;
    },

    async signOut() {
      await API.raw('POST', '/api/auth/logout');
      location.href = 'login.html';
    },

    /* ---- settings: the switches and the API token ---- */

    authIsLocal() {
      return this.auth?.zone === 'local';
    },

    /** May see the clients and the log (admin level on the server). */
    authCanManage() {
      return !!this.auth && (!this.auth.loginRequired || this.auth.authenticated);
    },

    async _loadRemoteAuth() {
      await this._loadAuthState();
      await Promise.all([this._loadAuthActivity(), this._loadRelay()]);
    },

    _setAccess(d) {
      this.remoteLogin = !!d?.remote;
      this.agentMode = !!d?.mode;
      this.agentToken = d?.token || null;
      const tok = this.agentToken || '';
      this.tokenMasked = tok.length > 12 ? tok.slice(0, 6) + '…' + tok.slice(-6) : tok;
    },

    /** This computer only: elsewhere the server refuses, and nothing is shown. */
    async _loadAgentAccess() {
      const r = await API.raw('GET', '/api/agent/access');
      this._setAccess(r.error ? null : r.data);
    },

    async _putAccess(body, done) {
      this.accessBusy = true;
      const r = await API.raw('PUT', '/api/agent/access', body);
      this.accessBusy = false;
      if (r.error) raToast('error', errText(r.error));
      else {
        this._setAccess(r.data);
        raToast('success', t(done));
      }
      await this._loadRemoteAuth();
      return !r.error;
    },

    async toggleRemoteLogin(box) {
      const on = box.checked;
      if (on || confirm(t('ra_off_confirm'))) {
        if ((await this._putAccess({ remote: on }, 'saved')) && on) this._pollRelay();
      }
      box.checked = this.remoteLogin; // refused or cancelled: back to what holds
    },

    async toggleAgentMode(box) {
      await this._putAccess({ mode: box.checked }, 'saved');
      box.checked = this.agentMode;
    },

    async regenerateToken() {
      if (!confirm(t('ra_regen_confirm'))) return;
      await this._putAccess({ regenerate: true }, 'token_regenerated');
    },

    async copyToken() {
      if (!this.agentToken) return;
      try {
        await navigator.clipboard.writeText(this.agentToken);
        raToast('info', t('token_copied'));
      } catch {
        raToast('error', t('ra_relay_copy_failed'));
      }
    },

    /* ---- remote access through the cloud relay ---- */

    async _loadRelay() {
      if (!this.authCanManage()) return;
      const r = await API.raw('GET', '/api/relay', null, true);
      if (!r.error) this.relay = r.data;
    },

    /** Ask again every 2 s for a while after a change, until the tunnel settles. */
    _pollRelay() {
      clearInterval(this._relayPoll);
      let n = 0;
      this._relayPoll = setInterval(async () => {
        await this._loadRelay();
        const st = this.relay?.tunnel?.state;
        if (++n >= 15 || !this.relay?.enabled || st === 'online' || this.relay?.register) {
          clearInterval(this._relayPoll);
        }
      }, 2000);
    },

    async rotateRelay() {
      if (this.relayBusy || !confirm(t('ra_relay_rotate_confirm'))) return;
      this.relayBusy = true;
      const r = await API.raw('POST', '/api/relay/rotate');
      this.relayBusy = false;
      if (r.data) this.relay = r.data;
      if (r.error) raToast('error', errText(r.error));
      else {
        raToast('success', t('ra_relay_rotated'));
        this._pollRelay();
      }
    },

    async copyRelayUrl() {
      if (!this.relay?.url) return;
      try {
        await navigator.clipboard.writeText(this.relay.url);
        raToast('info', t('ra_relay_copied'));
      } catch {
        raToast('error', t('ra_relay_copy_failed'));
      }
    },

    /** off | waiting | online | connecting | retrying | error */
    relayState() {
      const r = this.relay;
      if (!r?.enabled) return 'off';
      // Nothing is wrong: no relay on the cloud server yet, or no dish so far.
      if (['relay.notOpen', 'relay.noDevice'].includes(r.register?.error)) return 'waiting';
      if (r.register) return 'error';
      return r.tunnel?.state === 'idle' || !r.tunnel ? 'connecting' : r.tunnel.state;
    },

    relayStateClass() {
      return {
        off: 'badge-gray',
        waiting: 'badge-gray',
        online: 'badge-green',
        connecting: 'badge-blue',
        retrying: 'badge-yellow',
        error: 'badge-red',
      }[this.relayState()];
    },

    relayCertText() {
      const c = this.relay?.cert;
      if (!c) return '';
      if (c.ok) {
        const until = c.notAfter ? new Date(c.notAfter).toLocaleDateString() : '';
        const ca = { letsencrypt: "Let's Encrypt", zerossl: 'ZeroSSL' }[this.relay?.acme?.ca];
        return tf('ra_relay_cert_ok', { date: until }) + (ca ? ' · ' + ca : '');
      }
      return t('ra_relay_cert_' + (c.problem || 'missing'));
    },

    /** Get a certificate now, without waiting out the backoff (this computer only). */
    async renewRelayCert() {
      if (this.relayBusy) return;
      this.relayBusy = true;
      if (this.relay?.acme)
        this.relay = { ...this.relay, acme: { ...this.relay.acme, busy: true } };
      const r = await API.raw('POST', '/api/relay/cert');
      this.relayBusy = false;
      if (r.data) this.relay = r.data;
      else await this._loadRelay();
      if (r.error) raToast('error', errText(r.error));
    },

    relayDate(ts) {
      return ts ? new Date(ts).toLocaleDateString() : '';
    },

    relayTime(ts) {
      return ts ? new Date(ts).toLocaleString() : '';
    },

    relayCertError() {
      const e = this.relay?.acme?.lastError;
      if (!e) return '';
      const ca = { letsencrypt: "Let's Encrypt", zerossl: 'ZeroSSL' }[e.ca] || '';
      return (ca ? ca + ': ' : '') + (e.detail || e.type || '');
    },

    relayCertHint() {
      const kind = this.relay?.acme?.lastError?.kind;
      return kind === 'validation' || kind === 'rateLimited' ? t('ra_relay_cert_hint_' + kind) : '';
    },

    relayUsageText() {
      const u = this.relay?.usage;
      if (!u) return '';
      const gb = (n) =>
        n >= 1e9 ? (n / 1e9).toFixed(n >= 1e10 ? 0 : 1) + ' GB' : (n / 1e6).toFixed(0) + ' MB';
      return gb(u.used) + ' / ' + gb(u.limit);
    },

    relayCtText() {
      const c = this.relay?.ct;
      if (!c) return '';
      if (c.unexpected) return tf('ra_relay_ct_bad', { n: c.unexpected });
      if (c.lastError && !c.lastOkAt) return t('ra_relay_ct_error');
      if (!c.lastOkAt) return t('ra_relay_ct_pending');
      return tf('ra_relay_ct_ok', { date: this.relayDate(c.lastOkAt) });
    },

    async _loadAuthActivity() {
      if (!this.authCanManage()) return;
      const [s, l, k] = await Promise.all([
        API.raw('GET', '/api/auth/sessions', null, true),
        API.raw('GET', '/api/auth/log?limit=' + AUTH_LOG_LIMIT, null, true),
        API.raw('GET', '/api/remote/keys', null, true),
      ]);
      this.authSessions = s.error ? [] : s.data || [];
      this.authLog = l.error ? [] : l.data || [];
      this.authKeys = k.error ? [] : k.data || [];
    },

    /** Browsers and paired servers in one list, the most recently active first. */
    authClients() {
      const browsers = this.authSessions.map((s) => ({
        ...s,
        key: 's' + s.id,
        browser: true,
        admin: true,
        name: this.shortAgent(s.userAgent) || '—',
      }));
      const servers = this.authKeys
        .filter((k) => k.live)
        .map((k) => ({
          ...k,
          key: 'k' + k.id,
          browser: false,
          admin: k.scopes.includes('admin'),
          ip: k.lastUsedIp,
          lastSeenAt: k.lastUsedAt,
        }));
      const seen = (c) => c.lastSeenAt || c.createdAt;
      return [...browsers, ...servers].sort((a, b) => seen(b) - seen(a));
    },

    async revokeAuthClient(c) {
      if (!c.browser && !confirm(tf('ra_key_revoke_confirm', { name: c.name }))) return;
      const path = c.browser ? '/api/auth/sessions/' : '/api/remote/keys/';
      const r = await API.raw('DELETE', path + encodeURIComponent(c.id));
      if (r.error) {
        raToast('error', errText(r.error));
        return;
      }
      if (c.browser && c.current) {
        location.href = 'login.html';
        return;
      }
      raToast('success', t('ra_key_revoked_done'));
      this._loadAuthActivity();
    },

    async revokeAllAuthSessions() {
      if (!confirm(t('ra_signout_all_confirm'))) return;
      const r = await API.raw('DELETE', '/api/auth/sessions');
      if (r.error) {
        raToast('error', errText(r.error));
        return;
      }
      raToast('success', t('ra_signed_out_all'));
      if (this.authSignedIn()) location.href = 'login.html';
      else this._loadAuthActivity();
    },

    authEventText(e) {
      const key = 'ra_ev_' + e.event;
      const s = t(key);
      const text = s === key ? e.event : s;
      const d = e.detail;
      if (e.event !== 'config_changed' || !d || !d.route) return text;
      const who = d.client ? ' (' + d.client + ')' : '';
      return text + ': ' + this.configAreaText(d.route) + who;
    },

    /** "PUT /api/config/alert-rules" → the settings section it belongs to. */
    configAreaText(route) {
      const path = String(route).split(' ')[1] || '';
      const areas = [
        ['/api/config/alert-rules', 'ar_title'],
        ['/api/notifications', 'notify_title'],
        ['/api/probes', 'pb_title'],
        ['/api/config/heartbeat', 'cm_title'],
        ['/api/config/retention', 'mod_global'],
        ['/api/devices', 'conn_groups'],
        ['/api/alerts', 'nav_alerts'],
      ];
      const hit = areas.find(([p]) => path.startsWith(p));
      return hit ? t(hit[1]) : route;
    },

    authZoneText(z) {
      return z ? t('ra_zone_' + z) : '';
    },

    /** A short "Browser on OS" from a User-Agent. */
    shortAgent(ua) {
      if (!ua) return '';
      const b = /Edg\//.test(ua)
        ? 'Edge'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Firefox\//.test(ua)
            ? 'Firefox'
            : /Safari\//.test(ua)
              ? 'Safari'
              : '';
      const os = /Windows/.test(ua)
        ? 'Windows'
        : /Android/.test(ua)
          ? 'Android'
          : /iPhone|iPad/.test(ua)
            ? 'iOS'
            : /Mac OS X/.test(ua)
              ? 'macOS'
              : /Linux/.test(ua)
                ? 'Linux'
                : '';
      return [b, os].filter(Boolean).join(' · ') || ua.slice(0, 40);
    },
  };
}

/** The app's toast (defined in index.html), when it is there. */
function raToast(type, msg) {
  if (typeof window.toast === 'function') window.toast(type, msg);
}
