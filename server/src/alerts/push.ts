// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Alert-push engine — the Phase 2 delivery layer. When an alert_event lands
 * (insertAlertEvent in db/dao.ts fires `void dispatchAlert(event)`), this
 * applies the noise gates (global enable / severity floor / DND window /
 * per-type rate-limit) then fans the event out to every enabled channel
 * (email via nodemailer, webhook via native fetch). All sends are fire-and-
 * forget + try/catch so a bad webhook URL or SMTP outage never crashes the
 * collector poll loop — the same fire-and-forget ethos as link-fail.ts/persist.ts.
 *
 * No I/O on import: nodemailer is dynamically `await import()`-ed on the first
 * email send (cached by the module system), so this module loads with zero
 * external deps and a missing/unused email config adds nothing to startup. It
 * does NOT import the DAO (avoids a cycle: dao → push → classify/notify-config
 * is one-way). The DAO reads 'notify_config' and hands it here via
 * setCachedNotifyConfig; the API calls the same setter after a PUT to hot-swap.
 */

import { appConfig } from '../config/index.js';
import { classifyAlert } from './classify.js';
import { DEFAULT_NOTIFY_LANG, alertText, pushText, type AlertText } from './messages.js';
import type { NotifyLang, PushMessageKey } from './messages.js';
import type { AlertMeta } from './classify.js';
import type { AlertEventRow } from '../db/schema.js';
import type {
  NotifyConfig,
  NotifyChannel,
  EmailChannel,
  WebhookChannel,
  DndConfig,
  NotifySeverity,
} from './notify-config.js';
import { isCloudEmail } from './notify-config.js';
import {
  DEFAULT_WEBHOOK_TEMPLATE,
  buildTemplatedBody,
  formatDuration,
  type WebhookVars,
} from './webhook-template.js';
import { NotifyDispatcher, type InternetState, type NotifyQueueStore } from './dispatcher.js';
import { probeInternet } from './reachability.js';
import { isReminderEvent } from './reminder.js';

// In-memory config (loaded at boot by initAlerts + reloaded on PUT). null until
// initAlerts() runs — dispatchAlert no-ops while null so a pre-init alert can't
// push with a half-loaded config.
let cached: NotifyConfig | null = null;

// Per-type last-push ts for the rate-limit gate. In-memory (a restart resets it,
// same as link-fail.ts's dedup state) — a restart is rare and one extra push is
// harmless, so this needn't be persisted.
const lastPushByType = new Map<string, number>();
// Fires the dedup interval held back, by device + type. Their recovery is held
// back too: announcing the end of a fault that was never announced is noise,
// and for a flapping fault it would bring back the very stream of messages the
// interval exists to stop.
const mergedFires = new Set<string>();

// Cached nodemailer transporter per email-channel id. Reused across sends (a
// transporter holds a connection pool). Cleared on setCachedNotifyConfig so a
// credential rotation on PUT takes effect on the next send.
// Typed loosely: nodemailer's types are resolved at the dynamic import below,
// not at module scope — keeps this file free of a static nodemailer import.
const transporters = new Map<string, any>();

// LAN-first delivery + offline queue (alerts/dispatcher.ts). Null until
// configureNotifyQueue() runs at boot; while null, sends go out directly with no
// queueing — the pre-queue behaviour, which is also what a unit test of this
// module gets. The queue store is handed in rather than imported for the same
// reason the notify config is: this module must not import the DAO.
let dispatcher: NotifyDispatcher | null = null;

/** Give the engine its queue store (and, for tests, an internet probe). */
export function configureNotifyQueue(
  store: NotifyQueueStore,
  probe: () => Promise<boolean> = probeInternet,
): void {
  dispatcher = new NotifyDispatcher({
    store,
    probe,
    channels: () => (cached?.channels ?? []).filter((c) => !isCloudEmail(c)),
    send: (ch, event) =>
      sendChannel(
        ch,
        event,
        classifyAlert(event.type),
        resolveDashboardUrl(cached ?? ({ dashboardUrl: '' } as NotifyConfig)),
      ),
  });
}

/** Deliver queued notifications if the internet is back. Called on a timer. */
export async function flushNotifyQueue(): Promise<number> {
  return dispatcher ? dispatcher.flush() : 0;
}

