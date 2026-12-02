// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * TTL cache wrapper: serves a fresh value for ttlMs, coalesces concurrent
 * callers onto one in-flight load, and serves a stale value if the refresh
 * errors (so a flaky link never 500s a slow-changing payload). Shared by the
 * grpcurl providers (ssh/grpc methods) and the agent HTTP providers, so both
 * transports get identical stale-while-revalidate semantics.
 */
function withTtlCache<T>(load: () => Promise<T>, ttlMs: number): () => Promise<T> {
  let cached: { value: T; expires: number } | null = null;
  let pending: Promise<T> | null = null;
  return async () => {
    const now = Date.now();
    if (cached && cached.expires > now) return cached.value;
    if (!pending) {
      // Chain .catch().finally() into ONE promise so the returned `pending` is
      // the finally result — callers' .catch() then handles its rejection.
      // (A detached `pending.finally(...)` leaks a rejecting promise: when the
      // first load fails with no cached value, that detached promise has no
      // handler and crashes the process as an unhandled rejection.)
      pending = (async () => {
        const v = await load();
        cached = { value: v, expires: Date.now() + ttlMs };
        return v;
      })()
        .catch((e: unknown) => {
          // Refresh failed: serve stale if we have it, else propagate the error.
          if (cached) return cached.value;
          throw e;
        })
        .finally(() => {
          pending = null;
        });
    }
    return pending;
  };
}

/**
 * Versioned TTL cache: same stale-while-revalidate as withTtlCache, but the
 * cache is dropped the moment `version()` changes — so a live hot-swap
 * (DeviceRegistry.rebuild bumps its version) flushes the previous group's
 * data at once instead of serving it until the TTL expires. The load closure
 * re-reads the active runner/spec on each refresh, so a fresh load after a
 * switch goes to the new group automatically. invalidate() drops the inner
 * cache out of band: used after dish_clear_obstruction_map, since the dish's
 * map just changed and the cached copy must not be served for the rest of TTL.
 */
export interface VersionedTtlCache<T> {
  (): Promise<T>;
  /** Drop the cached value + version tracking; the next call reloads. */
  invalidate(): void;
}

export function withVersionedTtlCache<T>(
  load: () => Promise<T>,
  ttlMs: number,
  version: () => number,
  /** Which device the value belongs to. One cache per scope: with several
   *  active devices each keeps its own value instead of evicting — or worse,
   *  being served — another device's. */
  scope: () => string = () => '',
): VersionedTtlCache<T> {
  let gen: number | undefined;
  let caches = new Map<string, () => Promise<T>>();
  const get = Object.assign(
    async () => {
      const v = version();
      if (gen !== v) {
        caches = new Map();
        gen = v;
      }
      const key = scope();
      let cache = caches.get(key);
      if (!cache) {
        cache = withTtlCache(load, ttlMs);
        caches.set(key, cache);
      }
      return cache();
    },
    {
      // Drops the current scope's value only: clearing one device's
      // obstruction map must not throw away another device's cache.
      invalidate: () => {
        caches.delete(scope());
      },
    },
  );
  return get;
}
