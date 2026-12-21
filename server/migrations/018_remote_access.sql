-- Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
-- SPDX-License-Identifier: LGPL-3.0-or-later

-- Remote access: one administrator account with a Google Authenticator (TOTP)
-- second factor, browser sessions, client API keys and an audit log.
-- Design: docs/superpowers/plans/2026-12-18-remote-access.md (§5, §8, §9).
--
-- Secrets never stored in clear: the password and recovery codes are scrypt
-- hashes, the TOTP secret is AES-256-GCM sealed with the key in secret.key
-- (not in this database), and sessions and API keys are stored as the SHA-256
-- of the value the client holds.

-- The single administrator (id is always 1).
CREATE TABLE IF NOT EXISTS auth_user (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  username TEXT NOT NULL,
  pw_hash TEXT NOT NULL,              -- scrypt$N$r$p$salt$hash
  totp_secret_enc TEXT,               -- NULL until an authenticator is bound
  totp_last_step INTEGER,             -- last accepted time step (replay guard)
  failed_count INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER,               -- remote logins refused until this time
  lock_count INTEGER NOT NULL DEFAULT 0, -- lockouts so far; each one doubles
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- One-time recovery codes, issued with each authenticator binding.
CREATE TABLE IF NOT EXISTS auth_recovery_code (
  id INTEGER PRIMARY KEY,
  code_hash TEXT NOT NULL,
  used_at INTEGER
);

-- Browser sessions (cookie dw_session).
CREATE TABLE IF NOT EXISTS auth_session (
  id_hash TEXT PRIMARY KEY,           -- sha256 of the session id
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,        -- absolute limit (12 h, 7 d remembered)
  step_up_at INTEGER,                 -- last TOTP check
  ip TEXT,
  user_agent TEXT,
  remember INTEGER NOT NULL DEFAULT 0
);

-- Client API keys (phase 4: pairing a local client).
CREATE TABLE IF NOT EXISTS auth_api_key (
  key_id TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  scopes TEXT NOT NULL,               -- JSON array: ["read"] or ["read","admin"]
  step_up_at INTEGER,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  last_used_at INTEGER,
  last_used_ip TEXT,
  revoked_at INTEGER
);

-- Who signed in, from where, and what they did. Kept 90 days.
CREATE TABLE IF NOT EXISTS auth_log (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  event TEXT NOT NULL,
  zone TEXT,
  ip TEXT,
  user_agent TEXT,
  subject TEXT,                       -- username or key id
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_auth_log_ts ON auth_log(ts);
