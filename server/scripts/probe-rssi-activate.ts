// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import '../src/env.js';
import { appConfig } from '../src/config/index.js';
import { SshClient } from '../src/ssh/client.js';

const ssh = new SshClient(appConfig.ssh);
const hp = `${appConfig.grpcurl.host}:${appConfig.grpcurl.port}`;
const SVC = 'SpaceX.API.Device.Device/Handle';

void (async () => {
  for (const ch of [0, 1]) {
    const r = await ssh.exec(
      `grpcurl -plaintext -format json -d '{"dish_activate_rssi_scan":{"scanQuery":{"channel":${ch}}}}' ${hp} ${SVC}`,
      15000
    );
    console.log(`activate channel=${ch}: exit=${r.exitCode} err=${r.stderr.slice(0, 160)} out=${r.stdout.slice(0, 200)}`);
  }
  ssh.close();
  process.exit(0);
})();
