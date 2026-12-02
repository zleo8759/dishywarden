// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Webhook payload templates.
 *
 * Receivers disagree on the JSON they want: `{"text": "..."}`, `{"title": ..,
 * "body": ..}`, `{"msgtype": "text", "text": {"content": ".."}}`, a Telegram
 * sendMessage body, and so on. Instead of an adapter per receiver, a webhook
 * channel can carry its own template; one mechanism covers them all.
 *
 * Syntax: `{{variable_name}}` (see WEBHOOK_TEMPLATE_VARIABLES). How a value is
 * inserted depends on where the placeholder sits:
 *
 *   - inside a JSON string -> escaped, so quotes / backslashes / newlines in
 *     the value cannot break (or inject into) the JSON:
 *       {"content": "Alert: {{alert_title}}"}
 *   - in a JSON structural position -> the raw JSON value:
 *       {"evidence": {{alert_evidence}}, "ts": {{alert_ts}}}
 *
 * A template that does not start with `{` or `[` is plain text and gets bare
 * values. A channel with no template sends DEFAULT_WEBHOOK_TEMPLATE.
 *
 * Renderer, variable names and default template follow DishyWarden (MIT),
 * src/alerting/webhookTemplate.ts, so a receiver or template written for one
 * works with the other. The variables after `alert_evidence` are additions.
 */

/** Variables a template may use. `key` is the name between the braces; `kind`
 *  says what a structural (unquoted) position receives. */
export const WEBHOOK_TEMPLATE_VARIABLES = [
  // --- the DishyWarden set, same names and meaning ---
  { key: 'alert_title', kind: 'string' }, // alert name in the notify language (the type id when unnamed)
  { key: 'alert_detail', kind: 'string' }, // what the alert means (its cause), in the notify language
  { key: 'alert_summary', kind: 'string' }, // one line: "[Critical][Active] Severe packet loss"
  { key: 'alert_type', kind: 'string' }, // alert type id, e.g. high_packet_loss
  { key: 'alert_key', kind: 'string' }, // "<device>:<type>", one per fault per device
  { key: 'alert_severity', kind: 'string' }, // info | warning | critical
  { key: 'alert_status', kind: 'string' }, // firing | resolved
  { key: 'alert_time', kind: 'string' }, // event time, ISO 8601
  { key: 'alert_first_seen', kind: 'string' }, // when the fault first fired, ISO 8601
  { key: 'alert_count', kind: 'number' }, // notifications for this occurrence: 1, then +1 per reminder
  { key: 'alert_duration', kind: 'string' }, // "3m 20s" — set on a recovery or a reminder, else empty
  { key: 'alert_recommendations', kind: 'object' }, // suggested fixes, an array of strings
  { key: 'alert_evidence', kind: 'object' }, // the measured values that raised the alert
  // --- additions ---
  { key: 'alert_severity_label', kind: 'string' }, // severity in the notify language
  { key: 'alert_status_label', kind: 'string' }, // status in the notify language (reminders: "still active")
  { key: 'alert_module', kind: 'string' }, // system | antenna | router | internet
  { key: 'alert_ts', kind: 'number' }, // event time, epoch ms
  { key: 'alert_duration_ms', kind: 'number' }, // alert_duration in ms (null on a fresh fire)
  { key: 'alert_id', kind: 'number' }, // alert_event row id
  { key: 'alert_device', kind: 'string' }, // device group id
  { key: 'alert_type_key', kind: 'string' }, // i18n key of the type name
  { key: 'alert_cause_key', kind: 'string' }, // i18n key of the cause
  { key: 'alert_solution_key', kind: 'string' }, // i18n key of the suggested fix
  { key: 'dashboard_url', kind: 'string' },
] as const;

export type WebhookVariableKey = (typeof WEBHOOK_TEMPLATE_VARIABLES)[number]['key'];

/**
 * The body sent by a webhook channel that has no template of its own.
 * Field for field the DishyWarden default, so one receiver serves both.
 */
export const DEFAULT_WEBHOOK_TEMPLATE = `{
  "title": "{{alert_title}}",
  "content": "{{alert_summary}}",
  "alert_type": "{{alert_type}}",
  "severity": "{{alert_severity}}",
  "status": "{{alert_status}}",
  "timestamp": "{{alert_time}}",
  "summary": "{{alert_summary}}",
  "description": "{{alert_detail}}",
  "occurrence_count": {{alert_count}},
  "first_seen": "{{alert_first_seen}}",
  "last_seen": "{{alert_time}}",
  "duration": "{{alert_duration}}",
  "recommendations": {{alert_recommendations}},
  "evidence": {{alert_evidence}}
}`;

export type WebhookVarValue =
  string | number | boolean | Record<string, unknown> | unknown[] | null;

export type WebhookVars = Partial<Record<WebhookVariableKey, WebhookVarValue>>;

/** Upper bound on a stored template. Generous for any real payload, small
 *  enough that the notify config blob stays cheap to read on every alert. */
export const WEBHOOK_TEMPLATE_MAX_LENGTH = 8192;

export interface WebhookRenderResult {
  text: string;
  /** Placeholders in the template that are not known variables. */
  unknownVars: string[];
}

/** A value for the inside of a JSON string: escaped, without the outer quotes. */
function toStringContext(value: WebhookVarValue): string {
  if (value === null) return '';
  const asText = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  return JSON.stringify(asText).slice(1, -1);
}

