// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { appConfig, type AppConfig } from './index.js';
import { getDeviceGroups, getActiveDeviceGroupId } from '../db/dao.js';
import { SshCmdRunner } from '../grpc/cmd-runner.js';
import { GrpcurlRunner, type DishRunner } from '../grpc/grpcurl.js';
import { GrpcClientRunner } from '../grpc/grpc-client.js';
import { SshClient } from '../ssh/client.js';
import type { DeviceGroup } from '../db/schema.js';
import type { AgentSpec } from '../grpc/agent-providers.js';
import { unseal } from '../auth/seal.js';

/** The resolved connection spec for the active DB device group. Drives
 *  provider selection in client.ts + runner construction here. null ⇒ no
 *  active group (the collector stays idle — no polling, no mock, no writes). */
export interface ActiveSpec {
  groupId: string; // the active DB group's id (a returned spec is never null)
  name: string;
  method: 'grpc' | 'ssh' | 'agent';
  dish: { host: string; port: number };
  router: { host: string; port: number };
  sshCfg?: AppConfig['ssh']; // ssh method only (env auth + group host:port)
  agentHost?: string; // agent method only (backend builds http://host:port)
  agentPort?: number;
  agentToken?: string; // agent method only (x-agent-token for the remote agent)
  agentUrl?: string; // agent through the relay: the site's https address
  agentKey?: string; // …its API key, still sealed
  agentPin?: string; // …and its certificate's SPKI fingerprint
}

/** Build the SshClient config for a DB group. Per-group auth fields (user /
 *  password / private-key / passphrase) override the env defaults when present;
 *  blank fields fall back to env appConfig.ssh — so an env-only deployment keeps
 *  working, and a group can either reuse the shared env creds or carry its own
 *  (e.g. a remote jump host with a different account). The active auth mode
 *  (sshAuthMode) decides which secret ssh2 uses; the inactive one is dropped so
 *  a password-mode group never accidentally authenticates with the env key. */
function groupToSshCfg(g: DeviceGroup): AppConfig['ssh'] {
  const env = appConfig.ssh;
  const mode = g.sshAuthMode === 'key' ? 'key' : 'password';
  const hasPw = mode === 'password' && !!g.sshPassword;
  const hasKey = mode === 'key' && !!g.sshPrivateKey;
  let password: string | undefined;
  let privateKey: Buffer | undefined;
  let passphrase: string | undefined;
  if (hasKey) {
    privateKey = Buffer.from(g.sshPrivateKey!);
    passphrase = g.sshPassphrase || undefined;
    // password stays undefined so ssh2 uses key auth, not the env password.
  } else if (hasPw) {
    password = g.sshPassword;
    // privateKey stays undefined so ssh2 uses password auth, not the env key.
  } else {
    // No per-group secret — fall back to whatever env provides.
    password = env.password;
    privateKey = env.privateKey;
    passphrase = env.passphrase;
  }
  return {
    ...env,
    host: g.sshHost ?? '',
    port: g.sshPort ?? 22,
    user: g.sshUser || env.user,
    password,
    privateKey,
    passphrase,
  } as AppConfig['ssh'];
}

/**
 * Runtime device registry — the single source of truth for "which device are
 * we talking to right now". DB-backed (device_groups / active_device_group in
 * app_config). With no active DB group the spec is null, so the collector
 * stays idle (no polling, no mock, no DB writes) until a group is activated
 * from the settings UI. The `.env` DISH_SOURCE no longer auto-triggers
 * collection — it only seeds defaults for a new group's form fields.
 *
 * Lazy + cached per generation: rebuild() (called on any device write) bumps
 * the generation; the next getActiveSpec()/getRunner() call reconstructs. This
 * is the live hot-swap — providers ask the registry per invocation, so a
 * switch is picked up on the next poll without restarting the server.
 */
/** Transport of one device group, built lazily and kept until the next rebuild. */
interface Runners {
  dish: DishRunner | null;
  router: DishRunner | null;
  closers: Array<() => void>;
  error: Error | null;
}

class DeviceRegistry {
  private generation = 0;
  private specGen = -1;
  private specs = new Map<string, ActiveSpec | null>();
  private runnerGen = -1;
  private runners = new Map<string, Runners>();

  /** The device this call is about: the async scope's device, else the default
   *  one (see config/device-context.ts and db/dao.ts). */
  private currentId(): string | null {
    return getActiveDeviceGroupId();
  }

  /** Cache scope of the current device, for the TTL-cached providers. */
  scopeKey(): string {
    return this.currentId() ?? '';
  }

  /** The connection spec of the current device, or null (no active group ⇒
   *  the collector idles). */
  getActiveSpec(): ActiveSpec | null {
    if (this.specGen !== this.generation) {
      this.specs = new Map();
      this.specGen = this.generation;
    }
    const id = this.currentId();
    if (!id) return null;
    if (!this.specs.has(id)) this.specs.set(id, this.resolveSpec(id));
    return this.specs.get(id) ?? null;
  }

