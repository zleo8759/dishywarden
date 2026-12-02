// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// One-off diagnostic: probe the remote grpcurl/dish, parse the JSON, and
// introspect the exact shapes so the production parsers can be hardened.
import '../src/env.js';
import { appConfig } from '../src/config/index.js';
import { SshClient } from '../src/ssh/client.js';

const ssh = new SshClient(appConfig.ssh);
const hp = `${appConfig.grpcurl.host}:${appConfig.grpcurl.port}`;
const SVC = 'SpaceX.API.Device.Device/Handle';

async function grpc(cmd: string, timeoutMs = 15000): Promise<{ out: unknown; err: string; exit: number | null }> {
  const r = await ssh.exec(cmd, timeoutMs);
  let out: unknown = undefined;
  if (r.stdout.trim()) {
    try {
      out = JSON.parse(r.stdout);
    } catch {
      out = r.stdout;
    }
  }
  return { out, err: r.stderr, exit: r.exitCode };
}

function summarize(v: unknown, depth = 0, maxDepth = 2): string {
  if (v === null || v === undefined) return String(v);
  const t = typeof v;
  if (t === 'number' || t === 'boolean' || t === 'string') return `${t}(${t === 'string' && v.length > 40 ? (v as string).slice(0, 40) + '…' : JSON.stringify(v)})`;
  if (Array.isArray(v)) {
    if (depth >= maxDepth) return `array[${v.length}]`;
    return `array[${v.length}] { ${v.slice(0, 3).map((x) => summarize(x, depth + 1, maxDepth)).join(', ')}${v.length > 3 ? ', …' : ''} }`;
  }
  if (t === 'object') {
    const obj = v as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (depth >= maxDepth) return `obj{${keys.length} keys}`;
    return `obj { ${keys.map((k) => `${k}: ${summarize(obj[k], depth + 1, maxDepth)}`).join('; ')} }`;
  }
  return t;
}

void (async () => {
  // get_status
  console.log('\n=== get_status ===');
  const gs = await grpc(`grpcurl -plaintext -format json -d '{"get_status":{}}' ${hp} ${SVC}`);
  console.log('exit', gs.exit, 'err', gs.err.slice(0, 300));
  if (typeof gs.out === 'object' && gs.out) {
    const top = (gs.out as Record<string, unknown>);
    console.log('TOP KEYS:', Object.keys(top));
    const dish = (top.dishGetStatus ?? top.dish_get_status) as Record<string, unknown> | undefined;
    if (dish) console.log('dishGetStatus:', summarize(dish, 0, 2));
  }

  // get_history — introspect keys + array lengths
  console.log('\n=== get_history ===');
  const gh = await grpc(`grpcurl -plaintext -format json -d '{"get_history":{}}' ${hp} ${SVC}`, 30000);
  console.log('exit', gh.exit, 'err', gh.err.slice(0, 300));
  if (typeof gh.out === 'object' && gh.out) {
    const top = (gh.out as Record<string, unknown>);
    console.log('TOP KEYS:', Object.keys(top));
    const hist = (top.dishGetHistory ?? top.dish_get_history) as Record<string, unknown> | undefined;
    if (hist) {
      console.log('dishGetHistory keys + lengths:');
      for (const [k, v] of Object.entries(hist)) {
        if (Array.isArray(v)) console.log(`  ${k}: array[${v.length}] first3=${JSON.stringify(v.slice(0, 3))}`);
        else console.log(`  ${k}: ${summarize(v)}`);
      }
    }
  }

  // obstruction — try candidate request field names
  for (const field of ['get_obstruction_map', 'get_obstruction_detail', 'dish_get_obstruction_map', 'get_obstruction']) {
    console.log(`\n=== obstruction (${field}) ===`);
    const r = await grpc(`grpcurl -plaintext -format json -d '{"${field}":{}}' ${hp} ${SVC}`);
    console.log('exit', r.exit, 'err', r.err.slice(0, 300));
    if (r.out !== undefined && r.out !== '') {
      if (typeof r.out === 'object' && r.out) {
        console.log('TOP KEYS:', Object.keys(r.out as Record<string, unknown>));
        console.log('shape:', summarize(r.out, 0, 3).slice(0, 1200));
      } else {
        console.log('out:', String(r.out).slice(0, 500));
      }
      if (r.exit === 0) break; // success — stop trying variants
    }
  }

  ssh.close();
  process.exit(0);
})();
