// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Remote login, the page side:
 *   - who is looking (GET /api/auth/state) and the header's sign-out button,
 *   - the settings section: the switch and the API token
 *     (this computer only), the way in through the cloud relay, the clients that
 *     are signed in, and the log.
 */

/** Recent sign-ins shown in settings (the log on the server holds more kinds). */
const AUTH_LOG_LIMIT = 200;
/** Rows of the list on a page: clients first, then the sign-ins. */
const AUTH_PAGE_SIZE = 10;

function remoteAuth() {
  return {
    /* ---- state ---- */
    auth: null, // GET /api/auth/state
    remoteLogin: false, // GET /api/agent/access, with agentToken (index.html)
    accessBusy: false,
    lanLogin: false, // the server listens on the local network (HOST=0.0.0.0)
    lanUrls: [],
    lanFixed: false, // in a container with a published port: no switch
    rotateDays: 7, // a new token every so many days; 0 = never by itself
    nextRotateAt: null,
    qrOpen: false, // the sign-in link's QR code, on this computer only
    authSessions: [], // signed-in browsers
    authKeys: [], // GET /api/remote/keys: paired DishyWarden servers
    authLog: [],
    authPage: 0,

    relay: null, // GET /api/relay
    relayBusy: false,
    relayOpen: false, // the tunnel's details row
    _relayPoll: null,
    _accessWatch: null,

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

    /** Seen from another device, where everything is read-only. */
    isRemote() {
      return !!this.auth && this.auth.zone !== 'local';
    },

    async _loadRemoteAuth() {
      await this._loadAuthState();
      await Promise.all([this._loadAuthActivity(), this._loadRelay()]);
      if (this.relay?.enabled && !this.relayReady()) this._pollRelay();
      this._watchAccess();
    },

    _setAccess(d) {
      this.remoteLogin = !!d?.remote;
      this.agentToken = d?.token || null;
      this.lanLogin = !!d?.lan;
      this.lanUrls = d?.lanUrls || [];
      this.lanFixed = !!d?.lanFixed;
      this.rotateDays = d?.rotateDays ?? 7;
      this.nextRotateAt = d?.nextRotateAt ?? null;
      const tok = this.agentToken || '';
      this.tokenMasked = tok.length > 12 ? tok.slice(0, 6) + '…' + tok.slice(-6) : tok;
    },

    /** This computer only: elsewhere the server refuses, and nothing is shown. */
    async _loadAgentAccess() {
      const r = await API.raw('GET', '/api/agent/access');
      this._setAccess(r.error ? null : r.data);
    },

    /** The server replaces the token on schedule: while the settings are open, the
     *  token, the link and the QR code follow. */
    _watchAccess() {
      clearInterval(this._accessWatch);
      if (!this.authIsLocal()) return;
      this._accessWatch = setInterval(async () => {
        if (this.page !== 'settings') return clearInterval(this._accessWatch);
        if (this.accessBusy) return;
        const r = await API.raw('GET', '/api/agent/access', null, true);
        // A change made here in the meantime has the newer answer.
        if (!r.error && !this.accessBusy) this._setAccess(r.data);
      }, 15_000);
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
        const ok = await this._putAccess({ remote: on }, 'saved');
        if (ok && on) this._pollRelay();
      }
      box.checked = this.remoteLogin; // refused or cancelled: back to what holds
    },

    async toggleLanLogin(box) {
      await this._putAccess({ lan: box.checked }, 'saved');
      box.checked = this.lanLogin; // refused: back to what holds
    },

    /** The choices, with a period set some other way (the API) among them. */
    rotateChoices() {
      return [...new Set([1, 7, 14, 30, 90, this.rotateDays])]
        .filter((n) => n > 0)
        .sort((a, b) => a - b);
    },

    async setRotateDays(select) {
      await this._putAccess({ rotateDays: Number(select.value) }, 'saved');
      select.value = String(this.rotateDays); // refused: back to what holds
    },

    rotateHint() {
      if (!this.nextRotateAt) return t('ra_rotate_never');
      const date = new Date(this.nextRotateAt).toLocaleString(this.lang, {
        dateStyle: 'medium',
        timeStyle: 'short',
      });
      return tf('ra_rotate_hint', { date });
    },

    async regenerateToken() {
      if (!confirm(t('ra_regen_confirm'))) return;
      await this._putAccess({ regenerate: true }, 'token_regenerated');
    },

    copyToken() {
      return this._copy(this.agentToken, 'token_copied');
    },

    async _copy(text, done) {
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        raToast('info', t(done));
      } catch {
        raToast('error', t('ra_relay_copy_failed'));
      }
    },

    /**
     * The address through the cloud server with the token in its fragment, which
     * a browser never sends: login.js signs in with it. '' without an address.
     */
    loginLink(masked = false) {
      const token = masked ? this.tokenMasked : this.agentToken;
      if (!this.remoteLogin || !this.relay?.url || !token) return '';
      return this.relay.url + 'login.html#token=' + token;
    },

    copyLoginLink() {
      return this._copy(this.loginLink(), 'ra_link_copied');
    },

    /** Can the address be opened right now? */
    relayReady() {
      return this.relayState() === 'online' && !!this.relay?.cert?.ok;
    },

    /* ---- remote access through the cloud relay ---- */

    async _loadRelay() {
      if (!this.authIsLocal()) return;
      const r = await API.raw('GET', '/api/relay', null, true);
      if (!r.error) this.relay = r.data;
    },

    /** Ask again every 2 s, for up to 5 minutes, until the link can be opened. An
     *  error does not end it: the server tries again by itself, and the link and
     *  its QR code have to appear then. */
    _pollRelay() {
      clearInterval(this._relayPoll);
      let n = 0;
      this._relayPoll = setInterval(async () => {
        await this._loadRelay();
        const done = !this.relay?.enabled || this.relayReady() || this.page !== 'settings';
        if (++n >= 150 || done) {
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

    copyRelayUrl() {
      return this._copy(this.relay?.url, 'ra_relay_copied');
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

    /** What is wrong or awaited, shown in the row itself; '' when all is well. */
    relayProblem() {
      const r = this.relay;
      if (!r?.enabled) return '';
      if (r.register) return errText(r.register.error);
      if (r.tunnel?.lastError && r.tunnel.state !== 'online') return r.tunnel.lastError;
      if (r.hostname && !r.cert?.ok)
        return r.acme?.busy ? t('ra_relay_cert_busy') : this.relayCertText();
      if (r.ct?.unexpected) return this.relayCtText();
      if (r.usage?.throttled) return t('ra_relay_throttled_hint');
      return '';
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
      if (!this.authIsLocal()) return;
      const [s, l, k] = await Promise.all([
        API.raw('GET', '/api/auth/sessions', null, true),
        API.raw('GET', '/api/auth/log?event=login&limit=' + AUTH_LOG_LIMIT, null, true),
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
        name: this.shortAgent(s.userAgent) || '—',
      }));
      const servers = this.authKeys
        .filter((k) => k.live)
        .map((k) => ({
          ...k,
          key: 'k' + k.id,
          browser: false,
          ip: k.lastUsedIp,
          lastSeenAt: k.lastUsedAt,
        }));
      const seen = (c) => c.lastSeenAt || c.createdAt;
      return [...browsers, ...servers].sort((a, b) => seen(b) - seen(a));
    },

    /** Remote login is off: clients stay listed, and are back once it is on. */
    clientsShutOut() {
      return this.authIsLocal() && !this.remoteLogin;
    },

    /** The connection to the cloud server is not counted: it heads every page. */
    authPages() {
      return Math.ceil((this.authClients().length + this.authLog.length) / AUTH_PAGE_SIZE) || 1;
    },

    /** The page shown; the last one when the list got shorter. */
    authPageNow() {
      return Math.min(this.authPage, this.authPages() - 1);
    },

    authPageClients() {
      const from = this.authPageNow() * AUTH_PAGE_SIZE;
      return this.authClients().slice(from, from + AUTH_PAGE_SIZE);
    },

    authPageLog() {
      const from = this.authPageNow() * AUTH_PAGE_SIZE - this.authClients().length;
      return this.authLog.slice(Math.max(0, from), Math.max(0, from + AUTH_PAGE_SIZE));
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

/** An SVG QR code for a string, drawn on this page (assets/vendor/qrcode.js). */
function qrSvg(text) {
  if (typeof qrcode !== 'function') return '';
  const qr = qrcode(0, 'L');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
}

/** The app's toast (defined in index.html), when it is there. */
function raToast(type, msg) {
  if (typeof window.toast === 'function') window.toast(type, msg);
}
