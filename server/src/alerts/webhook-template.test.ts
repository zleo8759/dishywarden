// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyAlert } from './classify.js';
import { ALERT_TEXTS } from './alert-texts.js';
import { alertText } from './messages.js';
import { buildWebhookVars } from './push.js';
import { mergeNotifyConfig, parseNotifyConfig, validateNotifyConfig } from './notify-config.js';
import {
  DEFAULT_WEBHOOK_TEMPLATE,
  WEBHOOK_TEMPLATE_MAX_LENGTH,
  WEBHOOK_TEMPLATE_VARIABLES,
  buildTemplatedBody,
  checkWebhookTemplate,
  formatDuration,
  looksLikeJson,
  renderWebhookTemplate,
  sampleWebhookVars,
} from './webhook-template.js';

const render = (tpl: string, vars: Record<string, unknown>) =>
  renderWebhookTemplate(tpl, vars as Parameters<typeof renderWebhookTemplate>[1]).text;

test('a value inside a JSON string is escaped', () => {
  const out = render('{"text": "Alert: {{alert_title}}"}', {
    alert_title: 'he said "down"\nline 2 \\ end',
  });
  assert.deepEqual(JSON.parse(out), { text: 'Alert: he said "down"\nline 2 \\ end' });
});

test('a value cannot inject extra JSON fields from inside a string', () => {
  const out = render('{"text": "{{alert_title}}"}', { alert_title: '", "admin": true, "x": "' });
  assert.deepEqual(Object.keys(JSON.parse(out)), ['text']);
});

test('a structural position gets the raw JSON value', () => {
  const out = render('{"ev": {{alert_evidence}}, "ts": {{alert_ts}}, "t": {{alert_type}}}', {
    alert_evidence: { loss: 0.4, tags: ['a', 'b'] },
    alert_ts: 1234,
    alert_type: 'dns',
  });
  assert.deepEqual(JSON.parse(out), { ev: { loss: 0.4, tags: ['a', 'b'] }, ts: 1234, t: 'dns' });
});

test('an object inside a string is inserted as escaped JSON text', () => {
  const out = render('{"text": "{{alert_evidence}}"}', { alert_evidence: { a: 'b"c' } });
  assert.equal(JSON.parse(out).text, '{"a":"b\\"c"}');
});

test('null renders as null structurally and as empty inside a string', () => {
  const out = render('{"d": {{alert_duration_ms}}, "s": "took {{alert_duration_ms}}"}', {
    alert_duration_ms: null,
  });
  assert.deepEqual(JSON.parse(out), { d: null, s: 'took ' });
});

test('unknown variables render empty and are reported once', () => {
  const r = renderWebhookTemplate('{"a": "{{nope}}", "b": {{nope}}, "c": "{{ alert_type }}"}', {
    alert_type: 'dns',
  });
  assert.deepEqual(JSON.parse(r.text), { a: '', b: null, c: 'dns' });
  assert.deepEqual(r.unknownVars, ['nope']);
});

test('escaped quotes in the template do not end the string', () => {
  const out = render('{"text": "say \\"{{alert_type}}\\" now"}', { alert_type: 'a"b' });
  assert.equal(JSON.parse(out).text, 'say "a"b" now');
});

test('an unclosed placeholder is left as written', () => {
  assert.equal(
    render('status {{alert_status', { alert_status: 'active' }),
    'status {{alert_status',
  );
});

test('a plain-text template gets bare values, quotes and all', () => {
  const out = render('{{alert_title}} is "{{alert_status}}": {{alert_evidence}} {{nope}}', {
    alert_title: 'Link "A"',
    alert_status: 'active',
    alert_evidence: { loss: 0.4 },
  });
  assert.equal(out, 'Link "A" is "active": {"loss":0.4} ');
});

test('a template that starts with a placeholder is plain text, not JSON', () => {
  assert.equal(looksLikeJson('{{alert_title}} is down'), false);
  assert.equal(looksLikeJson('  {"text": "{{alert_title}}"}'), true);
  assert.equal(looksLikeJson('[{{alert_evidence}}]'), true);
  assert.equal(looksLikeJson('Alert: {x}'), false);
});

test('buildTemplatedBody picks the content type from the rendered body', () => {
  const vars = sampleWebhookVars();
  assert.equal(
    buildTemplatedBody('{"text": "{{alert_title}}"}', vars).contentType,
    'application/json',
  );
  assert.equal(
    buildTemplatedBody('{{alert_title}}', vars).contentType,
    'text/plain; charset=utf-8',
  );
});

