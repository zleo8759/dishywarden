// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Is the public internet reachable from this server?
 *
 * Answered by opening a TCP connection to well-known anycast resolvers on 443.
 * TCP rather than ICMP because it needs no privileges and no `ping` binary, and
 * it tests what a notification actually needs: an outbound connection. One
 * success is enough — the targets are tried together and the first to connect
 * wins — so a single blocked or down target does not read as "offline".
 *
 * Only used while notifications are waiting in the offline queue (or right
 * after a send failed), so an idle server makes no probe connections at all.
 */
import net from 'node:net';

export interface ProbeTarget {
  host: string;
  port: number;
}

export const DEFAULT_PROBE_TARGETS: ProbeTarget[] = [
  { host: '1.1.1.1', port: 443 },
  { host: '8.8.8.8', port: 443 },
  { host: '9.9.9.9', port: 443 },
];

function canConnect(target: ProbeTarget, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: target.host, port: target.port });
    const done = (ok: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

/** True as soon as any target accepts a connection; false once all have failed. */
export async function probeInternet(
  targets: ProbeTarget[] = DEFAULT_PROBE_TARGETS,
  timeoutMs = 3000,
): Promise<boolean> {
  if (targets.length === 0) return false;
  return new Promise((resolve) => {
    let pending = targets.length;
    for (const t of targets) {
      void canConnect(t, timeoutMs).then((ok) => {
        if (ok) resolve(true);
        else if (--pending === 0) resolve(false);
      });
    }
  });
}
