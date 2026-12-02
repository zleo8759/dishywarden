// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
mkdirSync(path.join(root, '.package-smoke'), { recursive: true });
const dir = mkdtempSync(path.join(root, '.package-smoke', 'default-device-'));
process.env.DB_PATH = path.join(dir, 'test.db');
const { openDb, closeDb, getDb } = await import('../server/dist/db/connection.js');
const dao = await import('../server/dist/db/dao.js');
const { initializeDefaultDevice } = await import('../server/dist/config/default-device.js');
openDb();
try {
  initializeDefaultDevice();
  const [group] = dao.getDeviceGroups();
  assert.equal(group.method, 'grpc');
  assert.equal(group.dishHost, '192.168.100.1');
  assert.equal(group.dishPort, 9200);
  assert.equal(group.routerHost, '192.168.100.1');
  assert.equal(group.routerPort, 9000);
  assert.equal(dao.getActiveDeviceGroupId(), group.id);
  initializeDefaultDevice();
  assert.equal(dao.getDeviceGroups().length, 1);
  dao.setActiveDeviceGroupId(null);
  initializeDefaultDevice();
  assert.equal(dao.getActiveDeviceGroupId(), null);
  dao.setDeviceGroups([]);
  initializeDefaultDevice();
  assert.equal(dao.getDeviceGroups().length, 0);
  // An installation from before the default existed, left with an empty list:
  // it gets the default group once, and a later deletion is still respected.
  dao.setConfig('default_device_seeded', '');
  getDb().prepare("DELETE FROM app_config WHERE key = 'default_device_seeded'").run();
  assert.equal(initializeDefaultDevice(), true);
  assert.equal(dao.getDeviceGroups().length, 1);
  assert.equal(dao.getActiveDeviceGroupId(), dao.getDeviceGroups()[0].id);
  dao.setDeviceGroups([]);
  assert.equal(initializeDefaultDevice(), false);
  assert.equal(dao.getDeviceGroups().length, 0);
  // Existing groups are left alone.
  getDb().prepare("DELETE FROM app_config WHERE key = 'default_device_seeded'").run();
  dao.setDeviceGroups([{ id: 'mine', name: 'Mine', method: 'ssh' }]);
  assert.equal(initializeDefaultDevice(), false);
  assert.deepEqual(
    dao.getDeviceGroups().map((g) => g.id),
    ['mine'],
  );
  console.log('Default local grpc group initialized once; deactivation and deletion preserved');
} finally {
  closeDb();
}
