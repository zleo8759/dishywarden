// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';
import os from 'node:os';
import type { FastifyInstance } from 'fastify';
import {
  AgentReplyError,
  agentRequest,
  type AgentSpec,
  type RemoteGroup,
} from '../grpc/agent-providers.js';
import {
  PinMismatchError,
  normalizeSiteUrl,
  probeCertificate,
  type ProbedCert,
} from '../grpc/agent-transport.js';
import { unseal } from '../auth/seal.js';
import type { DeviceGroup } from '../db/schema.js';

/**
 * Pairing this server with a site through the cloud relay (remote-access
 * design §5.4 steps 1–3, §11, "Add a remote site"), as the device group form does it:
 *
 * 1. `POST /api/agent/remote/probe { url }` — connect, check the certificate
 *    against the public CAs, and show its key fingerprint for the person to
 *    compare with the one on the site's settings page.
 * 2. `POST /api/agent/remote/pair { url, pin, username, password, code, … }` —
 *    over HTTPS pinned to that fingerprint, call the site's
 *    POST /api/remote/pair; list the site's device groups with the new key.
 *    The key stays here, in memory, under a pairing id; the browser never sees
 *    it.
 * 3. Saving the device group with `agentPairing: <id>` stores the key (sealed
 *    with secret.key) and the fingerprint in the group (api/routes.ts).
 *
 * All `admin`: they change what this server connects to.
 */

export interface Pairing {
  url: string;
  pin: string;
  token: string;
  keyId: string;
  scopes: ('read' | 'admin')[];
  expiresAt: number | null;
  createdAt: number;
}

const PAIRING_TTL_MS = 15 * 60_000;
const pairings = new Map<string, Pairing>();

/** The pairing behind an id, once: saving the group takes it. */
export function takePairing(id: unknown): Pairing | null {
  if (typeof id !== 'string') return null;
  const p = pairings.get(id);
  pairings.delete(id);
  return p && Date.now() - p.createdAt < PAIRING_TTL_MS ? p : null;
}

/** The relay spec of a stored group (its key unsealed), or null when it is not paired. */
export function storedRelaySpec(g: DeviceGroup | undefined): AgentSpec | null {
  if (!g?.agentUrl || !g.agentKey) return null;
  const key = unseal(g.agentKey);
  return key ? { name: g.name, url: g.agentUrl, key, pin: g.agentPin } : null;
}

/** Give a key back to the site, best effort (a deleted or re-paired group). */
export async function unpairQuietly(spec: AgentSpec): Promise<void> {
  if (!spec.url || !spec.key) return;
  try {
    await agentRequest(spec, 'POST', '/api/remote/unpair', {});
    console.log(`[agent] gave the key back to ${new URL(spec.url).host}`);
  } catch (e) {
    console.warn(
      `[agent] could not revoke the key on ${spec.url} (revoke it on the site): ${(e as Error).message}`,
    );
  }
}

function sweep(): void {
  const now = Date.now();
  for (const [id, p] of pairings) {
    if (now - p.createdAt < PAIRING_TTL_MS) continue;
    pairings.delete(id);
    // Never saved: the key would sit unused on the site.
    void unpairQuietly({ name: '', url: p.url, pin: p.pin, key: p.token });
  }
}

/** The reply for a failed step: the site's own error key when it gave one. */
export function failure(e: unknown) {
  if (e instanceof PinMismatchError)
    return { data: null, error: 'pair.pinChanged', errorParams: { actual: e.actual } };
  if (e instanceof AgentReplyError) return { data: null, error: e.key };
  return { data: null, error: 'pair.unreachable', errorParams: { reason: (e as Error).message } };
}

export function registerAgentPairRoutes(app: FastifyInstance): void {
  app.post('/api/agent/remote/probe', { config: { access: 'admin' } }, async (req) => {
    const url = normalizeSiteUrl((req.body as { url?: unknown } | undefined)?.url);
    if (!url) return { data: null, error: 'pair.badUrl' };
    let cert: ProbedCert;
    try {
      cert = await probeCertificate(new URL(url));
    } catch (e) {
      return failure(e);
    }
    const spec: AgentSpec = { name: '', url, pin: cert.spki };
    try {
      const version = await agentRequest<{ version: string }>(spec, 'GET', '/api/version');
      const state = await agentRequest<{ enrolled: boolean; zone: string }>(
        spec,
        'GET',
        '/api/auth/state',
      );
      return {
        data: {
          url,
          host: new URL(url).host,
          cert,
          version: version.version,
          enrolled: !!state.enrolled,
        },
      };
    } catch (e) {
      return failure(e);
    }
  });

  app.post('/api/agent/remote/pair', { config: { access: 'admin' } }, async (req) => {
    sweep();
    const b = (req.body ?? {}) as Record<string, unknown>;
    const url = normalizeSiteUrl(b.url);
    if (!url) return { data: null, error: 'pair.badUrl' };
    if (typeof b.pin !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(b.pin))
      return { data: null, error: 'pair.badPin' };
    const spec: AgentSpec = { name: '', url, pin: b.pin };
    const clientName =
      typeof b.clientName === 'string' && b.clientName.trim()
        ? b.clientName.trim().slice(0, 64)
        : os.hostname().slice(0, 64) || 'DishyWarden';
    let key: { keyId: string; token: string; scopes: Pairing['scopes']; expiresAt: number | null };
    try {
      key = await agentRequest(spec, 'POST', '/api/remote/pair', {
        username: b.username,
        password: b.password,
        code: b.code,
        clientName,
        scopes: b.allowAdmin === false ? ['read'] : ['read', 'admin'],
        noExpiry: b.noExpiry === true,
      });
    } catch (e) {
      return failure(e);
    }
    const paired: AgentSpec = { ...spec, key: key.token };
    let groups: (RemoteGroup & { active: boolean })[] = [];
    try {
      const d = await agentRequest<{ groups: RemoteGroup[]; activeIds?: string[] }>(
        paired,
        'GET',
        '/api/devices',
      );
      const active = new Set(d.activeIds ?? []);
      groups = (d.groups ?? []).map((g) => ({
        id: g.id,
        name: g.name,
        method: g.method,
        active: active.has(g.id),
      }));
    } catch (e) {
      void unpairQuietly(paired);
      return failure(e);
    }
    const id = crypto.randomBytes(16).toString('hex');
    pairings.set(id, { url, pin: b.pin, ...key, createdAt: Date.now() });
    return {
      data: {
        pairingId: id,
        keyId: key.keyId,
        scopes: key.scopes,
        expiresAt: key.expiresAt,
        clientName,
        groups,
      },
    };
  });
}
