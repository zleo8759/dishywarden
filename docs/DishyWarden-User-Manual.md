# DishyWarden User Manual

**Starlink monitoring and analysis software — version 0.11.2**

DishyWarden (package name `dishywarden`) collects live data from your Starlink dish and router, stores it locally, analyses it, and alerts you when something goes wrong. It runs as a small background service on your computer, and you use it from a web browser.

---

## Contents

1. Introduction
2. System Requirements
3. Installation
4. Starting, Stopping, Auto-start and Uninstalling
5. First Run
6. The Interface at a Glance
7. Dashboard
8. Obstruction & Alignment
9. Satellites
10. Alerts
11. Diagnostics
12. Settings — General
13. Settings — Notifications & Maintenance
14. Settings — Alerting
15. Monitoring Remote Sites
16. Configuration File Reference
17. Troubleshooting
18. Alert Reference
19. Licence

---

## 1. Introduction

DishyWarden gives you a complete view of your Starlink connection:

- **Live monitoring** — network quality, throughput, latency, packet loss, signal quality, obstruction and device health, updated in real time.
- **History** — every sample is stored in a local SQLite database, so you can look back over hours, days or weeks.
- **Analysis** — obstruction sky-maps, alignment guidance, visible satellites and a layered root-cause diagnosis.
- **Alerts** — more than 20 built-in rules (offline, high latency, packet loss, overheating, frequent reconnects, router offline, service restricted and more), plus network probes you define yourself.
- **Notifications** — email and webhook push (Telegram bots, Feishu, Bark, Home Assistant and others), with routing rules, do-not-disturb hours and an offline queue that delivers notices once the internet is back.
- **Multi-site** — monitor several dishes from one console.
- **7 languages** — English, Chinese, Japanese, Korean, Vietnamese, French and German.

Your measurements and location are stored on your computer only. By default, DishyWarden sends an encrypted heartbeat without measurements or location to its cloud server (§13.4), downloads satellite orbits from CelesTrak and looks for updates on npm. Notifications and remote login send data only after you turn them on.

---

## 2. System Requirements

| Item             | Requirement                                                                                               |
| ---------------- | --------------------------------------------------------------------------------------------------------- |
| Operating system | Windows 10/11 (x64, arm64), macOS (Apple silicon or Intel), Linux (x64, arm64)                            |
| Node.js          | Version 22 or later — **only** for the npm install; the portable packages include their own runtime       |
| Linux C library  | glibc 2.29 or later (Debian 11, Ubuntu 20.04, RHEL 9 or newer; not Alpine)                                |
| Browser          | A current version of Chrome or Edge (other modern browsers generally work)                                |
| Network          | The computer must be able to reach the dish (normally `192.168.100.1`). For remote sites, see Section 15. |
| Port             | `8731` must be free on the computer running DishyWarden                                                   |

---

## 3. Installation

Choose **one** of the following methods.

### 3.1 Portable package (recommended for most users)

No Node.js installation is needed, and nothing is downloaded during installation (offline packages). Download page: <https://cloud.dishywarden.com/downloads/>

**One-command install (computers with internet access)**: picks the package for your system, verifies it, installs, starts and enables start at login.

```bash
# Linux / macOS
curl -fsSL https://cloud.dishywarden.com/install.sh | sh
```

```powershell
# Windows (PowerShell)
irm https://cloud.dishywarden.com/install.ps1 | iex
```

Offline computers: download the package and `install.sh` / `install.ps1` from the download page, copy them over and run
`sh install.sh ./dishywarden-<version>-linux-x64.tar.gz` (Windows: `powershell -ExecutionPolicy Bypass -File install.ps1 -Package .\dishywarden-<version>-win-x64.zip`).
You can also extract and run the package by hand as described below.

**Windows**

1. Download `dishywarden-<version>-win-x64.zip`.
2. Extract it to a folder of your choice (for example `C:\DishyWarden`).
3. Double-click **`DishyWarden.exe`**.

**macOS**

1. Download `dishywarden-<version>-macos-arm64.tar.gz` (Apple silicon) or `-macos-x64.tar.gz` (Intel).
2. Extract it. Do **not** keep it in _Downloads_, _Desktop_ or _Documents_ if you plan to use auto-start — macOS restricts background programs from those folders.
3. The program is not signed by Apple. Before the first run, follow the steps in the included `README.txt` to allow it to open.
4. Double-click **`DishyWarden.command`**.

**Linux**

1. Download `dishywarden-<version>-linux-x64.tar.gz` (`-linux-arm64.tar.gz` for ARM devices). Needs glibc 2.29 or newer (Debian 11+, Ubuntu 20.04+, RHEL 9+); Alpine is not supported.
2. Extract it: `tar -xzf dishywarden-<version>-linux-x64.tar.gz`.
3. Run **`./DishyWarden.sh`** and open the address it prints in your browser.

> **Older installs.** Up to version 0.11.0 the launcher was named `SL-Monitor.exe`, `SL-Monitor.command` or `SL-Monitor.sh`. An upgrade keeps it under that name, and it works as before; use it wherever this manual says `DishyWarden.…`.

> **Split packages.** The portable release is also offered as a common _app_ package plus a per-platform package. If you downloaded them separately, put the `app` folder from the app package inside the platform folder. For most upgrades you only need to replace the `app` folder.

### 3.2 npm global install

Requires Node.js 22 or later.

```bash
npm install -g dishywarden --ignore-scripts
dishywarden
```

> **Important:** always include `--ignore-scripts`. The SQLite module already ships with prebuilt binaries; without this flag npm tries to compile it and fails on machines without a C++ toolchain.

### 3.3 One-click install scripts (from a source checkout)

```bash
# macOS / Linux
chmod +x install-deps.sh restart.sh
./install-deps.sh
```

```powershell
# Windows (PowerShell) — or double-click install-deps.bat
.\install-deps.ps1
```

The script installs dependencies, checks that SQLite loads, builds the service and starts it in the background. Use `restart.sh` / `restart.ps1` / `restart.bat` to restart it later.

### 3.4 Docker

