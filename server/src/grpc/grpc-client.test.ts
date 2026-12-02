// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { ReflectionService } from '@grpc/reflection';
import { parseDishStatus } from './parsers.js';
import {
  GrpcClientRunner,
  loadBundledProto,
  normalizeRequest,
  readFileDescriptorDeps,
  tcpCheck,
  withJsonNames,
} from './grpc-client.js';

// A stand-in dish: the real service name and method, a cut-down message set,
// and server reflection — which is how the client learns the proto, exactly as
// it does against a real dish.
// Two files, so the client also has to bring in an import.
const COMMON_PROTO = `
syntax = "proto3";
package SpaceX.API.Device;
message DeviceState { uint64 uptime_s = 1; }
`;
const PROTO = `
syntax = "proto3";
package SpaceX.API.Device;
import "common.proto";
service Device { rpc Handle (Request) returns (Response); }
message GetStatusRequest {}
message GetHistoryRequest {}
message DishGetStatusResponse { DeviceState device_state = 1; float pop_ping_latency_ms = 2; }
message DishGetHistoryResponse { uint64 current = 1; }
message Request {
  oneof request {
    GetStatusRequest get_status = 1004;
    GetHistoryRequest get_history = 1007;
  }
}
message Response {
  oneof response {
    DishGetStatusResponse dish_get_status = 2004;
    DishGetHistoryResponse dish_get_history = 2006;
  }
}
`;

const dir = mkdtempSync(join(tmpdir(), 'slm-grpc-'));
writeFileSync(join(dir, 'common.proto'), COMMON_PROTO);
writeFileSync(join(dir, 'device.proto'), PROTO);
// keepCase: the descriptors this server hands out by reflection then carry the
// proto's snake_case names, as a real dish's do.
const pkgDef = protoLoader.loadSync('device.proto', {
  keepCase: true,
  longs: String,
  includeDirs: [dir],
});
const Device = (
  grpc.loadPackageDefinition(pkgDef) as unknown as {
    SpaceX: { API: { Device: { Device: grpc.ServiceClientConstructor } } };
  }
).SpaceX.API.Device.Device;

let handled = 0;

function startDish(port = 0): Promise<{ server: grpc.Server; port: number }> {
  const server = new grpc.Server();
  server.addService(Device.service, {
    Handle(
      call: grpc.ServerUnaryCall<Record<string, unknown>, unknown>,
      cb: grpc.sendUnaryData<unknown>,
    ) {
      handled++;
      if (call.request.get_status) {
        cb(null, {
          dish_get_status: { device_state: { uptime_s: 120 }, pop_ping_latency_ms: 33 },
        });
      } else if (call.request.get_history) {
        cb(null, { dish_get_history: { current: 7 } });
      } else {
        cb({ code: grpc.status.UNIMPLEMENTED, details: 'no such request' });
      }
    },
  });
  new ReflectionService(pkgDef).addToServer(server);
  return new Promise((resolve, reject) => {
    server.bindAsync(`127.0.0.1:${port}`, grpc.ServerCredentials.createInsecure(), (err, bound) =>
      err ? reject(err) : resolve({ server, port: bound }),
    );
  });
}

const stopDish = (server: grpc.Server) =>
  new Promise<void>((resolve) => {
    server.forceShutdown();
    setImmediate(resolve);
  });

// The stand-in dish above speaks a cut-down proto, so these runners must learn
// it from the device rather than from the bundled Starlink set.
const runnerFor = (port: number) => {
  const target = { host: '127.0.0.1', port };
  return new GrpcClientRunner({ dish: target, router: target }, { protoSource: 'reflection' });
};

after(() => rmSync(dir, { recursive: true, force: true }));

test('a file descriptor yields its name and imports, and bad input does not throw', () => {
  const str = (field: number, v: string) =>
    Buffer.concat([Buffer.from([field * 8 + 2, v.length]), Buffer.from(v)]);
  const fdp = Buffer.concat([
    str(1, 'device.proto'),
    str(2, 'SpaceX.API.Device'), // package: skipped
    str(3, 'common.proto'),
    str(3, 'google/protobuf/timestamp.proto'),
    Buffer.from([10 * 8, 0x96, 0x01]), // a varint field: skipped
  ]);
  assert.deepEqual(readFileDescriptorDeps(fdp), {
    name: 'device.proto',
    dependencies: ['common.proto', 'google/protobuf/timestamp.proto'],
  });
  assert.deepEqual(readFileDescriptorDeps(Buffer.alloc(0)), { name: '', dependencies: [] });
  // Truncated: a length that runs past the end.
  assert.deepEqual(readFileDescriptorDeps(Buffer.from([0x0a, 0x7f, 0x41])), {
    name: '',
    dependencies: [],
  });
});

