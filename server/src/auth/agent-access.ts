// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import {
  getAgentToken,
  getConfig,
  getRemoteLogin,
  hadAuthAccount,
  setAgentToken,
  setRemoteLogin,
} from '../db/dao.js';
import { gatherAgentTokenInfo, sealAgentToken } from './agent-token.js';
import { audit } from './remote-auth.js';

// The API token of this server: browsers sign in with it, other DishyWarden
// servers pair with it or send it as x-agent-token (the agent method; the
// remote group is then associated BY NAME, see agent-providers). Everyone but
// this computer needs it (auth/access.ts), and remote login has to be on. It is shown
// and replaced on this computer only ('local' routes): nobody else, even with a
// valid token, can view or change it.

/** Mint a fresh agent access token: the site's lat/lon and WAN IPv4/IPv6,
 *  AES-GCM sealed with a per-token nonce (see agent-token.ts). */
export async function generateAgentToken(): Promise<string> {
  return sealAgentToken(await gatherAgentTokenInfo());
}

/**
 * At start: see that there is a token, and once, set the switch for an install
 * from before it. On where signing in with a credential was set up already: the
 * administrator account of 0.11.0, or the former agent mode. Off elsewhere. The
 * cloud relay stays as it was set.
 */
export function prepareRemoteLogin(): void {
  if (!getAgentToken())
    setAgentToken(sealAgentToken({ lat: null, lon: null, ipv4: null, ipv6: null }));
  if (getRemoteLogin() !== null) return;
  const on = hadAuthAccount() || getConfig('agent_mode') === 'true';
  setRemoteLogin(on);
  if (on) audit('remote_on', null, null, { migrated: true });
}
