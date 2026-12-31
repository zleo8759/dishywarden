# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

DishyWarden (npm package `dishywarden`): a local Starlink dish/router monitor. Node.js ≥ 22 backend (Fastify + better-sqlite3, TypeScript, ESM) in the `server/` npm workspace, and a build-free vanilla frontend (Alpine.js + ECharts) in `web/`. License: LGPL-3.0-or-later.

`README.md` is a short project overview with translations (`README.<lang>.md`, 7 languages; keep them in step) and screenshots in `docs/images/<lang>/`, regenerated with `npm run build && npm run screenshots` (mock dish + Playwright in Docker, see `scripts/screenshots/run.mjs`). The full end-user manual is `docs/DishyWarden-User-Manual.md`. `STATUS.md` is the running changelog/design log: read the relevant entry before changing a feature, and add an entry ("Recently completed") describing change + verification when finishing notable work.

## Commands

Install with `npm ci --ignore-scripts` (better-sqlite3 ships prebuilt binaries; without the flag npm tries to compile it).

| Task | Command |
| --- | --- |
| Full gate (what CI runs, plus license check) | `npm run check` |
| Dev server (tsx watch, port 8731) | `npm run dev` |
| Build server → `server/dist/` | `npm run build` |
| Run built server in terminal | `node scripts/start.mjs start --foreground --debug` |
| Lint / fix | `npm run lint` / `npm run lint:fix` (zero warnings allowed) |
| Format / check | `npm run format` / `npm run format:check` |
| Typecheck (src + tests) | `npm run typecheck` |
| All unit tests | `npm test` |
| One test file | `cd server && node --import tsx --test src/alerts/rules.test.ts` |
| One test by name | add `--test-name-pattern="<regex>"` to the above |
| Add missing license headers | `npm run license:headers` |

Tests use Node's built-in `node:test` runner, colocated as `server/src/**/*.test.ts`. Packaging/installer tests are separate scripts (`npm run test:package|test:service|test:autostart|test:archive|test:platform`). Frontend audits: `node scripts/audit-markup.js` (balanced tags per page section; every class used in `index.html` must exist in `app.css` — there is no Tailwind) and `node scripts/audit-frontend.js`.

Every source file (`.ts/.js/.mjs/.css/.html/.sql/.sh/.ps1/.bat/.cs`) must begin with the copyright + `SPDX-License-Identifier: LGPL-3.0-or-later` header; `npm run check` fails otherwise.

## Architecture

**Startup** (`server/src/index.ts`): `env.ts` loads `~/.config/sl-monitor/config.env` first → open DB (runs migrations) → create default "Local gRPC" device group → Fastify with an `onRequest` Host/Origin guard (`auth/request-origin.ts`, anti DNS-rebinding/CSRF; extra names via `ALLOWED_HOSTS`) → API routes + static `web/` → WebSocket → background loops: collector, position, sat-switch monitor, cloud heartbeat, probes, update checker, retention pruner. Shutdown tears all of these down via `lifecycle.ts` (also reachable from `POST /api/service/stop`).

**Launcher / service** (`scripts/start.mjs` = the `sl-monitor` bin): runs as a background service by default (`service.mjs`), `--foreground` imports `server/dist/index.js` directly. It always runs the *compiled* server, so `npm run build` is needed after source changes when testing through it. Per-user files live in `~/.config/sl-monitor/` (`paths.ts`): config.env, `data/sl_monitor.db`, logs, `service.json`. Platform-specific autostart is in `scripts/platform/{win32,darwin,linux}.mjs`. `uninstall [--purge]` (`scripts/uninstall.mjs`) disables autostart, stops the service and deletes a portable install's files. A new script the installed program needs must be added to `files` in `package.json` and to the `mainScripts`/`files` lists in `scripts/pack.mjs`.

