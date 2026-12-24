// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { env } from 'node:process';
import { readFileSync } from 'node:fs';
import { paths } from '../paths.js';

/**
 * App config. Reads env vars first, falls back to Phase 1 defaults.
 * Tier permissions, sampling strategy, and firmware adapters live here.
 */

function resolvePrivateKey(): Buffer | undefined {
  const p = env.SSH_PRIVATE_KEY_PATH;
  if (!p) return undefined;
  try {
    return readFileSync(p);
  } catch (e) {
    console.warn(`[ssh] cannot read SSH_PRIVATE_KEY_PATH=${p}:`, (e as Error).message);
    return undefined;
  }
}

export const appConfig = {
  port: Number(env.PORT ?? 8731),
  // Default to localhost (loopback only) so the server is not exposed on the
  // LAN by default. HOST=0.0.0.0 listens on all interfaces; the "sign-in from the
  // local network" switch sets it while running (listen.ts), hence the getter.
  // Opened under a DNS name other than this machine's hostname (or through a
  // reverse proxy)? List the name in ALLOWED_HOSTS — see auth/request-origin.ts.
  get host(): string {
    return env.HOST || 'localhost';
  },
  dbPath: env.DB_PATH ?? paths.dbFile,
  ssh: {
    host: env.SSH_HOST,
    port: Number(env.SSH_PORT ?? 22),
    user: env.SSH_USER,
    password: env.SSH_PASSWORD || undefined,
    privateKey: resolvePrivateKey(),
    passphrase: env.SSH_PASSPHRASE || undefined,
    // skip (default): trust the LAN jump host, log an MITM warning. accept: verify against known_hosts.
    strictHostKey:
      (env.SSH_STRICT_HOST_KEY ?? 'skip') === 'accept' ? 'accept' : ('skip' as 'accept' | 'skip'),
    knownHostsPath: env.SSH_KNOWN_HOSTS || undefined,
    connectTimeoutMs: Number(env.SSH_CONNECT_TIMEOUT_MS ?? 10000),
    commandTimeoutMs: Number(env.SSH_COMMAND_TIMEOUT_MS ?? 8000),
  },
  grpc: {
    // Where the grpc method (native grpc-js) takes the Starlink message
    // definitions from: the descriptor sets shipped in server/protos, or the
    // device's own server reflection (follows the firmware, slower to start).
    protoSource: (env.GRPC_PROTO_SOURCE === 'reflection' ? 'reflection' : 'bundled') as
      'bundled' | 'reflection',
  },
  grpcurl: {
    bin: env.GRPCURL_BIN ?? 'grpcurl',
    // The dish, as reachable *from the SSH host* (defaults to the same host:port as direct gRPC).
    host: env.GRPCURL_HOST ?? env.DISH_HOST ?? '192.168.1.100',
    port: Number(env.GRPCURL_PORT ?? env.DISH_PORT ?? 9200),
    // The Starlink router's LAN gRPC (wifi_get_config etc.) — a separate device
    // from the dish, reachable from the SSH host on the same LAN; plaintext.
    routerHost: env.ROUTER_HOST ?? '192.168.1.1',
    routerPort: Number(env.ROUTER_PORT ?? 9000),
    // Starlink may not support server reflection; point this at a dir of .proto files to use proto mode.
    protoDir: env.GRPCURL_PROTO_DIR || undefined,
    protoFile: env.GRPCURL_PROTO_FILE ?? 'dish.proto',
    extraArgs: env.GRPCURL_EXTRA_ARGS || undefined,
  },
  sampling: {
    intervalMs: Number(env.SAMPLE_INTERVAL_MS ?? 30000),
  },
  position: {
    // Parked by default: the dish's gRPC API exposes no satellite direction or
    // ID (boresight is the mount direction; satellite/location RPCs need signed-
    // challenge auth), so the TLE least-squares estimator has no input. Flip to
    // true once a satellite-direction source (authenticated gRPC, authed RSSI
    // scan, or an external feed) is wired in.
    enabled: (env.POSITION_ENABLED ?? 'false') !== 'false',
    sampleMs: Number(env.POSITION_SAMPLE_MS ?? 2000),
    estimateMs: Number(env.POSITION_ESTIMATE_MS ?? 60_000),
    windowMs: Number(env.POSITION_WINDOW_MS ?? 240_000),
    minObs: Number(env.POSITION_MIN_OBS ?? 20),
    maxObs: Number(env.POSITION_MAX_OBS ?? 240),
    horizonMarginDeg: Number(env.POSITION_HORIZON_MARGIN_DEG ?? -5),
    lmLambdaInit: Number(env.POSITION_LM_LAMBDA ?? 1e-3),
    maxIters: Number(env.POSITION_MAX_ITERS ?? 30),
    maxRounds: Number(env.POSITION_MAX_ROUNDS ?? 5),
    convergeTolRad: Number(env.POSITION_CONVERGE_TOL_RAD ?? 1e-6),
    multistart: (env.POSITION_MULTISTART ?? 'true') !== 'false',
    cacheTtlMs: Number(env.POSITION_CACHE_TTL_MS ?? 30_000),
  },
  tiers: {
    expertPassword: env.EXPERT_PASSWORD ?? 'change-me',
  },
} as const;

export type AppConfig = typeof appConfig;
