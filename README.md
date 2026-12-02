# DishyWarden — Starlink 一体化监控分析软件

**Node.js 后端 + SQLite + 浏览器（Chrome/Edge）** 架构，三层权限（普通/高级/专家），实现数据采集、存储、分析、告警的闭环，界面支持 7 种语言（中/英/日/韩/越/法/德）。

## 目录结构

```
sl-monitor/
├── docs/                    # 界面原型与开发计划
│   ├── SLMonitor-Prototype.html
│   └── superpowers/plans/   # 后台服务、开机自启等实施计划
├── server/                  # Node.js 后端 (TypeScript + Fastify + better-sqlite3 + ws + @grpc/grpc-js)
│   ├── src/{alerts,api,auth,collector,config,db,dish,grpc,position,realtime,satellites,ssh,tle}
│   ├── migrations/          # SQL 迁移（001–008）
│   ├── scripts/             # gRPC / 定位探测与诊断脚本
│   └── .env.example         # 配置模板
├── web/                     # 浏览器前端（无构建步骤，由后端内置静态服务）
│   ├── index.html           # 单页应用入口（Alpine.js）
│   └── assets/{css,js/{core,pages},vendor}   # vendor: Alpine.js / ECharts / Font Awesome
├── scripts/                 # CLI 启动器、后台服务、自启、打包、迁移与测试脚本
└── package.json             # workspaces（仅 server）
```

## 代码规范检查

```bash
npm run lint          # ESLint：未使用变量、命名和基础错误检查
npm run lint:fix      # 自动修复可修复的 ESLint 问题
npm run format        # Prettier：统一格式
npm run format:check  # 检查格式，不写入文件
npm run typecheck     # TypeScript 类型检查（源码 + 测试，不产出文件）
npm test              # 单元测试（node:test + tsx，server/src/**/*.test.ts）
npm run check         # ESLint + Prettier + 类型检查 + 构建 + 单元测试
```

单元测试与被测模块放在同一目录，文件名为 `*.test.ts`，不会被编译进 `server/dist`。
`.github/workflows/ci.yml` 在推送到 `main` 和提交 PR 时执行同样的检查。

检查范围为后端源码、开发脚本和前端资源；生成代码、生产发布包、第三方资源与运行数据排除。
类型名称使用 PascalCase，函数使用 camelCase，变量允许 camelCase、PascalCase 和 UPPER_CASE；
数据库及外部协议属性名保留原格式，未使用参数可用 `_` 前缀明确标记。
浏览器页面通过经典脚本共享全局函数，顶层声明视作页面公开接口，局部未使用变量仍会报错。
ESLint 不解析 HTML 内嵌脚本；HTML 由 Prettier 检查格式，内嵌业务逻辑的类型检查需后续移到独立模块。

## 源码运行

### npm 全局安装

需要 Node.js 22 或更高版本（建议 LTS）。

```bash
npm install -g sl-monitor --ignore-scripts
sl-monitor
```

> `--ignore-scripts` 是必须的：`better-sqlite3` 的 npm 包里已经自带各平台的预编译二进制，
> 不需要编译。不加这个参数时 npm 仍会尝试执行 `node-gyp rebuild`，在没有 C++ 工具链
> （Windows 上是 Visual Studio Build Tools）的机器上会报错失败。

服务默认在后台运行，debug 默认关闭，关闭终端不影响服务。浏览器访问 `http://localhost:8731`。
使用 `sl-monitor status` 查看状态、`sl-monitor stop` 停止、`sl-monitor restart` 重启。
日志位于 `~/.config/sl-monitor/logs/server.log`；需要排查时先停止服务，再执行 `sl-monitor --foreground --debug`。
这是用户级后台进程。在 Windows 和 macOS 下可启用当前用户登录后自动启动，无需管理员权限：

```bash
sl-monitor autostart enable
sl-monitor autostart status
sl-monitor autostart disable
```

启用后下次登录自动在后台启动，debug 保持关闭；禁用自启不会停止正在运行的服务。
此功能不在用户登录前运行。修改 Node.js 或包安装路径后请重新执行 `enable`；卸载前执行 `disable`。
启动器错误可查看 `~/.config/sl-monitor/autostart-error.log`。
macOS 上通过 `~/Library/LaunchAgents/com.sl-monitor.autostart.plist` 实现；便携版用 `./SL-Monitor.command autostart enable`。
开启自启时不要把程序放在“下载”“桌面”“文稿”中，macOS 限制后台程序访问这些位置。
首次启动自动建库，并自动创建、激活本机直连（gRPC）设备组：天线 `192.168.100.1:9200`，路由器 `192.168.100.1:9000`。已有设备配置与手动停用状态保留。
运行配置位于 `~/.config/sl-monitor/config.env`。

