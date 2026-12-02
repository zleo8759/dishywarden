// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Dump the FULL get_status response and list every field path, to find any
// satellite-direction / satellite-ID / beam / PoP-ground-station field the
// parsers do not yet capture. Also tries get_device_debug + get_location.
import '../src/env.js';
import { appConfig } from '../src/config/index.js';
import { SshClient } from '../src/ssh/client.js';

const ssh = new SshClient(appConfig.ssh);
const hp = `${appConfig.grpcurl.host}:${appConfig.grpcurl.port}`;
const SVC = 'SpaceX.API.Device.Device/Handle';

async function grpc(cmd: string, timeoutMs = 20000): Promise<{ out: unknown; err: string; exit: number | null }> {
  const r = await ssh.exec(cmd, timeoutMs);
  let out: unknown = undefined;
  if (r.stdout.trim()) { try { out = JSON.parse(r.stdout); } catch { out = r.stdout; } }
  return { out, err: r.stderr, exit: r.exitCode };
}

/** Recursively list every leaf path + value type. */
function paths(v: unknown, prefix = '', out: string[] = []): string[] {
  if (v === null || v === undefined) { out.push(`${prefix}: null`); return out; }
  const t = typeof v;
  if (t === 'number' || t === 'boolean' || t === 'string') {
    const s = t === 'string' && (v as string).length > 50 ? (v as string).slice(0, 50) + '…' : JSON.stringify(v);
    out.push(`${prefix}: ${t}=${s}`); return out;
  }
  if (Array.isArray(v)) {
    out.push(`${prefix}: array[${v.length}]`);
    if (v.length && typeof v[0] === 'object' && v[0] !== null) paths(v[0], `${prefix}[0]`, out);
    return out;
  }
  const obj = v as Record<string, unknown>;
  for (const k of Object.keys(obj)) paths(obj[k], prefix ? `${prefix}.${k}` : k, out);
  return out;
}

void (async () => {
  for (const [label, req] of [
    ['get_status', '{"get_status":{}}'],
    ['get_location', '{"get_location":{}}'],
    ['get_device_debug', '{"get_device_debug":{}}'],
    ['get_firmware_info', '{"get_firmware_info":{}}'],
  ] as const) {
    console.log(`\n=== ${label} ===`);
    const r = await grpc(`grpcurl -plaintext -format json -d '${req}' ${hp} ${SVC}`);
    console.log('exit', r.exit, 'err', r.err.slice(0, 200));
    if (r.out && typeof r.out === 'object') {
      const top = r.out as Record<string, unknown>;
      const dish = (top.dishGetStatus ?? top.dish_get_status ?? top) as Record<string, unknown>;
      const all = paths(dish);
      console.log(`(${all.length} fields)`);
      // print everything for get_status; for others just summary
      if (label === 'get_status') for (const p of all) console.log('  ' + p);
      else for (const p of all.slice(0, 80)) console.log('  ' + p);
    } else if (r.out !== undefined) {
      console.log('out:', String(r.out).slice(0, 500));
    }
  }
  ssh.close();
  process.exit(0);
})();
