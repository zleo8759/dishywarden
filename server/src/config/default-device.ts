// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { getDb } from '../db/connection.js';
import {
  getConfig,
  getDeviceGroups,
  setConfig,
  setDeviceGroups,
  setActiveDeviceGroupId,
} from '../db/dao.js';

/** Set once the default device has been dealt with — added, or found
 *  unnecessary because groups already exist. After that the list is the
 *  operator's: a group they deactivate or delete is not brought back. */
const SEEDED_KEY = 'default_device_seeded';

/**
 * Works out of the box: make sure there is a device group for the dish at its
 * factory address, reached directly over gRPC, and that it is active.
 *
 * Runs at every start but adds the group at most once per installation:
 * - a new installation gets it;
 * - so does an installation from before this existed whose list is empty (it
 *   had nothing to collect from);
 * - an installation that already has groups is left alone.
 */
export function initializeDefaultDevice(): boolean {
  return getDb().transaction(() => {
    if (getConfig(SEEDED_KEY) !== null) return false;
    setConfig(SEEDED_KEY, '1');
    if (getDeviceGroups().length > 0) return false;
    const id = randomUUID();
    setDeviceGroups([
      {
        id,
        name: 'Local Starlink',
        method: 'grpc',
        dishHost: '192.168.100.1',
        dishPort: 9200,
        routerHost: '192.168.100.1',
        routerPort: 9000,
      },
    ]);
    setActiveDeviceGroupId(id);
    return true;
  })();
}
