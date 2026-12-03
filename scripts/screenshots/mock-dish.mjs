// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// A stand-in Starlink dish and router for the README screenshots: a gRPC
// server with the Device/Handle method of the bundled descriptor sets
// (server/protos), answering the requests the app sends with simulated values
// from demo-data.mjs. Field names are the proto's own (snake_case).
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ALIGNMENT,
  DEVICE,
  fractionObstructedAt,
  obstructionMap,
  readingAt,
  uptimeAt,
} from './demo-data.mjs';

const protos = fileURLToPath(new URL('../../server/protos/', import.meta.url));

function deviceService(kind) {
  const def = protoLoader.loadFileDescriptorSetFromBuffer(
    readFileSync(`${protos}${kind}.protoset`),
    { keepCase: true, longs: String, enums: String, defaults: false, oneofs: true },
  );
  return grpc.loadPackageDefinition(def).SpaceX.API.Device.Device.service;
}

const snake = (o) =>
  Object.fromEntries(
    Object.entries(o).map(([k, v]) => [k.replace(/[A-Z]/g, (m) => '_' + m.toLowerCase()), v]),
  );

function dishStatus() {
  const now = Date.now();
  const r = readingAt(now);
  return {
    dish_get_status: {
      device_info: {
        id: DEVICE.id,
        hardware_version: DEVICE.hardwareVersion,
        software_version: DEVICE.softwareVersion,
        country_code: DEVICE.countryCode,
        bootcount: 41,
      },
      device_state: { uptime_s: String(uptimeAt(now)) },
      downlink_throughput_bps: r.downBps,
      uplink_throughput_bps: r.upBps,
      pop_ping_latency_ms: r.latencyMs,
      pop_ping_drop_rate: r.dropRate,
      obstruction_stats: {
        fraction_obstructed: fractionObstructedAt(now),
        currently_obstructed: r.dropRate > 0.5,
      },
      alerts: {},
      gps_stats: { gps_valid: true, gps_sats: 13 },
      alignment_stats: snake(ALIGNMENT),
      boresight_azimuth_deg: ALIGNMENT.boresightAzimuthDeg,
      boresight_elevation_deg: ALIGNMENT.boresightElevationDeg,
      eth_speed_mbps: 1000,
      seconds_to_first_nonempty_slot: 0,
      class_of_service: 'CONSUMER',
      disablement_code: 'OKAY',
      mobility_class: 'STATIONARY',
      is_snr_above_noise_floor: true,
      connected_routers: [DEVICE.router],
    },
  };
}

/** The last 15 minutes, one sample a second, newest last. */
function dishHistory() {
  const n = 900;
  const end = Date.now();
  const rows = Array.from({ length: n }, (_, i) => readingAt(end - (n - 1 - i) * 1000));
  return {
    dish_get_history: {
      current: String(n),
      pop_ping_drop_rate: rows.map((r) => r.dropRate),
      pop_ping_latency_ms: rows.map((r) => r.latencyMs),
      downlink_throughput_bps: rows.map((r) => r.downBps),
      uplink_throughput_bps: rows.map((r) => r.upBps),
      power_in: rows.map((r) => r.powerW),
    },
  };
}

const map = obstructionMap();

function dishReply(req) {
  if (req.get_status) return dishStatus();
  if (req.get_history) return dishHistory();
  if (req.dish_get_obstruction_map) {
    return { dish_get_obstruction_map: { num_rows: map.rows, num_cols: map.cols, snr: map.snr } };
  }
  return {};
}

function routerReply(req) {
  if (req.get_status) {
    return { wifi_get_status: { device_state: { uptime_s: String(uptimeAt(Date.now())) } } };
  }
  if (req.wifi_get_config) return { wifi_get_config: { wifi_config: {} } };
  return {};
}

function serve(kind, port, reply) {
  const server = new grpc.Server();
  server.addService(deviceService(kind), {
    Handle(call, cb) {
      cb(null, reply(call.request));
    },
  });
  return new Promise((resolve, reject) =>
    server.bindAsync(`127.0.0.1:${port}`, grpc.ServerCredentials.createInsecure(), (err) =>
      err ? reject(err) : resolve(server),
    ),
  );
}

/** Start the mock dish and router; resolves to a function that stops both. */
export async function startMockDish({ dishPort, routerPort }) {
  const servers = [
    await serve('dish', dishPort, dishReply),
    await serve('router', routerPort, routerReply),
  ];
  return () => Promise.all(servers.map((s) => new Promise((r) => s.tryShutdown(r))));
}
