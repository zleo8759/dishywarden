// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import descriptor from 'protobufjs/ext/descriptor/index.js';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DishRunner, GrpcurlTargets } from './grpcurl.js';

// The server-reflection proto is bundled with @grpc/reflection. Load it with
// proto-loader to build a reflection CLIENT for the dish's
// grpc.reflection.v1alpha.ServerReflection — that lets us fetch device.proto
// from the dish at runtime, so this transport needs no grpcurl binary and no
// vendored .proto. Same mechanism grpcurl uses by default (it reflects first).
const require = createRequire(import.meta.url);
const REFLECTION_PROTO_PATH =
  require.resolve('@grpc/reflection/build/proto/grpc/reflection/v1alpha/reflection.proto');

// Options for decoding a Handle response into the same JSON grpcurl prints:
// int64 as string, enums as string, unset fields omitted, and no extra key
// naming which oneof member is set (oneofs:false — grpcurl prints none). Field NAMES are not an option here — a descriptor set keeps the
// proto's snake_case names whatever keepCase says (that option only applies
// when .proto text is parsed), so the names are rewritten first; see
// withJsonNames().
const PROTO_OPTS = {
  keepCase: false,
  longs: String,
  enums: String,
  bytes: Buffer,
  defaults: false,
  oneofs: false,
} as const;

const HANDLE_PATH = '/SpaceX.API.Device.Device/Handle';

/** First reflection against a dish can take 10-20 s on a slow link. An
 *  unreachable host never waits this long: the port is checked first. */
const REFLECTION_TIMEOUT_MS = 30_000;

// grpc-js backs off up to 2 minutes between reconnect attempts by default. The
// collector polls every second and a dish reboots in about a minute, so a short
// cap brings the channel back promptly instead of reporting a dead link for
// minutes after the dish has returned.
const CHANNEL_OPTS: grpc.ChannelOptions = {
  'grpc.initial_reconnect_backoff_ms': 1000,
  'grpc.max_reconnect_backoff_ms': 5000,
};

const TRANSPORT_FAILURES: ReadonlySet<number> = new Set([
  grpc.status.UNAVAILABLE,
  grpc.status.DEADLINE_EXCEEDED,
  grpc.status.CANCELLED,
]);

/**
 * Try a plain TCP connection to the gRPC port. Resolves to null when it
 * connects, otherwise to the reason ("connection refused (ECONNREFUSED)",
 * "connect timed out", ...).
 *
 * grpc-js reports every transport failure as "14 UNAVAILABLE: No connection
 * established. Last error: null", which does not say whether the address is
 * wrong, the port is closed or the host is off the network. This recovers the
 * actual reason, so the log and the connection test can name it.
 */
export function tcpCheck(host: string, port: number, timeoutMs = 1500): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (reason: string | null) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(reason);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(null));
    socket.once('timeout', () => done('connect timed out'));
    socket.once('error', (e: NodeJS.ErrnoException) => {
      const code = e?.code || 'error';
      done(code === 'ECONNREFUSED' ? 'connection refused (ECONNREFUSED)' : `${code}`);
    });
  });
}

/** Turn a grpc-js transport failure into an error that names the reason, when
 *  the port turns out to be unreachable; the grpc-js text is dropped then, as
 *  it only restates that there is no connection. Otherwise the original
 *  message stands (the port answers, so the failure is in gRPC itself). */
async function explainFailure(
  target: { host: string; port: number },
  message: string,
): Promise<Error> {
  const why = await tcpCheck(target.host, target.port);
  return new Error(why ? `[grpc] ${target.host}:${target.port} unreachable: ${why}` : message);
}

/** Encode an unsigned varint (protobuf wire format). */
function varint(n: number): Buffer {
  const bytes: number[] = [];
  do {
    bytes.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0));
    n = Math.floor(n / 128);
  } while (n > 0);
  return Buffer.from(bytes);
}

/**
 * Pack serialized FileDescriptorProto buffers into one serialized
 * google.protobuf.FileDescriptorSet (repeated field 1, length-delimited). The
 * reflection response yields FileDescriptorProto *bytes*; proto-loader's
 * loadFileDescriptorSetFromBuffer takes a serialized FileDescriptorSet, so each
 * FileDescriptorProto is wrapped in its set-field framing (tag 0x0a + varint len).
 */
function packFileDescriptorSet(fdProtos: Buffer[]): Buffer {
  const parts: Buffer[] = [];
  for (const fdp of fdProtos) {
    parts.push(Buffer.from([0x0a]), varint(fdp.length), fdp);
  }
  return Buffer.concat(parts);
}