Image: [`dishywarden/dishywarden`](https://hub.docker.com/r/dishywarden/dishywarden), for x64 and arm64. Settings and history are kept in the volume `dishywarden`.

**Linux host**:

```bash
docker run -d --name dishywarden --restart unless-stopped --network host \
  -e TZ=Europe/Berlin -v dishywarden:/home/node/.config/sl-monitor dishywarden/dishywarden
```

Open `http://localhost:8731` on that computer. With host networking everything in this manual applies as it does without Docker: that computer changes settings, other devices sign in and view (§15.1). On a server without a screen, open the page through an SSH tunnel (§15.1).

**Docker Desktop (Windows, macOS)**, or wherever host networking is not wanted:

```bash
docker run -d --name dishywarden --restart unless-stopped -p 127.0.0.1:8731:8731 \
  -e HOST=0.0.0.0 -e LOCAL_NETWORKS=gateway,192.168.65.1 \
  -v dishywarden:/home/node/.config/sl-monitor dishywarden/dishywarden
```

- `LOCAL_NETWORKS` tells DishyWarden that requests from the container's gateway (`192.168.65.1` in Docker Desktop) come from this computer. Without it, the page can neither be used without signing in nor change settings.
- **Keep `127.0.0.1:` in front of the port.** Without it, other devices may be taken for this computer and get full control. To view from other devices, use remote login (§15.2); the switch **Sign-in from the local network** is not shown in this mode.
- If "This action is allowed from this machine only" appears, Docker uses another gateway address: find it with `docker network inspect bridge` and add it to `LOCAL_NETWORKS`.

**Compose**: use [`compose.yaml`](../compose.yaml) from the repository; the lines for Docker Desktop are in it as comments.

**Updating**: a container does not update itself, the page only says that a new version exists. Your data stays in the volume.

```bash
docker pull dishywarden/dishywarden
docker rm -f dishywarden     # then the same "docker run" as before
docker compose pull && docker compose up -d     # with Compose
```

- **Stop service** on the settings page restarts the container because of `--restart unless-stopped`; use `docker stop dishywarden`. The commands `dishywarden start`, `stop` and `autostart` are not used with Docker.
- Settings of §16 can be given with `-e`; those win over `config.env` in the volume. `TZ` sets the time zone for do-not-disturb hours.
- Logs: `docker logs dishywarden`. To delete everything: `docker rm -f dishywarden && docker volume rm dishywarden`.
- With a folder instead of the volume, the folder must belong to user ID 1000.

---

## 4. Starting, Stopping, Auto-start and Uninstalling

### 4.1 Opening the web interface

Once the service is running, open **http://localhost:8731** in your browser.

The interface also fits phone browsers: on a narrow screen tables become short blocks, and the time range, language and theme are behind the **⋮** button. By default the service only listens on this computer. To open it from other devices on your network, switch on **Sign-in from the local network** (Section 15.1).

### 4.2 Service commands

The service runs in the background by default; closing the terminal does not stop it.

| Command                              | What it does                                                                       |
| ------------------------------------ | ---------------------------------------------------------------------------------- |
| `dishywarden` or `dishywarden start` | Start the service in the background                                                |
| `dishywarden status`                 | Show whether the service is running                                                |
| `dishywarden stop`                   | Stop the service                                                                   |
| `dishywarden restart`                | Restart the service                                                                |
| `dishywarden uninstall`              | Remove the program (see 4.5)                                                       |
| `dishywarden --foreground --debug`   | Run in the current terminal with debug logging (stop the background service first) |

With the portable package, replace `dishywarden` with the launcher in the program folder: `DishyWarden.exe` on Windows (from a command prompt in that folder; the result is shown in a message box), `./DishyWarden.command` on macOS, `./DishyWarden.sh` on Linux.

You can also stop the service from the web page: **Settings › Notifications & Maintenance › Backend service › Stop service**. After that, the service can only be started again on the computer itself.

### 4.3 Start automatically at login

```bash
dishywarden autostart enable    # turn on
dishywarden autostart status    # check
dishywarden autostart disable   # turn off
```

- No administrator rights are needed. The service starts after **you** log in, not before.
- Disabling auto-start does not stop a service that is already running.
- If you move Node.js or the program folder, run `enable` again. `dishywarden uninstall` turns it off for you.
- How it is set up: Windows uses a sign-in entry for your user, macOS a LaunchAgent (`~/Library/LaunchAgents/com.sl-monitor.autostart.plist`), Linux a systemd user service (`~/.config/systemd/user/sl-monitor.service`).
- **Linux** needs systemd. The service starts when you log in (also over SSH). To start it at boot without anyone logging in, run once: `sudo loginctl enable-linger $USER`.

### 4.4 Where files are kept

| Path                                       | Contents                                  |
| ------------------------------------------ | ----------------------------------------- |
| `~/.config/sl-monitor/config.env`          | Configuration file (optional)             |
| `~/.config/sl-monitor/data/`               | SQLite database and satellite orbit cache |
| `~/.config/sl-monitor/logs/server.log`     | Service log                               |
| `~/.config/sl-monitor/autostart-error.log` | Auto-start launcher errors                |

On Windows, `~` means your user folder, e.g. `C:\Users\<you>`.

### 4.5 Uninstalling

```bash
dishywarden uninstall           # remove the program, keep your data
dishywarden uninstall --purge   # remove the program and all data
```

With the portable package, run the launcher with the same words: `DishyWarden.exe uninstall` (Windows, from a command prompt in the program folder), `./DishyWarden.command uninstall` (macOS) or `./DishyWarden.sh uninstall` (Linux).

The command turns off auto-start, stops the service and then:

- **Portable package** — deletes the program files (`app`, `runtime`, `platform`, the launcher and `README.txt`). Other files you put in that folder are kept; the folder itself is removed when it ends up empty. On Windows the files disappear a few seconds after you close the message box.
- **npm install** — leaves the program in place and tells you to run `npm uninstall -g dishywarden`.
- **Source checkout** — leaves the program in place; delete the folder yourself.

Your data in `~/.config/sl-monitor/` (database, settings including stored passwords, logs) is kept, so a later install continues where this one left off. Add `--purge` to delete it as well. If the service cannot be stopped, nothing is deleted.

---

## 5. First Run

On first start DishyWarden:

1. Creates its database automatically.
2. Creates and activates a default **Local gRPC** device group pointing at the standard Starlink addresses: dish `192.168.100.1:9200`, router `192.168.100.1:9000`.

If your computer is connected to the Starlink network (directly or through the Starlink router), data starts appearing on the Dashboard within a few seconds.

**Recommended first steps**

1. **Check the connection** — the header shows **● ONLINE · Network OK** when the dish is reachable.
2. **Set your location** — _Settings › General › Terminal Location_. This is required for the Satellites radar.
3. **Add network probes** — _Settings › Alerting › Network probes › Add recommended probes_.
4. **Set up notifications** — _Settings › Notifications & Maintenance › Alert Configuration_, add an email or webhook channel and click **Test this channel**.

---

## 6. The Interface at a Glance

### 6.1 Navigation menu

| Page                        | Purpose                                                                        |
| --------------------------- | ------------------------------------------------------------------------------ |
| **Dashboard**               | Live status and key metrics                                                    |
| **Obstruction & Alignment** | Sky-map of obstructions, trends, and dish pointing guidance                    |
| **Satellites**              | Polar radar of Starlink satellites in view and a data table                    |
| **Alerts**                  | Active and resolved alerts, statistics, snooze and false-positive marking      |
| **Diagnostics**             | Network topology, fault root-cause tree, route trace                           |
| **Settings**                | Devices, location, data retention, notifications, alert rules, probes, updates |

On narrow screens the menu folds into a button at the top left.

### 6.2 Header controls

- **Connection status** — _● ONLINE · Network OK_ or _● OFFLINE · Disconnected_.
- **Device selector** — chooses which device you are viewing. Every active device keeps being collected in the background regardless of which one is shown.
- **Range** — the time window for charts: **15m**, **1h**, **6h** or **24h**.
- **Auto refresh** — choose a refresh interval, or **Manual**. The **Refresh now** button updates immediately.
- **Theme** — toggle light / dark mode.
- **Language** — switch between the 7 supported languages. The choice is remembered in your browser.

On small screens some of these controls are under the **More controls** button.

---

## 7. Dashboard

The Dashboard is the home page.

**Status overview** — a large banner shows _All systems OK_ or _Disconnected_. When alerts are active it shows _Alerts active_ or _Critical alerts active_ and the number of active alerts.

**Metric cards**

| Card            | Shows                                                           |
| --------------- | --------------------------------------------------------------- |
| Network Quality | Latency to the Starlink point of presence (PoP) and packet loss |
| Throughput      | Current download and upload speed, with the peak value          |
| Obstruction     | Current obstruction rate and state                              |
| Signal Quality  | Signal-to-noise ratio                                           |
| Alerts          | Number of active alerts                                         |
| Device Status   | Online / Searching / Booting / No service                       |

**Status bar** — Uptime, System Status, Firmware, Connection, Satellites Connected, Average Temp and Location.

**24-hour summary** — 24h availability, 24h data usage, number of outages, and a colour strip of the last 24 hours:

- green — **Online**
- amber — **Degraded**
- red — **Offline**
- grey — **No data** (collection was interrupted, so the state is unknown)

**Charts** — _Latency & Loss Trend_ and _Realtime Throughput_, following the Range selected in the header. Satellite switches predicted from orbital data are marked on the latency chart as violet ticks in a thin strip between latency and loss. Only switches that latency has not confirmed are shown (the dish does not report which satellite it uses).

Hover a tick to see the satellite and the time. Switches are tracked only while DishyWarden runs and a site location is set in Settings. Without a location, the chart header says so.

> **Stale data.** If the dish stops answering, a notice "No new data for …" appears. The values shown are then from the last successful sample, whose time is displayed.

---

## 8. Obstruction & Alignment

This page has two tabs.

### 8.1 Obstruction tab

- **Obstruction Sky-Map** — a heat-map centred on the dish. The centre is straight up (zenith, 90°) and the rim is the horizon (0°). Red areas are where the view of the sky is blocked. The antenna facing and the desired beam direction are marked.
  - Sky the dish has not measured is left empty. That includes a band around the **geostationary arc**, drawn dashed when a site latitude is set in Settings. Starlink never points near that arc, to avoid interfering with geostationary satellites, so the dish has no data there.
- **Obstruction Statistics** — main obstruction direction, impact level, worst elevation and the share of clear view. All of these count only sky the dish has measured; the empty band does not count as clear or as blocked.
- **Obstruction Trend** — obstruction over time.
- **By Direction / By Severity** — how obstruction is distributed (Clear, Mild, Moderate, Severe).
- **Impact on Performance** — during obstruction, latency and loss rise and throughput drops.
- **Recent Obstruction Events** and **Smart Advice** — practical suggestions, such as trimming trees in a given direction or raising the dish.

**Clear Obstruction Map** — resets the map the dish has learned. Use this after you move the dish or remove an obstacle. The dish rebuilds the map over the next few hours.

### 8.2 Alignment tab

Shows whether the dish is pointing in the right direction.

**How to read the gauge:** the wedge shows the desired pointing direction ± tolerance. The dish plate and orange needle show where the dish actually points. If the needle is inside the wedge, the dish is aligned; otherwise turn the dish toward the wedge. Values update every 2 seconds.

The page gives concrete instructions, for example _"rotate the dish clockwise by about 12°"_ or _"raise it by about 3°"_, along with:

- current and target azimuth, boresight error
- current and target elevation, acceptable elevation range
- attitude uncertainty and estimation state
- GPS satellites in view
- whether the dish has motors (actuators)

> Motorised dishes aim themselves and need no manual adjustment. If the dish does not report its pointing direction, no calibration plan is shown.

---

## 9. Satellites

> Set your location first (_Settings › General › Terminal Location_). Without it the radar cannot be drawn.

- **Polar Sky-Map** — green dots are Starlink satellites currently in view, plotted by azimuth and elevation (centre 90°, rim 0°).
- **Serving candidate** — the satellite the dish is most likely using, with its beam separation and elevation, followed by runners-up.
- **Visible now (≥25°)** and **Distinct in range** counts.
- **Satellite Data Table** — name, elevation, azimuth, range, minutes in best geometry, minimum separation and maximum elevation. Click a column header to sort.
- **Ephemeris (TLE)** — when the orbit data was updated and where it came from: _Fetched online_, _Local cache_ or _Built-in snapshot_.

Satellite positions are calculated from public orbit data (TLE) and are an estimate; the dish does not report which satellite it is connected to.

---

## 10. Alerts

### 10.1 Overview

The top of the page has four tiles:

- **Active now** counts the faults firing at this moment. It turns red when any of them is critical and orange when any is a warning.
- **Resolved** and **Total alerts** count over the selected time range. Total is active plus resolved.
- **Availability** is the share of samples in the range that were not at 100 % packet loss.

Alerts you marked as false positives are left out of the tiles. The total tile says how many were left out, so the filter tabs, which count every row in the table, can show more.

Beside the table, a **By module** panel splits faults across _System_, _Antenna_, _Router_ and _Internet_.

The list can be filtered by severity, module and status. Each alert shows:

- **Severity** — _Critical_, _Warning_ or _Info_
- **Fault type**, **Module**, **Status** (_Active_ or _Resolved_)
- **First seen**, **Count**, **Duration**
- Cause and recommended action
- **Details** — the raw evidence that triggered it

Alerts are kept per device group. When you deactivate or switch a group, its open alerts are closed automatically.

### 10.2 Snooze notifications

Open an alert and choose:

- **Snooze 1 hour**
- **Snooze 24 hours**
- **Snooze until resolved** (only for active alerts)

Snoozing stops **notifications** for that alert type only; the alert is still recorded and shown. Use **Unsnooze** to undo.

### 10.3 Mark as false positive

Choose **Mark as false positive** on an occurrence that was not a real problem. It keeps a _False positive_ badge and is left out of availability and alert statistics. Use **Remove false-positive mark** to undo.

---

## 11. Diagnostics

- **Network Topology Chain** — User Device → Local Router → Starlink Dishy → Internet, with each link coloured healthy, degraded, down or unknown.
- **Fault Root-Cause Tree** — checks each layer in turn and gives a conclusion:
  1. Local link (can this computer reach the dish?)
  2. Mesh link (router ↔ dish)
  3. Device (is the dish online?)
  4. Sky view (obstruction)
  5. Starlink network (PoP latency)
- **Historic Fault Correlation** — 7-day availability, total outages and recommendations.
- **Route Trace** — the network path to a target, with hops, average latency and host names. Route tracing must first be enabled by adding a **Traceroute** probe under _Settings › Alerting › Network probes_.

---

## 12. Settings — General

### 12.1 Device Connection Method (device groups)

A **device group** describes one way of connecting to one Starlink dish (and its router). You can have several groups; each active group is collected continuously.

| Action     | How                                                                                                            |
| ---------- | -------------------------------------------------------------------------------------------------------------- |
| Add        | **Add Group**, fill in the form, **Save**                                                                      |
| Test       | **Test Connection** — a non-destructive check; shows the time taken or the reason for failure with suggestions |
| Activate   | **Activate** — validates the settings and starts collection (allow up to 40 s)                                 |
| Deactivate | **Deactivate** — stops collection for this group                                                               |
| Edit       | An active group cannot be edited. Deactivate it, edit, then activate again                                     |
| Delete     | **Delete** — if the group is active, collection stops                                                          |

**Connection methods**

| Method                   | When to use                                                       | Fields                                                                                                                                                                                                          |
| ------------------------ | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Local gRPC** (default) | This computer is on the same network as the dish                  | Dish IP/host and port (`192.168.100.1` : `9200`), router IP/host and port (`192.168.100.1` : `9000`)                                                                                                            |
| **SSH Tunnel**           | The dish is only reachable through another machine (a jump host)  | SSH host, port, user, auth mode (password or private key in PEM format, with optional passphrase), plus the dish/router addresses as seen from the jump host. **`grpcurl` must be installed on the jump host.** |
| **Remote Agent**         | Another DishyWarden instance at a remote site does the collecting | Agent host, agent port, API token of the remote instance. See Section 15.                                                                                                                                       |

### 12.2 API Token

The API token is on _Settings › General › Remote login_ (§15.1). It is created at the first start. Everyone but this computer needs it, and **Remote login** switched on: browsers on the local network and outside it, and other DishyWarden servers.

- Only its head and tail are shown; **Copy** copies all of it. It can be seen on this computer only.
- **Regenerate** invalidates the old token immediately and signs out every client — update any consoles that use it.

### 12.3 Data Storage — Retention

**Data retention (days)** — how long history is kept, from 0 to 3650 days. **0 keeps data forever.** A change applies immediately and older rows are removed.

### 12.4 Terminal Location

Your latitude and longitude are used to compute satellite positions.

1. Click **Get current location** to use your browser's location (you'll be asked for permission), or type the coordinates.
2. Click **Lock coordinates** to save them. Use **Unlock to edit** to change them later.

