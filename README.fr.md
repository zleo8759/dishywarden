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

<table>
  <tr>
    <th width="72%">Connexion à distance et QR code</th>
    <th width="28%">Connexion sur un téléphone</th>
  </tr>
  <tr>
    <td><img src="docs/images/fr/remote-login.png" alt="Connexion à distance et QR code"></td>
    <td><img src="docs/images/fr/sign-in.png" alt="Connexion sur un téléphone"></td>
  </tr>
</table>

<sub>Les captures d'écran montrent des données simulées.</sub>

## Fonctionnalités

- **Tableau de bord en direct** : latence, débit, perte de paquets, qualité du signal, obstructions et état des appareils, mis à jour chaque seconde.
- **Historique** : chaque mesure est enregistrée localement dans SQLite, pour revenir sur des heures, des jours ou des semaines.
- **Analyse** : carte du ciel des obstructions, aide à l'alignement, radar des satellites Starlink visibles et diagnostic des causes.
- **Alertes et notifications** : plus de 20 règles intégrées et vos propres sondes réseau, envoyées par e-mail ou webhook (Telegram, Feishu, Bark, Home Assistant et d'autres).
- **Plusieurs sites** depuis une seule console, via SSH, un agent DishyWarden distant ou le relais cloud.
- **Connexion à distance** (désactivée par défaut) : consultez votre antenne depuis un téléphone ou un autre ordinateur avec un token API ou un QR code. Aucune adresse IP publique n'est requise grâce à un relais chiffré de bout en bout ; les autres appareils peuvent consulter, mais pas modifier les réglages.
- **7 langues** : anglais, chinois, japonais, coréen, vietnamien, français et allemand.

## Sécurité des données

- **Conservées sur votre ordinateur** : les mesures, l'historique, la position et les réglages se trouvent dans une base SQLite locale. Aucun compte n'est à créer. Sous Linux et macOS, seul votre utilisateur peut lire les fichiers ; sous Windows, ils se trouvent dans votre profil utilisateur.
- **Envoyé par défaut** : un heartbeat chiffré au serveur cloud de DishyWarden, avec un identifiant d'appareil (un hachage, pas l'identifiant de l'antenne elle-même), un secret d'appareil aléatoire, votre adresse IP publique, l'intervalle d'envoi et la langue de l'interface. Il ne contient ni mesures ni position. DishyWarden télécharge aussi les orbites des satellites depuis CelesTrak et cherche les mises à jour sur npm.
- **Envoyé seulement si vous l'activez** : les alertes partent vers l'adresse e-mail ou le webhook que vous indiquez, et les sondes réseau contactent les cibles que vous définissez. Si le cloud doit vous prévenir lorsque le site est hors ligne, il reçoit aussi cette adresse e-mail et l'URL du webhook.
- **L'accès depuis d'autres appareils** est désactivé par défaut. Une fois activé, il exige le token API, ainsi que HTTPS depuis l'extérieur de votre réseau. Les autres appareils peuvent seulement consulter.
- **Relais cloud** : les échanges sont chiffrés entre votre navigateur et votre ordinateur. La clé du certificat reste sur votre ordinateur, le serveur cloud ne peut donc pas lire vos données.
- **Ce que vous devez protéger** : les mots de passe SSH et e-mail ainsi que le token API sont enregistrés sans chiffrement dans la base locale ; ne partagez donc ni le dossier de données (`~/.config/sl-monitor`) ni ses sauvegardes. Toute personne pouvant utiliser cet ordinateur peut ouvrir DishyWarden sans se connecter.
- **Supprimer les données** : choisissez la durée de conservation de l'historique dans les réglages ; `dishywarden uninstall --purge` supprime toutes les données locales.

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

**Docker** (Linux, x64 et arm64) :

```bash
docker run -d --name dishywarden --restart unless-stopped --network host \
  -v dishywarden:/home/node/.config/sl-monitor dishywarden/dishywarden
```

Pour Docker Desktop sous Windows et macOS, Compose et les mises à jour, voir le [manuel d'utilisation](docs/DishyWarden-User-Manual.md#34-docker) (en anglais).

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