test('with reflection, grpc-js reads the proto from the device and returns grpcurl-shaped JSON', async () => {
  const dish = await startDish();
  const runner = runnerFor(dish.port);
  try {
    const status = (await runner.getStatus()) as {
      dishGetStatus: { deviceState: { uptimeS: string }; popPingLatencyMs: number };
    };
    // camelCase names and int64 as a string: what the parsers expect.
    assert.equal(status.dishGetStatus.deviceState.uptimeS, '120');
    assert.equal(status.dishGetStatus.popPingLatencyMs, 33);

    // Callers write request keys in snake_case, as for grpcurl.
    const history = (await runner.call({ get_history: {} })) as {
      dishGetHistory: { current: string };
    };
    assert.equal(history.dishGetHistory.current, '7');
  } finally {
    runner.close();
    await stopDish(dish.server);
  }
});

test('a status the device answered with is passed on as it is', async () => {
  const dish = await startDish();
  const runner = runnerFor(dish.port);
  try {
    await assert.rejects(runner.call({}), (e: Error) => {
      assert.match(e.message, /no such request/);
      assert.doesNotMatch(e.message, /unreachable/);
      return true;
    });
  } finally {
    runner.close();
    await stopDish(dish.server);
  }
});

test('a closed port is reported as refused, quickly', async () => {
  // Bind and release a port so nothing is listening on it.
  const dish = await startDish();
  await stopDish(dish.server);
  assert.match((await tcpCheck('127.0.0.1', dish.port)) ?? '', /ECONNREFUSED/);

  const runner = runnerFor(dish.port);
  const started = Date.now();
  await assert.rejects(runner.getStatus(), /unreachable: connection refused \(ECONNREFUSED\)$/);
  assert.ok(Date.now() - started < 3000, 'must not wait out the reflection timeout');
  runner.close();
});

test('a dish that goes away is named unreachable, and is picked up again when it returns', async () => {
  let dish = await startDish();
  const port = dish.port;
  const runner = runnerFor(port);
  try {
    await runner.getStatus();
    await stopDish(dish.server);
    // The probed reason stands alone: the grpc-js text adds nothing to it.
    await assert.rejects(runner.getStatus(2000), (e: Error) => {
      assert.match(e.message, /unreachable: connection refused \(ECONNREFUSED\)$/);
      assert.doesNotMatch(e.message, /No connection established|code \d+/);
      return true;
    });

    dish = await startDish(port);
    const before = handled;
    // The channel reconnects on its own; allow for the capped backoff.
    const deadline = Date.now() + 15_000;
    let ok = false;
    while (!ok && Date.now() < deadline) {
      ok = await runner.getStatus(2000).then(
        () => true,
        () => false,
      );
      if (!ok) await new Promise((r) => setTimeout(r, 500));
    }
    assert.equal(ok, true, 'the runner must recover without being rebuilt');
    assert.ok(handled > before);
  } finally {
    runner.close();
    await stopDish(dish.server);
  }
});

// --- bundled descriptor sets ----------------------------------------------------

/** A device that speaks the bundled Starlink proto and has NO reflection
 *  service: a client can only talk to it with definitions it brought along. */
function startBundledDevice(
  kind: 'dish' | 'router',
  reply: (req: Record<string, unknown>) => unknown,
) {
  const server = new grpc.Server();
  server.addService(loadBundledProto(kind).Device.service, {
    Handle(
      call: grpc.ServerUnaryCall<Record<string, unknown>, unknown>,
      cb: grpc.sendUnaryData<unknown>,
    ) {
      cb(null, reply(call.request));
    },
  });
  return new Promise<{ server: grpc.Server; port: number }>((resolve, reject) => {
    server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (err, port) =>
      err ? reject(err) : resolve({ server, port }),
    );
  });
}

test('the bundled sets declare the Device service and every request the server sends', () => {
  for (const kind of ['dish', 'router'] as const) {
    const handle = loadBundledProto(kind).Device.service.Handle;
    assert.equal(handle.path, '/SpaceX.API.Device.Device/Handle');
    // Every request the server sends, written as callers write it. A name the
    // set does not know is dropped on encoding and leaves no bytes behind.
    for (const name of [
      'get_status',
      'get_history',
      'get_device_info',
      'dish_get_obstruction_map',
      'wifi_get_config',
      'get_location',
      'get_diagnostics',
    ]) {
      const wire = handle.requestSerialize(normalizeRequest({ [name]: {} }));
      assert.ok(wire.length > 0, `${kind}: ${name} is not in the bundled set`);
    }
    assert.equal(handle.requestSerialize({ no_such_request: {} }).length, 0);
  }
});

