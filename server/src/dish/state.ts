// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Dish connection state, derived from a status sample.
 *
 * The dish's gRPC API has no state enum — get_status only carries low-level
 * metrics — so the state is judged here, from "is data flowing" down to "is
 * anything connected at all". Adapted from DishyWarden (MIT), deriveState() in
 * src/core/dishClient.ts.
 *
 *   BOOTING   — the dish came up less than a minute ago.
 *   ONLINE    — downlink throughput is present, so the link is up. SNR is a
 *               quality metric and deliberately does not veto this: in bad
 *               weather SNR drops to the noise floor while data still flows.
 *   SEARCHING — no downlink, but a router is still attached (the dish is
 *               acquiring satellites), or uptime is unknown.
 *   OFFLINE   — the dish answers gRPC, yet has no downlink and no router after
 *               more than a minute of uptime.
 *
 * Obstruction is not a disconnect: an obstructed dish still passes traffic.
 * An unreachable dish never gets here — the poll throws and the collector
 * records link_failure instead.
 */
import type { DishStatus } from '../grpc/client.js';

export type DishState = 'ONLINE' | 'SEARCHING' | 'BOOTING' | 'OFFLINE';

/** Uptime below this is treated as still booting (seconds). */
export const BOOTING_UPTIME_S = 60;

export function deriveDishState(
  s: Pick<DishStatus, 'uptimeS' | 'downlinkBps' | 'routers'>,
): DishState {
  // proto3 omits zero values, so a missing field reads as 0 here.
  const uptime = s.uptimeS ?? 0;
  if (uptime > 0 && uptime < BOOTING_UPTIME_S) return 'BOOTING';
  if ((s.downlinkBps ?? 0) > 0) return 'ONLINE';
  if ((s.routers?.length ?? 0) > 0) return 'SEARCHING';
  return uptime >= BOOTING_UPTIME_S ? 'OFFLINE' : 'SEARCHING';
}

/** Fill in `state` on a sample that lacks it (e.g. one proxied from an agent
 *  running an older version). A state that is already set is kept, and an
 *  empty sample (an idle agent answers null) is passed through untouched. */
export function withDishState<T extends DishStatus | null | undefined>(s: T): T {
  return s && !s.state ? { ...s, state: deriveDishState(s) } : s;
}
