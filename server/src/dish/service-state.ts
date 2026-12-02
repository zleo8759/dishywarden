// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Service state read from a status sample: is the terminal restricted, not
 * activated, suspended, or breaking its location policy?
 *
 * Pure functions of the sample — no clock, no environment — so alert rules can
 * share one verdict (e.g. low throughput is an effect of a restricted service,
 * not a fault of its own). Adapted from DishyWarden (MIT), src/core/serviceState.ts.
 */
import type { DishStatus } from '../grpc/client.js';

/** Boolean flags in dishGetStatus.alerts that the service-state rules read.
 *  These are the dish's raw field names, not alert_event types. */
export type DishAlertFlag =
  | 'thermalThrottle'
  | 'thermalShutdown'
  | 'motorsStow'
  | 'mastNotNearby'
  | 'isHeating'
  | 'slowEthernetSpeeds'
  | 'connectivity'
  | 'dns'
  | 'installPending'
  | 'movingFastInHelloMobile'
  | 'movingFastWhileNotMobile'
  | 'unexpectedLocation'
  | 'roaming';

/** True only when the dish reports the flag as set. */
export function hasAlert(s: Pick<DishStatus, 'alerts'>, flag: DishAlertFlag): boolean {
  return s.alerts?.[flag] === true;
}

/** How many alert flags are currently set. */
export function countActiveAlerts(s: Pick<DishStatus, 'alerts'>): number {
  return Object.values(s.alerts ?? {}).filter((v) => v === true).length;
}

export interface ServiceState {
  /** Raw fields, kept for alert evidence. */
  classOfService?: string;
  disablementCode?: string;
  /** Region or plan restriction. */
  restricted: boolean;
  /** Service not activated yet. */
  notActivated: boolean;
  /** Account suspended (unpaid, policy). */
  suspended: boolean;
  /** Moving too fast for the plan, or away from the registered address. */
  locationViolation: boolean;
  /** Any of restricted / notActivated / suspended. */
  limited: boolean;
}

export function readServiceState(
  s: Pick<DishStatus, 'alerts' | 'classOfService' | 'disablementCode' | 'dishIssues'>,
): ServiceState {
  const { classOfService, disablementCode } = s;

  const restricted =
    classOfService === 'RESTRICTED' ||
    disablementCode === 'SERVICE_RESTRICTED' ||
    (s.dishIssues?.some((issue) => issue.type === 'SERVICE_RESTRICTION') ?? false);

  const notActivated = disablementCode === 'NOT_ACTIVATED' || hasAlert(s, 'installPending');

  const suspended = classOfService === 'SUSPENDED' || disablementCode === 'ACCOUNT_SUSPENDED';

  const locationViolation =
    hasAlert(s, 'movingFastInHelloMobile') ||
    hasAlert(s, 'movingFastWhileNotMobile') ||
    hasAlert(s, 'unexpectedLocation');

  return {
    classOfService,
    disablementCode,
    restricted,
    notActivated,
    suspended,
    locationViolation,
    limited: restricted || notActivated || suspended,
  };
}
