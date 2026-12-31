# DishyWarden

[English](README.md) | **简体中文** | [日本語](README.ja.md) | [한국어](README.ko.md) | [Tiếng Việt](README.vi.md) | [Français](README.fr.md) | [Deutsch](README.de.md)

Starlink 天线和路由器的监控与分析软件。DishyWarden 实时采集天线数据并保存在本地数据库中，帮你找出问题所在，出现故障时及时提醒。

<p align="center"><img src="docs/images/zh/dashboard.png" alt="实时看板" width="720"></p>

<table>
  <tr>
    <th width="50%">卫星雷达</th>
    <th width="50%">遮挡图</th>
  </tr>
  <tr>
    <td><img src="docs/images/zh/satellites.png" alt="卫星雷达"></td>
    <td><img src="docs/images/zh/obstruction.png" alt="遮挡图"></td>
  </tr>
</table>

<table>
  <tr>
    <th width="72%">远程登录与二维码</th>
    <th width="28%">手机登录页</th>
  </tr>
  <tr>
    <td><img src="docs/images/zh/remote-login.png" alt="远程登录与二维码"></td>
    <td><img src="docs/images/zh/sign-in.png" alt="手机登录页"></td>
  </tr>
</table>

<sub>截图使用的是模拟数据。</sub>

## 功能

- **实时看板**：延迟、吞吐量、丢包、信号质量、遮挡和设备状态，每秒刷新。
- **历史数据**：每个采样都保存在本地 SQLite 数据库中，可以回看数小时、数天乃至数周。
- **分析**：遮挡天空图、对准指引、可见 Starlink 卫星雷达和故障根因诊断。
- **告警与通知**：20 多条内置规则，加上自定义网络探测，通过邮件或 Webhook 推送（Telegram、飞书、Bark、Home Assistant 等）。
- **多站点**：一个控制台监控多个天线，通过 SSH、远程 DishyWarden Agent 或云中继连接。
- **远程登录**（默认关闭）：用 API Token 或二维码登录，在手机或其他电脑上查看天线状态。通过端到端加密的云中继连接，无需公网 IP；其他设备只能查看，不能修改设置。
- **7 种语言**：中文、英文、日文、韩文、越南文、法文和德文。

## 数据安全

- **数据保存在你的电脑上**：测量数据、历史记录、位置和设置都存放在本地 SQLite 数据库中，无需注册账号。在 Linux 和 macOS 上，只有你自己的系统用户能读取这些文件；在 Windows 上，文件位于你的用户目录中。
- **默认会发送的内容**：向 DishyWarden 云服务器发送加密心跳，包含设备 ID（哈希值，不是天线本身的 ID）、随机生成的设备密钥、公网 IP 地址、上报间隔和界面语言，不含测量数据和位置。此外，程序会从 CelesTrak 下载卫星轨道数据，并在 npm 上检查更新。
- **开启后才会发送的内容**：告警会发送到你填写的邮箱或 Webhook，网络探测会连接你设置的目标。如果开启由云端通知站点离线，云服务器还会收到该邮箱地址和 Webhook 地址。
- **其他设备的访问**默认关闭。开启后需要 API Token，从外网访问还必须使用 HTTPS。其他设备只能查看。
- **云中继**：浏览器与你的电脑之间全程加密，证书密钥只保存在你的电脑上，云服务器无法读取你的数据。
- **需要你自己保护的内容**：SSH 密码、邮箱密码和 API Token 在本地数据库中没有加密，请不要把数据目录（`~/.config/sl-monitor`）或其备份交给他人。能使用这台电脑的人无需登录就能打开 DishyWarden。
- **删除数据**：可以在设置中指定历史数据的保留时间；`dishywarden uninstall --purge` 会删除全部本地数据。

## 安装

**便携包**（推荐，已内置 Node.js）：从 [Releases](https://github.com/zleo8759/dishywarden/releases) 下载，解压后运行启动程序：

| Windows           | macOS                 | Linux              |
| ----------------- | --------------------- | ------------------ |
| `DishyWarden.exe` | `DishyWarden.command` | `./DishyWarden.sh` |

macOS：程序没有经过 Apple 签名，首次运行前请先看包里的 `README.txt`。Linux 需要 glibc 2.29 或更高版本（Debian 11、Ubuntu 20.04、RHEL 9 或更新）。

**npm**（需要 Node.js 22 或更高版本）：

```bash
npm install -g dishywarden --ignore-scripts
dishywarden
```

**Docker**（Linux，x64 和 arm64）：

```bash
docker run -d --name dishywarden --restart unless-stopped --network host \
  -v dishywarden:/home/node/.config/sl-monitor dishywarden/dishywarden
```

Windows 和 macOS 上的 Docker Desktop、Compose 以及更新方法，见[用户手册](docs/DishyWarden-User-Manual.md#34-docker)（英文）。

然后打开 <http://localhost:8731>。如果电脑接入了 Starlink 网络，几秒钟内就会出现数据：程序会在标准地址 `192.168.100.1` 找到天线。

## 常用命令

便携版请用启动程序代替 `dishywarden`。

| 命令                                                | 作用                                    |
| --------------------------------------------------- | --------------------------------------- |
| `dishywarden start` / `stop` / `restart` / `status` | 控制后台服务                            |
| `dishywarden autostart enable`                      | 登录时自动启动（Windows、macOS、Linux） |
| `dishywarden uninstall [--purge]`                   | 卸载程序（加 `--purge` 同时删除数据）   |

已安装的程序会自动更新，可以在设置中关闭。

## 文档

[用户手册](docs/DishyWarden-User-Manual.md)（英文）介绍了每个页面和设置、远程站点、配置文件、故障排查以及完整的告警列表。

## 开发

```bash
npm ci --ignore-scripts
npm run dev      # 带自动重载的服务，http://localhost:8731
npm run check    # 许可证头、lint、格式、类型检查、构建、测试
```

## 许可证

[LGPL-3.0-or-later](COPYING.LESSER)。第三方声明：[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
