// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';
import {
  getActiveDeviceGroupId,
  getConfig,
  getDeviceGroups,
  getNotifyConfig,
  setConfig,
} from '../db/dao.js';
import { gatherAgentTokenInfo } from '../auth/agent-token.js';
import { contactsFromPush, type HeartbeatContacts } from './contacts.js';
import { isNotifyLang, type NotifyLang } from '../alerts/messages.js';
import { deviceCodeFromDishId, dishIdOf } from './dish-identity.js';

// Plaintext request bodies for the heartbeat server API
// (docs/superpowers/api.yaml: RegisterRequest / HeartbeatRequest). They are
// sealed by crypto.ts before sending. device_code is the device ID of the
// active device group, derived from its dish's gRPC device ID (deviceCodeFor).

export type { HeartbeatContacts };

/** What the operator wants the heartbeat server to notify about. Where to is
 *  not a setting of its own: see effectiveHeartbeatContacts. */
export interface HeartbeatNotify {
  offline: boolean;
}

export interface RegisterRequest {
  device_code: string;
  ipv4?: string;
  ipv6?: string;
  /** latitude / longitude (api.yaml) are optional and not sent: the site's
   *  location stays on this machine. */
  /** Reporting period this device uses (seconds). Not in api.yaml's
   *  RegisterRequest yet; named after the field of the register response. */
  heartbeat_interval: number;
  notify_on_offline: boolean;
  notify_on_fault: boolean;
  notify_methods: Array<'webhook' | 'email'>;
  webhook_url?: string;
  email_address?: string;
  /** Per-device secret (see deviceSecretFor). The server binds it to the
   *  device_code on first sight and then requires it on every register and
   *  heartbeat, so knowing a device_code is not enough to take it over. */
  device_secret: string;
  /** Language of the cloud server's emails / webhooks (see cloudLang). */
  lang: NotifyLang;
  timestamp: number; // Unix seconds; the server rejects stale messages
}

export interface HeartbeatRequest {
  device_code: string;
  timestamp: number; // Unix seconds
  device_secret: string;
}

/**
 * The device ID reported to the cloud (the server's device_code) for a device
 * group: derived from the ID of the dish the group reached over gRPC
 * (deviceCodeFromDishId). null until the group's first successful get_status
 * this boot — such a group is not registered and sends no heartbeat.
 *
 * Installs from before this kept a random UUID per group (app_config
 * `device_codes` / `install_id`); those are no longer used.
 */
export function deviceCodeFor(groupId: string): string | null {
  const dishId = dishIdOf(groupId);
  return dishId ? deviceCodeFromDishId(dishId) : null;
}

/**
 * The device secret reported with every register and heartbeat: 32 random
 * bytes (base64url, 43 chars) per device ID, minted when first needed and kept
 * in app_config `device_secrets_by_code` as { deviceCode: secret }. It only
 * ever leaves the machine inside the sealed (RSA-OAEP + AES-GCM) envelope.
 * Keyed by device ID, not group, so two groups reaching the same dish report
 * with the same secret.
 *
 * The heartbeat server binds the first secret it sees to the device_code and
 * refuses that device_code without it afterwards. Since the device ID follows
 * the dish, losing the secret (e.g. a wiped local DB, or the same dish
 * monitored from another install) locks the device out until the server
 * operator clears the binding (DELETE /api/v1/devices/:code/secret); the next
 * register then binds the new secret.
 */
export function deviceSecretFor(code: string): string {
  let secrets: Record<string, string> = {};
  try {
    const raw = JSON.parse(getConfig('device_secrets_by_code') || '{}');
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) secrets = raw;
  } catch {
    /* corrupt — start over */
  }
  const cur = secrets[code];
  if (typeof cur === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(cur)) return cur;
  secrets[code] = crypto.randomBytes(32).toString('base64url');
  setConfig('device_secrets_by_code', JSON.stringify(secrets));
  return secrets[code];
}

/** The active device group and its device ID; null when no group is active —
 *  then there is no device to monitor and nothing is reported. `code` is null
 *  while the group's dish has not answered over gRPC yet. */
export function getActiveDevice(): { groupId: string; name: string; code: string | null } | null {
  const id = getActiveDeviceGroupId();
  const group = id ? getDeviceGroups().find((g) => g.id === id) : undefined;
  return group ? { groupId: group.id, name: group.name, code: deviceCodeFor(group.id) } : null;
}