This is set on the computer that runs DishyWarden. Browsers signed in from elsewhere always use the same position; they neither ask for their own location nor change it.

The source is shown as _Browser GPS_ or _Manual entry_.

---

## 13. Settings — Notifications & Maintenance

Changes on this tab are collected and saved together. An _Unsaved changes_ bar appears with **Save** and **Discard**; you are warned if you try to leave with unsaved changes.

### 13.1 Alert Configuration

| Setting                                            | Meaning                                                                                                                           |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **Enable outbound alert push**                     | Master switch. When off, nothing is sent (except test pushes).                                                                    |
| **Minimum severity**                               | Events below this level are never pushed.                                                                                         |
| **Per-type dedup interval (seconds)**              | A fault type that fires again within this time is not pushed again. Recovery notices are always sent. `0` disables. Range 0–3600. |
| **Reminder interval for ongoing alerts (minutes)** | While an alert stays active, remind at this interval. Default 180; `0` turns reminders off; otherwise 10–10080.                   |
| **Dashboard URL**                                  | The link used in notifications. Leave blank to derive it automatically.                                                           |

These are under **Advanced** together with routing presets and a delivery preview.

Email and webhook messages are written in the interface language (the language menu in the top bar). Before any browser has opened the dashboard, messages are in Chinese.