/** Queue depth + what the engine currently believes about the internet. */
export function notifyQueueStatus(): { pending: number; internet: InternetState } {
  return {
    pending: dispatcher?.pendingCount() ?? 0,
    internet: dispatcher?.internetState() ?? 'unknown',
  };
}

/** Load (or reload) the notify config into the engine. Called by initAlerts at
 *  boot and by PUT /api/notifications after a write. Clears cached transporters
 *  so a rotated SMTP password / changed host is picked up on the next send. */
export function getCachedNotifyConfig(): NotifyConfig | null {
  return cached;
}

export function setCachedNotifyConfig(cfg: NotifyConfig): void {
  cached = cfg;
  transporters.clear();
}

/** Language picked in the browser (app_config `ui_lang`). Pushes follow it, so
 *  email/webhook text matches the interface. Set by initAlerts at boot and by
 *  PUT /api/config/ui-lang; null until a browser has opened the page. */
let uiLang: NotifyLang | null = null;

export function setPushUiLang(lang: NotifyLang | null): void {
  uiLang = lang;
}

/** Language of pushed messages: the interface language, else the stored
 *  notify language (only before any browser has reported one), else default. */
export function pushLang(): NotifyLang {
  return uiLang ?? cached?.lang ?? DEFAULT_NOTIFY_LANG;
}

export interface PushResult {
  name: string;
  type: string;
  ok: boolean;
  error?: string;
  /** True when the alert was parked in the offline queue instead of delivered. */
  queued?: boolean;
}

/** Dispatch one alert_event to all enabled channels. Returns per-channel
 *  results (used by POST /api/notifications/test). The DAO call site invokes
 *  this as `void dispatchAlert(e)` (fire-and-forget), so the awaits here run in
 *  the background and never block the DB write. opts.force bypasses the noise
 *  gates so the test endpoint always reaches every channel; opts.channelId
 *  (test only) narrows a forced send to that one channel. */
export async function dispatchAlert(
  event: AlertEventRow,
  opts?: { force?: boolean; channelId?: string },
): Promise<PushResult[]> {
  const cfg = cached;
  if (!cfg) return []; // not initialized
  const force = opts?.force === true;

  if (!force) {
    if (!cfg.enabled) return [];
    if (rank(event.severity) < rank(cfg.severityFloor)) return [];
    if (inDndWindow(cfg.dnd) && rank(event.severity) < rank(cfg.dnd.minSeverity)) return [];
  }

  const meta = classifyAlert(event.type);
  const dash = resolveDashboardUrl(cfg);
  // Per-channel routing floor (alert routing rule). force (the test endpoint) ignores
  // both the enable flag and the floors so an operator can verify every channel.
  // Cloud-delivered email channels are the cloud server's to send (heartbeat
  // lost only); local alerts never go through them, not even a test.
  const local = cfg.channels.filter((c) => !isCloudEmail(c));
  const targets = force
    ? local.filter((c) => !opts?.channelId || c.id === opts.channelId)
    : local.filter((c) => c.enabled && channelAcceptsSeverity(c, event.severity));

  if (!force) {
    // Bail BEFORE the throttle bookkeeping: an event that no channel is routed
    // to must not consume the per-type rate-limit slot, otherwise a routed-away
    // Warning could silence the next Critical of the same type.
    if (targets.length === 0) return [];
    // The dedup interval merges the repeated fires of a flapping fault: a new
    // fire within the interval of the type's last fire or recovery is not
    // announced, and neither is the recovery of such a merged fire. The
    // recovery of an announced fire always is — holding it back would leave
    // the operator believing the fault is still on. A reminder is paced by its
    // own, much longer interval (alerts/reminder.ts).
    const reminder = isReminderEvent(event);
    const key = `${event.device_id ?? ''}:${event.type}`;
    if (event.state === 'resolved') {
      if (mergedFires.delete(key)) return [];
    } else if (!reminder) {
      mergedFires.delete(key);
      const last = lastPushByType.get(event.type) ?? 0;
      if (cfg.rateLimitMs > 0 && Date.now() - last < cfg.rateLimitMs) {
        mergedFires.add(key);
        return [];
      }
    }
    if (!reminder) lastPushByType.set(event.type, Date.now());
  }

  if (targets.length === 0) return [];

  // Real alerts go through the dispatcher (LAN-first, queue when offline). The
  // test endpoint (force) sends directly so the operator sees the true result
  // of each channel right now, and a failed test never lands in the queue.
  if (!force && dispatcher) {
    const outcomes = await dispatcher.dispatch(targets, event);
    return outcomes.map((o) => ({
      name: o.name,
      type: o.type,
      ok: o.ok,
      error: o.error,
      queued: o.queued,
    }));
  }

  return Promise.all(
    targets.map((ch) =>
      sendChannel(ch, event, meta, dash).then((r) => ({ name: ch.name, type: ch.type, ...r })),
    ),
  );
}

