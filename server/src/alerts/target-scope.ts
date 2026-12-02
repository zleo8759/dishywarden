// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Does a notification target live on the LAN or on the public internet?
 *
 * The distinction drives delivery when the internet is down: a LAN target
 * (Home Assistant, a local webhook receiver, an on-site mail relay) is still
 * reachable and must be sent to at once, while a public target cannot be
 * reached and belongs in the offline queue instead of timing out.
 *
 * Adapted from DishyWarden (MIT), src/alerting/targetClassifier.ts.
 */
import type { NotifyChannel } from './notify-config.js';

export type TargetScope = 'lan' | 'public';

const PRIVATE_IPV4 = [
  /^10\./, // 10.0.0.0/8
  /^192\.168\./, // 192.168.0.0/16
  /^172\.(1[6-9]|2\d|3[01])\./, // 172.16.0.0/12
  /^169\.254\./, // link-local
  /^127\./, // loopback
];

const LOCAL_NAMES = new Set(['localhost', 'localhost.localdomain', 'ip6-localhost']);

/** True for a hostname or IP that is on this machine or the local network. */
export function isLanHost(host: string): boolean {
  const h = (host ?? '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!h) return false;
  if (h === '::1') return true;
  if (/^f[cd][0-9a-f]{2}:/.test(h)) return true; // IPv6 unique local fc00::/7
  if (/^fe[89ab][0-9a-f]:/.test(h)) return true; // IPv6 link-local fe80::/10
  if (LOCAL_NAMES.has(h)) return true;
  if (PRIVATE_IPV4.some((re) => re.test(h))) return true;
  if (h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home.arpa')) return true;
  // A dotless name (homeassistant, nas) is a LAN service; public names have a dot.
  if (!h.includes('.') && !h.includes(':')) return true;
  return false;
}

/** The host a channel delivers to: the webhook URL's host, or the SMTP server. */
export function channelHost(ch: NotifyChannel): string {
  if (ch.type === 'email') return (ch.smtpHost ?? '').trim();
  try {
    return new URL((ch.url ?? '').trim()).hostname;
  } catch {
    return '';
  }
}

/** A channel with no usable host counts as public: the send will fail and the
 *  queue catches it, which is safer than treating it as always-reachable. */
export function channelScope(ch: NotifyChannel): TargetScope {
  return isLanHost(channelHost(ch)) ? 'lan' : 'public';
}