### 13.2 Push channels

Click **Add channel** and choose a type.

**Webhook**

- **Webhook URL** — receives an HTTP POST with a JSON body containing `event`, `meta`, `text` and `dashboardUrl`.
- **Signing secret** (optional) — sent as the `X-Webhook-Secret` header so the receiver can verify the sender.
- **Body template** (optional) — customise the JSON body, for example to match the format a Telegram bot, Feishu, Bark or Home Assistant expects. Use `{{variable}}` placeholders; inside quotes the value is escaped automatically, outside quotes the raw JSON value is inserted. Click **Fill in default template** to start from the standard body and **Preview** to see exactly what will be sent. Common variables include `alert_title`, `alert_summary`, `alert_detail`, `alert_severity_label`, `alert_status_label`, `alert_time`, `alert_device` and `alert_recommendations`. Template length limit: 8192 characters.

Example — Telegram Bot API (`https://api.telegram.org/bot<TOKEN>/sendMessage`):

```json
{
  "chat_id": "123456789",
  "text": "{{alert_summary}}\n{{alert_detail}}"
}
```

**Email**

- **Delivery: Local SMTP** — this computer sends every alert through your mail server. Fill in SMTP host, port, username, password, **TLS on connect (465)** (off means STARTTLS, usually port 587), From and Recipients (comma-separated).
- **Delivery: Sent by cloud** — only the recipient is needed (the first one is used). The cloud server sends the email, and **only** when device heartbeats stop (see 13.4). Local alerts never use this channel.

