// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { contactsFromPush } from './contacts.js';
import {
  defaultNotifyConfig,
  mergeNotifyConfig,
  validateNotifyConfig,
} from '../alerts/notify-config.js';
import type { EmailChannel, NotifyChannel, WebhookChannel } from '../alerts/notify-config.js';

const email = (over: Partial<EmailChannel> = {}): EmailChannel => ({
  id: 'e1',
  name: 'mail',
  type: 'email',
  enabled: true,
  smtpHost: 'smtp.example.com',
  smtpPort: 587,
  secure: false,
  from: 'monitor@example.com',
  to: 'ops@example.com, second@example.com',
  ...over,
});
const hook = (over: Partial<WebhookChannel> = {}): WebhookChannel => ({
  id: 'w1',
  name: 'hook',
  type: 'webhook',
  enabled: true,
  url: 'https://hooks.example.com/a',
  method: 'POST',
  ...over,
});
const from = (channels: NotifyChannel[], enabled = true) => contactsFromPush({ enabled, channels });

describe('contactsFromPush', () => {
  it('takes the first email recipient and the first https webhook', () => {
    assert.deepEqual(from([email(), hook()]), {
      email: 'ops@example.com',
      webhookUrl: 'https://hooks.example.com/a',
    });
  });

  it('has no contact when no channel is configured', () => {
    assert.deepEqual(from([]), { email: undefined, webhookUrl: undefined });
  });

  it('has no contact while alert push is switched off', () => {
    assert.deepEqual(from([email(), hook()], false), {});
  });

  it('skips disabled channels', () => {
    assert.deepEqual(
      from([
        email({ enabled: false }),
        email({ id: 'e2', to: 'b@example.com' }),
        hook({ enabled: false }),
      ]),
      { email: 'b@example.com', webhookUrl: undefined },
    );
  });

  it('skips webhooks the cloud server cannot reach (plain http / LAN)', () => {
    assert.deepEqual(
      from([
        hook({ url: 'http://192.168.1.10/hook' }),
        hook({ id: 'w2', url: ' https://b.example.com/x ' }),
      ]),
      { email: undefined, webhookUrl: 'https://b.example.com/x' },
    );
  });

  it('skips an email channel without a recipient', () => {
    assert.deepEqual(from([email({ to: '  ' })]), { email: undefined, webhookUrl: undefined });
  });

  it('prefers a cloud-delivery email channel over an SMTP one', () => {
    const cloud = email({
      id: 'e2',
      delivery: 'cloud',
      smtpHost: '',
      from: '',
      to: 'me@example.com',
    });
    assert.equal(from([email(), cloud]).email, 'me@example.com');
    assert.equal(from([email(), { ...cloud, enabled: false }]).email, 'ops@example.com');
  });
});

describe('cloud-delivery email channel', () => {
  const save = (ch: Record<string, unknown>) =>
    mergeNotifyConfig(defaultNotifyConfig(), { channels: [ch] });

  it('validates with recipients only, no SMTP host, sender or password', () => {
    const cfg = save({ id: 'c', name: 'cloud', type: 'email', delivery: 'cloud', to: 'me@x.io' });
    assert.equal(cfg.channels[0].type === 'email' && cfg.channels[0].delivery, 'cloud');
    assert.deepEqual(validateNotifyConfig(cfg), { ok: true });
  });

  it('still needs a valid recipient', () => {
    const cfg = save({ id: 'c', name: 'cloud', type: 'email', delivery: 'cloud', to: '' });
    assert.deepEqual(validateNotifyConfig(cfg), { ok: false, error: 'validation.notifyTo' });
  });

  it('an SMTP channel still needs its SMTP host', () => {
    const cfg = save({ id: 's', name: 'smtp', type: 'email', to: 'me@x.io' });
    assert.deepEqual(validateNotifyConfig(cfg), {
      ok: false,
      error: 'validation.notifySmtpHost',
    });
  });
});