#### 主包与平台子包

打包产物分为各平台通用的**主包**和按平台区分的**子包**：

- 主包是程序本体，在所有平台上内容相同。
- 子包每个“系统 + 架构”一个，名为 `sl-monitor-platform-<系统>-<架构>`
  （`win32-x64`、`win32-arm64`、`darwin-arm64`、`darwin-x64`），放与操作系统相关的内容：
  登录自启的实现，以及 SQLite 的原生模块（`native/better-sqlite3.node`）。
- 主包只通过 `scripts/platform.mjs` 调用子包，所有子包导出同一套接口
  （`api` 版本号、`os`、`sqlite`、`autostart.enable/disable/status`）。接口版本不一致时主包会报错并指出子包名。
- 子包里的 SQLite 原生模块记有它对应的 `better-sqlite3` 版本，主包只在版本一致时使用它
  （见 `server/src/db/native.ts`）。npm 安装时版本不一致会改用 `better-sqlite3` 自带的；
  便携版主包不带原生模块，版本不一致时启动报错并提示更新子包。
- 没有子包的平台（如 Linux）照常运行，SQLite 使用 `better-sqlite3` 自带的原生模块，登录自启不可用。

子包的实现源码在 `scripts/platform/<系统>.mjs`；从源码运行时主包直接使用它们。
新增平台功能时在各系统的文件里实现同名接口，并在改动不兼容时提高 `api` 版本号。

#### npm 包

`npm run pack` 生成：

- `dist-pack/sl-monitor-<版本>/`：主包，已把四个子包声明为 `optionalDependencies`，
  用户 `npm install` 时 npm 只安装与本机匹配的那一个。
- `dist-pack/npm/sl-monitor-platform-*/`：四个子包。

发布时先在每个子包目录执行 `npm publish`，再在主包目录执行 `npm publish`。
已发布的版本不能覆盖，发布前需使用新版本号。

#### 便携版（无需安装 Node.js）

| 产物                                                                            | 内容                                                        |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `sl-monitor-<版本>-app.zip` / `.tar.gz`                                         | 主包：`app/` 文件夹（程序和依赖，不含原生模块），各平台通用 |
| `sl-monitor-<版本>-platform-win-x64.zip`                                        | Windows 子包：`SL-Monitor.exe`、Node 运行时、平台模块       |
| `sl-monitor-<版本>-platform-macos-<架构>.tar.gz`                                | macOS 子包：`SL-Monitor.command`、Node 运行时、平台模块     |
| `sl-monitor-<版本>-platform-linux-<架构>.tar.gz`                                | Linux 子包：`SL-Monitor.sh`、Node 运行时、平台模块          |
| `sl-monitor-<版本>-win-x64.zip`、`-macos-<架构>.tar.gz`、`-linux-<架构>.tar.gz` | 主包 + 子包合在一起的完整包（离线安装包），解压即用         |

分开下载时，把主包解压出的 `app` 文件夹放进子包文件夹即可运行。升级通常只需替换 `app` 文件夹；
新主包升级了 `better-sqlite3` 或平台接口版本时，需要同时更换子包。

- Windows：`npm run pack:exe`（需在 Windows 上执行），解压后双击 `SL-Monitor.exe`。
  包内附带打包时所用的 Node 运行时。
- macOS：`npm run pack:mac`（任意系统均可执行，需联网下载 Node 运行时），生成 Apple 芯片（`arm64`）
  和 Intel（`x64`）两套，解压后双击 `SL-Monitor.command`。
  包内的 Node 取自 nodejs.org 官方发行版，版本与执行打包的 Node 相同，下载后校验 SHA-256。
  `SL_MAC_ARCH=arm64|x64` 只打一种架构，`SL_NODE_VERSION=v22.x.y` 指定运行时版本。
  程序没有 Apple 签名，首次运行前需按包内 `README.txt` 解除系统拦截。
- Linux：`npm run pack:linux`（任意系统均可执行，需联网下载 Node 运行时），生成 `x64` 和 `arm64` 两套，
  解压后运行 `./SL-Monitor.sh`。需要 glibc ≥ 2.29（Debian 11+、Ubuntu 20.04+、RHEL 9+），不支持 Alpine。
  `SL_LINUX_ARCH=x64|arm64` 只打一种架构；登录自启用 systemd 用户单元。

