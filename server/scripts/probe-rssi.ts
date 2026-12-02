// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Probe the RSSI-scan RPCs: describe their request/response message shapes, try
// a read-only dish_get_rssi_scan_result (2020), and (only if needed + the user
// accepted disruption) dish_activate_rssi_scan (2019). Goal: find whether the
// result grid's peak cell gives the active beam = satellite direction in the
// dish body frame (-> NED via ned2dishQuaternion -> az/el).
import '../src/env.js';
import { appConfig } from '../src/config/index.js';
import { SshClient } from '../src/ssh/client.js';

const ssh = new SshClient(appConfig.ssh);
const hp = `${appConfig.grpcurl.host}:${appConfig.grpcurl.port}`;
const SVC = 'SpaceX.API.Device.Device/Handle';

void (async () => {
  // Describe the request + response message types so we know what fields exist.
  for (const t of [
    'SpaceX.API.Device.DishActivateRssiScanRequest',
    'Starlink.Dish.DishActivateRssiScanRequest',
    'SpaceX.API.Device.DishGetRssiScanResultRequest',
    'Starlink.Dish.DishGetRssiScanResultRequest',
  ]) {
    const r = await ssh.exec(`grpcurl -plaintext -msg-template ${hp} describe ${t}`, 15000);
    console.log(`\n=== describe ${t} ===`);
    console.log((r.stdout || r.stderr).slice(0, 1200));
  }

  // Read-only: is there an existing scan result?
  console.log('\n=== dish_get_rssi_scan_result {} ===');
  const r = await ssh.exec(`grpcurl -plaintext -format json -d '{"dish_get_rssi_scan_result":{}}' ${hp} ${SVC}`, 15000);
  console.log('exit', r.exitCode, 'err', r.stderr.slice(0, 200));
  const out = r.stdout.trim();
  if (out) {
    // pretty-print structure (truncate big arrays)
    try {
      const j = JSON.parse(out);
      const summarise = (v: unknown, d = 0): string => {
        if (v === null || v === undefined) return String(v);
        if (typeof v !== 'object') return JSON.stringify(v);
        if (Array.isArray(v)) return `array[${v.length}]` + (v.length && typeof v[0] === 'object' ? '' : ` first5=${JSON.stringify((v as number[]).slice(0, 5))}`);
        const o = v as Record<string, unknown>;
        return '{ ' + Object.keys(o).map((k) => `${k}: ${summarise(o[k], d + 1)}`).join('; ') + ' }';
      };
      console.log(summarise(j));
    } catch {
      console.log(out.slice(0, 800));
    }
  }
  ssh.close();
  process.exit(0);
})();
