// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import type { Zone } from './zone.js';

/**
 * Where a sign-in (a session or a paired client's key) counts: from outside
 * only while remote login is on; on the LAN also while agent mode asks for one.
 */
export function zoneMayLogIn(zone: Zone, remoteLogin: boolean, agentMode: boolean): boolean {
  return zone === 'local' || remoteLogin || (zone === 'lan' && agentMode);
}