test('fields take their JSON names, digits included, and requests are converted to match', () => {
  const status = loadBundledProto('dish').Device.service.Handle;
  const round = status.responseDeserialize(
    status.responseSerialize({
      dishGetStatus: { alerts: { slowEthernetSpeeds100: true }, popPingLatencyMs: 41 },
    }),
  ) as { dishGetStatus: { alerts: Record<string, boolean>; popPingLatencyMs: number } };
  assert.equal(round.dishGetStatus.popPingLatencyMs, 41);
  // json_name, not a naive camelCase (which would leave "slowEthernetSpeeds_100").
  assert.equal(round.dishGetStatus.alerts.slowEthernetSpeeds100, true);

  assert.deepEqual(
    normalizeRequest({ get_status: {}, dish_stow: { un_stow: true, list: [{ a_b: 1 }] } }),
    {
      getStatus: {},
      dishStow: { unStow: true, list: [{ aB: 1 }] },
    },
  );
  assert.deepEqual(normalizeRequest(null), {});
  // Renaming is idempotent: an already-renamed set comes back the same.
  const once = withJsonNames(readFileSync(new URL('../../protos/dish.protoset', import.meta.url)));
  assert.deepEqual(withJsonNames(once), once);
});

test('by default grpc-js talks to a device that offers no reflection', async () => {
  const dish = await startBundledDevice('dish', (req) =>
    req.getStatus
      ? {
          dishGetStatus: {
            deviceState: { uptimeS: 4321 },
            popPingLatencyMs: 27.5,
            downlinkThroughputBps: 1_000_000,
          },
        }
      : { getHistory: {} },
  );
  const router = await startBundledDevice('router', (req) =>
    req.wifiGetConfig ? { wifiGetConfig: {} } : { wifiGetStatus: { deviceState: { uptimeS: 9 } } },
  );
  const runner = new GrpcClientRunner({
    dish: { host: '127.0.0.1', port: dish.port },
    router: { host: '127.0.0.1', port: router.port },
  });
  try {
    const status = (await runner.getStatus()) as {
      dishGetStatus: {
        deviceState: { uptimeS: string };
        popPingLatencyMs: number;
        downlinkThroughputBps: number;
      };
    };
    assert.equal(status.dishGetStatus.deviceState.uptimeS, '4321');
    assert.equal(status.dishGetStatus.popPingLatencyMs, 27.5);
    assert.equal(status.dishGetStatus.downlinkThroughputBps, 1_000_000);
    // Nothing but what grpcurl would print, and the parser reads it as such.
    assert.deepEqual(Object.keys(status), ['dishGetStatus']);
    const parsed = parseDishStatus(status);
    assert.equal(parsed.uptimeS, 4321);
    assert.equal(parsed.popPingLatencyMs, 27.5);

    const routerStatus = (await runner.getRouterStatus()) as {
      wifiGetStatus: { deviceState: { uptimeS: string } };
    };
    assert.equal(routerStatus.wifiGetStatus.deviceState.uptimeS, '9');
    assert.ok('wifiGetConfig' in ((await runner.getWifiConfig()) as object));
  } finally {
    runner.close();
    await stopDish(dish.server);
    await stopDish(router.server);
  }
});

test('an unusable bundle falls back to reflection instead of failing', async () => {
  const dish = await startDish();
  const target = { host: '127.0.0.1', port: dish.port };
  const warn = console.warn;
  const warnings: string[] = [];
  console.warn = (m: string) => void warnings.push(String(m));
  // An empty directory: no dish.protoset to load.
  const runner = new GrpcClientRunner(
    { dish: target, router: target },
    { protoDir: dir + '/none' },
  );
  try {
    const status = (await runner.getStatus()) as { dishGetStatus: unknown };
    assert.ok(status.dishGetStatus);
    await runner.getStatus();
    assert.equal(warnings.length, 1, 'warned once, not on every poll');
    assert.match(warnings[0], /bundled proto unusable/);
  } finally {
    console.warn = warn;
    runner.close();
    await stopDish(dish.server);
  }
});

test('with the bundled set, an unreachable dish is still named as such', async () => {
  const dish = await startDish();
  await stopDish(dish.server);
  const target = { host: '127.0.0.1', port: dish.port };
  const runner = new GrpcClientRunner({ dish: target, router: target });
  await assert.rejects(runner.getStatus(2000), /unreachable: connection refused \(ECONNREFUSED\)/);
  runner.close();
});
