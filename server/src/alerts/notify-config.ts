// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Notify-config types + validation + masking for the alert-push engine.
 *
 * Notification config is stored as one JSON blob under the app_config KV key
 * 'notify_config' (mirrors device_groups — no dedicated table / migration).
 * This module is pure: it owns the schema, the safe defaults, validation
 * (returns i18n keys like validateDeviceGroup), and the secret masking the
 * GET /api/notifications response applies (mirrors publicGroup). The actual
 * send/dispatch side effects live in push.ts; this stays free of I/O so it can
 * be reasoned about in isolation and reused by both the API layer and engine.
 */

import { DEFAULT_NOTIFY_LANG, isNotifyLang } from './messages.js';
import type { NotifyLang } from './messages.js';
import { checkWebhookTemplate } from './webhook-template.js';
import { DEFAULT_REMIND_MS, isValidRemindMs } from './reminder.js';

export type NotifySeverity = 'info' | 'warning' | 'critical';

/**
 * Per-channel routing floor (alert routing rule). Absent/undefined means "no extra
 * restriction" — the channel receives whatever clears the global severityFloor,
 * which preserves the pre-routing behaviour for configs written before this
 * field existed. When set, the channel additionally requires
 * rank(event.severity) >= rank(minSeverity), so e.g. webhook at 'info' +
 * email at 'critical' yields "Critical to all channels / Warning to webhook only".
 */
export interface ChannelRouting {
  minSeverity?: NotifySeverity;
}

/** Email channel. smtpPassword is a secret — masked in GET (hasSmtpPassword).
 *  delivery 'cloud': the cloud server sends the mail (only its heartbeat-lost
 *  notice), so only `to` is needed and local alert push skips the channel.
 *  Absent = 'smtp', which keeps channels saved before this field unchanged. */
export interface EmailChannel extends ChannelRouting {
  id: string;
  name: string;
  type: 'email';
  enabled: boolean;
  delivery?: 'smtp' | 'cloud';
  smtpHost: string;
  smtpPort: number;
  secure: boolean; // true = TLS-on-connect (465); false = STARTTLS (587)
  smtpUser?: string;
  smtpPassword?: string; // secret — never echoed by GET
  from: string;
  to: string; // comma-separated recipient list
}

/** Generic webhook channel (covers Slack/Discord/custom endpoints). secret is
 *  sent as the X-Webhook-Secret header for receiver-side verification — masked
 *  in GET (hasSecret). Only POST is supported (every common webhook is POST). */
export interface WebhookChannel extends ChannelRouting {
  id: string;
  name: string;
  type: 'webhook';
  enabled: boolean;
  url: string;
  method: 'POST';
  headers?: Record<string, string>;
  secret?: string; // secret — never echoed by GET
  /** Custom request body (alerts/webhook-template.ts). Absent = the built-in
   *  JSON payload, so channels saved before templates existed are unchanged. */
  payloadTemplate?: string;
}

export type NotifyChannel = EmailChannel | WebhookChannel;

/** True for an email channel the cloud server delivers (no SMTP of its own).
 *  Local alert push never sends through it. */
export function isCloudEmail(c: NotifyChannel): c is EmailChannel {
  return c.type === 'email' && c.delivery === 'cloud';
}

/** Channel types the UI can offer / the API accepts. Only email and webhook are
 *  supported; stored channels of any other type (e.g. the removed telegram /
 *  homeassistant) are dropped by normalizeChannel on read. */
export const NOTIFY_CHANNEL_TYPES = ['email', 'webhook'] as const;

/** Do-not-disturb window. When enabled and the current local time is inside
 *  [start, end), only events with severity >= minSeverity push. A window with
 *  start > end crosses midnight (e.g. 23:00–07:00). */
export interface DndConfig {
  enabled: boolean;
  start: string; // HH:MM, local
  end: string; // HH:MM, local
  minSeverity: NotifySeverity;
}

export interface NotifyConfig {
  enabled: boolean;
  lang: NotifyLang; // language of the pushed message labels (see alerts/messages.ts)
  severityFloor: NotifySeverity; // push only events with severity >= this
  rateLimitMs: number; // per-type min interval between fires; 0 = no limit
  remindMs: number; // reminder interval while an alert stays active; 0 = off
  dnd: DndConfig;
  dashboardUrl: string; // optional; empty -> derived http://localhost:<port>
  channels: NotifyChannel[];
}

