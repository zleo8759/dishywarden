// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import type { NotifyChannel } from '../alerts/notify-config.js';

/** Where the cloud server sends its notifications. Addresses only — never
 *  channel credentials; the heartbeat server sends through its own channels. */
export interface HeartbeatContacts {
  email?: string;
  webhookUrl?: string;
}

/**
 * The contacts cloud monitoring uses, given the alert push settings. It has
 * none of its own: it notifies through the push channels — the first recipient
 * of the first enabled cloud-delivery email channel (else of the first enabled
 * email channel), and the first enabled https webhook (the
 * cloud server cannot reach a LAN or plain-http address). With alert push
 * switched off, or no such channel, there is no contact and the cloud notifies
 * nobody.
 *
 * Pure (no database), so the settings page logic it mirrors can be tested.
 */
export function contactsFromPush(cfg: {
  enabled: boolean;
  channels: NotifyChannel[];
}): HeartbeatContacts {
  if (!cfg.enabled) return {};
  const chs = cfg.channels.filter((c) => c.enabled);
  // A channel set to cloud delivery is there for exactly this, so it wins over
  // an SMTP channel; otherwise the first email channel with a recipient.
  const hasTo = (c: NotifyChannel) => c.type === 'email' && !!c.to.trim();
  const mail =
    chs.find((c) => hasTo(c) && c.type === 'email' && c.delivery === 'cloud') ?? chs.find(hasTo);
  const hook = chs.find((c) => c.type === 'webhook' && /^https:\/\//i.test(c.url.trim()));
  return {
    email: (mail?.type === 'email' && mail.to.split(',')[0].trim()) || undefined,
    webhookUrl: hook?.type === 'webhook' ? hook.url.trim() : undefined,
  };
}