test('checkWebhookTemplate accepts good templates and names the problem in bad ones', () => {
  const telegram =
    '{"chat_id": 12345, "text": "{{alert_title}}\\n{{alert_detail}}", "disable_notification": false}';
  const ok = checkWebhookTemplate(telegram);
  assert.equal(ok.problem, null);
  assert.equal(JSON.parse(ok.preview).chat_id, 12345);

  assert.equal(checkWebhookTemplate('plain {{alert_title}}').problem, null);
  // A string variable in a structural position is fine (it gets quoted)...
  assert.equal(checkWebhookTemplate('{"t": {{alert_title}}}').problem, null);
  // ...a trailing comma or a stray quote is not.
  assert.equal(checkWebhookTemplate('{"t": "{{alert_title}}",}').problem, 'invalid_json');
  assert.equal(checkWebhookTemplate('{"t": {{alert_title}}"}').problem, 'invalid_json');
  assert.equal(
    checkWebhookTemplate('x'.repeat(WEBHOOK_TEMPLATE_MAX_LENGTH + 1)).problem,
    'too_long',
  );
  assert.deepEqual(checkWebhookTemplate('{"a": "{{typo}}"}').unknownVars, ['typo']);
});

test('the sample values cover every documented variable', () => {
  const sample = sampleWebhookVars();
  for (const v of WEBHOOK_TEMPLATE_VARIABLES) assert.ok(v.key in sample, v.key);
  assert.equal(Object.keys(sample).length, WEBHOOK_TEMPLATE_VARIABLES.length);
});

test('formatDuration is compact', () => {
  assert.equal(formatDuration(0), '0s');
  assert.equal(formatDuration(45_000), '45s');
  assert.equal(formatDuration(200_000), '3m 20s');
  assert.equal(formatDuration(3 * 3600_000 + 5 * 60_000), '3h 5m');
  assert.equal(formatDuration(2 * 86_400_000 + 3 * 3600_000), '2d 3h');
});

test('buildWebhookVars describes a firing event', () => {
  const meta = classifyAlert('high_packet_loss');
  const vars = buildWebhookVars(
    {
      id: 7,
      ts: Date.UTC(2026, 0, 1),
      type: 'high_packet_loss',
      severity: 'critical',
      state: 'firing',
      device_id: 'dev-a',
      payload_json: JSON.stringify({ popPingDropRate: 0.4 }),
    },
    meta,
    'http://dash',
  );
  assert.equal(vars.alert_type, 'high_packet_loss');
  assert.equal(vars.alert_severity, 'critical');
  assert.equal(vars.alert_status, 'firing');
  assert.equal(vars.alert_key, 'dev-a:high_packet_loss');
  assert.equal(vars.alert_count, 1);
  assert.equal(vars.alert_module, 'internet');
  assert.equal(vars.alert_time, '2026-01-01T00:00:00.000Z');
  assert.equal(vars.alert_first_seen, '2026-01-01T00:00:00.000Z');
  assert.equal(vars.alert_duration, '');
  assert.equal(vars.alert_duration_ms, null);
  assert.deepEqual(vars.alert_evidence, { popPingDropRate: 0.4 });
  assert.equal(vars.alert_id, 7);
  assert.equal(vars.alert_device, 'dev-a');
  assert.equal(vars.alert_type_key, 'alm.type.high_packet_loss');
  assert.equal(vars.dashboard_url, 'http://dash');
  // Name, cause and fix come from the UI texts, not the type id.
  assert.notEqual(vars.alert_title, 'high_packet_loss');
  assert.ok(String(vars.alert_summary).endsWith(String(vars.alert_title)));
  assert.ok(String(vars.alert_detail).length > 0);
  assert.equal((vars.alert_recommendations as string[]).length, 1);
  // Every documented variable is provided.
  for (const v of WEBHOOK_TEMPLATE_VARIABLES) assert.notEqual(vars[v.key], undefined, v.key);
});

test('buildWebhookVars reads fire time and duration from a resolved event', () => {
  const firedTs = Date.UTC(2026, 0, 1);
  const vars = buildWebhookVars(
    {
      ts: firedTs + 200_000,
      type: 'link_failure',
      severity: 'critical',
      state: 'resolved',
      payload_json: JSON.stringify({
        resolved: true,
        firedTs,
        durationMs: 200_000,
        fired: { failures: 3 },
      }),
    },
    classifyAlert('link_failure'),
    '',
  );
  assert.equal(vars.alert_status, 'resolved');
  assert.equal(vars.alert_first_seen, '2026-01-01T00:00:00.000Z');
  assert.equal(vars.alert_duration, '3m 20s');
  assert.equal(vars.alert_duration_ms, 200_000);
  assert.equal(vars.alert_id, null);
  assert.equal(vars.alert_device, '');
  assert.equal(vars.alert_key, 'link_failure');
  // The evidence is what was measured at the fire, not the recovery wrapper.
  assert.deepEqual(vars.alert_evidence, { failures: 3 });
});

