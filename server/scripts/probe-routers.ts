// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Dump the connectedRouters array entry + downstreamRouters map shape so the
// router-data parser + table can be designed concretely.
import '../src/env.js';
import { appConfig } from '../src/config/index.js';
import { SshClient } from '../src/ssh/client.js';

const ssh = new SshClient(appConfig.ssh);
const hp = `${appConfig.grpcurl.host}:${appConfig.grpcurl.port}`;
const SVC = 'SpaceX.API.Device.Device/Handle';

void (async () => {
  const r = await ssh.exec(`grpcurl -plaintext -format json -d '{"get_status":{}}' ${hp} ${SVC}`, 15000);
  const j = JSON.parse(r.stdout);
  const dish = j.dishGetStatus ?? j;
  console.log('connectedRouters:', JSON.stringify(dish.connectedRouters, null, 1));
  console.log('downstreamRouters:', JSON.stringify(dish.downstreamRouters, null, 1));
  // also any other router-ish keys
  console.log('router-ish keys:', Object.keys(dish).filter((k) => /router|mesh|node|wifi|client/i.test(k)));
  ssh.close();
  process.exit(0);
})();
