// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import {
  getAgentToken,
  getRemoteLogin,
  hadAuthAccount,
  setAgentToken,
  setRemoteLogin,
} from '../db/dao.js';
import { gatherAgentTokenInfo, sealAgentToken } from './agent-token.js';
import { audit } from './remote-auth.js';

// Agent access = this server acting as a remote agent for another instance of
// the monitor. The operator enables agent mode in settings; a token is minted
// and shown (this computer only) for them to paste into the connecting server's
// agent group. The remote group is then associated BY NAME (the local agent
// group's `name` must match a group name on the agent) — see agent-providers.
//
// Who must present the token is decided per route by auth/access.ts: the
// 'read' and 'admin' routes take it (or a login session) from every caller
// except this computer while agent mode is on; with agent mode off the LAN
// needs none and callers from outside need a login session. The agent-access settings routes
// (read/rotate the token) are 'local', so nobody else — even with a valid
// token — can view or change the token itself.

/** Mint a fresh agent access token: the site's lat/lon and WAN IPv4/IPv6,
 *  AES-GCM sealed with a per-token nonce (see agent-token.ts). */
export async function generateAgentToken(): Promise<string> {
  return sealAgentToken(await gatherAgentTokenInfo());
}

/**
 * An install set up for remote login with the former administrator account
 * (0.11.0) keeps it, now with a token. The cloud relay stays as it was set.
 */
export function migrateRemoteLogin(): void {
  if (getRemoteLogin() !== null) return;
  const had = hadAuthAccount();
  if (had && !getAgentToken())
    setAgentToken(sealAgentToken({ lat: null, lon: null, ipv4: null, ipv6: null }));
  setRemoteLogin(had);
  if (had) audit('remote_on', null, null, { migrated: true });
}