Each channel has its own **Enabled** switch and **Minimum severity** (_Follow global_ adds no extra restriction).

> Secret fields (passwords, signing secrets) show _Stored — leave blank to keep_. Leaving them blank keeps the saved value.

**Testing** — save first, then click **Test this channel** or **Test all**. Tests use the saved configuration.

### 13.3 Alert routing rules and Do not disturb

- **Presets** — one-click routing set-ups (e.g. _Critical → all channels_, _Warning → Webhook only_, _Night DND (Critical only)_).
- **Do-not-disturb window** — Start and End times (HH:MM). A window crossing midnight, such as 23:00–07:00, is handled correctly. **Still pushed during the window** sets which severity still gets through.
- **Effective matrix** — a live table showing, for each channel and severity, whether a notification would be sent right now (✓) or not (—), and whether you are currently inside the DND window.

### 13.4 Cloud heartbeat monitoring (dead-man switch)

If the whole site loses power or internet, it cannot tell you so itself. DishyWarden therefore sends an encrypted heartbeat to its cloud server, by default every 60 seconds; when the heartbeats stop, the server can notify you.

**The heartbeat is always on** while a device group is active; there is no switch for it. It carries a device ID (a hash of the dish's own ID), a random device secret and the time. When DishyWarden registers, at the start and when something changes, it also sends the public IP address, the reporting interval and the interface language. Measurements and location are never included. The switch on this card only decides whether the cloud server **notifies** you.

1. Activate a device group first. Nothing is registered until DishyWarden has reached the dish over gRPC: the device ID is derived from the dish's own ID, so the same dish always reports under the same ID. Until then the status shows _Waiting for dish connection_.
2. Turn on the switch next to the card title. It is **off** by default; while it is off, the server only records that the device is alive, and gets no email address or webhook.
3. Under **Notify through**, the server uses the first recipient of your first enabled email channel (preferring a _Sent by cloud_ email channel) and your first enabled **https** webhook. Edit your push channels to change them. The email address and webhook URL shown are sent to the cloud server.

The status shows _Report OK_, _Report failed_ or _No data yet_.

_Refused: device secret mismatch_ means the heartbeat server already knows this dish under another install's secret. The server binds the first install that reports a dish to it, and refuses any other. This happens when another computer also runs DishyWarden for this dish, or when this computer was reinstalled or its data folder was deleted. The card shows the refused device ID:

- If another install reports the same dish, keep only one of them.
- If the old install is gone, give the device ID to the heartbeat server's operator and ask them to clear its binding.

DishyWarden tries again every 30 minutes; saving the settings tries at once.

### 13.5 Software Online Update

Shows the current version and when updates were last checked.

- **Check for updates** — looks for a newer version.
- **Upgrade and restart now** — installs it; the service stops briefly and starts again.

npm and portable installs can upgrade themselves, including the libraries the new version needs (this needs access to `registry.npmjs.org`). Manual (source) installs must be updated by hand. If a new version requires a new portable platform package, you'll be told to download it. Failures are logged in `logs/update.log`.

### 13.6 Backend service

**Stop service** stops data collection, alerts and probes, and the page can no longer be opened. To start again, double-click the launcher or run `dishywarden start` on that computer. The page reloads by itself when the service is back.

---

## 14. Settings — Alerting

### 14.1 Alert rules

- **High latency threshold (ms)** — alert when PoP latency stays above this for 1 minute. Default **100 ms** (range 10–5000).
- **Packet loss threshold (%)** — alert when packet loss stays above this for 1 minute. Default **5 %** (range 0.1–100).
- A switch for each rule. _Low throughput_ is **off by default** (low throughput is normal when the network is idle); all others are on.

Alerts raised from the dish's own status flags are always on and are not listed here. See Section 18 for the full list.

### 14.2 Network probes

Probes are active checks run at a fixed interval **from the computer running DishyWarden**. They only describe the Starlink connection if that computer goes online through Starlink.

Click **Add recommended probes** for a sensible starting set, or **Add probe** to create your own (up to 50).

| Type              | Target                                 | Notes                                                                                                                                |
| ----------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Ping**          | Host name or IP                        | If ICMP gets no reply, a reachable TCP port is reported                                                                              |
| **DNS lookup**    | Domain name                            | Optional DNS server to test (IP); blank uses the system resolver                                                                     |
| **Dual DNS**      | Domain name                            | Resolves through the DNS server under test **and** a baseline public resolver, so you can tell a bad DNS server from a network fault |
| **TLS handshake** | Host name, optional port (default 443) | Shows the certificate issuer                                                                                                         |
| **Traceroute**    | Host name or IP                        | Interval at least 60 s; results appear on the Diagnostics page                                                                       |

Each probe has a name, interval and timeout, and shows its last result. Use **Run now**, **Edit** or **Delete**.

**Alerts from probes** (after 3 failures in a row):

- every public ping fails → **Internet unreachable**
- a ping to a local-network address fails → **LAN device unreachable**
- dual DNS fails → **DNS resolution failing** or **DNS server unreachable** (these two are not raised when the internet is already judged down)

### 14.3 Offline notification queue

When the internet is unreachable, notifications for public channels wait here and are delivered once it is back; several waiting notices are merged into a single summary (_Alerts while offline_). Channels pointing to addresses on your local network are not affected and send immediately.

The card shows how many notifications are waiting and the current internet reachability. Click **Refresh** to update.

---

## 15. Monitoring Remote Sites

To watch several sites from one console:

**On each remote site**

1. Install DishyWarden and confirm it collects from its local dish with a **Local gRPC** device group.
2. Under _Settings › General › Remote login_, switch on **Remote login** and copy the API token.
3. For a console on the same network, also switch on **Sign-in from the local network** there.

A console always needs the token, and **Remote login** on at the site, over a private network as well as over a public address.

**On the central console**

1. _Settings › General › Add Group_, method **Remote Agent**.
2. Use **the same group name** as on the remote site, its host and port (default 8731), and the token.
3. **Test Connection**, then **Activate**.

The remote group must use the Local gRPC method and be active on the site; the console only reads and does not activate it from afar.

If the console cannot reach a remote instance but can reach a machine on that network with SSH, use the **SSH Tunnel** method instead (with `grpcurl` installed on that machine).

### 15.1 Remote login

On the computer DishyWarden runs on, no sign-in is needed. Everywhere else, a browser or another DishyWarden signs in with this server's **API token**. For that, **Remote login** must be switched on; while it is off, DishyWarden can be used on this computer only. There is no user name or password to set up.

1. On the computer DishyWarden runs on, open _Settings › General › Remote login_ and switch on **Remote login**.
2. Click **Copy** and keep the token like a password: whoever has it can view all data.
3. Open DishyWarden from outside, over HTTPS (through the cloud server, §15.2, or your own reverse proxy), and enter the token.

Tick _Keep me signed in on this device_ to stay signed in for up to 7 days (2 days without use); otherwise a sign-in lasts at most 12 hours and ends after 30 minutes without use.

- **Connections and sign-ins** is one list; the _Type_ column tells the rows apart. First the connection to the cloud server (§15.2), then everyone signed in (browsers and paired DishyWarden servers, with address, access, sign-in time and last activity), then the successful sign-ins, newest first. **Sign out** ends one client, **Sign out everywhere** all of them. The list is shown in pages of 10, with the last 200 sign-ins; the cloud connection stays on top of every page. Everything else (failed attempts, sign-outs, remote login or the cloud connection going on or off) is not listed but still recorded for 90 days: `curl http://127.0.0.1:8731/api/auth/log` on this computer.
- **Regenerate** replaces the token: the old one stops working at once and every client is signed out. Do this if the token may have leaked.
- **Replace token and QR code automatically**: every 7 days by default; choose another period, or _Never_, below the token. The old token, sign-in link and QR code then no longer sign anyone in. Browsers that are signed in and paired DishyWarden servers stay connected. So does a console on the local network that uses the token itself, from the same address, as long as it connects at least every 30 days; from a new address it needs the current token. Copies of the token kept elsewhere, in a script for example, have to be renewed. Changing the period starts it anew.
- **Switching remote login off** shuts out every other device at once, on the local network and outside it. The token stays the same, and clients that were signed in are back when you switch it on again.
- **From other devices you can only look.** The _Settings_ page and every button that changes something (muting an alert, marking a false alarm, clearing the obstruction map) are missing there, and the server refuses such requests. Change settings on the computer DishyWarden runs on.
- **Limits**: five wrong attempts in a minute from one address, or 20 in an hour, block that address for a while. Ten failures in a row from outside raise a **Repeated failed sign-ins** alert.
- **Signing in from outside needs HTTPS.** Over plain HTTP it is refused, so the token is never sent unencrypted.
- **Sign-in from the local network** is a switch of its own below the token. On, DishyWarden listens on all network addresses (`HOST=0.0.0.0`) and shows the address to open; off, on this computer only (`HOST=localhost`), and devices connected over the local network are cut off. It takes effect at once and is saved in `config.env`. The way in through the cloud server does not depend on it. The firewall of this computer may ask for permission the first time.
- **On the local network** the same applies as outside, only plain HTTP is allowed. In earlier versions no sign-in was needed there: after the update, switch on remote login on this computer, then sign in once on each LAN browser and enter the token on each console. Where agent mode or an administrator account was in use, remote login is switched on by the update.
- **A server without a screen**: on that machine, switch remote login on with `curl -X PUT -H 'Content-Type: application/json' -d '{"remote":true}' http://127.0.0.1:8731/api/agent/access`, which also prints the token, or open the settings page through an SSH tunnel (`ssh -L 8731:127.0.0.1:8731 user@server`, then `http://localhost:8731`).
- **Coming from 0.11.0** with an administrator account set up: remote login stays on, and the token replaces the user name, password and authenticator code. Copy it from the settings page.

### 15.2 Reaching DishyWarden through the cloud server

Without a public IP address or port forwarding (as on most Starlink connections), DishyWarden can be reached from anywhere through the DishyWarden cloud server. This has no switch of its own: it is set up when remote login is switched on (§15.1). (An install that had remote access set up in 0.11.0 without the cloud server keeps it that way until you switch remote login off and on once.)

The first row of the list _Connections and sign-ins_ shows the address, `https://<random name>.relay.cloud.dishywarden.com/`, and whether the connection is up. Open the address from any browser and enter the API token. **Details** opens the certificate, the traffic and the change of address described below. While the row says _Waiting_, the dish has not answered yet (the registration is tied to it), or the cloud server does not offer the relay yet; it connects by itself later.

**Signing in by link or QR code**: once the address exists, _Settings › Remote login_ on this computer shows a **Sign-in link**; **Show QR code** next to it opens its QR code, which is hidden otherwise. Scan the code with a phone, or open the link on another device, and it is signed in without typing the token. In another DishyWarden, paste the link as the site's address when pairing (§15.3). The link contains the token, so treat it like the token; the cloud server does not receive that part. **Regenerate** makes older links and codes useless.

- **The cloud server cannot read your data.** The browser's encrypted connection is passed through to this computer, which holds the only copy of the certificate's key.
- **Certificate**: DishyWarden gets one by itself, from Let's Encrypt, or from ZeroSSL when Let's Encrypt is busy. It takes about a minute after connecting, and is renewed 30 days before it expires. The certificate's key is made on this computer and stays there; it is the same key after every renewal and after a change of address. The details show who issued the certificate, when it is renewed, and why the last request failed if it did. If the authority could not reach the address (the connection was down, say), fix that and click **Get certificate now**. Until there is a certificate the row says so and the address cannot be opened.
- **Certificate watch**: once a day DishyWarden looks in the public certificate-transparency logs for certificates issued for its address. One whose key is not this computer's raises a critical alert: someone may be posing as your site. Do not sign in from outside until you have changed the address and the cloud server's operator has checked.
- **Monthly traffic**: each address may move 20 GB a month through the cloud server (both directions). The details show this month's use. Past 80 % an alert is raised; past 100 % the connection is slowed to 256 kbit/s until the 1st of next month (UTC). Live data and settings still work; history charts load slowly. Certificate renewals are not affected.
- **Change address** gives a new random address; the old one stops working at once.
- Switching remote login off closes the connection at once.
- The details also show the **certificate key fingerprint**. Compare it with the one a console shows when it pairs with this site (§15.3).

### 15.3 Adding a site reached through the cloud server

A central console can collect from a site that has remote login switched on (§15.1) and is connected to the cloud server (§15.2). It pairs once with the site's API token and then uses a key of its own.

1. On the console: _Settings › General › Add Group_, method **Remote Agent**, then **Through the cloud relay**.
2. Enter the site's address (copy it from the site's _Remote login_ page, or paste its sign-in link, which fills in the token too) and click **Check certificate**. Compare the fingerprint shown with the one in the site's list (**Details**), and tick the box if they match. If they do not match, stop: you are not talking to your site.
3. Enter the site's API token and click **Pair**. A pairing is valid for a year unless you tick _Never expire_.
4. Pick the site's device group (it must be active on the site; the group takes its name) and **Save**, then **Activate**.

