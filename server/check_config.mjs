// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import Database from 'better-sqlite3';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DB_PATH = process.env.DB_PATH || join(homedir(), '.config', 'sl-monitor', 'data', 'sl_monitor.db');
const db = new Database(DB_PATH, { readonly: false });

console.log('=== 检查 app_config 表 ===\n');

// List all config entries
const configs = db.prepare('SELECT * FROM app_config').all();
console.log('配置项数量:', configs.length);

// Look up device_groups
const deviceGroupsRow = configs.find(c => c.key === 'device_groups');
if (deviceGroupsRow && deviceGroupsRow.value) {
  console.log('\n找到 device_groups 配置:');
  console.log('原始值:', deviceGroupsRow.value);
  const groups = JSON.parse(deviceGroupsRow.value);
  console.log(JSON.stringify(groups, null, 2));
  
  // Check for a wrong IP
  let needsUpdate = false;
  for (const group of groups) {
    if (group.spec?.targets?.dish?.host === '192.168.1.100') {
      console.log(`\n❌ 发现错误 IP: 设备组 "${group.name}" (${group.id})`);
      group.spec.targets.dish.host = '192.168.100.1';
      if (group.spec.targets.router) {
        group.spec.targets.router.host = '192.168.1.1';
      }
      needsUpdate = true;
    }
  }
  
  if (needsUpdate) {
    db.prepare('UPDATE app_config SET value = ? WHERE key = ?').run(
      JSON.stringify(groups),
      'device_groups'
    );
    console.log('\n✅ 已更新设备组配置！');
  } else {
    console.log('\n✅ 配置正确，无需更新');
  }
} else {
  console.log('\n⚠️ 未找到 device_groups 配置（可能还没有创建设备组）');
}

// Show the active device group
const activeRow = configs.find(c => c.key === 'active_device_group');
if (activeRow && activeRow.value) {
  console.log('\n活动设备组 ID:', activeRow.value);
}

db.close();
console.log('\n完成！');
