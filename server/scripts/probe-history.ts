// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Inspect get_history's eventLog + outages for any satellite handoff / beam /
// direction events. If handoffs carry a satellite ID + time, TLE gives the sat
// position at each time -> the time-varying satellite direction needed for
// least-squares geolocation (the boresight field alone is the mount direction).
import '../src/env.js';
import { appConfig } from '../src/config/index.js';
import { SshClient } from '../src/ssh/client.js';

const ssh = new SshClient(appConfig.ssh);
const hp = `${appConfig.grpcurl.host}:${appConfig.grpcurl.port}`;
const SVC = 'SpaceX.API.Device.Device/Handle';

async function grpc(cmd: string, timeoutMs = 30000) {
  const r = await ssh.exec(cmd, timeoutMs);
  let out: unknown = undefined;
  if (r.stdout.trim()) { try { out = JSON.parse(r.stdout); } catch { out = r.stdout; } }
  return { out, err: r.stderr, exit: r.exitCode, raw: r.stdout };
}

void (async () => {
  const r = await grpc(`grpcurl -plaintext -format json -d '{"get_history":{}}' ${hp} ${SVC}`);
  console.log('exit', r.exit, 'err', r.err.slice(0, 200));
  if (!r.out || typeof r.out !== 'object') { console.log('no object'); ssh.close(); process.exit(0); }
  const top = r.out as Record<string, unknown>;
  const hist = (top.dishGetHistory ?? top.dish_get_history) as Record<string, unknown> | undefined;
  if (!hist) { console.log('top keys:', Object.keys(top)); ssh.close(); process.exit(0); }
  console.log('history keys:', Object.keys(hist));

  for (const field of ['eventLog', 'outages', 'alerts']) {
    const v = (hist as Record<string, unknown>)[field];
    console.log(`\n=== ${field} ===`, Array.isArray(v) ? `array[${v.length}]` : typeof v);
    if (Array.isArray(v)) {
      // print full first 5 entries to see all available fields
      for (let i = 0; i < Math.min(5, v.length); i++) {
        console.log(`  [${i}]`, JSON.stringify(v[i], null, 0).slice(0, 600));
      }
      // collect the union of keys across all entries
      const keyset = new Set<string>();
      for (const e of v as Record<string, unknown>[]) if (e && typeof e === 'object') for (const k of Object.keys(e)) keyset.add(k);
      console.log(`  union keys:`, [...keyset].join(', '));
    } else if (v !== undefined) {
      console.log('  value:', JSON.stringify(v).slice(0, 400));
    }
  }

  // Also: does reflection list a request field with "satellite"/"beam"/"scan"?
  console.log('\n=== reflection: request fields ===');
  const refl = await grpc(`grpcurl -plaintext -format json ${hp} SpaceX.API.Device.Request`, 20000);
  if (typeof refl.out === 'object' && refl.out) {
    const f = (refl.out as Record<string, unknown>).file ?? (refl.out as Record<string, unknown>);
    console.log(JSON.stringify(refl.out).slice(0, 800));
  } else {
    console.log('reflection out:', String(refl.out).slice(0, 400), 'err:', refl.err.slice(0, 200));
  }
  ssh.close();
  process.exit(0);
})();