// --- public (masked) shapes for the GET response ---

export type PublicNotifyChannel =
  | (Omit<EmailChannel, 'smtpPassword'> & { hasSmtpPassword: boolean })
  | (Omit<WebhookChannel, 'secret'> & { hasSecret: boolean });

export type PublicNotifyConfig = Omit<NotifyConfig, 'channels'> & {
  channels: PublicNotifyChannel[];
};

/** Safe defaults for an unconfigured deployment: push disabled, warning+ floor,
 *  5 min per-type throttle, DND off, no channels. A missing/corrupt KV value
 *  falls back to this so the server never fails to boot over a bad notify blob. */
export function defaultNotifyConfig(): NotifyConfig {
  return {
    enabled: false,
    lang: DEFAULT_NOTIFY_LANG,
    severityFloor: 'warning',
    rateLimitMs: 300_000,
    remindMs: DEFAULT_REMIND_MS,
    dnd: { enabled: false, start: '23:00', end: '07:00', minSeverity: 'critical' },
    dashboardUrl: '',
    channels: [],
  };
}

const SEVERITIES: NotifySeverity[] = ['info', 'warning', 'critical'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function isSeverity(v: unknown): v is NotifySeverity {
  return typeof v === 'string' && (SEVERITIES as string[]).includes(v);
}

function asString(v: unknown, fallback: string): string {
  return typeof v === 'string' ? v : fallback;
}

/** Coerce one raw channel object (from DB JSON or a PUT body) into a typed
 *  channel. Tolerant: unknown type / missing id → null (dropped on read, rejected
 *  on write by validateNotifyConfig). Secrets pass through unchanged so the
 *  DB-read path keeps them and the PUT path can blank them for "keep stored". */
/** Optional per-channel routing floor. Absent/blank/invalid → undefined, which
 *  means "inherit the global floor" (no extra restriction). Deliberately
 *  forgiving: a typo can't silently mute a channel, it just falls back. */
function optSeverity(v: unknown): NotifySeverity | undefined {
  return isSeverity(v) ? v : undefined;
}

/** Trim a raw string field, returning undefined when it's blank so an edit that
 *  leaves a secret field empty can be told apart from a real new value. */
function optString(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined;
}

function normalizeChannel(raw: Record<string, unknown>): NotifyChannel | null {
  const type = raw.type;
  const id = typeof raw.id === 'string' ? raw.id : '';
  const name = asString(raw.name, '');
  const enabled = raw.enabled === true;
  const minSeverity = optSeverity(raw.minSeverity);
  if (type === 'email') {
    return {
      id,
      name,
      type: 'email',
      enabled,
      minSeverity,
      ...(raw.delivery === 'cloud' ? { delivery: 'cloud' as const } : {}),
      smtpHost: asString(raw.smtpHost, ''),
      smtpPort: Number.isFinite(Number(raw.smtpPort)) ? Number(raw.smtpPort) : 465,
      secure: raw.secure !== false,
      smtpUser: optString(raw.smtpUser),
      smtpPassword: optString(raw.smtpPassword),
      from: asString(raw.from, ''),
      to: asString(raw.to, ''),
    };
  }
  if (type === 'webhook') {
    const headers =
      raw.headers && typeof raw.headers === 'object' && !Array.isArray(raw.headers)
        ? (raw.headers as Record<string, string>)
        : undefined;
    return {
      id,
      name,
      type: 'webhook',
      enabled,
      minSeverity,
      url: asString(raw.url, ''),
      method: 'POST',
      headers,
      secret: optString(raw.secret),
      // Whitespace-only counts as "no template". Not a secret: unlike `secret`,
      // sending it blank on an edit clears it.
      payloadTemplate:
        typeof raw.payloadTemplate === 'string' && raw.payloadTemplate.trim()
          ? raw.payloadTemplate
          : undefined,
    };
  }
  return null;
}

/** Tolerantly hydrate a NotifyConfig from the raw KV JSON (or null). Corrupt or
 *  partial blobs fall back field-by-field rather than throwing — mirrors
 *  getDeviceGroups so a bad value never crashes the poll loop or boot. */
export function parseNotifyConfig(raw: string | null): NotifyConfig {
  const base = defaultNotifyConfig();
  if (!raw) return base;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(raw);
  } catch {
    return base;
  }
  if (!obj || typeof obj !== 'object') return base;
  const d = (obj.dnd && typeof obj.dnd === 'object' ? obj.dnd : {}) as Record<string, unknown>;
  const rawChannels = Array.isArray(obj.channels)
    ? (obj.channels as Array<Record<string, unknown>>)
    : [];
  const channels: NotifyChannel[] = [];
  for (const r of rawChannels) {
    const c = normalizeChannel(r);
    if (c) channels.push(c);
  }
  return {
    enabled: obj.enabled === true,
    lang: isNotifyLang(obj.lang) ? obj.lang : base.lang,
    severityFloor: isSeverity(obj.severityFloor) ? obj.severityFloor : base.severityFloor,
    rateLimitMs: Number.isFinite(Number(obj.rateLimitMs))
      ? Number(obj.rateLimitMs)
      : base.rateLimitMs,
    remindMs: Number.isFinite(Number(obj.remindMs ?? NaN)) ? Number(obj.remindMs) : base.remindMs,
    dnd: {
      enabled: d.enabled === true,
      start: asString(d.start, base.dnd.start),
      end: asString(d.end, base.dnd.end),
      minSeverity: isSeverity(d.minSeverity) ? d.minSeverity : base.dnd.minSeverity,
    },
    dashboardUrl: asString(obj.dashboardUrl, ''),
    channels,
  };
}

