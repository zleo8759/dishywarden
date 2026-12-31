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

<table>
  <tr>
    <th width="72%">Fernanmeldung mit QR-Code</th>
    <th width="28%">Anmeldung auf dem Handy</th>
  </tr>
  <tr>
    <td><img src="docs/images/de/remote-login.png" alt="Fernanmeldung mit QR-Code"></td>
    <td><img src="docs/images/de/sign-in.png" alt="Anmeldung auf dem Handy"></td>
  </tr>
</table>

<sub>Die Bildschirmfotos zeigen simulierte Daten.</sub>

## Funktionen

- **Live-Dashboard**: Latenz, Durchsatz, Paketverlust, Signalqualität, Verdeckung und Gerätezustand, jede Sekunde aktualisiert.
- **Verlauf**: Jeder Messwert wird lokal in SQLite gespeichert, sodass Sie Stunden, Tage oder Wochen zurückblicken können.
- **Analyse**: Himmelskarte der Verdeckungen, Hilfe zur Ausrichtung, ein Radar der sichtbaren Starlink-Satelliten und eine Ursachendiagnose.
- **Warnungen und Benachrichtigungen**: über 20 eingebaute Regeln und eigene Netzwerkproben, per E-Mail oder Webhook (Telegram, Feishu, Bark, Home Assistant und andere).
- **Mehrere Standorte** in einer Konsole, über SSH, einen entfernten DishyWarden-Agenten oder das Cloud-Relay.
- **Fernanmeldung** (standardmäßig aus): Sehen Sie Ihre Antenne per API-Token oder QR-Code auf dem Handy oder einem anderen Computer. Dank eines Ende-zu-Ende-verschlüsselten Relays ist keine öffentliche IP-Adresse nötig; andere Geräte können nur ansehen, keine Einstellungen ändern.
- **7 Sprachen**: Englisch, Chinesisch, Japanisch, Koreanisch, Vietnamesisch, Französisch und Deutsch.

## Datensicherheit

- **Auf Ihrem Computer gespeichert**: Messwerte, Verlauf, Standort und Einstellungen liegen in einer lokalen SQLite-Datenbank. Ein Konto ist nicht nötig. Unter Linux und macOS kann nur Ihr eigener Benutzer die Dateien lesen; unter Windows liegen sie in Ihrem Benutzerprofil.
- **Standardmäßig gesendet**: ein verschlüsselter Heartbeat an den Cloud-Server von DishyWarden mit einer Geräte-ID (ein Hash, nicht die ID der Antenne selbst), einem zufälligen Geräteschlüssel, Ihrer öffentlichen IP-Adresse, dem Sendeintervall und der Sprache der Oberfläche. Er enthält keine Messwerte und keinen Standort. Außerdem lädt DishyWarden Satellitenbahnen von CelesTrak herunter und sucht auf npm nach Updates.
- **Nur gesendet, wenn Sie es einschalten**: Warnungen gehen an die E-Mail-Adresse oder den Webhook, den Sie eintragen, und Netzwerkproben kontaktieren die von Ihnen festgelegten Ziele. Soll die Cloud Sie benachrichtigen, wenn der Standort offline ist, erhält sie auch diese E-Mail-Adresse und die Webhook-URL.
- **Zugriff von anderen Geräten** ist standardmäßig aus. Eingeschaltet erfordert er das API-Token und von außerhalb Ihres Netzwerks HTTPS. Andere Geräte können nur ansehen.
- **Cloud-Relay**: Die Verbindung ist zwischen Ihrem Browser und Ihrem Computer verschlüsselt. Der Schlüssel des Zertifikats bleibt auf Ihrem Computer, daher kann der Cloud-Server Ihre Daten nicht lesen.
- **Was Sie selbst schützen müssen**: SSH- und E-Mail-Passwörter sowie das API-Token liegen unverschlüsselt in der lokalen Datenbank. Geben Sie den Datenordner (`~/.config/sl-monitor`) und Sicherungskopien davon nicht weiter. Wer diesen Computer benutzen kann, kann DishyWarden ohne Anmeldung öffnen.
- **Daten löschen**: Wie lange der Verlauf aufbewahrt wird, legen Sie in den Einstellungen fest; `dishywarden uninstall --purge` löscht alle lokalen Daten.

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

**Docker** (Linux, x64 und arm64):

```bash
docker run -d --name dishywarden --restart unless-stopped --network host \
  -v dishywarden:/home/node/.config/sl-monitor dishywarden/dishywarden
```

Docker Desktop unter Windows und macOS, Compose und Updates beschreibt das [Benutzerhandbuch](docs/DishyWarden-User-Manual.md#34-docker) (auf Englisch).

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