test('a reminder is still firing, with its duration and a growing count', () => {
  const firedTs = Date.UTC(2026, 0, 1);
  const vars = buildWebhookVars(
    {
      ts: firedTs + 3 * 3600_000,
      type: 'high_latency',
      severity: 'warning',
      state: 'firing',
      payload_json: JSON.stringify({
        reminder: true,
        firedTs,
        durationMs: 3 * 3600_000,
        count: 2,
        fired: { latencyMs: 250 },
      }),
    },
    classifyAlert('high_latency'),
    '',
  );
  assert.equal(vars.alert_status, 'firing');
  assert.equal(vars.alert_count, 3);
  assert.equal(vars.alert_duration, '3h 0m');
  assert.equal(vars.alert_first_seen, '2026-01-01T00:00:00.000Z');
  assert.deepEqual(vars.alert_evidence, { latencyMs: 250 });
});

test('the default template is the DishyWarden payload and renders as JSON', () => {
  assert.equal(checkWebhookTemplate(DEFAULT_WEBHOOK_TEMPLATE).problem, null);
  assert.deepEqual(checkWebhookTemplate(DEFAULT_WEBHOOK_TEMPLATE).unknownVars, []);
  const vars = buildWebhookVars(
    {
      ts: Date.UTC(2026, 0, 1),
      type: 'high_packet_loss',
      severity: 'critical',
      state: 'firing',
      payload_json: JSON.stringify({ note: 'a "quoted"\nvalue' }),
    },
    classifyAlert('high_packet_loss'),
    '',
  );
  const { body, contentType } = buildTemplatedBody(DEFAULT_WEBHOOK_TEMPLATE, vars);
  assert.equal(contentType, 'application/json');
  const sent = JSON.parse(body);
  assert.deepEqual(Object.keys(sent), [
    'title',
    'content',
    'alert_type',
    'severity',
    'status',
    'timestamp',
    'summary',
    'description',
    'occurrence_count',
    'first_seen',
    'last_seen',
    'duration',
    'recommendations',
    'evidence',
  ]);
  assert.equal(sent.status, 'firing');
  assert.equal(sent.occurrence_count, 1);
  assert.equal(sent.content, sent.summary);
  assert.deepEqual(sent.evidence, { note: 'a "quoted"\nvalue' });
  assert.ok(Array.isArray(sent.recommendations));
});

test('alert texts on the server match the UI translations', async () => {
  // Regenerate with `npm run gen:alert-texts` after editing alm.* texts.
  const gen = '../../../scripts/gen-alert-texts.mjs';
  const { readAlertTexts } = (await import(gen)) as { readAlertTexts: () => unknown };
  assert.deepEqual(JSON.parse(JSON.stringify(ALERT_TEXTS)), readAlertTexts());
  assert.equal(alertText('zh', 'no_such_type').name, 'no_such_type');
  assert.notEqual(alertText('ja', 'high_latency').name, alertText('en', 'high_latency').name);
});

test('an event with no payload renders as valid JSON through a template', () => {
  const vars = buildWebhookVars(
    { ts: 1, type: 'dns', severity: 'warning', payload_json: null },
    classifyAlert('dns'),
    '',
  );
  const { body } = buildTemplatedBody('{"d": "{{alert_duration}}", "e": {{alert_evidence}}}', vars);
  assert.deepEqual(JSON.parse(body), { d: '', e: null });
});

const webhook = (extra: Record<string, unknown>) => ({
  channels: [
    {
      id: 'w1',
      name: 'Hook',
      type: 'webhook',
      enabled: true,
      url: 'https://h.example/x',
      ...extra,
    },
  ],
});

test('a webhook channel stores its template; blank means none', () => {
  const base = parseNotifyConfig(null);
  const tpl = '{"text": "{{alert_title}}"}';
  const withTpl = mergeNotifyConfig(base, webhook({ payloadTemplate: tpl }));
  assert.equal(withTpl.channels[0].type === 'webhook' && withTpl.channels[0].payloadTemplate, tpl);
  assert.deepEqual(validateNotifyConfig(withTpl), { ok: true });
  // Survives a round trip through the stored JSON.
  const stored = parseNotifyConfig(JSON.stringify(withTpl));
  assert.deepEqual(stored.channels, withTpl.channels);

  // Sending it blank on an edit clears it (it is not a keep-on-blank secret).
  const cleared = mergeNotifyConfig(withTpl, webhook({ payloadTemplate: '   ' }));
  assert.equal(
    cleared.channels[0].type === 'webhook' && cleared.channels[0].payloadTemplate,
    undefined,
  );
  assert.deepEqual(validateNotifyConfig(cleared), { ok: true });
});

test('a template that breaks JSON, or is too long, is rejected on save', () => {
  const base = parseNotifyConfig(null);
  assert.deepEqual(
    validateNotifyConfig(
      mergeNotifyConfig(base, webhook({ payloadTemplate: '{"a": "{{alert_title}}",}' })),
    ),
    { ok: false, error: 'validation.notifyTemplateJson' },
  );
  assert.deepEqual(
    validateNotifyConfig(
      mergeNotifyConfig(
        base,
        webhook({ payloadTemplate: 'x'.repeat(WEBHOOK_TEMPLATE_MAX_LENGTH + 1) }),
      ),
    ),
    { ok: false, error: 'validation.notifyTemplateLength' },
  );
});
