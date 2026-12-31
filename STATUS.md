# Project status

> Last updated: 2026-12-31. For the feature list and to-do items, see [README.md](./README.md).

## Recently completed

### Docker image renamed to `dishywarden/dishywarden` (2026-12-31)

- The image now lives under the Docker Hub account `dishywarden`. `0.11.2` and `latest` were copied, not rebuilt: same index `sha256:9e61632c…`, amd64 and arm64.
- READMEs (7), manual §3.4, `compose.yaml` and `CLAUDE.md` use the new name. The old `zleo8759/dishywarden` still exists but gets no new versions. The GitHub repository keeps its address.

### Screenshots of remote login and QR sign-in (2026-12-30)

- Two more images per language in `docs/images/` and the 7 READMEs: `remote-login.png` (settings with the QR code and the sign-ins) and `sign-in.png` (the sign-in page at phone size). `shoot.mjs` takes them with the others; `SL_SHOT_ONLY=remote-login,sign-in` takes just those.
- The demo never contacts the cloud server, so the browser gets made-up answers for the address, token and clients. The QR code holds the same made-up link and signs in nowhere.

### "Data security" section in the READMEs (2026-12-30)

- All 7 READMEs: the privacy paragraph became a section of its own: what stays local, what the heartbeat holds, what is sent only when switched on, access from other devices, the relay, what the user has to protect, deleting data.
- Every statement was checked against the code (`heartbeat/payload.ts`, `heartbeat/contacts.ts`, `paths.ts`, `auth/`, `relay/`). SSH and SMTP passwords and the API token are not encrypted in the database (only the keys of paired sites are), and the section says so.
- User manual: §1 said nothing is sent by default, and §13.4 described a switch and a server address for heartbeat reporting that no longer exist. Both now match the program.

### Docker image, on Docker Hub (2026-12-30)

