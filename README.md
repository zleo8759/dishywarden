# DishyWarden

**English** | [简体中文](README.zh-CN.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Tiếng Việt](README.vi.md) | [Français](README.fr.md) | [Deutsch](README.de.md)

Monitoring and analysis for your Starlink dish and router. DishyWarden collects live data from the dish, keeps it in a local database, explains what goes wrong and alerts you when it does.

<p align="center"><img src="docs/images/en/dashboard.png" alt="Dashboard" width="720"></p>

<table>
  <tr>
    <th width="50%">Satellites radar</th>
    <th width="50%">Obstruction map</th>
  </tr>
  <tr>
    <td><img src="docs/images/en/satellites.png" alt="Satellites radar"></td>
    <td><img src="docs/images/en/obstruction.png" alt="Obstruction map"></td>
  </tr>
</table>

<table>
  <tr>
    <th width="72%">Remote login with a QR code</th>
    <th width="28%">Sign-in on a phone</th>
  </tr>
  <tr>
    <td><img src="docs/images/en/remote-login.png" alt="Remote login with a QR code"></td>
    <td><img src="docs/images/en/sign-in.png" alt="Sign-in on a phone"></td>
  </tr>
</table>

<sub>Screenshots show simulated data.</sub>

## Features

- **Live dashboard**: latency, throughput, packet loss, signal quality, obstruction and device health, updated every second.
- **History**: every sample is stored locally in SQLite, so you can look back over hours, days or weeks.
- **Analysis**: obstruction sky map, alignment guidance, a radar of the Starlink satellites in view and a root-cause diagnosis.
- **Alerts and notifications**: more than 20 built-in rules plus your own network probes, pushed by email or webhook (Telegram, Feishu, Bark, Home Assistant and others).
- **Several sites** from one console, over SSH, a remote DishyWarden agent or the cloud relay.
- **Remote login** (off by default): view your dish from a phone or another computer with an API token or QR code. Works without a public IP address through an end-to-end encrypted relay; other devices can only view, not change settings.
- **7 languages**: English, Chinese, Japanese, Korean, Vietnamese, French and German.

## Data security

- **Kept on your computer**: measurements, history, location and settings are in a local SQLite database. There is no account to create. On Linux and macOS, only your own user can read the files; on Windows, they are in your user profile.
- **Sent by default**: an encrypted heartbeat to the DishyWarden cloud server, with a device ID (a hash, not the dish's own ID), a random device secret, your public IP address, the reporting interval and the interface language. It contains no measurements and no location. DishyWarden also downloads satellite orbits from CelesTrak and looks for updates on npm.
- **Sent only if you turn it on**: alerts go to the email address or webhook you enter, and network probes contact the targets you set. If the cloud is to notify you when the site goes offline, it also receives that email address and webhook URL.
- **Access from other devices** is off by default. Once on, it needs the API token, and HTTPS from outside your network. Other devices can only view.
- **Cloud relay**: traffic is encrypted between your browser and your computer. The certificate's key stays on your computer, so the cloud server cannot read your data.
- **What you need to protect**: SSH and email passwords and the API token are stored unencrypted in the local database, so do not share the data folder (`~/.config/sl-monitor`) or its backups. Anyone who can use this computer can open DishyWarden without signing in.
- **Deleting data**: set how long history is kept in the settings; `dishywarden uninstall --purge` deletes all local data.

## Install

**Portable package** (recommended; Node.js is included): download it from [Releases](https://github.com/zleo8759/dishywarden/releases), unpack it and run the launcher:

| Windows           | macOS                 | Linux              |
| ----------------- | --------------------- | ------------------ |
| `DishyWarden.exe` | `DishyWarden.command` | `./DishyWarden.sh` |

macOS: the program is not signed by Apple; see `README.txt` in the package before the first run. Linux needs glibc 2.29 or newer (Debian 11, Ubuntu 20.04, RHEL 9 or newer).

**npm** (Node.js 22 or newer):

```bash
npm install -g dishywarden --ignore-scripts
dishywarden
```

**Docker** (Linux, x64 and arm64):

```bash
docker run -d --name dishywarden --restart unless-stopped --network host \
  -v dishywarden:/home/node/.config/sl-monitor dishywarden/dishywarden
```

For Docker Desktop on Windows and macOS, Compose and updates, see the [user manual](docs/DishyWarden-User-Manual.md#34-docker).

Then open <http://localhost:8731>. If the computer is on the Starlink network, data appears within seconds: the dish is found at its standard address `192.168.100.1`.

## Everyday commands

With the portable package, use its launcher in place of `dishywarden`.

| Command                                             | What it does                                          |
| --------------------------------------------------- | ----------------------------------------------------- |
| `dishywarden start` / `stop` / `restart` / `status` | Control the background service                        |
| `dishywarden autostart enable`                      | Start at login (Windows, macOS, Linux)                |
| `dishywarden uninstall [--purge]`                   | Remove the program (`--purge` also deletes your data) |

Installed copies update themselves; this can be turned off in the settings.

## Documentation

The [user manual](docs/DishyWarden-User-Manual.md) covers every page and setting, remote sites, the configuration file, troubleshooting and the full list of alerts.

## Development

```bash
npm ci --ignore-scripts
npm run dev      # server with reload, http://localhost:8731
npm run check    # license headers, lint, format, typecheck, build, tests
```

## License

[LGPL-3.0-or-later](COPYING.LESSER). Third-party notices: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
