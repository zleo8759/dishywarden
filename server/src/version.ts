// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { readFileSync } from 'node:fs';

// src/ and dist/ have the same depth; always use the installed root package,
// not the server workspace manifest or the launching shell's npm environment.
const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
export const appVersion: string = manifest.version;
