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

// Plaintext request bodies for the heartbeat server API
// (docs/superpowers/api.yaml: RegisterRequest / HeartbeatRequest). They are
// sealed by crypto.ts before sending. device_code is the device ID of the
// active device group (deviceCodeFor).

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
 * The device ID reported to the cloud (the server's device_code): one random
 * UUID per device group, minted when first needed and never changed after. It
 * is not a setting — nothing can edit it — and it belongs to exactly one
 * group: another group gets another ID, and a deleted group's ID is dropped.
 *
 * Stored as { groupId: uuid } in app_config `device_codes`. Installs from
 * before this had one install-wide ID (`install_id`); the first group to need
 * an ID inherits it, so a device already registered keeps its identity.
 */
export function deviceCodeFor(groupId: string): string {
  let codes: Record<string, string> = {};
  try {
    const raw = JSON.parse(getConfig('device_codes') || '{}');
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) codes = raw;
  } catch {
    /* corrupt — start over */
  }
  // Forget the IDs of groups that no longer exist (never the one asked for).
  const alive = new Set(getDeviceGroups().map((g) => g.id));
  let changed = false;
  for (const id of Object.keys(codes)) {
    if (id !== groupId && !alive.has(id)) {
      delete codes[id];
      changed = true;
    }
  }
  if (!codes[groupId]) {
    const legacy = getConfig('install_id');
    const taken = new Set(Object.values(codes));
    codes[groupId] = legacy && !taken.has(legacy) ? legacy : crypto.randomUUID();
    changed = true;
  }
  if (changed) setConfig('device_codes', JSON.stringify(codes));
  return codes[groupId];
}

/**
 * The device secret reported with every register and heartbeat: 32 random
 * bytes (base64url, 43 chars) per device group, minted when first needed and
 * kept in app_config `device_secrets` as { groupId: secret }. It only ever
 * leaves the machine inside the sealed (RSA-OAEP + AES-GCM) envelope.
 *
 * The heartbeat server binds the first secret it sees to the device_code and
 * refuses that device_code without it afterwards. Losing it (e.g. a wiped
 * local DB) therefore locks the device out until the server operator clears
 * the binding (DELETE /api/v1/devices/:code/secret); the next register then
 * binds the new secret.
 */
export function deviceSecretFor(groupId: string): string {
  let secrets: Record<string, string> = {};
  try {
    const raw = JSON.parse(getConfig('device_secrets') || '{}');
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) secrets = raw;
  } catch {
    /* corrupt — start over */
  }
  const alive = new Set(getDeviceGroups().map((g) => g.id));
  let changed = false;
  for (const id of Object.keys(secrets)) {
    if (id !== groupId && !alive.has(id)) {
      delete secrets[id];
      changed = true;
    }
  }
  const cur = secrets[groupId];
  if (typeof cur !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(cur)) {
    secrets[groupId] = crypto.randomBytes(32).toString('base64url');
    changed = true;
  }
  if (changed) setConfig('device_secrets', JSON.stringify(secrets));
  return secrets[groupId];
}

/** The active device group and its device ID; null when no group is active —
 *  then there is no device to monitor and nothing is reported. */
export function getActiveDevice(): { groupId: string; name: string; code: string } | null {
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
    device_secret: device ? deviceSecretFor(device.groupId) : '',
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
    device_secret: device ? deviceSecretFor(device.groupId) : '',
  };
}
