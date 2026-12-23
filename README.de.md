# DishyWarden

[English](README.md) | [简体中文](README.zh-CN.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Tiếng Việt](README.vi.md) | [Français](README.fr.md) | **Deutsch**

Überwachung und Analyse für Ihre Starlink-Antenne und Ihren Router. DishyWarden erfasst die Daten der Antenne live, speichert sie in einer lokalen Datenbank, erklärt, was schiefläuft, und meldet sich, wenn es passiert.

<p align="center"><img src="docs/images/de/dashboard.png" alt="Dashboard" width="720"></p>

<table>
  <tr>
    <th width="50%">Satellitenradar</th>
    <th width="50%">Verdeckungskarte</th>
  </tr>
  <tr>
    <td><img src="docs/images/de/satellites.png" alt="Satellitenradar"></td>
    <td><img src="docs/images/de/obstruction.png" alt="Verdeckungskarte"></td>
  </tr>
</table>

<sub>Die Bildschirmfotos zeigen simulierte Daten.</sub>

## Funktionen

- **Live-Dashboard**: Latenz, Durchsatz, Paketverlust, Signalqualität, Verdeckung und Gerätezustand, jede Sekunde aktualisiert.
- **Verlauf**: Jeder Messwert wird lokal in SQLite gespeichert, sodass Sie Stunden, Tage oder Wochen zurückblicken können.
- **Analyse**: Himmelskarte der Verdeckungen, Hilfe zur Ausrichtung, ein Radar der sichtbaren Starlink-Satelliten und eine Ursachendiagnose.
- **Warnungen und Benachrichtigungen**: über 20 eingebaute Regeln und eigene Netzwerkproben, per E-Mail oder Webhook (Telegram, Feishu, Bark, Home Assistant und andere).
- **Mehrere Standorte** in einer Konsole, über SSH oder einen entfernten DishyWarden-Agenten.
- **7 Sprachen**: Englisch, Chinesisch, Japanisch, Koreanisch, Vietnamesisch, Französisch und Deutsch.

Alle Daten bleiben auf Ihrem Computer. Es wird nichts nach außen gesendet, außer Sie schalten Benachrichtigungen oder die Heartbeat-Überwachung in der Cloud ein.

## Installation

**Portables Paket** (empfohlen; Node.js ist enthalten): unter [Releases](https://github.com/zleo8759/dishywarden/releases) herunterladen, entpacken und den Starter ausführen:

| Windows           | macOS                 | Linux              |
| ----------------- | --------------------- | ------------------ |
| `DishyWarden.exe` | `DishyWarden.command` | `./DishyWarden.sh` |

macOS: Das Programm ist nicht von Apple signiert; lesen Sie vor dem ersten Start die `README.txt` im Paket. Linux benötigt glibc 2.29 oder neuer (Debian 11, Ubuntu 20.04, RHEL 9 oder neuer).

**npm** (Node.js 22 oder neuer):

```bash
npm install -g dishywarden --ignore-scripts
dishywarden
```

Öffnen Sie dann <http://localhost:8731>. Ist der Computer im Starlink-Netz, erscheinen die Daten nach wenigen Sekunden: Die Antenne wird unter ihrer Standardadresse `192.168.100.1` gefunden.

## Häufige Befehle

Beim portablen Paket verwenden Sie dessen Starter anstelle von `dishywarden`.

| Befehl                                              | Zweck                                                     |
| --------------------------------------------------- | --------------------------------------------------------- |
| `dishywarden start` / `stop` / `restart` / `status` | Den Hintergrunddienst steuern                             |
| `dishywarden autostart enable`                      | Bei der Anmeldung starten (Windows, macOS, Linux)         |
| `dishywarden uninstall [--purge]`                   | Das Programm entfernen (`--purge` löscht auch Ihre Daten) |

Installierte Kopien aktualisieren sich selbst; das lässt sich in den Einstellungen abschalten.

## Dokumentation

Das [Benutzerhandbuch](docs/DishyWarden-User-Manual.md) (auf Englisch) beschreibt jede Seite und Einstellung, entfernte Standorte, die Konfigurationsdatei, die Fehlersuche und alle Warnungen.

## Entwicklung

```bash
npm ci --ignore-scripts
npm run dev      # Server mit Neuladen, http://localhost:8731
npm run check    # Lizenzköpfe, Lint, Format, Typprüfung, Build, Tests
```

## Lizenz

[LGPL-3.0-or-later](COPYING.LESSER). Hinweise zu Drittanbietern: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
