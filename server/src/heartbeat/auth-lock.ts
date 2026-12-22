// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Device IDs the cloud server refused with 401 "device authentication failed".
 *
 * The server binds the first device secret it sees to a device ID, and the
 * device ID follows the dish (deviceCodeFromDishId). So when the same dish is
 * reported by another install, or this install lost its secret (reinstall,
 * wiped local DB), every register and heartbeat gets 401 until the server
 * operator clears the binding. Retrying every interval cannot fix that and
 * floods the server's log, so a refused ID is tried again only after
 * AUTH_RETRY_MS, or at once when the user saves the push settings.
 */

/** Wait this long before trying a refused device ID again. */
export const AUTH_RETRY_MS = 30 * 60_000;

/** The cloud server's error text for a device secret that does not match. */
export const AUTH_FAILED_ERROR = 'device authentication failed';

export function isAuthRejection(r: { status: number | null; error: string | null }): boolean {
  return r.status === 401 && r.error === AUTH_FAILED_ERROR;
}

export interface AuthLockInfo {
  deviceId: string;
  /** When the server first refused this ID (since the last success). */
  since: number;
  /** When it is tried again. */
  retryAt: number;
}

export class AuthLocks {
  /** device ID → { first refusal, when it may be tried again } */
  private readonly locks = new Map<string, { since: number; retryAt: number }>();

  /** The server refused this device ID just now. */
  reject(deviceId: string, now: number): void {
    const cur = this.locks.get(deviceId);
    this.locks.set(deviceId, { since: cur?.since ?? now, retryAt: now + AUTH_RETRY_MS });
  }

  /** The server accepted this device ID. */
  accept(deviceId: string): void {
    this.locks.delete(deviceId);
  }

  /** Still waiting before this ID may be tried again. */
  blocked(deviceId: string, now: number): boolean {
    const cur = this.locks.get(deviceId);
    return !!cur && now < cur.retryAt;
  }

  /** Let every refused ID be tried from now on (the refusals stay shown). */
  retryNow(now: number): void {
    for (const v of this.locks.values()) v.retryAt = Math.min(v.retryAt, now);
  }

  clear(): void {
    this.locks.clear();
  }

  /** The first refused ID among these, for the status line. */
  info(deviceIds: readonly string[]): AuthLockInfo | null {
    for (const id of deviceIds) {
      const cur = this.locks.get(id);
      if (cur) return { deviceId: id, since: cur.since, retryAt: cur.retryAt };
    }
    return null;
  }
}