/** A value for a structural position: raw JSON in a JSON template, bare text otherwise. */
function toRawContext(value: WebhookVarValue, jsonLike: boolean): string {
  if (value === null) return jsonLike ? 'null' : '';
  if (!jsonLike) return typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  return JSON.stringify(value) ?? 'null';
}

/** Whether the template as a whole is JSON: it starts with an object or an
 *  array. A leading `{{` is a placeholder, not an object — a plain-text template
 *  such as `{{alert_title}} is down` must not be taken for JSON. */
export function looksLikeJson(template: string): boolean {
  return /^\s*(\[|\{(?!\{))/.test(template);
}

/**
 * Render a template. Walks the text tracking whether it is inside a JSON string,
 * which decides how each placeholder is inserted. An unknown placeholder renders
 * as empty (`null` in a structural position) and is reported in `unknownVars` —
 * a receiver is better off missing a field than getting a literal `{{xxx}}`.
 */
export function renderWebhookTemplate(
  template: string,
  vars: Record<string, WebhookVarValue | undefined>,
): WebhookRenderResult {
  const unknownVars: string[] = [];
  if (!template) return { text: '', unknownVars };

  const jsonLike = looksLikeJson(template);
  let out = '';
  let inString = false;
  let i = 0;

  while (i < template.length) {
    const ch = template[i];

    // String tracking only means something in a JSON template; in plain text a
    // lone quote or apostrophe is just a character.
    if (jsonLike) {
      if (inString) {
        if (ch === '\\') {
          out += ch + (template[i + 1] ?? '');
          i += 2;
          continue;
        }
        if (ch === '"') {
          inString = false;
          out += ch;
          i += 1;
          continue;
        }
      } else if (ch === '"') {
        inString = true;
        out += ch;
        i += 1;
        continue;
      }
    }

    if (ch === '{' && template[i + 1] === '{') {
      const end = template.indexOf('}}', i + 2);
      if (end === -1) {
        out += ch; // unclosed {{ — keep it literally
        i += 1;
        continue;
      }
      const name = template.slice(i + 2, end).trim();
      const value = vars[name];
      if (value === undefined) {
        if (!unknownVars.includes(name)) unknownVars.push(name);
        out += inString || !jsonLike ? '' : 'null';
      } else {
        out += inString ? toStringContext(value) : toRawContext(value, jsonLike);
      }
      i = end + 2;
      continue;
    }

    out += ch;
    i += 1;
  }
  return { text: out, unknownVars };
}

export function isJson(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

/** "3m 20s" style duration for alert_duration. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const d = Math.floor(total / 86_400);
  const h = Math.floor((total % 86_400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

/** Values that stand in for a real alert when a template is checked or
 *  previewed. They include quotes, a backslash and a newline on purpose, so a
 *  template that only works for tame values fails validation, not delivery. */
export function sampleWebhookVars(): Required<WebhookVars> {
  const ts = Date.UTC(2026, 0, 1, 12, 0, 0);
  const evidence = { popPingDropRate: 0.42, note: 'sample "quoted" value \\ with\nnewline' };
  return {
    alert_title: 'Severe packet loss',
    alert_detail: 'Packet loss to the Starlink PoP stays above the threshold',
    alert_summary: '[Critical][Active] Severe packet loss',
    alert_type: 'high_packet_loss',
    alert_key: 'sample-device:high_packet_loss',
    alert_severity: 'critical',
    alert_status: 'firing',
    alert_time: new Date(ts).toISOString(),
    alert_first_seen: new Date(ts).toISOString(),
    alert_count: 1,
    alert_duration: '',
    alert_recommendations: ['Check for obstructions', 'Keep watching; it may clear by itself'],
    alert_evidence: evidence,
    alert_severity_label: 'Critical',
    alert_status_label: 'Active',
    alert_module: 'internet',
    alert_ts: ts,
    alert_duration_ms: null,
    alert_id: 1,
    alert_device: 'sample-device',
    alert_type_key: 'alm.type.high_packet_loss',
    alert_cause_key: 'alm.cause.high_packet_loss',
    alert_solution_key: 'alm.solution.high_packet_loss',
    dashboard_url: 'http://localhost:8731',
  };
}

export type TemplateProblem = 'too_long' | 'invalid_json';

/**
 * Check a template before it is saved. A JSON template must still be valid JSON
 * once rendered — the usual mistakes are an object placed inside quotes'
 * neighbour (`"x": {{alert_title}}` is fine, `"x": {{alert_title}}"` is not) or a
 * trailing comma. Plain-text templates have nothing to get wrong. Unknown
 * placeholders are reported but are not an error.
 */
export function checkWebhookTemplate(template: string): {
  problem: TemplateProblem | null;
  unknownVars: string[];
  preview: string;
} {
  if (template.length > WEBHOOK_TEMPLATE_MAX_LENGTH) {
    return { problem: 'too_long', unknownVars: [], preview: '' };
  }
  const { text, unknownVars } = renderWebhookTemplate(template, sampleWebhookVars());
  const problem = looksLikeJson(template) && !isJson(text) ? 'invalid_json' : null;
  return { problem, unknownVars, preview: text };
}

/** The body and Content-Type to send for a rendered template. */
export function buildTemplatedBody(
  template: string,
  vars: WebhookVars,
): { body: string; contentType: string; unknownVars: string[] } {
  const { text, unknownVars } = renderWebhookTemplate(template, vars);
  return {
    body: text,
    contentType: isJson(text) ? 'application/json' : 'text/plain; charset=utf-8',
    unknownVars,
  };
}