/** Merge a PUT body onto the stored config. Top-level + dnd fields overlay
 *  existing (per-field fallback). Channels: each input channel is normalized,
 *  then secrets are kept from the stored channel with the same id when the input
 *  leaves them blank (edit-keep-on-blank, exactly like device-group SSH creds +
 *  the agent token). Channels whose id is absent / new keep whatever the body
 *  sent (a freshly-typed secret). */
export function mergeNotifyConfig(
  existing: NotifyConfig,
  input: Record<string, unknown>,
): NotifyConfig {
  const dIn = (input.dnd && typeof input.dnd === 'object' ? input.dnd : {}) as Record<
    string,
    unknown
  >;
  const inChannels = Array.isArray(input.channels)
    ? (input.channels as Array<Record<string, unknown>>)
    : [];
  const normalized: NotifyChannel[] = [];
  for (const r of inChannels) {
    const c = normalizeChannel(r);
    if (c) normalized.push(c);
  }
  return {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : existing.enabled,
    lang: isNotifyLang(input.lang) ? input.lang : existing.lang,
    severityFloor: isSeverity(input.severityFloor) ? input.severityFloor : existing.severityFloor,
    rateLimitMs: Number.isFinite(Number(input.rateLimitMs))
      ? Number(input.rateLimitMs)
      : existing.rateLimitMs,
    remindMs: Number.isFinite(Number(input.remindMs ?? NaN))
      ? Number(input.remindMs)
      : existing.remindMs,
    dashboardUrl: asString(input.dashboardUrl, existing.dashboardUrl),
    dnd: {
      enabled: typeof dIn.enabled === 'boolean' ? dIn.enabled : existing.dnd.enabled,
      start: asString(dIn.start, existing.dnd.start),
      end: asString(dIn.end, existing.dnd.end),
      minSeverity: isSeverity(dIn.minSeverity) ? dIn.minSeverity : existing.dnd.minSeverity,
    },
    channels: mergeChannels(existing.channels, normalized),
  };
}

/** Overlay input channels onto existing, keeping stored secrets where the input
 *  blanks them (matched by id + type). New channels (no stored match) pass
 *  through with their own secrets. */
function mergeChannels(existing: NotifyChannel[], input: NotifyChannel[]): NotifyChannel[] {
  return input.map((c) => {
    // Matched by id+type (the find predicate enforces both), so prev shares c's
    // type. New channels (no stored match) pass through with their own secrets.
    const prev = existing.find((e) => c.id && e.id === c.id && e.type === c.type);
    if (!prev) return c;
    switch (c.type) {
      case 'email':
        return { ...c, smtpPassword: c.smtpPassword || (prev as EmailChannel).smtpPassword };
      default:
        return { ...c, secret: c.secret || (prev as WebhookChannel).secret };
    }
  });
}