/** Convert a snake_case proto field name to its JSON name, by protoc's rule:
 *  drop each underscore and upper-case the character after it. */
function snakeToCamel(s: string): string {
  return s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
}

interface FieldDesc {
  name: string;
  jsonName?: string;
}
interface MessageDesc {
  field?: FieldDesc[];
  extension?: FieldDesc[];
  nestedType?: MessageDesc[];
}

/**
 * Rename every field in a serialized FileDescriptorSet to its JSON name
 * (pop_ping_latency_ms -> popPingLatencyMs), so messages built from it read and
 * write the names grpcurl uses — which is what the parsers are written against.
 * The descriptor's own json_name is used when present: it is what grpcurl
 * prints, and it differs from a naive camelCase for names with digits
 * (outage_1s_within_1h -> outage1sWithin1h).
 */
export function withJsonNames(set: Buffer): Buffer {
  const decoded = descriptor.FileDescriptorSet.decode(set) as unknown as {
    file: Array<{ messageType?: MessageDesc[]; extension?: FieldDesc[] }>;
  };
  const rename = (fields: FieldDesc[] | undefined) => {
    for (const f of fields ?? []) f.name = f.jsonName || snakeToCamel(f.name);
  };
  const walk = (m: MessageDesc) => {
    rename(m.field);
    rename(m.extension);
    for (const nested of m.nestedType ?? []) walk(nested);
  };
  for (const file of decoded.file) {
    rename(file.extension);
    for (const m of file.messageType ?? []) walk(m);
  }
  return Buffer.from(
    descriptor.FileDescriptorSet.encode(
      decoded as unknown as Parameters<typeof descriptor.FileDescriptorSet.encode>[0],
    ).finish(),
  );
}

/**
 * Convert a request's keys to JSON names, at every depth. Callers write
 * requests the way they would for grpcurl ({ get_status: {} }), which accepts
 * either form; the message types here know only the JSON names, and a key they
 * do not know is dropped silently — the request would go out empty.
 */
export function normalizeRequest(reqObj: unknown): Record<string, unknown> {
  const convert = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(convert);
    if (!v || typeof v !== 'object' || Buffer.isBuffer(v)) return v;
    const out: Record<string, unknown> = {};
    for (const [k, inner] of Object.entries(v as Record<string, unknown>)) {
      out[snakeToCamel(k)] = convert(inner);
    }
    return out;
  };
  return (reqObj && typeof reqObj === 'object' ? convert(reqObj) : {}) as Record<string, unknown>;
}

/** A built Device/Handle client (grpc-js client + its close()). */
interface DeviceClient {
  Handle(
    req: Record<string, unknown>,
    md: grpc.Metadata,
    opts: { deadline: Date },
    cb: (err: grpc.ServiceError | null, resp: Record<string, unknown>) => void,
  ): void;
  close(): void;
}

interface ProtoBundle {
  Device: grpc.ServiceClientConstructor;
}

/** Where the Device/Handle message definitions come from. */
export type ProtoSource = 'bundled' | 'reflection';

/** Which device a channel talks to: each has its own bundled descriptor set. */
export type DeviceKind = 'dish' | 'router';

// server/protos, from either src/grpc (tsx) or dist/grpc (built): both sit two
// levels below the server directory.
const BUNDLED_PROTO_DIR = fileURLToPath(new URL('../../protos/', import.meta.url));

/** '/SpaceX.API.Device.Device/Handle' -> 'SpaceX.API.Device.Device'. */
const SERVICE_FQN = HANDLE_PATH.slice(1, -'/Handle'.length);

function bundleFromDescriptorSet(set: Buffer, origin: string): ProtoBundle {
  const devicePkg = protoLoader.loadFileDescriptorSetFromBuffer(withJsonNames(set), PROTO_OPTS);
  const serviceDef = devicePkg[SERVICE_FQN];
  if (!serviceDef) throw new Error(`[grpc] ${origin} has no ${SERVICE_FQN} service`);
  const Device = grpc.makeGenericClientConstructor(
    serviceDef as grpc.ServiceDefinition,
    'Device',
    {},
  );
  return { Device };
}

const bundledCache = new Map<DeviceKind, ProtoBundle>();

