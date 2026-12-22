# 远程管理设计：经云服务器中继的公网访问 + Google 身份验证器登录 + 本地客户端接入

状态：设计稿，未实现。日期：2026-12-18。

## 0. 已定决策（2026-12-18）

| #   | 问题             | 决定                                                                                                       |
| --- | ---------------- | ---------------------------------------------------------------------------------------------------------- |
| 1   | 公网怎么连进来   | **通过现有的云服务器 `cloud.dishywarden.com` 中继**。站点端主动连接云服务器，所以 Starlink 的 CGNAT 不影响 |
| 2   | 局域网要不要登录 | **局域网不需要登录**，保持现在的行为                                                                       |
| 3   | 账户数量         | **只有一个管理员账户**                                                                                     |
| 4   | 远程能做什么     | **可以远程修改配置**（浏览器和本地客户端都可以），修改前要输入动态码                                       |
| 5   | 中继加密         | **端到端加密**：浏览器和本地客户端的 TLS 都在站点端终止，云服务器只转发密文                                |
| 6   | 云服务器的 Caddy | **可以自己构建**带 caddy-l4 插件的镜像                                                                     |
| 7   | 中继流量上限     | **每个站点每月 20 GB**，超出后限速                                                                         |
| 8   | 证书签发限额     | 用户量不确定，所以**一开始就做 ZeroSSL 自动备用**：Let's Encrypt 限额用完或签发失败时，自动改用 ZeroSSL    |

## 1. 目标与范围

**目标**

1. 部署在 Starlink 旁的 DishyWarden（下称**站点端**）可以通过 `https://<别名>.relay.cloud.dishywarden.com` 从公网访问。用户不需要公网 IP、端口转发或自己的域名。
2. 人从浏览器登录站点端时，必须同时输入密码和 Google 身份验证器（TOTP，RFC 6238）的 6 位动态码。
3. 另一台 DishyWarden（下称**本地客户端**）可以把站点端的数据接进来（看板、告警、历史），也可以修改站点端的配置。
4. 云服务器**看不到**任何请求内容，包括密码、动态码、会话 cookie 和设备数据。
5. 凭据可以吊销，登录有审计记录，从公网修改配置必须二次验证。

**不做**

- 不做多用户、角色体系、SSO 或 WebAuthn（数据模型留了位置）。
- 远程不能执行仅本机的危险操作（停止服务、应用更新、卸载、重置账户或 TOTP、开关远程访问），见 §4.2。

**涉及两个代码库**

- **本仓库**：站点端的认证、访问控制、隧道客户端、ACME 证书申请，以及本地客户端的接入。
- **`../CloudServer`**：新增中继服务、Caddy 的 SNI 透传，以及 DNS 记录。见 §6。中继接口写入本仓库 `docs/superpowers/api.yaml` 的新章节 `Relay`，因为这个文件是两边共用的接口契约。

## 2. 现状与缺口

### 2.1 本仓库（站点端）

| 现状                                                                                                 | 位置                                          | 放到公网的问题                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 默认只监听 `localhost`，设置 `HOST=0.0.0.0` 后对局域网开放                                           | `config/index.ts`                             | 没有登录这一层                                                                                                                                                                        |
| agent 模式下，非回环请求要带 `x-agent-token`                                                         | `auth/agent-access.ts`                        | 83 个路由中只有 31 个加了这层检查；另有 31 个路由（29 个在 `/api/` 下，如 `/api/dashboard`、`/api/config/*`、`/api/position/refresh`、`/api/tools/traceroute`）对非回环请求完全不设防 |
| agent token 是永久有效的静态字符串，用 `===` 比较                                                    | `agent-access.ts`                             | 不过期，没有吊销列表，比较不是常量时间                                                                                                                                                |
| WebSocket 不检查任何凭据                                                                             | `realtime/ws.ts`                              | 实时数据对任何能连上的人开放                                                                                                                                                          |
| 管理类操作靠 `requireLoopback` 保护                                                                  | `routes.ts`（21 处）                          | 逐个路由手动添加，新加的路由默认就是开放的                                                                                                                                            |
| 专家模式密码默认是 `change-me`，会话只存在内存里                                                     | `auth/tier.ts`                                | 不适合当作公网的认证手段                                                                                                                                                              |
| `request-origin.ts` 检查 Host 和 Origin                                                              | `index.ts` 的 onRequest                       | 能防 DNS 重绑定和 CSRF，要保留；中继域名要加入允许列表                                                                                                                                |
| 每个设备组都有 `device_code` 和 `device_secret`，注册和心跳时用 RSA-OAEP 加 AES-GCM 信封发给云服务器 | `heartbeat/payload.ts`、`heartbeat/crypto.ts` | **可以复用**来证明"这是一台真正的 DishyWarden"，用于首次注册中继（§6.3）                                                                                                              |

### 2.2 云服务器（`../CloudServer`）

