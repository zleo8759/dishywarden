# DishyWarden

[English](README.md) | [简体中文](README.zh-CN.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Tiếng Việt](README.vi.md) | **Français** | [Deutsch](README.de.md)

Surveillance et analyse de votre antenne et de votre routeur Starlink. DishyWarden collecte en direct les données de l'antenne, les conserve dans une base de données locale, explique ce qui ne va pas et vous alerte quand cela arrive.

<p align="center"><img src="docs/images/fr/dashboard.png" alt="Tableau de bord" width="720"></p>

<table>
  <tr>
    <th width="50%">Radar des satellites</th>
    <th width="50%">Carte des obstructions</th>
  </tr>
  <tr>
    <td><img src="docs/images/fr/satellites.png" alt="Radar des satellites"></td>
    <td><img src="docs/images/fr/obstruction.png" alt="Carte des obstructions"></td>
  </tr>
</table>

<sub>Les captures d'écran montrent des données simulées.</sub>

## Fonctionnalités

- **Tableau de bord en direct** : latence, débit, perte de paquets, qualité du signal, obstructions et état des appareils, mis à jour chaque seconde.
- **Historique** : chaque mesure est enregistrée localement dans SQLite, pour revenir sur des heures, des jours ou des semaines.
- **Analyse** : carte du ciel des obstructions, aide à l'alignement, radar des satellites Starlink visibles et diagnostic des causes.
- **Alertes et notifications** : plus de 20 règles intégrées et vos propres sondes réseau, envoyées par e-mail ou webhook (Telegram, Feishu, Bark, Home Assistant et d'autres).
- **Plusieurs sites** depuis une seule console, via SSH ou un agent DishyWarden distant.
- **7 langues** : anglais, chinois, japonais, coréen, vietnamien, français et allemand.

Toutes les données restent sur votre ordinateur. Rien n'est envoyé ailleurs, sauf si vous activez les notifications ou la surveillance par heartbeat dans le cloud.

## Installation

**Paquet portable** (recommandé ; Node.js est inclus) : téléchargez-le depuis les [Releases](https://github.com/zleo8759/dishywarden/releases), décompressez-le et lancez le lanceur :

| Windows           | macOS                 | Linux              |
| ----------------- | --------------------- | ------------------ |
| `DishyWarden.exe` | `DishyWarden.command` | `./DishyWarden.sh` |

macOS : le programme n'est pas signé par Apple ; lisez le `README.txt` du paquet avant le premier lancement. Linux nécessite glibc 2.29 ou plus récent (Debian 11, Ubuntu 20.04, RHEL 9 ou plus récent).

**npm** (Node.js 22 ou plus récent) :

```bash
npm install -g dishywarden --ignore-scripts
dishywarden
```

Ouvrez ensuite <http://localhost:8731>. Si l'ordinateur est sur le réseau Starlink, les données apparaissent en quelques secondes : l'antenne est trouvée à son adresse standard `192.168.100.1`.

## Commandes courantes

Avec le paquet portable, utilisez son lanceur à la place de `dishywarden`.

| Commande                                            | Rôle                                                             |
| --------------------------------------------------- | ---------------------------------------------------------------- |
| `dishywarden start` / `stop` / `restart` / `status` | Piloter le service en arrière-plan                               |
| `dishywarden autostart enable`                      | Démarrer à l'ouverture de session (Windows, macOS, Linux)        |
| `dishywarden uninstall [--purge]`                   | Désinstaller le programme (`--purge` supprime aussi vos données) |

Les copies installées se mettent à jour d'elles-mêmes ; cela peut être désactivé dans les réglages.

## Documentation

Le [manuel d'utilisation](docs/DishyWarden-User-Manual.md) (en anglais) décrit chaque page et chaque réglage, les sites distants, le fichier de configuration, le dépannage et la liste complète des alertes.

## Développement

```bash
npm ci --ignore-scripts
npm run dev      # serveur avec rechargement, http://localhost:8731
npm run check    # en-têtes de licence, lint, format, typage, build, tests
```

## Licence

[LGPL-3.0-or-later](COPYING.LESSER). Mentions des tiers : [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
