// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Load the user config.env (~/.config/sl-monitor/config.env) into process.env
// BEFORE config/index.ts reads any env var. Imported as the FIRST side-effect
// import in index.ts and the dev probe scripts; ESM evaluates this module's
// body (the dotenv.config call) before any module that reads env. If the file
// is absent, dotenv silently no-ops and the app runs on built-in defaults.
import dotenv from 'dotenv';
import { paths } from './paths.js';

dotenv.config({ path: paths.envFile, quiet: process.env.SL_MONITOR_DEBUG !== 'true' });
