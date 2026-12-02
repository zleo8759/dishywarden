// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { createDishHistoryProvider, createObstructionMapProvider } from './client.js';
import { createSshRouterStatusProvider, createSshWifiConfigProvider } from './ssh-providers.js';

// Shared singleton providers. The collector (periodic persistence) and the
// API routes (on-demand reads) MUST share ONE TTL cache each — otherwise each
// would own its own cache and the flaky SSH link would see a doubled
// get_history / getRouterStatus fetch every TTL window (~2x the load, on a
// link already contended by the 1 s status poll). The providers' versioned
// TTL cache coalesces concurrent callers onto one in-flight load, so sharing
// here means at most one real fetch per 30 s regardless of how many callers.

/** Dish history (get_history ring) — one cached fetch per 30 s. Dispatches
 *  per the active spec: throws on null (no group — callers gate on spec), agent
 *  (HTTP /api/dish/history), or ssh-grpc, so history persistence works for
 *  every connection method. */
export const historyProvider = createDishHistoryProvider();

/** Obstruction map (dish_get_obstruction_map) — one cached fetch per 120 s.
 *  Large payload (15129 SNR values) + slow-changing, so longer TTL. */
export const obstructionMapProvider = createObstructionMapProvider();

/** Router get_status (wifiGetStatus) — one cached fetch per 30 s over the
 *  dedicated router runner. ssh/grpc only: agent has no router runner (agent
 *  exposes only the extracted /api/router/queue, not raw wifiGetStatus), so
 *  persistRouter guards on the active method before calling this. */
export const routerStatusProvider = createSshRouterStatusProvider();

/** Router wifi_get_config — one cached fetch per 60 s. A distinct RPC from
 *  get_status (returns the WiFi network config: SSID/BSSID/mesh/MACs, NOT in
 *  wifiGetStatus). Slow-changing → longer TTL. ssh/grpc only (same guard). */
export const wifiConfigProvider = createSshWifiConfigProvider();
