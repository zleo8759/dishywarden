// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';
import { getConfig, setConfig } from '../db/dao.js';
import { routerStatusProvider } from '../grpc/providers.js';

// Agent access token = an AES-256-GCM sealed blob of the terminal's site
// (lat/lon) and WAN addresses (IPv4/IPv6), base64url-encoded behind a version
// prefix. A random per-token nonce makes every token unique even for identical
// inputs. The key is a random 32-byte secret minted once and kept in app_config;
// without it the token reveals nothing, and GCM's auth tag makes any tampering
// fail to decrypt. The token is stored once and compared verbatim by
// requireAgentToken, so a later IP change never invalidates a deployed token —
// only an explicit regenerate re-seals it.

const PREFIX = 'sl1.';
const KEY_CONFIG = 'agent_token_key';

/** What gets sealed into the token. Unknown values are null, never guessed. */
export interface AgentTokenInfo {
  lat: number | null;
  lon: number | null;
  ipv4: string | null;
  ipv6: string | null;
}

/** Decoded token payload: the sealed info plus its nonce and mint time. */
export interface AgentTokenPayload extends AgentTokenInfo {
  nonce: string;
  ts: number;
}

function getKey(): Buffer {
  let hex = getConfig(KEY_CONFIG);
  if (!hex || hex.length !== 64) {
    hex = crypto.randomBytes(32).toString('hex');
    setConfig(KEY_CONFIG, hex);
  }
  return Buffer.from(hex, 'hex');
}

/** Seal site + address info into a unique, tamper-evident token string. */
export function sealAgentToken(info: AgentTokenInfo): string {
  const payload: AgentTokenPayload = {
    ...info,
    nonce: crypto.randomBytes(8).toString('hex'),
    ts: Date.now(),
  };
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + Buffer.concat([iv, tag, ct]).toString('base64url');
}

/** Reverse of sealAgentToken. Returns null for a malformed, foreign-key or
 *  tampered token (GCM auth-tag failure). */
export function openAgentToken(token: string): AgentTokenPayload | null {
  if (!token.startsWith(PREFIX)) return null;
  try {
    const raw = Buffer.from(token.slice(PREFIX.length), 'base64url');
    if (raw.length < 12 + 16 + 1) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', getKey(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const pt = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
    return JSON.parse(pt.toString('utf8')) as AgentTokenPayload;
  } catch {
    return null;
  }
}

function numOrNull(v: string | null): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** First usable string out of a value that may be a string, an array of
 *  strings, or an array of objects carrying an address-like field. */
function firstAddr(v: unknown): string | null {
  const items = Array.isArray(v) ? v : [v];
  for (const it of items) {
    if (typeof it === 'string' && it.trim()) return it.trim();
    if (it && typeof it === 'object') {
      const o = it as Record<string, unknown>;
      for (const k of ['address', 'ip', 'addr']) {
        const s = o[k];
        if (typeof s === 'string' && s.trim()) return s.trim();
      }
    }
  }
  return null;
}

/** Collect the observer position (app_config) and the router's WAN addresses
 *  (wifiGetStatus). The router link is flaky, so a failed fetch just leaves the
 *  address fields null rather than blocking token generation. */
export async function gatherAgentTokenInfo(): Promise<AgentTokenInfo> {
  const info: AgentTokenInfo = {
    lat: numOrNull(getConfig('observer_lat')),
    lon: numOrNull(getConfig('observer_lon')),
    ipv4: null,
    ipv6: null,
  };
  try {
    const r = (await routerStatusProvider()) as
      { wifiGetStatus?: Record<string, unknown> } | undefined;
    const w = r?.wifiGetStatus;
    if (w) {
      info.ipv4 = firstAddr(w.publicIpv4 ?? w.ipv4WanAddresses ?? w.ipv4WanAddress);
      info.ipv6 = firstAddr(w.ipv6WanAddresses ?? w.ipv6WanAddress);
    }
  } catch {
    /* router unreachable — mint with what we have */
  }
  return info;
}
