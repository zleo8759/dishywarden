# 项目状态（v0.7.0）

> 更新日期：2026-11-25。功能清单与待办事项见 [README.md](./README.md#当前状态v060)。

## 最近完成

### 依赖漏洞修复（2026-12-02，`npm audit` 0 条）

修复前 `npm audit` 报 6 条（1 严重、5 高危），其中进入发布包的只有 `ws` 一条：

| 包 | 漏洞 | 来源 | 是否随产品发布 | 处理 |
| --- | --- | --- | --- | --- |
| `ws` 8.21.3 | 高危：自动回复 pong 无上限，可耗尽内存（GHSA-37g9-w4hg-h9qr） | 运行时依赖，`/ws` 实时推送 | 是 | 升到 8.23.1；两个 `package.json` 最低版本改为 `^8.23.1` |
| `cross-spawn` 7.0.6 | 严重：Windows 上调用批处理文件时可命令注入（GHSA-ghv9-86vm-4v8m） | eslint、混淆工具 | 否（开发用） | 升到 7.1.2 |
| `zod` 4.1.11 | 高危：校验超大集合时耗尽内存（GHSA-mrhx-c7xc-m3w5） | `javascript-obfuscator` → `@vercel/blob` → `@vercel/cli-config`（锁死 4.1.11） | 否（打包用） | 根 `package.json` 加 `overrides: { zod: ^4.6.7 }` |

- `javascript-obfuscator` 试过升到 5.11.0，会新引入 3 条 minimatch 高危漏洞，所以保持 5.7.0。
- 验证：`npm audit` 和 `npm audit --omit=dev` 都是 0；lint、类型检查、构建、259 项测试通过；混淆工具和 ws 收发实测正常。需要重新打包、发布后用户才能拿到修复。

### 处理 npm 安全扫描提示：`clearServiceState` 可删除任意文件

- **提示内容**：npm 扫描（2026-12-01）认为 `clearServiceState(instance, file)` 删除调用方给定路径的文件，调用方能同时控制两个参数时存在任意文件删除风险（中等）。
- **实际情况**：唯一调用方是 `POST /api/service/stop`（仅本机），只传环境变量里的实例 ID，路径用默认的 `service.json`，原先就不能被利用；`file` 参数只给测试用。
- **修改**（`server/src/lifecycle.ts`）：去掉 `file` 参数，函数只能删除固定的 `~/.config/sl-monitor/service.json`；“记录是否属于本实例”拆成纯函数 `isOwnServiceRecord`（`instance` 必须是非空字符串且完全相等），测试改为测这个纯函数，不再读写文件。
- **验证**：类型检查、构建、259 项测试通过。需要发布新版本后扫描结果才会更新。

### Windows exe：启动时不再“没反应”

- **现象**：exe 第一次打开时没有任何提示，也没打开浏览器。
- **原因**：启动器是无窗口程序，要等服务就绪（最长 60 秒）后才打开浏览器，等待期间什么都不显示；首次运行时 Defender 会扫描刚解压的 `node.exe` 和原生模块，等待时间更长。用户再次双击会起多个启动过程抢同一端口；打开浏览器失败时启动器直接崩溃，也没有提示。
- **修改**（`scripts/exe/launcher.cs`）：
  - 启动期间显示“正在启动”小窗口（带滚动进度条），浏览器打开或报错时关闭。系统界面语言为中文时显示中文，否则显示英文；报错弹窗同样双语。
  - 同一时间只允许一个启动器（命名互斥量 `Local\DishyWarden.Launcher`），后打开的等前一个完成后直接打开页面。
  - 打开浏览器失败时弹窗给出页面地址。
  - `scripts/pack-exe.mjs` 编译时加引用 `System.Drawing.dll`（窗口图标）。
- **验证**：用 Mono `mcs -langversion:5` 编译通过。**尚未在 Windows 上实测**，需要在 Windows 上重新运行 `node scripts/pack-exe.mjs` 打包后确认。

### Linux 便携版（离线安装包）

- 新增 `npm run pack:linux`（`scripts/pack-linux.mjs`）：输出 `dist-pack/sl-monitor-<版本>-linux-{x64,arm64}.tar.gz`，自带官方 Node 与 better-sqlite3，目标机无需 Node / npm、不联网。布局与 macOS 便携版相同（`SL-Monitor.sh` + `runtime/` + `platform/` + `app/`）。环境变量 `SL_LINUX_ARCH`、`SL_NODE_VERSION`、`SL_LINUX_SMOKE`。
- 新增平台模块 `scripts/platform/linux.mjs`：登录自启用 systemd 用户单元 `~/.config/systemd/user/sl-monitor.service`（`WantedBy=default.target`，无需 root；不登录也随开机启动需 `loginctl enable-linger`）。`autostart.mjs` 提示改为 Windows / macOS / Linux。
- 要求 glibc ≥ 2.29（better-sqlite3 预编译文件的要求）：Debian 11+、Ubuntu 20.04+、RHEL/Rocky 9+，不支持 Alpine。
- `PLATFORMS`（npm 平台包列表）未加 Linux，npm 发布不受影响；源码里的 `linux.mjs` 让源码检出也能用自启。
- 测试：`test-platform` / `test-autostart` 中“没有平台包”的例子从 linux 改为 freebsd，新增 Linux 自启生命周期测试；Debian 12 容器断网实测：启动、`/api/version`、status、stop 正常。
- 云端下载页与一键安装脚本见 CloudServer README「客户端离线安装包下载」。


### 云端推送默认关闭

- “云端推送”卡片标题右侧的开关（`heartbeat_notify.offline`）改为**默认关闭**：没有保存过这个值时视为关闭，只有明确保存为 `true` 才开启（`payload.ts` 的 `getHeartbeatNotify`、`PUT /api/config/heartbeat`、页面 `_applyHeartbeat` 和表单默认值一并修改）。
- 关闭时注册不带邮箱 / Webhook，云端不发通知，只记录存活；云端注册本身照旧常开。
- 升级影响：从没保存过这个开关的安装，升级后变为关闭；之前在设置页保存过（值已存为 `true`）的保持开启。
- 验证：`npm run check` 通过（258 项测试）。

### 邮件渠道新增“云端发送”：云端推送不需要 SMTP

- **发送方式**：邮件渠道新增“发送方式”下拉：本机 SMTP（默认）/ 云端发送。存为 `EmailChannel.delivery`，只有 `'cloud'` 时才写入；旧渠道没有这个字段，视为 SMTP，行为不变。
- **云端发送**：只需填收件人，不要 SMTP 服务器、端口、账号、密码、发件人（`validateNotifyConfig` 跳过这些检查，收件人仍必填且要合法）。邮件由云端服务器发出，只有“心跳中断”通知；云端没有代发接口，所以本机告警（含测试推送和离线补发队列）一律跳过这种渠道（`push.ts` 的 `isCloudEmail` 过滤）。从云端切回 SMTP 时，之前保存的 SMTP 密码仍保留。
- **云端联系人**：`contactsFromPush` 优先用第一个已启用的“云端发送”邮件渠道的第一个收件人，没有时才用第一个已启用邮件渠道（页面 `_hbContacts` 同步）。
- **设置页**：云端发送的渠道只显示收件人，并说明由云端发送、只在心跳中断时通知；隐藏测试按钮和“最低级别”。标签显示“云端邮件”；新增按钮和标签“SMTP 邮件”改为“邮件”。
- **文案**：新增 `notify_type_email_cloud`、`notify_delivery`、`notify_delivery_smtp`、`notify_delivery_cloud`、`notify_delivery_smtp_hint`、`notify_delivery_cloud_hint`、`notify_to_cloud_hint`，改写 `notify_type_email`（7 种语言）。
- **修复：升级后新文案显示成键名**（如 `notify_delivery`）。原因是 `index.html` 每次重新验证，JS/CSS 却缓存 60 秒且地址不带版本号，浏览器会把新页面和旧的 `i18n.js` 拼在一起。`server/src/static.ts` 改为所有文件 `Cache-Control: no-cache` 并带 `Last-Modified`，文件没变时回 304（新增测试）。
- **验证**：`npm run check` 通过（258 项测试，新增 5 项：云端渠道只填收件人可保存、收件人仍必填、SMTP 渠道仍要服务器、云端渠道优先作为联系人）。用编译产物实测：只有云端渠道时，正式告警和测试推送都不发送。设置页未在浏览器里查看。

### 云端注册常开；云端推送选项并入告警推送

- **通知语言随注册上报**：页面加载和切换语言时调用新接口 `PUT /api/config/ui-lang`（仅本机，局域网浏览器的 403 忽略），存为 `app_config.ui_lang`；变了立即重新注册。注册体新增 `lang`（`heartbeat/payload.ts` 的 `cloudLang()`）：浏览器选择的语言，没有时用告警推送语言。云端按它发单语邮件 / Webhook（7 种语言），旧客户端不带则中英双语。
- **云端邮件格式**（`/opt/sl/CloudServer/server/heartbeat.js` 的 `describe`）：HTML + 纯文本两份；顶部按状态着色（离线红 / 恢复绿），一句话说明（离线多久、判定阈值 / 本次离线时长），表格列设备 ID、状态、最后心跳或恢复时间、判定离线时间、上报间隔、IP；离线邮件附排查建议；页脚说明为什么收到、在哪关闭（路径与界面文字一致）。时间统一显示 UTC。Webhook 载荷新增 `lang`、`downtime_s`。

- **云端服务同步**（`/opt/sl/CloudServer`，独立目录）：不再发 fault / fault_cleared 通知，`notify_on_fault` 一律存 false，心跳 `status` 忽略（旧客户端带了不报错）；不保存经纬度，管理接口不返回；库版本 v3 启动时清空旧坐标、把 fault 状态归为 online。`docs/superpowers/api.yaml` 相应标注 `latitude` / `longitude` / `notify_on_fault` / `status` 为已废弃，补上 `heartbeat_interval`。云端自检 122 项、真实客户端端到端 27 项通过（本地实例，未部署到 VPS）。

- **改为“云端心跳检测”开关**：卡片标题由“云端推送”改为“云端心跳检测”，原来的“心跳中断时通知”勾选项换成标题右侧的开关，默认开启（仍存在 `heartbeat_notify.offline`，文案 `hb_notify_offline` 已删除）。开启且有可用推送渠道时，带邮箱和 Webhook 重新注册（`notify_on_offline: true`）；关闭时注册不带联系方式，云端只记录存活。注册本身不受这个开关影响。`GET /api/config/heartbeat` 的 `effectiveContacts` 在关闭时为空。

- **启动即注册**（`server/src/collector/heartbeat.ts`）：服务启动约 1 秒后，每个已启用的设备组都向云端注册，然后按上报间隔发心跳。不再看“云端监测”开关（`heartbeat_enabled` 已不读取）。是否配置推送都会注册：没有推送渠道时注册不带联系方式，两个通知开关都是 false，云端只记录存活。没有关闭选项，开启前也不再弹窗征求同意：这是确认过的产品决定（2026-12-01），不是遗漏。
- **通过云端推送**：开启告警推送且有可用渠道（第一个已启用邮件渠道的第一个收件人、第一个已启用的 https Webhook）时，注册会带上这些地址和两个选项，由云端发通知。渠道删掉或推送关闭时，注册内容变了，会自动重新注册成不带联系方式。原来的“收回联系方式”机制（`heartbeat_contact_registered`、`legacyHeartbeatContacts`、`hasHeartbeatContact`）没用了，已删除。
- **设置页**：删除“云端监测”卡片（开关、服务器 / 上报状态、上报间隔、健康检查、测试心跳）。告警推送开启后，渠道卡片下面多一张“云端推送”卡片，有“心跳中断时通知”勾选项（原有的“设备出现故障时通知”已去掉，见下文），并只读显示云端会用到的地址。保存推送渠道或这个选项时，都会立即重新注册。
- **故障只走本地推送**：云端不再发“设备故障”通知。注册的 `notify_on_fault` 固定为 false，心跳不再带 `status`；设置页去掉“设备出现故障时通知”勾选项和文案 `hb_notify_fault`，`PUT /api/config/heartbeat` 的 `notify` 只收 `offline`。云端推送只剩“心跳中断时通知”，故障由本机按告警推送的关卡和渠道发送。
- **不上报经纬度**（`server/src/heartbeat/payload.ts`）：注册消息不再带 `latitude` / `longitude`，站点位置只留在本机；IP 地址照常上报。
- **接口**：`PUT /api/config/heartbeat` 不再接收 `enabled`；任何一次保存都会重新注册（有设备组时）。`GET` 不再返回 `enabled`。`/api/tools/heartbeat/test`、`/health` 保留，页面已不用。
- **文案**：改写 `cm_title`（云端推送）、`cm_nocontact_warn`、`hb_notify_offline`；“云端推送”卡片不显示说明文字，`cm_enable_hint` 已删除。删除不再使用的 `cm_enable`、`cm_server`、`cm_report`、`cm_notify_what`、`cm_off_hint`、`cm_dns_*`、`cm_net_*`、`cm_registered`、`cm_key_*`、`hb_enable_confirm`、`hb_test`、`hb_testing`、`hb_health*`、`hb_interval`、`hb_ok`、`hb_bad`、`hb_stat_unregistered`（7 种语言）。
- **验证**：`npm run check` 通过（253 项测试）。容器里用本地假云端实测：启动后无渠道注册 → 配置 https Webhook + 邮件并勾选两项后立即带联系方式注册 → 关闭推送后立即重新注册为无联系方式 → 重启后立即注册。设置页未在浏览器里查看。

### 云端监测的联系方式并入推送渠道

- **规则**：云端监测不再有自己的“通知邮箱 / 通知 Webhook”。云端通知的地址只取自告警推送渠道：第一个已启用邮件渠道的第一个收件人、第一个已启用的 https Webhook（`server/src/heartbeat/contacts.ts` 的 `contactsFromPush`）。告警推送总开关关闭、或没有这样的渠道时，视为没有配置：不注册、不上报、云端不通知。
- **收回联系方式**（`server/src/collector/heartbeat.ts`）：渠道被删掉或推送被关掉时，先向云端补发一次不带联系方式的注册（`notify_methods` 为空、两个通知开关为 false），然后才停止上报；否则云端会因心跳中断给刚删掉的地址发“离线”。哪些设备在云端留有联系方式记在 `app_config.heartbeat_contact_registered`。
- **升级**：旧版本里单独填写的邮箱 / Webhook 不再使用，也不会转成推送渠道；这类安装升级后若没有可用推送渠道，会向云端收回一次联系方式并停止上报。
- **设置页**：云端监测卡片里的两个输入框和“从推送渠道填入”按钮去掉，改为只读显示当前会用到的地址；没有可用渠道时显示红字提示。保存推送渠道后会刷新云端状态。
- **接口**：`PUT /api/config/heartbeat` 不再接收 `notify.contacts`；`GET` 的 `notify` 只含 `offline` / `fault`，`effectiveContacts` 为取自推送渠道的地址。
- **文案**：改写 `cm_enable_hint`、`cm_contacts`、`cm_contacts_hint`、`cm_nocontact_warn`、`cm_nocontact_short`；删除 `hb_fill_from_channels`、`hb_filled`、`hb_contact_email`、`hb_contact_webhook`、`hb_contacts_hint`、`hb_nocontact`、`hb_notify_title`、`cm_contacts_from_push`、`validation.hbEmail`、`validation.hbWebhook`（7 种语言）。
- **验证**：253 项测试通过。容器里用本地假云端实测：无渠道不发送 → 配置渠道后注册并上报 → 关掉推送后补发一次无联系方式的注册并停止 → 只有局域网 http Webhook 时不发送 → 换成 https Webhook 后重新注册上报；旧版自带联系方式的安装升级后收回一次。设置页卡片未在浏览器里查看；云端服务器对“无联系方式的注册”如何处理未能确认（云端接口尚未部署）。

### 许可证：LGPL-3.0-or-later

- 新增 `COPYING.LESSER`（LGPL v3 全文）和 `COPYING`（它所补充的 GPL v3 全文）；`package.json`、`server/package.json`、`package-lock.json` 的 `license` 设为 `LGPL-3.0-or-later`；README 增加“许可证”一节。
- 新增 `THIRD-PARTY-NOTICES.md`：改编自 DishyWarden（MIT）的部分保留其版权与许可声明。
- 三个文件随 npm 包和生产包（`scripts/pack.mjs`，便携包的 app 部分由它生成）一起分发；`scripts/test-npm-package.mjs` 检查它们在包内。
- 源文件头：189 个源文件首行加了 `SPDX-License-Identifier: LGPL-3.0-or-later`（`.ts/.js/.mjs/.cs/.css/.html/.sql/.sh/.ps1/.bat`；有 shebang 或 doctype 的放第二行）。`npm run license:headers` 给新文件补上，`npm run check` 会检查。不含第三方代码（`web/assets/vendor`、`server/protos`）、文档和构建产物。
- 版权人：Leo Zhang <zleo8759@gmail.com>。写在每个源文件头（SPDX 行之上）、README、`THIRD-PARTY-NOTICES.md` 和 `package.json` 的 `author`。

### 通知模板与 DishyWarden 保持一致

- **默认请求体**：Webhook 渠道未填模板时，改为发送与 DishyWarden 相同的 JSON（`title / content / alert_type / severity / status / timestamp / summary / description / occurrence_count / first_seen / last_seen / duration / recommendations / evidence`）。原来的内置负载（`event / meta / text / dashboardUrl`）不再发送。
- **变量**：补齐 DishyWarden 的 `alert_summary`、`alert_key`、`alert_count`、`alert_recommendations`；`alert_title` 改为告警名称、`alert_detail` 改为原因说明（均按推送语言）；`alert_status` 改为 `firing / resolved`（原为 `active / resolved`）；恢复和提醒通知的 `alert_evidence` 改为触发时的测量值。本项目额外的变量（`alert_severity_label`、`alert_status_label`、`alert_module`、`alert_ts`、`alert_duration_ms`、`alert_id`、`alert_device`、`dashboard_url` 等）保留。
- **文案来源**：告警名称、原因、处理建议取自界面翻译表的 `alm.type / alm.cause / alm.solution`，由 `npm run gen:alert-texts` 生成到 `server/src/alerts/alert-texts.ts`（7 种语言、49 种类型）；改了这些文案后需重新生成，有单元测试检查两边一致。
- **邮件**：标题和“类型”一行显示告警名称，新增“原因”“处理建议”两行。
- **设置页**：模板输入框下的变量列表已更新，新增“填入默认模板”按钮。
- **验证**：247 项测试通过；容器里用本地接收端核对了默认请求体在触发、提醒、恢复三种通知下的内容。设置页改动未在浏览器里查看；邮件未实发。

### 告警通知机制（参考 DishyWarden：新告警 / 持续提醒 / 恢复）

- **持续提醒**（新增 `server/src/alerts/reminder.ts`、迁移 `015_alert_reminder.sql`）：告警一直未恢复时，每隔“持续告警提醒间隔”再推送一次，状态显示“持续中”，带已持续时长。默认 180 分钟（与 DishyWarden 的 3 小时一致），可在“设置 → 通知”调整，0 为关闭，范围 10 ~ 10080 分钟。每分钟检查一次；提醒只是通知，不写入告警记录。
- **提醒经过的关卡**：总开关、最低级别、免打扰、渠道级别、静默都照常生效；不受“同类型去重间隔”限制。被这些关卡挡住的提醒不计数，关卡放开后的下一分钟补发。断网时进入离线队列。
- **恢复通知**：此前恢复通知也受去重间隔限制，故障在间隔内（默认 5 分钟）恢复时收不到“已恢复”。现在已推送过的故障，恢复通知一定发送。
- **抖动合并**：故障在去重间隔内再次触发时不推送（原有行为），这次被合并的触发，其恢复也不推送。
- **Webhook 变量**：提醒时 `alert_status` 仍为 `active`，`alert_status_label` 为“持续中”，`alert_duration` / `alert_first_seen` 有值；内置 JSON 负载的 `event.reminder` 为 `true`。
- **验证**：单元测试 244 项通过；用本地 Webhook 接收端在容器里跑过触发 → 提醒 → 恢复 → 抖动合并的完整流程。设置页的新输入框未在浏览器里查看；邮件渠道未实发。

### 系统诊断：可用性沿用看板判定；去掉报告导出

- **可用性口径**（`web/assets/js/pages/diagnostics.js`）：色块条改用 `/api/dashboard/timeline`，与实时看板“连接状态”同一数据、同一判定——绿=在线，黄=服务降级（延迟或丢包超过告警阈值，或刚重启），红=连接中断（有采样没有流量），灰=数据缺失（采集中断）。百分比 = 有流量的采样占比，与看板“24h 可用性”同一算法。汇总行改为“中断 / 降级 / 数据缺失各几个时段”。上一节写的“≥95% 黄、<95% 红”和 `/api/alerts/availability` 已不再用于此卡片。
- **仍用旧口径的地方**：告警页的“可用性”指标块和周报预览里的可用率仍来自 `/api/alerts/availability`（只有整秒完全丢包才算中断），与这里不一致。
- **去掉报告导出**（`web/index.html`、`web/assets/css/app.css`）：周报预览抽屉底部的 CSV / JSON / PDF 选择和“导出报告”按钮、`doExport` / `_printReport`、打印样式、文案 `export` 均删除。周报预览本身保留；后端 `/api/export` 保留（周报预览的遮挡时间线仍用它取数）。
- **文案**：新增 `av_lg_unknown`、`av_n_offline`、`av_n_degraded`、`av_n_unknown`；`av_no_outage` 改为“无中断、无降级”；删除 `av_lg_some`、`av_lg_bad`、`av_outage_sum`。
- **验证**：234 项测试通过。容器里写入含中断、高延迟、采集空缺的测试数据，无头浏览器确认 24h 下诊断页与看板的可用率相同（98.19%）、色块状态对应；周报抽屉能打开且没有导出区。未用真实设备数据看。

### 系统诊断：可用性改为分时段色块

- **展示**（`web/index.html`、`web/assets/js/pages/diagnostics.js`）：原来的按天柱状图（ECharts，7 天起）换成和实时看板“连接状态”一样的色块条。顶部是整段时间的可用率和累计中断时长，下面每个色块是一个时段：绿=无中断，黄=有中断且可用率 ≥ 95%，红=可用率低于 95%，灰=无数据；鼠标悬停显示时段、可用率、中断时长。
- **时段划分**：跟随右上角的时间范围（不再强制至少 7 天）；每格长度取 1/5/10/15/30 分钟、1/2/4/8 小时、1 天中使格数不超过约 96 的最短一档（15m→1 分钟，1h→1 分钟，6h→5 分钟，24h→15 分钟）。时段对齐到整点刻度，与服务端分桶一致；没有数据的时段由前端补成“无数据”。
- **数据**：仍用 `/api/alerts/availability`，后端未改。总可用率按样本数加权计算。
- **清理**：删除 `initAvailabilityChart`、未被调用的 `diagnosticsExport`；新增文案 `av_no_outage`、`av_lg_some`、`av_lg_bad`、`av_outage_sum`、`av_slot`（7 种语言）。
- **验证**：容器里写入带两段中断和一段空缺的测试数据，无头浏览器截图看过 24h（浅色）、6h（深色）、420px 窄屏。未用真实设备数据看。

### 实时看板去掉“活跃告警”列表

- 删除看板底部的活跃告警表格卡片（`web/index.html`）及文案 `active_alerts`。顶部的告警横幅保留，它仍需要告警记录来判断严重程度，所以 `/api/alerts` 的请求没有去掉。未在浏览器里查看。

### 系统设置：云端监测卡片重新排版

- **状态区**（`.cm-status`）：云端服务器可达性、上报状态、设备 ID 集中到开关下方的一个状态块，带状态圆点；设备 ID 由只读输入框改为文字。未开启时只显示云端服务器一行和说明。
- **配置区**：分为“通知内容”（两个勾选项并排）和“联系方式”（邮箱、Webhook 各占一半宽度并撑满；未填时输入框标红；“从推送渠道填入”按钮移到标题右侧）；去掉左侧竖线缩进。
- **底部**：上报间隔与“健康检查 / 发送测试心跳”放在同一行；窄屏下各区改为单列。
- **文案**：新增 `cm_report`、`cm_notify_what`、`cm_contacts`（7 种语言）；删除 `cm_contacts_title`。功能和保存逻辑未改。
- **验证**：无头浏览器截图看过宽屏和 420px 窄屏的开启状态（浅色主题、无设备组、无上报数据）；深色主题、有真实上报数据时的样子未看。

### 设置页更新卡片：显示升级时间；每小时检查一次

- **升级时间**：去掉“自动更新”开关和说明文字，改为一行“更新时间”。取值（`upgradedAt()`，`server/src/update/index.ts`）：安装当前版本的那次升级的完成时间；没有升级记录时取 `server/dist/index.js` 的写入时间（首次安装时间；源码目录则是最近一次编译时间）。升级成功不再另起一行提示，失败仍显示原因。
- **自动更新**：保持默认开启，页面上不再有开关；后端的 `PUT /api/config/update` 和 `update_check` / `update_auto` 两个配置键仍在，此前关掉过的安装继续保持关闭，但页面上已无法再打开。
- **检查间隔**：由 6 小时改为 1 小时（`CHECK_EVERY_MS`）。
- **文案**：新增 `upd_time`（7 种语言）；删除 `upd_auto`、`upd_auto_hint`、`upd_auto_hint_manual`、`upd_last_ok`。
- **未验证**：没有在浏览器里看这张卡片。

### npm 全局安装被误判为“不支持自动升级”

- **原因**（`server/src/update/index.ts`）：识别 npm 全局安装要执行 `npm root -g`。服务随登录自启或在版本管理器下运行时 PATH 里没有 npm，命令失败就被判成 `manual`；Windows / macOS 上路径大小写不同也会比对失败。
- **修正**：运行 npm 时把当前 Node 所在目录放到 PATH 最前（`npmEnv`，升级脚本也继承）；路径比较在 Windows / macOS 不区分大小写；npm 仍然问不到时按位置判断（在 `node_modules/<包名>` 下且旁边没有项目的 `package.json` 即全局安装）。启动后首次判断会在服务日志写一行 `[update] install kind: …`。
- **验证**：234 项测试通过；容器里模拟“全局安装 + PATH 无 npm”得到 `npm`。未在 Windows / macOS 实机验证；便携版的识别逻辑未改，未找到它会误判的情形。

### 各语言未翻译文案的排查

- **日语、韩语**：详细卫星数据表的 `serving_tag` 日语沿用了中文“主用”，改为 `接続中`；韩语 `주용` 改为 `연결 중`。日语另改三条中文写法：`obs_sev_moderate`、`rep_avail`、`tok_title`。
- **其他语言**：英、韩、越、法、德的文案里没有残留中文；页面和脚本里也没有写死的中文（语言菜单里的“中文”除外）。
- **补齐缺失的 41 个键**：日、韩、越、法、德此前缺 41 个键（通知与维护页的保存栏、通知高级设置、云端监测联系方式、图表加载状态等），页面回退显示英文；现已补上，7 种语言键数一致（中、英 928；其余 943，多出的 15 个是已不使用的 `hb_ping_*` 等旧键）。
- **未验证**：没有在浏览器里逐个语言查看；译文为自行翻译，未经母语者校对。

### 页面上不再直接显示错误码和程序原始报错

- **统一转换**（`web/assets/js/core/i18n.js`）：`errDetail` / `errText` / `withDetail` 把错误码或程序报错转成文字——有翻译的错误码用翻译；网络类报错（超时、域名解析、拒绝连接、中断、不可达、证书）归类成一句话；认不出的不显示原文，改为通用提示，原文写到浏览器控制台。`probeDetailText` 把探针结果备注（丢包、跳数、证书颁发者、双 DNS 对比等）转成文字。
- **接入的位置**：设备组保存/激活/测试、清除遮挡图、通知保存与测试发送、云端监测注册与心跳状态、可达性检查、检查更新与升级结果、探针列表的最近结果、告警页工具条的提示。
- **补齐翻译**：此前 13 个服务端错误码没有翻译，页面会直接显示代码（如 `validation.sshPortRange`、`group.nameExists`、`auth.badHost`）；连同新增的通用文案共 38 个键，7 种语言都有。`cal.noAzimuthData` 去掉了字段名。
- **告警详情**：“详细数据”（记录的原始 JSON）改为默认折叠，点开才显示。
- **没有改的**：原始数据查看页、告警邮件 / Webhook 正文里的详情 JSON、服务日志。

### 诊断页“本地链路”一行不再显示代码原始信息

- 根因分析里“本地链路（到 Dishy）”一行的值改为人话：正常时“连接正常”，故障时“无法连接到 Dishy”或“读取 Dishy 历史数据失败”（7 种语言）。此前显示的是 `local_router_ping_loss=1.0 → 路由器无响应`，或内部阶段名 `poll` / `persistHistory`，而且“路由器无响应”与这一行实际判断的内容（到 Dishy 的采集是否失败）不符。
- 顺带删除了 6 个页面没有使用、同样含原始字段名的文案键（`lyr_device`、`lyr_obstruction`、`lyr_starlink`、`lyr_dns`、`diag_evi_bad`、`diag_evi_ok`）。

### 自动更新合并为一个开关

- 设置页“软件在线升级”里原来的两个开关（自动检查新版本、发现后自动升级并重启）合并为一个“自动更新”，默认打开：打开时每 6 小时检查一次并自动升级重启，关闭时两者都不做（“检查更新”按钮仍可手动检查和升级）。
- 不支持自动升级的安装方式下，开关仍可用：只检查并在页面提示，说明文字相应不同。
- 存储沿用原来的两个键（`update_check`、`update_auto`），两者都为开才算开，所以之前关过任意一个的安装保持关闭。接口 `PUT /api/config/update` 只接受 `{ auto }`，状态里的 `settings` 只有 `auto`。
- 文案：新增 `upd_auto`、`upd_auto_hint`、`upd_auto_hint_manual`（7 种语言），删除原来两个开关的 4 个键。

### 安全修复（来源校验、依赖升级、文件权限）

- **来源校验**（`server/src/auth/request-origin.ts`，接入 `server/src/index.ts` 和 `server/src/realtime/ws.ts`）：
  - Host：所有请求的 Host 必须是 `localhost`、IP 地址、本机主机名（含 `.local`）或 `ALLOWED_HOSTS` 里列出的名字，否则 403（挡 DNS 重绑定）。
  - Origin：`/api/*` 和 WebSocket 握手带有 Origin 时必须与 Host 同源，`Sec-Fetch-Site: cross-site` 直接拒绝（挡跨站请求）。不带 Origin 的非浏览器调用（启动器、Agent、curl）不受影响；从别的网站点链接打开页面仍然可以。
  - 新增环境变量 `ALLOWED_HOSTS`（逗号分隔）：用局域网域名或反向代理访问时把名字加进去。
- **依赖升级**：`fastify` 5.12.8、`@grpc/grpc-js` 1.14.7、`fast-uri`、`nodemailer` 6 → 10.6.1（`@types/nodemailer` 8），运行时依赖的 `npm audit --omit=dev` 为 0；开发依赖里还剩 4 条（同一根因：打包用的 `javascript-obfuscator` 间接依赖的 `zod`），不随产物发布，`npm audit fix` 修不掉。两个 `package.json` 的最低版本同步上调。
- **文件权限**（POSIX）：`~/.config/sl-monitor` 及 `data`、`logs` 目录 0700，数据库及其 `-wal`/`-shm`、`config.env` 0600；每次启动都会收紧，旧安装也生效。Windows 不处理。
- **已知遗留**：新版 fastify 启动时打印一条 `disableRequestLogging` 的弃用警告，功能不受影响；依赖列表变了，所以旧便携包不能自动升级到含此改动的版本，需要下载新的便携包。

### 界面语言默认跟随浏览器

- 没有在语言菜单里选过语言时，界面用浏览器首选语言里第一个受支持的（`zh-CN`、`zh-TW` 都对应中文），都不支持则用英文（`initialLang()`，`web/assets/js/core/i18n.js`）。此前固定默认英文。
- 只有在菜单里选择语言才会记住（`sl-lang` + `sl-lang-set`）；不选就一直跟随浏览器。
- 旧版本每次加载都会把默认的 `en` 写进 `sl-lang`，所以没有标记的 `en` 不算用户的选择；其他没有标记的值只可能来自菜单，照旧生效。
- 离线页（`web/offline.html`）同样先看菜单里的选择，再看浏览器语言；`web/sw.js` 的缓存版本升为 v2 以便更新离线页。
- 告警推送语言（通知设置里的“推送语言”）是另一项设置，没有改动。

### 默认设备组（开箱可用）

- 全新安装首次启动时自动添加并激活设备组 `Local Starlink`：gRPC 直连，天线 `192.168.100.1:9200`，路由器 `192.168.100.1:9000`（此前已有）。
- **本次补充**（`server/src/config/default-device.ts`）：升级前设备组列表为空的旧安装，也会在下次启动时补上这个默认组，只补一次（`app_config` 的 `default_device_seeded` 标记）。已有设备组的安装不受影响；之后停用或删除默认组不会被再次加回。
- `scripts/test-default-device.mjs` 覆盖了这几种情况。

### 遮挡概览展示此刻是否被遮挡

- 遮挡率数字右侧增加状态标签：此刻被遮挡（红）/ 此刻未被遮挡（绿）/ 此刻状态未知（灰），取自天线状态里的 `currentlyObstructed`，随看板刷新和实时推送更新。新增 3 个文案，7 种语言都有。
- **解析调整**（`server/src/grpc/parsers.ts`）：天线不会发送值为“否”的字段，此前这种情况被当成“未知”；现在只要状态里带有遮挡统计，缺少该字段就按“未被遮挡”处理，完全没有遮挡统计时才是未知。
- **未验证**：没有在真实遮挡发生时观察过标签变红（本机能连到的天线当前报告未被遮挡）。

### 看板遮挡概览的遮挡预览图

- 遮挡概览卡片在文字（遮挡率、主遮挡方向、信号质量）下方增加 148px 的俯视预览图，水平居中（`renderObsMini`，`web/assets/js/pages/obstruction.js`），风格参考 `docs/1.jpeg`：黑色圆盘加粗圆环，内部是向日葵（黄金角）点阵，白点为通畅、红点为遮挡，越靠近地平线点越小；未测绘的天区不画点。
- 圆心为天顶、边缘为地平线、上方为北。圆环外的空心三角标北，实心三角标天线朝向（取自状态里的方位角，没有则不画）。点击进入遮挡页。
- 数据沿用卡片原本就在取的 `/api/obstruction`，没有新增请求；没有遮挡图时显示占位圆。

### 看板卫星切换标记不显示的修复

- **原因**：卫星切换由后台记录器根据观测位置推算并写库，没有位置就空转；而在卫星页锁定的位置只存在浏览器里，只有在设置页点保存才会传给后台。
- **修复**（`web/index.html`）：锁定位置时、以及每次打开页面时，把浏览器里的位置同步给后台；浏览器里没有位置时取用后台已有的位置。
- **仍然成立的限制**：只记录修复之后发生的切换；一次切换要被延迟数据（切换时刻延迟明显升高）确认才会记录；位置接口只接受本机访问，从其他机器打开页面无法设置位置。

### 数据获取方案调整

- **gRPC 模式（默认）**：直接使用内置的 @grpc/grpc-js，不再先尝试本机 grpcurl；消息定义来自随程序附带的 `server/protos/dish.protoset` / `router.protoset`，加载失败或设置 `GRPC_PROTO_SOURCE=reflection` 时改用设备反射。
- **SSH 模式**：不变，在跳板机上执行 grpcurl。
- **Agent 模式**：由远程实例采集，并强制远程实例上同名的设备组为 gRPC 模式（grpc-js）；是 SSH 或 Agent 模式时拒绝连接，且不会切换远程实例的活动设备组。
- **修复 grpc-js 路径的两个缺陷**：反射流从不关闭导致必然超时；从描述集加载时字段名为下划线形式，请求被编码为空、响应字段名与解析器不符。
- **连接失败诊断**：grpc-js 报不出原因时补一次 TCP 探测，日志和“测试连接”能区分连接被拒、超时、无路由。

### gRPC 设备组激活体验改进

- **连接测试 API**：`POST /api/devices/:id/test`，非破坏性，不影响已启用的设备组；返回错误分类、具体原因和处理建议。
- **激活超时**：从 20 秒增加到 40 秒（首次 gRPC 反射可能需要 10–20 秒）；超时后提示重试。
- **前端**：设置页“设备管理”新增“测试连接”按钮（`web/index.html` 中的 `testDeviceGroup`），按钮在请求期间禁用，结果用颜色区分成功/失败。
- **错误显示**：用具体原因代替笼统的 `group.configInvalid`。

### 安全加固

- `PUT /api/config/refresh`、`/observer`、`/retention` 改为仅允许本机访问（此前无任何校验，局域网可通过 retention 清空历史数据）。
- traceroute 从 `exec` 拼接 shell 命令改为 `execFile` 传参数组；traceroute 与 ping 目标都去掉开头的 `-`，防止注入命令行参数。

### 代码风格

- 源码注释（TypeScript/JavaScript/CSS/HTML/SQL/Shell/PowerShell/批处理）统一为英文。UI 文案、日志与控制台输出、邮件模板等运行时字符串不在此范围。

### 后端文本国际化

- 校准指引改为返回 `cal.*` i18n key 加参数，前端用新增的 `tf()` 插值渲染；去掉了 `rotateDirZh` / `directionZh` 字段。
- 告警推送（邮件 / Telegram / Home Assistant）的标签改由服务端词典 `server/src/alerts/messages.ts` 提供，按通知配置新增的 `lang` 字段选择语言（默认 `zh`），设置页「通知」里可选择推送语言。
- `PUT /api/devices/:id` 编辑已启用设备组时返回 `group.deactivateFirst`；Agent 错误信息改为英文，与其他诊断信息一致。
- 连接测试（`POST /api/devices/:id/test`）的 `message` 和 `diagnostics.suggestion` 改为 `{ key, params }`（`connTest.*`），前端用 `tf()` 渲染；旧版服务端返回的字符串照原样显示。`diagnostics.error` 仍是原始英文错误。
- 前端词典 `i18n.js` 已补齐：7 种语言各 631 个 key，完全一致（此前日、韩、越、法、德各缺 300 多个，`validation.dishPortRange` / `sshHostRequired` / `agentHostRequired` 只有中文）。新增译文由 AI 翻译，建议请母语使用者校对。

### 告警状态与级别重新划分

- 告警状态只有两种：**活跃**、**已恢复**。新增 `server/src/alerts/occurrences.ts`，把同一次故障的触发行和恢复行合并成一条记录（附恢复时间和持续时长）；仍登记在 `active_alert` 里的为活跃，其余（已恢复的故障、瞬时事件、迁移 007 之前的旧记录）都算已恢复。原来的「事件」状态取消。
- 告警级别统一为 **严重 / 警告 / 信息**（`critical` / `warning` / `info`），界面、通知设置下拉框、路由矩阵表头和故障分布图例都显示本地化名称（`severity_*`）。
- `/api/alerts`、`/api/alerts/range`、`/api/alerts/summary`（字段 `firing` 改名为 `active`）和告警 CSV/JSON 导出都按合并后的记录返回；按模块统计和趋势聚合不再把恢复行重复计数。
- 推送消息（邮件 / Telegram / Home Assistant）的标题和正文显示本地化的级别和状态；Webhook JSON 新增 `event.status`，`severity` 仍为原始值。

### 便携包发布到 GitHub Releases

- `npm run release:github -- --repo <owner>/<name>`：构建便携包（任何系统上都打 macOS 包；在 Windows 上还会打 Windows 包），创建 `v<版本>` 的 Release（已存在则复用），上传完整包、主包、平台子包和校验文件 `SHA256SUMS-<系统>.txt`。在另一个系统上再执行一次，会把那边的包加进同一个 Release。
- 选项：`--draft`（先建草稿）、`--no-build`（只上传 `dist-pack/` 里已有的）、`--notes-file <文件>`、`--dry-run`（只列出将要上传的文件）。仓库也可用环境变量 `GH_REPO` 或 `package.json` 的 `repository` 指定。
- 认证：环境变量 `GITHUB_TOKEN` / `GH_TOKEN`（需要仓库的 contents 写权限），没有时使用已登录的 GitHub CLI 的令牌。

### 自动检查版本与自动升级

- 后端启动 2 分钟后、之后每 6 小时向 npm 仓库查询本包的最新版本（只发送包名）；发现新版本且允许自动升级时，自动升级并重启。两个开关在“系统设置 → 通知与维护 → 软件在线升级”，默认都开启，可分别关闭；也可手动“立即升级并重启”。
- 升级由独立的 `scripts/update.mjs` 完成（服务无法替换自己）：停止服务 → 安装 → 启动；失败时恢复原版本并启动。过程记在 `~/.config/sl-monitor/logs/update.log`，结果记在 `update.json` 并显示在设置页。
  - **npm 全局安装**：`npm install -g <包名>@<版本> --ignore-scripts`。
  - **便携版**：从 npm 仓库下载主包并校验 sha512，替换 `app` 文件夹，保留其中的 `node_modules`。新版本的依赖或平台接口版本有变化时拒绝自动升级（不会停止服务），提示下载新的便携包。
  - **其他安装方式**（源码目录、解压的主包、容器）：只提示有新版本，不自动升级。
- 同一个版本自动升级失败后不再定时重试，避免反复停服务；手动按钮仍可重试。
- 接口：`GET /api/update/check`、`GET /api/update/status`、`PUT /api/config/update`、`POST /api/update/apply`（后两个仅本机）。测试用环境变量：`UPDATE_REGISTRY`、`UPDATE_FIRST_CHECK_MS`。

### 服务停止后的页面

- 停止服务后刷新页面，不再出现 `{"error":"Service Unavailable"…}` 或浏览器的连接错误，而是显示“服务未运行”说明页（`web/offline.html`）：说明如何重新启动，服务恢复后自动刷新。
- 关闭过程中由服务端直接返回这个页面；进程退出后由一个只负责这一件事的 Service Worker（`web/sw.js`）提供，它不缓存其他任何内容。浏览器只在 localhost 或 https 下允许 Service Worker，通过局域网 IP 用 http 访问时，进程退出后仍是浏览器自带的错误页。

### 数据库升级的健壮性

- 修复升级后启动失败 `duplicate column name: device_id`：旧版迁移逐条执行、执行完才登记，启动被中断或两个实例同时启动时会留下“字段已加、迁移未登记”的数据库，之后每次启动都失败。现在迁移在事务里执行，并跳过已存在的字段，这类数据库可以自动完成升级。
- 按设备区分数据所需的表结构调整（原 013 / 014）改为启动时按实际表结构检查并修正，可重复执行，能修复被中断的升级。
- 数据库升级耗时较长时，服务会通知启动器，启动器不再把它当成启动超时而杀掉。

### 多设备同时启用与查看切换

- 可以同时启用多个设备组：每个启用的设备组都在后台按采样间隔定时采集（各自独立的采集状态、告警判定、缓存和连接），互不影响。
- 页面顶部在启用设备多于一个时出现设备下拉框，切换当前查看的设备；选择保存在浏览器里。请求通过 `X-Device-Id` 头（下载链接用 `?device=`）指明设备，不带时为默认设备（最近一次启用的设备组）。
- 设置页里每个设备组各自“启用 / 停用”；接口新增 `POST /api/devices/:id/deactivate`，`GET /api/devices` 返回 `activeIds`。
- 云端监测对每个启用的设备各自注册和上报心跳（各用自己的设备 ID）。
- 迁移 `014_device_keys.sql`：按设备的数据表主键改为（设备组, 时间），两台设备同一秒的数据不再互相覆盖。
- 实现方式：`server/src/config/device-context.ts` 用异步上下文携带“当前设备”，采集器每次轮询、每个 HTTP 请求都在对应设备的上下文里执行。
- 位置估计仍只针对默认设备；Agent 方式下远端实例仍以它自己的默认设备应答。

### Traceroute 探针与页面名称

- 网络探针新增类型 “Traceroute”（间隔最短 60 秒），结果显示在“系统诊断”页的路由追踪卡片；原来单独的路由追踪设置卡片和 `/api/config/traceroute` 接口已去掉，旧设置在升级时自动转换成一个探针。诊断页的手动追踪在存在已启用的 Traceroute 探针时可用。
- 页面上的产品名由 “SL Monitor” 改为 “DishyWarden”（标题、侧栏、页脚和提示文案）；命令行名称 `sl-monitor`、包名和数据目录未改。

### 设备 ID 与按设备区分数据

- **设备 ID**：云端监测上报的设备 ID 由系统生成、不可修改，每个设备组唯一对应一个（`app_config.device_codes`）；升级前已有的安装 ID 由第一个需要 ID 的设备组继承。没有启用的设备组时不上报。
- **数据按设备区分**（迁移 `013_device_scope.sql`）：采样、1 Hz 历史、遮挡趋势、路由器 / WiFi 快照、卫星切换记录都带上所属设备组，查询只返回当前启用设备组的数据；切换设备组后，看板、图表、24h 汇总和导出只显示该设备自己的历史。升级前的旧数据在首次启动时归到当时启用的设备组。
- 告警此前已按设备组记录；探针、路由追踪、位置估计属于服务器本身，不按设备区分。

### 系统设置页签调整

- “连接方式”页签并入“通用”页，设备连接放在通用页最上面；设置页现在是三个页签：通用、通知与维护、告警。

### 卫星天顶图改版（参考 DishyWarden）

- 极坐标天顶图由手绘 canvas 改为 ECharts 极坐标图：可见卫星、备选卫星（与主候选夹角小于 25°）、主候选卫星（脉冲动画）、天线指向（十字，来自天线上报的指向角）四个固定系列。
- 图例在图内，可点击显示 / 隐藏某一类；悬停显示卫星名、仰角、方位和距离；颜色跟随主题。
- 备选卫星卡片下方新增“星历（TLE）”卡片：星历更新时间、距上次更新的时长、来源（在线获取 / 本地缓存 / 内置快照）。`/api/satellites/visible` 新增 `tleUpdatedAt`、`tleSource`，并修正了 `tleAgeMs`（原先返回的是计算耗时，不是星历年龄）。

### 云端监测（原“心跳上报”）

- 服务器固定为 `https://cloud.dishywarden.com`，设置页不再有服务器地址；测试时可用环境变量 `HEARTBEAT_URL`、`HEARTBEAT_PUBKEY` 指向别的服务器。
- 已并入“告警外发推送”区块（设置页不再有单独的“云端监测”区块，概览中由“告警配置”一项同时显示推送和云端状态）。
- **默认开启**：`heartbeat_enabled` 未设置时视为开启；用户明确关闭过的（值为 `false`）保持关闭。
- 开启（或在开启状态下保存）时立即调用 register，上报设备 ID、上报周期（`heartbeat_interval`，`api.yaml` 的 RegisterRequest 里尚无此字段）和通知邮箱 / Webhook。
- 联系方式取自推送渠道，见上文“云端监测的联系方式并入推送渠道”（原先可单独填写通知邮箱 / Webhook，已去掉）。没有可用渠道或没有启用的设备组时，可以保存，但不注册、不上报，设置页给出提示。
- 未开启时，心跳只做 DNS 解析和互联网可达性检测（访问云端 `/healthz`），不上报设备信息，不产生告警。
- 设置页新增“健康检查”按钮（`POST /api/tools/heartbeat/health`）。
- 公钥：开启后从 `GET <云端>/api/v1/public-key` 自动获取（PEM 文本或 JSON），24 小时后或被服务端拒绝时重新获取。
  - 软件包里有公钥（`server/keys/cloud-public-key.pem`，或环境变量 `HEARTBEAT_PUBKEY`）时：用它加密，并校验云端公布的公钥，不一致则停止上报。
  - 软件包里没有公钥时：不做校验，直接使用云端公布的公钥。
  - **云端目前尚未提供公钥接口，也未部署 register / heartbeat 接口（均返回 404）。**
- “路由追踪”设置从“通知与维护”移到“告警”页的网络探针下方，有独立的保存按钮。

### 从页面停止后端服务

- “系统设置 - 通知与维护”底部新增“后端服务”卡片，可停止后端（需确认）。停止后页面显示“服务已停止”和重新启动的方法，服务恢复后自动刷新。
- 接口 `POST /api/service/stop`，仅允许本机访问；执行与 `sl-monitor stop` 相同的清理，并清除启动器的运行记录。不影响登录自启设置。

### 实时看板改版（参考 DishyWarden）

- **总览带**：网络状态与 24h 可用率、24h 用量、24h 中断次数、对准状态、运行时长与固件，一行看完。
- **指标卡带趋势**：连接状态、延迟、丢包、下行、上行、遮挡率六张卡，各带所选时间范围内的迷你趋势和峰值；连接状态卡用色块条表示每个时间片的最差状态（在线 / 降级 / 中断 / 数据缺失）。
- **数据缺口**：采集中断的时段在两张图上断线并标出“数据缺失”灰带，不再用直线连过去；最新样本超过 3 个采集周期（至少 90 秒）未更新时，顶部提示数据已过期。
- **活跃告警横幅**：有活跃告警时在页面顶部提示，点击进入告警中心。
- 新接口 `GET /api/dashboard/timeline?from&to&points&slots`：一次返回分桶样本、缺口、状态色块、数据新鲜度和 24h 汇总，图表、色块条和过期提示用的是同一份结果。判定逻辑在 `server/src/dish/timeline.ts`（有单元测试）。
- 图表颜色跟随主题；周期刷新不再闪加载状态；修复窄屏下页面被告警表格撑宽。

### 告警功能扩展（移植自 DishyWarden）

- **规则引擎**：19 条阈值、状态和跨采样规则，带触发/恢复保持时间；阈值和开关在“设置 - 告警”里调整。
- **设备隔离**：告警按设备组记录，停用或切换设备组时关闭旧设备的告警；探针告警属于服务器，不受设备切换影响。
- **Webhook 模板**：自定义请求体，保存前校验并可预览。
- **离线补发**：断网时公网渠道的通知入队，恢复后合并补发；局域网渠道照常发送。
- **探针**：ping / 双路 DNS（旧的单路 DNS、TLS 探针继续运行，但界面不再提供新建），结果落库；公网 ping 全部失败、局域网 ping 失败、双路 DNS 失败，连续 3 次产生告警；可一键添加推荐探针。
- **静默与误报**：在告警页按类型静默通知，或把某次告警标记为误报。
- **测试**：新增单元测试（`npm test`）和 CI 工作流。

### 分发与运维

- npm 全局安装，`sl-monitor status / stop / restart`。
- 用户级后台服务，日志位于 `~/.config/sl-monitor/logs/server.log`。
- Windows / macOS 登录自启（`sl-monitor autostart enable|status|disable`）。
- 运行时配置、数据和日志统一放在 `~/.config/sl-monitor/`。
- ESLint + Prettier 代码规范检查（`npm run check`）。

## 当前环境状态

| 项目     | 状态                                                                            |
| -------- | ------------------------------------------------------------------------------- |
| 依赖     | 已安装（`npm install --ignore-scripts`；`better-sqlite3` 使用包内预编译二进制） |
| 检查     | `npm run check` 通过（lint、格式、类型检查、构建、单元测试）                    |
| 版本控制 | 当前目录不是 git 仓库                                                           |

`better-sqlite3` 的预编译二进制需要 glibc 2.34 以上。在更旧的系统（如 Debian 10）上服务无法直接启动，
可以用容器运行：

```bash
npm run build
docker run --rm -p 8731:8731 -e HOST=0.0.0.0 -v "$PWD":/app:ro -w /app \
  -v sl-monitor-data:/root/.config/sl-monitor \
  node:22-bookworm-slim node server/dist/index.js
```

## 已知问题

- 前端业务逻辑内嵌在 `web/index.html` 中，ESLint 不检查这部分，也没有类型检查。
- 专家模式默认密码为 `change-me`，部署时需在 `config.env` 中设置 `EXPERT_PASSWORD`。
- 设置页“测试连接”结果弹窗在未测试时会在控制台报 4 条 Alpine 表达式错误（`testResult` 为空时仍被求值），不影响功能。
- `i18n.js` 中日、韩、越、法、德五种语言比中英文少 41 个 key（`ops_*` 等），显示时回退到英文。

## 下一步

1. 初始化 git 仓库。
2. 按 README“待完善”清单推进：3D 星座图、专家模式、HTML 内嵌脚本模块化、TUI。
