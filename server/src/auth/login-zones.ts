// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import type { Zone } from './zone.js';

/**
 * Where a sign-in (a session, a paired client's key or the API token) counts:
 * on this computer always, from anywhere else (the LAN too) only while remote
 * login is on.
 */
export function zoneMayLogIn(zone: Zone, remoteLogin: boolean): boolean {
  return zone === 'local' || remoteLogin;
}
