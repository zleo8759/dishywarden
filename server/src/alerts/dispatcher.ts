// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Notification dispatcher: LAN-first delivery with an offline queue.
 *
 * "No alert arrives while the link is down" is physics, not a bug — but software
 * can still avoid the three bad outcomes: hanging on a send that cannot work,
 * silently dropping the alert, and dumping fifty messages the moment the link
 * returns.
 *
 *   LAN target     -> sent at once, whatever the internet is doing.
 *   public target  -> if the internet is known to be down, straight to the
 *                     queue with no attempt; otherwise sent, and queued if the
 *                     send fails.
 *
 * The queue is flushed by flush(), called on a timer. It first checks that the
 * internet is back, then delivers per channel: a single waiting alert is sent
 * as itself; several are folded into ONE summary ("8 alerts while offline:
 * 5 x obstruction, 3 x packet loss"). A channel whose delivery still fails
 * keeps its rows for the next round, with a growing pause between attempts.
 * Rows older than MAX_AGE_MS are dropped: a day-old "link is down" is noise.
 *
 * Everything outside pure logic is injected (send, queue store, internet probe,
 * clock) so the behaviour is testable without a network or a database.
 *
 * Design adapted from DishyWarden (MIT), src/alerting/dispatcher.ts +
 * offlineQueue.ts. Unlike there, reachability is probed directly from this
 * server rather than inferred from the dish state, so a backup WAN simply
 * shows up as "internet reachable".
 */
import type { AlertEventRow } from '../db/schema.js';
import type { NotifyChannel } from './notify-config.js';
import { channelScope, type TargetScope } from './target-scope.js';

/** A queued notification, as stored in notify_queue. */
export interface QueuedNotification {
  id: number;
  channel_id: string;
  alert_type: string;
  severity: string;
  event_json: string;
  queued_at: number;
  reason: string | null;
}

/** Persistence for the queue. The DAO satisfies it; tests pass a fake. */
export interface NotifyQueueStore {
  enqueue(row: Omit<QueuedNotification, 'id'>): void;
  /** All waiting rows, oldest first. */
  pending(): QueuedNotification[];
  remove(ids: number[]): void;
  count(): number;
}

export interface SendResult {
  ok: boolean;
  error?: string;
}

export interface DispatcherDeps {
  send(ch: NotifyChannel, event: AlertEventRow): Promise<SendResult>;
  store: NotifyQueueStore;
  /** True when the public internet is reachable from this server. */
  probe(): Promise<boolean>;
  /** The channels as currently configured (a queued row may outlive its channel). */
  channels(): NotifyChannel[];
  now?: () => number;
}

export interface ChannelOutcome extends SendResult {
  channelId: string;
  name: string;
  type: NotifyChannel['type'];
  scope: TargetScope;
  /** True when the alert was parked in the offline queue. */
  queued: boolean;
}

/** Alert type of the summary sent for a backlog of queued alerts. */
export const BACKLOG_SUMMARY_TYPE = 'notify_backlog';

/** A queued alert older than this is dropped instead of delivered. */
export const MAX_AGE_MS = 24 * 3600_000;
/** Upper bound on waiting rows; the oldest are dropped beyond it. */
export const MAX_QUEUE_ROWS = 1000;
/** Pause between delivery rounds after a failed one: doubles up to the cap. */
const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 15 * 60_000;

const SEVERITY_RANK: Record<string, number> = { info: 0, warning: 1, critical: 2 };

export interface BacklogGroup {
  type: string;
  count: number;
}

/** Count queued alerts per type: most frequent first, ties by name. */
export function aggregateByType(items: Array<{ alert_type: string }>): BacklogGroup[] {
  const counts = new Map<string, number>();
  for (const it of items) counts.set(it.alert_type, (counts.get(it.alert_type) ?? 0) + 1);
  return [...counts.entries()]
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
}

/** The synthetic event that stands for a channel's whole backlog. It carries
 *  the highest severity in the backlog so it clears the same routing a single
 *  one of those alerts would. It is sent, never stored in alert_event. */
export function buildBacklogSummary(items: QueuedNotification[], now: number): AlertEventRow {
  const severity = items.reduce<string>(
    (max, it) =>
      (SEVERITY_RANK[it.severity] ?? 0) > (SEVERITY_RANK[max] ?? 0) ? it.severity : max,
    'info',
  ) as AlertEventRow['severity'];
  return {
    ts: now,
    type: BACKLOG_SUMMARY_TYPE,
    severity,
    state: 'firing',
    payload_json: JSON.stringify({
      queuedCount: items.length,
      from: Math.min(...items.map((i) => i.queued_at)),
      to: Math.max(...items.map((i) => i.queued_at)),
      groups: aggregateByType(items),
    }),
  };
}

export type InternetState = 'unknown' | 'up' | 'down';

export class NotifyDispatcher {
  private internet: InternetState = 'unknown';
  private flushing = false;
  private failedRounds = 0;
  private nextAttemptAt = 0;
  private readonly now: () => number;

  constructor(private readonly deps: DispatcherDeps) {
    this.now = deps.now ?? Date.now;
  }

  internetState(): InternetState {
    return this.internet;
  }

  pendingCount(): number {
    try {
      return this.deps.store.count();
    } catch {
      return 0;
    }
  }

  /**
   * Deliver one alert to the given channels. Never throws: a failing channel
   * must not affect the others, let alone the code that raised the alert.
   */
  async dispatch(targets: NotifyChannel[], event: AlertEventRow): Promise<ChannelOutcome[]> {
    return Promise.all(
      targets.map(async (ch): Promise<ChannelOutcome> => {
        const scope = channelScope(ch);
        const base = { channelId: ch.id, name: ch.name, type: ch.type, scope };

        // LAN: reachable regardless of the internet. A failure here is a local
        // problem that waiting for the internet would not fix, so it is not queued.
        if (scope === 'lan') {
          return { ...base, ...(await this.trySend(ch, event)), queued: false };
        }

        // Public, and the internet is known to be down: do not even try.
        if (this.internet === 'down') {
          this.enqueue(ch, event, 'internet unreachable');
          return { ...base, ok: false, error: 'internet unreachable', queued: true };
        }

        const res = await this.trySend(ch, event);
        if (res.ok) return { ...base, ...res, queued: false };
        this.enqueue(ch, event, res.error ?? 'send failed');
        // Find out whether that was the internet, so the next alert can skip
        // the doomed attempt. Not awaited: the caller has its answer already.
        void this.refreshInternet();
        return { ...base, ...res, queued: true };
      }),
    );
  }

  /**
   * Deliver the queue if the internet is reachable. Safe to call on a timer:
   * it does nothing while the queue is empty, while a flush is running, or
   * while the pause after a failed round has not elapsed.
   *
   * @returns how many queued alerts were delivered (as themselves or in a summary).
   */
  async flush(): Promise<number> {
    if (this.flushing) return 0;
    this.flushing = true;
    try {
      const now = this.now();
      let pending = this.prune(this.deps.store.pending(), now);
      if (pending.length === 0) {
        // Nothing waiting: forget what we believed about the internet, so the
        // next alert is attempted rather than queued on stale knowledge.
        this.internet = 'unknown';
        this.failedRounds = 0;
        this.nextAttemptAt = 0;
        return 0;
      }
      if (now < this.nextAttemptAt) return 0;

      if (!(await this.refreshInternet())) return 0;

      // Rows whose channel is gone, disabled, or now on the LAN can never be
      // delivered through this path — drop them rather than carry them a day.
      const live = new Map(
        this.deps
          .channels()
          .filter((c) => c.enabled && channelScope(c) === 'public')
          .map((c) => [c.id, c]),
      );
      const orphaned = pending.filter((p) => !live.has(p.channel_id));
      if (orphaned.length) this.deps.store.remove(orphaned.map((p) => p.id));
      pending = pending.filter((p) => live.has(p.channel_id));

      const byChannel = new Map<string, QueuedNotification[]>();
      for (const p of pending) {
        const list = byChannel.get(p.channel_id) ?? [];
        list.push(p);
        byChannel.set(p.channel_id, list);
      }

      let delivered = 0;
      let failed = false;
      for (const [channelId, items] of byChannel) {
        const ch = live.get(channelId)!;
        const event = items.length === 1 ? parseEvent(items[0]) : buildBacklogSummary(items, now);
        if (!event) {
          this.deps.store.remove(items.map((i) => i.id)); // unreadable row
          continue;
        }
        const res = await this.trySend(ch, event);
        if (res.ok) {
          this.deps.store.remove(items.map((i) => i.id));
          delivered += items.length;
          console.log(
            `[alerts] ${ch.name}: delivered ${items.length} queued alert(s)` +
              (items.length > 1 ? ' as one summary' : ''),
          );
        } else {
          failed = true;
          console.error(`[alerts] ${ch.name}: queued delivery failed (${res.error}); will retry`);
        }
      }

      if (failed) {
        this.failedRounds++;
        const pause = Math.min(RETRY_BASE_MS * 2 ** (this.failedRounds - 1), RETRY_MAX_MS);
        this.nextAttemptAt = now + pause;
      } else {
        this.failedRounds = 0;
        this.nextAttemptAt = 0;
      }
      return delivered;
    } catch (e) {
      console.error('[alerts] queue flush failed:', e);
      return 0;
    } finally {
      this.flushing = false;
    }
  }

  private async trySend(ch: NotifyChannel, event: AlertEventRow): Promise<SendResult> {
    try {
      return await this.deps.send(ch, event);
    } catch (e) {
      return { ok: false, error: (e as Error)?.message || String(e) };
    }
  }

  private async refreshInternet(): Promise<boolean> {
    let up = false;
    try {
      up = await this.deps.probe();
    } catch {
      up = false;
    }
    this.internet = up ? 'up' : 'down';
    return up;
  }

  private enqueue(ch: NotifyChannel, event: AlertEventRow, reason: string): void {
    try {
      this.deps.store.enqueue({
        channel_id: ch.id,
        alert_type: event.type,
        severity: event.severity,
        event_json: JSON.stringify(event),
        queued_at: this.now(),
        reason: reason.slice(0, 200),
      });
      console.log(`[alerts] ${ch.name}: not delivered (${reason}); queued for later`);
    } catch (e) {
      // Cannot even queue (disk full, DB error): log it; the alert path goes on.
      console.error('[alerts] could not queue notification:', e);
    }
  }

  /** Drop expired rows and, beyond the cap, the oldest ones. Returns what is left. */
  private prune(pending: QueuedNotification[], now: number): QueuedNotification[] {
    const expired = pending.filter((p) => now - p.queued_at > MAX_AGE_MS);
    let keep = pending.filter((p) => now - p.queued_at <= MAX_AGE_MS);
    const overflow =
      keep.length > MAX_QUEUE_ROWS ? keep.slice(0, keep.length - MAX_QUEUE_ROWS) : [];
    if (overflow.length) keep = keep.slice(overflow.length);
    const drop = [...expired, ...overflow];
    if (drop.length) {
      this.deps.store.remove(drop.map((p) => p.id));
      console.warn(`[alerts] dropped ${drop.length} queued notification(s) (expired or over cap)`);
    }
    return keep;
  }
}

function parseEvent(item: QueuedNotification): AlertEventRow | null {
  try {
    const e = JSON.parse(item.event_json) as AlertEventRow;
    return e && typeof e.type === 'string' && typeof e.ts === 'number' ? e : null;
  } catch {
    return null;
  }
}
