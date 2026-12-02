// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * The device a piece of work is for.
 *
 * Several device groups can be active at once: the collector polls each of
 * them, and a browser looks at one of them at a time. Almost all code used to
 * ask "what is THE active device" (the registry, the providers and their
 * caches, the alert lifecycle, every stored-data query). Rather than thread a
 * device id through all of it, the id travels with the async call chain:
 *
 *   runWithDevice(id, fn)  everything fn does (and awaits) is for device `id`.
 *
 * The collector wraps each device's poll in it, the HTTP layer wraps each
 * request in it (the device the browser selected), and getActiveDeviceGroupId()
 * (db/dao.ts) answers with it. Outside any such scope the answer is the default
 * device, which is what a single-device install always uses.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const storage = new AsyncLocalStorage<string>();

export function runWithDevice<T>(groupId: string, fn: () => T): T {
  return storage.run(groupId, fn);
}

/** The device of the current async scope, undefined outside one. */
export function contextDeviceId(): string | undefined {
  return storage.getStore();
}