/** Per-channel routing gate (alert routing rule). A channel with no minSeverity accepts
 *  everything that cleared the global severityFloor — that's what keeps configs
 *  written before this field existed behaving exactly as they did. */
function channelAcceptsSeverity(ch: NotifyChannel, severity: NotifySeverity | string): boolean {
  if (!ch.minSeverity) return true;
  return rank(severity) >= rank(ch.minSeverity);
}

/** Send to one channel, swallow + log any error so one failing channel never
 *  aborts the others (each channel is an independent Promise.all branch). */
async function sendChannel(
  ch: NotifyChannel,
  event: AlertEventRow,
  meta: AlertMeta,
  dash: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    switch (ch.type) {
      case 'email':
        return await sendEmail(ch, event, meta, dash);
      default:
        return await sendWebhook(ch, event, meta, dash);
    }
  } catch (e) {
    const msg = (e as Error)?.message || String(e);
    console.error(`[alerts] ${ch.name} (${ch.type}) push failed:`, msg);
    return { ok: false, error: msg };
  }
}

/** POST the alert as JSON to the webhook URL. Content-Type + any caller headers
 *  + an X-Webhook-Secret when a secret is configured (receiver-side auth). 10 s
 *  abort so a hung endpoint can't pile up background promises. */
async function sendWebhook(
  ch: WebhookChannel,
  event: AlertEventRow,
  meta: AlertMeta,
  dash: string,
): Promise<{ ok: boolean; error?: string }> {
  // A channel with a template sends that; without one, the default template
  // (the DishyWarden payload).
  const built = buildTemplatedBody(
    ch.payloadTemplate || DEFAULT_WEBHOOK_TEMPLATE,
    buildWebhookVars(event, meta, dash),
  );
  const { body, contentType } = built;
  if (built.unknownVars.length) {
    console.warn(
      `[alerts] webhook ${ch.name}: unknown template variables ${built.unknownVars.join(', ')} (sent as empty)`,
    );
  }
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    ...(ch.headers || {}),
  };
  if (ch.secret) headers['X-Webhook-Secret'] = ch.secret;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const res = await fetch(ch.url, {
      method: ch.method,
      headers,
      body,
      signal: ctrl.signal,
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    console.log(`[alerts] pushed ${event.type} via webhook ${ch.name}`);
    return { ok: true };
  } finally {
    clearTimeout(timer);
  }
}

/** Send an HTML + plaintext alert email. nodemailer is lazy-loaded on the first
 *  send and the transporter is cached per channel id (connection pool reuse). */
async function sendEmail(
  ch: EmailChannel,
  event: AlertEventRow,
  meta: AlertMeta,
  dash: string,
): Promise<{ ok: boolean; error?: string }> {
  const nm = await import('nodemailer'); // lazy — first email loads it, then cached
  let transporter = transporters.get(ch.id);
  if (!transporter) {
    transporter = nm.createTransport({
      host: ch.smtpHost,
      port: ch.smtpPort,
      secure: ch.secure,
      ...(ch.smtpUser ? { auth: { user: ch.smtpUser, pass: ch.smtpPassword ?? '' } } : {}),
    });
    transporters.set(ch.id, transporter);
  }
  const { subject, html, text } = buildEmail(event, meta, dash);
  await transporter.sendMail({ from: ch.from, to: ch.to, subject, html, text });
  console.log(`[alerts] pushed ${event.type} via email ${ch.name}`);
  return { ok: true };
}

// --- message builders ---

