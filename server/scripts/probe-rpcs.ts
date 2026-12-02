// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Enumerate every RPC the dish exposes via reflection, to confirm there is no
// hidden satellite-direction / satellite-ID method beyond get_status/history.
import '../src/env.js';
import { appConfig } from '../src/config/index.js';
import { SshClient } from '../src/ssh/client.js';

const ssh = new SshClient(appConfig.ssh);
const hp = `${appConfig.grpcurl.host}:${appConfig.grpcurl.port}`;

void (async () => {
  // list services (host before subcommand)
  const r1 = await ssh.exec(`grpcurl -plaintext ${hp} list`, 20000);
  console.log('=== services ===\n' + r1.stdout);
  if (r1.stderr) console.log('err1:', r1.stderr.slice(0, 200));

  // describe the Request message type -> shows all fields (the RPC request oneofs)
  const r2 = await ssh.exec(`grpcurl -plaintext -msg-template ${hp} describe SpaceX.API.Device.Request`, 20000);
  console.log('\n=== Request message template ===\n' + r2.stdout.slice(0, 4000));
  if (r2.stderr) console.log('err2:', r2.stderr.slice(0, 300));

  ssh.close();
  process.exit(0);
})();