/**
 * Build the Device/Handle client from the descriptor set shipped in
 * server/protos (dish.protoset / router.protoset — FileDescriptorSets saved
 * from the devices' own reflection). This is the default source: it works at
 * once, needs nothing from the device before the first call, and does not
 * depend on the device answering reflection.
 *
 * The files are a snapshot. A field that later firmware adds is not in them and
 * is dropped when a response is decoded; set GRPC_PROTO_SOURCE=reflection to
 * read the definitions from the device instead. Throws if the file is missing
 * or unreadable (the caller then falls back to reflection).
 */
export function loadBundledProto(kind: DeviceKind, dir: string = BUNDLED_PROTO_DIR): ProtoBundle {
  const cacheable = dir === BUNDLED_PROTO_DIR;
  const cached = cacheable ? bundledCache.get(kind) : undefined;
  if (cached) return cached;
  const file = `${kind}.protoset`;
  const bundle = bundleFromDescriptorSet(readFileSync(path.join(dir, file)), file);
  if (cacheable) bundledCache.set(kind, bundle);
  return bundle;
}

let protoCache: Promise<ProtoBundle> | null = null;

/**
 * Load the SpaceX.API.Device proto from the dish via server reflection (used
 * when GRPC_PROTO_SOURCE=reflection, or when the bundled set is unusable), then
 * build the Device/Handle client constructor. Cached module-wide: the proto is
 * the same firmware family across dish + router, so it is fetched once and
 * reused for every later call. On failure the cache is cleared so the next poll
 * retries reflection (a transient link glitch is recoverable, not sticky-broken).
 */
function loadDeviceProto(host: string, port: number): Promise<ProtoBundle> {
  if (protoCache) return protoCache;
  protoCache = (async () => {
    const reflPkg = protoLoader.loadSync(REFLECTION_PROTO_PATH, PROTO_OPTS);
    const reflGrpc = grpc.loadPackageDefinition(reflPkg) as unknown as {
      grpc: { reflection: { v1alpha: { ServerReflection: grpc.ServiceClientConstructor } } };
    };
    const Reflection = reflGrpc.grpc.reflection.v1alpha.ServerReflection;
    const reflClient = new Reflection(
      `${host}:${port}`,
      grpc.credentials.createInsecure(),
      CHANNEL_OPTS,
    ) as unknown as {
      serverReflectionInfo(): import('stream').Duplex;
      close(): void;
    };
    let fdProtos: Buffer[];
    try {
      fdProtos = await reflectFileContainingSymbol(reflClient, 'SpaceX.API.Device.Request');
    } finally {
      try {
        reflClient.close();
      } catch {
        /* already gone */
      }
    }
    if (!fdProtos.length)
      throw new Error('[grpc] reflection returned no descriptors for SpaceX.API.Device.Request');
    return bundleFromDescriptorSet(packFileDescriptorSet(fdProtos), 'reflected proto');
  })();
  // Drop the cache on failure so a later poll retries reflection from scratch.
  return protoCache.catch((e) => {
    protoCache = null;
    throw e;
  });
}

/**
 * Read `name` (field 1) and `dependency` (field 3) out of a serialized
 * FileDescriptorProto. A minimal protobuf wire-format walk: those two string
 * fields are all that is needed to follow imports, so no descriptor library is
 * pulled in. Unknown or malformed input yields what was read so far.
 */
export function readFileDescriptorDeps(buf: Buffer): { name: string; dependencies: string[] } {
  let name = '';
  const dependencies: string[] = [];
  let pos = 0;
  const readVarint = (): number => {
    let result = 0;
    let shift = 1;
    for (;;) {
      if (pos >= buf.length) throw new RangeError('truncated');
      const b = buf[pos++];
      result += (b & 0x7f) * shift;
      if (!(b & 0x80)) return result;
      shift *= 128;
    }
  };
  try {
    while (pos < buf.length) {
      const tag = readVarint();
      const field = Math.floor(tag / 8);
      const wire = tag % 8;
      if (wire === 2) {
        const len = readVarint();
        if (pos + len > buf.length) break;
        if (field === 1) name = buf.toString('utf8', pos, pos + len);
        else if (field === 3) dependencies.push(buf.toString('utf8', pos, pos + len));
        pos += len;
      } else if (wire === 0) readVarint();
      else if (wire === 1) pos += 8;
      else if (wire === 5) pos += 4;
      else break; // groups (3/4) do not occur in descriptor.proto
    }
  } catch {
    /* truncated input: keep what was read */
  }
  return { name, dependencies };
}

interface ReflectionResponse {
  fileDescriptorResponse?: { fileDescriptorProto?: Buffer[] };
  errorResponse?: { errorCode?: number; errorMessage?: string };
}