function parsePayload(raw: string | null): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** Pretty-printed payload for the human-readable bodies. */
function detailText(event: AlertEventRow): string {
  if (!event.payload_json) return '—';
  try {
    return JSON.stringify(JSON.parse(event.payload_json as string), null, 2);
  } catch {
    return event.payload_json as string;
  }
}

/** Push label in the interface language (see pushLang / alerts/messages.ts). */
function label(key: PushMessageKey): string {
  return pushText(pushLang(), key);
}

/** Localized severity (critical / warning / info). */
function severityLabel(event: AlertEventRow): string {
  if (event.severity === 'critical') return label('push.sev.critical');
  if (event.severity === 'warning') return label('push.sev.warning');
  return label('push.sev.info');
}

/** Localized status: a resolved row is the recovery push, a reminder says the
 *  fault is still on, anything else fired. */
function statusLabel(event: AlertEventRow): string {
  if (event.state === 'resolved') return label('push.status.resolved');
  return label(isReminderEvent(event) ? 'push.status.ongoing' : 'push.status.active');
}

/** Name, cause and suggested fix of the event's type in the push language. */
function textOf(event: AlertEventRow): AlertText {
  return alertText(pushLang(), event.type);
}

/** "[Critical][Active] Severe packet loss" — the one-line summary. */
function summaryLine(event: AlertEventRow): string {
  return `[${severityLabel(event)}][${statusLabel(event)}] ${textOf(event).name}`;
}

/** One-line headline used as the email subject. */
function headline(event: AlertEventRow): string {
  return `[DishyWarden]${summaryLine(event)}`;
}

/** Plain-text alert summary, used as the email text part. */
function buildPlainText(event: AlertEventRow, meta: AlertMeta, dash: string): string {
  return [
    label('push.title'),
    `${label('push.time')}: ${new Date(event.ts).toISOString()}`,
    `${label('push.severity')}: ${severityLabel(event)}`,
    `${label('push.status')}: ${statusLabel(event)}`,
    `${label('push.module')}: ${meta.module}`,
    `${label('push.type')}: ${typeLine(event)}`,
    ...(textOf(event).cause ? [`${label('push.cause')}: ${textOf(event).cause}`] : []),
    ...(textOf(event).solution ? [`${label('push.solution')}: ${textOf(event).solution}`] : []),
    `${label('push.detail')}: ${detailText(event)}`,
    `${label('push.dashboard')}: ${dash}`,
  ].join('\n');
}

/** "Severe packet loss (high_packet_loss)"; just the id when the type is unnamed. */
function typeLine(event: AlertEventRow): string {
  const { name } = textOf(event);
  return name === event.type ? event.type : `${name} (${event.type})`;
}

/** Template variables for one alert event (see WEBHOOK_TEMPLATE_VARIABLES). A
 *  resolved row carries the fault's fire time and duration in its payload; for
 *  a firing row the event time is the first-seen time and there is no duration. */
export function buildWebhookVars(event: AlertEventRow, meta: AlertMeta, dash: string): WebhookVars {
  const payload = parsePayload(event.payload_json);
  const p =
    payload !== null && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const resolved = event.state === 'resolved';
  // A recovery and a reminder both carry when the fault began and how long it
  // has lasted; a fresh fire has neither.
  const timed = resolved || isReminderEvent(event);
  const firedTs = timed && typeof p.firedTs === 'number' ? p.firedTs : event.ts;
  const durationMs = timed && typeof p.durationMs === 'number' ? p.durationMs : null;
  const text = textOf(event);
  // What was measured when the fault fired. A recovery and a reminder wrap it
  // (payload.fired); everything else is the evidence itself.
  const evidence = timed && 'fired' in p ? p.fired : payload;
  return {
    alert_title: text.name,
    alert_detail: text.cause,
    alert_summary: summaryLine(event),
    alert_type: event.type,
    alert_key: event.device_id ? `${event.device_id}:${event.type}` : event.type,
    alert_severity: event.severity,
    alert_status: resolved ? 'resolved' : 'firing',
    alert_time: new Date(event.ts).toISOString(),
    alert_first_seen: new Date(firedTs).toISOString(),
    alert_count: !resolved && timed && typeof p.count === 'number' ? p.count + 1 : 1,
    alert_duration: durationMs === null ? '' : formatDuration(durationMs),
    alert_recommendations: text.solution ? [text.solution] : [],
    alert_evidence: (evidence ?? null) as WebhookVars['alert_evidence'],
    alert_severity_label: severityLabel(event),
    alert_status_label: statusLabel(event),
    alert_module: meta.module,
    alert_ts: event.ts,
    alert_duration_ms: durationMs,
    alert_id: event.id ?? null,
    alert_device: event.device_id ?? '',
    alert_type_key: meta.typeKey,
    alert_cause_key: meta.causeKey,
    alert_solution_key: meta.solutionKey,
    dashboard_url: dash,
  };
}

