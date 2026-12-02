// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Diagnostic for the position-estimation feature: dump every get_status field
// and try get_location / get_device_info, to learn whether the dish itself
// exposes satellite geometry or a terminal GNSS fix. This decides whether the
// estimator needs an external ephemeris source (TLE + SGP4) or can read the
// satellite position straight from the dish.
import '../src/env.js';
import { appConfig } from '../src/config/index.js';
import { SshClient } from '../src/ssh/client.js';
import { GrpcurlRunner } from '../src/grpc/grpcurl.js';

const ssh = new SshClient(appConfig.ssh);
const runner = new GrpcurlRunner(ssh, appConfig.grpcurl);

/** One-line shallow type/value summary so a big object fits in a log line. */
function shallow(v: unknown, max = 50): string {
  if (v === null) return 'null';
  if (v === undefined) return 'undef';
  const t = typeof v;
  if (t === 'number' || t === 'boolean') return `${t}:${v}`;
  if (t === 'string') return `str:"${v.length > max ? v.slice(0, max) + '…' : v}"`;
  if (Array.isArray(v)) return `array[${v.length}]`;
  const o = v as Record<string, unknown>;
  return `obj{${Object.keys(o).length}}`;
}

void (async () => {
  // get_status: enumerate every dishGetStatus field (shallow) so any satellite /
  // gps / position field surfaces if the firmware exposes one.
  try {
    const s = (await runner.getStatus(15000)) as Record<string, unknown>;
    console.log('get_status TOP:', Object.keys(s).join(', '));
    const dish = (s.dishGetStatus ?? s.dish_get_status) as
      | Record<string, unknown>
      | undefined;
    if (dish) {
      console.log('dishGetStatus fields:');
      for (const [k, v] of Object.entries(dish))
        console.log(`  ${k} = ${shallow(v)}`);
      // Deep-dump the fields the position estimator needs (exact key names +
      // value shapes), so parsers.ts can be tightened instead of guessed.
      for (const f of ['deviceInfo', 'gpsStats', 'ned2dishQuaternion', 'alignmentStats']) {
        const v = dish[f];
        if (v !== undefined)
          console.log(`\n[${f}] deep dump:`, JSON.stringify(v, null, 2));
      }
    } else {
      console.log('no dishGetStatus; full top dump:');
      for (const [k, v] of Object.entries(s)) console.log(`  ${k} = ${shallow(v)}`);
    }
  } catch (e) {
    console.error('get_status failed:', (e as Error).message);
  }

  // get_location / get_device_info: terminal GNSS fix or device geo, if present.
  for (const field of ['get_location', 'get_device_info']) {
    try {
      const r = (await runner.call({ [field]: {} }, 12000)) as Record<
        string,
        unknown
      >;
      console.log(`\n${field} TOP:`, Object.keys(r).join(', '));
      for (const [k, v] of Object.entries(r)) console.log(`  ${k} = ${shallow(v)}`);
    } catch (e) {
      console.log(`\n${field}: ${(e as Error).message.slice(0, 140)}`);
    }
  }

  ssh.close();
  process.exit(0);
})();
