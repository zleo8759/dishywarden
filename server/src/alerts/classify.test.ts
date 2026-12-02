// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyAlert, FAULT_MODULES } from './classify.js';
import { isNotifyLang, NOTIFY_LANGS, pushText } from './messages.js';

test('classifyAlert resolves exact types', () => {
  const m = classifyAlert('thermalShutdown');
  assert.equal(m.module, 'system');
  assert.equal(m.level, 'critical');
  assert.equal(m.typeKey, 'alm.type.thermalShutdown');
  assert.notEqual(m.pointInTime, true);
});

test('classifyAlert maps the outage prefix family to a point-in-time router event', () => {
  for (const type of ['outage', 'outage_no_downlink', 'outageBooting']) {
    const m = classifyAlert(type);
    assert.equal(m.module, 'router');
    assert.equal(m.pointInTime, true);
  }
});

test('classifyAlert falls back to unknown without throwing', () => {
  for (const type of ['', 'definitely_not_a_type']) {
    const m = classifyAlert(type);
    assert.equal(m.typeKey, 'alm.type.unknown');
    assert.equal(m.level, 'info');
  }
});

test('every classified type belongs to a known module', () => {
  for (const type of ['possible_outage', 'motorsStow', 'currentlyObstructed', 'link_failure']) {
    assert.ok(FAULT_MODULES.includes(classifyAlert(type).module));
  }
});

test('push messages exist in every notify language', () => {
  const keys = ['push.title', 'push.status.active', 'push.sev.critical', 'push.sev.info'] as const;
  for (const lang of NOTIFY_LANGS) {
    for (const key of keys) {
      const text = pushText(lang, key);
      assert.equal(typeof text, 'string');
      assert.ok(text.length > 0, `${lang} ${key}`);
    }
  }
});

test('isNotifyLang accepts only supported languages', () => {
  assert.equal(isNotifyLang('de'), true);
  assert.equal(isNotifyLang('xx'), false);
  assert.equal(isNotifyLang(undefined), false);
});
