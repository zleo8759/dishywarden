// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Alert tools — the state and methods behind:
 *   - the alert page's snooze / false-positive actions,
 *   - the settings "Alerting" tab: rule thresholds + switches, probes, and the
 *     offline notification queue.
 *
 * alertTools() returns a plain object that slMonitor() spreads into the Alpine
 * component, so every method runs with `this` = the app (it reads this.page,
 * calls this._loadAlerts(), ...). Kept out of index.html so it is linted.
 *
 * Writes go through API.raw: these endpoints answer a validation failure as
 * 200 + { error: '<i18n key>' } and a non-local caller as 403, and both need
 * to reach the user as a readable message.
 */

/** Durations offered by the snooze buttons (ms). */
const SNOOZE_1H = 3600_000;
const SNOOZE_24H = 24 * 3600_000;

/** Types offered for a new probe. Single-resolver DNS and TLS are still run
 *  for probes that already exist, but they raise no alert and are not offered. */
const PROBE_TYPES = ['ping', 'dns_dual', 'traceroute'];

/** A blank probe form. */
function emptyProbeForm() {
  return {
    id: '',
    name: '',
    type: 'ping',
    target: '',
    server: '',
    baseline: '1.1.1.1',
    interval: 60,
    timeout: 5,
    enabled: true,
  };
}

