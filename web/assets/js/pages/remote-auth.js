// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Remote access, the page side (remote-access design §11):
 *   - who is looking (GET /api/auth/state) and the header's sign-out button,
 *   - the step-up dialog: an admin change from outside more than 10 minutes
 *     after the last code is refused with auth.stepUpRequired; API (core/api.js)
 *     calls askStepUpCode(), and sends the request again once a code is accepted,
 *   - the settings section: the administrator account, binding Google
 *     Authenticator (QR code drawn here by the vendored qrcode.js, so the
 *     secret never leaves this page), recovery codes, sessions, the audit log.
 *
 * Account and authenticator changes are this-computer-only on the server; the
 * section shows them read-only elsewhere.
 */

/** Recent audit entries shown in settings. */
const AUTH_LOG_LIMIT = 50;

function remoteAuth() {
  return {
    /* ---- state ---- */
    auth: null, // GET /api/auth/state
    authAccount: null, // GET /api/auth/account (this computer only)
    authForm: { username: '', password: '', password2: '' },
    authBusy: false,
    authErr: null,
    authEnroll: null, // { secret, uri, qr } while binding
    authEnrollCode: '',
    authRecovery: null, // recovery codes, shown once
    authSessions: [],
    authLog: [],
    authKeys: [], // GET /api/remote/keys: paired clients

    relay: null, // GET /api/relay
    relayBusy: false,
    _relayPoll: null,

    stepUpOpen: false,
    stepUpCode: '',
    stepUpErr: null,
    stepUpBusy: false,
    stepUpSite: '', // the code is for this paired site (site settings view), '' = this server
    _stepUpResolve: null,

    /* ---- who is looking ---- */

    async _initAuth() {
      API.setStepUpHandler((site) => this.askStepUpCode(site));
      await this._loadAuthState();
    },

    async _loadAuthState() {
      const r = await API.raw('GET', '/api/auth/state');
      if (!r.error) this.auth = r.data;
      return this.auth;
    },

    /** The step-up dialog's hint: this server, or which site the code is for. */
    stepUpHint() {
      if (!this.stepUpSite) return t('ra_stepup_hint');
      const g = (this.deviceGroups || []).find((x) => x.id === this.stepUpSite);
      return tf('site_stepup_hint', { name: g ? g.name : this.stepUpSite });
    },

    /** Signed in with a session (only then is there anything to sign out of). */
    authSignedIn() {
      return !!this.auth?.authenticated;
    },

    async signOut() {
      await API.raw('POST', '/api/auth/logout');
      location.href = 'login.html';
    },

    /* ---- step-up ---- */

    askStepUpCode(site) {
      this.stepUpSite = site || '';
      this.stepUpCode = '';
      this.stepUpErr = null;
      this.stepUpOpen = true;
      this.$nextTick?.(() => document.getElementById('step-up-code')?.focus());
      return new Promise((resolve) => {
        this._stepUpResolve = resolve;
      });
    },

    async submitStepUp() {
      if (this.stepUpBusy) return;
      this.stepUpBusy = true;
      this.stepUpErr = null;
      const site = this.stepUpSite;
      const path = site ? API.sitePath(site, '/api/auth/step-up') : '/api/auth/step-up';
      const r = await API.raw('POST', path, { code: this.stepUpCode }, true);
      this.stepUpBusy = false;
      if (r.error) {
        this.stepUpErr = r.error;
        this.stepUpCode = '';
        return;
      }
      this.stepUpOpen = false;
      if (site) this._loadSiteKey?.();
      else this._loadAuthState();
      this._stepUpResolve?.(true);
      this._stepUpResolve = null;
    },

    cancelStepUp() {
      this.stepUpOpen = false;
      this._stepUpResolve?.(false);
      this._stepUpResolve = null;
    },

    /* ---- settings: account ---- */

    authIsLocal() {
      return this.auth?.zone === 'local';
    },

    async _loadRemoteAuth() {
      await this._loadAuthState();
      if (this.authIsLocal()) {
        const a = await API.raw('GET', '/api/auth/account');
        this.authAccount = a.error ? null : a.data;
        if (this.authAccount?.username && !this.authForm.username) {
          this.authForm.username = this.authAccount.username;
        }
      }
      await Promise.all([this._loadAuthActivity(), this._loadRelay()]);
    },

    /* ---- remote access through the cloud relay ---- */

    /** Admin level: here, on the LAN without agent mode, and from outside after a step-up. */
    async _loadRelay() {
      if (this.auth?.zone === 'remote' && !this.auth?.stepUpUntil) return;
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

    async toggleRelay(on) {
      if (this.relayBusy) return;
      if (!on && !confirm(t('ra_relay_off_confirm'))) {
        this.relay = { ...this.relay };
        return;
      }
      this.relayBusy = true;
      const r = await API.raw('PUT', '/api/relay', { enabled: on });
      this.relayBusy = false;
      if (r.error) raToast('error', errText(r.error));
      if (r.data) this.relay = r.data;
      else await this._loadRelay();
      if (on) this._pollRelay();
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

    /** off | online | connecting | retrying | error */
    relayState() {
      const r = this.relay;
      if (!r?.enabled) return 'off';
      if (r.register) return 'error';
      return r.tunnel?.state === 'idle' || !r.tunnel ? 'connecting' : r.tunnel.state;
    },

    relayStateClass() {
      return {
        off: 'badge-gray',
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

    /** Sessions and the audit log: admin level, so from outside only after a step-up. */
    async _loadAuthActivity() {
      if (!this.authIsLocal() && !this.auth?.stepUpUntil) return;
      const [s, l, k] = await Promise.all([
        API.raw('GET', '/api/auth/sessions', null, true),
        API.raw('GET', '/api/auth/log?limit=' + AUTH_LOG_LIMIT, null, true),
        API.raw('GET', '/api/remote/keys', null, true),
      ]);
      this.authSessions = s.error ? [] : s.data || [];
      this.authLog = l.error ? [] : l.data || [];
      this.authKeys = k.error ? [] : k.data || [];
    },

    async saveAuthAccount() {
      this.authErr = null;
      if (this.authForm.password !== this.authForm.password2) {
        this.authErr = 'auth.passwordMismatch';
        return;
      }
      const changing = !!this.authAccount?.exists;
      if (changing && !confirm(t('ra_change_confirm'))) return;
      this.authBusy = true;
      const r = await API.raw('PUT', '/api/auth/account', {
        username: this.authForm.username.trim(),
        password: this.authForm.password,
      });
      this.authBusy = false;
      if (r.error) {
        this.authErr = r.error;
        return;
      }
      this.authAccount = r.data;
      this.authForm.password = '';
      this.authForm.password2 = '';
      raToast('success', t('saved'));
      this._loadAuthActivity();
    },

    async deleteAuthAccount() {
      if (!confirm(t('ra_delete_confirm'))) return;
      const r = await API.raw('DELETE', '/api/auth/account');
      if (r.error) {
        raToast('error', errText(r.error));
        return;
      }
      this.authAccount = r.data;
      this.authEnroll = null;
      this.authRecovery = null;
      this.authForm = { username: '', password: '', password2: '' };
      raToast('success', t('ra_deleted'));
      this._loadAuthActivity();
    },

    /* ---- settings: authenticator ---- */

    async startAuthEnroll() {
      if (this.authAccount?.enrolled && !confirm(t('ra_rebind_confirm'))) return;
      this.authErr = null;
      this.authRecovery = null;
      const r = await API.raw('POST', '/api/auth/totp/enroll');
      if (r.error) {
        this.authErr = r.error;
        return;
      }
      this.authEnroll = { ...r.data, qr: qrSvg(r.data.uri) };
      this.authEnrollCode = '';
    },

    cancelAuthEnroll() {
      this.authEnroll = null;
      this.authEnrollCode = '';
    },

    /** The secret in groups of four, for typing into the app by hand. */
    authSecretGrouped() {
      return (this.authEnroll?.secret || '').replace(/(.{4})/g, '$1 ').trim();
    },

    async confirmAuthEnroll() {
      this.authErr = null;
      this.authBusy = true;
      const r = await API.raw('POST', '/api/auth/totp/confirm', { code: this.authEnrollCode });
      this.authBusy = false;
      if (r.error) {
        this.authErr = r.error;
        this.authEnrollCode = '';
        return;
      }
      this.authEnroll = null;
      this.authAccount = r.data.account;
      this.authRecovery = r.data.recoveryCodes;
      this._loadAuthActivity();
    },

    downloadRecoveryCodes() {
      const text =
        t('ra_recovery_file_head') + '\n\n' + (this.authRecovery || []).join('\n') + '\n';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      a.download = 'dishywarden-recovery-codes.txt';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    },

    /* ---- settings: sessions and log ---- */

    async revokeAuthSession(s) {
      const r = await API.raw('DELETE', '/api/auth/sessions/' + encodeURIComponent(s.id));
      if (r.error) {
        raToast('error', errText(r.error));
        return;
      }
      if (s.current) location.href = 'login.html';
      else this._loadAuthActivity();
    },

    async revokeAuthKey(k) {
      if (!confirm(tf('ra_key_revoke_confirm', { name: k.name }))) return;
      const r = await API.raw('DELETE', '/api/remote/keys/' + encodeURIComponent(k.id));
      if (r.error) {
        raToast('error', errText(r.error));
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

/** An SVG QR code for a string, drawn locally (assets/vendor/qrcode.js). */
function qrSvg(text) {
  if (typeof qrcode !== 'function') return '';
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
}

/** The app's toast (defined in index.html), when it is there. */
function raToast(type, msg) {
  if (typeof window.toast === 'function') window.toast(type, msg);
}