`npm run pack` 只生成 npm 主包和子包（上一节），不再生成需要在目标机 `npm install` 的旧在线版压缩包
（`-win.zip`、`-linux.tar.gz`、`-macos.tar.gz`）；对外分发一律用上面的离线安装包。
发布到下载站：CloudServer 仓库 `node ops/publish-client.mjs <ssh目标> <离线包...>`，
用户用 `curl -fsSL https://cloud.dishywarden.com/install.sh | sh` 或 `irm https://cloud.dishywarden.com/install.ps1 | iex` 一键安装。

`npm run pack`、`pack:src`、`pack:mac`、`pack:linux` 可在 Windows、macOS、Linux 上执行，压缩由
`scripts/lib/archive.mjs` 完成，不依赖 PowerShell 或系统的 zip/tar。

### 从源码运行

```bash
# 1. 安装依赖（根目录；web/ 是纯静态资源，由后端内置服务，不是 workspace）
#    --ignore-scripts：better-sqlite3 自带预编译二进制，无需编译，也无需安装 C++ 工具链
npm install --ignore-scripts

#    验证 SQLite 能否加载（应输出版本号）
node -e "console.log(new (require('better-sqlite3'))(':memory:').prepare('select sqlite_version() v').get())"

# 2. 配置（可选；不配置则用内置默认值）
#    运行时配置/数据/日志统一放在 ~/.config/sl-monitor/ 下：
#      config.env  ← 从 server/.env.example 复制并按需修改
#      data/       ← SQLite 库 + TLE 缓存（首启自动创建）
mkdir -p ~/.config/sl-monitor && cp server/.env.example ~/.config/sl-monitor/config.env

# 3. 启动后端服务 (:8731，内置静态文件服务)
npm run dev
# 浏览器打开 http://localhost:8731
```

### 一键安装脚本

仓库根目录提供各平台的安装脚本：清理旧的 `node_modules`、安装依赖（`--ignore-scripts`）、
检查 SQLite 能否加载，然后构建并在后台启动服务。

```bash
# macOS / Linux（首次需赋予执行权限）
chmod +x install-deps.sh restart.sh
./install-deps.sh

# 重启后端服务（杀掉 8731 端口占用并后台启动，日志写入 ~/.config/sl-monitor/logs/server.log）
./restart.sh
```

```powershell
# Windows（PowerShell；也可以双击 install-deps.bat）
.\install-deps.ps1
.\restart.ps1
```

### 安装常见问题

- **`node-gyp rebuild` 失败 / 找不到 Visual Studio**：安装时漏了 `--ignore-scripts`。
  不需要安装编译工具，加上该参数重新安装即可。
- **`EPERM: operation not permitted, rmdir ...node_modules...`**（Windows）：有进程占用了
  `node_modules`。先停止正在运行的服务（`sl-monitor stop`，或关闭 `npm run dev` 的终端），
  关闭打开了该目录的编辑器，删除 `node_modules` 后重装。
