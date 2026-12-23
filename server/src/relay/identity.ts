// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { paths, restrictToOwner } from '../paths.js';
import { getConfig, setConfig } from '../db/dao.js';
import { postToCloud } from '../collector/heartbeat.js';
import { getActiveDevice, deviceSecretFor } from '../heartbeat/payload.js';
import { eabMessage, registerMessage } from './frames.js';
import type { ExternalAccountBinding } from './acme-protocol.js';

/**
 * The site's identity on the relay (remote-access design §6.3): an Ed25519 key
 * pair whose private half never leaves this computer, and the alias the cloud
 * server gave it.
 *
 * Registering proves to the cloud server that this install holds the device
 * secret of a dish it knows (sent once, inside the sealed envelope the
 * heartbeat uses); after that the tunnel logs in with a signature only, so the
 * cloud server keeps nothing it could use to pose as this site.
 */

export const RELAY_DIR = join(paths.root, 'relay');
export const IDENTITY_FILE = join(RELAY_DIR, 'identity.key');
const REGISTER_PATH = '/api/v1/relay/register';
const EAB_PATH = '/api/v1/relay/acme-eab';

export interface Identity {
  privateKey: crypto.KeyObject;
  /** Raw 32-byte public key, base64url: how the cloud server knows us. */
  publicKey: string;
}

let cached: { file: string; id: Identity } | null = null;

function rawPublicKey(key: crypto.KeyObject): string {
  const der = crypto.createPublicKey(key).export({ type: 'spki', format: 'der' });
  // An Ed25519 SubjectPublicKeyInfo is a fixed 12-byte prefix and the key.
  return der.subarray(der.length - 32).toString('base64url');
}

/** The identity key, created on first use (0600, folder 0700). */
export function identity(file: string = IDENTITY_FILE): Identity {
  if (cached?.file === file) return cached.id;
  let pem: string | null = null;
  try {
    pem = readFileSync(file, 'utf8');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') throw e;
  }
  let privateKey: crypto.KeyObject;
  if (pem) {
    privateKey = crypto.createPrivateKey(pem);
    if (privateKey.asymmetricKeyType !== 'ed25519')
      throw new Error(`${file} is not an Ed25519 key`);
  } else {
    privateKey = crypto.generateKeyPairSync('ed25519').privateKey;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    restrictToOwner(dirname(file), 0o700);
    writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
      mode: 0o600,
      flag: 'wx',
    });
  }
  restrictToOwner(file, 0o600);
  const id = { privateKey, publicKey: rawPublicKey(privateKey) };
  cached = { file, id };
  return id;
}

export function sign(id: Identity, message: Buffer): string {
  return crypto.sign(null, message, id.privateKey).toString('base64url');
}

/** Forget the loaded key (tests). */
export function resetIdentityCache(): void {
  cached = null;
}

export interface Registration {
  alias: string;
  hostname: string;
  /** The identity key this alias belongs to. */
  publicKey: string;
  ts: number;
}

/** The registration saved in app_config, when it belongs to the current key. */
export function savedRegistration(publicKey?: string): Registration | null {
  try {
    const r = JSON.parse(getConfig('relay_registration') || 'null') as Registration | null;
    if (!r || typeof r.alias !== 'string' || typeof r.hostname !== 'string') return null;
    if (publicKey && r.publicKey !== publicKey) return null;
    return r;
  } catch {
    return null;
  }
}

export type RegisterError =
  | 'relay.notOpen'
  | 'relay.noDevice'
  | 'relay.registerFailed'
  | 'relay.registerRefused'
  | 'relay.rateLimited';

const ALIAS_RE = /^[a-z2-7]{16}$/;
const HOST_RE = /^[a-z0-9.-]{4,253}$/;

/**
 * Register with the cloud server (or confirm the registration): returns the
 * alias. `rotate` asks for a new alias; the old one stops working.
 */
export async function register(
  rotate = false,
): Promise<{ ok: true; reg: Registration } | { ok: false; error: RegisterError; detail?: string }> {
  const device = getActiveDevice();
  if (!device?.code) return { ok: false, error: 'relay.noDevice' };
  const id = identity();
  const timestamp = Math.floor(Date.now() / 1000);
  const body = {
    device_code: device.code,
    device_secret: deviceSecretFor(device.code),
    timestamp,
    identity_pubkey: id.publicKey,
    sig: sign(id, registerMessage(device.code, timestamp, id.publicKey)),
    rotate,
  };
  const r = await postToCloud(REGISTER_PATH, body);
  if (!r.ok) {
    const error: RegisterError =
      r.status === 404
        ? 'relay.notOpen' // the cloud server does not offer the relay
        : r.status === 429
          ? 'relay.rateLimited'
          : r.status === 401 || r.status === 403 || r.status === 409
            ? 'relay.registerRefused'
            : 'relay.registerFailed';
    return { ok: false, error, detail: r.error ?? undefined };
  }
  const alias = String(r.json?.alias ?? '');
  const hostname = String(r.json?.hostname ?? '').toLowerCase();
  if (!ALIAS_RE.test(alias) || !HOST_RE.test(hostname) || !hostname.startsWith(`${alias}.`)) {
    return { ok: false, error: 'relay.registerFailed', detail: 'unexpected reply' };
  }
  const reg: Registration = { alias, hostname, publicKey: id.publicKey, ts: Date.now() };
  setConfig('relay_registration', JSON.stringify(reg));
  return { ok: true, reg };
}

/**
 * One-time ZeroSSL account credentials, from the cloud server (design
 * §6.1.1). ZeroSSL needs an external account binding, and asking for one in
 * our own name would mean handing the user's e-mail address to a third party.
 * So the cloud server asks with its own ZeroSSL key, for registered sites only.
 */
export async function requestEab(): Promise<ExternalAccountBinding> {
  const id = identity();
  const timestamp = Math.floor(Date.now() / 1000);
  const r = await postToCloud(EAB_PATH, {
    identity_pubkey: id.publicKey,
    timestamp,
    sig: sign(id, eabMessage(timestamp, id.publicKey)),
  });
  const kid = r.json?.eab_kid;
  const hmacKey = r.json?.eab_hmac_key;
  if (!r.ok || typeof kid !== 'string' || typeof hmacKey !== 'string' || !kid || !hmacKey) {
    throw new Error(`ZeroSSL credentials from the cloud server: ${r.error ?? 'unexpected reply'}`);
  }
  return { kid, hmacKey };
}
