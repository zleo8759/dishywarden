// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import type { Server } from 'node:http';
import type { Socket } from 'node:net';
import tls from 'node:tls';
import type { TunnelStream } from './mux.js';

/**
 * Streams the relay opens, handed to the web server (remote-access design §6.5).
 *
 * A visitor's stream is still TLS-encrypted: it is decrypted here, with the
 * certificate only this computer holds, and the decrypted socket is given to
 * the HTTP server as if it had connected directly. The socket carries a mark
 * (RELAY) that only this code sets; the access checks read it, never a header,
 * to treat the request as coming from outside — whatever address or headers
 * the request shows.
 */

export const RELAY = Symbol.for('dishywarden.relay');

export interface RelayMeta {
  /** The visitor's address as the relay saw it (not trusted for anything but logs and limits). */
  clientIp: string | null;
  /** The relay hostname this connection was opened for. */
  hostname: string;
}

type Marked = { [RELAY]?: RelayMeta };

/** The relay mark of a socket, if it came through the relay. */
export function relayMetaOf(socket: unknown): RelayMeta | null {
  if (!socket || typeof socket !== 'object') return null;
  return (socket as Marked)[RELAY] ?? null;
}

/** Tokens waiting for a certificate authority's HTTP-01 check: token -> key authorization. */
const challenges = new Map<string, string>();

export function setChallenge(token: string, keyAuthorization: string): void {
  challenges.set(token, keyAuthorization);
}

export function clearChallenge(token: string): void {
  challenges.delete(token);
}

const TOKEN_RE = /^\/\.well-known\/acme-challenge\/([A-Za-z0-9_-]{1,128})$/;
const MAX_ACME_REQUEST = 8 * 1024;

/** Answer one plain-HTTP request on an `acme-http` stream: the key
 *  authorization for a token we are waiting on, 404 for anything else. Never
 *  reaches the web server. */
export function answerAcme(stream: TunnelStream): void {
  let buf = Buffer.alloc(0);
  let done = false;
  const reply = (status: string, body: string) => {
    if (done) return;
    done = true;
    const b = Buffer.from(body, 'utf8');
    stream.end(
      `HTTP/1.1 ${status}\r\nContent-Type: text/plain\r\nContent-Length: ${b.length}\r\nConnection: close\r\n\r\n${body}`,
    );
  };
  const timer = setTimeout(() => reply('408 Request Timeout', ''), 10_000);
  timer.unref();
  stream.on('data', (chunk: Buffer) => {
    if (done) return;
    buf = Buffer.concat([buf, chunk]);
    if (buf.length > MAX_ACME_REQUEST) {
      clearTimeout(timer);
      return reply('431 Request Header Fields Too Large', '');
    }
    const end = buf.indexOf('\r\n\r\n');
    if (end < 0) return;
    clearTimeout(timer);
    const line = buf.subarray(0, buf.indexOf('\r\n')).toString('latin1');
    const m = /^GET (\S+) HTTP\/1\.[01]$/.exec(line);
    const token = m ? TOKEN_RE.exec(m[1])?.[1] : undefined;
    const answer = token ? challenges.get(token) : undefined;
    if (answer) reply('200 OK', answer);
    else reply('404 Not Found', '');
  });
  stream.on('end', () => {
    clearTimeout(timer);
    reply('400 Bad Request', '');
  });
  stream.on('error', () => clearTimeout(timer));
}

/**
 * Decrypt a visitor's stream and give it to the HTTP server. `context` is
 * null while there is no usable certificate: the stream is closed, and the
 * visitor's browser reports a connection error.
 */
export function acceptTls(
  stream: TunnelStream,
  server: Server,
  hostname: string,
  context: tls.SecureContext | null,
): void {
  if (!context) {
    stream.destroy();
    return;
  }
  const socket = new tls.TLSSocket(stream as unknown as Socket, {
    isServer: true,
    secureContext: context,
    ALPNProtocols: ['http/1.1'],
    // Only our own name: the certificate is for nothing else.
    SNICallback: (name, cb) =>
      name.toLowerCase() === hostname ? cb(null, context) : cb(new Error('unknown name')),
  });
  const meta: RelayMeta = { clientIp: stream.info.clientIp, hostname };
  (socket as unknown as Marked)[RELAY] = meta;
  // The HTTP server logs and limits by remoteAddress; a socket over a stream
  // has none of its own.
  Object.defineProperty(socket, 'remoteAddress', { value: meta.clientIp ?? undefined });
  Object.defineProperty(socket, 'remotePort', { value: stream.info.clientPort ?? undefined });
  socket.on('error', () => socket.destroy());
  // The stream ends with the tunnel or a RESET from the relay: so does the socket.
  stream.on('error', () => socket.destroy());
  stream.on('close', () => socket.destroy());
  // A handshake that never completes must not hold the stream forever.
  socket.setTimeout(30_000, () => socket.destroy());
  socket.once('secure', () => {
    socket.setTimeout(0);
    // A ClientHello without SNI, or for another name, was let through by the
    // SNICallback only when there was no name: refuse that too.
    const sni = (socket as tls.TLSSocket & { servername?: string | false }).servername;
    if (!sni || String(sni).toLowerCase() !== hostname) socket.destroy();
  });
  server.emit('connection', socket);
}