- **`GLIBC_2.xx not found`**（Linux）：预编译二进制需要 glibc 2.34 以上（Debian 12 /
  Ubuntu 22.04 / RHEL 9 及更新版本）。旧系统上可以用容器运行，命令见
  [STATUS.md](./STATUS.md#当前环境状态)。
- **`ERR_DLOPEN_FAILED` 或找不到预编译二进制**：确认 Node.js 为 22 或更高版本、CPU 架构为
  x64 或 arm64。其他平台才需要 C++ 工具链，装好后执行 `npm rebuild better-sqlite3`。

### 连接真实 Dishy

支持三种连接方式（在网页设置页面配置）：

1. **SSH 模式**：通过 SSH 跳板机执行 grpcurl（跳板机上需要安装 grpcurl）
   - 适用场景：后端服务器无法直连 Dishy（192.168.100.1）
   - 配置：SSH 主机、端口、认证方式（密码/密钥）

2. **gRPC 模式**（默认）：后端用内置的 @grpc/grpc-js 直连 Dishy，不需要安装 grpcurl；消息定义来自随程序附带的 `server/protos/*.protoset`，设置 `GRPC_PROTO_SOURCE=reflection` 可改为从设备读取
   - 适用场景：后端与 Dishy 在同一局域网
   - 配置：Dishy IP（通常 192.168.100.1:9200）

3. **Agent 模式**：连接远程 DishyWarden 实例，由远程实例用 gRPC 模式（grpc-js）采集。远程实例上同名的设备组必须是 gRPC 模式，否则拒绝连接
   - 适用场景：多站点监控，一个控制台监控多个远程站点
   - 配置：远程 Agent 地址 + 访问令牌

> 未保存过设备配置时，初始化会自动激活默认的本机直连（gRPC）连接。可以在“设置 - 设备管理”修改地址、切换设备或停用采集。
> 启用前可点击“测试连接”做非破坏性检测；激活超时为 40 秒。

## 三层权限

- 普通 Normal：默认，极简监控 UI。
- 高级 Advanced：UI 手动切换，开放时序/配置/告警。
- 专家 Expert：密码解锁（`EXPERT_PASSWORD`）→ 令牌，开放原始 gRPC 调试/自定义采集/导出。
  默认密码为 `change-me`，部署时请在 `config.env` 中修改。

## 当前状态（v0.7.0）

### ✅ 已实现

- **数据采集**：gRPC 采集，支持 gRPC 直连（内置 grpc-js + 内置 protoset）/ SSH 跳板（grpcurl）/ Agent 三种模式，自适应固件版本
- **数据存储**：SQLite (WAL)，时序表包括 metric_raw、dish_history、obstruction_stats、换星记录、告警生命周期、traceroute 等
- **实时推送**：WebSocket 广播 + 事件检测（断网、告警标志上升沿）
- **前端页面**：仪表盘、遮挡/对星、卫星、诊断、故障告警、设置（设备管理、采集间隔、数据保留、位置、通知、Agent 访问控制）
- **多设备管理**：设备组系统，支持连接测试（`POST /api/devices/:id/test`）、激活/停用与多站点切换
- **告警系统**：分类引擎 + 生命周期 + 时间范围查询 + 聚合统计 + 可用率分析
- **告警规则**：阈值、状态与跨采样规则（离线、高延迟、丢包、过热、频繁重连、路由器掉线、服务受限等），带触发/恢复保持时间；阈值与规则开关见 `GET/PUT /api/config/alert-rules`。告警按设备组隔离，停用或切换设备组时自动关闭旧设备的告警
- **告警推送**：Email / Webhook。Webhook 可自定义请求体模板（`{{变量}}` 插值，引号内自动转义），用于对接 Telegram Bot、飞书、Bark、Home Assistant 等；设置页可预览渲染结果
- **离线补发**：断网时发往公网渠道的通知进入本地队列，网络恢复后补发（多条合并为一条汇总）；发往局域网地址的渠道不受断网影响，照常立即发送。队列状态见 `GET /api/notifications/queue`
- **静默与误报**：可按告警类型静默通知（限时，或直到本次故障恢复），告警照常记录和显示；可把某次告警标记为误报，标记后不计入统计。接口见 `/api/alerts/snooze`、`/api/alerts/:id/false-positive`
- **网络工具**：心跳上报、traceroute、主动探针（ping / 双路 DNS，各自按间隔运行并记录结果，可一键添加推荐探针，接口见 `/api/probes`）。探针从服务器所在网络发出；连续失败 3 次产生告警：公网 ping 全部失败报“互联网不可达”，局域网 ping 失败报“局域网设备不可达”，双路 DNS 失败时区分“解析失败”和“DNS 服务器不可达”（判定为断网时这两条不报）
- **卫星与定位**：TLE 获取 + 可见卫星计算 + 换星检测；基于 TLE + SGP4 + LM 最小二乘的终端位置推算
- **数据导出**：`GET /api/export`，支持 CSV / JSON
- **国际化**：中/英/日/韩/越/法/德 7 种语言
- **权限框架**：三层权限（普通/高级/专家）
- **分发运维**：npm 全局安装、后台服务、Windows / macOS 登录自启、生产打包与混淆

### ⏳ 待完善

- 卫星可视化（3D 星座图）
- 专家模式完整功能（自定义采集、高级调试）
- 更多导出格式（如 Parquet）
- HTML 内嵌脚本迁移到独立模块，纳入 ESLint / 类型检查
- TUI 终端界面（Phase 2）

## 许可证

Copyright (C) 2026 Leo Zhang &lt;zleo8759@gmail.com&gt;

本项目以 **GNU 宽通用公共许可证第 3 版或（由你选择的）任何更高版本**（LGPL-3.0-or-later）发布。

- 许可证全文见 [COPYING.LESSER](./COPYING.LESSER)；它是对 GNU 通用公共许可证第 3 版的补充，后者全文见 [COPYING](./COPYING)。
- 本程序不提供任何担保，详见许可证。
- 部分代码改编自以 MIT 许可证发布的 DishyWarden，其版权声明见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)。