  /** Agent connection bits for the agent providers + on-demand agent routes. */
  getAgentSpec(): AgentSpec | null {
    const s = this.getActiveSpec();
    if (s?.method === 'agent' && s.agentUrl) {
      // Through the relay: pinned HTTPS with the paired API key.
      const key = s.agentKey ? (unseal(s.agentKey) ?? undefined) : undefined;
      return { groupId: s.groupId, name: s.name, url: s.agentUrl, key, pin: s.agentPin };
    }
    if (s?.method === 'agent' && s.agentHost && s.agentPort) {
      // name = the remote-association key (must match a remote group's name);
      // token = the remote agent's access token (sent as x-agent-token).
      return {
        groupId: s.groupId,
        host: s.agentHost,
        port: s.agentPort,
        name: s.name,
        token: s.agentToken,
      };
    }
    return null;
  }

  /** Monotonic version, bumped on every rebuild (live hot-swap). TTL-cached
   *  providers watch it to drop stale data from the previous config at once. */
  version(): number {
    return this.generation;
  }

  /** Cached runner of the current device (grpc/ssh). Throws for agent (no
   *  runner) or without a device — callers branch on method first. */
  getRunner(kind: 'dish' | 'router'): DishRunner {
    if (this.runnerGen !== this.generation) {
      // rebuild() already closed the previous generation's transports.
      this.runners = new Map();
      this.runnerGen = this.generation;
    }
    const spec = this.getActiveSpec();
    let entry = spec ? this.runners.get(spec.groupId) : undefined;
    if (spec && !entry) {
      entry = this.buildRunners(spec);
      this.runners.set(spec.groupId, entry);
    }
    if (entry?.error) throw entry.error;
    const r = kind === 'dish' ? entry?.dish : entry?.router;
    if (!r) throw new Error('[devices] no runner for the active method (agent/mock have none)');
    return r;
  }

  /** Live hot-swap: invalidate caches + close every device's transport (SSH
   *  connections + gRPC channels) so a flap on an old link can't hang. The next
   *  access rebuilds lazily. Called on any device write, so the other active
   *  devices reconnect once too. */
  rebuild(): void {
    this.generation++;
    this.closeClosers();
  }

  /** Shutdown: close every transport held by the current runners. */
  closeAll(): void {
    this.closeClosers();
  }

  /** Any existing group resolves, active or not: a connection test runs in the
   *  scope of a group that is not active yet. Whether a group is collected is
   *  decided by the active set, not here. */
  private resolveSpec(id: string): ActiveSpec | null {
    const grp = getDeviceGroups().find((g) => g.id === id);
    if (grp) {
      return {
        groupId: grp.id,
        name: grp.name,
        method: grp.method,
        dish: { host: grp.dishHost, port: grp.dishPort },
        router: { host: grp.routerHost, port: grp.routerPort },
        sshCfg: grp.method === 'ssh' ? groupToSshCfg(grp) : undefined,
        agentHost: grp.method === 'agent' ? grp.agentHost : undefined,
        agentPort: grp.method === 'agent' ? grp.agentPort : undefined,
        agentToken: grp.method === 'agent' ? grp.agentToken : undefined,
        agentUrl: grp.method === 'agent' ? grp.agentUrl : undefined,
        agentKey: grp.method === 'agent' ? grp.agentKey : undefined,
        agentPin: grp.method === 'agent' ? grp.agentPin : undefined,
      };
    }
    return null;
  }

  private buildRunners(spec: ActiveSpec): Runners {
    const entry: Runners = { dish: null, router: null, closers: [], error: null };
    if (spec.method === 'agent') return entry; // agent — no runner

    const targets = { dish: spec.dish, router: spec.router };
    try {
      if (spec.method === 'grpc') {
        // grpc dials the dish directly from the backend with native
        // @grpc/grpc-js, using the descriptor sets shipped in server/protos
        // (or the dish's reflection), so the default setup needs no grpcurl
        // binary. The backend must be able
        // to reach the dish's gRPC port — for a site behind a jump host, use
        // ssh (grpcurl run on that host). One runner serves dish + router (it
        // holds one channel per host:port, built lazily).
        const runner = new GrpcClientRunner(targets, { protoSource: appConfig.grpc.protoSource });
        entry.dish = runner;
        entry.router = runner;
        entry.closers.push(() => {
          try {
            runner.close();
          } catch {
            /* gone */
          }
        });
      } else {
        // ssh: two dedicated SshClients (dish polls 1s/30s; router is on-demand)
        // so a slow dish history fetch can't starve a router call — same split
        // as the old module singletons.
        const dishSsh = new SshClient(spec.sshCfg!);
        const routerSsh = new SshClient(spec.sshCfg!);
        entry.closers.push(() => {
          try {
            dishSsh.close();
          } catch {
            /* gone */
          }
        });
        entry.closers.push(() => {
          try {
            routerSsh.close();
          } catch {
            /* gone */
          }
        });
        entry.dish = new GrpcurlRunner(new SshCmdRunner(dishSsh), targets, appConfig.grpcurl);
        entry.router = new GrpcurlRunner(new SshCmdRunner(routerSsh), targets, appConfig.grpcurl);
      }
    } catch (e) {
      // A misconfigured group (e.g. ssh missing creds) must NOT crash the
      // server — surface the error so the collector logs it each poll (honest)
      // and the user can fix the group via the UI.
      entry.error = e as Error;
    }
    return entry;
  }

  private closeClosers(): void {
    for (const entry of this.runners.values()) {
      for (const c of entry.closers) {
        try {
          c();
        } catch {
          /* already gone */
        }
      }
      entry.closers = [];
    }
  }
}

export const deviceRegistry = new DeviceRegistry();
