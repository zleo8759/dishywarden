// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * The "site settings" view (remote-access design §7, decision 4): the settings
 * page shows and changes the settings of a site this server is paired with
 * through the cloud relay, with the same forms as for this server.
 *
 * Picking a site sends the requests of those forms to it (API.setSite, see
 * core/api.js); this server passes them on with the pairing's key. The
 * sections that are about this computer (device connection, remote access,
 * observer position, the service, updates) are hidden meanwhile. A change asks
 * for a code from the SITE's authenticator once every 10 minutes (the site's
 * step-up); a read-only pairing cannot save. Leaving the settings page goes
 * back to this server.
 */
function siteSettings() {
  return {
    settingsSite: '', // device group id of the site being set, '' = this server
    siteKey: null, // the site's GET /api/auth/state key: { id, scopes, stepUpUntil }
    siteErr: null,
    siteLoading: false,

    /** Paired relay groups whose settings can be shown. */
    siteChoices() {
      return (this.deviceGroups || []).filter((g) => g.agentUrl && g.hasAgentKey);
    },

    settingsSiteGroup() {
      return this.siteChoices().find((g) => g.id === this.settingsSite) || null;
    },

    /** Something else than the site's own settings is on screen: hide the forms. */
    siteBlocked() {
      return !!this.settingsSite && (this.siteLoading || !!this.siteErr || !this.siteKey);
    },

    siteCanWrite() {
      return !!this.siteKey && (this.siteKey.scopes || []).includes('admin');
    },

    siteStepUpText() {
      const until = this.siteKey && this.siteKey.stepUpUntil;
      if (until && until > Date.now())
        return tf('site_stepup_until', { time: this.fmtTime(until) });
      return t('site_stepup_needed');
    },

    async selectSettingsSite(id) {
      id = id || '';
      if (id === this.settingsSite) return;
      if (!this._confirmLeaveOps()) {
        // Put the picker back: the select already shows the new choice.
        const keep = this.settingsSite;
        this.settingsSite = id;
        this.$nextTick?.(() => (this.settingsSite = keep));
        return;
      }
      this.settingsSite = id;
      API.setSite(id);
      this.siteKey = null;
      this.siteErr = null;
      if (id) {
        this.siteLoading = true;
        await this._loadSiteKey();
        this.siteLoading = false;
        if (this.siteErr) return;
      }
      await this._reloadSettingsView();
    },

    async _loadSiteKey() {
      const id = this.settingsSite;
      if (!id) return;
      const r = await API.raw('GET', API.sitePath(id, '/api/auth/state'));
      if (id !== this.settingsSite) return;
      if (r.error) {
        this.siteErr = this._pairError(r);
        return;
      }
      if (!r.data || !r.data.key) {
        this.siteErr = t('auth.keyRevoked');
        return;
      }
      this.siteKey = r.data.key;
    },

    async siteRetry() {
      const id = this.settingsSite;
      this.settingsSite = '';
      await this.selectSettingsSite(id);
    },

    /** The settings shown, loaded again from wherever API now sends them. */
    async _reloadSettingsView() {
      await this._loadSettings();
      if (this.setTab === 'alerting') await this.loadAlertingTab();
    },

    /** Back to this server's settings (leaving the settings page). */
    leaveSiteSettings() {
      if (!this.settingsSite) return;
      this.settingsSite = '';
      this.siteKey = null;
      this.siteErr = null;
      API.setSite('');
      void this._reloadSettingsView();
    },
  };
}