**Device groups & connection methods** (`config/devices.ts`, `config/device-context.ts`): data comes from the *active device group(s)*, each using one method:
- `grpc` — native `@grpc/grpc-js` to the dish (`192.168.100.1:9200`) / router (`:9000`), message types from `server/protos/*.protoset` (or `GRPC_PROTO_SOURCE=reflection`).
- `ssh` — SSH to a jump host and run `grpcurl` there (`ssh/client.ts`, `grpc/ssh-providers.ts`, `grpc/grpcurl.ts`).
- `agent` — HTTP to a remote DishyWarden agent with `x-agent-token` (`grpc/agent-providers.ts`).

The collector does nothing until a group is active. Data rows are scoped per device group (`runWithDevice` async context; migration `013_device_scope`). `grpc/providers.ts` holds singleton TTL-cached providers that the collector and API routes **must share** so the slow/flaky link is hit once per TTL.

**Data flow**: `collector/` polls dish status (default 1 s) → `db/dao.ts` (all SQL lives here) → `realtime/ws.ts` broadcast → alert detection (`alerts/classify.ts` for dish flags, `alerts/rules.ts` for threshold rules) → `alerts/lifecycle.ts` (raise/resolve occurrences) → `alerts/dispatcher.ts` / `push.ts` (email, webhooks, snooze, routing, DND, reminders, offline resend queue). `probes/` runs independent ping/DNS/TLS/traceroute checks not tied to a device group. `satellites/` + `tle/` do SGP4 visibility and handover detection; `heartbeat/` sends encrypted dead-man-switch registrations to the separate cloud server (API contract: `docs/superpowers/api.yaml`).

**Database**: SQLite (WAL) at `appConfig.dbPath`. Migrations are numbered `server/migrations/NNN_*.sql`, applied in order on every start by `db/connection.ts`; write them to be re-runnable (`CREATE … IF NOT EXISTS`; duplicate `ADD COLUMN`s are skipped automatically). Never edit a released migration — add a new one.

**API**: all routes in `server/src/api/routes.ts`; responses are `{ data, error }` where `error` is an i18n key string (e.g. `auth.badHost`). Unknown `/api/*` paths return 404 (`static.ts`).

**Frontend** (`web/`): no build step. `index.html` is one large Alpine.js app (pages are `<section x-show="page==='…'">`); page logic in classic (non-module) scripts under `web/assets/js/pages/`, shared helpers in `web/assets/js/core/` that communicate through globals (`SL`, `t`, `tf`, …) — ESLint auto-collects top-level declarations from these files as globals. `web/assets/vendor/` is third-party; don't edit or lint it. `sw.js` / `offline.html` provide the "service stopped" page.

**i18n**: all UI strings are in `web/assets/js/core/i18n.js` (languages: zh, en, ja, ko, vi, fr, de). When adding a key, add it for every language. Alert names/causes/solutions (`alm.type.*`, `alm.cause.*`, `alm.solution.*`) are copied into `server/src/alerts/alert-texts.ts` by `npm run gen:alert-texts`; rerun it after changing those keys — a unit test fails if the generated file is stale. (`scripts/i18n-audit.mjs` / `i18n-missing.mjs` read a `locales/*.json` layout that no longer exists.)

**Packaging** (`scripts/pack*.mjs`, output in `dist-pack/`, gitignored): portable bundles with bundled Node for Windows exe (`pack:exe`, launcher in `scripts/exe/launcher.cs`), macOS (`pack:mac`), Linux (`pack:linux`), plus npm and source tarballs. `package.json` `files` controls what ships in the npm package.

**Docker** (`Dockerfile`, `compose.yaml`; Docker Hub `dishywarden/dishywarden`): build with `docker buildx build --load -t dishywarden:test .`. A new file the running server needs outside `server/dist`, `web/` and the folders already copied must be added to both `Dockerfile` and `.dockerignore`. Publish amd64 and arm64 under the version and `latest`, with `--build-arg VERSION=<version> --build-arg REVISION=<commit>`. In a container with a published port, `LOCAL_NETWORKS` (`auth/local-networks.ts`) makes the host count as this computer.

`server/scripts/` holds ad-hoc probe/diagnostic scripts against a real dish (run with `npx tsx`); they are not part of the build or tests.
