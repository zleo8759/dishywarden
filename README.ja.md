# DishyWarden

[English](README.md) | [简体中文](README.zh-CN.md) | **日本語** | [한국어](README.ko.md) | [Tiếng Việt](README.vi.md) | [Français](README.fr.md) | [Deutsch](README.de.md)

Starlink アンテナとルーターの監視・分析ソフトウェアです。DishyWarden はアンテナのデータをリアルタイムに収集してローカルのデータベースに保存し、問題の原因を示し、異常が起きたときに通知します。

<p align="center"><img src="docs/images/ja/dashboard.png" alt="ダッシュボード" width="720"></p>

<table>
  <tr>
    <th width="50%">衛星レーダー</th>
    <th width="50%">障害物マップ</th>
  </tr>
  <tr>
    <td><img src="docs/images/ja/satellites.png" alt="衛星レーダー"></td>
    <td><img src="docs/images/ja/obstruction.png" alt="障害物マップ"></td>
  </tr>
</table>

<table>
  <tr>
    <th width="72%">リモートログインと QR コード</th>
    <th width="28%">スマートフォンのログイン画面</th>
  </tr>
  <tr>
    <td><img src="docs/images/ja/remote-login.png" alt="リモートログインと QR コード"></td>
    <td><img src="docs/images/ja/sign-in.png" alt="スマートフォンのログイン画面"></td>
  </tr>
</table>

<sub>スクリーンショットはシミュレーションデータです。</sub>

## 機能

- **リアルタイムダッシュボード**：遅延、スループット、パケットロス、信号品質、障害物、機器の状態を毎秒更新。
- **履歴**：すべてのサンプルをローカルの SQLite に保存し、数時間から数週間前までさかのぼれます。
- **分析**：障害物スカイマップ、アンテナ向き調整のガイド、上空の Starlink 衛星レーダー、原因診断。
- **アラートと通知**：20 以上の組み込みルールと独自のネットワークプローブ。メールまたは Webhook（Telegram、Feishu、Bark、Home Assistant など）で通知します。
- **複数拠点**：SSH、リモートの DishyWarden エージェント、またはクラウドリレー経由で、1 つのコンソールから複数のアンテナを監視。
- **リモートログイン**（既定ではオフ）：API トークンまたは QR コードでログインし、スマートフォンや別のコンピューターからアンテナの状態を確認できます。エンドツーエンドで暗号化されたリレーを経由するため、グローバル IP は不要です。他の端末は閲覧のみで、設定は変更できません。
- **7 言語**：英語、中国語、日本語、韓国語、ベトナム語、フランス語、ドイツ語。

## データの安全性

- **データはお使いのコンピューターに保存**：測定データ、履歴、位置情報、設定はローカルの SQLite データベースに保存されます。アカウント登録は不要です。Linux と macOS では、ファイルを読めるのはご自身のユーザーだけです。Windows では、ユーザープロファイル内に保存されます。
- **既定で送信されるもの**：DishyWarden のクラウドサーバーへ、暗号化したハートビートを送信します。内容は、デバイス ID（ハッシュ値で、アンテナ自体の ID ではありません）、ランダムに生成したデバイスシークレット、グローバル IP アドレス、送信間隔、表示言語です。測定データと位置情報は含みません。このほか、CelesTrak から衛星の軌道データをダウンロードし、npm で更新を確認します。
- **有効にした場合だけ送信されるもの**：アラートは、入力したメールアドレスまたは Webhook に送信され、ネットワークプローブは設定した宛先に接続します。拠点のオフラインをクラウドから通知するように設定すると、そのメールアドレスと Webhook の URL もクラウドサーバーに送信されます。
- **他の端末からのアクセス**は既定でオフです。有効にすると API トークンが必要になり、ネットワークの外からは HTTPS も必須です。他の端末は閲覧のみです。
- **クラウドリレー**：通信はブラウザーとお使いのコンピューターの間で暗号化されます。証明書の鍵はお使いのコンピューターから出ないため、クラウドサーバーはデータを読めません。
- **ご自身で保護が必要なもの**：SSH とメールのパスワード、API トークンは、ローカルのデータベースに暗号化されずに保存されます。データフォルダー（`~/.config/sl-monitor`）やそのバックアップを他人に渡さないでください。このコンピューターを使える人は、ログインなしで DishyWarden を開けます。
- **データの削除**：履歴の保存期間は設定で指定できます。`dishywarden uninstall --purge` を実行すると、ローカルのデータがすべて削除されます。

## インストール

**ポータブル版**（推奨。Node.js 同梱）：[Releases](https://github.com/zleo8759/dishywarden/releases) からダウンロードして展開し、起動プログラムを実行します。

| Windows           | macOS                 | Linux              |
| ----------------- | --------------------- | ------------------ |
| `DishyWarden.exe` | `DishyWarden.command` | `./DishyWarden.sh` |

macOS：Apple の署名がないため、初回起動の前にパッケージ内の `README.txt` をお読みください。Linux には glibc 2.29 以降（Debian 11、Ubuntu 20.04、RHEL 9 以降）が必要です。

**npm**（Node.js 22 以降）：

```bash
npm install -g dishywarden --ignore-scripts
dishywarden
```

**Docker**（Linux、x64 / arm64）：

```bash
docker run -d --name dishywarden --restart unless-stopped --network host \
  -v dishywarden:/home/node/.config/sl-monitor dishywarden/dishywarden
```

Windows と macOS の Docker Desktop、Compose、更新方法については[ユーザーマニュアル](docs/DishyWarden-User-Manual.md#34-docker)（英語）をご覧ください。

<http://localhost:8731> を開きます。コンピューターが Starlink のネットワークにつながっていれば、標準アドレス `192.168.100.1` のアンテナが見つかり、数秒でデータが表示されます。

## よく使うコマンド

ポータブル版では `dishywarden` の代わりに起動プログラムを使います。

| コマンド                                            | 内容                                          |
| --------------------------------------------------- | --------------------------------------------- |
| `dishywarden start` / `stop` / `restart` / `status` | バックグラウンドサービスの操作                |
| `dishywarden autostart enable`                      | ログイン時に自動起動（Windows、macOS、Linux） |
| `dishywarden uninstall [--purge]`                   | アンインストール（`--purge` でデータも削除）  |

インストール済みのプログラムは自動で更新されます。設定でオフにできます。

## ドキュメント

[ユーザーマニュアル](docs/DishyWarden-User-Manual.md)（英語）では、各ページと設定、リモート拠点、設定ファイル、トラブルシューティング、アラートの一覧を説明しています。

## 開発

```bash
npm ci --ignore-scripts
npm run dev      # 自動リロード付きサーバー、http://localhost:8731
npm run check    # ライセンスヘッダー、lint、フォーマット、型チェック、ビルド、テスト
```

## ライセンス

[LGPL-3.0-or-later](COPYING.LESSER)。サードパーティーの表示：[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
