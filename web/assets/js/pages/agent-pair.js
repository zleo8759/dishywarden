// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Pairing a device group with a site through the cloud relay (remote-access
 * design §5.4, §11, "Add a remote site"), in the device group form:
 *
 *   1. the site's address → this server connects and shows the certificate's
 *      key fingerprint, to compare with the one on the site's settings page;
 *   2. once the person confirms it: the site's API token
 *      → the site hands this server an API key (kept on the
 *      server; the page only gets a pairing id);
 *   3. pick the site's device group, which names this one; saving the group
 *      stores the key.
 *
 * Also: trusting a site's new certificate key after relay_pin_mismatch.
 */
function agentPair() {
  return {
    pairForm: null,

    _emptyPairForm() {
      return {
        url: '',
        probe: null, // POST /api/agent/remote/probe
        confirmed: false,
        token: '', // the site's API token
        noExpiry: false,
        busy: false,
        err: null,
        result: null, // POST /api/agent/remote/pair: { pairingId, groups, scopes, ... }
        remoteName: '',
      };
    },

    /** The form opened: relay mode for a paired group, a fresh pairing form. */
    _resetPairForm(group) {
      this.pairForm = this._emptyPairForm();
      if (group?.agentUrl) this.pairForm.url = group.agentUrl;
    },

    /** A paired group being edited and not being paired again. */
    pairKept() {
      return !!this.editingDevice?.agentUrl && !this.pairForm?.repair;
    },

    startRepair() {
      const url = this.editingDevice?.agentUrl || '';
      this.pairForm = { ...this._emptyPairForm(), url, repair: true };
    },

    _pairError(r) {
      return r.params && r.params.reason
        ? withDetail(errText(r.error), r.params.reason)
        : errText({ code: r.error, params: r.params || {} });
    },

    /** A sign-in link pasted as the address: the address and the token in one. */
    splitLoginLink() {
      const m = /^\s*(https:\/\/[^/#]+)\/login\.html#token=(\S+)\s*$/.exec(this.pairForm.url);
      if (!m) return;
      this.pairForm.url = m[1];
      this.pairForm.token = m[2];
    },

    async probeSite() {
      const f = this.pairForm;
      f.err = null;
      f.probe = null;
      f.confirmed = false;
      f.result = null;
      f.busy = true;
      const r = await API.raw('POST', '/api/agent/remote/probe', { url: f.url });
      f.busy = false;
      if (r.error) {
        f.err = this._pairError(r);
        return;
      }
      f.probe = r.data;
      f.url = r.data.url;
    },

    async pairSite() {
      const f = this.pairForm;
      f.err = null;
      f.busy = true;
      const r = await API.raw('POST', '/api/agent/remote/pair', {
        url: f.url,
        pin: f.probe?.cert?.spki,
        token: f.token.trim(),
        noExpiry: f.noExpiry,
      });
      f.busy = false;
      if (r.error) {
        f.err = this._pairError(r);
        return;
      }
      f.token = '';
      f.result = r.data;
      const first = r.data.groups.find((g) => g.method === 'grpc' && g.active);
      f.remoteName = first ? first.name : '';
      if (first) this.deviceForm.name = first.name;
    },

    pickRemoteGroup(name) {
      this.pairForm.remoteName = name;
      this.deviceForm.name = name;
    },

    /** Extra fields for saving the group (saveDeviceGroup). */
    pairSaveFields() {
      if (this.deviceForm.method !== 'agent') return {};
      if (this.deviceForm.agentMode === 'lan') return { agentMode: 'lan' };
      const f = this.pairForm;
      if (f?.result) return { agentMode: 'relay', agentPairing: f.result.pairingId };
      return { agentMode: 'relay' };
    },

    pairGroupLabel(g) {
      if (g.method !== 'grpc') return tf('pair_group_method', { name: g.name, method: g.method });
      return g.active ? g.name : tf('pair_group_inactive', { name: g.name });
    },

    /** "abcd…" host of a paired group, for the device table. */
    relayHost(g) {
      try {
        return new URL(g.agentUrl).host;
      } catch (e) {
        return g.agentUrl || '';
      }
    },

    async trustNewPin(g) {
      const actual = g.agentPinMismatch?.actual;
      if (!actual) return;
      if (!confirm(tf('pair_trust_confirm', { name: g.name, pin: actual }))) return;
      const r = await API.raw('POST', '/api/devices/' + encodeURIComponent(g.id) + '/agent-pin', {
        pin: actual,
      });
      if (r.error) {
        pairToast('error', this._pairError(r));
        return;
      }
      pairToast('success', t('pair_trusted'));
      await this._loadDeviceGroups();
    },
  };
}

function pairToast(type, msg) {
  if (typeof window.toast === 'function') window.toast(type, msg);
}
