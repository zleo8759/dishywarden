// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import Database from 'better-sqlite3';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { obstructionMapProvider } from './src/grpc/providers.js';

const DB_PATH = process.env.DB_PATH || join(homedir(), '.config', 'sl-monitor', 'data', 'sl_monitor.db');
const db = new Database(DB_PATH);

console.log('获取 obstruction map...');
const map = await obstructionMapProvider();
console.log('平均 SNR:', map.avgSnr);

if (map.avgSnr && Number.isFinite(map.avgSnr)) {
  const stmt = db.prepare('UPDATE metric_raw SET snr = ? WHERE ts = (SELECT MAX(ts) FROM metric_raw)');
  const result = stmt.run(map.avgSnr);
  console.log('更新结果:', result.changes, '条记录');
  
  const row = db.prepare('SELECT snr, ts FROM metric_raw ORDER BY ts DESC LIMIT 1').get();
  console.log('最新记录:', row);
}

db.close();