- **Requested**: run in Docker, publish as `zleo8759/dishywarden`. `Dockerfile` (Node 22 on Debian 12, user `node`, amd64 and arm64, with ping and traceroute for the probes), `.dockerignore`, `compose.yaml`; manual §3.4 and a short section in the 7 READMEs. The JavaScript in the image is not obfuscated.
- **Host networking on Linux** is the documented default: requests keep their real address, so the access rules need no change.
- **Published port** (Docker Desktop): the host's browser arrives from the container gateway and counted as the LAN, so nothing could be set up. New `LOCAL_NETWORKS` (`auth/local-networks.ts`; addresses, CIDRs or `gateway`): these count as this computer. Empty by default, never guessed: it is safe only with the port published on `127.0.0.1`. With it set, the LAN switch is hidden and refused, since listening on the container's loopback would shut everyone out.
- Containers are install kind `manual`: they report a new version but never update themselves.
- **Verification**: license, lint, format, typecheck, 387/387 tests. amd64: both modes (local routes 200 from the host; 403 without `LOCAL_NETWORKS` and from a neighbouring container; foreign Host and Origin 403; not reachable on the LAN address with host networking), settings kept after the container is replaced, stop in 1 s, health check, ping and traceroute as `node`, data from the mock dish, settings page in Chromium. arm64 started under QEMU. Not run: Docker Desktop, real arm64 hardware, a real dish.
- **Published**: `zleo8759/dishywarden` `0.11.2` and `latest` (index `sha256:9e61632c…`, amd64 and arm64, 89 MB each to download), built from commit `4bc143a` (PR #23). It is 0.11.2 plus the Docker changes, so newer than the `v0.11.2` tag. Pulled back without signing in: both start, serve the page and report healthy (arm64 under QEMU).

### READMEs and screenshots brought to 0.11.2 (2026-12-30)

- **READMEs** (7 languages): remote login added to the features, the cloud relay to "Several sites". The privacy paragraph said nothing is sent unless notifications or heartbeat monitoring are on; the heartbeat is always on, so it now names what goes out by default: the encrypted heartbeat (device ID, IP address), satellite orbits from CelesTrak, the update check on npm.
- **Screenshots**: all 21 in `docs/images/` taken again from the 0.11.2 build (they showed 0.9.1). The demo ran with `run.mjs --serve` in `node:22-bookworm-slim`, with three shooter containers at once.
- **Limit**: the satellites page shows the bundled ephemeris, 27 days old and in red: CelesTrak refused another download from this address within 2 hours.
- **Verification**: license headers and `format:check` pass; every page looked at in every language.

### Release 0.11.2 (2026-12-25)

Contents: every entry since 0.11.0 (0.11.1 was only built, never published). Headline: remote login with one API token, through the cloud relay, which is now open.

- **Release notes**: `dist-pack/release-notes-0.11.2.md`. They begin with what changes on update: remote login starts off unless an account or agent mode was in use, so other devices on the LAN are shut out until it is switched on at the computer itself; the administrator account is gone; other devices only view.
- **GitHub release** [v0.11.2](https://github.com/zleo8759/dishywarden/releases/tag/v0.11.2) "DishyWarden 0.11.2" (tag on `main` at `c8489dc`, CI green): 5 full packages, 2 main packages, 5 platform packages, `SHA256SUMS-linux.txt` (covers all of them, Windows too). The digests on GitHub match the local files. All packages hold the same 4469 app files.
- **npm**: `dishywarden@0.11.2` is `latest` (174 files), visible about 8 minutes after publishing. Published without `optionalDependencies`: the `dishywarden-platform-*` packages do not exist on npm, and anyone could register those names. So npm installs on Windows and macOS have no start at login, as with 0.11.0. The published 0.11.0 still names `sl-monitor-platform-*`.
- **Download page** (`cloud.dishywarden.com/downloads/`): from 0.9.0 to 0.11.2, files served by GitHub.
- **Verification** after publishing, in clean Linux containers with the public files: a 0.11.0 portable package and a 0.11.0 npm install each updated themselves to 0.11.2 (6 s and 12 s); the Linux x64 package starts, restarts and stops without Node.js installed; a new npm install starts and reports 0.11.2. The 5 full packages downloaded from the public addresses match their checksums. The Windows package was run by the user, with sign-in by QR code and from the LAN.
- **Not run**: macOS and Linux arm64 packages.

### better-sqlite3 pinned to 13.2.0 for the portable packages (released in 0.11.2)

- **Why**: an app starts only with a `platform/` of the same better-sqlite3 version, and packaging took whatever was newest in `^13.0.0`. All Windows packages from 0.9.0 to 0.11.0 carry 13.2.0; only `package-lock.json` was behind (13.0.3).
- `package-lock.json` is now at 13.2.0, and `buildPortableApp` installs exactly the version found there or stops. The declared range stays `^13.0.0` on purpose: portables of 0.11.0 refuse to update themselves to a version that declares other dependencies. npm installs and self-updates take the newest 13.x with its own native module, where the two always match.
- Checked: the published 0.11.0 package for Linux starts, restarts and stops with only `app/` replaced. This corrects the earlier warning that replacing only `app/` could stop an install from starting; that holds for a future change of the pinned version.
- 0.11.2 was installed on a Windows computer by the user and runs (shown as portable).

### Shorter texts in the settings; sign-in list in pages (released in 0.11.2)

- **Requested**. Explanations on the settings page are cut to a sentence or two in all 7 languages; those that only repeated a title or described the code are gone. Kept: what a switch cuts off, value ranges, and that the token is a secret. "Only one group is active at a time" was no longer true.
- **Connections and sign-ins** is paged on the client, 10 rows each (clients first, then the last 200 sign-ins); the cloud connection heads every page.

### API token and QR code replaced on schedule (released in 0.11.2)

- **Requested**: a new token and QR code by itself, every 7 days unless set otherwise; the QR code hidden until asked for.
- `auth/token-rotation.ts` looks once a minute whether the period is over, so a computer that slept catches up. `PUT /api/agent/access { rotateDays }` (0 to 365, 0 = never), this computer only; the state has `rotateDays` and `nextRotateAt`. A token from before the update counts from the first start after it; changing the period starts it anew. The open settings page follows within 15 s.
- **Signed-in clients stay**: sessions and paired keys do not depend on the token. Consoles that send the token itself (agent method on the LAN) would have been cut off each week, so one that used a token keeps reading with it from the same address (`auth/consoles.ts`, 30 days without use at most); it can neither sign in nor pair. Regenerating by hand and "sign out everywhere" still end everything.

### 0.11.2 Windows package (built 2026-12-24, released 2026-12-25)

- Built like 0.11.1 below, with the two entries above. The packaged program was tested on Linux: starting on the data of 0.11.1 (token, remote login and LAN switch kept, 7 days from that start), scheduled replacement, sign-in, LAN switch, paged list. Not run on Windows.

### 0.11.1 Windows package (built 2026-12-24, not published)

- Contains the three entries below up to "Remote login with one API token". Built on Linux with the steps of `pack-exe.mjs`: official `node.exe` v22.23.5 (checksum verified), launcher compiled with Mono.
- better-sqlite3 in this package is 13.2.0, as in every portable package since 0.9.0 (see the entry on the pinned version).
- The packaged (obfuscated) program was tested on Linux with its own SQLite module: start, restart, stop, LAN switch, remote sign-in, charts. Not run on Windows.

### Switch for sign-in from the local network (released in 0.11.2)

- **Requested**: a switch under remote login that sets `HOST` to `0.0.0.0` when on and `localhost` when off.
- `listen.ts` moves the listener of the running server, no restart; the request that asks for it is answered. Off also ends open connections from the network, not those through the relay. `HOST` in `config.env` is replaced (other lines and the 0600 mode stay), and in the environment, which an update hands on. If saving or binding fails, everything goes back. `::1` has a listener of its own that never moves.
- `PUT /api/agent/access { lan }`, this computer only; the state has `lan` and `lanUrls` (container and VM network cards left out). An install that has `HOST=0.0.0.0` shows the switch as on. A `HOST` set in the environment outside `config.env` still wins at the next start.

### Faster over a slow link; one position for all browsers (released in 0.11.2)

- **Reported**: through the cloud relay, on a line losing about 20 % of its packets, the page timed out and the latency chart was slow to appear.
- **Static files** (`static.ts`): text is sent gzipped (compressed once, kept in memory). Pages and stylesheets are served with `?v=<content hash>` on the files they refer to; an address with the current hash is cached for a year (`immutable`), everything else still revalidates, now by ETag. Nothing changes in `web/`; an upgrade changes the hashes, so new pages never run old scripts.
- **API** (`compression.ts`): JSON answers from 1 KB are gzipped, except under paths that can carry tokens or keys (BREACH). Timeline values are rounded to what the charts show.
- **Latency chart**: the satellite switches were asked for only after the curves had arrived, and both were waited for. Now asked together; the curves show first, the ticks follow.
- **Position**: a browser signed in from elsewhere uses the position set on the host, never its own (`localStorage`, geolocation), and cannot enter one. Without one on the host it says where to set it. At the host itself nothing changes.
- **Signing in by QR code**: on a slow link the page showed an empty token field while it was signing in, and one lost request dropped the token. It now shows "signing in", retries by itself, and offers the form only when the token is refused. The token stays in the address until the server has answered. These sessions are remembered.
- **Sign-in QR code** (reported missing): opened by a button at the host (shown by default for a day, then hidden again on request). The settings page stopped asking for the relay's state at the first "waiting", so a link that became ready later never appeared; it now asks until the link can be opened (5 minutes at most).

### Remote login with one API token (released in 0.11.2)

- **Requested**: no administrator name and password; switching remote login on makes an API token, which is the credential; no separate switch for the cloud server; the clients in one list; the API token card moved under remote login.
- **One token**: the token agent mode already had (`agent_token`). `PUT /api/agent/access { remote?, regenerate? }` (this computer only) sets the switch or replaces the token, which the first start makes. A browser trades it for a session (`POST /api/auth/login { token, remember }`), another DishyWarden for a key of its own (`POST /api/remote/pair { token, … }`), so each shows in the list and can be signed out alone. Regenerating signs out all of them. Off refuses every client outside, but keeps token and pairings.
- **Removed**: the account, Google Authenticator, recovery codes, the 10-minute code before changes from outside (step-up), the account lockout, `totp.ts`, `password.ts`. **This lowers the protection**: the token alone lets anyone view everything from the internet (changing is refused, see below). In exchange it is long and random, limited per address, only taken over HTTPS, and sign-ins from outside still alert.
- **Cloud relay** follows the switch. A cloud server without the relay answers 404 (`relay.notOpen`): shown as "waiting", retried, no tunnel-down alert. The same for a dish that has not answered.
- **From 0.11.0**: a bound account turns into remote login on, with a token (`migrateRemoteLogin`); sessions and pairings go on, the relay stays as it was set. The tables `auth_user` and `auth_recovery_code` are left in place, unused, so a rollback still works.
- **No agent mode switch; off means this computer only** (asked for next): everyone but this computer needs the token and remote login on, on the LAN too. `agent_mode` is read once: where it was on, remote login starts on. **Changes behaviour on update**: elsewhere it starts off, so LAN browsers and consoles are shut out until it is switched on at the computer itself (or with `curl` there, see the manual), and then need the token.
- **Sign-in link and QR code** (asked for next): `<relay address>/login.html#token=…`, on this computer only. The fragment is not sent to any server; `login.js` takes it out of the address and the history at once and signs in. Drawn on the page by `qrcode.js` (back for this). Opens by itself after switching on, hidden otherwise. Pasted as the address when pairing, it fills in the token.
- **One list** (asked for after a first look): the cloud connection, the clients and the log share one table with a type column. A problem with the connection shows in its row; certificate, traffic and change of address open under **Details**. Of the log only successful sign-ins are listed (`GET /api/auth/log?event=login`), 10, or 50 on request; the other events are still recorded.
- **Remote access only looks** (asked for next): `admin` routes answer this computer only, whatever a LAN or outside request presents, so the token no longer gives control. The page has no settings and no changing buttons there and shows "view only". Paired keys are `read` only; those of 0.11.0 with `admin` lose it. Removed with it: changing a paired site's settings from the console (`site-routes.ts`, `site-settings.js`) and the log and alert of settings changed from outside (`config-audit.ts`). A console no longer activates the site's device group; it must be active there.
- **Layout, and phones** (asked for next): the link and the token are fields with the QR code beside them, the list has icons, the browser of each sign-in and one time column. On all pages at 640 px and less: fields are 16 px (iOS zoomed in on tapping), buttons at least 36 px high, tables no longer scroll sideways (`phone-fit`, `phone-rows` in `app.css`), and the chart's time labels do not overlap. Checked at 390 px in Chinese and 360 px in German on every page with demo data, in Chromium's phone mode; not on a real phone or Safari.
- **Not compatible**: a 0.11.0 console cannot pair with a site of this version, nor the other way round. Existing pairings keep working for reading; changing settings on a 0.11.0 site from a new console fails once its 10 minutes are over. The relay is not open yet, so no such pairs are expected.
- The page sends its language when it opens; from outside this was logged and alerted as a settings change. No longer.
- **Verification**: license, lint, format, typecheck, audits and all unit tests; every text in 7 languages. In a real browser (Linux, Chromium): switch on, token shown masked, wrong and right token from outside, no switches or token shown there, two clients listed, one signed out, switched off. The relay itself was not tried against the live cloud server.

### Transition package: `sl-monitor` 0.10.2 moves old installs to `dishywarden`

- Installed copies up to 0.10.1 look for updates under the npm name `sl-monitor`, so they never saw `dishywarden`. `sl-monitor@0.10.2` is the present program under the old name; it looks for its own updates under `dishywarden` (`updatePackage` in `update/index.ts`). With automatic updates on, an install moves in two steps without user action: 0.10.1 → 0.10.2 → `dishywarden`.
- **Package** (`npm run pack && npm run pack:transition`, `scripts/pack-transition.mjs`): the portable updater of 0.9.0 – 0.10.1 takes only a package with exactly its own dependencies, so this one leaves out `undici` (the script checks the list against the registry). Without `undici`, `collector/heartbeat.ts` uses the built-in fetch, without the IPv6 preference.
- **npm installs** (`renameNpm` in `scripts/update.mjs`): installs `dishywarden` beside `sl-monitor`, starts it, sets up start at login again if it was on, then removes `sl-monitor`. If the new one does not start, it is removed and the old one started. The command is then `dishywarden`; own scripts that call `sl-monitor` must be changed.
- **Portable installs** keep their folder and `SL-Monitor.*` launcher.
- **Limits**: portable installs of 0.8.6 (checked) and probably older ones have other dependencies and refuse the package: they need a new portable package once. With automatic updates off, "Upgrade and restart now" is needed twice.
- **Published** 2026-12-23, `latest` after about 6.5 minutes. The tarball is identical to the stage (174 files). The code is on branch `sl-monitor-transition`.
- **Verification**: license, lint, format, build, 388/388 tests, `test:update`. In clean Linux containers against the real registry, a real 0.10.1 portable package and a real 0.10.1 npm install each reached `dishywarden` 0.11.0 by themselves (67 s and 34 s, with the first check moved forward). Against a local registry with a `dishywarden` that does not start, the npm install went back to 0.10.2. Windows, macOS and the start-at-login step were not tested.

### Open: 0.11.0 portable does not start on a Windows computer (reported 2026-12-23)

- `Service startup timed out`: the service did not report ready within the 20 s of `scripts/service.mjs` and was stopped. It did not exit by itself. Suspected, not confirmed: a slow first start while Defender scans the files. Waiting for `server.log` and a second attempt.
- An upgrade that runs into this puts the previous version back and is not retried automatically.
- **Changed (released in 0.11.2)**: `scripts/service.mjs` waits 45 s instead of 20. The Windows launcher stops the whole command after 60 s, also in older installs whose launcher an upgrade does not replace, so the extra time given for a database conversion (up to 30 s) now ends 55 s after the command began; the service is left running as before.
- `server.log` now has `[start]` lines (loading begins, program loaded, ready, with seconds), so a slow start shows where the time went.
- **Verification** (Linux, start delayed on purpose): 25 s starts, which the old limit stopped; 60 s is stopped at 45 s; 40 s and then a 25 s database conversion returns at 55 s with the service left running. License, lint, format, typecheck, build, 388/388 tests, `test:service`, `test:update` pass. Not tried on Windows; the cause of the report is still not confirmed.
- A later attempt on that computer did start, which fits a slow first start; `server.log` was not seen.
- **Launcher without a default browser** (same computer: "已启动，但无法打开浏览器"): `launcher.cs` now tries Edge, Chrome and Firefox by name before it shows the address. Compiled with Mono as C# 5; not run on Windows.

### Launchers renamed from `SL-Monitor.*` to `DishyWarden.*`

- New portable packages carry `DishyWarden.exe` / `DishyWarden.command` / `DishyWarden.sh`. READMEs (7 languages), the `README.txt` in the packages and the user manual follow. Applies from the next release.
- **Older installs**: an upgrade replaces only `app/`, so they keep their `SL-Monitor.*` launcher, which works unchanged; shortcuts to it stay valid. `uninstall` removes launchers of both names. The manual says so.
- **CloudServer** (PR #1, deployed 2026-12-23): `install.sh` / `install.ps1` accept packages with either launcher and stop a running version through whichever launcher it has; `publish-client.mjs` accepts `dishywarden-*` and `sl-monitor-*` files; the download page shows the real file names. It had to be live before a version with the new names is published: the previous installers reject such packages as incomplete.
  - Bug found on the way, fixed in the same PR: `install.sh` never switched to the new version on an upgrade. `mv -f current.tmp current` follows the `current` link and puts the new link inside the old version's folder. Reproduced with the script live until then (0.10.1 → 0.11.0 stays on 0.10.1). With the fix, 0.11.0 → a package with the new names switches, stops the old service and starts the new one. Self-test `downloads-selftest` 13/13. `install.ps1` and macOS were not run.
  - **Deployment check** (`ops/deploy.sh`, exit 0; `ops/selftest.sh` 33/33 before it, incl. heartbeat 139, relay 54, downloads 13):
    - Unchanged from before: `/readyz`, `latest.json`, `latest.tsv`, `/downloads`, `/` and the certificate. The relay is still off (404 "relay not enabled").
    - The live `install.sh` equals the repository's, and upgraded 0.11.0 to a package with the new names in a clean container.
    - Real clients' heartbeats get 200; no container restarted; Caddy was not touched.
    - The previous image is kept on the VPS as `slcloud-node:before-pr1` for a rollback.
    - Linux users who upgraded with the old `install.sh` may still run their first version. Running the one-line install again fixes it.
- Unchanged: `SL_MONITOR_*` environment variables, the `SLMonitor` autostart entry on Windows, `~/.config/sl-monitor/`.
- Verification: lint, format, license headers, `test:platform`, `test:autostart`, `test:uninstall` (now with both launcher names). Linux x64 and macOS arm64 packages built; the Linux one passed its smoke test. A 0.11.0 folder with only `app/` replaced starts, answers `status` and uninstalls completely through `SL-Monitor.sh`. `pack:exe` was not run (needs Windows).

### Portable upgrades install the new version's dependencies

- Before, a portable install refused to upgrade when the new version declared other dependencies, because it has no npm. npm installs always got theirs from `npm install -g`; that path is unchanged.
- **`scripts/update.mjs`, portable mode**: downloads npm 10.9.11 from the registry (version and sha512 pinned in the script), runs `npm install --omit=dev --ignore-scripts` in `app.new` while the service still runs, then swaps. npm and its cache are deleted afterwards. Dependencies are refreshed on every upgrade, also when the declared ranges are the same.
  - Install fails, same ranges: the present `node_modules` is kept and the upgrade goes on.
  - Install fails, other ranges: given up; the service is not stopped.
  - The new version does not start: the previous one comes back with its own libraries.
  - Another platform interface version still needs a new portable package. A newer `better-sqlite3` does not: its own prebuilt module is used.
- **`update/index.ts`, `web/index.html`**: when the updater ends without a restart, `upgrading` is cleared (before, "Upgrade now" did nothing until a restart) and the settings page shows the failure at once instead of after 15 minutes.
- **Takes effect after the next release**: an upgrade is run by the installed version's `update.mjs`, so 0.11.0 portables still refuse if the next release changes the dependencies.
- **Verification**: `npm run check` steps 387/387, frontend audits, new `npm run test:update` (5 cases; needs network). In containers, through `POST /api/update/apply` and a local registry: a real Linux x64 portable package and a real npm install each upgraded to a version with one more dependency (portable: about 2 s of downtime); with a library that does not exist, the portable kept running and reported why. Not tested on Windows or macOS; the page change was not looked at in a browser.

### Packages renamed from `sl-monitor-*` to `dishywarden-*`

- The downloadable archives, the folders inside them, the source archive, the `dist-pack/` stage and the platform packages are now named `dishywarden-<version>-…` / `dishywarden-platform-<os>-<arch>`. Applies from the next release; 0.11.0 keeps its names. User manual updated.
- `scripts/platform.mjs` still accepts a `platform/` folder named `sl-monitor-platform-*`. A portable upgrade replaces only `app/`, so without this an upgraded 0.11.0 install would not find its SQLite module.
- Unchanged: `~/.config/sl-monitor/`, `sl_monitor.db`, the autostart identifiers and the `sl-monitor-server` workspace.
- **Before the next release**:
  - Try `npm run pack:exe` and `DishyWarden.exe` on Windows: neither has been run since the rename.
  - The `dishywarden-platform-*` packages named in `optionalDependencies` are not on npm: publish them before the main package, or leave them out with `SL_PACK_NO_PLATFORM_DEPS=1`.
- Verification:
  - Lint, format, license headers, `test:platform` (new case: a `platform/` with the old name), `test:autostart` and `test:uninstall` pass. The unit tests were not rerun (no server code changed).
  - Linux x64, macOS arm64 and source packages built with the new names. In clean containers the Linux package starts (its first run, in parallel with another unpack on a loaded disk, hit the 20 s start limit; two reruns alone took under 2 s), and a 0.11.0 folder with only `app/` replaced starts too.
  - `pack:exe` was not run (needs Windows).

### Old name removed from the `User-Agent` headers and the `restart.bat` window title

- The two outgoing `User-Agent` headers (`api/routes.ts`, `tle/fetcher.ts`) and the window title set by `restart.bat` now say `DishyWarden` instead of `SL-Monitor`. Not in 0.11.0; ships with the next release.
- Verification: lint, format, typecheck and unit tests pass. `restart.bat` was not run (needs Windows).

### Release 0.11.0 (2026-12-22)

Contents: every entry since 0.10.1. Headline: remote access (login, access control, relay, pairing). The cloud relay is still off (rollout step 2), and the release notes say so.

- **Version**: `package.json` / `package-lock.json` 0.11.0 and the user manual's version line. The server workspace stays at 0.7.0.
- **Missing dependency fixed**: `collector/heartbeat.ts` imports `undici` (since "Cloud registration prefers IPv6"), but it was only a transitive dev dependency (Fastify does not bring it in). A clean install failed at start with `ERR_MODULE_NOT_FOUND`. The npm package `dishywarden@0.10.1` imports it without declaring it too. `undici` `^6.29.1` is now declared in the root and server `package.json`.
- **Why nothing caught it**: the tests and the `pack:linux` smoke test run inside the repository, where Node finds the root `node_modules`. Smoke tests of a package must run outside the repository.
- **Verification** (`node:22-bookworm-slim`): license, lint, format, typecheck, build, 387/387 tests, `test:package`; `test:uninstall` and the frontend audits (run before the `undici` change). In clean containers without the repository: the npm package installs globally and starts, and the Linux x64 portable package starts on data created by the 0.10.1 one.
- **Packages** in `dist-pack/`: Linux and macOS x64/arm64 (full and platform), main package, source archive, npm stage. Not smoke-tested: Linux arm64 and macOS.
- **Release notes**: `dist-pack/release-notes-0.11.0.md`.
- **GitHub release** [v0.11.0](https://github.com/zleo8759/dishywarden/releases/tag/v0.11.0) "DishyWarden 0.11.0" (tag on `main` at `2ee3e02`, CI green): 4 full packages, 2 main packages, 4 platform packages, `SHA256SUMS-linux.txt`. The digests GitHub reports for all 10 packages match the local files.
- **Windows packages** `sl-monitor-0.11.0-win-x64.zip` and `sl-monitor-0.11.0-platform-win-x64.zip`, built on Windows and added to the release with `SHA256SUMS-windows.txt`. Checked before uploading: version 0.11.0, `undici` declared and present, the same 4462 app files as the Linux package (only the obfuscated JS differs), x64 `node.exe` and `better-sqlite3.node`, and the platform package equal to the full one without `app`. The digests on GitHub match. Not run here.
- **npm**: `dishywarden@0.11.0` is `latest` (main package only, 174 files). The downloaded tarball is identical to the stage; installed from the registry in a clean container, it starts and reports 0.11.0.
- **Open**:
  - The npm package's `optionalDependencies` name four `sl-monitor-platform-*` packages that were unpublished on 2026-12-02. Installing still works.
  - Old name still visible in archive and launcher file names (archives: renamed for the next release, see above).

### Cloud heartbeat: a refused device ID backs off and says why

The cloud server binds the first device secret it sees to a device ID. Since 0.10.0 the device ID follows the dish. So when a second install reports the same dish, or an install is reinstalled, its secret no longer matches and every register gets 401 "device authentication failed". The live cloud server had thousands of these from a few clients since 2026-12-10. Those clients retried every interval, and the page only said "Report failed".

- **Client** (`heartbeat/auth-lock.ts`, `collector/heartbeat.ts`):
  - A device ID refused with that 401 (on register or heartbeat) is tried again only every 30 minutes; other device groups keep reporting. Saving the push settings (`PUT /api/config/heartbeat`, which calls `registerNow`) tries at once. Other 401s (e.g. a clock out of range) are not held back.
  - `GET /api/config/heartbeat` returns `status.authLocked` = `{ deviceId, since, retryAt }`.
  - The cloud card explains the refusal and what to do: keep one install per dish, or ask the operator to clear the binding. The settings summary says "Refused: device secret mismatch". Strings in 7 languages.
- **Cloud** (`../CloudServer`, `server/heartbeat.js`, `server/server.js`): the `heartbeat_rejected` log line for a secret mismatch now carries `device_code` and `had_secret`, so the operator can tell which device to clear. The response is unchanged. RUNBOOK explains how to read the line and when clearing helps.
- Docs: user manual §13.4 and a troubleshooting row.
- **Verification**:
  - `npm run check`: 387/387 (3 new tests for the lock). `audit-markup` and `audit-frontend` pass.
  - Cloud self-test 139/139 (3 new): the 401 log names the device and whether a secret was sent; the response has only `error`.
  - End to end, 14/14: the real cloud server, a mock dish and two built installs on the same dish.
    - A binds the ID. B, with a fresh database, is refused, shows the device ID and a retry in 30 minutes, and the cloud log names the ID.
    - Over 40 s with a 10 s interval, B tried once.
    - Saving tried at once and reported the 401.
    - After the operator cleared the binding, saving bound B, the refusal disappeared and B's heartbeats were accepted.
  - The card was not looked at in a browser.

### Remote access: cloud server deployed, relay still off (rollout step 1 of 2)

The CloudServer work of phases 3a/3b is live on `cloud.dishywarden.com` (2026-12-22), in two steps so the new Caddy runs on its own first.

- **Step 1 (done)**: the self-built Caddy with caddy-l4, the `relay` container and the new `node` image, with the relay switched off by `RELAY_DOMAIN=` (empty) in the VPS `.env`. In `docker-compose.yml`, `node` and `relay` now read `${RELAY_DOMAIN-…}`, so an empty value means off; Caddy keeps `:-` so the Caddyfile stays valid. With the relay off, `POST /api/v1/relay/register` returns 404 "relay not enabled" and the relay logs `relay_disabled`.
- **First attempt failed, rolled back**: Caddy restart-looped with `exec /usr/bin/caddy: operation not permitted`. The xcaddy build leaves the file capability `cap_net_bind_service=ep`. The stock image has `=p`. With the compose hardening (`cap_drop: [ALL]` + `no-new-privileges`), the kernel refuses to run a file with the "e" bit. The phase 3 end-to-end runs had no hardening flags, so they missed it. The site was down for under a minute (04:08–04:09 UTC) and was restored from the pre-deploy backup. Fix: `Dockerfile.caddy` sets `=p` again. New `ops/caddy-image-check.sh` runs the image with the production hardening flags and checks four things: that it runs, that the layer4 modules are present, that the Caddyfile validates, and that it listens on 80/443. It fails on the old image.
- **`ops/deploy.sh` builds locally**: the 1-core, 1 GB VPS can't afford the ~10-minute Go build. The script now:
  - checks that the local and remote CPU architecture match;
  - runs `docker compose build caddy node` locally, then `caddy-image-check.sh`;
  - sends only the images whose creation time or layers differ (`docker save | ssh docker load`);
  - rsyncs the code and runs `compose up --no-build`.

  `DEPLOY_SSH_KEY` selects the ssh key and `DEPLOY_BUILD=remote` keeps the old path. RUNBOOK §5 is updated.

- **CloudServer on GitHub**: `git@github.com:zleo8759/CloudServer.git`. Both repos push with the `dishywarden_deploy` key (`core.sshCommand`).
- **Verification**:
  - Before the deploy, a baseline was recorded on IPv4 and IPv6: `/healthz`, `/readyz`, the heartbeat public key (hash), `/downloads/latest.json`, `/` and the certificate.
  - After the deploy all of them are unchanged. The existing Let's Encrypt certificate was kept.
  - Real clients' heartbeats still get 200 and the access log is still written. No container has restarted and Caddy logs no errors.
  - Before going live, the full new compose ran locally with production settings, relay off.
  - A second run through the new `deploy.sh` exited 0. Nothing needed sending or restarting, so the image-sending path has not been exercised yet.
  - Today's backups, the replaced images and the build cache were removed from the VPS afterwards; older backups are kept.
- **Seen, not caused by this**: `POST /api/v1/devices/register` has returned 401 thousands of times since 2026-12-20, from a few clients. Probably a client with a wrong device secret; not investigated.
- **Step 2 (planned, about 2026-12-29)**:
  - DNS: add `*.relay.cloud.dishywarden.com` A/AAAA records, grey cloud, plus a CAA record.
  - VPS `.env`: remove `RELAY_DOMAIN=`, set `ZEROSSL_API_KEY` and `ADMIN_TOKEN`.
  - Run `deploy.sh`, then `ops/preflight.sh`.

### Remote access phase 4b: the settings of a paired site, and `remote_config_changed`

Phase 4b of `docs/superpowers/plans/2026-12-18-remote-access.md`. The plan's 4b notes have the details and deviations.

- **Site settings view** (client):
  - A "Settings of" picker on the settings page lists this computer and every site paired through the relay.
  - With a site picked, the existing forms send their requests to `/api/agent/remote/<group>/site/<path>` (`api/site-routes.ts`). This server sends them on with the pairing's key over the pinned connection, and passes the reply back.
  - The forwarded settings are alert rules, probes, notifications, the cloud heartbeat and retention. The sections that belong to this computer are hidden: device connection, remote access, observer position, service and updates.
  - A banner names the site and shows how long its code is valid; it says "view only" for a read-only pairing. If the site cannot be reached it shows why, with a Retry button, and the forms are hidden.
  - Leaving the settings page goes back to this computer.
- **Route allow list**: `SITE_ROUTES` exists in `core/api.js` and in `site-routes.ts`, and a unit test keeps the two equal. Any other route gets 403 `site.notAllowed` and is never sent.
- **The site's step-up**: the site's `auth.stepUpRequired` is passed on as `site.stepUpRequired`. The step-up dialog then asks for the SITE's code and names the site; the code goes to the site's `/api/auth/step-up`, and the change is retried.
- **`remote_config_changed`** (site, `auth/config-audit.ts`): every successful remote-zone `admin` change, by a signed-in administrator or a paired key, is written to the audit log as `config_changed`. The entry records the route, the top-level field names (never values), the `:id` and the client name. An info alert is raised once per person or client per 10 minutes. Tests and "run now" actions do not count. The sign-in log shows the area changed and by which client.
- Strings in 7 languages; alert texts regenerated.
- **Verification**:
  - `npm run check`: 384/384 (4 new tests):
    - the page and server route lists match;
    - allowed and refused routes;
    - the proxy against a fake site (key, query string, the site's errors passed on, step-up renamed, unlisted routes never sent, unknown group);
    - the audit and alert (field names only; refused, test, LAN and local requests not logged; one alert per series).

    `audit-markup` and `audit-frontend` pass.

  - Docker end to end, 29/29: the 4a run plus 9 site-settings steps through the real relay:
    - the site's alert rules read and changed;
    - a step-up expired to 11 minutes, so the site asks for its code; a wrong code is refused and the right one lets the change through;
    - an unlisted route is refused;
    - the site's audit log has the two changes with field names and client name, and one `remote_config_changed`;
    - a read-only pairing can view but not change.
  - UI checked in zh/en/de screenshots: picker, banners (normal, read-only, unreachable) and the site step-up dialog. The scripted checks confirmed the save was retried after the code and sent to the site, that the local sections were hidden and nothing about the observer position was sent, and that leaving the page returns to this computer.

### Remote access phase 4a: pairing a client with a site through the relay

Phase 4a of `docs/superpowers/plans/2026-12-18-remote-access.md` (implementation notes and deviations are in the plan). 4b adds the "site settings" view and `remote_config_changed`.

- **Site side**:
  - **Pairing and keys** (`auth/api-keys.ts`, `api/remote-routes.ts`, `auth/remote-auth.ts`): `POST /api/remote/pair` (public, HTTPS, login limits, authenticator code only) issues `dwk_<keyId>_<secret>` (SHA-256 stored, 1 year or no expiry) with `read` or `read`+`admin`.
  - **Key access** (`access.ts`): Bearer requests are judged by the key alone. `auth.keyRevoked` (401), `auth.keyScope` (403, also on the LAN), and a 10-minute step-up for remote `admin` requests (`POST /api/auth/step-up` with Bearer; pairing counts as one).
  - **Key list**: `GET /api/remote/keys` and `DELETE /api/remote/keys/:id` (admin) list keys and revoke them. `POST /api/remote/unpair` (read) revokes the caller's own key. Removing the account revokes every key; a password change clears step-ups. Audit events: `paired` and `key_revoked`.
  - **Relay connections**: they no longer accept `x-agent-token`, in HTTP and in the WS handshake.
  - **Settings**: the relay card shows the certificate key fingerprint, and a "Paired clients" card lists the keys.
- **Client side**:
  - **Transport** (`grpc/agent-transport.ts`): `node:https` with a public CA check, then the SPKI pin. There is no keep-alive and no TLS session reuse, so every request checks the certificate.
  - **Pairing** (`api/agent-pair-routes.ts`): the server probes the certificate, then pairs with the pin fixed. The key stays on the server: 15 minutes in memory under a `pairingId`, then sealed into the device group as `agentUrl`, `agentKey`, `agentKeyId`, `agentKeyScopes` and `agentPin`, settable only through a pairing. Unused pairings are revoked. Deleting or re-pairing a group gives its key back.
  - **Data** (`grpc/agent-providers.ts`, `grpc/agent-live.ts`): requests carry `x-device-id` (LAN too). A relay group must already be active on the site. The site's `/ws` `metric` pushes (at most 3 s old) replace status polls, and polling resumes while they are down. Gaps over 10 s are backfilled from `/api/history` (up to 24 h).
  - **Pin mismatch**: a changed key is refused and raises `relay_pin_mismatch` (critical, device scope). The device list shows it with "check and trust again" (`POST /api/devices/:id/agent-pin`, which accepts only the key just seen).
  - **Connection test**: it names `agent_cert_untrusted`, `agent_pin_mismatch`, `agent_key_revoked` and `relay_site_offline`.
  - **Device form**: it has a LAN / cloud-relay switch with the three pairing steps. Strings are in 7 languages, and the alert texts were regenerated.
- **Verification**:
  - `npm run check` in `node:22-bookworm-slim`: 380/380 tests. The 10 new tests cover:
    - key scopes and step-up;
    - revoke, expiry and account removal;
    - pairing limits;
    - pinned transport and untrusted CA;
    - pairing routes (a wrong pin sends no password, forged relay fields are ignored, the key is sealed, a pairing is used once);
    - data with key, backfill and push instead of poll;
    - the pin-mismatch alert and trusting again;
    - delete unpairs.

    `audit-markup` and `audit-frontend` pass.

  - Docker end to end, 20/20: Caddy (caddy-l4) → relay → tunnel → a built site with a Pebble certificate from ACME, and a second built DishyWarden as the client. The run covered:
    - probe and pair, data and WS pushes through the relay;
    - a 25 s relay outage backfilled with 21 samples;
    - the agent token refused through the relay;
    - a new site key refused and alerted, then trusted again;
    - a revoke on the site closing the push connection within 55 s, with the test naming `agent_key_revoked`;
    - read-only re-pairing;
    - delete revoking the key;
    - no key or password in the client log.
  - UI checked in zh/en/de screenshots: the pairing steps, a paired group, the mismatch badge, the paired-clients card and the fingerprint line.

### Remote access phase 3b: certificates, certificate watch, alerts, quota and relay admin

Phase 3b of `docs/superpowers/plans/2026-12-18-remote-access.md` (implementation notes and deviations are in the plan). The cloud side is in `../CloudServer`.

- **Certificates** (`relay/acme-protocol.ts`, `relay/acme.ts`): a small RFC 8555 client on `node:crypto` (no npm dependency) gets the relay hostname's certificate over HTTP-01 through the tunnel. Let's Encrypt first; ZeroSSL when Let's Encrypt says `rateLimited` or after 3 other failures in a row; renewals go to the last CA, then the other; a validation failure does not switch. Retry-After is honoured; otherwise 1 h / 6 h / 24 h, at most 6 h within 7 days of expiry. Renews 30 days ahead with the same `tls.key`. ZeroSSL's EAB comes from the cloud server (`POST /api/v1/relay/acme-eab`, sealed and signed). `RELAY_ACME_LE_URL` / `RELAY_ACME_ZEROSSL_URL` point elsewhere for tests; `RELAY_ACME=off` disables it.
- **Certificate watch** (`relay/ct.ts`): daily crt.sh lookup of the hostname and the relay wildcard; a certificate whose key is not one of ours raises `relay_cert_unexpected` (critical, once per certificate). `RELAY_CT_URL`, `RELAY_CT_CHECK=off`.
- **Alerts** (server scope): `relay_tunnel_down` (down 5 min while on), `relay_cert_error`, `relay_quota_warning`, `relay_cert_unexpected`. Audit events `relay_cert_issued`, `relay_cert_failed`, `relay_cert_unexpected`, `relay_tunnel_up`, `relay_tunnel_down`.
- **Quota**: the relay sends `{type:'usage'}` notices on the tunnel; the status shows this month's use. `POST /api/relay/cert` (local) asks for a certificate now.
- **Frontend**: the relay card shows the CA, renewal date, last failure with a hint and a "get certificate now" button, monthly traffic (throttled badge) and the certificate watch. Strings in 7 languages; alert texts regenerated.
- **Cloud**: `relay.js` counts usage per alias and month, notifies at 80 %/100 %, throttles past `RELAY_MONTHLY_GB` to `RELAY_THROTTLE_KBIT` by pacing writes and window credit (HTTP-01 not counted), and disconnects disabled or deleted aliases within 15 s. `relay-register.js` adds the EAB endpoint (`ZEROSSL_API_KEY`, 3 a day per alias) and admin endpoints under `ADMIN_TOKEN` (`/api/v1/relay/sites`, disable, enable, delete). `preflight.sh` checks the relay files, Caddy layer4 rule, wildcard DNS (grey cloud), CAA, `ZEROSSL_API_KEY`, the relay health and that Caddy does not answer TLS for relay names. `api.yaml` has a Relay section.
- **Verification**:
  - `npm run check` in `node:22-bookworm-slim`: 370/370 tests (new: CSR signatures (EC, RSA), the ACME client against a stand-in CA (EAB HMAC, ES256 signatures, stale nonce, known account, rateLimited with Retry-After, validation failure, unreachable CA), 8 CA-choice and backoff cases, 3 CT cases, usage notices and the quota alert). `audit-markup` and `audit-frontend` pass.
  - Cloud self-test 54/54 (26 new): usage notices at login/80 %/100 %, throttled window credit, data intact, HTTP-01 unaffected while throttled; EAB (signature, unknown, clock, 3 a day); admin list, disable/enable/delete disconnect a live tunnel, disabled login and EAB refused, re-registration gets a new alias.
  - Docker end to end, 18/18: Caddy (caddy-l4) → relay → tunnel → built site; a mock "Let's Encrypt" that rate-limits, Pebble with EAB as "ZeroSSL", the cloud's EAB endpoint against a mock ZeroSSL API. The site gets its certificate from "ZeroSSL" through the tunnel; the visitor verifies it against Pebble's root, with the site's own key. A 520 KB download over a 300 KB quota arrives whole in 7.6 s (throttled), the site shows the throttle and raises `relay_quota_warning`. After a change of address the new name gets a certificate from the same CA with the same key, the old name is gone, one EAB credential served the whole run, and the ZeroSSL key never appears in the logs.

### Remote access phase 3a: reaching the site through the cloud relay

Phase 3a of `docs/superpowers/plans/2026-12-18-remote-access.md` (scope, deviations and the 3b remainder are in the plan). The cloud side is in `../CloudServer`, which is now a git repository.

- **Site** (`server/src/relay/`): `identity.ts` keeps an Ed25519 key in `~/.config/sl-monitor/relay/identity.key` (0600) and registers it (`POST /api/v1/relay/register`, sealed like the heartbeat, signed) for an alias. `tunnel.ts` keeps a WebSocket to `wss://<cloud>/api/v1/relay/connect` (challenge signature login, reconnects 1–60 s with jitter, pings every 25 s). `mux.ts` / `frames.ts` carry streams with 256 KiB flow-control windows. `ingress.ts` decrypts visitor streams with the site's own certificate (`relay/cert.pem` + `tls.key`; ACME comes in 3b) and hands them to the HTTP server marked as relay connections, and answers HTTP-01 checks itself.
- **Access**: a relay connection is always `remote`, whatever its address or headers (`X-Forwarded-*` / `Forwarded` are dropped), and must use the relay hostname as Host; no other connection may (`checkConnectionOrigin`). The same applies to the WebSocket handshake.
- **API** (`api/relay-routes.ts`): `GET /api/relay` (admin), `PUT /api/relay` and `POST /api/relay/rotate` (local). Audit events `relay_on`, `relay_off`, `relay_rotate`.
- **Frontend**: _Settings › General › Remote access_ has a relay card (switch on this computer, status, address with copy, certificate, change address). Strings in 7 languages.
- **Cloud** (`../CloudServer`): `server/relay.js` (new `relay` container: tunnels on :3001, HTTP-01 on :3002, SNI passthrough with PROXY v2 on :4443), `server/relay-register.js` (in `node`), shared `data/relay/relay.db`, `Dockerfile.caddy` (Caddy 2.11.9 + caddy-l4 v0.1.3) and Caddyfile layer4 routing for `*.relay.<domain>`, `ops/relay-selftest.mjs`.
- **Verification**:
  - `npm run check` in `node:22-bookworm-slim`: 350/350 tests (new: frames, and 10 relay tests through a stand-in relay — remote zone despite forged headers, Host and Origin rules, wrong SNI refused, 1.5 MB response through the flow control, HTTP-01, reconnect, unknown identity). `audit-markup` and `audit-frontend` pass.
  - Cloud self-test 28/28: registration (signature, device secret, clock, identity reuse, per-address limit, rotate), tunnel login, SNI routing and PROXY v2 client address, HTTP-01 forwarding, tunnel replacement.
  - Docker end to end, 14/14: real Caddy with caddy-l4 → relay container → tunnel → built site with a mock dish. The visitor receives the site's own certificate (Caddy does not decrypt; its access log has no relay-host lines), signs in with password + TOTP, reads data and opens the WebSocket through the relay; switching the relay off from outside is refused; the cloud's own HTTPS site and the port 80 redirect still work.

### Remote access phase 2: administrator login with Google Authenticator

Phase 2 of `docs/superpowers/plans/2026-12-18-remote-access.md` (implementation notes and deviations are in the plan).

- **Account** (`auth/remote-auth.ts`, migration `018_remote_access.sql`): one administrator, set up on this computer only (`PUT/DELETE /api/auth/account`). Password: scrypt (N=2^15, r=8, p=1), at least 10 characters.
- **Authenticator** (`auth/totp.ts`): RFC 6238 TOTP (SHA-1, 6 digits, 30 s, ±1 step), replay guard on the last accepted step. The secret is AES-256-GCM sealed with `secret.key` (`auth/seal.ts`). Binding (`POST /api/auth/totp/enroll|confirm`) shows a QR code drawn in the browser (vendored `qrcode-generator`, MIT) and 10 one-time recovery codes (scrypt hashes).
- **Login** (`api/auth-routes.ts`): password → challenge → code or recovery code → `dw_session` cookie (HttpOnly, SameSite=Strict, Secure over HTTPS). Sessions: idle 30 min / 12 h, or 2 days / 7 days when remembered; only the SHA-256 is stored. From outside, login needs HTTPS. Limits: 5 failures a minute / 20 an hour per address; 10 failures from outside lock remote login (15 min, doubling, ≤24 h) and raise `remote_login_failed_burst`; a remote login raises `remote_login`.
- **Access levels** (`auth/access.ts`): `agent` split into `read` and `admin`; 16 former `local` settings routes are `admin`. Outside callers need a session (or the agent token while agent mode is on); `admin` from outside needs a step-up within 10 minutes (`auth.stepUpRequired` → `POST /api/auth/step-up`). The LAN with agent mode off needs nothing; with agent mode on, the token or a session.
- **WebSocket**: accepts the session cookie; connections are re-checked every 60 s and closed (4401) once their credentials end.
- **Frontend**: `web/login.html` + `assets/js/login.js`; `core/api.js` redirects on `auth.loginRequired` and asks for a code and retries on `auth.stepUpRequired`; `pages/remote-auth.js` adds the step-up dialog, the sign-out button and _Settings › General › Remote access_ (account, binding, recovery codes, signed-in devices, sign-in log). All strings in 7 languages.
- `auth/secret-key.ts`: creates its folder if missing; a path through a file counts as "no key file".
- Docs: user manual §15.1, §16 security note, §18 remote access alerts.
- **Verification**:
  - `npm run check` in `node:22-bookworm-slim`: 337/337 tests (new: RFC 6238 vectors, scrypt, the access matrix with sessions and step-up, and 12 Fastify tests of the whole flow through a trusted proxy — setup, login, replay, HTTPS-only, recovery code, per-address limit, lockout, sign-out on password change, session limits, revocation). `audit-markup` and `audit-frontend` pass.
  - Built server in Docker, 26 checks: LAN admin without login; remote 401 → login over HTTPS → read and admin → local-only 403; WS with/without session; sign out everywhere closes the WS within 60 s (4401); audit log and `remote_login` alert; recovery code login; `secret.key` is 0600.
  - Playwright: account creation and binding through the settings page (QR, 10 recovery codes), LAN login page with agent mode on (wrong code message, then success), sign-out button, step-up dialog, sessions and sign-in log listed.

### Remote access phase 1: access control by where a request comes from

Phase 1 of `docs/superpowers/plans/2026-12-18-remote-access.md`.

- **Problem**: 31 of the 83 routes, including `/api/dashboard`, `/api/config/*` reads, `/api/position/refresh` and `/api/tools/traceroute`, had no gate at all. With agent mode off, every route was open to any address the server listened on (e.g. a public IPv6 with `HOST=0.0.0.0`). The WebSocket checked only Host/Origin. Gates were per-route preHandlers, so a new route was open by default.
- **Zones** (`auth/zone.ts`): every request is classed as one of:
  - `local`: loopback;
  - `lan`: RFC 1918, 100.64/10 (CGNAT/Tailscale), link-local, ULA, plus `TRUSTED_NETWORKS`;
  - `remote`: everything else.
- **Proxies**: `X-Forwarded-For` is believed only from `TRUSTED_PROXIES` (Fastify `trustProxy` and the WS handshake use the same rule). A trusted proxy's request without the header counts as remote, so a proxy that forgets it cannot make the internet look local.
- **Access levels** (`auth/access.ts`): every `/api` route declares `config.access`, and one `onRoute` hook enforces it. An undeclared `/api` route is `local` and logged.
  - `public`: `/api/version`, `/api/tier` and `/health`.
  - `agent`: the old `requireAgentToken` routes, the formerly open routes and `/api/debug/raw`. This computer always passes. With agent mode off the LAN passes and remote is refused (`auth.remoteDenied`, new i18n key in 7 languages). With agent mode on, the LAN and remote both need `x-agent-token`, compared in constant time.
  - `local`: the old `requireLoopback` routes.
  - `requireAgentToken`, `requireLoopback` and `isLoopback` were removed.
- **WebSocket** (`realtime/ws.ts`): the handshake gets the same `agent` check; refusals are 401/403.
- **`secret.key`** (`auth/secret-key.ts`): the master key now lives in `~/.config/sl-monitor/secret.key` (0600), not the DB. The first start moves the old `app_config.agent_token_key` there, keeping the same key so issued tokens still decode, and deletes it from the DB. If the file cannot be written, the DB key keeps working and the move is retried next start.
- **Behaviour changes for users**:
  - Callers from public addresses are refused unless agent mode is on and they send the token.
  - With agent mode on, LAN browsers now also need the token for the dashboard and the WebSocket, so only this computer's pages get live updates.
- `routes.ts`: the obstruction/history warm-up `setInterval` is now `unref()`ed; a test that only registers routes never exited before.
- Docs: user manual §15/§16 and `server/.env.example` cover zones, `TRUSTED_NETWORKS` and `TRUSTED_PROXIES`, including the proxy-on-this-computer caveat (use `127.0.0.2` / `[::1]` locally). The design doc records the phase-1 deviations.
- **Verification**:
  - `npm run check` in `node:22-bookworm-slim`: license, lint, format, typecheck, build, 310/310 tests (24 new: zones, proxies, access matrix, Fastify inject incl. HEAD twins and preHandler order, a route-table test that every `/api` route declares a level, secret.key migration and failure cases).
  - `audit-markup` and `audit-frontend` pass.
  - The built server was run in Docker with `TRUSTED_PROXIES=127.0.0.1`. Local, LAN and remote callers (simulated via `X-Forwarded-For`), with and without agent mode/token, got the expected 200/401/403 over HTTP and the WebSocket, and `secret.key` was created 0600.

### Live dashboard no longer says "All systems OK" while gRPC / SSH polls fail

- Bug: when the collector's gRPC or SSH+grpcurl polls kept failing, `poll()` only logged a link failure; the in-memory `latestStatus` (last successful poll) stayed, `/api/dashboard` kept returning it, and the frontend set `online = uptimeS > 0` — so the overview "Network status" read "运行正常 / All systems OK" indefinitely (only the separate stale banner noticed).
- Fix: `/api/dashboard` now also returns `stale = assessStaleness(status.ts, now, interval)` (same tolerance as the timeline's stale banner: ≥ 3 × max(30 s, poll interval)). The frontend sets `dataStale` from it and treats stale data as not online; the overview shows the new `ov_no_data` text ("无法获取设备数据", all 7 languages). A fresh WebSocket metric clears it.
- Verification: typecheck, lint, format, `audit-markup`, `audit-frontend` pass; `npm test` 286/286 in `node:22-bookworm-slim`.

### Display name "SL Monitor" → "DishyWarden"; stale offline-page command fixed

- Finished the rename for user-facing text the earlier npm/CLI rename had left behind. The real bug: `web/offline.html` (the "service stopped" page) told users to run `sl-monitor start` (English and Chinese) — a command that no longer exists after a fresh `dishywarden` install; it now says `dishywarden start`. (The i18n copy of that string had already been renamed; offline.html kept its own hardcoded duplicates.)
- The old product display name "SL Monitor" was replaced with "DishyWarden" everywhere it is shown or commented: the email subject prefix (`alerts/push.ts`, now `[DishyWarden]`), the startup log line (`index.ts`), the three autostart handlers and their messages (`platform/{win32,linux,darwin}.mjs`; the Linux systemd `Description` is now `DishyWarden background service`), the `restart.*` / `install-deps.*` helper-script banners, `server/.env.example`, the version-mismatch errors (`db/native.ts`, `platform.mjs`), `THIRD-PARTY-NOTICES.md`, the example webhook placeholder in `index.html`, and the frontend file-header comments / stylesheet banner.
- Functional identifiers were deliberately left unchanged: the config dir `~/.config/sl-monitor/`, `sl_monitor.db`, the service IDs `sl-monitor.service` and `com.sl-monitor.autostart`, the `sl-monitor-platform-*` packages, and the `SL-Monitor.{sh,command,exe}` / `sl-monitor-<version>-…` file names.
- Verification: `npm run check` (lint, format, typecheck, 286/286 tests, license) in a `node:22-bookworm-slim` container, plus `audit-markup` and `audit-frontend`, all pass. String-only changes across 21 files.

### Published to npm as `dishywarden`; `sl-monitor` deprecated

- `dishywarden@0.10.1` is published on npm (`npm install -g dishywarden`), built from the `dist-pack/` stage with the renamed `package.json` (`name`/`bin` = `dishywarden`). Its `optionalDependencies` still point at the existing `sl-monitor-platform-<os>-<arch>@0.10.1` packages, which were not re-published under the new name.
- `sl-monitor` was deprecated across all versions with `npm deprecate`, message: "sl-monitor has been renamed to 'dishywarden'. Please install 'dishywarden' instead (npm install -g dishywarden). This package will no longer be updated." Existing `sl-monitor` installs keep working but no longer receive updates.
- This account's publishes are processed asynchronously (`202 Accepted`): the registry showed a transient 2-file `0.0.0-stage` placeholder for ~8 minutes before `0.10.1` went live as `latest`. That placeholder version could not be unpublished — the granular token bypasses 2FA, and npm forbids `unpublish` (and other 2FA-gated actions) with such a token — so it was **deprecated** instead ("Internal publish placeholder — not a real release"). To remove it entirely needs an interactive OTP: `npm unpublish dishywarden@0.0.0-stage --otp=<code>` within 72 h of publish.
- The GitHub releases (v0.10.1 and the older v0.10.0 / v0.9.1 / v0.9.0) gained an "Install from npm" section pointing at the `dishywarden` package and noting the `sl-monitor` deprecation. The downloadable archives keep their `sl-monitor-<version>-…` filenames (the pack artifact names were not renamed).

### Cloud registration prefers IPv6

- When the device registers with and heartbeats the cloud server (`heartbeat_url`), the outbound connection now prefers IPv6. `collector/ipv6.ts`'s `ipv6FirstLookup` resolves the server name and returns its IPv6 addresses before its IPv4 ones, and a dedicated undici `Agent` (`cloudDispatcher`, `autoSelectFamily` on) applies that order to all four cloud calls — register, heartbeat, public-key fetch and `/healthz`. IPv4 is still used as a fallback when IPv6 cannot connect or the host has no AAAA record, so IPv4-only networks keep working.
- Scoped to the cloud calls only: those switched from the global `fetch` to undici's `fetch` (whose `RequestInit` carries `dispatcher`), so DNS order for the rest of the process (probes, update check, TLE fetch) is unchanged. undici needs no new dependency — it is already present via Fastify.
- The register payload already carried both `ipv4` and `ipv6` as separate fields, so nothing there changed; this is purely about which address family the transport uses.
- Verification: new `collector/ipv6.test.ts` (IPv6-first ordering, stable within a family, no input mutation, localhost IPv6-first); the full unit suite is 286/286 in a `node:22-bookworm-slim` container; lint, format, typecheck and build all pass.

### npm package and CLI command renamed to `dishywarden`

- The published npm package name and the CLI/bin command were changed from `sl-monitor` to `dishywarden`, completing the DishyWarden rebrand on those two surfaces (the on-screen product name was already "DishyWarden"). Deliberately left unchanged so existing installs keep working: the per-user data directory `~/.config/sl-monitor/`, the autostart service identifiers (`sl-monitor.service`, `com.sl-monitor.autostart`), the downloadable archive names (`sl-monitor-<version>-…`), the platform package names (`sl-monitor-platform-<os>-<arch>`) and the internal `sl-monitor-server` workspace name.
- Changed: root `package.json` / `package-lock.json` `name` and `bin`; the generated-manifest `name`/`bin` in `scripts/pack.mjs` and its README text; the `dishywarden` command strings in the launcher/usage messages (`start.mjs`, `autostart.mjs`, `uninstall.mjs`, `platform/win32.mjs`), code comments (`lifecycle.ts`, `routes.ts`), the "service stopped" i18n string in all 7 languages, the bin-name assertions in `test-npm-package.mjs` / `smoke-npm-package.mjs`, the package-name arguments in `update/update.test.ts`, and the command references in all 7 READMEs, the user manual and CLAUDE.md. The online-update mechanism reads `MANIFEST.name` from the root `package.json`, so it now checks the `dishywarden` package.
- Not done here (would need a separate publish): actually publishing `dishywarden` to npm. Existing `sl-monitor` installs keep checking `sl-monitor` for updates until reinstalled under the new name.
- Verification: `npm run check` passes license headers, lint, format, typecheck and build; the unit suite is 281/282, the one failure being the pre-existing `GLIBC_2.29 not found` on this build host (glibc 2.28 cannot load `better-sqlite3`'s prebuilt binary — unrelated to this change; a container run clears it, as noted for earlier releases). The update classifier test (`update/update.test.ts`) and the markup/frontend audits pass.

### Obstruction views: no compass overlays on a dish-frame map

- When the server cannot read the dish's azimuth and tilt, `earthFrame()` serves the map unchanged in `FRAME_UT` (centre = boresight, top = boresight azimuth). The frontend drew compass labels, the geostationary arc, the boresight markers and per-direction figures on it as if it were north-up.
- New `obsInDishFrame(d)` (`obstruction.js`) checks `referenceFrame === 'FRAME_UT'`; `obsData.dishFrame` carries it. Then:
  - the dome leaves out the antenna panel, the geostationary arc, the N/E/S/W labels and the boresight/desired markers, and the hover tooltip shows only the value;
  - `_calcObsStats(m, dishFrame)` returns null for every direction, the main direction and the worst elevation (shares are kept), so the direction bars show "—" and the dashboard's main direction "--";
  - the dashboard preview draws only the dots (no arc, no north / dish triangles);
  - the legend hides the arc and antenna entries and shows `sky_dish_frame` (new key, 7 languages) explaining why.
- Verification: `_calcObsStats` evaluated on the saved raw (dish-frame) real map: without the flag it reports a main direction (W) and worst elevation (85°) that are really relative to the boresight; with it, nulls and the same mean 0.357. Lint, format, markup and frontend audits pass; not checked in a browser (the dish-frame case only occurs when the dish reports no attitude).

### Obstruction dome opens north-up

- The 3D dome's default view (and the double-click reset) used yaw 0.4 rad, so north sat about 23° off the top. It is now yaw 0 (`SKY_YAW0`): north at the top of the screen, south at the bottom, east right, west left; the tilt (pitch 0.5) is unchanged, so it still reads as a dome. Dragging still rotates freely.
- Verification: projected cardinal points at the default view land at N top-centre, S bottom-centre, E right, W left. Lint, format and frontend audit pass; not checked in a browser.

### Release 0.10.1 (2026-12-10)

Contents: every entry above this one, since 0.10.0. Headline: obstruction figures fixed (normalized 0..1 SNR grid, dish-frame maps resampled north-up), real outage parsing, WGS84 observer, switches on the :12/:27/:42/:57 cycle with the serving pick limited to the dish's view.

- **Version**: `package.json` / `package-lock.json` 0.10.1 and the user manual's version line. The server workspace stays at 0.7.0.
- **Verified** in a `node:22-bookworm-slim` container (this host's glibc 2.28 cannot load the SQLite module): `npm run check` (282 tests, all pass) and `test:package`.
- **Packages** (same container, `--init`): Linux x64/arm64 and macOS arm64/x64 (full and platform packages), main package (`app.zip` / `app.tar.gz`), source archive (269 files), npm stage `dist-pack/sl-monitor-0.10.1`. Checked that `obstruction-frame.js`, `serving-mask.js`, migration 017 and the TLE snapshot are in the Linux package. Linux x64 smoke test passed (start via `SL-Monitor.sh`, `/api/version` = 0.10.1, `/api/obstruction/outages` answers, status, stop).
- **Windows package** `sl-monitor-0.10.1-win-x64.zip`, built on Windows and copied into `dist-pack/`. Checked: app version 0.10.1, the app file list (4251 files) identical to the Linux package's, `obstruction-frame.js`, `serving-mask.js`, migration 017 and the TLE snapshot present, the new frontend markers (violet switch series, two-row legend, outage durations, 2-decimal trend) present. Compiled files differ byte-wise only through the per-build obfuscation. Not smoke-tested here.
- **Release notes**: `dist-pack/release-notes-0.10.1.md`. Dependencies are unchanged from 0.10.0, so portable installs can upgrade online.
- **GitHub release** [v0.10.1](https://github.com/zleo8759/dishywarden/releases/tag/v0.10.1) "DishyWarden 0.10.1" (tag on `main` at `a506cf5`, created directly as a published release with `target_commitish`, not as a draft): 4 full Linux/macOS packages, the Windows package, 2 main packages, 4 platform packages and one `SHA256SUMS-linux.txt` covering all 11 (no separate Windows checksum file this time). Uploaded sizes match the local files; the downloaded Windows zip matches its checksum.
- **npm**: `sl-monitor@0.10.1` published from `dist-pack/sl-monitor-0.10.1` (main package only, 138 files) with the token in `~zhf/.npm_token`. The registry listed it as `latest` about a minute later; the downloaded tarball matches the published shasum and has version 0.10.1, 138 files, `obstruction-frame.js`, `serving-mask.js`, migration 017 and the TLE snapshot. Installed copies upgrade at their next check.

### Obstruction dome legend in two rows

- The legend under the dome had seven entries in one long row. It is now two centred rows (`.sky-legend-row`, each still wraps when narrow): what a dot means (obstructed, mild, clear, not measured), then the markers drawn on the dome (geostationary arc, antenna direction, desired direction). The "not measured" swatch now uses the grey disc colour (`#334155` dark, `#64748b` light, as `obsDiscFill()`) instead of the old near-black. Markup and frontend audits, lint and format pass; not checked in a browser.

### Latency chart: one violet "Satellite switch" series, predicted points only

- The latency & loss chart drew confirmed switches as tall ticks with a dashed line through the latency panel and predicted ones as short faint ticks, under two legend entries. It now has one scatter series, "Satellite switch": a violet tick (`SAT_SWITCH_COLOR` `#a855f7`, distinct from latency blue, loss red and the amber 100 ms line) in the strip for each switch from `/api/satellites/switches/history` with `confirmed === false`, i.e. predicted only. Confirmed switches are not drawn, and there are no vertical lines. The `confirmed` flag is still stored and served.
- `sat_switch` is now plain "Satellite switch" in 7 languages; `sat_switch_predicted` is removed. User manual updated.
- Verification: lint and frontend audit pass; not checked in a browser.

### Obstruction trend chart: two decimals

- The obstruction trend chart (`initObsTrendChart`, obstruction.js) shows its numbers as percentages with two decimals. The tooltip, which printed the raw 0..1 fraction (e.g. 0.3470209), now uses `valueFormatter` (ECharts 5.6), and the y-axis labels follow. The left margin grows from 50 to 58 px for labels like "10.00%". Lint and frontend audit pass; not checked in a browser.

### Satellite switches on Starlink's :12/:27/:42/:57 cycle; serving pick limited to the dish's view

- Ticks: `buildTimes` (switches.ts) is offset by `CYCLE_OFFSET_MS` = 12 s, so evaluation and predicted switches land on :12/:27/:42/:57 past the minute, the reallocation moments published measurements report, instead of :00/:15/:30/:45. With the phase known, the latency confirmation window (monitor.ts) narrows from -14 s / +8 s to -4 s / +6 s around the tick. The old window was wider than the 15 s cycle, so one spike could confirm two neighbouring ticks. The baseline is still the 15 s before the window (median).
- Serving pick: new `satellites/serving-mask.ts`. From the device's obstruction map (north-up after obstruction-frame.ts) it leaves out satellites on a cell with obstruction >= 0.5. For a FRAME_UT map, which now carries `fov` (boresight + the dish's max_theta, 80°), it also leaves out satellites more than max_theta off the boresight. Unmeasured cells are allowed. No map, or a map still in the dish's frame, means no filter (the previous behaviour).
  - Used by the switch prediction (per device: the monitor now predicts inside `runWithDevice` for each active group, and the cache is keyed by site + device) and by the radar (`VisibleSat.view` = ok | outOfView | obstructed; `isBest` only for `ok`). The radar's runner-up list and the polar chart's runners also skip non-ok satellites. `/api/satellites/visible` and `/api/satellites/switches` use the current device's mask. `getServingMask` waits at most 3 s for the (120 s cached) map, else no filter.
  - A tick where every candidate is filtered out has no pick (as with no satellite above 25°): no switch is predicted across it.
- Not done: no explicit geostationary-band exclusion. The band's width is not documented, and on a young map it cannot be told apart from sky the dish has not looked at yet.
- Verification: new `serving-mask.test.ts` (fisheye lookup, obstructed / out of view / unmeasured / no mask, no mask from a FRAME_UT map, ticks at :12/:27/:42/:57). License, lint, format, typecheck, build and frontend audits pass; `npm test` passes except the SQLite-backed test (glibc 2.28 host). Not checked against a live dish or in a browser.

### Satellite geometry: observer on the WGS84 ellipsoid; NORAD ID from the satrec

- Review of `satellites/` + `position/geo.ts`. Measured against the bundled TLE snapshot (10 573 sats, newest epoch 2026-12-02):
  - `observerEcef()` puts the geodetic latitude on a 6371 km sphere, 16-21 km from the true ground point (23° / 40° / 55° N). For satellites above 25° that is a mean 1.1-1.6° (max 2.8°) az/el error, and over 120 ticks at 40° N the closest-range "serving" pick went to a different satellite 13 times (7 at 23° N).
  - Fix: new `siteEcef()` (satellite.js `geodeticToEcf`, WGS84), used by the radar (`visible.ts`) and switch prediction (`switches.ts`). The parked position estimator keeps the spherical model, whose residual is self-consistent.
  - The NORAD ID was read from `entries[i].l1` with `i` indexing the satrec array. `buildSatrecs` skips a TLE it cannot parse, which would shift every later ID. No entry is skipped today, but the ID now comes from `satrec.satnum` (`satNorad()`).
  - The SNR-scale fix (entry below) also matters here: `confirmBySnr` read the 0..1 map mean as dB, so whenever SNR samples existed it answered "no 1.5 dB drop" and blocked the confirmation of predicted switches.
- Not changed, noted for a decision: switch ticks are anchored at :00/:15/:30/:45. Published measurements put Starlink's 15 s reallocation at about :12/:27/:42/:57. The latency confirmation window (-14 s / +8 s) still covers that offset. The serving pick is the closest range above 25°: it ignores the dish's field of view, the geostationary avoidance band and the (now north-up) obstruction map, so the predicted satellite is a geometric guess.
- Verification: `geo.test.ts` (WGS84 equator/pole radii, the 40° N offset, `satNorad`). Lint, format, typecheck, build and license pass; `npm test` passes except the SQLite-backed test (glibc 2.28 host).

### Obstruction map: dish-frame (FRAME_UT) maps resampled to north-up

- Problem: a real dish reports `map_reference_frame = FRAME_UT`, `max_theta_deg = 80`, `min_elevation_deg = 10`. Its grid is a fisheye around the dish's own axis (the boresight), out to 80°, not a zenith-centred north-up sky. Every consumer (direction bars, main direction, worst elevation, dome, dashboard preview, `computeObstructionStats`) read it as zenith-centred north-up with the rim at the horizon, so the direction labels were rotated and tilted.
- Convention, settled on real data (`obs.json` + `status.json` from a dish with boresight 304° / 70°, compared with a Starlink app screenshot that showed clear sky to the north-east and obstructions from south-east round to west): the grid centre is the boresight, its top points to the boresight azimuth, and right is clockwise. Of the variants tried (no rotation; rotation by the azimuth, plus 180°, ±30/60/90°; mirrored), only this one matched: N 19 %, NE 14 %, E 3 %, SE 66 %, S 55 %, SW 98 %, W 97 %, NW 94 %. Before the fix the same data read N 100 %, SE 10 %.
- Fix: `grpc/obstruction-frame.ts` `toEarthFrame()` resamples into the consumers' frame (inverse mapping, nearest cell; sky beyond max_theta is -1, i.e. unmeasured). FRAME_EARTH grids with `maxThetaDeg` ≠ 90 are rescaled the same way. `createObstructionMapProvider` (`client.ts`) applies it to gRPC/SSH maps. The boresight comes from one `get_status` per fetched map (a WeakMap keyed by the cached raw map). Without a boresight the map is served as reported. Agents serve their own resampled map. The result carries `referenceFrame: 'FRAME_EARTH'` and `sourceFrame`.
- On the real map: 15 ms per resample, 621 measured cells after resampling (783 in the dish grid, because the output cells are coarser), overall 34.7 % (35.7 % before), clear 58.9 %. The persisted obstruction trend shifts accordingly from this version on.
- Verification: new `obstruction-frame.test.ts` (boresight at the centre, top = boresight azimuth with right clockwise, an EARTH rim at 80°, pass-through, attitude parsing). Lint, format, typecheck, build, license and frontend audits pass. `npm test` passes except the SQLite-backed test (glibc 2.28 host). Not checked in a browser.

### Recent obstruction events from the dish's own outages; outage parsing fixed; direction bars

- "Recent obstruction events" listed `obstruction_stats` snapshots: the matrix mean saved every 30 s, the 10 OLDEST of the last hour (ascending query), so it showed one near-constant value (97.1 % before the SNR-scale fix).
  - It now lists the dish's outages with an obstruction cause, newest first: start time and length ("Outage 3s"), amber under 5 s, red longer. New `GET /api/obstruction/outages?limit=` (`queryObstructionOutages` in `dao.ts`, scoped by group, grouped by start time because the outage seen-set is in memory and a restart writes outages still in the ring again). With none, the card says so instead of hiding. Keys `obs_recent_none`, `obs_recent_dur` in 7 languages.
- Outage parsing: `parseDishHistory` read `startTimestamp` / `durationMs`, but `DishOutage` in `dish.protoset` has `start_timestamp_ns` / `duration_ns`, so no outage from a real dish was ever recorded. It now reads `startTimestampNs` / `durationNs` (old spellings kept as fallbacks). Whether the start is on the Unix or the GPS clock is not documented: of the two readings, ten years apart, the one nearer to now is used.
  - Outage rows are now written with `notify: false`. They had never been written before, and an obstructed dish has many short outages, so pushing each one would flood email and webhooks. Obstruction alerts still come from the dish's alert flags and the rule engine.
- Direction bars: a sector with no measured cells was shown as 0 % (clear) and could not be the main direction anyway; it is now `null`, drawn as an empty bar with "—".
- `parseObstructionMap` passes through the dish's `minElevationDeg`, `maxThetaDeg`, `mapReferenceFrame` (as `referenceFrame`) and the SNR scale it chose (`snrScale`) in `/api/obstruction`. Not used in the maths yet: with `FRAME_UT` the map is relative to the dish's heading, and with `maxThetaDeg` < 90 the rim is not the horizon, which would shift the direction and worst-elevation figures. These need checking against a real dish.
- Verification: new parser test (ns fields, Unix and GPS clocks); the outage query checked against an in-memory SQLite (`node:sqlite`): type filter, group scope, newest first. License, lint, format, typecheck, build and frontend audits pass; `npm test` passes except the SQLite-backed test (glibc 2.28 host). Not checked on a real dish or in a browser.

### Obstruction map: grey sky disc instead of black

- The dome on the obstruction page (`#0b1120`) and the dashboard preview (`#000`) drew the sky disc in black, which contrasted harshly with the card. Both now use `obsDiscFill()` in `obstruction.js`: slate `#334155` in the dark theme, `#64748b` in the light theme. White (clear), amber and red dots stay as they were. The dome's elevation rings are lighter (`rgba(203,213,225,…)`) so they still show on grey.
- Verification: lint, format and `audit-frontend.js` pass. Not checked visually in a browser.

### Obstruction map: normalized 0..1 SNR grid (fix for ~97 % obstruction)

- Problem: after 0.10.0 a real dish showed about 97 % obstruction on the obstruction page while the dish itself reported 43.3 %, and the dashboard SNR read "0.3 dB".
  - Current firmware sends the obstruction map as a normalized 0..1 quality per pixel (1 = full signal, 0 = obstructed). `parsers.ts` read it as dB against a 12 dB reference, so every measured cell came out at least 92 % obstructed (mean 0.3 -> 97.5 %).
  - Until 0.10.0 the unmeasured cells counted as clear and diluted this. Leaving them out (entry below) exposed it.
  - The map mean (0.3) was also stored in `metric_raw.snr` as dB, so the low-SNR rule (< 5 dB) could stay raised.
- Fix:
  - `parseObstructionMap` takes a grid whose largest measured value is <= 1.5 as normalized and maps it as `1 - snr`, the same way starlink-grpc-tools draws it. Larger values keep the 12 dB reading.
  - A normalized grid yields no `avgSnr`, so `persistSnr` stores nothing, the dashboard SNR shows "--" and the low-SNR rule resolves.
  - Migration `017_clear_normalized_snr.sql` clears stored `metric_raw.snr` values in 0..1. Already persisted `obstruction_stats` points are not rewritten.
- Not verified on the real dish: the exact distribution of its grid values was not captured. Map-derived figures are expected to sit above the dish's own fraction, because the map is cumulative over the measured sky and not time-weighted.
- Verification: new parser test (normalized grid: mapping, no `avgSnr`). License headers, lint, format, typecheck and build pass; `npm test` passes except the SQLite-backed test, which cannot load `better-sqlite3` on this host (glibc 2.28). The migration was not run here for the same reason.

### Release 0.10.0 (2026-12-10)

Contents: every entry above this one, since 0.9.1. Headline: cloud registration waits for gRPC and the device ID is derived from the dish ID, so existing installs show up in the cloud under a new ID after upgrading.

- **Version**: `package.json` / `package-lock.json` 0.10.0 and the user manual's version line. The server workspace stays at 0.7.0, as before.
- **Verified** in a `node:22-bookworm-slim` container (this host's glibc 2.28 cannot load the SQLite module): `npm run check` (269 tests, all pass), `test:package`, `test:uninstall`.
- **Packages** (built in the same container with `--init`; without it the stopped server is left as an unreaped zombie and the Linux smoke test's `stop` times out): Linux x64/arm64 and macOS arm64/x64 (full and platform packages), main package (`app.zip` / `app.tar.gz`), source archive, npm stage `dist-pack/sl-monitor-0.10.0`. Linux x64 smoke test passed (start via launcher, `/api/version` = 0.10.0, relaunch, stop). Not tested: Linux arm64 and macOS (need such a host). The Windows package was built on Windows (see below).
- **Release notes**: `dist-pack/release-notes-0.10.0.md`. `release:github --dry-run` lists 10 packages and `SHA256SUMS-linux.txt`.
- **Cloud**: before publishing, the operator turned off the cloud server's notifications so that the old random device IDs, which stop reporting after the upgrade, raise no "device offline" emails or webhooks. Old IDs are UUID version 4; IDs derived from the dish are version 8.
- **GitHub release** [v0.10.0](https://github.com/zleo8759/dishywarden/releases/tag/v0.10.0) "DishyWarden 0.10.0" (tag on `main` at `f7bc226`): 4 full packages, 2 main packages, 4 Linux/macOS platform packages, `SHA256SUMS-linux.txt`; uploaded sizes match the local files. Created as a draft first. A PATCH sending only `name` left the draft without its tag, so it went live as `untagged-…`; a second PATCH with `tag_name` / `target_commitish` created `v0.10.0`.
- **Windows package** `sl-monitor-0.10.0-win-x64.zip`, built on Windows and copied into `dist-pack/`. Checked before uploading: app version 0.10.0, `dish-identity.js` and the TLE snapshot present, x64 Windows binaries (launcher, `node.exe`, `better-sqlite3.node`), and the app file list (79 `node_modules` entries included) identical to the Linux package's. Uploaded to the release with `SHA256SUMS-windows.txt`; the downloaded asset's SHA-256 matches. No Windows platform package and no win-arm64 build, as in 0.9.1. Release notes updated to list it. Not smoke-tested here.
- **npm**: `sl-monitor@0.10.0` published from `dist-pack/sl-monitor-0.10.0` (main package only, 135 files, dependencies unchanged from 0.9.1, so portable installs can upgrade online), with the token in `~zhf/.npm_token` (the one in `~/.npmrc` is no longer valid). The registry listed it as `latest` about 6.5 minutes later; the downloaded tarball matches the published shasum, has version 0.10.0, 135 files, `dish-identity.js`, the TLE snapshot and `uninstall.mjs`. Installed copies upgrade at their next check.

### Cloud registration waits for gRPC; device ID derived from the dish ID

- **When**: a device group is registered with the cloud server (and sends heartbeats) only after its dish has answered over gRPC this boot, i.e. the collector's first successful `get_status` (`noteDishId` in `collector/index.ts`, kept in memory by the new `heartbeat/dish-identity.ts`). Before that, `tick()` checks again every 5 s instead of waiting a full interval, and the status reads "waiting for a successful gRPC connection to the dish". When a dish ID first appears or changes, the next tick registers at once (`onDishIdChange` sets `lastRunTs = 0`). Deactivating a group, or stopping the collector, forgets its dish ID. `registerNow` covers only connected groups, and the routes call it only when `canRegister()` is true, so saving push settings before the dish answers does not show a "register failed" toast.
- **Device ID**: `device_code` = SHA-256 of `dishywarden-device:` plus the lower-cased gRPC `DeviceInfo.id`, formatted as a UUID (version 8) by `deviceCodeFromDishId`. The same dish gets the same ID on every install, and the raw dish ID never leaves the machine. The old random per-group IDs (`app_config.device_codes` / `install_id`) are no longer read, so existing installs register under a new ID once and the old entry on the cloud goes offline.
- **Secret**: `deviceSecretFor` is now keyed by device ID (`app_config.device_secrets_by_code`) rather than by group, so two groups pointing at the same dish share one secret. Caveat: because the ID follows the dish, a wiped local DB, or a second install monitoring the same dish, presents a new secret for an ID the cloud has already bound, and is refused until the cloud operator clears the binding (`DELETE /api/v1/devices/:code/secret`).
- **UI**: the operations summary shows "Waiting for dish connection" (new key `cm_waitdish_short`, 7 languages) when a group is active but its dish has not answered yet. `GET /api/config/heartbeat` returns `deviceId: null` in that state.
- **Verification**: new `heartbeat/dish-identity.test.ts`. License, lint, format, typecheck, build and the frontend audits pass. `npm test` passes except the SQLite-backed tests, which cannot load `better-sqlite3` on this host (glibc 2.28).

### Obstruction map: unmeasured sky and the geostationary avoidance band

- Problem:
  - `parsers.ts` turned every unmeasured pixel (SNR -1) into obstruction 0, i.e. clear sky. That included sky the dish has not looked at yet and the band around the geostationary arc, which Starlink never points into.
  - Those cells were drawn as clear dots and counted as clear in "clear view", the severity split and the persisted `obstruction_stats`. Every consumer already skipped values below 0, but the parser never let one through.
- Fix:
  - Unmeasured pixels stay -1. The dome, the dashboard preview, the direction bars, the severity split and `computeObstructionStats` now leave them out, so every figure is a share of the measured sky.
  - In the demo, clear view moves from 91.1 % to 89.3 %.
  - The persisted obstruction trend shifts the same way from this version on. Older points are not rewritten.
- Geostationary arc:
  - `geoArc(lat)` in `obstruction.js` computes the arc from the site latitude: satellites on the equator at 42 164 km radius, ±90° of longitude from the site, kept above the horizon.
  - It is drawn dashed in violet on the dome and on the dashboard preview, so the empty band reads as avoided sky rather than missing data. The band's width is not guessed; it is whatever the dish leaves unmeasured.
  - New legend entries: "Not measured (not counted)", and "Geostationary arc" (shown when a latitude is set) with a tooltip explaining the avoidance. Keys `sky_nodata`, `sky_geo` and `sky_geo_tip` in all 7 languages.
  - `obsLat` no longer turns latitude 0 into null.
- Demo map: the unseen south-west patch is replaced by a ragged 9–12° no-data band around the arc as seen from the demo site (47.6° N). `obstructionSummary()` leaves unknown cells out.
- Verification:
  - Parser test updated (-1 stays -1).
  - Screenshots of the dome and the dashboard preview show the empty band with the arc through it, peaking at about 35° elevation due south as expected at 47.6° N.
  - Lint, format, typecheck, audits and 267 tests pass. README screenshots regenerated in 7 languages.

### Latency chart: satellite switches shown again (predicted and confirmed)

- Problem:
  - The latency & loss chart showed no satellite switches. The monitor predicts a switch from orbital data every 15–45 s, but stored one only when latency spiked at that moment by +25 ms and ×1.4 (and SNR did not contradict it).
  - Handovers rarely disrupt traffic that much. In the demo, none of 66 predictions in an hour passed, so the table stayed empty.
  - Nothing said when the monitor was idle because no site location was set.
- Data:
  - Migration `016_sat_switch_confirmed` adds `sat_switch.confirmed`. Existing rows are confirmed, hence the default 1. `DEVICE_KEYED_TABLES` carries the column through the per-device rebuild.
  - The monitor now stores every predicted switch, flagged confirmed or not (`isConfirmed()` in `monitor.ts`). No latency data yet means it is stored as predicted.
  - `insertSatSwitch` is an upsert that upgrades predicted to confirmed and never the reverse.
  - Only confirmed switches are broadcast. The frontend's WS `event` handler ignores `sat_switch` frames, which used to reload the alerts page.
  - `/api/satellites/switches/history` returns `confirmed` per switch and `observerSet`.
- Chart:
  - A 10 px strip between the latency and loss panels carries a tick per switch: short and faint when predicted, tall when confirmed. Confirmed switches keep their dashed line through the latency panel.
  - A custom axis tooltip lists a switch only when it is within 1/150 of the window of the pointer, instead of the nearest switch anywhere. It also formats latency (ms) and loss (%).
  - Legend: "Sat switch (confirmed)" and "Sat switch (predicted)".
  - Without a site, the chart header shows "No location set: switches not tracked".
  - New keys `sat_switch_predicted`, `sw_no_site` and `sw_no_site_tip`, and new `sat_switch` text, in all 7 languages.
- Verification:
  - New `satellites/monitor.test.ts`: the confirmation rule, and insert / no-op / upgrade / no-downgrade per device on a temporary DB.
  - An ad-hoc upgrade of a pre-013 database (switch table keyed on ts only) kept its row as confirmed with the (group_id, ts) key.
  - In the demo, 9 switches (1 confirmed) were stored in about 3.5 min. A screenshot of the 15 min range shows the ticks, the line and the tooltip, with no page errors.
  - Lint, format, typecheck, both audits, build and 267 tests pass.

### Alert centre: summary tiles say what they count

- The four tiles were hard to read:
  - "Active alerts" was always red, even at 0.
  - "Resolved" was coloured like a highlight.
  - "Critical alerts" counted active and resolved critical alerts together, which the two tiles before it already showed. Its sub-line, "Total alerts", had nothing to do with it.
  - Nothing said which numbers meant "right now" and which covered the selected range, or why the tiles could be lower than the filter tabs.
- Now:
  - "Active now" is coloured by its worst active severity: red if any critical, orange if any warning, plain otherwise.
  - "Resolved (range)" and "Total alerts (range)" are plain and name the window. Total equals active plus resolved.
  - The total tile's sub-line gives the number of alerts marked false positive and left out ("2 more marked false positive, not counted"). The tiles leave them out, like the nav badge; the tabs count every table row.
  - The "Critical alerts" tile is gone, with its `al_critical_total` key.
- Availability was a plain mean of per-bucket percentages, so a bucket with a handful of samples (the window's ends, a restart) weighed as much as a full one. It is now weighted by samples: 1 − outage samples / all samples. Its sub-line says that samples with 100 % packet loss count as down.
- New keys `al_fp_excluded`, `al_fp_none` and `avail_sub`, and new `al_firing_total` text, in all 7 languages.
- Verification: lint, format, markup and frontend audits pass. Screenshots of the alerts page in zh and en, empty and with sample counts filled in (active warning in orange, false-positive line), with no page errors.

### DNS probes: strict IPv6 check, config errors kept apart

- The IPv6 check was a character-class regex (`[0-9a-fA-F:]{2,39}`), so `:::::`, `1:2` or `1::2::3` were accepted as DNS server, baseline or ping target. They failed only at run time.
- `isIp` now uses `net.isIPv6` and refuses zone ids (`fe80::1%eth0`), which the resolver cannot use. Ping targets and DNS targets use the same check.
- Those run-time failures used to be classified as `resolution`, which raised a "DNS resolution failed" alert for what was really a bad setting.
- `DnsFailureMode` has a third value, `config`, for codes raised before any query is sent: `ERR_INVALID_IP_ADDRESS`, `ERR_INVALID_ARG_*`, `EBADNAME`, `EBADFAMILY`, `ENOTINITIALIZED`, `EFILE` and similar.
- A `config` failure raises neither `dns_failure` nor `probe_source_unavailable`. The probe result's detail says "probe misconfigured, no query sent (code)".
- A failing resolver whose baseline is misconfigured gets the diagnosis `no_baseline` instead of `both_failed`.
- Probes saved before this change with a bad address still run and now report `config`. They are not rewritten.
- Verification: new tests for the validation cases, the classifier, a real `resolveVia` against `:::::` (fails in `setServers`, no network needed), `combineDual`, and the alert verdict. Lint, format, typecheck and 265 tests pass.

### UI style pass 3: satellites and obstruction pages

- Satellites page:
  - The radar fills its card, with no empty band under the legend. `.sat-radar-box` is a flex column, and a `ResizeObserver` resizes the chart when the readings column beside it grows on data load, which fires no window resize.
  - The caption "Green dots = live Starlink satellites currently in view" contradicted the legend (visible satellites are blue). The caption and its `radar_sub` key are gone.
  - The table's "Serving" column, empty on every row but one, is gone. The serving tag now sits after the satellite name, which is the first column.
  - Labels written in capitals in the strings themselves now use sentence case: "Serving candidate", "Runners-up", "Range (km)", "Satellite" and others, in en, vi, fr and de.
- Obstruction page:
  - The dome no longer has a black stats box over the southern sky. The box repeated the statistics card next to it.
  - The trend chart has a transparent background instead of ECharts' purple dark-theme default. Its scale goes to the next 10 % (at least 10 %) instead of a fixed 100 %, where a few percent was a flat line on the floor.
  - "Worst elevation" shows its unit (5°).
  - The severity split has one decimal, so "Clear" matches "Clear view" beside it (90.8 %, where it used to show 91 %).
  - Recent events is a dot / time / value grid. The time used to float in the middle of the row.
- Global:
  - The sidebar footer showed a fixed "every 60s", unrelated to the refresh setting in the header. It now shows only the version, and the `every60s` key is gone.
  - The sidebar is 240 px wide, so the bold active item "Obstruction & Alignment" fits on one line in English. It still wraps in German.
  - On the dashboard map, obstructed dots are no longer drawn smaller, so the red sectors stay visible at the denser dot count.
- Verified: lint, format, markup and frontend audits; screenshots regenerated for all 7 languages and checked (en, de), no page errors.

### UI style pass 2: dashboard without repeats, latency chart

- The dashboard said several things more than once. Uptime, firmware and connection were in the overview band, on the connection card and in a "Device status" card. The obstruction share was on its metric card and again in Obstruction Insight, with the main direction and SNR. The device card is gone: the throughput chart now spans the full width, and the dish temperature (when reported) moved to the connection card after the SNR. Obstruction Insight keeps the "obstructed now" badge and the obstruction map, which grows from 148 px to up to 280 px. The map draws more dots on a bigger canvas instead of bigger dots.
- Latency & loss chart: there are now two panels on one time axis, linked by the crosshair. Latency is on top with "ms" on its labels. Loss is thin red bars in a 52 px strip below, scaled to at least 0–5 % and labelled only at the ends. On the shared panel a few percent of loss used to be drawn as tall as the latency curve. Satellite switches are dashed vertical lines with the satellite name in the tooltip, still toggled by the legend. They used to be green diamonds on the axis floor. The 100 ms threshold line lost its arrowhead, which made it look like an annotation.
- Verified: lint, format, markup and frontend audits; screenshots regenerated for all 7 languages and checked (en, zh). The switch lines were checked by injecting two switches into the chart in Chromium, because the demo had none in its window; no page errors.

### UI style pass 1: colour meaning and type

- Colour meaning: green now means only "healthy". Download is cyan and upload violet (`--sl-series-down` / `--sl-series-up`, both themes) instead of green and purple, in the throughput chart and the metric-card sparklines. Obstruction figures get one tone from `obsTone()` (obstruction.js): neutral below 2 %, amber from 2 %, red from 10 %. This applies on the dashboard card, Obstruction Insight, the obstruction statistics and each direction bar (previously all green, even NW at 25.9 %). "Clear view" and "Worst elevation" are no longer coloured. The active nav item is a quiet row with a green left bar instead of a green slab; the serving-satellite card lost its green glow and green name.
- Type: one sans stack (Inter if installed, else the platform UI face; `system-ui` last because on Linux it can resolve to a CJK font with no bold) with `tabular-nums` on the body. Readings (`.mc-value`, `.text-mono`, table `.mono`, chips, tooltips, chart tooltips, the sky-map canvas label) use it instead of Consolas; `--sl-mono` is left for code, logs and secrets. Font sizes are now 7 tokens (`--fs-2xs` … `--fs-2xl`) instead of ~25 values between 0.65 and 1.9 rem. No more all-caps tracked labels (overview strip, metric cards, table headers, banner sections, serving readouts). The header status loses its "● ONLINE ·" prefix ("Online, network OK" in each language), and the English, Vietnamese and French "loss" label is capitalised now that CSS no longer uppercases it.
- Verified: lint, format, markup and frontend audits pass; all 21 screenshots regenerated and checked (en, zh).

### Satellites page: in-range count and serving candidate

- The card titled "DISTINCT IN RANGE / within best comm geometry" showed `totalTle`, the size of the TLE catalogue (10 573), not anything in range. `/api/satellites/visible` now also returns `totalAboveHorizon` (satellites at elevation ≥ 0°), and the card shows it as "Above horizon / satellites at any elevation" in all 7 languages, next to "Visible now (≥25°)".
- The best candidate (radar, serving card) and the predicted serving satellite for handover detection (`satellites/switches.ts`) were the closest satellite above 25°, which was often one that cannot serve a dish: a satellite being deorbited or still raising its orbit (about 200 below 300 km in the snapshot; e.g. STARLINK-2253 at 210 km, picked at 25° elevation over satellites at 60°), or a Direct-to-Cell satellite (636 named "… [DTC]", about 360 km up, serving phones). Both now go through `geo.ts` `canServeDish()` (altitude ≥ `MIN_SERVING_ALT_KM` = 300 km and not `[DTC]`). They still appear on the radar and in the table; visible satellites carry `nonServing`, sorted after the others, never `isBest`, and left out of the runners-up.
- Verified: unit tests for `altitudeKm` / `canServeDish` (262 pass), typecheck, lint, build; on the demo the API gave 523 above the horizon, 73 at ≥ 25°, a best candidate at 74° / 485 km, and DTC satellites present but not chosen. Screenshots regenerated.

### README: short overview in 7 languages, with screenshots

- `README.md` is no longer a copy of the user manual: it is a short overview (features, install, everyday commands, links to the manual, development, license) with three screenshots (dashboard, satellites radar, obstruction map). Translations: `README.zh-CN.md`, `README.ja.md`, `README.ko.md`, `README.vi.md`, `README.fr.md`, `README.de.md`, linked from a language bar at the top of each. The full manual stays in `docs/DishyWarden-User-Manual.md` (English only). `format` / `format:check` now cover `README*.md`.
- Screenshots: `docs/images/<lang>/{dashboard,satellites,obstruction}.png` (1440 px wide, dark theme, the UI in each README's language; 21 files, 4.7 MB). They show simulated data, as the READMEs say.
- `npm run screenshots` (`scripts/screenshots/`) regenerates them: `run.mjs` seeds a throwaway profile (one gRPC device group, a day of history in `metric_raw` / `obstruction_stats`, an observer location), starts `mock-dish.mjs` (a gRPC dish and router built from the bundled protosets, answering status / history / obstruction map / router requests with the time-based values of `demo-data.mjs`) and the built server on 127.0.0.1:18731, with `HEARTBEAT_URL` and `UPDATE_REGISTRY` pointed at a dead local port so nothing is registered or fetched; then `shoot.mjs` runs Playwright in Docker (image from `scripts/screenshots/Dockerfile`, Chromium plus CJK fonts) and shoots each language. `run.mjs --serve` only runs the demo. On this build host (glibc 2.28, too old for the SQLite module) the demo ran in a `node:22-bookworm-slim` container with `--serve`, and the shooter container connected to it.
- Layout: the dashboard shot is centred at 720 px; satellites and obstruction are both shot at 1440 x 1150 and sit in a two-column HTML table so they line up at the same size.
- Simulated data follows a real, mostly idle dish (a screenshot of one was the reference): tens of kbps with a few seconds of ~300 kbps every few minutes, three streaming sessions earlier in the day so the 24 h usage is a few GB, 30-45 ms latency with frequent few-second spikes to 60-90 ms, loss zero nearly always with small spikes, and obstruction figures (dish fraction, trend, events) all derived from the one obstruction map with a slow drift. The seed also fills `dish_history` (1 Hz) for the day, since the 24 h usage is summed from it whenever it has rows.
- Two frontend errors found while shooting, fixed in `web/index.html`: (1) the device-test result modal used `x-show`, so its bindings read `testResult.ok` / `.message` / `.diagnostics` while `testResult` was null and threw on every page load; it is now `<template x-if>`. (2) The satellites radar threw `Cannot read properties of undefined (reading 'get')` on every `resize()` (so it never reflowed on a window resize): ECharts instances were kept in the Alpine component's reactive `_charts`, so calls went through a proxy and ECharts' identity checks (a polar axis finding its polar component) failed. `_charts` is now marked `__v_skip`, which Alpine's reactivity leaves unwrapped. Checked in Chromium: no page errors across page changes, resizes, theme and language switches. Still open: some satellites-page labels are untranslated in Japanese (e.g. "SERVING CANDIDATE").

### Release 0.9.1 (2026-12-03)

Contents: the uninstall command, the restored TLE snapshot and the manual fixes (entries below), plus the CI checkout fix.

- **Bundled TLE snapshot restored**: `server/data/starlink_tle_snapshot.txt` was missing from the published packages (npm 0.8.8 and 0.9.0 had none): `.gitignore` excluded every `data/` folder, so the file was not in the repository and `pack.mjs` found nothing to copy. A first start without internet access therefore had no satellite orbits. The snapshot is now tracked (`.gitignore` excepts this one file; everything else in `server/data/` stays ignored) and refreshed from CelesTrak (Starlink group, 10573 satellites, newest epoch 2026-12-02). `scripts/pack-source.mjs` also skipped every `data/` folder; it now keeps this file, so packages built from the source archive ship it too.
- **CI**: `actions/checkout` cannot check out this SHA-256 repository ("couldn't find remote ref <64-hex id>"; every run before this fix failed at checkout). `.github/workflows/ci.yml` now initialises a SHA-256 repository and fetches the ref by name with the job token. Runs pass since 610316a.
- **Packages** (built on Linux with `SL_LINUX_SMOKE=0`; this host's glibc 2.28 cannot run the bundled native module): Linux x64/arm64, macOS arm64/x64 (full + platform packages), main package (`app.zip` / `app.tar.gz`), source archive, npm stage. The Windows full package was built on Windows; it lacked the TLE snapshot (built from the first source archive, before the `pack-source.mjs` fix), so the file was added to the zip afterwards (identical to the other packages; original kept as `dist-pack/sl-monitor-0.9.1-win-x64.zip.orig`). No Windows platform package this time.
- **GitHub release** [v0.9.1](https://github.com/zleo8759/dishywarden/releases/tag/v0.9.1) "DishyWarden 0.9.1" (tag on `main`): 5 full packages, 2 main packages, 4 Linux/macOS platform packages, `SHA256SUMS-linux.txt`; uploaded sizes match the local files. Release notes: `dist-pack/release-notes-0.9.1.md`.
- **npm**: `sl-monitor@0.9.1` published from `dist-pack/sl-monitor-0.9.1` (main package only, 133 files, dependencies unchanged from 0.9.0, so portable installs can upgrade online). The account requires 2FA for writes: a classic _Publish_ token still asks for an OTP; publishing without one needs a granular token with "bypass 2FA" or an _Automation_ token. The registry answered the publish with `202 Accepted` (queued for processing) and listed it about five minutes later: `latest` is 0.9.1, and the downloaded tarball has version 0.9.1, 133 files, the TLE snapshot and `scripts/uninstall.mjs`. Installed copies upgrade at their next check (2 minutes after start, then hourly).
- **Verified**: `npm run check` (260 tests), `test:package`, `test:uninstall`; Linux x64 package in a Debian 12 container as a normal user without network: starts, `/api/version` = 0.9.1, satellites computed from the `snapshot` source, web assets served, `uninstall --purge` removes program and data. **Not tested**: macOS packages (smoke test needs a Mac), Linux arm64, the Windows package.

### Uninstall command (portable packages included)

- Added `sl-monitor uninstall [--purge]` (`scripts/uninstall.mjs`, dispatched from `scripts/start.mjs`). Portable users run it through the launcher: `SL-Monitor.exe uninstall`, `./SL-Monitor.command uninstall`, `./SL-Monitor.sh uninstall`.
- Order: turn off autostart (errors such as "no platform package" are only reported) → stop the service (if that fails, nothing is deleted) → remove program files → with `--purge`, delete `~/.config/sl-monitor` (database, settings with stored passwords, logs). Without `--purge` the data is kept and a later install picks it up.
- Portable detection matches `classifyInstall`: the package root is `app/` beside `runtime/node(.exe)` and `platform/`. Only the entries the packagers create are removed (`app`, `app.new`, `app.old`, `runtime`, `platform`, `README.txt`, `SL-Monitor.exe|.command|.sh`); other files the user kept there stay, and the folder is removed only if it ends up empty.
- Windows cannot delete running programs (the `node.exe` running the command and the `SL-Monitor.exe` waiting to show its message box are both in the folder), so removal is handed to a detached hidden PowerShell that retries every 2 s for up to 10 minutes.
- npm global install and source checkouts: program files are not touched; the output says to run `npm uninstall -g sl-monitor` or delete the folder.
- `uninstall.mjs` added to the npm `files`, the `pack.mjs` staging list and `test-npm-package`; the three portable README.txt texts and the launcher comments mention the command; user manual (`README.md` and `docs/DishyWarden-User-Manual.md`) gets section 4.5 "Uninstalling".
- Verified: `npm run check` (260 tests); new `npm run test:uninstall` (fake layouts: data kept / purged, user files kept, nothing deleted when stop fails, npm install untouched, Windows script quoting); in a Debian 12 container (no network) the 0.9.0 Linux portable package with the new scripts started, then `uninstall` and `uninstall --purge` removed it as described. **Not yet tested on Windows or macOS.**

### Weekly report and data export removed

- **Weekly report**: removed the "Generate Weekly" button on the Diagnostics page and its preview drawer (summary tiles, slowdown heat-map, obstruction timeline, event timeline): `web/assets/js/pages/report.js`, the drawer markup, state and methods in `web/index.html`, and the `.report-drawer` / `.rep-*` / `.obs-tl-*` styles.
- **Data export**: removed `GET /api/export` (CSV / JSON of metrics, alerts or obstruction stats). It had no UI entry; the weekly report was its only caller. The same data stays available through `/api/history`, `/api/alerts/range` and `/api/obstruction/history`.
- **Text**: removed 20 keys in all 7 languages that only these used: `gen_weekly`, `rep_*`, `dow_*`, and the leftover `exp_fmt_*` from an export dialog removed earlier. Also the leftover `.export-fmt-btn` styles.
- **Unknown API paths now return 404**: the static server used to answer any unknown extension-less path, `/api/...` included, with the page itself (200), so a script calling the removed `/api/export` would have seen a success. Paths under `/api/` now get a 404 (`server/src/static.ts`, with a test).
- User manual (`README.md` and `docs/DishyWarden-User-Manual.md`): weekly report mentions removed.
- Also: `.alerts-side` (alerts page side panel) now has a CSS rule (`min-width: 0`, table scrolls inside the 300px column); `scripts/audit-markup.js` reports no problems.
- Verified: `npm run check` (260 tests); inline app script parses; markup and frontend audits pass; in a container the page no longer references the report, `report.js` is 404 and `/api/history` still works.

### Dependency vulnerability fixes (2026-12-02, `npm audit` 0 findings)

Before the fix, `npm audit` reported 6 findings (1 critical, 5 high). Only `ws` ends up in the release package:

| Package             | Vulnerability                                                                           | Source                                                                             | Shipped with the product | Action                                                                            |
| ------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------ | --------------------------------------------------------------------------------- |
| `ws` 8.21.3         | High: automatic pong replies are unbounded and can exhaust memory (GHSA-37g9-w4hg-h9qr) | Runtime dependency, `/ws` real-time push                                           | Yes                      | Upgraded to 8.23.1; minimum version in both `package.json` files set to `^8.23.1` |
| `cross-spawn` 7.0.6 | Critical: command injection when invoking batch files on Windows (GHSA-ghv9-86vm-4v8m)  | eslint, obfuscation tool                                                           | No (development only)    | Upgraded to 7.1.2                                                                 |
| `zod` 4.1.11        | High: memory exhaustion when validating very large collections (GHSA-mrhx-c7xc-m3w5)    | `javascript-obfuscator` → `@vercel/blob` → `@vercel/cli-config` (pinned to 4.1.11) | No (packaging only)      | Added `overrides: { zod: ^4.6.7 }` to the root `package.json`                     |

- Tried upgrading `javascript-obfuscator` to 5.11.0, but it introduces 3 new high-severity minimatch findings, so it stays at 5.7.0.
- Verification: `npm audit` and `npm audit --omit=dev` both report 0; lint, type check, build and 259 tests pass; the obfuscation tool and ws send/receive were tested and work. Users get the fix only after a new package is built and released.

### npm security scan finding: `clearServiceState` can delete arbitrary files

- **Finding**: the npm scan (2026-12-01) flagged that `clearServiceState(instance, file)` deletes a file at a caller-supplied path, so a caller controlling both arguments could delete arbitrary files (moderate).
- **Actual situation**: the only caller is `POST /api/service/stop` (local only), which passes only the instance ID from an environment variable and uses the default path `service.json`, so it was never exploitable; the `file` parameter existed only for tests.
- **Change** (`server/src/lifecycle.ts`): removed the `file` parameter; the function can only delete the fixed `~/.config/sl-monitor/service.json`. The "does this record belong to this instance" check is split out into the pure function `isOwnServiceRecord` (`instance` must be a non-empty string and match exactly); tests now test this pure function and no longer read or write files.
- **Verification**: type check, build and 259 tests pass. The scan result updates only after a new version is released.

### Windows exe: no more "nothing happens" on startup

- **Symptom**: the first time the exe is opened, there is no feedback and no browser opens.
- **Cause**: the launcher is a windowless program that waits for the service to be ready (up to 60 seconds) before opening the browser, and shows nothing while waiting; on first run Defender scans the freshly extracted `node.exe` and native modules, so the wait is even longer. Double-clicking again starts multiple launchers competing for the same port; if opening the browser fails, the launcher crashes with no message.
- **Change** (`scripts/exe/launcher.cs`):
  - Shows a small "Starting" window (with a marquee progress bar) during startup, closed when the browser opens or an error occurs. Shows Chinese (zh) when the system UI language is Chinese, otherwise English; error dialogs are bilingual too.
  - Only one launcher at a time (named mutex `Local\DishyWarden.Launcher`); a later one waits for the earlier one to finish and then opens the page directly.
  - If opening the browser fails, a dialog shows the page URL.
  - `scripts/pack-exe.mjs` adds a reference to `System.Drawing.dll` at compile time (window icon).
- **Verification**: compiles with Mono `mcs -langversion:5`. **Not yet tested on Windows**; needs to be confirmed by rerunning `node scripts/pack-exe.mjs` on Windows to build the package.

### Linux portable build (offline installer)

- Added `npm run pack:linux` (`scripts/pack-linux.mjs`): outputs `dist-pack/sl-monitor-<version>-linux-{x64,arm64}.tar.gz`, bundling the official Node and better-sqlite3, so the target machine needs no Node / npm and no network. Layout matches the macOS portable build (`SL-Monitor.sh` + `runtime/` + `platform/` + `app/`). Environment variables `SL_LINUX_ARCH`, `SL_NODE_VERSION`, `SL_LINUX_SMOKE`.
- Added platform module `scripts/platform/linux.mjs`: autostart at login uses the systemd user unit `~/.config/systemd/user/sl-monitor.service` (`WantedBy=default.target`, no root needed; starting at boot without logging in requires `loginctl enable-linger`). The `autostart.mjs` message now says Windows / macOS / Linux.
- Requires glibc ≥ 2.29 (required by the better-sqlite3 prebuilt binaries): Debian 11+, Ubuntu 20.04+, RHEL/Rocky 9+; Alpine is not supported.
- Linux was not added to `PLATFORMS` (the npm platform package list), so npm releases are unaffected; `linux.mjs` in the source tree lets source checkouts use autostart as well.
- Tests: in `test-platform` / `test-autostart` the "no platform package" example changed from linux to freebsd, and a Linux autostart lifecycle test was added; tested offline in a Debian 12 container: startup, `/api/version`, status and stop work.
- For the cloud download page and the one-line install script, see the CloudServer README section "Client offline installer download".

### Cloud push off by default

- The toggle to the right of the "Cloud push" card title (`heartbeat_notify.offline`) is now **off by default**: if the value was never saved it counts as off, and it is on only when explicitly saved as `true` (changed together: `getHeartbeatNotify` in `payload.ts`, `PUT /api/config/heartbeat`, the page's `_applyHeartbeat` and the form default).
- When off, registration carries no email / Webhook, and the cloud sends no notifications and only records liveness; cloud registration itself remains always on.
- Upgrade impact: installs that never saved this toggle become off after upgrading; those that saved it on the settings page before (value stored as `true`) stay on.
- Verification: `npm run check` passes (258 tests).

### Email channel gains "Sent by cloud": cloud push no longer needs SMTP

- **Delivery**: the email channel gains a "Delivery" dropdown: "Local SMTP" (default) / "Sent by cloud". Stored as `EmailChannel.delivery`, written only when it is `'cloud'`; old channels lack the field and are treated as SMTP, with unchanged behaviour.
- **Sent by cloud**: only recipients are needed, no SMTP host, port, account, password or sender (`validateNotifyConfig` skips those checks; recipients are still required and must be valid). Mail is sent by the cloud server, and only for "heartbeat lost" notifications; the cloud has no relay API, so local alerts (including test pushes and the offline resend queue) always skip such channels (filtered by `isCloudEmail` in `push.ts`). When switching from cloud back to SMTP, the previously saved SMTP password is kept.
- **Cloud contact**: `contactsFromPush` prefers the first recipient of the first enabled "Sent by cloud" email channel, falling back to the first enabled email channel only if there is none (page `_hbContacts` kept in sync).
- **Settings page**: cloud-delivered channels show only recipients, with a note that the cloud sends the mail and only on heartbeat loss; the test button and "minimum severity" are hidden. The label shows "Cloud email"; the add button and label "SMTP email" are renamed to "Email".
- **Strings**: added `notify_type_email_cloud`, `notify_delivery`, `notify_delivery_smtp`, `notify_delivery_cloud`, `notify_delivery_smtp_hint`, `notify_delivery_cloud_hint`, `notify_to_cloud_hint`; rewrote `notify_type_email` (7 languages).
- **Fix: new strings showed as key names after upgrade** (e.g. `notify_delivery`). Cause: `index.html` was revalidated every time, but JS/CSS were cached for 60 seconds with unversioned URLs, so the browser combined the new page with the old `i18n.js`. `server/src/static.ts` now sends `Cache-Control: no-cache` with `Last-Modified` for all files and replies 304 when the file is unchanged (new test).
- **Verification**: `npm run check` passes (258 tests, 5 new: a cloud channel with only recipients can be saved, recipients are still required, SMTP channels still need a host, cloud channels are preferred as the contact). Tested with the build output: with only a cloud channel, neither real alerts nor test pushes are sent. Settings page not viewed in a browser.

### Cloud registration always on; cloud push options merged into alert push

- **Notification language reported with registration**: on page load and on language switch the page calls the new endpoint `PUT /api/config/ui-lang` (local only; 403 from LAN browsers is ignored), stored as `app_config.ui_lang`; a change triggers immediate re-registration. The registration body gains `lang` (`cloudLang()` in `heartbeat/payload.ts`): the language chosen in the browser, falling back to the alert push language. The cloud sends single-language email / Webhook accordingly (7 languages); old clients that do not send it get bilingual Chinese/English.
- **Cloud email format** (`describe` in `/opt/sl/CloudServer/server/heartbeat.js`): HTML + plain-text parts; header colored by state (offline red / recovered green), a one-line summary (how long offline, detection threshold / duration of this outage), a table with device ID, state, last heartbeat or recovery time, time marked offline, report interval, IP; offline emails include troubleshooting tips; the footer explains why it was received and where to turn it off (path matches the UI wording). All times shown in UTC. The Webhook payload gains `lang` and `downtime_s`.

- **Cloud service sync** (`/opt/sl/CloudServer`, separate directory): no longer sends fault / fault_cleared notifications, `notify_on_fault` is always stored as false, heartbeat `status` is ignored (old clients sending it get no error); latitude/longitude are not stored and admin endpoints do not return them; DB version v3 clears old coordinates on startup and maps the fault state to online. `docs/superpowers/api.yaml` marks `latitude` / `longitude` / `notify_on_fault` / `status` as deprecated and adds `heartbeat_interval`. Cloud self-checks (122) and real-client end-to-end tests (27) pass (local instance, not deployed to the VPS).

- **Changed to a "Cloud heartbeat monitoring" toggle**: the card title changed from "Cloud push" to "Cloud heartbeat monitoring", and the former "Notify on heartbeat loss" checkbox became a toggle to the right of the title, on by default (still stored in `heartbeat_notify.offline`; string `hb_notify_offline` deleted). When on and a usable push channel exists, it re-registers with email and Webhook (`notify_on_offline: true`); when off, registration carries no contact info and the cloud only records liveness. Registration itself is not affected by this toggle. `effectiveContacts` of `GET /api/config/heartbeat` is empty when off.

- **Register on startup** (`server/src/collector/heartbeat.ts`): about 1 second after the service starts, every enabled device group registers with the cloud, then sends heartbeats at the report interval. The "Cloud monitoring" toggle is no longer consulted (`heartbeat_enabled` is no longer read). Registration happens whether or not push is configured: without a push channel, registration carries no contact info, both notification flags are false, and the cloud only records liveness. There is no opt-out and no consent dialog before enabling: this is a confirmed product decision (2026-12-01), not an oversight.
- **Push via cloud**: when alert push is on and a usable channel exists (first recipient of the first enabled email channel, first enabled https Webhook), registration includes these addresses and both options, and the cloud sends notifications. When a channel is deleted or push is turned off, the registration content changes and it automatically re-registers without contact info. The former "withdraw contact info" mechanism (`heartbeat_contact_registered`, `legacyHeartbeatContacts`, `hasHeartbeatContact`) is no longer needed and was deleted.
- **Settings page**: removed the "Cloud monitoring" card (toggle, server / report status, report interval, health check, test heartbeat). With alert push on, a "Cloud push" card appears below the channel card, with a "Notify on heartbeat loss" checkbox (the former "Notify on device fault" was removed, see below) and a read-only display of the addresses the cloud will use. Saving push channels or this option re-registers immediately.
- **Faults use local push only**: the cloud no longer sends "device fault" notifications. `notify_on_fault` in registration is fixed to false and heartbeats no longer carry `status`; the settings page drops the "Notify on device fault" checkbox and string `hb_notify_fault`, and `notify` in `PUT /api/config/heartbeat` accepts only `offline`. Cloud push is left with just "Notify on heartbeat loss"; faults are sent locally through the alert push gates and channels.
- **No latitude/longitude reported** (`server/src/heartbeat/payload.ts`): registration no longer includes `latitude` / `longitude`; the site location stays on the local machine. The IP address is still reported.
- **API**: `PUT /api/config/heartbeat` no longer accepts `enabled`; every save re-registers (when device groups exist). `GET` no longer returns `enabled`. `/api/tools/heartbeat/test` and `/health` are kept but no longer used by the page.
- **Strings**: rewrote `cm_title` ("Cloud push"), `cm_nocontact_warn`, `hb_notify_offline`; the "Cloud push" card shows no description, `cm_enable_hint` deleted. Deleted unused `cm_enable`, `cm_server`, `cm_report`, `cm_notify_what`, `cm_off_hint`, `cm_dns_*`, `cm_net_*`, `cm_registered`, `cm_key_*`, `hb_enable_confirm`, `hb_test`, `hb_testing`, `hb_health*`, `hb_interval`, `hb_ok`, `hb_bad`, `hb_stat_unregistered` (7 languages).
- **Verification**: `npm run check` passes (253 tests). Tested in a container against a local fake cloud: registers without channels after startup → configuring an https Webhook + email and checking both options registers immediately with contacts → turning push off immediately re-registers without contacts → registers immediately after restart. Settings page not viewed in a browser.

### Cloud monitoring contact info merged into push channels

- **Rule**: cloud monitoring no longer has its own "notification email / notification Webhook". Cloud notification addresses come only from alert push channels: first recipient of the first enabled email channel, first enabled https Webhook (`contactsFromPush` in `server/src/heartbeat/contacts.ts`). When the alert push master switch is off, or no such channel exists, it counts as not configured: no registration, no reporting, no cloud notifications.
- **Withdraw contact info** (`server/src/collector/heartbeat.ts`): when a channel is deleted or push is turned off, it first sends the cloud one more registration without contact info (`notify_methods` empty, both notification flags false) before stopping reports; otherwise the cloud would send "offline" to the just-deleted address when heartbeats stop. Devices that still have contact info in the cloud are tracked in `app_config.heartbeat_contact_registered`.
- **Upgrade**: email / Webhook entered separately in old versions is no longer used and is not converted into push channels; such installs, if they have no usable push channel after upgrading, withdraw contact info from the cloud once and stop reporting.
- **Settings page**: the two input fields and the "Fill from push channels" button in the cloud monitoring card were removed, replaced by a read-only display of the addresses currently in use; a red warning shows when no usable channel exists. Saving push channels refreshes the cloud status.
- **API**: `PUT /api/config/heartbeat` no longer accepts `notify.contacts`; `notify` in `GET` contains only `offline` / `fault`, and `effectiveContacts` holds the addresses taken from push channels.
- **Strings**: rewrote `cm_enable_hint`, `cm_contacts`, `cm_contacts_hint`, `cm_nocontact_warn`, `cm_nocontact_short`; deleted `hb_fill_from_channels`, `hb_filled`, `hb_contact_email`, `hb_contact_webhook`, `hb_contacts_hint`, `hb_nocontact`, `hb_notify_title`, `cm_contacts_from_push`, `validation.hbEmail`, `validation.hbWebhook` (7 languages).
- **Verification**: 253 tests pass. Tested in a container against a local fake cloud: nothing sent without channels → registers and reports after configuring a channel → after turning push off, sends one registration without contacts and stops → nothing sent with only a LAN http Webhook → re-registers and reports after switching to an https Webhook; old installs with their own contacts withdraw once after upgrading. Settings page card not viewed in a browser; how the cloud server handles "registration without contacts" could not be confirmed (cloud API not yet deployed).

### License: LGPL-3.0-or-later

- Added `COPYING.LESSER` (full LGPL v3 text) and `COPYING` (full text of the GPL v3 it supplements); `license` in `package.json`, `server/package.json` and `package-lock.json` set to `LGPL-3.0-or-later`; README gains a "License" section.
- Added `THIRD-PARTY-NOTICES.md`: parts adapted from DishyWarden (MIT) keep its copyright and license notice.
- The three files are distributed with the npm package and the production package (`scripts/pack.mjs`, which also produces the app part of the portable packages); `scripts/test-npm-package.mjs` checks they are in the package.
- Source file headers: `SPDX-License-Identifier: LGPL-3.0-or-later` added as the first line of 189 source files (`.ts/.js/.mjs/.cs/.css/.html/.sql/.sh/.ps1/.bat`; second line when there is a shebang or doctype). `npm run license:headers` adds it to new files, and `npm run check` verifies it. Excludes third-party code (`web/assets/vendor`, `server/protos`), docs and build output.
- Copyright holder: Leo Zhang <zleo8759@gmail.com>. Stated in every source file header (above the SPDX line), the README, `THIRD-PARTY-NOTICES.md` and `author` in `package.json`.

### Notification templates aligned with DishyWarden

- **Default request body**: when a Webhook channel has no template, it now sends the same JSON as DishyWarden (`title / content / alert_type / severity / status / timestamp / summary / description / occurrence_count / first_seen / last_seen / duration / recommendations / evidence`). The former built-in payload (`event / meta / text / dashboardUrl`) is no longer sent.
- **Variables**: added DishyWarden's `alert_summary`, `alert_key`, `alert_count`, `alert_recommendations`; `alert_title` is now the alert name and `alert_detail` the cause description (both in the push language); `alert_status` is now `firing / resolved` (was `active / resolved`); `alert_evidence` for recovery and reminder notifications is now the measurement at trigger time. This project's extra variables (`alert_severity_label`, `alert_status_label`, `alert_module`, `alert_ts`, `alert_duration_ms`, `alert_id`, `alert_device`, `dashboard_url`, etc.) are kept.
- **Text source**: alert names, causes and suggested fixes come from the UI translation table's `alm.type / alm.cause / alm.solution`, generated by `npm run gen:alert-texts` into `server/src/alerts/alert-texts.ts` (7 languages, 49 types); regenerate after changing these strings; a unit test checks both sides match.
- **Email**: the subject and the "Type" line show the alert name; added "Cause" and "Suggested fix" lines.
- **Settings page**: the variable list below the template field is updated, and a "Fill in default template" button was added.
- **Verification**: 247 tests pass; checked the default request body for trigger, reminder and recovery notifications against a local receiver in a container. Settings page changes not viewed in a browser; no email actually sent.

### Alert notification mechanism (modeled on DishyWarden: new alert / ongoing reminder / recovery)

- **Ongoing reminders** (new `server/src/alerts/reminder.ts`, migration `015_alert_reminder.sql`): while an alert stays unresolved, it is pushed again every "Reminder interval for ongoing alerts", with status "Still active" and the elapsed duration. Default 180 minutes (matching DishyWarden's 3 hours), adjustable under "Settings → Notifications"; 0 disables; range 10 ~ 10080 minutes. Checked every minute; reminders are notifications only and are not written to the alert log.
- **Gates reminders pass through**: master switch, minimum severity, do not disturb, channel severity and snooze all apply as usual; the "Per-type dedup interval" does not. Reminders blocked by these gates are not counted and are sent the minute after the gate opens. When offline they go into the offline queue.
- **Recovery notifications**: previously recovery notifications were also subject to the dedup interval, so a fault recovering within the interval (default 5 minutes) produced no "Resolved". Now a recovery notification is always sent for faults that were pushed.
- **Flap merging**: a fault re-triggering within the dedup interval is not pushed (existing behaviour), and the recovery of such a merged trigger is not pushed either.
- **Webhook variables**: for reminders `alert_status` stays `active`, `alert_status_label` is "Still active", and `alert_duration` / `alert_first_seen` have values; `event.reminder` in the built-in JSON payload is `true`.
- **Verification**: 244 unit tests pass; ran the full trigger → reminder → recovery → flap-merge flow in a container with a local Webhook receiver. The new settings page input not viewed in a browser; email channel not actually sent.

### Diagnostics: availability uses the dashboard logic; report export removed

- **Availability definition** (`web/assets/js/pages/diagnostics.js`): the color strip now uses `/api/dashboard/timeline`, the same data and the same logic as the dashboard's "Connection": green = online, yellow = degraded (latency or loss above the alert threshold, or just rebooted), red = offline (samples but no traffic), gray = data missing (collection gap). Percentage = share of samples with traffic, same algorithm as the dashboard's "24h availability". The summary line now reads "N slots offline / degraded / data missing". The "≥95% yellow, <95% red" rule from the previous section and `/api/alerts/availability` are no longer used for this card.
- **Places still on the old definition**: the "Availability" metric block on the alerts page and the availability in the weekly report preview still come from `/api/alerts/availability` (only whole seconds of total loss count as outages), which differs from this.
- **Report export removed** (`web/index.html`, `web/assets/css/app.css`): the CSV / JSON / PDF selection and "Export report" button at the bottom of the weekly report preview drawer, `doExport` / `_printReport`, print styles and string `export` are all deleted. The weekly report preview itself is kept; backend `/api/export` is kept (the preview's obstruction timeline still fetches data from it).
- **Strings**: added `av_lg_unknown`, `av_n_offline`, `av_n_degraded`, `av_n_unknown`; `av_no_outage` changed to "No outage or degradation"; deleted `av_lg_some`, `av_lg_bad`, `av_outage_sum`.
- **Verification**: 234 tests pass. Wrote test data with outages, high latency and collection gaps into a container; a headless browser confirmed that at 24h the diagnostics page and the dashboard show the same availability (98.19%) and matching slot states; the weekly report drawer opens and has no export section. Not checked with real device data.

### Diagnostics: availability as time-slot color blocks

- **Display** (`web/index.html`, `web/assets/js/pages/diagnostics.js`): the former per-day bar chart (ECharts, 7 days minimum) is replaced by a color strip like the dashboard's "Connection". The top shows overall availability and total outage duration for the range; each block below is a time slot: green = no outage, yellow = outage with availability ≥ 95%, red = availability below 95%, gray = no data; hovering shows slot, availability and outage duration.
- **Slot sizing**: follows the time range in the top-right (no longer forced to at least 7 days); each slot length is the shortest of 1/5/10/15/30 minutes, 1/2/4/8 hours, 1 day that keeps the count at or below about 96 (15m→1 minute, 1h→1 minute, 6h→5 minutes, 24h→15 minutes). Slots are aligned to round ticks, consistent with server-side bucketing; slots with no data are filled in by the front end as "no data".
- **Data**: still `/api/alerts/availability`, backend unchanged. Overall availability is weighted by sample count.
- **Cleanup**: deleted `initAvailabilityChart` and the never-called `diagnosticsExport`; added strings `av_no_outage`, `av_lg_some`, `av_lg_bad`, `av_outage_sum`, `av_slot` (7 languages).
- **Verification**: wrote test data with two outages and one gap into a container; headless browser screenshots checked 24h (light), 6h (dark) and a 420px narrow screen. Not checked with real device data.

### Dashboard: "Active alerts" list removed

- Deleted the active-alerts table card at the bottom of the dashboard (`web/index.html`) and the string `active_alerts`. The alert banner at the top is kept; it still needs alert records to determine severity, so the `/api/alerts` request was not removed. Not viewed in a browser.

### Settings: cloud monitoring card re-laid out

- **Status area** (`.cm-status`): cloud server reachability, report status and device ID are grouped into one status block below the toggle, with status dots; the device ID changed from a read-only input to plain text. When disabled only the cloud server row and a note are shown.
- **Configuration area**: split into "Notification content" (two checkboxes side by side) and "Contact info" (email and Webhook each take half the width and fill it; empty inputs are outlined red; the "Fill from push channels" button moved to the right of the heading); the left vertical-line indent was removed.
- **Bottom**: report interval and "Health check / Send test heartbeat" on the same row; on narrow screens each area becomes a single column.
- **Strings**: added `cm_report`, `cm_notify_what`, `cm_contacts` (7 languages); deleted `cm_contacts_title`. Functionality and save logic unchanged.
- **Verification**: headless browser screenshots checked the enabled state on wide and 420px narrow screens (light theme, no device groups, no report data); dark theme and the look with real report data not checked.

### Settings update card: shows upgrade time; checks hourly

- **Upgrade time**: removed the "Auto update" toggle and its description, replaced by an "Updated" line. Value (`upgradedAt()`, `server/src/update/index.ts`): completion time of the upgrade that installed the current version; without an upgrade record, the write time of `server/dist/index.js` (first install time; in a source directory, the last build time). A successful upgrade no longer shows an extra line; failures still show the reason.
- **Auto update**: stays on by default, with no toggle on the page any more; backend `PUT /api/config/update` and the two config keys `update_check` / `update_auto` remain, so installs that turned it off before stay off, but it can no longer be turned back on from the page.
- **Check interval**: changed from 6 hours to 1 hour (`CHECK_EVERY_MS`).
- **Strings**: added `upd_time` (7 languages); deleted `upd_auto`, `upd_auto_hint`, `upd_auto_hint_manual`, `upd_last_ok`.
- **Not verified**: this card was not viewed in a browser.

### npm global install wrongly detected as "auto upgrade not supported"

- **Cause** (`server/src/update/index.ts`): detecting an npm global install runs `npm root -g`. When the service runs via login autostart or under a version manager, npm is not on PATH, the command fails and it is classified as `manual`; on Windows / macOS differing path case also made the comparison fail.
- **Fix**: when running npm, the current Node's directory is put first on PATH (`npmEnv`, inherited by the upgrade script too); path comparison is case-insensitive on Windows / macOS; if npm still cannot be queried, it decides by location (under `node_modules/<package name>` with no project `package.json` next to it means global install). The first detection after startup writes a line `[update] install kind: …` to the service log.
- **Verification**: 234 tests pass; simulating "global install + no npm on PATH" in a container gives `npm`. Not verified on real Windows / macOS machines; the portable build's detection logic is unchanged, and no case was found where it misdetects.

### Audit of untranslated strings across languages

- **Japanese, Korean**: `serving_tag` in the detailed satellite table reused the Chinese word for "serving" in Japanese and Korean; both now use their own word for "connected". Also changed three Chinese-style Japanese strings: `obs_sev_moderate`, `rep_avail`, `tok_title`.
- **Other languages**: no leftover Chinese in the English, Korean, Vietnamese, French or German strings; no hard-coded Chinese in pages or scripts either (except the Chinese (zh) entry in the language menu).
- **Filled in 41 missing keys**: Japanese, Korean, Vietnamese, French and German were missing 41 keys (save bars on the notifications and maintenance pages, advanced notification settings, cloud monitoring contacts, chart loading states, etc.), so the page fell back to English; now added, and all 7 languages have matching key counts (zh and en 928; the others 943, the extra 15 being unused old keys such as `hb_ping_*`).
- **Not verified**: not checked language by language in a browser; translations are our own and not reviewed by native speakers.

### Pages no longer show raw error codes or program errors

- **Unified conversion** (`web/assets/js/core/i18n.js`): `errDetail` / `errText` / `withDetail` turn error codes or program errors into text: translated error codes use the translation; network errors (timeout, DNS resolution, connection refused, reset, unreachable, certificate) are grouped into one sentence; unrecognized ones do not show the original text but a generic message, with the original logged to the browser console. `probeDetailText` turns probe result notes (loss, hop count, certificate issuer, dual-DNS comparison, etc.) into text.
- **Where it is used**: device group save/activate/test, clearing the obstruction map, notification save and test send, cloud monitoring registration and heartbeat status, reachability check, update check and upgrade result, latest results in the probe list, alerts page toolbar messages.
- **Filled in translations**: 13 server error codes previously had no translation, so the page showed the code directly (e.g. `validation.sshPortRange`, `group.nameExists`, `auth.badHost`); together with new generic strings that is 38 keys, present in all 7 languages. `cal.noAzimuthData` no longer includes the field name.
- **Alert details**: "Details" (the recorded raw JSON) is now collapsed by default and shown only when expanded.
- **Not changed**: the raw data viewer page, detail JSON in alert email / Webhook bodies, service logs.

### Diagnostics "Local link" row no longer shows raw code output

- In root-cause analysis the value of the "Local link (to Dishy)" row is now plain language: "Connected" when OK, and "Cannot reach Dishy" or "Reading history from Dishy failed" on failure (7 languages). Previously it showed `local_router_ping_loss=1.0` followed by "router not responding", or the internal stage name `poll` / `persistHistory`, and "router not responding" did not match what the row actually checks (whether collection from Dishy failed).
- Also deleted 6 string keys unused by the page that likewise contained raw field names (`lyr_device`, `lyr_obstruction`, `lyr_starlink`, `lyr_dns`, `diag_evi_bad`, `diag_evi_ok`).

### Auto update merged into one toggle

- In "Software Online Update" on the settings page, the two former toggles (automatically check for new versions, automatically upgrade and restart when found) are merged into one "Auto update", on by default: when on, it checks every 6 hours and upgrades and restarts automatically; when off, it does neither ("Check for updates" can still check and upgrade manually).
- With install methods that do not support auto upgrade, the toggle still works: it only checks and notifies on the page, with a different description.
- Storage keeps the two original keys (`update_check`, `update_auto`), and it counts as on only when both are on, so installs that turned off either one stay off. Endpoint `PUT /api/config/update` accepts only `{ auto }`, and `settings` in the status has only `auto`.
- Strings: added `upd_auto`, `upd_auto_hint`, `upd_auto_hint_manual` (7 languages), deleted the 4 keys of the two former toggles.

### Security fixes (origin checks, dependency upgrades, file permissions)

- **Origin checks** (`server/src/auth/request-origin.ts`, wired into `server/src/index.ts` and `server/src/realtime/ws.ts`):
  - Host: every request's Host must be `localhost`, an IP address, the local hostname (including `.local`) or a name listed in `ALLOWED_HOSTS`, otherwise 403 (blocks DNS rebinding).
  - Origin: when `/api/*` and the WebSocket handshake carry an Origin, it must be same-origin with Host; `Sec-Fetch-Site: cross-site` is rejected outright (blocks cross-site requests). Non-browser calls without Origin (launcher, Agent, curl) are unaffected; opening the page via a link from another site still works.
  - New environment variable `ALLOWED_HOSTS` (comma-separated): add names here when accessing via a LAN domain name or reverse proxy.
- **Dependency upgrades**: `fastify` 5.12.8, `@grpc/grpc-js` 1.14.7, `fast-uri`, `nodemailer` 6 → 10.6.1 (`@types/nodemailer` 8); `npm audit --omit=dev` for runtime dependencies is 0; 4 findings remain in dev dependencies (same root cause: `zod`, an indirect dependency of the packaging tool `javascript-obfuscator`), not shipped in the build output, and `npm audit fix` cannot fix them. Minimum versions in both `package.json` files raised accordingly.
- **File permissions** (POSIX): `~/.config/sl-monitor` and the `data` and `logs` directories 0700, the database and its `-wal`/`-shm` and `config.env` 0600; tightened on every startup, so old installs are covered too. Not handled on Windows.
- **Known leftovers**: the new fastify prints a `disableRequestLogging` deprecation warning on startup, with no functional impact; the dependency list changed, so old portable packages cannot auto-upgrade to a version with this change and need a new portable package to be downloaded.

### UI language follows the browser by default

- If no language was chosen in the language menu, the UI uses the first supported language in the browser's preferred languages (`zh-CN` and `zh-TW` both map to Chinese (zh)), falling back to English if none is supported (`initialLang()`, `web/assets/js/core/i18n.js`). Previously the default was always English.
- The language is remembered only when chosen in the menu (`sl-lang` + `sl-lang-set`); otherwise it keeps following the browser.
- Old versions wrote the default `en` to `sl-lang` on every load, so an unflagged `en` does not count as a user choice; other unflagged values can only have come from the menu and still apply.
- The offline page (`web/offline.html`) likewise checks the menu choice first, then the browser language; the cache version in `web/sw.js` is bumped to v2 so the offline page updates.
- The alert push language (the "push language" in notification settings) is a separate setting and is unchanged.

### Default device group (works out of the box)

- On first startup of a fresh install, the device group `Local Starlink` is added and activated automatically: gRPC direct, dish `192.168.100.1:9200`, router `192.168.100.1:9000` (already existed).
- **This addition** (`server/src/config/default-device.ts`): old installs whose device group list was empty before upgrading also get this default group on next startup, only once (`default_device_seeded` flag in `app_config`). Installs with existing device groups are unaffected; disabling or deleting the default group later does not bring it back.
- `scripts/test-default-device.mjs` covers these cases.

### Obstruction overview shows whether obstructed right now

- A status tag is added to the right of the obstruction percentage: "Obstructed now" (red) / "Not obstructed now" (green) / "Current state unknown" (gray), taken from `currentlyObstructed` in the dish status and updated with dashboard refreshes and real-time push. 3 new strings, present in all 7 languages.
- **Parsing change** (`server/src/grpc/parsers.ts`): the dish does not send fields whose value is "false", and this was previously treated as "unknown"; now, as long as the status carries obstruction stats, a missing field is treated as "not obstructed", and only with no obstruction stats at all is it unknown.
- **Not verified**: the tag has not been seen turning red during a real obstruction (the dish reachable from this machine currently reports not obstructed).

### Obstruction preview map in the dashboard obstruction overview

- The obstruction overview card adds a 148px top-down preview map below the text (obstruction percentage, main obstructed direction, signal quality), centered horizontally (`renderObsMini`, `web/assets/js/pages/obstruction.js`), styled after `docs/1.jpeg`: a black disc with a thick ring, filled with a sunflower (golden-angle) dot pattern, white dots clear and red dots obstructed, dots getting smaller toward the horizon; unmapped sky areas have no dots.
- Center is zenith, edge is horizon, up is north. A hollow triangle outside the ring marks north, a solid triangle marks the dish heading (from the azimuth in the status; not drawn if absent). Clicking opens the obstruction page.
- Data reuses `/api/obstruction`, which the card already fetched, with no new request; without an obstruction map a placeholder circle is shown.

### Fix for satellite handoff markers not showing on the dashboard

- **Cause**: satellite handoffs are inferred by a background recorder from the observer location and written to the database; without a location it does nothing. A location locked on the satellites page lived only in the browser and was sent to the backend only when Save was clicked on the settings page.
- **Fix** (`web/index.html`): when the location is locked, and every time the page is opened, the browser's location is synced to the backend; when the browser has no location, the backend's existing location is used.
- **Limitations that still apply**: only handoffs after this fix are recorded; a handoff is recorded only when confirmed by latency data (a clear latency spike at the handoff time); the location endpoint accepts only local access, so the location cannot be set from a page opened on another machine.

### Data acquisition changes

- **gRPC mode (default)**: uses the built-in @grpc/grpc-js directly, no longer trying a local grpcurl first; message definitions come from the bundled `server/protos/dish.protoset` / `router.protoset`, falling back to device reflection if loading fails or `GRPC_PROTO_SOURCE=reflection` is set.
- **SSH mode**: unchanged, runs grpcurl on the jump host.
- **Agent mode**: collected by the remote instance, forcing the remote instance's device group of the same name into gRPC mode (grpc-js); connections are refused if it is in SSH or Agent mode, and the remote instance's active device group is not switched.
- **Fixed two defects in the grpc-js path**: the reflection stream was never closed, causing a guaranteed timeout; when loading from the descriptor set, field names were in underscore form, so requests were encoded empty and response field names did not match the parser.
- **Connection failure diagnosis**: when grpc-js cannot report a reason, an extra TCP probe is done, so logs and "Test Connection" can distinguish connection refused, timeout and no route.

### gRPC device group activation improvements

- **Connection test API**: `POST /api/devices/:id/test`, non-destructive, does not affect enabled device groups; returns an error category, specific reason and suggested fix.
- **Activation timeout**: increased from 20 to 40 seconds (the first gRPC reflection can take 10–20 seconds); suggests retrying after a timeout.
- **Front end**: the settings page "Device management" adds a "Test Connection" button (`testDeviceGroup` in `web/index.html`), disabled during the request, with success/failure shown in different colors.
- **Error display**: specific reasons replace the generic `group.configInvalid`.

### Security hardening

- `PUT /api/config/refresh`, `/observer` and `/retention` now allow local access only (previously there was no check, and the LAN could wipe history data via retention).
- traceroute changed from `exec` with a concatenated shell command to `execFile` with an argument array; leading `-` is stripped from traceroute and ping targets to prevent command-line argument injection.

### Code style

- Source comments (TypeScript/JavaScript/CSS/HTML/SQL/Shell/PowerShell/batch) are now all in English. UI strings, log and console output, email templates and other runtime strings are out of scope.

### Backend text internationalization

- Calibration guidance now returns `cal.*` i18n keys plus parameters, rendered by the front end with the new `tf()` interpolation; the `rotateDirZh` / `directionZh` fields were removed.
- Alert push (email / Telegram / Home Assistant) labels now come from the server-side dictionary `server/src/alerts/messages.ts`, with the language chosen by the new `lang` field in the notification config (default `zh`); the push language can be chosen under "Notifications" on the settings page.
- `PUT /api/devices/:id` returns `group.deactivateFirst` when editing an enabled device group; Agent error messages are now in English, consistent with other diagnostics.
- The connection test (`POST /api/devices/:id/test`) `message` and `diagnostics.suggestion` are now `{ key, params }` (`connTest.*`), rendered by the front end with `tf()`; strings returned by old servers are shown as is. `diagnostics.error` is still the raw English error.
- The front-end dictionary `i18n.js` is complete: 631 keys in each of the 7 languages, fully matching (previously Japanese, Korean, Vietnamese, French and German each lacked 300+, and `validation.dishPortRange` / `sshHostRequired` / `agentHostRequired` existed only in Chinese). New translations are AI-generated; review by native speakers is recommended.

### Alert states and severities reorganized

- Alerts have only two states: **Active** and **Resolved**. Added `server/src/alerts/occurrences.ts`, which merges the trigger row and recovery row of one fault into a single record (with recovery time and duration); those still registered in `active_alert` are active, and everything else (resolved faults, transient events, old records from before migration 007) counts as resolved. The former "event" state is removed.
- Alert severities are unified as **Critical / Warning / Info** (`critical` / `warning` / `info`); the UI, notification settings dropdown, routing matrix header and fault distribution legend all show localized names (`severity_*`).
- `/api/alerts`, `/api/alerts/range`, `/api/alerts/summary` (field `firing` renamed to `active`) and alert CSV/JSON export all return merged records; per-module stats and trend aggregation no longer double-count recovery rows.
- Push message (email / Telegram / Home Assistant) subjects and bodies show localized severity and state; Webhook JSON gains `event.status`, and `severity` stays the raw value.

### Portable packages published to GitHub Releases

- `npm run release:github -- --repo <owner>/<name>`: builds portable packages (the macOS package on any OS; on Windows, the Windows package too), creates the `v<version>` Release (reused if it exists), and uploads the full package, main package, platform sub-packages and checksum file `SHA256SUMS-<os>.txt`. Running it again on another OS adds that OS's packages to the same Release.
- Options: `--draft` (create a draft first), `--no-build` (upload only what is already in `dist-pack/`), `--notes-file <file>`, `--dry-run` (only list files to upload). The repository can also be given via the `GH_REPO` environment variable or `repository` in `package.json`.
- Authentication: environment variable `GITHUB_TOKEN` / `GH_TOKEN` (needs contents write permission on the repository); otherwise the token of a logged-in GitHub CLI is used.

### Automatic version check and auto upgrade

- 2 minutes after the backend starts and every 6 hours after that, it queries the npm registry for the latest version of this package (sending only the package name); when a new version is found and auto upgrade is allowed, it upgrades and restarts automatically. The two toggles are under "Settings → Notifications & Maintenance → Software Online Update", both on by default and individually switchable; "Upgrade and restart now" is also available manually.
- The upgrade is done by the standalone `scripts/update.mjs` (the service cannot replace itself): stop service → install → start; on failure it restores the previous version and starts it. The process is logged to `~/.config/sl-monitor/logs/update.log`, and the result is recorded in `update.json` and shown on the settings page.
  - **npm global install**: `npm install -g <package>@<version> --ignore-scripts`.
  - **Portable build**: downloads the main package from the npm registry and verifies sha512, replaces the `app` folder, keeping its `node_modules`. If the new version changes dependencies or the platform interface version, auto upgrade is refused (the service is not stopped) and the user is told to download a new portable package.
  - **Other install methods** (source directory, extracted main package, container): only notifies about the new version, no auto upgrade.
- After auto upgrade to a version fails, it is not retried on schedule, to avoid repeatedly stopping the service; the manual button can still retry.
- Endpoints: `GET /api/update/check`, `GET /api/update/status`, `PUT /api/config/update`, `POST /api/update/apply` (the last two local only). Test environment variables: `UPDATE_REGISTRY`, `UPDATE_FIRST_CHECK_MS`.

### Page after the service stops

- Refreshing the page after stopping the service no longer shows `{"error":"Service Unavailable"…}` or the browser's connection error, but a "Service not running" page (`web/offline.html`): it explains how to restart, and refreshes automatically when the service is back.
- During shutdown the server returns this page directly; after the process exits it is served by a Service Worker (`web/sw.js`) that does only this and caches nothing else. Browsers allow Service Workers only on localhost or https, so when accessing via LAN IP over http, the browser's own error page still appears after the process exits.

### Database upgrade robustness

- Fixed startup failure after upgrade `duplicate column name: device_id`: old migrations ran statement by statement and were recorded only at the end, so an interrupted startup or two instances starting at once could leave a database with "column added, migration not recorded", failing on every later startup. Migrations now run in a transaction and skip existing columns, so such databases complete the upgrade automatically.
- The schema changes needed for per-device data (formerly 013 / 014) are now checked and corrected against the actual schema at startup, idempotently, which can repair interrupted upgrades.
- When a database upgrade takes long, the service notifies the launcher, which no longer treats it as a startup timeout and kills it.

### Multiple devices enabled at once, with view switching

- Multiple device groups can be enabled at once: each enabled device group is collected in the background at the sampling interval (with its own collection state, alert evaluation, cache and connection), independently.
- When more than one device is enabled, a device dropdown appears at the top of the page to switch the device being viewed; the choice is saved in the browser. Requests specify the device via the `X-Device-Id` header (`?device=` for download links); without it the default device is used (the most recently enabled device group).
- Each device group on the settings page has its own "Enable / Disable"; new endpoint `POST /api/devices/:id/deactivate`, and `GET /api/devices` returns `activeIds`.
- Cloud monitoring registers and reports heartbeats separately for each enabled device (each with its own device ID).
- Migration `014_device_keys.sql`: per-device tables now use (device group, time) as primary key, so data from two devices in the same second no longer overwrite each other.
- Implementation: `server/src/config/device-context.ts` carries the "current device" in an async context, and each collector poll and each HTTP request runs in the corresponding device's context.
- Location estimation still applies only to the default device; in Agent mode the remote instance still answers with its own default device.

### Traceroute probe and page naming

- Network probes gain the type "Traceroute" (minimum interval 60 seconds), with results shown in the traceroute card on the "Diagnostics" page; the former separate traceroute settings card and `/api/config/traceroute` endpoint are removed, and old settings are converted into a probe on upgrade. Manual traceroute on the diagnostics page is available when an enabled Traceroute probe exists.
- The product name on the page changed from "SL Monitor" to "DishyWarden" (title, sidebar, footer and messages); the CLI name `sl-monitor`, package name and data directory are unchanged.

### Device ID and per-device data

- **Device ID**: the device ID reported by cloud monitoring is system-generated and not editable, one unique ID per device group (`app_config.device_codes`); an install's pre-upgrade ID is inherited by the first device group that needs an ID. Nothing is reported when no device group is enabled.
- **Per-device data** (migration `013_device_scope.sql`): samples, 1 Hz history, obstruction trends, router / WiFi snapshots and satellite handoff records all carry their device group, and queries return only the enabled device group's data; after switching device groups, the dashboard, charts, 24h summary and export show only that device's own history. Old pre-upgrade data is assigned to the device group enabled at the time on first startup.
- Alerts were already recorded per device group; probes, traceroute and location estimation belong to the server itself and are not per device.

### Settings tabs reorganized

- The "Connection" tab is merged into the "General" page, with device connection at the top of the General page; the settings page now has three tabs: "General", "Notifications & Maintenance", "Alerting".

### Satellite zenith chart redesign (modeled on DishyWarden)

- The polar zenith chart changed from a hand-drawn canvas to an ECharts polar chart with four fixed series: visible satellites, candidate satellites (less than 25° from the primary candidate), primary candidate (pulse animation), dish pointing (cross, from the pointing angle reported by the dish).
- The legend is inside the chart and can be clicked to show / hide a category; hovering shows satellite name, elevation, azimuth and distance; colors follow the theme.
- Below the candidate satellites card, a new "Ephemeris (TLE)" card shows: ephemeris update time, time since last update, source (fetched online / local cache / built-in snapshot). `/api/satellites/visible` gains `tleUpdatedAt` and `tleSource`, and `tleAgeMs` is fixed (it previously returned the computation time, not the ephemeris age).

### Cloud monitoring (formerly "heartbeat reporting")

- The server is fixed to `https://cloud.dishywarden.com`, and the settings page no longer has a server address; for testing, the environment variables `HEARTBEAT_URL` and `HEARTBEAT_PUBKEY` can point to another server.
- Merged into the "Outbound alert push" section (the settings page no longer has a separate "Cloud monitoring" section; in the overview the "Alert Configuration" item shows both push and cloud status).
- **On by default**: `heartbeat_enabled` unset counts as on; if the user explicitly turned it off (value `false`) it stays off.
- When enabled (or saved while enabled), register is called immediately, reporting device ID, report interval (`heartbeat_interval`, not yet in RegisterRequest in `api.yaml`) and notification email / Webhook.
- Contact info comes from push channels, see "Cloud monitoring contact info merged into push channels" above (notification email / Webhook could previously be entered separately; removed). Without a usable channel or an enabled device group, saving is allowed, but there is no registration or reporting, and the settings page shows a notice.
- When disabled, the heartbeat only does DNS resolution and internet reachability checks (hitting the cloud's `/healthz`), reports no device info and raises no alerts.
- The settings page adds a "Health check" button (`POST /api/tools/heartbeat/health`).
- Public key: after enabling, fetched automatically from `GET <cloud>/api/v1/public-key` (PEM text or JSON), refetched after 24 hours or when rejected by the server.
  - When the package includes a public key (`server/keys/cloud-public-key.pem`, or environment variable `HEARTBEAT_PUBKEY`): it is used for encryption, and the cloud-published key is checked against it; reporting stops on mismatch.
  - When the package has no public key: no check; the cloud-published key is used directly.
  - **The cloud does not yet provide the public-key endpoint, and the register / heartbeat endpoints are not deployed either (all return 404).**
- The "Traceroute" settings moved from "Notifications & Maintenance" to below the network probes on the "Alerting" page, with their own save button.

### Stopping the backend service from the page

- A "Backend service" card is added at the bottom of "Settings - Notifications & Maintenance", which can stop the backend (with confirmation). After stopping, the page shows "Service stopped" and how to restart, and refreshes automatically when the service is back.
- Endpoint `POST /api/service/stop`, local access only; performs the same cleanup as `sl-monitor stop` and clears the launcher's run record. Does not affect the login autostart setting.

### Dashboard redesign (modeled on DishyWarden)

- **Overview strip**: network status with 24h availability, 24h usage, 24h outage count, alignment status, uptime and firmware, all on one row.
- **Metric cards with trends**: six cards for connection, latency, packet loss, download, upload and obstruction, each with a mini trend and peak over the selected time range; the connection card uses a color strip to show the worst state per time slice (online / degraded / offline / data missing).
- **Data gaps**: periods where collection stopped break the line on both charts and are marked with a gray "No data" band, instead of being joined by a straight line; when the latest sample is older than 3 collection intervals (at least 90 seconds), a notice at the top says the data is stale.
- **Active alert banner**: when there are active alerts, a notice at the top of the page links to the alert center.
- New endpoint `GET /api/dashboard/timeline?from&to&points&slots`: returns bucketed samples, gaps, status blocks, data freshness and the 24h summary in one go; charts, color strip and stale notice all use the same result. The logic is in `server/src/dish/timeline.ts` (with unit tests).
- Chart colors follow the theme; periodic refresh no longer flashes the loading state; fixed the page being stretched by the alert table on narrow screens.

### Alerting extensions (ported from DishyWarden)

- **Rule engine**: 19 threshold, state and cross-sample rules, with trigger/recovery hold times; thresholds and toggles are adjusted under "Settings - Alerting".
- **Device isolation**: alerts are recorded per device group; disabling or switching device groups closes the old device's alerts; probe alerts belong to the server and are unaffected by device switching.
- **Webhook templates**: custom request bodies, validated before saving, with preview.
- **Offline resend**: when offline, notifications for internet channels are queued and resent merged after recovery; LAN channels send as usual.
- **Probes**: ping / dual DNS (the old single DNS and TLS probes keep running, but the UI no longer offers creating them), results stored in the database; all public pings failing, LAN ping failing, or dual DNS failing 3 times in a row raises an alert; recommended probes can be added in one click.
- **Snooze and false positives**: snooze notifications by type on the alerts page, or mark an alert as a false positive.
- **Tests**: added unit tests (`npm test`) and a CI workflow.

### Distribution and operations

- npm global install, `sl-monitor status / stop / restart`.
- User-level background service, logs at `~/.config/sl-monitor/logs/server.log`.
- Windows / macOS login autostart (`sl-monitor autostart enable|status|disable`).
- Runtime config, data and logs all live in `~/.config/sl-monitor/`.
- ESLint + Prettier code style checks (`npm run check`).

## Current environment

| Item            | Status                                                                                               |
| --------------- | ---------------------------------------------------------------------------------------------------- |
| Dependencies    | Installed (`npm install --ignore-scripts`; `better-sqlite3` uses the prebuilt binary in the package) |
| Checks          | `npm run check` passes (lint, formatting, type check, build, unit tests)                             |
| Version control | The current directory is not a git repository                                                        |

The `better-sqlite3` prebuilt binary needs glibc 2.34 or later. On older systems (e.g. Debian 10) the service cannot start directly;
it can be run in a container:

```bash
npm run build
docker run --rm -p 8731:8731 -e HOST=0.0.0.0 -v "$PWD":/app:ro -w /app \
  -v sl-monitor-data:/root/.config/sl-monitor \
  node:22-bookworm-slim node server/dist/index.js
```

## Known issues

- Front-end business logic is embedded in `web/index.html`; ESLint does not check it, and there is no type checking.
- The expert mode default password is `change-me`; set `EXPERT_PASSWORD` in `config.env` when deploying.
- The settings page "Test Connection" result dialog logs 4 Alpine expression errors to the console when no test has run (`testResult` is evaluated while empty); no functional impact.
- In `i18n.js`, the five languages Japanese, Korean, Vietnamese, French and German have 41 fewer keys than Chinese and English (`ops_*` etc.) and fall back to English when displayed.

## Next steps

1. Initialize a git repository.
2. Work through the README "To do" list: 3D constellation view, expert mode, modularizing the inline HTML scripts, TUI.