- **Live data**: the console receives the site's updates as they happen and falls back to asking every few seconds while that connection is down. The device list shows which one is in use. After an outage the console fills in the missing samples from the site's history (up to 24 hours).
- **On the site**, every paired console is in the list of remote clients: when it was paired and when and from where it was last used. **Sign out** revokes it at once; a live connection ends within a minute. Deleting the group on the console, or pairing it again, revokes its old pairing on the site. A new API token on the site revokes every pairing.
- **Certificate key changed**: the console refuses to connect if the site shows a certificate with another key, and raises a critical **Remote site's certificate key changed** alert. That should happen only when the site's certificate key was replaced (for example after reinstalling). Check the new fingerprint on the site's card, then click **Check and trust** in the console's device list. If the site's key did not change, do not trust it: someone may be posing as your site.
- **Connection test** tells apart a certificate that is not trusted, a changed key, a revoked pairing and a site that is not connected to the cloud server.
- Requests through the cloud server cannot use the API token directly; it is only taken for signing in and pairing, so every client shows in the list.

---

## 16. Configuration File Reference

All settings are optional. To customise, copy `server/.env.example` (included in the package) to `~/.config/sl-monitor/config.env`, edit it, and restart the service.

| Variable                                 | Default                                   | Meaning                                                                                                                                                            |
| ---------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PORT`                                   | `8731`                                    | Web interface port                                                                                                                                                 |
| `HOST`                                   | `localhost`                               | Listen address. `0.0.0.0` makes it reachable from other devices on your network; set by the switch **Sign-in from the local network** (§15.1)                      |
| `DB_PATH`                                | `~/.config/sl-monitor/data/sl_monitor.db` | Database location (leave unset normally)                                                                                                                           |
| `SAMPLE_INTERVAL_MS`                     | `1000`                                    | Sampling interval in milliseconds                                                                                                                                  |
| `GRPC_PROTO_SOURCE`                      | (built-in)                                | Set to `reflection` to read message definitions from the dish instead of the built-in snapshot (useful after new firmware)                                         |
| `SSH_PRIVATE_KEY_PATH`, `SSH_PASSPHRASE` | —                                         | Fallback SSH credentials for SSH groups with blank fields                                                                                                          |
| `SSH_STRICT_HOST_KEY`                    | `skip`                                    | `accept` verifies against `SSH_KNOWN_HOSTS`                                                                                                                        |
| `SSH_CONNECT_TIMEOUT_MS`                 | `10000`                                   | SSH connect timeout                                                                                                                                                |
| `SSH_COMMAND_TIMEOUT_MS`                 | `8000`                                    | SSH command timeout                                                                                                                                                |
| `POSITION_ENABLED`                       | `false`                                   | Experimental position estimation; leave off                                                                                                                        |
| `TRUSTED_NETWORKS`                       | —                                         | Extra address ranges (comma separated, CIDR) treated as your private network; see the security note below                                                          |
| `LOCAL_NETWORKS`                         | —                                         | Addresses (comma separated, CIDR, or `gateway`) that count as this computer, with full control. Only for a container whose port is published on `127.0.0.1` (§3.4) |
| `TRUSTED_PROXIES`                        | —                                         | Reverse proxies (comma separated, CIDR) whose `X-Forwarded-For` header names the real client                                                                       |

> **Security:** if you set `HOST=0.0.0.0`, other devices on your network can open the interface; they need remote login switched on and the API token (§15.1) to see anything.
>
> What a request may do depends on where it comes from. This computer may do everything. A private network (10.x, 172.16–31.x, 192.168.x, 100.64–127.x, link-local, and IPv6 `fc00::/7`) may view everything with the API token while remote login is on (§15.1), but change nothing. Stopping the service, updating, remote login and the token itself stay limited to this computer. The same goes for any other address, which also needs HTTPS to sign in. Behind a reverse proxy, list the proxy in `TRUSTED_PROXIES`; a request from it without `X-Forwarded-For` is treated as coming from the internet. If the proxy runs on this computer and you list `127.0.0.1`, your own browser at `http://127.0.0.1:8731` counts as the proxy too: open the interface as `http://[::1]:8731` (with `HOST=::`) for full local access.

