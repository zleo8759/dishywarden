// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * ping output parsing for Linux, macOS and Windows.
 *
 *   Linux:   rtt min/avg/max/mdev = 1.2/2.3/3.4/0.5 ms
 *            3 packets transmitted, 3 received, 0% packet loss, time 2ms
 *   macOS:   round-trip min/avg/max/stddev = 1.2/2.3/3.4/0.5 ms
 *            3 packets transmitted, 3 packets received, 0.0% packet loss
 *   Windows: Minimum = 0ms, Maximum = 2ms, Average = 1ms
 *            Packets: Sent = 3, Received = 3, Lost = 0 (0% loss)
 *
 * Windows output is localized, and on a Chinese system it is GBK that Node
 * decodes as mojibake. So the patterns anchor on ASCII structure only (`=`,
 * `ms`, `(`, `%`, digits) and match no word in any language.
 *
 * Adapted from DishyWarden (MIT), src/core/pingParse.ts.
 */

export interface PingStats {
  /** Average round-trip time in ms; null when it cannot be read. */
  rttMs: number | null;
  /** Packet loss 0..1; null when it cannot be read. */
  lossRatio: number | null;
}

export function parsePingRtt(output: string): number | null {
  // Unix: four slash-separated numbers after `=`, the second is the average.
  const unix = output.match(/=\s*[\d.]+\/([\d.]+)\/[\d.]+\/[\d.]+\s*ms/);
  if (unix) return parseFloat(unix[1]);
  // Windows: the summary line comes last, and its last `= Nms` is the average.
  // `<1ms` (how Windows prints sub-millisecond replies) counts as 1.
  const all = [...output.matchAll(/=\s*<?(\d+)\s*ms/g)];
  if (all.length === 0) return null;
  return parseInt(all[all.length - 1][1], 10);
}

export function parsePingLoss(output: string): number | null {
  const unix = output.match(/([\d.]+)%\s*packet loss/);
  if (unix) return parseFloat(unix[1]) / 100;
  const win = output.match(/\((\d+)%/);
  if (win) return parseInt(win[1], 10) / 100;
  return null;
}

export function parsePingStats(output: string): PingStats {
  return { rttMs: parsePingRtt(output), lossRatio: parsePingLoss(output) };
}

/** argv for one ping run. `-W` is seconds on Linux but milliseconds on macOS;
 *  Windows uses `-n` / `-w` (ms). The target is appended last, as its own
 *  argument — never interpolated into a command string. */
export function pingArgs(
  target: string,
  count: number,
  timeoutSec: number,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (platform === 'win32') return ['-n', String(count), '-w', String(timeoutSec * 1000), target];
  if (platform === 'darwin') return ['-c', String(count), '-W', String(timeoutSec * 1000), target];
  return ['-c', String(count), '-W', String(timeoutSec), target];
}
