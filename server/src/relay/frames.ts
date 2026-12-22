// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Binary frames of the relay tunnel (remote-access design §6.4). The cloud
 * relay (../CloudServer/server/relay-proto.js) speaks the same format: keep the
 * two in step.
 *
 *   | type u8 | stream_id u32 | length u32 | payload |
 *
 * One frame per WebSocket message. The relay opens every stream (a visitor's
 * connection, or a certificate authority's HTTP-01 request); this side only
 * answers on them.
 */

export const FRAME = {
  OPEN: 1,
  DATA: 2,
  /** No more data from the sender (half close); the stream ends once both sides sent it. */
  CLOSE: 3,
  /** Abort the stream at once, both directions. */
  RESET: 4,
  /** Payload: u32 — more bytes the sender of this frame is ready to receive. */
  WINDOW: 5,
  PING: 6,
  PONG: 7,
} as const;

export type FrameType = (typeof FRAME)[keyof typeof FRAME];

export const HEADER_BYTES = 9;
/** Largest DATA payload either side sends in one frame. */
export const MAX_CHUNK = 16 * 1024;
/** Bytes either side may send on a stream before the other grants more. */
export const INITIAL_WINDOW = 256 * 1024;
/** Streams one tunnel carries at once; the relay refuses more. */
export const MAX_STREAMS = 64;
/** Largest frame accepted (a DATA frame and its header, with room to spare). */
export const MAX_FRAME = HEADER_BYTES + 64 * 1024;

export interface Frame {
  type: number;
  stream: number;
  payload: Buffer;
}

export function encodeFrame(type: number, stream: number, payload?: Buffer): Buffer {
  const body = payload ?? Buffer.alloc(0);
  const out = Buffer.allocUnsafe(HEADER_BYTES + body.length);
  out.writeUInt8(type, 0);
  out.writeUInt32BE(stream >>> 0, 1);
  out.writeUInt32BE(body.length, 5);
  body.copy(out, HEADER_BYTES);
  return out;
}

/** One frame from one WebSocket message; null when it is malformed. */
export function decodeFrame(buf: Buffer): Frame | null {
  if (buf.length < HEADER_BYTES || buf.length > MAX_FRAME) return null;
  const type = buf.readUInt8(0);
  if (type < FRAME.OPEN || type > FRAME.PONG) return null;
  const length = buf.readUInt32BE(5);
  if (length !== buf.length - HEADER_BYTES) return null;
  return { type, stream: buf.readUInt32BE(1), payload: buf.subarray(HEADER_BYTES) };
}

export function windowFrame(stream: number, bytes: number): Buffer {
  const p = Buffer.allocUnsafe(4);
  p.writeUInt32BE(bytes >>> 0, 0);
  return encodeFrame(FRAME.WINDOW, stream, p);
}

/** What an OPEN frame says about the new stream. */
export interface OpenInfo {
  /** `tls`: a visitor's connection to port 443, still encrypted. `acme-http`:
   *  a certificate authority's HTTP-01 check, plain HTTP. */
  kind: 'tls' | 'acme-http';
  clientIp: string | null;
  clientPort: number | null;
}

export function parseOpen(payload: Buffer): OpenInfo | null {
  let o: unknown;
  try {
    o = JSON.parse(payload.toString('utf8'));
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object') return null;
  const r = o as Record<string, unknown>;
  if (r.kind !== 'tls' && r.kind !== 'acme-http') return null;
  const ip = typeof r.clientIp === 'string' && r.clientIp.length <= 64 ? r.clientIp : null;
  const port =
    Number.isInteger(r.clientPort) && (r.clientPort as number) >= 0
      ? (r.clientPort as number)
      : null;
  return { kind: r.kind, clientIp: ip, clientPort: port };
}

/** The text the site signs to prove it holds its identity key (design §6.4). */
export function handshakeMessage(challenge: string, publicKey: string): Buffer {
  return Buffer.from(`dw-relay-v1|${challenge}|${publicKey}`, 'utf8');
}

/** The text the site signs when it registers (design §6.3). */
export function registerMessage(deviceCode: string, timestamp: number, publicKey: string): Buffer {
  return Buffer.from(`dw-relay-register-v1|${deviceCode}|${timestamp}|${publicKey}`, 'utf8');
}

/** The text the site signs to ask for ZeroSSL account credentials (design §6.1.1). */
export function eabMessage(timestamp: number, publicKey: string): Buffer {
  return Buffer.from(`dw-relay-eab-v1|${timestamp}|${publicKey}`, 'utf8');
}
