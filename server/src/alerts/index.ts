// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Alert engine seam — wires the Phase 2 push delivery layer at boot.
 *
 * Event detection still lives in the collector (it writes alert_event rows +
 * broadcasts WS frames directly); this seam loads the notify config from the
 * app_config KV store into the push engine's in-memory cache so dispatchAlert
 * (called fire-and-forget from insertAlertEvent in db/dao.ts) can apply the
 * severity floor / DND / rate-limit gates and fan out to email + webhook
 * channels. PUT /api/notifications calls setCachedNotifyConfig again to hot-swap
 * the config without a restart.
 *
 * This module imports the DAO (read) + push (cache); push deliberately does NOT
 * import the DAO, so dao → push → classify/notify-config is a one-way chain
 * with no import cycle.
 */
import {
  getConfig,
  getNotifyConfig,
  enqueueNotification,
  pendingNotifications,
  removeNotifications,
  countPendingNotifications,
  listActiveAlerts,
  markActiveAlertReminded,
  getAlertSnooze,
} from '../db/dao.js';
import {
  setCachedNotifyConfig,
  setPushUiLang,
  getCachedNotifyConfig,
  configureNotifyQueue,
  flushNotifyQueue,
  dispatchAlert,
} from './push.js';
import { isNotifyLang } from './messages.js';
import { runReminders } from './reminder.js';
import { isSnoozeActive } from './snooze.js';

/** How often the offline queue is checked. Cheap when empty: one COUNT-sized
 *  read and no network. */
const QUEUE_FLUSH_INTERVAL_MS = 60_000;
let flushTimer: NodeJS.Timeout | null = null;

/** How often active alerts are checked for a due reminder. The interval between
 *  two reminders of one alert is the notify config's remindMs. */
const REMINDER_CHECK_INTERVAL_MS = 60_000;
let reminderTimer: NodeJS.Timeout | null = null;
let reminding = false;

/** Push a reminder for every alert that has stayed active for a whole interval. */
export async function remindActiveAlerts(): Promise<number> {
  if (reminding) return 0;
  reminding = true;
  try {
    return await runReminders({
      remindMs: () => getCachedNotifyConfig()?.remindMs ?? 0,
      listActive: listActiveAlerts,
      isSnoozed: (a) => isSnoozeActive(getAlertSnooze(a.dedup_key)),
      send: async (event) => (await dispatchAlert(event)).length,
      markReminded: markActiveAlertReminded,
    });
  } finally {
    reminding = false;
  }
}

export function initAlerts(): void {
  // Load the persisted notify config into the push engine's in-memory cache.
  // A missing/corrupt blob falls back to safe defaults (push disabled) inside
  // parseNotifyConfig, so boot never fails over a bad notify value.
  setCachedNotifyConfig(getNotifyConfig());
  // Pushes are written in the language picked in the browser (see push.ts pushLang).
  const ui = getConfig('ui_lang');
  setPushUiLang(isNotifyLang(ui) ? ui : null);

  // Offline queue: notifications that could not reach a public channel are
  // parked in notify_queue and delivered once the internet is back. Anything
  // left from before a restart goes out on the first tick.
  configureNotifyQueue({
    enqueue: enqueueNotification,
    pending: pendingNotifications,
    remove: removeNotifications,
    count: countPendingNotifications,
  });
  if (!flushTimer) {
    flushTimer = setInterval(() => void flushNotifyQueue(), QUEUE_FLUSH_INTERVAL_MS);
    flushTimer.unref();
  }
  if (!reminderTimer) {
    reminderTimer = setInterval(() => void remindActiveAlerts(), REMINDER_CHECK_INTERVAL_MS);
    reminderTimer.unref();
  }
}

export function stopAlerts(): void {
  if (flushTimer) clearInterval(flushTimer);
  flushTimer = null;
  if (reminderTimer) clearInterval(reminderTimer);
  reminderTimer = null;
}
