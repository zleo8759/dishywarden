// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import '../src/env.js';
import { appConfig } from '../src/config/index.js';
import { SshClient } from '../src/ssh/client.js';

const ssh = new SshClient(appConfig.ssh);
const hp = `${appConfig.grpcurl.host}:${appConfig.grpcurl.port}`;
const SVC = 'SpaceX.API.Device.Device/Handle';

void (async () => {
  for (const t of [
    'SpaceX.API.Device.AuthenticateRequest',
    'SpaceX.API.Device.AuthenticateResponse',
    'SpaceX.API.Device.SignedData',
  ]) {
    const r = await ssh.exec(`grpcurl -plaintext -msg-template ${hp} describe ${t}`, 15000);
    console.log(`\n=== ${t} ===`);
    console.log((r.stdout || r.stderr).slice(0, 900));
  }
  // try authenticate with empty body -> see if it issues a challenge / what it wants
  const a = await ssh.exec(`grpcurl -plaintext -format json -d '{"authenticate":{}}' ${hp} ${SVC}`, 15000);
  console.log('\n=== authenticate {} ===');
  console.log('exit', a.exitCode, 'err', a.stderr.slice(0, 250), 'out', a.stdout.slice(0, 300));
  ssh.close();
  process.exit(0);
})();
