// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Probe scheduler: runs each enabled probe on its own interval and keeps its
 * latest state (reachable, consecutive failures).
 *
 * The run function and the result sink are injected, so the scheduling and
 * state logic can be tested with fake probes and fake timers.
 *
 * Adapted from DishyWarden (MIT), ProbeRunner in src/core/probeRunner.ts.
 */
import type { ProbeConfig, ProbeResult, ProbeState } from './types.js';

export interface SchedulerDeps {
  run(p: ProbeConfig): Promise<ProbeResult>;
  /** Called after every run, with the probe's updated state. */
  onResult?(result: ProbeResult, state: ProbeState, probe: ProbeConfig): void;
}

export class ProbeScheduler {
  private probes: ProbeConfig[] = [];
  private timers = new Map<string, NodeJS.Timeout>();
  private states = new Map<string, ProbeState>();
  /** Probes with a run in flight — a slow probe is not started twice. */
  private inFlight = new Set<string>();
  private running = false;
  /** Bumped on every apply/stop so a run that finishes late is discarded. */
  private epoch = 0;

  constructor(private readonly deps: SchedulerDeps) {}

  /** Replace the probe list. State is kept for probes whose definition is
   *  unchanged, and dropped for edited or removed ones — an edited probe is a
   *  different measurement and must not inherit a failure count. */
  apply(probes: ProbeConfig[]): void {
    const before = new Map(this.probes.map((p) => [p.id, JSON.stringify(p)]));
    this.probes = probes;
    this.epoch++;
    const keep = new Set(
      probes.filter((p) => p.enabled && before.get(p.id) === JSON.stringify(p)).map((p) => p.id),
    );
    for (const id of [...this.states.keys()]) if (!keep.has(id)) this.states.delete(id);
    this.clearTimers();
    if (this.running) this.schedule();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.schedule();
  }

  stop(): void {
    this.running = false;
    this.epoch++;
    this.clearTimers();
  }

  /** Latest state of every configured probe (never-run probes included). */
  getStates(): ProbeState[] {
    return this.probes.map((p) => this.stateOf(p.id));
  }

  getProbes(): ProbeConfig[] {
    return this.probes;
  }

  /** Run one probe now, outside its schedule. Null for an unknown id. */
  async runNow(id: string): Promise<ProbeResult | null> {
    const probe = this.probes.find((p) => p.id === id);
    if (!probe) return null;
    const epoch = this.epoch;
    const result = await this.deps.run(probe);
    if (epoch === this.epoch) this.record(probe, result);
    return result;
  }

  private stateOf(id: string): ProbeState {
    return (
      this.states.get(id) ?? { probeId: id, last: null, reachable: false, consecutiveFailures: 0 }
    );
  }

  private clearTimers(): void {
    for (const t of this.timers.values()) clearInterval(t);
    this.timers.clear();
  }

  private schedule(): void {
    for (const probe of this.probes) {
      if (!probe.enabled) continue;
      void this.tick(probe);
      const timer = setInterval(() => void this.tick(probe), probe.interval * 1000);
      timer.unref?.();
      this.timers.set(probe.id, timer);
    }
  }

  private async tick(probe: ProbeConfig): Promise<void> {
    if (this.inFlight.has(probe.id)) return;
    this.inFlight.add(probe.id);
    const epoch = this.epoch;
    try {
      let result: ProbeResult;
      try {
        result = await this.deps.run(probe);
      } catch (e) {
        result = {
          probeId: probe.id,
          ok: false,
          rttMs: null,
          error: (e as Error)?.message || 'probe error',
          ts: Date.now(),
        };
      }
      // The list changed (or the scheduler stopped) while this ran: the result
      // may describe a probe that no longer exists in this form.
      if (epoch === this.epoch) this.record(probe, result);
    } finally {
      this.inFlight.delete(probe.id);
    }
  }

  private record(probe: ProbeConfig, result: ProbeResult): void {
    const prev = this.states.get(probe.id);
    const state: ProbeState = {
      probeId: probe.id,
      last: result,
      reachable: result.ok,
      consecutiveFailures: result.ok ? 0 : (prev?.consecutiveFailures ?? 0) + 1,
    };
    this.states.set(probe.id, state);
    try {
      this.deps.onResult?.(result, state, probe);
    } catch (e) {
      console.error('[probes] result handler failed:', e);
    }
  }
}
