// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { Client, type ConnectConfig, type ClientChannel } from 'ssh2';
import { readFileSync } from 'node:fs';
import type { AppConfig } from '../config/index.js';
import type { VerifyCallback } from 'ssh2';

/**
 * One plaintext known_hosts entry: which hostnames it covers and the base64
 * public-key blob it pins. Hashed (|1|...) entries are skipped — we cannot
 * match them by name without re-hmac'ing the host, which is out of scope for
 * a trusted LAN jump host.
 */
interface KnownHostEntry {
  hosts: string[];
  keyB64: string;
}

/** Result of one remote command execution. */
export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

/**
 * Persistent ssh2 wrapper. One connection is lazily established on the first
 * exec and reused across polls; if the socket drops (error/close/end) the
 * client is torn down and the next exec reconnects automatically. This keeps
 * the 1Hz poll loop resilient to transient SSH failures without reconnect
 * storms.
 */
export class SshClient {
  private client: Client | null = null;
  private knownHosts: KnownHostEntry[] = [];
  private readonly cfg: AppConfig['ssh'];

  constructor(cfg: AppConfig['ssh']) {
    this.cfg = cfg;
    if (!cfg.host || !cfg.user) {
      throw new Error('[ssh] SSH_HOST and SSH_USER must be set when DISH_SOURCE=ssh');
    }
    // Either a password or a private key (certificate) is required. Both may be
    // set; ssh2 tries them in its default auth order.
    if (!cfg.password && !cfg.privateKey) {
      throw new Error(
        '[ssh] no SSH auth method configured — set SSH_PASSWORD or SSH_PRIVATE_KEY_PATH ' +
          '(with optional SSH_PASSPHRASE) when DISH_SOURCE=ssh',
      );
    }
    if (cfg.strictHostKey === 'accept' && cfg.knownHostsPath) {
      this.knownHosts = parseKnownHosts(cfg.knownHostsPath, cfg.host);
      if (this.knownHosts.length === 0) {
        console.warn(
          `[ssh] no plaintext known_hosts entries for ${cfg.host} in ${cfg.knownHostsPath}; ` +
            'accept mode will refuse the connection',
        );
      }
    }
    if (cfg.strictHostKey === 'skip') {
      console.warn(
        `[ssh] host-key verification disabled (SSH_STRICT_HOST_KEY=skip) — ` +
          'MITM is possible. Use accept + SSH_KNOWN_HOSTS for trusted hosts.',
      );
    }
  }