| 现状                                                                                                                                      | 对中继的影响                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 两个容器：`caddy:2-alpine`（网关，自动 HTTPS）和 Node 22 + Express（`server/`）。数据库是 `node:sqlite`，文件为 `data/state/heartbeat.db` | 中继单独作为第三个容器，不和心跳服务放在一起：中继出问题不会影响心跳，中继被攻破也碰不到心跳私钥             |
| Caddy 是官方镜像，只做 HTTP 反向代理，监听 80 和 443（IPv4 和 IPv6 双栈）                                                                 | SNI 透传需要 [caddy-l4](https://github.com/mholt/caddy-l4) 插件，所以要换成自己构建的 Caddy 镜像（`xcaddy`） |
| DNS 在 Cloudflare 上，`cloud.dishywarden.com` 是**灰云**（只做 DNS 解析）                                                                 | 新加的 `*.relay.cloud.dishywarden.com` 也**必须是灰云**，否则 Cloudflare 会终止 TLS，端到端加密就不成立      |
| `devices.secret_hash` 只存 `sha256(device_secret)`；`HB_REQUIRE_DEVICE_SECRET` 默认是 0，所以旧设备可以没有 secret                        | 不能用 `device_secret` 做 HMAC 握手（云端没有原文）。注册中继时要求设备**已经绑定 secret**                   |
| 有防重放和时间偏差检查（`openEnvelope`、`timestampOf`），按 IP 和 /64 限速                                                                | 中继注册直接复用这套逻辑                                                                                     |
| 防火墙放行 22、80、443                                                                                                                    | 不需要开新端口                                                                                               |

## 3. 总体架构

```
 浏览器 / 本地客户端
        │  TLS（SNI = <别名>.relay.cloud.dishywarden.com），端到端加密
        ▼
 ┌────────────────────────── 云服务器 cloud.dishywarden.com ──────────────────────────┐
 │  Caddy :443（加 layer4 插件）                                                        │
 │    ├─ SNI = cloud.dishywarden.com          → 照常：Caddy 终止 TLS → 心跳、下载、官网    │
 │    └─ SNI = *.relay.cloud.dishywarden.com  → 不解密，原样转给 relay:4443（PROXY v2）   │
 │  Caddy :80：*.relay 的 /.well-known/acme-challenge/* → relay:3002（证书验证，内容公开）   │
 │  relay 容器：按别名找到对应隧道，把 TCP 字节流塞进隧道的一条流                          │
 └──────────────────────────────────────────────────────────────────────────────────────┘
        ▲  隧道：站点端主动发起的 WSS（wss://cloud.dishywarden.com/api/v1/relay/connect）
        │       Ed25519 签名认证，多路复用
 ┌──────────────────────────────┐   gRPC / SSH
 │  站点端 DishyWarden           │──────────────▶ 天线 / 路由器
 │  隧道入口：用自己的 Let's     │
 │  Encrypt 证书终止 TLS          │
 │  → zone=remote → 会话 / API key│
 └──────────────────────────────┘
        ▲
 局域网浏览器 ──HTTP── zone=lan，不需要登录（决策 2）
```

**本地客户端和浏览器走同一条路**：都是标准 HTTPS 访问 `https://<别名>.relay.cloud.dishywarden.com`。本地客户端额外固定站点端证书的公钥（§7），所以即使云服务器被攻破，冒充站点端也会被发现。

## 4. 访问控制模型

### 4.1 请求的来源区域

每个请求在 `onRequest` 阶段判定一次所属区域，结果挂在 `req.zone` 上，**按下表顺序判定**：

| 顺序 | 区域     | 判定条件                                                                | 权限                                 |
| ---- | -------- | ----------------------------------------------------------------------- | ------------------------------------ |
| 1    | `remote` | 请求来自隧道入口（socket 带有进程内的隧道标记，见 §6.5）                | 必须登录或带 API key                 |
| 2    | `local`  | 来源是回环地址，且不是经可信代理转发的                                  | 全部权限（和现在一样）               |
| 3    | `lan`    | 来源属于 RFC 1918 私网、IPv6 ULA 或链路本地地址，且不是经可信代理转发的 | 不需要登录，权限和现在一样（决策 2） |
| 4    | `remote` | 其他所有来源（经可信反向代理转发的公网请求、IPv6 直连的公网地址）       | 必须登录或带 API key                 |

说明：

- **最关键的一点**：隧道流量是在站点端本机注入 Fastify 的，如果按 socket 地址判断，它看起来就是 `127.0.0.1`，会被当成"本机"而拥有全部权限。所以隧道判定放在第一位，只看进程内的标记，不看任何请求头。
- **`100.64.0.0/10` 算局域网**（第一阶段实现时调整）：设计初稿认为它是 Starlink 运营商侧的 CGNAT 地址、不该算局域网。但发往站点端的请求不会来自运营商侧，实际出现这个范围的几乎都是 Tailscale 一类的 VPN；把它算作公网会让现有的 VPN 用户突然被拒绝。它在公网上不可路由，所以按局域网处理。
- **反向代理**：只有来源在 `TRUSTED_PROXIES` 列表中，才信任它的 `X-Forwarded-For` 和 `X-Forwarded-Proto`（Fastify `trustProxy`）。
- **局域网不登录的前提**：默认安装是 `HOST=localhost`，不监听局域网，所以默认安装从公网可达的唯一入口就是隧道。设置页会提示：开启 `HOST=0.0.0.0` 时，局域网内任何设备都能管理站点端。

### 4.2 路由策略：默认拒绝

每个路由在 `config.access` 中声明访问级别，由一个全局 `preHandler` 统一执行：

| 级别     | `local` 区域 | `lan` 区域 | `remote` 区域                                                               | 举例                                                                                           |
| -------- | ------------ | ---------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `public` | 允许         | 允许       | 允许                                                                        | `/health`、`/api/version`、登录相关接口、静态资源                                              |
| `read`   | 允许         | 允许       | 需要会话，或带 `read` 范围的 API key                                        | 状态、历史、告警、WebSocket                                                                    |
| `admin`  | 允许         | 允许       | 需要会话，或带 `admin` 范围的 API key，**并且 10 分钟内做过 TOTP 二次验证** | 修改配置（告警规则、推送渠道、采集间隔、观测位置、数据保留、探测、设备组、心跳配置）、刷新定位 |
| `local`  | 允许         | 拒绝       | 拒绝                                                                        | 停止服务、应用更新、创建或修改账户、绑定或重置 TOTP、开关远程访问、修改中继配置                |

- **`local` 级别的路由在 `lan` 区域也拒绝**，这是现有 `requireLoopback` 的行为，保持不变。
- **没有声明 `access` 的路由一律按 `local` 处理**，并在启动时打印警告。另外加一个单元测试，遍历 Fastify 的路由表，断言每个 `/api/*` 路由都显式声明了级别。
- **改造现有路由**：`requireLoopback` 改为 `access: 'local'`，`requireAgentToken` 改为 `access: 'read'`。原来不设防的 31 个路由逐个归类：写操作归为 `admin`，读操作归为 `read`。
- **为什么"开关远程访问"和"账户管理"必须是 `local`**：远程登录的人如果能关闭隧道，自己就会被锁在外面；如果能重新绑定 TOTP，那么只要会话被盗，攻击者就能接管账户。

### 4.3 WebSocket

握手时复用同一套判定，`remote` 区域需要会话 cookie 或 `Authorization: Bearer` 二选一。会话失效或 key 被吊销后，服务端在 60 秒内主动断开连接（定时检查已建立的连接）。

## 5. 身份验证

### 5.1 管理员账户与 TOTP 绑定（决策 3）

- **只有一个账户，只能在本机完成设置**：在设置页"远程访问"中设置用户名和密码，然后绑定身份验证器。这些接口都是 `access: 'local'`。
- **开启前置条件**：没有绑定 TOTP 时，"开启远程访问"按钮不可用，隧道也不会建立。
- **密码**：用 Node 内置的 `crypto.scrypt` 存储（N=2^15, r=8, p=1, 16 字节盐），不引入新依赖。最少 10 位。
- **TOTP 参数**：SHA-1、6 位、30 秒周期，这是 Google 身份验证器唯一稳定支持的组合。
  - 密钥是 20 字节随机数，Base32 编码。
  - 生成 `otpauth://totp/DishyWarden:<用户名>?secret=…&issuer=DishyWarden` 并显示二维码。
  - 二维码在前端用 vendored 的二维码库生成（放到 `web/assets/vendor/`，需确认许可证与 LGPL 兼容），密钥不经过任何第三方。
- **确认绑定**：用户必须输入一次当前动态码，验证通过后才保存。
- **恢复码**：同时生成 10 个一次性恢复码，只显示这一次，存储的是它们的 scrypt 哈希。
- **密钥存储**：用 AES-256-GCM 加密后存数据库。加密密钥放在 `~/.config/sl-monitor/secret.key`（权限 0600），**不放在数据库里**。现有的 `agent_token_key` 也一并迁移到这个文件。
- **实现方式**：TOTP 约 40 行，直接用 `crypto.createHmac`。用 RFC 6238 附录 B 的测试向量做单元测试。

### 5.2 登录流程

```
POST /api/auth/login        { username, password }
  → 200 { data: { challenge } }        challenge：5 分钟有效，只能用一次
POST /api/auth/login/totp   { challenge, code }   code 是 6 位动态码或恢复码
  → 200 并设置会话 cookie；登录时已验证过 TOTP，算作一次二次验证
```

两步都失败时，统一返回 `auth.invalidCredentials`，不透露是哪一项错了。

**校验规则**

- **时间窗口**：只接受当前时间步及前后各一步（±30 秒）的动态码。
- **防重放**：记录最近一次成功使用的时间步，相同或更早的时间步一律拒绝。
- **限速**：
  - 按来源 IP（中继通过隧道传过来的真实客户端 IP，见 §6.4）：每分钟 5 次，每小时 20 次。
  - 按账户：连续失败 10 次后锁定 15 分钟，锁定时间之后翻倍，最长 24 小时。
  - 锁定**只对 `remote` 区域生效**，本机和局域网照常可以登录和管理，避免被人从公网把管理员锁在门外。
- **时间不准**：服务器时间偏差超过 ±60 秒时，动态码会失效。云服务器的心跳响应里已经带有 `server_time`，用它检测本机时间偏差，并在设置页显示警告。

### 5.3 会话

- 会话 ID 是 32 字节随机数，放在 cookie `dw_session` 里，属性为 `HttpOnly; Secure; SameSite=Strict; Path=/`。
- 数据库只存会话 ID 的 SHA-256。
- **有效期**：空闲 30 分钟过期，从登录起最长 12 小时。勾选"记住此设备"时，最长 7 天，但空闲 2 天就过期。
- **二次验证**（决策 4）：`remote` 区域执行 `admin` 操作时，如果最近一次 TOTP 验证超过 10 分钟，服务端返回 `auth.stepUpRequired`，前端弹窗要求重新输入动态码（`POST /api/auth/step-up`），验证通过后自动重试原来的请求。
- **CSRF**：`SameSite=Strict`，加上现有的 Origin 检查（中继域名加入允许列表），不再额外加 CSRF token。
- **吊销**：修改密码、重新绑定 TOTP 或点击"登出所有设备"时，清空全部会话和 API key 的二次验证状态。

### 5.4 本地客户端凭据（API key）

TOTP 是给人用的，本地客户端的采集器每秒轮询一次，不可能每次都输入动态码。所以采用**一次人工配对**的方式：

1. 用户在本地客户端点"添加远程站点"，填写站点地址 `https://<别名>.relay.cloud.dishywarden.com`、用户名、密码和当前动态码，并勾选是否"允许修改配置"（默认勾选，决策 4）。
2. 本地客户端在服务端用标准 HTTPS 连接站点端，记录站点端证书的 **SPKI 公钥指纹**。界面上显示这个指纹，用户可以和站点端设置页上显示的指纹核对。
3. 本地客户端代为调用站点端的 `POST /api/remote/pair`，请求体是 `{ username, password, code, clientName, scopes }`。
   - `scopes` 是 `['read']` 或 `['read', 'admin']`。
   - 这个接口执行和登录相同的限速。
   - 返回 `{ keyId, secret, scopes, expiresAt }`。
4. 站点端只保存 secret 的 SHA-256 哈希，以及名称、权限范围、创建时间、最近使用时间、最近使用 IP 和过期时间（默认 1 年，可以设为永不过期）。
5. 本地客户端用自己的 `secret.key` 加密保存 secret，之后每个请求都带上 `Authorization: Bearer dwk_<keyId>_<secret>`。服务端按常量时间比较。
6. 站点端设置页可以列出所有 key、查看最近使用情况并逐个吊销。吊销立即生效。

**API key 的二次验证（决策 4）**：带 `admin` 范围的 key 也不能一直有写权限。

- 本地客户端界面上第一次修改站点端配置时，会弹窗要求输入动态码。
- 本地客户端把动态码转发给站点端的 `POST /api/auth/step-up`（带 Bearer）。验证通过后，这个 key 获得 10 分钟写权限，记录在 `auth_api_key.step_up_at` 中。
- 采集器的只读轮询不受影响。

**兼容旧的 agent token**：`x-agent-token` 继续在 `lan` 区域可用（agent 模式开启时），`remote` 区域不接受。

## 6. 云服务器中继（决策 1、5）

### 6.1 端到端加密的实现

**目标**：浏览器访问时证书有效、不出现警告，同时云服务器看不到明文。

- **每个站点有自己的公共证书**：
  - 站点端为自己的 `<别名>.relay.cloud.dishywarden.com` 申请证书，**私钥只保存在站点端**。CA 先用 Let's Encrypt，备用 ZeroSSL（§6.1.1）。
  - 验证方式统一用 **HTTP-01**：CA 访问 `http://<别名>.relay.cloud.dishywarden.com/.well-known/acme-challenge/<token>`，云服务器把这个请求转进隧道，由站点端返回应答。
  - 为什么不用 TLS-ALPN-01：它不需要动 80 端口，但不能确定 ZeroSSL 是否支持。为了两家 CA 只走一套代码，统一用 HTTP-01。HTTP-01 的应答内容本来就是公开的，经过云服务器不会泄露任何秘密。
  - 云服务器**不需要 Cloudflare API token**，也不参与签发。
- **云服务器按 SNI 透传**：
  - Caddy 加上 caddy-l4 插件，在 443 端口先看 TLS ClientHello 里的 SNI。
  - 匹配 `*.relay.cloud.dishywarden.com` 的连接不解密，加上 PROXY v2 头部（带客户端真实 IP）后转给 relay 容器。
  - 其他连接（`cloud.dishywarden.com`）照常交给 Caddy 的 HTTP 服务。caddy-l4 用 listener wrapper 方式接入，不匹配的连接在进程内直接回到 HTTP 服务，所以现有的心跳、下载、访问日志和真实 IP 都不受影响。
- **ACME 客户端**：站点端使用 `acme-client`（npm，MIT 许可证，支持 HTTP-01 和 EAB），新增一个依赖。
  - 每个站点在每家 CA 各有一个自己的 ACME 账户。
  - 证书到期前 30 天自动续期，**续期时复用同一把私钥**，这样本地客户端固定的公钥指纹不会变，换 CA 也不会变。
  - 申请或续期失败时产生告警。

**云服务器能看到什么**：别名（SNI）、双方 IP、连接时间和字节数。看不到任何请求内容。

**残留风险**：云服务器控制着 DNS 和流量路由，如果它被攻破，攻击者理论上可以自己为某个别名申请证书，冒充站点端（主动中间人攻击）。缓解措施：

1. **本地客户端**：固定站点端的 SPKI 公钥指纹。冒充者没有站点端的私钥，连接会被拒绝。
2. **浏览器**：站点端每天查询证书透明度日志（crt.sh），检查是否有为自己的别名签发、但公钥不是自己的证书，发现时产生 `relay_cert_unexpected` 告警（critical）。
3. 再加上 TOTP 动态码只能用一次、修改配置要二次验证，被冒充时攻击者能利用的窗口也有限。

#### 6.1.1 证书签发：Let's Encrypt 优先，ZeroSSL 自动备用（决策 8）

**为什么需要备用**：Let's Encrypt 对同一个注册域名（`dishywarden.com`，包括 `cloud.dishywarden.com` 自己的证书）每周最多签发 50 张新证书，续期不计入。所以只靠 Let's Encrypt，每周最多新开通约 50 个站点。

**选择 CA 的规则**（站点端 `acme.ts`）：

1. **首次申请**：先向 Let's Encrypt 申请。遇到以下情况时改用 ZeroSSL：
   - 返回 `urn:ietf:params:acme:error:rateLimited`；
   - 连续 3 次失败，而且不是因为验证失败（例如 CA 服务不可用）。
2. **续期**：先找上次签发的那家 CA，失败时换另一家。在 Let's Encrypt 续期不受每周 50 张的限制，所以已经在 Let's Encrypt 的站点会一直留在那里。
3. **验证失败**（CA 访问不到应答，通常是隧道断了）：两家 CA 都会失败，换 CA 没有意义。这时不切换，等隧道恢复后重试，并产生 `relay_cert_error` 告警。
4. **重试节奏**：被限额时，按 CA 返回的 `Retry-After` 等待；其他失败按 1 小时、6 小时、24 小时退避。证书还有 7 天就到期时，每 6 小时重试一次。
5. 当前用的 CA、上次签发时间、下次续期时间都在设置页显示。

**ZeroSSL 的 EAB 凭据**：ZeroSSL 的 ACME 要求外部账户绑定（EAB）。

- 如果让每个站点用用户自己的邮箱去申请 EAB，就要把用户邮箱发给第三方，所以不这样做。
- 改为由**云服务器**持有一个 ZeroSSL 账户的 API key（环境变量 `ZEROSSL_API_KEY`，只在 `node` 容器里），通过 `POST /api/v1/relay/acme-eab` 给站点端下发一次性的 EAB 凭据（`eab_kid` 和 `eab_hmac_key`）。
- 这个接口用 Ed25519 签名认证，**只给已注册的别名下发**，每个别名每天最多 3 次。
- 证书私钥仍然只在站点端。云服务器的 ZeroSSL 账户只能看到这个账户下签发了哪些证书，这些信息本来就会公开在证书透明度日志里。
- **ZeroSSL 的限额**：免费套餐对 ACME 签发的证书数量没有限制。如果以后 ZeroSSL 改变政策，可以在 Let's Encrypt 申请提高限额，或者加入第三家 CA（例如 Google Trust Services，同样需要 EAB，可以复用这套机制）。

**证书透明度检查**：§6.1 第 2 条的检查要覆盖两家 CA 签发的证书（crt.sh 会同时收录）。

### 6.2 DNS（一次性设置）

在 Cloudflare 上添加两条记录，**都必须是灰云（DNS only）**：

```
*.relay.cloud.dishywarden.com   A     <VPS IPv4>
*.relay.cloud.dishywarden.com   AAAA  <VPS IPv6>
```

建议：给 `relay.cloud.dishywarden.com` 加 CAA 记录，只允许这两家 CA 签发：

```
relay.cloud.dishywarden.com   CAA   0 issue "letsencrypt.org"
relay.cloud.dishywarden.com   CAA   0 issue "sectigo.com"     ; ZeroSSL 的证书由 Sectigo 签发
```

### 6.3 中继注册与别名

站点端第一次开启远程访问时：

1. 站点端生成一对 **Ed25519 密钥**（站点身份密钥），私钥保存在 `~/.config/sl-monitor/relay/identity.key`（权限 0600）。
2. 站点端调用 `POST /api/v1/relay/register`，请求体用心跳同款的 RSA-OAEP 加 AES-GCM 信封加密，明文是：

   ```
   { device_code, device_secret, timestamp, identity_pubkey }
   ```

   其中 `device_code` 和 `device_secret` 取任意一个已经在心跳服务注册过的设备组。

3. 云服务器的处理：
   - 解开信封，检查时间偏差和重放（复用 `openEnvelope` 和 `timestampOf` 的逻辑）。
   - 检查这个 `device_code` 在 `devices` 表里**已经绑定了 secret**，并且 `sha256(device_secret)` 与 `secret_hash` 相同（常量时间比较）。
   - 为这个身份公钥分配一个随机别名：16 个小写 base32 字符，例如 `k3v9…`。别名是公开的，不当作秘密使用，但要足够随机，避免被批量扫描。
   - 返回 `{ alias, hostname }`。
4. 同一个身份公钥再次注册时，返回原来的别名。设置页提供"更换别名"，即重新注册并作废旧别名。
5. **限额**：每个 `device_code` 最多绑定 1 个身份；同一个 IP 或 /64 每小时最多注册 5 次。

这样做的好处：`device_secret` 只在注册时经过一次加密信封传给云服务器，之后隧道认证只用 Ed25519 签名，云服务器上没有任何可以冒充站点端的秘密。

### 6.4 隧道协议（站点端 ↔ 云服务器）

- **建立连接**：站点端连接 `wss://cloud.dishywarden.com/api/v1/relay/connect`。这是普通的 HTTPS，由 Caddy 终止，再转给 relay 容器。
- **握手**：
  1. 云服务器先发送 `{ challenge: 32 字节随机数, server_time }`。
  2. 站点端回复 `{ identity_pubkey, sig }`，其中 `sig = Ed25519.sign("dw-relay-v1|" + challenge + "|" + identity_pubkey)`。
  3. 云服务器验证签名，并查出这个公钥对应的别名，然后回复 `{ ok, alias }`。
  - 同一个别名只允许一条隧道。新隧道建立时，旧隧道被关闭。
- **多路复用**：一条 WebSocket 上承载多条逻辑流，帧格式为二进制：

  ```
  | type u8 | stream_id u32 | length u32 | payload |
  type: OPEN / DATA / CLOSE / RESET / WINDOW（流控增量）/ PING / PONG
  ```

  - `OPEN` 的 payload 是 JSON `{ kind, clientIp, clientPort }`：
    - `kind` 是 `tls`（443 端口的 SNI 透传连接）或 `acme-http`（80 端口的 HTTP-01 验证请求）；
    - `clientIp` 和 `clientPort` 由 relay 从 PROXY v2 头部或 `X-Forwarded-For` 中取得。
  - 每条流的初始流控窗口是 256 KiB；每条隧道最多 64 条并发流，超出时返回 `RESET`。

- **断线重连**：指数退避，从 1 秒开始，最长 60 秒，加随机抖动。重连后，旧的流全部作废。
- **保活**：每 25 秒发一次 PING，连续 3 次收不到 PONG 就判定断开。
- **开关**：站点端设置页的"开启远程访问"控制隧道。关闭时立即断开，这个别名随之不可达。只有本机能开关（`access: 'local'`）。

### 6.5 站点端隧道入口

- 新模块 `server/src/relay/`：
  - `identity.ts`：Ed25519 密钥和注册；
  - `tunnel.ts`：连接、握手、重连、帧编解码、流控；
  - `acme.ts`：HTTP-01 申请和续期，Let's Encrypt 优先、ZeroSSL 备用（§6.1.1）；
  - `ingress.ts`：把流接入 Fastify。
- **处理每条流**：流有两种类型，由 `OPEN` 帧的 `kind` 字段指明（§6.4）。
  - **`acme-http`**：CA 发来的 HTTP-01 验证请求（明文 HTTP）。站点端只处理一个请求：如果路径是 `/.well-known/acme-challenge/<token>`，而且这个 token 正在等待验证，就返回对应的应答；否则返回 404。然后关闭这条流。这类流**不进入 Fastify**。
  - **`tls`**：浏览器和本地客户端的连接，按下面的步骤处理：
  1. 包装成一个 `Duplex`。
  2. 交给 `tls.TLSSocket`（服务端模式），使用站点端当前的证书（Let's Encrypt 或 ZeroSSL 签发的）。
  3. 解密后的 socket 带上进程内标记 `socket[RELAY] = { clientIp }`，然后调用 `app.server.emit('connection', tlsSocket)`，让 Fastify 按普通 HTTP 连接处理。
  4. `onRequest` 看到 `RELAY` 标记时，强制 `req.zone = 'remote'`、`req.clientIp = meta.clientIp`、`req.proto = 'https'`。这一步**不依赖任何请求头**。
- **Host 和 Origin 检查**：自己的中继域名只对带 `RELAY` 标记的连接加入允许列表。
- **证书还没签发时**（首次开启、或者正在续期失败）：设置页显示状态，中继地址暂时不可用。

### 6.6 云服务器改动（`../CloudServer`）

- **新容器 `relay`**：Node 22，依赖 `ws`。
  - 和现有的 `node` 容器分开，所以中继出问题不会影响心跳，中继被攻破也碰不到心跳私钥。
  - **注册接口放在现有的 `node` 容器里**：注册时要用心跳私钥解开信封，还要读 `devices.secret_hash`，这两样都只在 `node` 容器里。这样心跳私钥和设备库都不需要挂载到 relay 容器，保持现有的隔离。
  - 两个容器共享 `data/relay/relay.db`（SQLite WAL 模式，同一台主机上多进程读写是安全的）：
    - `node` 容器在注册时写入别名和身份公钥；
    - `relay` 容器读取它们来认证隧道，并写入最近连接时间和流量统计。
  - `relay` 容器只挂载 `data/relay/`，不挂载 `data/state/` 和 `data/keys/`。
  - 在内部网络上监听三个端口（不对外发布）：
    - `:3001`：WebSocket，经 Caddy 转发 `/api/v1/relay/connect`；
    - `:3002`：HTTP，经 Caddy 转发 80 端口上 `*.relay` 域名的 `/.well-known/acme-challenge/*` 请求。relay 按 Host 找到别名，开一条 `acme-http` 流转给站点端；
    - `:4443`：原始 TCP，接收 Caddy layer4 转来的 SNI 透传连接，带 PROXY v2 头部。
  - **ZeroSSL EAB 接口** `POST /api/v1/relay/acme-eab` 放在 `node` 容器里，和注册接口一样，因为 `ZEROSSL_API_KEY` 只放在那里。
- **Caddy**（决策 6：自己构建）：
  - 新建 `Dockerfile.caddy`，用 `xcaddy build --with github.com/mholt/caddy-l4` 构建，固定 Caddy 和 caddy-l4 的版本。`docker-compose.yml` 里 `caddy` 服务从 `image: caddy:2-alpine` 改为 `build`。
  - **443 端口**：在 `servers` 的 `listener_wrappers` 里加上 layer4 规则。SNI 匹配 `*.relay.cloud.dishywarden.com` 时，用 PROXY v2 转给 `relay:4443`；不匹配时交给 `tls` 继续处理，即现有的 HTTP 服务。
  - **80 端口**：新增站点块 `http://*.relay.cloud.dishywarden.com`：
    - `/.well-known/acme-challenge/*` 反向代理到 `relay:3002`；
    - 其他路径重定向到 HTTPS。
    - 这个站点块**不能**让 Caddy 为 `*.relay` 申请证书（用 `http://` 前缀，并设置 `auto_https` 不覆盖这些域名），否则 Caddy 会去抢站点端的证书验证。
  - `/api/v1/relay/connect` 反向代理到 `relay:3001`（WebSocket），不套用 `request_body` 的大小限制。
  - **升级流程**：以后升级 Caddy 时，更新 `Dockerfile.caddy` 里的版本号重新构建，先在测试环境跑一遍 `ops/selftest.sh`（含中继自检）再上线。写进 `ops/RUNBOOK.md`。
- **限额与滥用防护**：
  - 每条隧道最多 64 条并发流。
  - **流量上限（决策 7）**：每个别名每个自然月 20 GB（两个方向合计，环境变量 `RELAY_MONTHLY_GB`，默认 20）。
    - 用到 80% 时，在隧道上给站点端发一条通知帧，站点端产生 `relay_quota_warning` 告警（warning）。
    - 超出后不断开，而是把这个别名限速到 256 kbit/s，直到下个月 1 日（UTC）。这个速度仍然够看实时数据和修改配置，只是加载历史图表会变慢。
    - `acme-http` 流不计入流量，也不受限速影响，避免证书续期失败。
    - 站点端设置页显示本月已用流量（云服务器在隧道上定期推送）。
  - 每个别名、每个客户端 IP 的新连接都限速。
  - 隧道认证连续失败时，按 IP 封禁一段时间（加入现有的 fail2ban 规则）。
  - 只记录元数据（别名、时间、客户端 IP、字节数），**不记录内容**，而且本来也看不到。
- **管理接口**：在现有 `ADMIN_TOKEN` 保护下，增加别名列表、在线状态、流量统计，以及封禁或删除别名。
- **ops 脚本**：`preflight.sh` 检查 relay 容器和 SNI 透传；`selftest.sh` 增加一个端到端的中继自检。

## 7. 数据接入与远程配置（本地客户端）

在现有的 `agent` 接入方式上扩展，不新增第四种连接方式：

- **设备组配置**：`AgentSpec` 增加 `url`（例如 `https://<别名>.relay.cloud.dishywarden.com`）、`apiKey`、`spkiPin` 三项。现有的 `host`、`port`、`token` 保留，用于局域网直连。
- **传输层**：新组件 `grpc/agent-transport.ts`，使用带 `checkServerIdentity` 的 `undici.Agent`。
  - 先做正常的公共 CA 证书校验，再额外比对 SPKI 指纹。
  - 指纹不一致时拒绝连接，产生 `relay_pin_mismatch` 告警（critical），界面上提供"重新信任"（需要人工确认）。
  - `agent-providers.ts` 的各个 provider 只把请求函数换成它。
- **按名称关联远端设备组**：保持现状。配对时会拉取站点端的设备组列表，让用户在下拉框里选。
- **实时数据**：订阅站点端的 WebSocket（带 Bearer），收到 `metric` 推送后直接写入本地。WebSocket 断开时自动退回 HTTP 轮询。这样比每秒轮询省流量得多，也能减少中继的负担。
- **断线补数**：本地客户端记录最后成功的时间戳，重连后调用 `GET /api/history?from=` 补齐中间缺失的数据。
- **远程修改配置（决策 4）**：
  - 本地客户端的设置页增加一个"站点端设置"视图。它复用现有的设置表单组件，读写请求通过 `agent-transport` 发到站点端的同名 `admin` 路由。
  - 站点端返回 `auth.stepUpRequired` 时，弹出动态码输入框，验证通过后重试。
  - 界面上清楚标明当前修改的是哪个站点。
  - `local` 级别的操作在这个视图中不显示。
- **数据过期判断**：第 #7 个 PR 里的 `stale` 判断照样适用。`link_failure` 告警的原因需要区分三种情况：连不上中继、站点端隧道不在线（中继返回 `relay.offline`）、站点端连不上天线。

## 8. 审计与告警

- 新表 `auth_log` 记录：时间、事件类型、所属区域、客户端 IP、User-Agent、主体（用户名或 keyId）、详情。
  - 事件类型包括：登录成功或失败、二次验证、配对、key 吊销、锁定、远程配置修改、隧道连接和断开、证书签发和续期。
  - **远程配置修改要记录改了哪个配置项**，但不记录秘密值（如 SMTP 密码、Webhook 地址中的 token）。
  - 保留 90 天，复用现有的数据清理任务。
- 新增告警类型：

  | 类型                        | 级别     | 含义                                                      |
  | --------------------------- | -------- | --------------------------------------------------------- |
  | `remote_login`              | info     | 公网登录成功                                              |
  | `remote_login_failed_burst` | warning  | 登录失败次数超过阈值                                      |
  | `remote_config_changed`     | info     | 从公网修改了配置                                          |
  | `relay_tunnel_down`         | warning  | 隧道断开超过 5 分钟（只在开启远程访问时检测）             |
  | `relay_cert_error`          | warning  | 证书申请或续期失败（两家 CA 都失败），或者离过期不足 7 天 |
  | `relay_quota_warning`       | warning  | 本月中继流量用到 80%，或者已超出被限速                    |
  | `relay_cert_unexpected`     | critical | 证书透明度日志中出现了不是本站签发的证书                  |
  | `relay_pin_mismatch`        | critical | 本地客户端发现站点端公钥变了                              |

  这些告警走现有的 `alerts/lifecycle.ts` 和推送渠道。按约定，i18n 的 `alm.type.*`、`alm.cause.*`、`alm.solution.*` 都要补齐 7 种语言，然后运行 `gen:alert-texts`。

## 9. 数据库迁移 `018_remote_access.sql`（本仓库）

```sql
CREATE TABLE IF NOT EXISTS auth_user (
  id INTEGER PRIMARY KEY CHECK (id = 1),   -- 只有一个管理员（决策 3）
  username TEXT NOT NULL,
  pw_hash TEXT NOT NULL,                   -- scrypt$N$r$p$salt$hash
  totp_secret_enc TEXT,                    -- AES-GCM，加密密钥在 secret.key
  totp_last_step INTEGER,                  -- 防重放
  failed_count INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_recovery_code (
  id INTEGER PRIMARY KEY,
  code_hash TEXT NOT NULL,
  used_at INTEGER
);
CREATE TABLE IF NOT EXISTS auth_session (
  id_hash TEXT PRIMARY KEY,                -- sha256(会话 ID)
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  step_up_at INTEGER,                      -- 最近一次 TOTP 验证
  ip TEXT, user_agent TEXT, remember INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS auth_api_key (
  key_id TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  scopes TEXT NOT NULL,                    -- JSON 数组：["read"] 或 ["read","admin"]
  step_up_at INTEGER,                      -- 带 admin 范围的 key 的二次验证时间
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  last_used_at INTEGER, last_used_ip TEXT,
  revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS auth_log (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  event TEXT NOT NULL,
  zone TEXT, ip TEXT, user_agent TEXT,
  subject TEXT,                            -- 用户名或 keyId
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_auth_log_ts ON auth_log(ts);
```

- 中继相关的配置（开关、别名、证书状态）放在现有的 `app_config` 键值表里。
- 身份私钥、证书和 ACME 账户密钥都放在 `~/.config/sl-monitor/relay/`（权限 0600），**不放在数据库里**。
- 所有 SQL 都放在 `db/` 的 dao 层。

## 10. API 一览

**站点端（本仓库）**

| 方法和路径                                                  | 访问级别             | 说明                                                |
| ----------------------------------------------------------- | -------------------- | --------------------------------------------------- |
| `GET /api/auth/state`                                       | public               | 是否已绑定账户、当前会话状态、所属区域、服务器时间  |
| `POST /api/auth/login`                                      | public（限速）       | 第一步：验证密码                                    |
| `POST /api/auth/login/totp`                                 | public（限速）       | 第二步：验证动态码或恢复码，然后设置 cookie         |
| `POST /api/auth/step-up`                                    | 需要会话或 admin key | 二次验证，有效 10 分钟                              |
| `POST /api/auth/logout`                                     | 需要会话             | 登出当前会话                                        |
| `GET /api/auth/sessions`、`DELETE /api/auth/sessions/:id`   | admin                | 会话列表，逐个登出                                  |
| `GET /api/auth/log`                                         | admin                | 审计日志                                            |
| `PUT /api/auth/account`                                     | local                | 创建账户或修改密码                                  |
| `POST /api/auth/totp/enroll`、`POST /api/auth/totp/confirm` | local                | 绑定 TOTP，返回 otpauth URI 和恢复码                |
| `POST /api/remote/pair`                                     | public（限速）       | 客户端配对，返回 API key                            |
| `GET /api/remote/keys`、`DELETE /api/remote/keys/:id`       | admin                | 列出和吊销 API key                                  |
| `GET /api/relay/status`                                     | read                 | 隧道状态、别名和地址、证书状态和到期时间、SPKI 指纹 |
| `PUT /api/relay/config`                                     | local                | 开关远程访问、更换别名                              |

**云服务器（写入 `api.yaml` 的 `Relay` 章节）**

| 方法和路径                                                               | 说明                                                                                |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `POST /api/v1/relay/register`                                            | 加密信封；用 `device_code` 和 `device_secret` 证明身份，绑定 Ed25519 公钥，返回别名 |
| `POST /api/v1/relay/acme-eab`                                            | Ed25519 签名请求；下发一次性的 ZeroSSL EAB 凭据，每个别名每天最多 3 次              |
| `DELETE /api/v1/relay/register`                                          | Ed25519 签名请求；注销别名（关闭远程访问并选择"同时注销"时调用）                    |
| `GET wss /api/v1/relay/connect`                                          | 隧道，用 Ed25519 挑战签名认证                                                       |
| `<别名>.relay.cloud.dishywarden.com:443`                                 | SNI 透传，不是 HTTP 接口                                                            |
| `http://<别名>.relay.cloud.dishywarden.com/.well-known/acme-challenge/*` | HTTP-01 验证请求，转进隧道                                                          |
| `GET /api/v1/relay/aliases` 等                                           | 管理接口，需要 `ADMIN_TOKEN`                                                        |

站点端错误码沿用 i18n key 格式：`auth.loginRequired`、`auth.invalidCredentials`、`auth.locked`、`auth.stepUpRequired`、`auth.keyRevoked`、`relay.offline`、`relay.certPending`。

## 11. 前端

- **登录页**：新增 `web/login.html`（和 `offline.html` 一样是独立页面）。主页面任何请求收到 `auth.loginRequired` 时跳转到登录页。登录页两步：先输入用户名和密码，再输入动态码，旁边有"使用恢复码"的入口。
- **二次验证弹窗**：一个全局组件。`API` 辅助函数收到 `auth.stepUpRequired` 时弹出它，验证通过后自动重试原来的请求。
- **设置页"远程访问"**（只在本机访问时可编辑）：
  - 账户和 TOTP 绑定（二维码、确认码、恢复码只显示一次并提供下载）；
  - 远程访问开关、隧道状态、中继地址（可复制，附二维码方便手机打开）、更换别名；
  - 证书状态、到期时间、SPKI 指纹；
  - 已配对的客户端（API key 列表，可吊销）、活跃会话、最近登录和远程修改记录；
  - 提示：开启 `HOST=0.0.0.0` 后，局域网内不需要登录。
- **本地客户端"添加远程站点"**：设备组表单中 agent 方式增加"通过中继配对"：
  - 填写中继地址、用户名、密码和动态码；
  - 确认 SPKI 指纹；
  - 勾选"允许修改配置"；
  - 选择远端设备组。
- **本地客户端"站点端设置"视图**：见 §7。
- 所有新文案补齐 7 种语言；新增的样式类加到 `app.css`，否则 `audit-markup` 会失败。

## 12. 分阶段实施

**第一阶段：访问控制底座**（本仓库，单独上线也能补上现在的漏洞）

1. 区域判定和 `trustProxy`。
2. 路由 `access` 声明，默认拒绝，加上遍历路由表的单元测试。
3. WebSocket 鉴权。
4. `secret.key`，把 agent token 的加密密钥迁移过去。

第一阶段的实现说明（2026-12-18 完成）：

- **访问级别先用三级**：`public`、`agent`、`local`。`agent` 就是原来 agent token 保护的范围，其中包括设备组增删改、通知设置这类写操作，所以叫它 `read` 不准确。第二阶段有了登录后，再把它拆成 `read` 和 `admin`，并逐个重新归类。
- **本机和局域网的权限保持不变**，不扩大：原来仅本机的配置修改（告警规则、采集间隔等）仍然是 `local`。§4.2 表中"局域网可以做 `admin` 操作"留到第二阶段再定。
- **agent 模式开启时，局域网也要带令牌**：这一点和原来一样，只是范围从原来 31 个路由扩大到所有 `agent` 级别的路由，包括看板和 WebSocket。浏览器无法给 WebSocket 加请求头，所以 agent 模式开启时只有本机页面能收到实时推送。
- **公网区域**：agent 模式关闭时一律拒绝（`auth.remoteDenied`）；开启时必须带令牌。
- **可信代理没带 `X-Forwarded-For` 的请求按公网处理**：失败时偏安全。代价是代理在本机时，本机浏览器要改用 `127.0.0.2` 或 `[::1]` 访问。
- 新增 `TRUSTED_NETWORKS`，用来补充算作局域网的地址范围。

**第二阶段：登录**（本仓库）

1. 账户、TOTP、恢复码、会话、二次验证、限速和锁定。
2. 登录页、二次验证弹窗、设置页"远程访问"中的账户部分。
3. 审计日志和 `remote_login` 等告警。

第二阶段的实现说明（2026-12-21 完成）：

- **访问级别改为四级**：`public`、`read`、`admin`、`local`，和 §4.2 一致。原来的 `agent` 路由里，读取归 `read`，写操作归 `admin`；只有 `POST /api/auth/unlock` 和 `POST /api/notifications/template/preview` 两个不改数据的 POST 归 `read`。原来 `local` 的告警规则、采集间隔、观测位置、数据保留、探测、心跳配置、静默和误报标记改为 `admin`，所以**局域网（agent 模式关闭时）现在可以不登录修改这些设置**（决策 2）。仍是 `local` 的：停止服务、应用更新和更新设置、agent 令牌、账户和身份验证器。
- **agent 令牌暂时在公网区域也接受**（agent 模式开启时），权限等同 `read` + `admin`，不要求二次验证。§5.4 写的是"`remote` 区域不接受"，但那是针对隧道流量的；第三阶段加入隧道区域时，隧道流量不接受令牌。
- **公网区域登录必须走 HTTPS**（新增，`auth.httpsRequired`）：经可信代理时看 `X-Forwarded-Proto`。会话 cookie 只在 HTTPS 时加 `Secure`，否则局域网的 HTTP 页面存不下 cookie。
- **登录挑战允许输错 3 次动态码**，之后需要重新输入密码。§5.2 写的是只能用一次，那样输错一次就要重输密码。
- **限速**：按地址的限制对局域网也生效（本机除外）；账户锁定仍只对公网区域生效。在本机重设密码会解除锁定。
- **会话列表和审计日志是 `admin` 级别**：从公网查看需要先做二次验证。
- **新增接口**：`GET /api/auth/account`、`DELETE /api/auth/account`（本机删除账户）、`DELETE /api/auth/sessions`（全部退出）。
- **WebSocket**：握手接受会话 cookie；凭据过期或被吊销后，每 60 秒的检查会以关闭码 4401 断开连接。
- **二维码**：vendored `qrcode-generator` 1.4.4（MIT，`web/assets/vendor/qrcode.js`），在浏览器本地生成。
- **迁移 `018_remote_access.sql`** 一次建好全部表，`auth_api_key` 留给第四阶段使用。`auth_user` 比 §9 多一列 `lock_count`，用于锁定时长翻倍。
- **未做**：§5.2 的服务器时间偏差检测（用心跳响应的 `server_time`）留到后续。

**第三阶段：中继**（两个代码库，可以和第二阶段并行开发，但必须在第二阶段之后上线）

1. 云服务器：
   - DNS 泛域名记录；
   - 自己构建带 caddy-l4 的 Caddy 镜像，加上 SNI 透传；
   - `relay` 容器；
   - 注册接口和 ZeroSSL EAB 接口（都放在 `node` 容器里），申请 ZeroSSL 账户的 API key；
   - 80 端口的 HTTP-01 转发；
   - 流量统计和每月 20 GB 限速；
   - 限额、管理接口、ops 脚本；
   - `api.yaml` 的 `Relay` 章节。
2. 站点端：
   - `server/src/relay/`（身份、注册、隧道、ACME 双 CA、入口）；
   - 开关和状态页；
   - `relay_*` 告警；
   - 证书透明度日志检查。

第三阶段拆成 3a 和 3b 两个 PR。**3a 的实现说明（2026-12-21 完成）**：

- **范围**：注册、隧道协议、relay 容器、Caddy SNI 透传、站点端 TLS 入口、开关和状态页。**留给 3b**：ACME（Let's Encrypt + ZeroSSL 备用、EAB 接口）、证书透明度检查、`relay_*` 告警、每月流量配额和限速、管理接口、`preflight.sh` 检查、`api.yaml` 的 `Relay` 章节。3a 里证书由 `~/.config/sl-monitor/relay/cert.pem` + `tls.key` 提供（文件变化时自动重新加载），没有证书时访客的连接直接关闭，状态页显示"还没有证书"。
- **注册不再要求设备已经注册过心跳**（改动 §6.3）：心跳库里这个 `device_code` 绑定了 secret 时必须一致；否则用中继库自己的 `secret_hash`（首次注册即绑定，先到先得，和心跳一样）。这样没开云端监测的站点也能用中继。注册请求另外带 `sig`（Ed25519 签 `dw-relay-register-v1|device_code|timestamp|pubkey`），证明持有身份私钥，不能把别人的公钥挂到自己名下。同一 `device_code` 换了新公钥（重装）时保留别名。`timestamp` 必填。
- **握手消息带 `type` 字段**：`challenge` / `auth` / `ready` / `error`（`unknown_identity` 时站点端清掉保存的注册并重新注册）。登录后文本帧留给 3b 的通知（流量用量）。
- **流 ID** 由 relay 分配（奇数递增），站点端从不主动开流。`CLOSE` 是半关闭，两边都发过才算结束。DATA 每帧最多 16 KiB。
- **TLS 入口**：解密后的 socket 带进程内标记（`Symbol.for('dishywarden.relay')`），`remoteAddress` 换成 PROXY 头部里的访客 IP（只用于日志和限速）。访问控制看到标记时：区域强制为 `remote`、删除所有转发头（`X-Forwarded-*`、`Forwarded`）、Host 必须正好是中继域名；直接连接用中继域名作 Host 会被拒绝。WebSocket 握手同样处理。只接受 SNI 等于中继域名的 TLS。
- **relay 容器的 4443 端口**默认要求 PROXY 头部（v2；也接受 v1，方便测试），解析 ClientHello（可跨多个 TLS 记录）取 SNI。访客限速：每别名每 IP 每分钟 600 条新连接；隧道连接每 IP 每分钟 30 次；认证失败 10 次（10 分钟内）封禁该 IP 15 分钟。流量按月写入 `relay_usage`（只统计，配额在 3b）。
- **Caddy**：`caddy:2.11.9` + `caddy-l4 v0.1.3`（`Dockerfile.caddy`）。⚠️ builder 镜像自带 `CADDY_VERSION` 环境变量，会盖过同名的构建参数，所以参数叫 `CADDY_TAG`。`docker-compose.yml` 里 `node` 和 `relay` 共用镜像 `slcloud-node:local`。
- **验证**：站点端单元测试 13 个（帧、隧道、TLS 入口、区域和 Host、流控 1.5 MB、HTTP-01、重连、未知身份）；云端 `ops/relay-selftest.mjs` 28 项（已加入 `ops/selftest.sh`）；Docker 端到端 14 项：真实 Caddy（caddy-l4，内部 CA）→ relay 容器 → 隧道 → 站点。访客看到的是站点自己的证书（Caddy 没有解密），Caddy 访问日志里没有中继域名的记录；通过中继登录（密码 + TOTP）、读取、WebSocket 都正常，从中继关闭中继被拒绝（`local`）；云服务器自己的 HTTPS 站点和 80 → 443 跳转不受影响。

**3b 的实现说明（2026-12-21 完成）**：

- **ACME 客户端不用 `acme-client`**（改动 §6.1）：`acme-client` 5.4.0 会带进 axios、node-forge、@peculiar/x509，而且不把 CA 的问题类型和 `Retry-After` 交给调用方，§6.1.1 的规则又要用到这两样。所以在 `relay/acme-protocol.ts` 用 `node:crypto` 写了一个只做这件事的 RFC 8555 客户端：ES256 账户密钥、EAB（HS256）、HTTP-01、手写 DER 的 CSR（EC 和 RSA）、过期 nonce 重试。没有新增依赖。
- **选 CA 的规则**都在 `relay/acme.ts`，和 §6.1.1 一致。补充两点：
  - 被限额的 CA 记下 `blockedUntil`（至少 1 小时，或者按 `Retry-After`），到期前排到后面；
  - 验证失败或者两家都失败才告警（`relay_cert_error`）；只试了 Let's Encrypt 的前两次失败只退避，不告警。
- **申请时机**：隧道在线时才申请，因为 CA 要经隧道访问应答。时机有四个：每 5 分钟检查一次；隧道上线时；更换别名后（清掉旧名字的退避）；本机点"立即申请证书"（`POST /api/relay/cert`，`local`）。
- **证书文件**：`cert.pem` 写新文件后改名替换，`tls.key` 不存在时生成 P-256。账户密钥是 `acme-letsencrypt.key` 和 `acme-zerossl.key`。账户 URL 和状态存在 `app_config.relay_acme`。
- **EAB 接口**的请求体和注册接口一样用信封加密，所以也有防重放。签名内容是 `dw-relay-eab-v1|timestamp|pubkey`。
- **证书透明度**：除了自己的域名，还查 `*.relay.<域名>` 的泛域名证书。本站从不申请泛域名证书，所以查到的都不是本站的，也会告警。`relay_cert_unexpected` 是一次性事件（pointInTime），每张证书只告警一次，因为这种情况不会自己消失。开机 5 分钟后第一次检查，之后每天一次，失败后 1 小时重试。
- **流量配额**：
  - relay 每次连上、每 5 分钟、跨过 80% 和 100% 时，在隧道上推送 `{type:'usage', month, used, limit, throttled}`。
  - 限速同时作用在两个方向，共用一个令牌桶：访客 → 站点方向暂停读取访客数据；站点 → 访客方向按节奏写给访客，写完才把窗口还给站点。只延迟窗口不够：站点手里最多还有 256 KiB 窗口，端到端测试里第一版就没限住。
  - GB 按 10^9 字节计。
- **管理接口**放在 `node` 容器（和 `ADMIN_TOKEN` 的设备管理接口在一起），直接改 `relay.db`。relay 每 15 秒检查一次在线隧道的别名，被禁用或删除的就断开。删除后站点会自动重新注册，拿到新别名；要让站点进不来，用禁用。`relay_sites` 新增 `online` 列：旧库自动补上，relay 启动时全部清零。
- **fail2ban**：没有新增规则。relay 进程自己按 IP 封禁（认证失败 10 次封 15 分钟），和现有 API 限流的做法一样（`ops/fail2ban-jail.local` 的说明）。
- **未做**：`relay_pin_mismatch` 留到第四阶段（本地客户端）。服务器时间偏差检测仍未做。
- **验证**：
  - 站点端单元测试新增 20 个：CSR；ACME 协议对一个假 CA；选 CA 和退避的 8 种情况；证书透明度 3 个；流量通知。
  - 云端自检从 28 项增加到 54 项。
  - Docker 端到端 18 项：限额的假 Let's Encrypt，加上带 EAB 的 Pebble 当 ZeroSSL，证书经隧道签发，访客用 Pebble 根证书校验通过；超出配额后被限速；换地址后用同一家 CA、同一把私钥。

**第四阶段：本地客户端接入和远程配置**（本仓库）

1. 配对接口、API key（`read` 和 `admin` 两种范围）、key 的二次验证。
2. `agent-transport.ts`（SPKI 固定），WebSocket 订阅，断线补数。
3. "站点端设置"视图和 `remote_config_changed` 告警。

第四阶段拆成 4a 和 4b 两个 PR：4a 是上面的第 1、2 项，加上站点端的已配对客户端列表、配对界面和 `relay_pin_mismatch` 告警；4b 是第 3 项。**4a 的实现说明（2026-12-22 完成）**：

- **配对接口**（`POST /api/remote/pair`，`public`）：
  - 请求体是 `{ username, password, code, clientName, scopes }`。返回 `{ keyId, token, scopes, expiresAt }`，其中 `token` 就是完整的 `dwk_<keyId>_<secret>`。
  - keyId 是 16 位十六进制，secret 是 32 字节的 base64url（43 个字符），数据库只存 secret 的 SHA-256。默认 1 年过期，`noExpiry` 时不过期。
  - 和登录共用同一套限速和锁定，必须走 HTTPS。
  - 只接受身份验证器的动态码，不接受恢复码：恢复码是给人丢了手机时登录用的，不该用来发长期凭据。
  - 配对本身算一次二次验证：带 `admin` 的 key 配好后 10 分钟内可以直接写。
  - 审计事件是 `paired`（subject 是 keyId）。从外面配对时和远程登录一样告警（`remote_login`，带客户端名称）。
- **key 的范围**（`access.ts`）：带 Bearer 的请求只看 key，不看会话。
  - key 无效、过期或已吊销时返回 401 `auth.keyRevoked`。
  - 范围不够时返回 403 `auth.keyScope`。局域网也一样：带 key 的请求不因为来自局域网就多得权限。
  - 远程区域的 `admin` 请求还要求 10 分钟内做过二次验证（`POST /api/auth/step-up` 带 Bearer）。
  - 改密码时清掉所有 key 的二次验证。删除账户时吊销所有 key：没有账户时 key 也一律无效。
- **站点端的 key 管理**：
  - `GET /api/remote/keys` 和 `DELETE /api/remote/keys/:id` 是 `admin` 级别。审计事件是 `key_revoked`。
  - 新增 `POST /api/remote/unpair`（`read`）：客户端用它吊销自己的 key。客户端删除设备组或重新配对时会调用它，尽力而为，失败时在日志里提示去站点端吊销。
  - 吊销立即生效；已经建立的 WebSocket 在每 60 秒的凭据检查时断开。
- **agent 令牌不再从中继接受**（改动第二阶段的说明）：隧道连接上的 `x-agent-token` 请求头会被删掉，WebSocket 握手也一样。经中继只能用 key 或者登录会话。局域网直连照旧。
- **传输层用 `node:https`，不用 `undici.Agent`**（改动 §7）：undici 不是本包的依赖。
  - `https.Agent` 的 `checkServerIdentity` 先做正常的主机名校验，再比对 SPKI 指纹。指纹是证书 SPKI DER 的 SHA-256 base64，和站点端 `relay.cert.spkiSha256` 相同；站点端的中继卡片上会显示它，用于配对时核对。
  - 不复用连接（`keepAlive: false`），也不复用 TLS 会话，所以每次请求都重新检查证书。站点换了私钥后，下一次请求就能发现。
  - WebSocket 用同样的检查（自定义 `createConnection`）。
- **配对流程**都在本地客户端的服务端完成，浏览器从来拿不到 key：
  - `POST /api/agent/remote/probe` 连接站点，返回证书信息和指纹，以及站点的版本和是否已有账户。
  - 用户核对指纹后，`POST /api/agent/remote/pair` 带上指纹（这时已经固定，指纹不对时不会发送密码）转发配对请求，再用新 key 拉取站点的设备组列表。
  - key 暂存在内存里 15 分钟，只把 `pairingId` 交给页面。保存设备组时用 `agentPairing` 取出 key，用 `secret.key` 加密后存进设备组。没有保存的配对到期后自动吊销。
  - 设备组新增字段 `agentUrl`、`agentKey`（加密）、`agentKeyId`、`agentKeyScopes`、`agentPin`。这些字段只能通过配对写入，请求体里直接带的会被忽略。
- **远端设备组必须已经在站点上激活**（改动现状）：局域网直连时，客户端会替站点激活同名设备组；经中继时这需要 `admin` 加二次验证，采集器做不到，所以只检查它是否激活，没有激活就报错。每个请求都带 `x-device-id`，局域网直连也改为带它。
- **`relay_pin_mismatch`**（critical，按设备组）：指纹不一致时拒绝连接并告警，只在设备组激活时告警。设备组列表显示"证书公钥已变化"和"核对并重新信任"按钮，对应 `POST /api/devices/:id/agent-pin`（`admin`）。这个接口会重新连接站点，要求提交的指纹就是刚刚看到的那个（否则 `pair.pinNotSeen`），然后更新并解除告警。
- **实时数据**（`grpc/agent-live.ts`）：
  - 经中继的设备组订阅站点的 `/ws`（Bearer），只取 `groupId` 等于远端设备组的 `metric` 推送。
  - 采集器取状态时，3 秒以内的推送直接代替 HTTP 轮询；断开时退回轮询。重连退避从 2 秒到 60 秒。
  - 采集器停止时关闭连接，空闲 2 分钟的连接也会关闭。
  - 设备组列表显示推送是否连上（`agentLive`）。
- **断线补数**：距上一条本地记录超过 10 秒时，用 `GET /api/history` 补齐，最多补 24 小时，每页 2000 条。
- **区分故障原因**（改动 §7 的最后一条）：中继不解密 TLS，站点不在线时没法回 HTTP 错误，只能直接断开连接。所以连接测试的分类改为看错误本身：
  - 证书校验失败 → `agent_cert_untrusted`；
  - 指纹不一致 → `agent_pin_mismatch`；
  - key 被吊销 → `agent_key_revoked`；
  - TLS 握手时连接被重置 → `relay_site_offline`；
  - 连不上中继 → 现有的网络类分类。
- **验证**：
  - 单元测试新增 10 个：配对和 key 的范围、二次验证、吊销/过期/删除账户、配对限速；固定指纹的传输层、不受信任的 CA、地址规范化；配对接口（错误动态码，指纹不对时不发送密码，伪造的中继字段被忽略，key 加密保存，配对只能用一次）；带 key 取数据、补数、推送代替轮询；指纹变化告警和重新信任；删除时吊销。
  - Docker 端到端 20 项：真实的 Caddy（caddy-l4）→ relay → 隧道 → 站点，证书由 Pebble 经 ACME 签发，另一台 DishyWarden 作为客户端。覆盖：核对指纹后配对，读到数据，WebSocket 推送连上；站点中继关闭 25 秒后，补回 21 条数据；agent 令牌经中继被拒绝；站点换私钥后，客户端拒绝连接并告警，重新信任后恢复；在站点吊销后，推送连接在 55 秒内断开，连接测试报告 `agent_key_revoked`；只读重新配对；删除设备组后，站点上的 key 被吊销；客户端日志里没有 key 和密码。

**4b 的实现说明（2026-12-22 完成）**：

- **"站点端设置"视图**放在本地客户端的设置页里：顶部新增"设置对象"下拉框，列出本机和所有经云中继配对的设备组。
  - 选中站点后，页面复用原来的表单，只是这些表单的请求改发到 `/api/agent/remote/<设备组 id>/site/<原路径>`。本地客户端带上配对的 key，经固定指纹的连接转发给站点，站点的回复原样返回。
  - 页面顶部的横幅写明正在修改哪个站点，以及站点的动态码验证有效到什么时候。只读配对显示"只能查看"。连不上站点时，横幅显示原因和"重试"按钮，表单不显示，以免把本机的值误当成站点的值。
  - 离开设置页后自动回到本机。
- **可以转发的路由**是一个固定的白名单，前端和服务端各有一份：`web/assets/js/core/api.js` 的 `SITE_ROUTES` 和 `server/src/api/site-routes.ts` 的 `SITE_ROUTES`。一个单元测试保证这两份一致。
  - 白名单包括：告警规则、探测、推送通知（含测试推送和模板预览）、云端监测、数据保留，以及 `GET /api/auth/state` 和 `POST /api/auth/step-up`。后两个只有页面明确指定时才转发，不会自动改写，以免本机的登录状态被站点的覆盖。
  - **不包括**（改动 §7 的"复用现有的设置表单"）：
    - 设备组：改错了会切断客户端自己的连接；
    - 观测位置：它是本机的，看板也在用；
    - 告警静默和误报标记：在告警中心页面，不在设置页；
    - 所有 `local` 级别的操作，以及账户、会话和 key 管理。
  - 白名单以外的请求一律返回 403 `site.notAllowed`，不会发给站点。
- **二次验证用站点的动态码**：站点返回 `auth.stepUpRequired` 时，转发路由把它改名为 `site.stepUpRequired`。页面因此知道要的是站点的动态码，而不是本机的（本机也可能被远程访问，需要自己的二次验证）。
  - 弹出的动态码输入框写明是哪个站点的。输入的动态码发往站点的 `POST /api/auth/step-up`，验证通过后自动重试原来的请求。
  - 配对本身算一次二次验证，所以配对后 10 分钟内的修改不需要再输入。
  - 只读配对的修改由站点拒绝（`auth.keyScope`）。
- **`remote_config_changed`**（站点端，`auth/config-audit.ts`）：
  - 记录条件：来自 `remote` 区域、`admin` 级别、非 GET、并且成功（HTTP 状态码 < 400，回复里没有 `error`）的请求。登录会话和配对客户端的 key 都算。
  - 写入审计日志的事件是 `config_changed`，详情包括：路由（如 `PUT /api/config/alert-rules`）、请求体的**顶层字段名**（不记值，所以 SMTP 密码、webhook 地址都不会进日志）、`:id` 参数，以及客户端名称。设置页的登录记录里显示为"远程修改设置：告警规则（客户端名称）"。
  - 告警（info，一次性事件）在同一个人或同一个客户端 10 分钟内只发一次，因为保存一个设置页签会发出好几个请求。
  - 不算修改的请求：测试推送、立即运行探测、云端监测的测试和健康检查、设备组连接测试、刷新位置。登录、key 和会话有各自的审计事件，也不重复记录。
- **验证**：
  - 单元测试新增 4 个：
    - 前后端白名单一致；
    - 白名单的允许和拒绝情况（方法不对、`..`、多一级路径）；
    - 经假站点转发：带 key、带查询参数、站点的错误原样返回、二次验证改名、不在白名单的请求不发给站点、未配对的设备组返回 404；
    - 审计和告警：只记字段名不记值；被路由拒绝、测试推送、只读请求、来自局域网和本机的请求都不记录；10 分钟内只告警一次。
  - Docker 端到端从 20 项增加到 29 项：
    - 经真实中继读到站点的告警规则；
    - 配对后直接修改成功，站点上确认已改；
    - 把二次验证改成 11 分钟前后，站点要求输入动态码；错误的动态码被拒绝，正确的通过后修改成功；
    - 白名单以外的路由被拒绝；
    - 站点审计日志里有 2 条 `config_changed`（只有字段名和客户端名），`remote_config_changed` 只告警一次；
    - 只读重新配对后，能查看但修改被拒绝。
  - 截图检查了中、英、德三种语言：设置对象下拉框、横幅、只读和连不上站点时的横幅、站点的动态码输入框（保存时弹出，验证后自动重试，确认发到了站点）、隐藏的本机专用设置，以及离开设置页后回到本机。

**建议的上线顺序**：先在云服务器上部署 caddy-l4 镜像，验证现有的心跳、下载和访问日志都不受影响，并且至少运行一周，再开放中继注册。

## 13. 测试计划

- **单元测试（本仓库）**：
  - TOTP 用 RFC 6238 测试向量，覆盖 ±1 时间窗口和重放拒绝；
  - scrypt 的格式和兼容性；
  - 会话的空闲过期和绝对过期；
  - 限速和锁定（使用假时钟），以及"锁定只对 `remote` 区域生效"；
  - 区域判定：带隧道标记的连接即使来自 `127.0.0.1` 也判为 `remote`；伪造 `X-Forwarded-For` 无效；`100.64/10` 不算局域网；
  - 路由表中每个路由都声明了 `access`；
  - API key 的吊销、过期和二次验证；
  - 隧道帧编解码和流控；
  - Ed25519 握手；
  - SPKI 指纹比对。
- **集成测试（本仓库，Fastify `inject` 加一个内存中的假隧道）**：
  - 经隧道未登录访问每个 `read`、`admin`、`local` 路由，分别得到 401、401、403；
  - 从局域网访问 `read` 和 `admin` 路由不需要登录；访问 `local` 路由返回 403；
  - 完整登录流程，以及二次验证后自动重试；
  - WebSocket 经隧道无凭据时握手失败；
  - 配对后用 Bearer 拉取数据；用带 `admin` 范围的 key 修改配置时，先要求二次验证。
- **云服务器自检（`../CloudServer/ops`）**：
  - 注册：没有绑定 secret 的设备被拒绝；secret 错误时返回 401；重放的信封返回 409；
  - 隧道：签名错误时被拒绝；同一别名的第二条隧道会替换第一条；
  - SNI 透传：relay 收到的是密文，PROXY v2 头部里的客户端 IP 正确；
  - 回归：`cloud.dishywarden.com` 的心跳、下载和访问日志里的真实 IP 都不受影响。
- **端到端测试（Docker）**：
  - 云服务器使用两个 Pebble（Let's Encrypt 官方的 ACME 测试服务器）实例分别代替 Let's Encrypt 和 ZeroSSL，其中第二个开启 EAB；再加 relay 和 caddy-l4；
  - **CA 切换**：让第一个 Pebble 返回 `rateLimited`，确认站点端改用第二个并拿到证书，SPKI 指纹不变；续期时仍找第二个；
  - **流量上限**：把 `RELAY_MONTHLY_GB` 设得很小，确认到 80% 时告警、超出后限速但不断开、证书验证请求不受影响；
  - 一个站点端，接 mock dish（复用 `scripts/screenshots` 里的 dishy-emu）；
  - 一个本地客户端；
  - 验证：证书签发；浏览器经中继登录；在 relay 上抓包确认看不到明文；配对；数据接入；远程修改配置；吊销 key 后 60 秒内断开；更换站点端私钥后本地客户端拒绝连接；关闭远程访问后中继立即不可达。
- **安全检查清单**：
  - 日志里不出现密码、动态码、cookie、API key、`device_secret` 或私钥；
  - 错误信息不暴露账户是否存在；
  - 远程不能执行 `local` 级别的操作；
  - 隧道流量不可能落到 `local` 或 `lan` 区域；
  - `*.relay` DNS 记录是灰云。

## 14. 待确认的问题

目前没有。上线前需要准备：

1. 在 Cloudflare 上添加 `*.relay.cloud.dishywarden.com` 的 A 和 AAAA 记录（灰云），以及 CAA 记录（§6.2）。
2. 注册一个 ZeroSSL 账户，把 API key 配置到云服务器的 `ZEROSSL_API_KEY`。
3. 确认 VPS 的带宽和流量套餐能承受预期的站点数量乘以每月 20 GB（实际用量通常远低于上限）。
