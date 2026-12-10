// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';

/**
 * The dish's own ID (DeviceInfo.id from get_status, e.g. "ut01000000-…"), per
 * device group, as last read over gRPC this boot. A group has no entry until
 * its first successful get_status: until then it is not registered with the
 * cloud server and sends no heartbeat (collector/heartbeat.ts).
 *
 * Kept in memory only, so every boot waits for a working gRPC link again
 * before it registers.
 */
const dishIds = new Map<string, string>();
const listeners = new Set<(groupId: string) => void>();

/** Called by the collector after each successful get_status of `groupId`. */
export function noteDishId(groupId: string, dishId: string | null | undefined): void {
  const id = typeof dishId === 'string' ? dishId.trim() : '';
  if (!id || dishIds.get(groupId) === id) return;
  dishIds.set(groupId, id);
  for (const fn of listeners) {
    try {
      fn(groupId);
    } catch {
      /* a listener must not break the collector */
    }
  }
}

/** The group was deactivated or deleted (no argument: all groups). */
export function forgetDishId(groupId?: string): void {
  if (groupId === undefined) dishIds.clear();
  else dishIds.delete(groupId);
}

export function dishIdOf(groupId: string): string | null {
  return dishIds.get(groupId) ?? null;
}

/** Run `fn` whenever a group's dish ID becomes known or changes. */
export function onDishIdChange(fn: (groupId: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * The device ID reported to the cloud (device_code), derived from the dish ID:
 * SHA-256 of a fixed prefix + the dish ID, shaped as a UUID (version 8,
 * RFC 9562 "custom"). The same dish always gets the same ID, on any install;
 * the dish's own ID never leaves the machine.
 */
export function deviceCodeFromDishId(dishId: string): string {
  const h = crypto
    .createHash('sha256')
    .update(`dishywarden-device:${dishId.trim().toLowerCase()}`)
    .digest();
  h[6] = (h[6] & 0x0f) | 0x80; // version 8
  h[8] = (h[8] & 0x3f) | 0x80; // RFC 9562 variant
  const hex = h.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