  /** Connect if needed and return a ready Client. Reconnects after a drop. */
  private async ensureConnected(): Promise<Client> {
    if (this.client) return this.client;
    this.teardown();

    const client = new Client();
    this.client = client;

    // Persistent lifecycle handlers MUST attach BEFORE connect() so they catch
    // errors at every phase: during handshake, after ready, and — critically —
    // on a socket that dies AFTER teardown() has already consumed the one-shot
    // connect error listener. Without these here, a follow-up 'error' on the
    // orphaned client is unhandled and crashes the whole server (a monitoring
    // backend must survive its monitored link dropping). teardown() is
    // idempotent, so repeat firing is safe.
    // Handlers pass their own client so a late event from an old, already
    // replaced connection can never tear down the current one.
    client.on('error', (err: Error) => {
      console.error('[ssh] connection error:', err.message);
      this.teardown(client);
    });
    client.on('close', () => this.teardown(client));
    client.on('end', () => this.teardown(client));

    const connectOpts: ConnectConfig = {
      host: this.cfg.host,
      port: this.cfg.port,
      username: this.cfg.user, // ssh2 uses 'username', not 'user'
      readyTimeout: this.cfg.connectTimeoutMs,
      // Keep the long-lived connection alive through idle NAT/sshd timeouts and
      // detect a dead peer (3 missed probes ≈ 45s) so we reconnect only when needed.
      keepaliveInterval: 15000,
      keepaliveCountMax: 3,
    };
    if (this.cfg.password) {
      connectOpts.password = this.cfg.password;
      // Offer keyboard-interactive too: some servers reject plain `password`
      // auth and only accept this method (PasswordAuthentication no +
      // KbdInteractiveAuthentication yes — common on hardened RHEL/CentOS).
      // tryKeyboard only OFFERS the method; ssh2 does not answer the prompts
      // itself, so the handler below is what actually completes it.
      connectOpts.tryKeyboard = true;
      // ssh2 emits 'keyboard-interactive' and waits for finish() to be called
      // with one answer per prompt. Without this listener the method is offered
      // and then stalls, and auth ends as "All configured authentication
      // methods failed" even with correct credentials — while OpenSSH/PuTTY,
      // which implement the method, log in fine with the same password.
      // Answer the array we are handed rather than a fixed [pw]: the server
      // decides how many prompts to send and may ask again.
      const pw = this.cfg.password;
      client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
        finish(prompts.map(() => pw));
      });
    }
    if (this.cfg.privateKey) connectOpts.privateKey = this.cfg.privateKey;
    if (this.cfg.passphrase) connectOpts.passphrase = this.cfg.passphrase;

    if (this.cfg.strictHostKey === 'accept') {
      // Compare the presented host public-key blob against known_hosts. Using
      // the async HostVerifier form (arity 2) — works across ssh2 versions.
      connectOpts.hostVerifier = (key: Buffer, verify: VerifyCallback): void => {
        const b64 = key.toString('base64');
        const ok = this.knownHosts.some((e) => e.keyB64 === b64);
        if (!ok) {
          console.error(
            `[ssh] host key for ${this.cfg.host} does not match known_hosts — refusing`,
          );
        }
        verify(ok);
      };
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.teardown(client);
        reject(new Error(`[ssh] connect timeout after ${this.cfg.connectTimeoutMs}ms`));
      }, this.cfg.connectTimeoutMs + 2000);
      const onReady = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const onError = (err: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.teardown(client);
        reject(new Error(`[ssh] connect failed: ${err.message}`));
      };
      client.once('ready', onReady);
      client.once('error', onError);
      client.connect(connectOpts);
    });

    return client;
  }

  /** Serialize exec calls on the shared connection (some sshd configs reject
   *  concurrent channels; queueing also keeps the remote shell responsive). */
  private execQueue: Promise<unknown> = Promise.resolve();

  /** Execute a command remotely, collecting stdout/stderr/exitCode. */
  async exec(cmd: string, timeoutMs = this.cfg.commandTimeoutMs): Promise<ExecResult> {
    const run = (): Promise<ExecResult> => this.execInternal(cmd, timeoutMs);
    const result = this.execQueue.then(run, run);
    // Swallow the outcome for the chain so a failed call never blocks the next.
    this.execQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async execInternal(
    cmd: string,
    timeoutMs = this.cfg.commandTimeoutMs,
  ): Promise<ExecResult> {
    const client = await this.ensureConnected();
    return new Promise<ExecResult>((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      let exitCode: number | null = null;
      let settled = false;
      let channel: ClientChannel | null = null;

      // A slow command only abandons its own channel; the shared connection
      // stays up (keepalive detects a genuinely dead link and reconnects).
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          channel?.close();
        } catch {
          // ignore — channel already gone
        }
        reject(new Error(`[ssh] exec timeout after ${timeoutMs}ms: ${cmd.slice(0, 80)}`));
      }, timeoutMs);

      client.exec(cmd, (err, stream: ClientChannel) => {
        if (err) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(new Error(`[ssh] exec failed: ${err.message}`));
          return;
        }
        channel = stream;
        if (settled) {
          // Timed out before the channel opened — discard it.
          stream.close();
          return;
        }
        stream.on('data', (d: Buffer) => {
          stdout += d.toString('utf8');
        });
        stream.stderr.on('data', (d: Buffer) => {
          stderr += d.toString('utf8');
        });
        stream.on('exit', (code: number | null) => {
          exitCode = code;
        });
        stream.on('close', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ stdout, stderr, exitCode });
        });
      });
    });
  }

  /** Tear down the current connection if any. Idempotent. When `only` is given
   *  and is no longer the current client, just end that stale client and leave
   *  the current connection untouched. */
  private teardown(only?: Client): void {
    if (only && this.client !== only) {
      try {
        only.end();
      } catch {
        // ignore — already gone
      }
      return;
    }
    if (this.client) {
      try {
        this.client.end();
      } catch {
        // ignore — already gone
      }
      this.client = null;
    }
  }

  /** Close the persistent connection (called on shutdown). */
  close(): void {
    this.teardown();
  }
}

/**
 * Parse ~/.ssh/known_hosts (or a custom path) into plaintext entries matching
 * `host`. Hashed-host (|1|...) lines are skipped. Best-effort: covers the
 * common LAN case of plain `host type key comment` lines.
 */
function parseKnownHosts(path: string, host: string): KnownHostEntry[] {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    console.warn(`[ssh] known_hosts read failed (${path}):`, (e as Error).message);
    return [];
  }

  const entries: KnownHostEntry[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('|1|')) continue; // hashed host — cannot match by name
    const parts = line.split(/\s+/);
    if (parts.length < 3) continue;
    const [hostField /*type*/, , keyB64] = parts;
    const hosts = hostField
      .split(',')
      .map((h) => h.replace(/^\[(.+)\]:\d+$/, '$1').replace(/^\[(.+)\]$/, '$1'));
    entries.push({ hosts, keyB64 });
  }
  return entries.filter((e) => e.hosts.includes(host));
}