/** True when `v` is a syntactically valid http(s) URL. */
function isValidHttpUrl(v: string): boolean {
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Strict validation of a merged config. Returns an i18n key on failure (mirrors
 *  validateDeviceGroup's contract). Does not fill defaults — mergeNotifyConfig
 *  already did; this rejects required fields the user left blank / invalid. */
export function validateNotifyConfig(
  cfg: NotifyConfig,
): { ok: true } | { ok: false; error: string } {
  if (!isNotifyLang(cfg.lang)) return { ok: false, error: 'validation.notifyLang' };
  if (!isSeverity(cfg.severityFloor)) return { ok: false, error: 'validation.notifySeverityFloor' };
  if (!Number.isFinite(cfg.rateLimitMs) || cfg.rateLimitMs < 0 || cfg.rateLimitMs > 3_600_000)
    return { ok: false, error: 'validation.notifyRateLimitRange' };
  if (!isValidRemindMs(cfg.remindMs)) return { ok: false, error: 'validation.notifyRemindRange' };
  if (cfg.dnd.enabled) {
    if (!HHMM_RE.test(cfg.dnd.start) || !HHMM_RE.test(cfg.dnd.end))
      return { ok: false, error: 'validation.notifyDndTime' };
    if (!isSeverity(cfg.dnd.minSeverity))
      return { ok: false, error: 'validation.notifyDndSeverity' };
  }
  for (const c of cfg.channels) {
    if (!c.name?.trim()) return { ok: false, error: 'validation.notifyChannelName' };
    // Guard the routing floor even though normalizeChannel drops invalid values —
    // validate is also callable on a hand-built object.
    if (c.minSeverity !== undefined && !isSeverity(c.minSeverity))
      return { ok: false, error: 'validation.notifySeverityFloor' };
    if (c.type === 'email') {
      // A cloud-delivered channel has no SMTP of its own: only recipients.
      if (c.delivery !== 'cloud') {
        if (!c.smtpHost?.trim()) return { ok: false, error: 'validation.notifySmtpHost' };
        if (!Number.isFinite(c.smtpPort) || c.smtpPort < 1 || c.smtpPort > 65535)
          return { ok: false, error: 'validation.notifySmtpPort' };
        if (!c.from?.trim() || !EMAIL_RE.test(c.from.trim()))
          return { ok: false, error: 'validation.notifyFrom' };
      }
      if (!c.to?.trim()) return { ok: false, error: 'validation.notifyTo' };
      for (const r of c.to.split(',')) {
        const t = r.trim();
        if (t && !EMAIL_RE.test(t)) return { ok: false, error: 'validation.notifyTo' };
      }
    } else {
      if (!isValidHttpUrl(c.url?.trim() ?? ''))
        return { ok: false, error: 'validation.notifyWebhookUrl' };
      if (c.payloadTemplate !== undefined) {
        const { problem } = checkWebhookTemplate(c.payloadTemplate);
        if (problem === 'too_long') return { ok: false, error: 'validation.notifyTemplateLength' };
        if (problem === 'invalid_json')
          return { ok: false, error: 'validation.notifyTemplateJson' };
      }
    }
  }
  return { ok: true };
}

/** Strip secrets + add presence flags for the GET response (mirrors publicGroup).
 *  Returns a fresh object tree so the caller can't mutate the stored config.
 *  Every secret becomes a boolean `has<Field>`, which is what lets the UI show
 *  "saved; leave blank to keep" instead of an empty password box that would wipe it. */
export function publicNotifyConfig(cfg: NotifyConfig): PublicNotifyConfig {
  const { channels, ...rest } = cfg;
  return {
    ...rest,
    channels: channels.map((c): PublicNotifyChannel => {
      switch (c.type) {
        case 'email': {
          const { smtpPassword, ...emailRest } = c;
          return { ...emailRest, hasSmtpPassword: !!smtpPassword };
        }
        default: {
          const { secret, ...whRest } = c;
          return { ...whRest, hasSecret: !!secret };
        }
      }
    }),
  };
}