function alertTools() {
  return {
    /* ---- state ---- */
    alertSnoozes: [],
    atBusy: false,

    ruleCfg: null, // { thresholds, rules: [{ id, severity, defaultEnabled, enabled }] }
    ruleForm: { latencyMs: 100, lossPct: 5, enabled: {} },
    ruleErr: null,

    probes: [],
    probeForm: null, // null = form closed
    probeErr: null,
    probeRunning: '', // id of the probe being run on demand

    notifyQueue: { pending: 0, internet: 'unknown' },

    /** The offered types, plus the legacy type of the probe being edited. */
    probeTypeOptions() {
      const cur = this.probeForm && this.probeForm.type;
      return cur && !PROBE_TYPES.includes(cur) ? [...PROBE_TYPES, cur] : PROBE_TYPES;
    },

    /* ---- shared ---- */
    /** Message for a failed API.raw call: 403 means "not from this machine". */
    atErrText(r) {
      if (r.status === 403) return t('auth.loopbackOnly');
      const key = r.error || 'NETWORK';
      return errText(key);
    },
    atToast(type, msg) {
      if (typeof window.toast === 'function') window.toast(type, msg);
    },

    /* ---- alert page: snooze ---- */
    async loadSnoozes() {
      const r = await API.raw('GET', '/api/alerts/snoozes');
      this.alertSnoozes = Array.isArray(r.data) ? r.data : [];
    },
    /** Snooze an alert's type. mode: 'temporary' (with durationMs) or 'until_resolved'. */
    async snoozeAlert(a, mode, durationMs) {
      this.atBusy = true;
      try {
        const body =
          mode === 'temporary' ? { type: a.type, mode, durationMs } : { type: a.type, mode };
        const r = await API.raw('POST', '/api/alerts/snooze', body);
        if (r.error) return this.atToast('error', this.atErrText(r));
        this.atToast('success', t('sn_done'));
        await this.reloadAlertTools();
      } finally {
        this.atBusy = false;
      }
    },
    async unsnoozeType(type) {
      this.atBusy = true;
      try {
        const r = await API.raw('DELETE', '/api/alerts/snooze?type=' + encodeURIComponent(type));
        if (r.error) return this.atToast('error', this.atErrText(r));
        await this.reloadAlertTools();
      } finally {
        this.atBusy = false;
      }
    },
    snooze1h(a) {
      return this.snoozeAlert(a, 'temporary', SNOOZE_1H);
    },
    snooze24h(a) {
      return this.snoozeAlert(a, 'temporary', SNOOZE_24H);
    },
    /** The snooze in force for an alert's type, or null. */
    snoozeOf(a) {
      if (a.snooze) return a.snooze;
      const s = this.alertSnoozes.find((x) => x.type === a.type);
      return s ? { mode: s.mode, untilTs: s.until_ts } : null;
    },
    snoozeLabel(s) {
      if (!s) return '';
      if (s.mode === 'until_resolved' || (!s.untilTs && !s.until_ts)) {
        return t('sn_until_resolved_on');
      }
      return tf('sn_until', { time: this.fmtTime(s.untilTs || s.until_ts) });
    },
    snoozeTypeName(s) {
      const key = 'alm.type.' + s.type;
      const text = t(key);
      return text === key ? s.type : text;
    },

    /* ---- alert page: false positive ---- */
    async setFalsePositive(a, value) {
      this.atBusy = true;
      try {
        const r = await API.raw('POST', '/api/alerts/' + a.id + '/false-positive', { value });
        if (r.error) return this.atToast('error', this.atErrText(r));
        this.atToast('success', value ? t('fp_marked') : t('fp_unmarked'));
        await this.reloadAlertTools();
      } finally {
        this.atBusy = false;
      }
    },
    /** Pretty-print an alert's payload for the detail row. */
    alertEvidenceText(a) {
      if (!a.payload_json) return '';
      try {
        return JSON.stringify(JSON.parse(a.payload_json), null, 2);
      } catch (_e) {
        return String(a.payload_json);
      }
    },
    /* ---- alert page: counts ---- */
    /** Faults live right now, from the server's single definition (active, not
     *  marked false positive). Drives the nav badge and the dashboard tile from
     *  any page, so the badge no longer waits for the dashboard to be opened. */
    async refreshAlertBadge() {
      const r = await API.raw('GET', '/api/alerts/active-count');
      if (r.data && typeof r.data.active === 'number') this.setAlertBadge(r.data.active);
    },
    setAlertBadge(n) {
      this.dash.alertCount = n;
      const nav = this.NAV.find((x) => x.page === 'alerts');
      if (nav) nav.badge = n;
    },
    /** The active tile's colour: its worst active severity, plain when none. */
    alertActiveTone() {
      const a = this.alertSeverity.active;
      return a.critical ? 'danger' : a.warning ? 'warn' : '';
    },
    /** Row count behind each filter tab — counted over the list the table shows. */
    alertTabCount(filter) {
      const list = this.alertList || [];
      return filter === 'all' ? list.length : list.filter((a) => a.status === filter).length;
    },
    /** One cell of the per-module panel: a status total, or one severity of it. */
    alertModuleCount(module, status, level) {
      const m = this.alertModules && this.alertModules[module];
      const bucket = m && m[status];
      if (!bucket) return 0;
      return (level ? bucket[level] : bucket.total) || 0;
    },
    /** How long a fault lasted, or has lasted so far while it is still active. */
    alertDurationText(a) {
      if (a.pointInTime) return '--';
      if (a.status === 'active') {
        // clockTick re-evaluates this every 30 s so an open page keeps counting.
        const now = Math.max(this.clockTick || 0, Date.now());
        return this.fmtUptime(Math.max(0, Math.round((now - a.ts) / 1000)));
      }
      return a.durationMs == null ? '--' : this.fmtUptime(Math.round(a.durationMs / 1000));
    },

    async reloadAlertTools() {
      await this.loadSnoozes();
      if (this.page === 'alerts') await this._loadAlerts();
      // Marking a false positive changes how many faults count as active.
      await this.refreshAlertBadge();
    },

    /* ---- settings: alert rules ---- */
    async loadRuleCfg() {
      const r = await API.raw('GET', '/api/config/alert-rules');
      if (r.error || !r.data) {
        this.ruleErr = this.atErrText(r);
        return;
      }
      this.ruleErr = null;
      this.ruleCfg = r.data;
      this.ruleForm = {
        latencyMs: r.data.thresholds.highLatencyMs,
        // Stored as a 0..1 ratio, edited as a percentage.
        lossPct: Math.round(r.data.thresholds.highPacketLoss * 1000) / 10,
        enabled: Object.fromEntries(r.data.rules.map((x) => [x.id, x.enabled])),
      };
    },
    ruleName(id) {
      const key = 'alm.type.' + id;
      const text = t(key);
      return text === key ? id : text;
    },
    async saveRuleCfg() {
      this.atBusy = true;
      try {
        const r = await API.raw('PUT', '/api/config/alert-rules', {
          thresholds: {
            highLatencyMs: Number(this.ruleForm.latencyMs),
            highPacketLoss: Number(this.ruleForm.lossPct) / 100,
          },
          enabled: this.ruleForm.enabled,
        });
        if (r.error || !r.data) {
          this.ruleErr = this.atErrText(r);
          return;
        }
        this.ruleErr = null;
        this.ruleCfg = r.data;
        // Show what the server actually stored: an out-of-range value falls
        // back to its default there, and the form should say so.
        this.ruleForm.latencyMs = r.data.thresholds.highLatencyMs;
        this.ruleForm.lossPct = Math.round(r.data.thresholds.highPacketLoss * 1000) / 10;
        this.atToast('success', t('ar_saved'));
      } finally {
        this.atBusy = false;
      }
    },

    /* ---- settings: probes ---- */
    async loadProbes() {
      const r = await API.raw('GET', '/api/probes');
      this.probes = Array.isArray(r.data) ? r.data : [];
    },
    probeAdd() {
      this.probeErr = null;
      this.probeForm = emptyProbeForm();
    },
    probeEdit(p) {
      this.probeErr = null;
      this.probeForm = {
        ...emptyProbeForm(),
        ...p,
        server: p.server || '',
        baseline: p.baseline || '1.1.1.1',
      };
    },
    probeCancel() {
      this.probeForm = null;
      this.probeErr = null;
    },
    /** Only the fields the chosen type uses are sent. */
    probeBody(f) {
      const body = {
        name: f.name,
        type: f.type,
        target: f.target,
        interval: Number(f.interval),
        timeout: Number(f.timeout),
        enabled: f.enabled !== false,
        server: '',
        baseline: '',
      };
      if (f.type === 'dns' || f.type === 'dns_dual') body.server = f.server || '';
      if (f.type === 'dns_dual') body.baseline = f.baseline || '';
      return body;
    },
    async probeSave() {
      const f = this.probeForm;
      if (!f) return;
      this.atBusy = true;
      try {
        const r = f.id
          ? await API.raw('PUT', '/api/probes/' + f.id, this.probeBody(f))
          : await API.raw('POST', '/api/probes', this.probeBody(f));
        if (r.error) {
          this.probeErr = this.atErrText(r);
          return;
        }
        this.probeForm = null;
        this.probeErr = null;
        await this.loadProbes();
      } finally {
        this.atBusy = false;
      }
    },
    /** Add the starter set (two public pings + one dual DNS) that is missing. */
    async probeAddRecommended() {
      this.atBusy = true;
      try {
        const r = await API.raw('POST', '/api/probes/recommended');
        if (r.error) {
          this.atToast('error', this.atErrText(r));
          return;
        }
        const n = (r.data && r.data.added) || 0;
        this.atToast(
          n ? 'success' : 'info',
          n ? tf('pb_recommended_added', { n }) : t('pb_recommended_none'),
        );
        await this.loadProbes();
      } finally {
        this.atBusy = false;
      }
    },
    async probeToggle(p) {
      const r = await API.raw('PUT', '/api/probes/' + p.id, { enabled: !p.enabled });
      if (r.error) this.atToast('error', this.atErrText(r));
      await this.loadProbes();
    },
    async probeDelete(p) {
      if (!window.confirm(tf('pb_delete_confirm', { name: p.name }))) return;
      const r = await API.raw('DELETE', '/api/probes/' + p.id);
      if (r.error) this.atToast('error', this.atErrText(r));
      await this.loadProbes();
    },
    async probeRun(p) {
      this.probeRunning = p.id;
      try {
        const r = await API.raw('POST', '/api/probes/' + p.id + '/run');
        if (r.error) this.atToast('error', this.atErrText(r));
        await this.loadProbes();
      } finally {
        this.probeRunning = '';
      }
    },
    /** A live result from the WebSocket ('probe' frame): update the row in place. */
    onProbeFrame(d) {
      if (!d || !d.probeId) return;
      const i = this.probes.findIndex((p) => p.id === d.probeId);
      if (i >= 0) {
        this.probes[i] = {
          ...this.probes[i],
          state: {
            probeId: d.probeId,
            last: d.last,
            reachable: d.reachable,
            consecutiveFailures: d.consecutiveFailures,
          },
        };
      }
    },
    /** 'ok' | 'fail' | 'idle' (disabled, or not run yet). */
    probeStatus(p) {
      if (!p.enabled || !p.state || !p.state.last) return 'idle';
      return p.state.reachable ? 'ok' : 'fail';
    },
    probeLastText(p) {
      const last = p.state && p.state.last;
      if (!last) return t('pb_never');
      if (last.ok) {
        const rtt = last.rttMs == null ? '' : Math.round(last.rttMs * 10) / 10 + ' ms';
        return [rtt, probeDetailText(last.detail)].filter(Boolean).join(' · ');
      }
      const n = p.state.consecutiveFailures;
      // dns_dual explains itself in its note; otherwise say why, in words.
      const why = probeDetailText(last.detail);
      const text = why ? t('pb_fail') + ' (' + why + ')' : withDetail(t('pb_fail'), last.error);
      return text + (n > 1 ? ' ×' + n : '');
    },
    probeTargetText(p) {
      if (p.type === 'dns_dual') {
        return (
          p.target + ' (' + (p.server || t('pb_system_dns')) + ' / ' + (p.baseline || '') + ')'
        );
      }
      if (p.type === 'dns' && p.server) return p.target + ' @' + p.server;
      return p.target;
    },

    /* ---- settings: notification queue ---- */
    async loadNotifyQueue() {
      const r = await API.raw('GET', '/api/notifications/queue');
      if (r.data && typeof r.data.pending === 'number') this.notifyQueue = r.data;
    },

    /** Everything the settings "Alerting" tab shows. */
    async loadAlertingTab() {
      await Promise.all([this.loadRuleCfg(), this.loadProbes(), this.loadNotifyQueue()]);
    },
  };
}
