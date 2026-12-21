// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import crypto from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { deleteConfig, getConfig } from '../db/dao.js';
import { paths, restrictToOwner } from '../paths.js';

/**
 * The master key for secrets this server keeps in its database (today the
 * agent token seal; the TOTP secrets of the remote-access login next).
 *
 * It lives in ~/.config/sl-monitor/secret.key (0600), not in the database, so
 * someone holding only a copy of sl_monitor.db cannot open what it protects.
 * Earlier versions kept the agent token key in app_config `agent_token_key`;
 * the first start of this version moves that key into the file (so tokens
 * already handed out still decode) and deletes it from the database.
 */

const LEGACY_CONFIG_KEY = 'agent_token_key';
const HEX64 = /^[0-9a-f]{64}$/;

export interface SecretKeyStore {
  file: string;
  /** The key an earlier version stored in the database, if any. */
  legacy: () => string | null;
  dropLegacy: () => void;
}

const defaultStore: SecretKeyStore = {
  file: paths.secretKey,
  legacy: () => getConfig(LEGACY_CONFIG_KEY),
  dropLegacy: () => deleteConfig(LEGACY_CONFIG_KEY),
};

function readKeyFile(file: string): Buffer | null {
  let text: string;
  try {
    text = readFileSync(file, 'utf8').trim().toLowerCase();
  } catch (e) {
    // Not there (ENOTDIR: a path component is a file, so it cannot be there either).
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw e;
  }
  if (!HEX64.test(text)) throw new Error(`${file} is not a 32-byte hex key`);
  return Buffer.from(text, 'hex');
}

/**
 * Read the key, creating the file on first use. A legacy database key becomes
 * the file's key and is then removed from the database. If the file cannot be
 * written, a legacy key keeps being used from the database (nothing breaks,
 * the move is retried next start); without one, the error is thrown — a key
 * that only lived in memory would make everything sealed with it unreadable
 * after a restart.
 */
export function loadSecretKey(store: SecretKeyStore = defaultStore): Buffer {
  const existing = readKeyFile(store.file);
  if (existing) {
    // A crash between writing the file and dropping the legacy key, or an
    // older version started in between, leaves a copy behind: drop it now.
    if (store.legacy() != null) store.dropLegacy();
    return existing;
  }
  const legacyHex = (store.legacy() ?? '').trim().toLowerCase();
  const key = HEX64.test(legacyHex) ? Buffer.from(legacyHex, 'hex') : crypto.randomBytes(32);
  try {
    // The config folder normally exists by now (ensureUserDirs at boot), but
    // not for a caller that runs before it, such as a test.
    mkdirSync(dirname(store.file), { recursive: true, mode: 0o700 });
    writeFileSync(store.file, key.toString('hex') + '\n', { mode: 0o600, flag: 'wx' });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
      const raced = readKeyFile(store.file);
      if (raced) return raced;
    }
    if (HEX64.test(legacyHex)) {
      console.warn(`[secret-key] could not write ${store.file}: ${(e as Error).message}`);
      return key;
    }
    throw e;
  }
  restrictToOwner(store.file, 0o600);
  if (store.legacy() != null) store.dropLegacy();
  return key;
}

let cached: Buffer | null = null;

/** The master key of this installation (cached after the first read). */
export function secretKey(): Buffer {
  if (!cached) cached = loadSecretKey();
  return cached;
}
