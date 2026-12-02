// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Probe candidate read-only RPCs that may expose satellite direction / ID,
// which get_status + get_history do not. Dump every field of each response.
import '../src/env.js';
import { appConfig } from '../src/config/index.js';
import { SshClient } from '../src/ssh/client.js';

const ssh = new SshClient(appConfig.ssh);
const hp = `${appConfig.grpcurl.host}:${appConfig.grpcurl.port}`;
const SVC = 'SpaceX.API.Device.Device/Handle';

async function grpc(field: string, timeoutMs = 20000) {
  const r = await ssh.exec(`grpcurl -plaintext -format json -d '{"${field}":{}}' ${hp} ${SVC}`, timeoutMs);
  let out: unknown = undefined;
  if (r.stdout.trim()) { try { out = JSON.parse(r.stdout); } catch { out = r.stdout.slice(0, 300); } }
  return { out, err: r.stderr, exit: r.exitCode };
}

function paths(v: unknown, prefix = '', out: string[] = []): string[] {
  if (v === null || v === undefined) { out.push(`${prefix}: null`); return out; }
  const t = typeof v;
  if (t === 'number' || t === 'boolean' || t === 'string') {
    const s = t === 'string' && (v as string).length > 60 ? (v as string).slice(0, 60) + '…' : JSON.stringify(v);
    out.push(`${prefix}: ${t}=${s}`); return out;
  }
  if (Array.isArray(v)) { out.push(`${prefix}: array[${v.length}]`); if (v.length && typeof v[0] === 'object' && v[0]) paths(v[0], `${prefix}[0]`, out); return out; }
  const obj = v as Record<string, unknown>;
  for (const k of Object.keys(obj)) paths(obj[k], prefix ? `${prefix}.${k}` : k, out);
  return out;
}

void (async () => {
  for (const field of ['dish_get_context', 'dish_get_data', 'get_radio_stats', 'get_device_info', 'get_network_interfaces', 'get_connections']) {
    console.log(`\n=== ${field} ===`);
    const r = await grpc(field);
    console.log('exit', r.exit, 'err', r.err.slice(0, 150));
    if (r.out && typeof r.out === 'object') {
      const top = r.out as Record<string, unknown>;
      // responses are nested under a camelCase ack field; dig one level
      const all = paths(top);
      console.log(`(${all.length} fields)`);
      for (const p of all.slice(0, 80)) console.log('  ' + p);
    } else if (r.out !== undefined) {
      console.log('out:', String(r.out).slice(0, 400));
    }
  }
  // get_log separately (may be huge) — just surface key names
  console.log('\n=== get_log (summary) ===');
  const r = await grpc('get_log');
  console.log('exit', r.exit, 'err', r.err.slice(0, 150));
  if (r.out && typeof r.out === 'object') {
    const all = paths(r.out as Record<string, unknown>);
    console.log(`(${all.length} fields)`);
    for (const p of all.slice(0, 40)) console.log('  ' + p);
  } else if (r.out !== undefined) console.log('out:', String(r.out).slice(0, 400));
  ssh.close();
  process.exit(0);
})();