/**
 * Collect the FileDescriptorProto that declares `symbol`, plus every file it
 * imports, over one ServerReflectionInfo stream.
 *
 * A reflection server answers each request with one response and keeps the
 * stream open until the client closes its side, so this counts the answers it
 * is waiting for and half-closes when none are outstanding. Some servers return
 * the imports along with the file and some return the file alone; any import
 * not yet received is asked for by name, so both work. Settles on completion,
 * error or timeout, so a half-finished reflection cannot hang the poll loop.
 */
function reflectFileContainingSymbol(
  client: { serverReflectionInfo(): import('stream').Duplex },
  symbol: string,
): Promise<Buffer[]> {
  return new Promise((resolve, reject) => {
    const stream = client.serverReflectionInfo();
    const files = new Map<string, Buffer>();
    const requested = new Set<string>();
    let outstanding = 0;
    let first = true;
    let settled = false;
    const timer = setTimeout(
      () => finish(new Error(`[grpc] reflection timed out (${REFLECTION_TIMEOUT_MS / 1000}s)`)),
      REFLECTION_TIMEOUT_MS,
    );
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        stream.destroy();
      } catch {
        /* already gone */
      }
      if (err) reject(err);
      else resolve([...files.values()]);
    };
    const ask = (req: Record<string, string>) => {
      outstanding++;
      stream.write(req);
    };
    stream.on('data', (resp: ReflectionResponse) => {
      outstanding--;
      const wasFirst = first;
      first = false;
      if (resp?.errorResponse && wasFirst) {
        // The symbol itself is unknown to the server: nothing to build from.
        // (A failed import lookup is not fatal here; loading reports it.)
        const msg = resp.errorResponse.errorMessage || `code ${resp.errorResponse.errorCode}`;
        return finish(new Error(`[grpc] reflection failed: ${msg}`));
      }
      for (const fdp of resp?.fileDescriptorResponse?.fileDescriptorProto ?? []) {
        const { name } = readFileDescriptorDeps(fdp);
        if (name) requested.add(name);
        files.set(name || `#${files.size}`, fdp);
      }
      for (const fdp of files.values()) {
        for (const dep of readFileDescriptorDeps(fdp).dependencies) {
          if (requested.has(dep)) continue;
          requested.add(dep);
          ask({ fileByFilename: dep });
        }
      }
      if (outstanding <= 0) stream.end();
    });
    stream.on('error', (e: Error) => finish(new Error(`[grpc] reflection failed: ${e.message}`)));
    stream.on('end', () => finish());
    ask({ fileContainingSymbol: symbol });
  });
}

/**
 * Native gRPC client for the Starlink Device/Handle RPC — the transport of the
 * "grpc" method, and so of the default device group. Connects directly with
 * @grpc/grpc-js over plaintext (the dish's :9200 is an insecure HTTP/2 gRPC
 * server). The message definitions come from the descriptor sets shipped in
 * server/protos; if those cannot be loaded, or reflection is asked for, they
 * are read from the device by server reflection. No grpcurl binary is needed
 * either way. Use when the backend host can reach
 * the dish's gRPC port. If it cannot, every call throws with the reason
 * (refused / timed out / no route) — honest, logged by the collector, no
 * fabricated data.
 *
 * Mirrors the GrpcurlRunner method set exactly, so the providers call it the same
 * way (call/getStatus/getObstructionDetail/getHistory/getWifiConfig/getRouterStatus).
 */
export class GrpcClientRunner implements DishRunner {
  private readonly targets: GrpcurlTargets;
  private readonly clients = new Map<string, DeviceClient>();
  private readonly protoSource: ProtoSource;
  private readonly protoDir?: string;
  private reflected?: ProtoBundle;
  private warnedBundled = false;

  constructor(
    targets: GrpcurlTargets,
    opts: { protoSource?: ProtoSource; protoDir?: string } = {},
  ) {
    this.targets = targets;
    this.protoSource = opts.protoSource ?? 'bundled';
    this.protoDir = opts.protoDir;
  }

  /** The router's descriptor set for the router address, the dish's for
   *  anything else (the dish, or an explicit target of a raw call). */
  private kindOf(target: { host: string; port: number }): DeviceKind {
    const { dish, router } = this.targets;
    const same = (a: typeof dish) => a.host === target.host && a.port === target.port;
    return same(router) && !same(dish) ? 'router' : 'dish';
  }