---

## 17. Troubleshooting

| Problem                                                              | Solution                                                                                                                                                                                                    |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The page does not open                                               | Run `dishywarden status`. If stopped, run `dishywarden start`. Check that port 8731 is free and look at `~/.config/sl-monitor/logs/server.log`.                                                             |
| "This service cannot be opened under this address"                   | Open it with an IP address or `localhost`, not a custom host name.                                                                                                                                          |
| Header shows OFFLINE / Connection test fails                         | Make sure the computer is on the Starlink network and can reach `192.168.100.1`. Check the dish IP/port and firewall rules. Use an IP address rather than a host name.                                      |
| "gRPC reflection timed out"                                          | Normal on the first try; try again.                                                                                                                                                                         |
| "grpcurl was not found on the SSH jump host"                         | Install `grpcurl` on the jump host and put it on `PATH`. Local gRPC does not need it.                                                                                                                       |
| "SSH authentication failed" / "SSH handshake failed"                 | Check host, port, user and credentials; make sure an SSH server is listening and is not blocking you (fail2ban, hosts.deny).                                                                                |
| Satellites page is empty                                             | Set and lock your location in _Settings › General_. "Orbit data is not available yet" — wait and retry; the built-in snapshot is used until online data arrives.                                            |
| Route trace is disabled                                              | Add and enable a **Traceroute** probe in _Settings › Alerting_.                                                                                                                                             |
| Cloud heartbeat: _Refused: device secret mismatch_                   | Another install reports the same dish, or this one was reinstalled. Keep one install per dish, or ask the heartbeat server's operator to clear the device ID shown in the card (§13.4).                     |
| Notifications are not received                                       | Check that outbound push is enabled, the channel is enabled, the severity floors and DND window allow it (see the **Effective matrix**), and that the alert type is not snoozed. Use **Test this channel**. |
| New labels show as raw keys (e.g. `notify_delivery`) after an update | Reload the page (Ctrl+F5 / Cmd+Shift+R).                                                                                                                                                                    |
| npm install: `node-gyp rebuild` failed                               | Reinstall with `--ignore-scripts`.                                                                                                                                                                          |
| Windows: `EPERM … node_modules`                                      | Stop the service (`dishywarden stop`), close editors using the folder, delete `node_modules` and reinstall.                                                                                                 |
| Linux: `GLIBC_2.xx not found`                                        | Use a newer distribution (glibc 2.29+: Debian 11, Ubuntu 20.04, RHEL 9 or newer) or run in a container.                                                                                                     |
| `ERR_DLOPEN_FAILED`                                                  | Use Node.js 22+ on an x64 or arm64 CPU.                                                                                                                                                                     |
| Need more detail                                                     | `dishywarden stop`, then `dishywarden --foreground --debug`, and watch the output.                                                                                                                          |

