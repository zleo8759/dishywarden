// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { Duplex } from 'node:stream';
import {
  FRAME,
  INITIAL_WINDOW,
  MAX_CHUNK,
  MAX_STREAMS,
  encodeFrame,
  parseOpen,
  windowFrame,
  type Frame,
  type OpenInfo,
} from './frames.js';

/**
 * The streams of one tunnel, as Node streams. Each stream the relay opens
 * becomes a Duplex: what is written to it goes back to the visitor, what the
 * visitor sends comes out of it.
 *
 * Flow control: either side may have INITIAL_WINDOW bytes in flight per stream.
 * We grant the relay more (WINDOW) once the data it sent has been read off the
 * Duplex; we hold our own writes while the relay has not granted room for them,
 * so a slow visitor slows the reader here instead of filling memory.
 */
export class TunnelStream extends Duplex {
  readonly id: number;
  readonly info: OpenInfo;
  /** Bytes we may still send before the relay grants more. */
  private sendWindow = INITIAL_WINDOW;
  /** Bytes received and read that have not been granted back yet. */
  private toGrant = 0;
  /** A write waiting for the window to open. */
  private pending: { chunk: Buffer; cb: (err?: Error | null) => void } | null = null;
  private remoteEnded = false;
  private localEnded = false;
  private finished = false;

  constructor(
    private readonly mux: StreamMux,
    id: number,
    info: OpenInfo,
  ) {
    super({ allowHalfOpen: true });
    this.id = id;
    this.info = info;
  }

  /** Data from the relay. */
  receive(data: Buffer): void {
    if (this.finished || this.remoteEnded) return;
    this.toGrant += data.length;
    this.push(data);
  }

  /** The relay will send no more. */
  receiveEnd(): void {
    if (this.remoteEnded) return;
    this.remoteEnded = true;
    this.push(null);
    this.maybeFinish();
  }

  grant(bytes: number): void {
    this.sendWindow += bytes;
    this.flushPending();
  }

  /** The relay or the tunnel aborted the stream. */
  abort(reason: string): void {
    if (this.finished) return;
    this.finished = true;
    this.mux.forget(this.id);
    const p = this.pending;
    this.pending = null;
    p?.cb(new Error(reason));
    this.destroy();
  }

  override _read(): void {
    // The reader took what was pushed: let the relay send that much more. A
    // grant of a quarter window or more at a time keeps the frame count low.
    if (this.toGrant >= INITIAL_WINDOW / 4 || (this.toGrant > 0 && this.readableLength === 0)) {
      const n = this.toGrant;
      this.toGrant = 0;
      this.mux.send(windowFrame(this.id, n));
    }
  }

  override _write(chunk: Buffer, _enc: BufferEncoding, cb: (err?: Error | null) => void): void {
    if (this.finished) return cb(new Error('stream closed'));
    this.pending = { chunk, cb };
    this.flushPending();
  }

  private flushPending(): void {
    const p = this.pending;
    if (!p || this.finished) return;
    while (p.chunk.length > 0 && this.sendWindow > 0) {
      const n = Math.min(p.chunk.length, MAX_CHUNK, this.sendWindow);
      this.mux.send(encodeFrame(FRAME.DATA, this.id, p.chunk.subarray(0, n)));
      this.sendWindow -= n;
      p.chunk = p.chunk.subarray(n);
    }
    if (p.chunk.length === 0) {
      this.pending = null;
      p.cb();
    }
  }

  override _final(cb: (err?: Error | null) => void): void {
    if (!this.finished) {
      this.localEnded = true;
      this.mux.send(encodeFrame(FRAME.CLOSE, this.id));
      this.maybeFinish();
    }
    cb();
  }

  override _destroy(err: Error | null, cb: (err?: Error | null) => void): void {
    if (!this.finished) {
      this.finished = true;
      this.mux.forget(this.id);
      this.mux.send(encodeFrame(FRAME.RESET, this.id));
    }
    cb(err);
  }

  private maybeFinish(): void {
    if (this.remoteEnded && this.localEnded && !this.finished) {
      this.finished = true;
      this.mux.forget(this.id);
    }
  }
}

/** Streams of one tunnel connection; gone with it. */
export class StreamMux {
  private readonly streams = new Map<number, TunnelStream>();
  private closed = false;

  constructor(
    /** Send one frame on the tunnel. */
    private readonly sendRaw: (frame: Buffer) => void,
    /** A new stream the relay opened. */
    private readonly onStream: (s: TunnelStream) => void,
  ) {}

  get size(): number {
    return this.streams.size;
  }

  send(frame: Buffer): void {
    if (!this.closed) this.sendRaw(frame);
  }

  forget(id: number): void {
    this.streams.delete(id);
  }

  /** One frame from the relay. PING / PONG are the tunnel's business. */
  handle(f: Frame): void {
    if (this.closed) return;
    switch (f.type) {
      case FRAME.OPEN: {
        const info = parseOpen(f.payload);
        if (!info || this.streams.has(f.stream) || this.streams.size >= MAX_STREAMS) {
          this.send(encodeFrame(FRAME.RESET, f.stream));
          return;
        }
        const s = new TunnelStream(this, f.stream, info);
        this.streams.set(f.stream, s);
        this.onStream(s);
        return;
      }
      case FRAME.DATA:
        this.streams.get(f.stream)?.receive(Buffer.from(f.payload));
        return;
      case FRAME.CLOSE:
        this.streams.get(f.stream)?.receiveEnd();
        return;
      case FRAME.RESET:
        this.streams.get(f.stream)?.abort('reset by relay');
        return;
      case FRAME.WINDOW:
        if (f.payload.length === 4) this.streams.get(f.stream)?.grant(f.payload.readUInt32BE(0));
        return;
    }
  }

  /** The tunnel is gone: every stream with it. */
  closeAll(): void {
    this.closed = true;
    for (const s of [...this.streams.values()]) s.abort('tunnel closed');
    this.streams.clear();
  }
}