  /** The message definitions for a target: bundled unless reflection is
   *  configured, with reflection as the fallback when the bundle is unusable. */
  private async bundleFor(target: { host: string; port: number }): Promise<ProtoBundle> {
    if (this.protoSource === 'bundled') {
      try {
        return loadBundledProto(this.kindOf(target), this.protoDir);
      } catch (e) {
        if (!this.warnedBundled) {
          this.warnedBundled = true;
          console.warn(
            `[grpc] bundled proto unusable, using server reflection: ${(e as Error).message}`,
          );
        }
      }
    }
    if (this.reflected) return this.reflected;
    // Fail fast on a dead address instead of waiting out the reflection timeout.
    const why = await tcpCheck(target.host, target.port);
    if (why) throw new Error(`[grpc] ${target.host}:${target.port} unreachable: ${why}`);
    try {
      this.reflected = await loadDeviceProto(target.host, target.port);
    } catch (e) {
      throw await explainFailure(target, (e as Error).message);
    }
    return this.reflected;
  }

  /** Lazily build a Device client for a host:port. */
  private async clientFor(target: { host: string; port: number }): Promise<DeviceClient> {
    const key = `${target.host}:${target.port}`;
    const existing = this.clients.get(key);
    if (existing) return existing;
    const bundle = await this.bundleFor(target);
    const client = new bundle.Device(
      key,
      grpc.credentials.createInsecure(),
      CHANNEL_OPTS,
    ) as unknown as DeviceClient;
    this.clients.set(key, client);
    return client;
  }

  async call(
    reqObj: unknown,
    timeoutMs = 8000,
    target?: { host: string; port: number },
  ): Promise<unknown> {
    const t = target ?? this.targets.dish;
    const client = await this.clientFor(t);
    const req = normalizeRequest(reqObj);
    return new Promise((resolve, reject) => {
      // 4-arg form (request, metadata, options, callback) is unambiguous about
      // where the deadline lives; a Date deadline is accepted by grpc-js.
      client.Handle(
        req,
        new grpc.Metadata(),
        { deadline: new Date(Date.now() + timeoutMs) },
        (err, resp) => {
          if (!err) return resolve(resp);
          const message = `[grpc] Handle ${t.host}:${t.port}: ${err.details || err.message} (code ${err.code})`;
          // Only the statuses a broken transport produces (CANCELLED is what a
          // call in flight gets when the connection drops). Any other status
          // came from a device that answered, so the port is reachable.
          if (TRANSPORT_FAILURES.has(err.code)) {
            void explainFailure(t, message).then(reject);
          } else {
            reject(new Error(message));
          }
        },
      );
    });
  }

  async getStatus(timeoutMs = 8000): Promise<unknown> {
    return this.call({ get_status: {} }, timeoutMs);
  }

  /**
   * Obstruction map. dish_get_obstruction_map is the modern request field. On
   * firmware that does not declare it, the unknown request field is silently
   * ignored (empty request -> no obstruction data) so we fall back to the
   * legacy get_obstruction_map field. A transient call error still surfaces.
   */
  async getObstructionDetail(timeoutMs = 8000): Promise<unknown> {
    const r = await this.call({ dish_get_obstruction_map: {} }, timeoutMs);
    if (!hasObstructionData(r)) {
      return this.call({ get_obstruction_map: {} }, timeoutMs);
    }
    return r;
  }

  async getHistory(timeoutMs = 60_000): Promise<unknown> {
    return this.call({ get_history: {} }, timeoutMs);
  }

  async getWifiConfig(timeoutMs = 8_000): Promise<unknown> {
    return this.call({ wifi_get_config: {} }, timeoutMs, this.targets.router);
  }

  async getRouterStatus(timeoutMs = 8_000): Promise<unknown> {
    return this.call({ get_status: {} }, timeoutMs, this.targets.router);
  }

  close(): void {
    for (const c of this.clients.values()) {
      try {
        c.close();
      } catch {
        /* already gone */
      }
    }
    this.clients.clear();
  }
}

/** True if a response carries obstruction data (modern snr grid or legacy matrix). */
function hasObstructionData(resp: unknown): boolean {
  if (!resp || typeof resp !== 'object') return false;
  const r = resp as Record<string, unknown>;
  // oneof response: dishGetObstructionMap (modern) / getObstructionMap (legacy)
  const node = (r.dishGetObstructionMap ?? r.getObstructionMap) as
    Record<string, unknown> | undefined;
  if (!node || typeof node !== 'object') return false;
  return Array.isArray(node.snr) || Array.isArray(node.obstructionMatrix);
}