/** HTML + plaintext email body. Backend never knows the browser's locale, so the
 *  labels follow the notify config's `lang`; the raw type + module + payload are
 *  included verbatim so an operator reads detail without the email needing the
 *  full alm.* i18n set. */
function buildEmail(
  event: AlertEventRow,
  meta: AlertMeta,
  dash: string,
): {
  subject: string;
  html: string;
  text: string;
} {
  const time = new Date(event.ts).toISOString();
  const subject = headline(event);
  const detail = detailText(event);
  const { cause, solution } = textOf(event);
  const causeRows =
    (cause
      ? `\n<tr><th align="left">${escHtml(label('push.cause'))}</th><td>${escHtml(cause)}</td></tr>`
      : '') +
    (solution
      ? `\n<tr><th align="left">${escHtml(label('push.solution'))}</th><td>${escHtml(solution)}</td></tr>`
      : '');
  const html = `<h2 style="margin:0 0 12px">${escHtml(label('push.title'))}</h2>
<table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;font-size:14px;font-family:sans-serif">
<tr><th align="left">${escHtml(label('push.time'))}</th><td>${time}</td></tr>
<tr><th align="left">${escHtml(label('push.severity'))}</th><td>${escHtml(severityLabel(event))}</td></tr>
<tr><th align="left">${escHtml(label('push.status'))}</th><td>${escHtml(statusLabel(event))}</td></tr>
<tr><th align="left">${escHtml(label('push.module'))}</th><td>${meta.module}</td></tr>
<tr><th align="left">${escHtml(label('push.type'))}</th><td>${escHtml(typeLine(event))}</td></tr>${causeRows}
<tr><th align="left" valign="top">${escHtml(label('push.detail'))}</th><td><pre style="margin:0;white-space:pre-wrap;word-break:break-all">${escHtml(detail)}</pre></td></tr>
</table>
<p style="margin-top:12px"><a href="${escHtml(dash)}">${escHtml(label('push.viewDashboard'))}</a></p>`;
  const text = buildPlainText(event, meta, dash);
  return { subject, html, text };
}

/** Escape user-controlled payload text for safe HTML insertion. */
function escHtml(s: string): string {
  return String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );
}

/** Severity rank for floor / DND comparisons. */
function rank(s: NotifySeverity | string): number {
  return s === 'critical' ? 3 : s === 'warning' ? 2 : 1;
}

/** Resolve the dashboard URL for the push message link. Uses the configured
 *  public URL when set; else derives one from the bind host:port (0.0.0.0 →
 *  localhost, since the operator reaches the UI on localhost or via the
 *  reverse-proxy URL they should set as dashboardUrl). */
function resolveDashboardUrl(cfg: NotifyConfig): string {
  if (cfg.dashboardUrl?.trim()) return cfg.dashboardUrl.trim();
  const host = appConfig.host && appConfig.host !== '0.0.0.0' ? appConfig.host : 'localhost';
  return `http://${host}:${appConfig.port}`;
}

/** Is the current local time inside the DND window? Crosses midnight when
 *  start > end (e.g. 23:00–07:00). Returns false when DND is off or the times
 *  are malformed (a malformed window never silently silences alerts). */
function inDndWindow(dnd: DndConfig): boolean {
  if (!dnd.enabled) return false;
  const start = parseHHMM(dnd.start);
  const end = parseHHMM(dnd.end);
  if (start == null || end == null) return false;
  const now = new Date();
  const cur = now.getHours() * 60 + now.getMinutes();
  return start < end ? cur >= start && cur < end : cur >= start || cur < end;
}

function parseHHMM(s: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}
