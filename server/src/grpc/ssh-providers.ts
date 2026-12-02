// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { deviceRegistry } from '../config/devices.js';
import { withVersionedTtlCache, type VersionedTtlCache } from './ttl-cache.js';
import { parseDishStatus, parseObstructionMap, parseDishHistory } from './parsers.js';
import type { DishStatusProvider, ObstructionMap, DishHistoryProvider } from './client.js';

// Despite the "ssh" filename, these providers serve BOTH the ssh and grpc
// methods. The DeviceRegistry picks the runner per the active group (native
// @grpc/grpc-js dialing the dish directly for grpc, grpcurl on a jump host for
// ssh); the provider logic (call -> parse -> TTL-cache) is identical either way.
// The agent method does NOT use these — it has its own HTTP providers
// (agent-providers.ts) that proxy the agent's REST API instead of grpcurl.

/** SSH/local grpcurl dish-status provider. Batches get_status + get_device_info
 *  into one Handle call (the Starlink Request carries both sub-messages; the
 *  response returns dishGetStatus + deviceInfo). Falls back to a plain
 *  get_status on older firmware that doesn't batch, so the core poll never
 *  breaks. Errors propagate to the collector (logged + retried next poll). */
export const createSshDishStatusProvider = (): DishStatusProvider => async () => {
  const runner = deviceRegistry.getRunner('dish');
  let json = await runner.call({ get_status: {}, get_device_info: {} });
  if (!json || typeof json !== 'object' || !('dishGetStatus' in json)) {
    json = await runner.call({ get_status: {} });
  }
  return parseDishStatus(json);
};

/** Obstruction map (grpcurl, 120s versioned TTL): large + slow-changing, so
 *  concurrent callers coalesce onto one fetch and stale is served on a flaky
 *  link. The versioned cache flushes immediately on a group hot-swap. */
export const createSshObstructionMapProvider = (): VersionedTtlCache<ObstructionMap> =>
  withVersionedTtlCache(
    async () => {
      const runner = deviceRegistry.getRunner('dish');
      const json = await runner.getObstructionDetail();
      return parseObstructionMap(json);
    },
    120_000,
    () => deviceRegistry.version(),
    () => deviceRegistry.scopeKey(),
  );

/** Dish history (grpcurl, 30s versioned TTL): the rolling buffer is large, so
 *  it's served on demand and cached briefly; the buffer moves 1 sample/s so
 *  30s staleness is negligible, and a hot-swap flushes it at once. */
export const createSshDishHistoryProvider = (): DishHistoryProvider =>
  withVersionedTtlCache(
    async () => {
      const runner = deviceRegistry.getRunner('dish');
      const json = await runner.getHistory();
      return parseDishHistory(json);
    },
    30_000,
    () => deviceRegistry.version(),
    () => deviceRegistry.scopeKey(),
  );

/** Router get_status (grpcurl, 30s versioned TTL) over the dedicated router
 *  runner — never queues behind the dish's 1s polls. The router status
 *  (wifiGetStatus) is a rich payload (WAN addrs, boot.countByReason, config,
 *  clients, DHCP) feeding M6/M7/M9; one cached fetch serves many endpoints. */
export const createSshRouterStatusProvider = () =>
  withVersionedTtlCache(
    async () => deviceRegistry.getRunner('router').getRouterStatus(10_000),
    30_000,
    () => deviceRegistry.version(),
    () => deviceRegistry.scopeKey(),
  );

/** Router wifi_get_config (grpcurl, 60s versioned TTL) over the dedicated
 *  router runner. A distinct RPC from get_status — it returns the WiFi network
 *  config (SSID/BSSID, mesh topology, LAN-WAN MACs), NOT carried in
 *  wifiGetStatus. Slow-changing, so a longer TTL + coalesced callers keep the
 *  extra router RPC off the flaky link. ssh/grpc only (mock + agent have no
 *  router runner; the agent exposes /api/wifi/config on its own DB). */
export const createSshWifiConfigProvider = () =>
  withVersionedTtlCache(
    async () => deviceRegistry.getRunner('router').getWifiConfig(12_000),
    60_000,
    () => deviceRegistry.version(),
    () => deviceRegistry.scopeKey(),
  );
