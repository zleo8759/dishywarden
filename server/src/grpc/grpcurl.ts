// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import type { CmdRunner } from './cmd-runner.js';
import type { AppConfig } from '../config/index.js';

/** Starlink device service / method targeted by every grpcurl call.
 *  PascalCase — the proto declares `package SpaceX.API.Device; service Device`,
 *  so the fully-qualified name is SpaceX.API.Device.Device (case-sensitive). */
const DEVICE_METHOD = 'SpaceX.API.Device.Device/Handle';

/** One grpcurl execution outcome. */
interface CallOutcome {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

/** Dish + router gRPC dial targets, as reachable from this CmdRunner. For the
 *  ssh method these are the LAN IPs the jump host can reach; for grpc/zerotier
 *  they are what the backend host dials directly (a LAN IP, or a ZeroTier
 *  overlay IP). */
export interface GrpcurlTargets {
  dish: { host: string; port: number };
  router: { host: string; port: number };
}

/**
 * The runner contract every dish/router gRPC transport implements — both the
 * grpcurl-spawning runner (ssh method) and the native @grpc/grpc-js runner
 * (grpc method). Same method set so the providers ask the registry for "a
 * runner" without caring which transport the active group selected.
 */
export interface DishRunner {
  /** Run a Device/Handle request and return the parsed response object. */
  call(
    reqObj: unknown,
    timeoutMs?: number,
    target?: { host: string; port: number },
  ): Promise<unknown>;
  /** get_status on the dish (or router, when target = router). */
  getStatus(timeoutMs?: number): Promise<unknown>;
  /** Obstruction map (modern dish_get_obstruction_map, legacy get_obstruction_map). */
  getObstructionDetail(timeoutMs?: number): Promise<unknown>;
  /** get_history (the rolling per-second buffer — large payload). */
  getHistory(timeoutMs?: number): Promise<unknown>;
  /** wifi_get_config on the router's LAN gRPC. */
  getWifiConfig(timeoutMs?: number): Promise<unknown>;
  /** get_status on the router's LAN gRPC (returns wifiGetStatus). */
  getRouterStatus(timeoutMs?: number): Promise<unknown>;
  /** Release any held transport (gRPC channels / SSH connections). */
  close?(): void;
}

/**
 * Builds and runs grpcurl commands over a CmdRunner (local for grpc/zerotier,
 * SSH jump host for the ssh tunnel method). Transport-agnostic: it only decides the argv
 * array; the CmdRunner owns how/where those args run.
 *
 * Reflection is primary: each call first tries server reflection, and falls
 * back to proto mode (when GRPCURL_PROTO_DIR is set) on a reflection failure.
 * Once a fallback succeeds, proto mode is sticky so later polls skip the dead
 * reflection attempt. The argv is built raw (no shell quoting) — the CmdRunner
 * quotes for its own transport, so the same command works on every platform.
 */
export class GrpcurlRunner implements DishRunner {
  private preferProto = false;
  private readonly runner: CmdRunner;
  private readonly targets: GrpcurlTargets;
  private readonly cfg: AppConfig['grpcurl'];

  constructor(runner: CmdRunner, targets: GrpcurlTargets, cfg: AppConfig['grpcurl']) {
    this.runner = runner;
    this.targets = targets;
    this.cfg = cfg;
    if (!cfg.protoDir) {
      console.log(
        '[grpcurl] using server reflection (GRPCURL_PROTO_DIR unset). ' +
          'Reflection works on current Starlink firmware; if a future build ' +
          'drops it, set GRPCURL_PROTO_DIR to auto-fall-back to proto mode.',
      );
    }
  }

  /** Build the grpcurl argv array for a request object + mode. An optional
   *  target overrides the default dish host:port (wifi_get_config / router
   *  get_status target the Starlink router's LAN gRPC — a separate device).
   *  Returns a raw argv (no shell quoting); the CmdRunner handles that. */
  private buildCommand(
    reqObj: unknown,
    useProto: boolean,
    target?: { host: string; port: number },
  ): string[] {
    const parts: string[] = [this.cfg.bin, '-plaintext', '-format', 'json'];
    if (useProto && this.cfg.protoDir) {
      parts.push('-import-path', this.cfg.protoDir);
      parts.push('-proto', this.cfg.protoFile);
    }
    const json = JSON.stringify(reqObj);
    parts.push('-d', json);
    if (this.cfg.extraArgs) {
      // Raw passthrough: split on whitespace so each token is one argv element,
      // letting the CmdRunner quote/hand them uniformly across transports.
      for (const tok of this.cfg.extraArgs.split(/\s+/)) if (tok) parts.push(tok);
    }
    const t = target ?? this.targets.dish;
    parts.push(`${t.host}:${t.port}`);
    parts.push(DEVICE_METHOD);
    return parts;
  }

  /** Run grpcurl once in the given mode, returning the raw outcome. */
  private async tryCall(
    reqObj: unknown,
    useProto: boolean,
    timeoutMs: number,
    target?: { host: string; port: number },
  ): Promise<CallOutcome> {
    const args = this.buildCommand(reqObj, useProto, target);
    const res = await this.runner.exec(args, timeoutMs);
    const ok = res.exitCode === 0 && res.stdout.trim().length > 0;
    return { ok, ...res };
  }

