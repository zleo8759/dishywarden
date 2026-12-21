// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { homedir } from 'node:os';
import { join } from 'node:path';
import { chmodSync, mkdirSync } from 'node:fs';

/**
 * Per-user app directory: ~/.config/sl-monitor (Windows:
 * C:\Users\<user>\.config\sl-monitor). All writable runtime files live here so
 * the server starts identically regardless of the process cwd — the .env-style
 * config, the SQLite DB + WAL, the TLE cache, and the redirected log all land
 * under this one tree. Read-only shipped assets (migration SQL, the TLE
 * snapshot, web/) stay in the package and are resolved file-relative.
 *
 * Deliberately reads NO env vars (no XDG/AppData branch, no override): the
 * user explicitly chose `.config/sl-monitor`, and reading env here would create
 * a load-order cycle with the dotenv side-effect module (env.ts) that has to
 * run before config/index.ts.
 */
const ROOT = join(homedir(), '.config', 'sl-monitor');

export const paths = {
  root: ROOT,
  dataDir: join(ROOT, 'data'),
  logsDir: join(ROOT, 'logs'),
  /** dotenv config (was server/.env). Absent at first boot ⇒ app runs on
   *  built-in defaults (config/index.ts). */
  envFile: join(ROOT, 'config.env'),
  dbFile: join(ROOT, 'data', 'sl_monitor.db'),
  tleCache: join(ROOT, 'data', 'tle_cache.txt'),
  /** 32-byte master key for secrets stored in the database (auth/secret-key.ts).
   *  Kept out of the database so a copy of the .db alone does not open them. */
  secretKey: join(ROOT, 'secret.key'),
} as const;

/**
 * Create the writable subdirs at boot. Idempotent and non-fatal: the DB opener
 * also mkdirs its own parent, and a missing logs dir just means stdout stays on
 * the console — the server must still boot.
 *
 * The tree holds credentials (SSH passwords and keys, SMTP passwords, webhook
 * secrets and tokens, in the database and config.env), so it is the owner's
 * alone: 0700, also for a directory an earlier version created with the
 * default mode. No effect on Windows, where the profile folder's ACL already
 * keeps other users out.
 */
export function ensureUserDirs(): void {
  for (const d of [paths.root, paths.dataDir, paths.logsDir]) {
    try {
      mkdirSync(d, { recursive: true, mode: 0o700 });
    } catch {
      // permissions issue etc. — surfaces later where the file is actually used
    }
    restrictToOwner(d, 0o700);
  }
  restrictToOwner(paths.envFile, 0o600);
}

/** chmod, where that means something; never fatal (not the owner, read-only
 *  file system, file absent). */
export function restrictToOwner(file: string, mode: number): void {
  if (process.platform === 'win32') return;
  try {
    chmodSync(file, mode);
  } catch {
    /* best effort */
  }
}