---

## 18. Alert Reference

### 18.1 Rule-based alerts

| Alert                             | Severity | Raised when                                                            | What to do                                                                        |
| --------------------------------- | -------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Dish offline                      | Critical | The dish is reachable but has no downlink and no connected router      | Check power and cabling; allow 5–10 minutes to find satellites                    |
| High PoP latency                  | Warning  | Latency to the Starlink PoP stays above the threshold (default 100 ms) | Usually recovers after a handover; sustained latency suggests regional congestion |
| Severe packet loss                | Critical | Packet loss stays above the threshold (default 5 %)                    | Check for obstructions; otherwise wait or contact Starlink support                |
| View obstructed                   | Warning  | The dish's line of sight is blocked                                    | Open the Obstruction page; clear the blockage or move the dish                    |
| Dish misaligned                   | Warning  | Attitude estimation not converged or uncertainty too high              | Check whether the dish moved or the mount is loose; allow 10–30 minutes           |
| GNSS positioning fault            | Warning  | GPS fix invalid or fewer than 4 satellites                             | Ensure a clear sky view; a cold start takes 5–15 minutes                          |
| Low Ethernet speed                | Warning  | Ethernet link negotiated below 500 Mbps                                | Use Cat5e/Cat6 cable and a gigabit port                                           |
| Router flapping                   | Warning  | Router count changed several times within 10 minutes                   | Check cable, PoE and router power                                                 |
| Low throughput _(off by default)_ | Warning  | Downlink below 5 Mbps while online                                     | Check obstruction or congestion; normal when idle                                 |
| Low SNR                           | Warning  | Signal-to-noise ratio below 5 dB                                       | Check obstructions and mounting; often recovers after bad weather                 |
| Severe weather impact             | Warning  | Packet loss with a clear sky view (likely rain or snow)                | Wait; if frequent, check the dish for snow or water                               |
| Device overheating                | Warning  | Dish above 70 °C or power supply above 80 °C                           | Improve ventilation and shade                                                     |
| Dish rebooted                     | Warning  | Dish uptime reset to zero                                              | One reboot may be a firmware update; repeated reboots point to power or cabling   |
| Router offline                    | Critical | A previously connected router disappeared while the dish link is up    | Check router power and the cable to the dish                                      |
| Frequent disconnects              | Warning  | Several reconnects within 10 minutes, or searching for over 10 minutes | Check obstructions, cabling and mounting                                          |
| Service restricted                | Critical | Service restricted for the account or region                           | Check your Starlink account                                                       |
| Service not activated             | Critical | The terminal is not activated                                          | Activate it in your Starlink account                                              |
| Account suspended                 | Critical | Service on the account is suspended                                    | Check billing in your Starlink account                                            |
| No satellite scheduled            | Warning  | No satellite slot currently assigned                                   | Usually clears by itself; contact support if it persists                          |

### 18.2 Probe and notification alerts

| Alert                  | Raised when                                                                    |
| ---------------------- | ------------------------------------------------------------------------------ |
| Internet unreachable   | Every public ping probe failed 3 times in a row                                |
| LAN device unreachable | A ping probe to a local address failed 3 times in a row                        |
| DNS resolution failing | A DNS probe could not resolve its name several times in a row                  |
| DNS server unreachable | A DNS probe cannot reach the DNS server it tests                               |
| Alerts while offline   | Several notifications were queued during an outage and are sent as one summary |

#### Remote access alerts

| Alert                                      | Severity | Raised when                                                                                 |
| ------------------------------------------ | -------- | ------------------------------------------------------------------------------------------- |
| Sign-in from the internet                  | Info     | Someone signed in with the API token from outside the local network                         |
| Repeated failed sign-ins from the internet | Warning  | Ten sign-ins from outside failed in a row with a wrong token (§15.1)                        |
| Cloud relay tunnel down                    | Warning  | Remote login is on, but the connection has been down for 5 minutes (§15.2)                  |
| Relay certificate request failed           | Warning  | The certificate could not be obtained or renewed, or it expires within 7 days               |
| Relay traffic nearly used up               | Warning  | This month's relay traffic passed 80 %, or is used up and slowed down                       |
| A certificate this site did not request    | Critical | The certificate-transparency logs list a certificate for the relay address with another key |

### 18.3 Alerts from dish status flags (always on)

Thermal throttle, Thermal shutdown, Motors stowed, Unexpected location, Mast anomaly, Slow Ethernet link, Roaming, Heating (snow melt), Power-save idle, Install pending, Moving too fast, Moving fast on a fixed plan, Obstruction map reset, and others reported by the dish firmware. Several of these (Roaming, Heating, Power-save idle) are informational and need no action.

---

## 19. Licence

Copyright © 2026 Leo Zhang.

DishyWarden is free software released under the **GNU Lesser General Public License, version 3 or (at your option) any later version** (LGPL-3.0-or-later). It comes with **no warranty**. See `COPYING.LESSER` and `COPYING` in the package. Parts of the code are adapted from DishyWarden (MIT licence); see `THIRD-PARTY-NOTICES.md`.

Starlink is a trademark of Space Exploration Technologies Corp. This software is not affiliated with or endorsed by SpaceX.