  /**
   * Run a grpcurl request and parse the JSON response. Retries once on
   * transient SSH/channel errors (grpcurl exit-code errors are resolved, not
   * thrown, so they surface immediately with actionable stderr).
   */
  async call(
    reqObj: unknown,
    timeoutMs = 8000,
    target?: { host: string; port: number },
  ): Promise<unknown> {
    try {
      return await this.callOnce(reqObj, timeoutMs, target);
    } catch (e) {
      const msg = (e as Error).message ?? '';
      // Only retry on transport-level (SSH) errors; grpcurl exit-code errors
      // carry actionable stderr and should surface immediately.
      if (!msg.includes('[ssh]')) throw e;
      // A timeout means the command is just slow, not that the link broke; the
      // connection is kept alive now, so retrying only doubles the wait and
      // leaves another grpcurl running remotely.
      if (msg.includes('exec timeout')) throw e;
      console.warn('[grpcurl] transient SSH error, retrying once:', msg.slice(0, 160));
      return this.callOnce(reqObj, timeoutMs, target);
    }
  }

  /** Single attempt: reflection first; on failure with a configured proto dir,
   *  fall back to proto mode (then sticky). */
  private async callOnce(
    reqObj: unknown,
    timeoutMs: number,
    target?: { host: string; port: number },
  ): Promise<unknown> {
    if (!this.preferProto) {
      const res = await this.tryCall(reqObj, false, timeoutMs, target);
      if (res.ok) return JSON.parse(res.stdout);
      if (!this.cfg.protoDir) {
        throw grpcurlError(res, 'reflection failed — set GRPCURL_PROTO_DIR to a .proto dir');
      }
      console.warn(
        '[grpcurl] reflection failed, falling back to proto mode:',
        res.stderr.slice(0, 200),
      );
      const res2 = await this.tryCall(reqObj, true, timeoutMs, target);
      if (!res2.ok) throw grpcurlError(res2);
      this.preferProto = true;
      return JSON.parse(res2.stdout);
    }
    const res = await this.tryCall(reqObj, true, timeoutMs, target);
    if (!res.ok) throw grpcurlError(res);
    return JSON.parse(res.stdout);
  }

  /** get_status -> parsed JSON (normalize via parseDishStatus). */
  async getStatus(timeoutMs = 8000): Promise<unknown> {
    return this.call({ get_status: {} }, timeoutMs);
  }

  /**
   * Obstruction map. dish_get_obstruction_map is the modern request field
   * (returns dishGetObstructionMap.snr, a 123x123 SNR grid). Falls back to the
   * legacy get_obstruction_map field ONLY on older firmware that lacks the
   * modern field — transient SSH/grpcurl errors must surface, not be masked.
   */
  async getObstructionDetail(timeoutMs = 8000): Promise<unknown> {
    try {
      return await this.call({ dish_get_obstruction_map: {} }, timeoutMs);
    } catch (e) {
      const msg = (e as Error).message;
      if (!/no known field named dish_get_obstruction_map/i.test(msg)) throw e;
      console.warn(
        '[grpcurl] dish_get_obstruction_map not supported, trying legacy get_obstruction_map:',
        msg.slice(0, 200),
      );
      return this.call({ get_obstruction_map: {} }, timeoutMs);
    }
  }

  /** get_history -> parsed JSON (normalize via parseDishHistory). Longer
   *  timeout: the rolling buffer (outages + eventLog + 4x900 arrays) is a
   *  large payload, slow to drain over a constrained SSH link. */
  async getHistory(timeoutMs = 60_000): Promise<unknown> {
    return this.call({ get_history: {} }, timeoutMs);
  }

  /** wifi_get_config on the Starlink router (its LAN gRPC on :9000, plaintext —
   *  a separate target from the dish). Returns the WiFi network config incl.
   *  SSID/BSSID, feeding the M7 wifi page and WiFi-based geolocation. */
  async getWifiConfig(timeoutMs = 8_000): Promise<unknown> {
    return this.call({ wifi_get_config: {} }, timeoutMs, this.targets.router);
  }

  /** get_status on the Starlink router (its LAN gRPC on :9000 — a separate
   *  target from the dish). The router maps the universal `get_status` request
   *  to a `wifiGetStatus` response (vs the dish's `dishGetStatus`), which carries
   *  the WAN addresses (ipv6WanAddress, publicIpv4) used for IP geolocation. */
  async getRouterStatus(timeoutMs = 8_000): Promise<unknown> {
    return this.call({ get_status: {} }, timeoutMs, this.targets.router);
  }
}

/** Build a clear error from a non-zero grpcurl outcome. */
function grpcurlError(res: CallOutcome, hint?: string): Error {
  const stderr = res.stderr.trim().slice(0, 300) || '(no stderr)';
  let msg = `[grpcurl] exit ${res.exitCode ?? 'null'}: ${stderr}`;
  if (res.exitCode === 127) {
    msg +=
      '\ngrpcurl is not installed on the target host — install grpcurl there and ensure it is on PATH for the transport in use.';
  }
  if (hint) msg += `\n${hint}`;
  return new Error(msg);
}
