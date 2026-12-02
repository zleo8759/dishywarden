// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import type { ExecResult, SshClient } from '../ssh/client.js';

/**
 * The transport seam for every grpcurl call. A CmdRunner executes a command
 * expressed as an argv array (NOT a shell string) and collects stdout/stderr/
 * exitCode, so GrpcurlRunner builds its arguments without knowing how they
 * will be quoted.
 *
 * One implementation: SshCmdRunner runs grpcurl on a remote jump host over a
 * persistent SSH connection (the ssh method). The grpc method does not run
 * grpcurl at all — it dials the dish with native grpc-js (grpc-client.ts).
 */
export interface CmdRunner {
  exec(args: string[], timeoutMs?: number): Promise<ExecResult>;
  close?(): void;
}

/**
 * Run a command on a remote SSH jump host. Joins the argv array into one
 * POSIX-shell command string (each arg single-quoted) and delegates to the
 * persistent SshClient — the remote shell re-splits it back into the same
 * argv. SshClient owns the connection (reconnect-on-drop); this adapter only
 * bridges the CmdRunner interface so GrpcurlRunner stays transport-agnostic.
 */
export class SshCmdRunner implements CmdRunner {
  constructor(private readonly ssh: SshClient) {}
  async exec(args: string[], timeoutMs = 8000): Promise<ExecResult> {
    return this.ssh.exec(args.map(posixShellQuote).join(' '), timeoutMs);
  }
  close(): void {
    this.ssh.close();
  }
}

/** Wrap a string in POSIX single quotes, escaping embedded single quotes as
 *  '\''. Safe for arbitrary JSON (JSON.stringify emits only double-quoted
 *  strings; the only risk is a single quote inside a value, handled here). */
export function posixShellQuote(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'";
}
