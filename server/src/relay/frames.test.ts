// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FRAME,
  HEADER_BYTES,
  MAX_FRAME,
  decodeFrame,
  encodeFrame,
  parseOpen,
  windowFrame,
} from './frames.js';

test('a frame survives encoding and decoding', () => {
  const f = decodeFrame(encodeFrame(FRAME.DATA, 0xfffffffe, Buffer.from('hello')));
  assert.ok(f);
  assert.equal(f.type, FRAME.DATA);
  assert.equal(f.stream, 0xfffffffe);
  assert.equal(f.payload.toString(), 'hello');
  const w = decodeFrame(windowFrame(7, 65536));
  assert.equal(w?.type, FRAME.WINDOW);
  assert.equal(w?.payload.readUInt32BE(0), 65536);
});

test('malformed frames are refused', () => {
  assert.equal(decodeFrame(Buffer.alloc(HEADER_BYTES - 1)), null);
  const bad = encodeFrame(FRAME.DATA, 1, Buffer.from('abc'));
  bad.writeUInt32BE(4, 5); // length says 4, payload is 3
  assert.equal(decodeFrame(bad), null);
  const unknown = encodeFrame(FRAME.DATA, 1);
  unknown.writeUInt8(99, 0);
  assert.equal(decodeFrame(unknown), null);
  assert.equal(decodeFrame(Buffer.alloc(MAX_FRAME + 1)), null);
});

test('OPEN payloads name the kind and the visitor', () => {
  const ok = parseOpen(
    Buffer.from(JSON.stringify({ kind: 'tls', clientIp: '203.0.113.9', clientPort: 5555 })),
  );
  assert.deepEqual(ok, { kind: 'tls', clientIp: '203.0.113.9', clientPort: 5555 });
  assert.equal(parseOpen(Buffer.from('{"kind":"ssh"}')), null);
  assert.equal(parseOpen(Buffer.from('not json')), null);
  const noIp = parseOpen(Buffer.from('{"kind":"acme-http","clientIp":42}'));
  assert.deepEqual(noIp, { kind: 'acme-http', clientIp: null, clientPort: null });
});