/** Notify settings from app_config (heartbeat_notify JSON). */
export function getHeartbeatNotify(): HeartbeatNotify {
  let raw: Partial<HeartbeatNotify> = {};
  try {
    raw = JSON.parse(getConfig('heartbeat_notify') || '{}');
  } catch {
    /* corrupt — fall back to defaults */
  }
  // Off unless the user switched it on (cloud push is opt-in).
  return { offline: raw.offline === true };
}

/**
 * The contacts the cloud server is told to notify: taken from the alert push
 * channels, i.e. the first recipient of the first enabled email channel and the
 * first enabled https webhook (the cloud server cannot reach a LAN or plain-http address). With
 * alert push switched off, or no such channel, there is no contact and the
 * cloud notifies nobody.
 */
export function effectiveHeartbeatContacts(): HeartbeatContacts {
  return contactsFromPush(getNotifyConfig());
}

/**
 * Language the cloud server writes its notifications in: the language picked
 * in the browser (app_config `ui_lang`, reported by the page through PUT
 * /api/config/ui-lang). Until a browser has opened the page, the alert push
 * language stands in.
 */
export function cloudLang(): NotifyLang {
  const ui = getConfig('ui_lang');
  return isNotifyLang(ui) ? ui : getNotifyConfig().lang;
}

/** Operator-configured interval (seconds). */
export function heartbeatIntervalS(): number {
  const n = parseInt(getConfig('heartbeat_interval') || '', 10);
  return Number.isFinite(n) ? Math.max(10, Math.min(n, 3600)) : 60;
}

// Last known non-null site values. The router/dish link is flaky, so a read
// often comes back null; without this the register fingerprint would flip
// between "value" and "null" and re-register on nearly every tick.
const sticky: { ipv4?: string; ipv6?: string } = {};

function keep<K extends keyof typeof sticky>(k: K, v: (typeof sticky)[K] | null): void {
  if (v != null) sticky[k] = v;
}

/** Build the register body plus a fingerprint of its contents, so the caller
 *  can re-register only when something actually changed. */
export async function buildRegister(): Promise<{ body: RegisterRequest; fingerprint: string }> {
  const site = await gatherAgentTokenInfo();
  keep('ipv4', site.ipv4);
  keep('ipv6', site.ipv6);
  const n = getHeartbeatNotify();
  // Cloud heartbeat detection (off by default): with it on, the email address
  // and webhook of the push channels go along, so the cloud can notify when the
  // heartbeats stop; with it off, none do and the cloud only tracks liveness.
  const contacts = n.offline ? effectiveHeartbeatContacts() : {};
  const device = getActiveDevice();
  const methods: RegisterRequest['notify_methods'] = [];
  if (contacts.webhookUrl) methods.push('webhook');
  if (contacts.email) methods.push('email');
  const body: RegisterRequest = {
    device_code: device?.code ?? '',
    ipv4: sticky.ipv4,
    ipv6: sticky.ipv6,
    heartbeat_interval: heartbeatIntervalS(),
    // Nobody to notify (no push channel): say so outright, which also takes
    // back contacts an earlier register gave the server.
    notify_on_offline: methods.length > 0 && n.offline,
    // Device faults are notified by the local alert push only.
    notify_on_fault: false,
    notify_methods: methods,
    webhook_url: contacts.webhookUrl,
    email_address: contacts.email,
    device_secret: device?.code ? deviceSecretFor(device.code) : '',
    lang: cloudLang(),
    timestamp: Math.floor(Date.now() / 1000),
  };
  // The timestamp changes every call; leave it out, or every tick would look
  // like a change and re-register.
  const { timestamp: _ts, ...stable } = body;
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify(stable)).digest('hex');
  return { body, fingerprint };
}

/** Build one heartbeat. No `status`: device faults are notified by the local
 *  alert push only, never by the cloud server. */
export function buildHeartbeat(): HeartbeatRequest {
  const device = getActiveDevice();
  return {
    device_code: device?.code ?? '',
    timestamp: Math.floor(Date.now() / 1000),
    device_secret: device?.code ? deviceSecretFor(device.code) : '',
  };
}
