<h2 align="center">🌐 <a href="./README.md">English Version — Read in English</a></h2>

<div align="center">
  <img src="packaging/icon-cloak-picker.png" width="88" height="88" alt="NoTrace Browser 应用图标" />
  <h1>NoTrace Browser</h1>
  <p><strong>基于 Rust 与 Tauri 打造的 macOS 原生多账号浏览器工作台——账号级物理指纹隔离、内置带认证 SOCKS5/HTTP 代理中继、Web Worker 时区对齐与 AES-256-GCM 加密备份，摆脱每月 $50–$300 的笨重 Electron 订阅壳。</strong></p>

  <p>
    <a href="https://github.com/GravityPoet/notrace-browser/releases/latest"><img src="https://img.shields.io/github/v/release/GravityPoet/notrace-browser?style=flat-square&color=2563eb" alt="最新版本" /></a>
    <a href="#极简上手"><img src="https://img.shields.io/badge/platform-macOS%2012%2B-111827?style=flat-square&logo=apple&logoColor=white" alt="macOS 12+" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Source--Available-334155?style=flat-square" alt="源码可见许可" /></a>
  </p>

  <p>
    <a href="#极简上手"><strong>macOS 三步上手</strong></a> ·
    <a href="https://github.com/GravityPoet/notrace-browser/releases/latest">查看最新源码发布</a> ·
    <a href="#信任边界与商业授权">商业授权咨询</a>
  </p>
</div>

```mermaid
flowchart LR
    A["Cloak Picker 桌面端 / cloak CLI"] --> B["固定 Seed + 独立账号沙盒"]
    B --> C["内置 Rust 代理中继<br/>(SOCKS5 认证 / HTTP / HTTPS)"]
    B --> D["双源共识 GeoIP 校验<br/>(主页面 + Web Worker 时区)"]
    C --> E["macOS 签名指纹内核<br/>(Chromix 152 或 CloakBrowser)"]
    D --> E
    E --> F["AI · Web3 · 社媒 · 跨境电商"]
```

---

## 为什么选 NoTrace Browser？

普通 Chrome 多开（Profiles）或各类 WebView 套壳，看似分开了 Cookie，底层却共享完全相同的硬件指纹、GPU 渲染器与系统本地时区——多账号一登录就被关联，轻则无限验证码，重则直接限权封号。市面上的商业指纹浏览器能解决一部分隔离问题，却往往绑定 **每月 $50–$300+ 的高昂订阅费**、吃内存的 Electron 壳，以及完全无法审计的云端同步。

**NoTrace Browser 用 Rust + Tauri 把整套多账号编排控制面留在你自己的 Mac 本机。** 每个账号拥有不可变身份 ID、独立固定 Seed、专属代理中继与本地加密备份；客户端源码完全可见，把关键账号交出去之前，你可以亲眼审阅每一行逻辑。

| 对比维度 | NoTrace Browser | 普通 Chrome 多开 | 商业指纹浏览器 SaaS |
| :--- | :--- | :--- | :--- |
| **桌面形态与流畅度** | **macOS 原生 Rust + Tauri** | 普通浏览器窗口 | 笨重的 Electron 多开壳 |
| **环境与硬件指纹隔离** | **内核原生 Seed + 版本化身份契约** | 仅隔 Cookie（共享主机指纹） | 支持（闭源黑盒实现） |
| **Web Worker 时区对齐** | **主线程 + Worker 同步（`--fingerprint-timezone` + `TZ`）** | 暴露本机真实时区 | 表现不一，常漏掉 Worker |
| **带密码认证的 SOCKS5** | **内置 Tokio + Rustls 中继，退出自动回收** | 需装脆弱第三方插件 | 支持 |
| **本地加密工作区备份** | **流式 AES-256-GCM `.ntrace` 归档** | 手动拷目录 | 多绑定厂商云端 |
| **透明度与长期成本** | **源码可见；可选 BSD-3-Clause Chromix 152 或 CloakBrowser** | 免费，但账号关联风险极高 | **每月 $50–$300+** |

> **不适合谁：** 如果你需要 Windows/Linux 图形端、想要免编译的云端托管 SaaS，或指望任何工具承诺“永久零验证码”（实测结果始终受内核版本、代理质量与目标站点风控变化影响），请不要选它。

---

## 三个真正改变日常体验的核心能力

### 1. 内核原生隔离，告别厂商单席位锁死
- **你能立刻得到什么：** 在一台 Mac 上同时跑多个真实独立浏览器会话，每个账号绑定不可变身份和自洽硬件模板（不提供会拼出矛盾指纹的散装滑杆），并支持签名候选升级与一键原子回滚。
- **底层依据：** 既可直接搭配开源 BSD-3-Clause **[Chromix 152.0.7977.82](https://github.com/xiaozhou26/Chromix/releases/tag/v152.0.7977.82)** ARM64 独立内核（无厂商席位服务与单会话限制），也可编排用户单独获取的 **CloakBrowser** 内核（兼容矩阵见 [`packaging/cloakbrowser-compatibility.json`](packaging/cloakbrowser-compatibility.json)）。
- **明确边界：** 正常启动默认采用 native-first（不向网页注入侵入式 `Function.prototype.toString` 劫持）。更换不同内核即使 Seed 相同也会改变部分网站可见指纹。

### 2. 内置 Rust 多线程代理中继 + 双源共识出口校验
- **你能立刻得到什么：** 给账号填上 `socks5://user:pass@host:port`、`http://` 或 `https://` 代理就能直接拉起隔离窗口——不用装插件、不留僵尸进程、不在出口切换后悄悄错配时区。
- **底层依据：** `cloak-core` 内嵌基于 **Tokio + Rustls** 的代理中继守护进程，启动时随机绑定本机端口并握手验收，浏览器退出后自动清理。每次启动及点击“检查出口”都会沿当前路由并行查询 `ipwho.is`、`ipinfo.io`、`geojs.io`（4 秒超时、不沿用过期缓存），要求 **3 源至少 2 源达成共识**后才对齐公网 IP、国家、ASN 与主页面/Worker 时区。
- **明确边界：** 单源返回或结果冲突时不会偷偷套用自动设置；已经打开的浏览器需重新启动才会生效新时区。

### 3. 为 macOS 高频运维而生：AES-256-GCM 备份、稳定 TCC 与 Codex OAuth Broker
- **你能立刻得到什么：** 换机或重装把全部账号打包成一个本机加密文件安全迁移；麦克风、摄像头与蓝牙 Passkey 权限不反复弹窗；多号 ChatGPT/Codex OAuth 授权自动保活且绝不撞坏轮换令牌。
- **底层依据：**
  - **`.ntrace` 加密备份：** 按 1 MiB 分帧使用 **AES-256-GCM** 认证加密（`scrypt` 派生密钥，口令不落盘），导入前完整校验 SHA-256 清单、预览重名冲突，并以原子重命名提交、失败自动回滚。
  - **macOS 原生权限与持久图标：** 为本机 `-notrace` 运行副本注入隐私描述并使用持久身份签名，减少系统授权反复打断；写入 Finder 级自定义绿色图标，内核更新不丢失。
  - **Codex OAuth 保活与无头 Broker：** 记录唯一刷新权威（`notrace` / `codex` / `cpa` / `cockpit` / `broker`），防止多个工具并发消耗同一 `refresh_token`；支持显式切换授权账号、官方重置卡核销，以及一键向 Cockpit / CPA 投递只读 `access_token`（详见 [`docs/NOTRACE-BROKER.md`](docs/NOTRACE-BROKER.md)）。
- **明确边界：** 备份口令丢失无法找回；macOS 仍要求用户亲自点击批准第一次系统蓝牙弹窗。

---

## 极简上手

**前置要求：** `macOS 12+`（独立 Chromix 内核需 Apple Silicon）、`Xcode Command Line Tools`、`Rust 稳定版`、`Node.js 20+` 与 `npm`。无需私有签名证书（未配置本地证书时安装脚本会自动回落为 ad-hoc 签名）。

### 第一步：克隆仓库并安装 Cloak Picker 与 `cloak` CLI
```bash
git clone https://github.com/GravityPoet/notrace-browser.git
cd notrace-browser
./packaging/install-cloak-picker-app.sh
```
脚本会自动编译 Tauri 桌面工作台与内置 `cloak` 命令行工具，并安装到 `/Applications/Cloak Picker.app`。

### 第二步：安装并激活一个指纹浏览器内核
**方案 A — 开源 BSD-3-Clause Chromix 152（Apple Silicon，无厂商单席位限制）：**
```bash
./packaging/install-independent-engine.sh
./packaging/rollback-chromium.sh 152.0.7977.82-notrace
```
*（若本机已有 CloakBrowser 账号并准备迁移，请先退出浏览器与 Picker，改用 `./packaging/switch-independent-engine.sh activate`，脚本会先完整快照并校验整个 `Accounts` 目录再原子切换。）*

**方案 B — 单独获取 CloakBrowser 内核：**
按 [CloakBrowser 官方安装说明](https://github.com/CloakHQ/CloakBrowser#install) 下载内核到 `~/.cloakbrowser/chromium-*`，随后通过 `./packaging/update-chromium.sh` 验收并生成本机 `-notrace` 副本（或用 `./packaging/rollback-chromium.sh --list` 查看并选中已安装版本）。

### 第三步：自检并启动你的第一个隔离账号
```bash
"/Applications/Cloak Picker.app/Contents/MacOS/cloak" self-check
"/Applications/Cloak Picker.app/Contents/MacOS/cloak" account create demo-01
"/Applications/Cloak Picker.app/Contents/MacOS/cloak" launch demo-01
```

预期输出：
```text
account : demo-01
seed    : 847291034
status  : active
group   : -
mark    : -
profile : /Users/<你的用户名>/Library/Application Support/NoTrace Browser/Accounts/demo-01
region  : -
locale  : off
proxy   : direct
launched: demo-01 (pid 48210)
engine  : Chromium 152.0.7977.82
timing  : preflight 312 ms + launch 184 ms
proxy   : direct
exit ip : <当前出口 IP>
```

也可以直接打开图形界面管理账号：
```bash
open -a "Cloak Picker"
```

> **快速排障：** 若启动提示运行时来源校验未通过，先运行 `"/Applications/Cloak Picker.app/Contents/MacOS/cloak" self-check --json` 检查 `current` 与 `current.sha256`，再用 `./packaging/rollback-chromium.sh --list` 确认并重新指向已校验版本。

---

## 谁最适合立刻用上它

- **AI / Codex 多号重度用户：** 稳定隔离多个 ChatGPT / Codex 账号环境，支持一键安全切换授权身份、后台定时续期，并与 CPA / Cockpit 协作而不撞坏 `refresh_token`。
- **多账号业务操作者（Web3 / 跨境电商 / 社媒运营）：** 甩掉每月 $50–$300 的卡顿 Electron 订阅，在一台 Mac 上用原生速度管理分组、标签、独立代理出口与加密迁移。
- **重视安全与可控性的研发团队 / 独立开发者：** 源码透明可审计，全套 `cloak ... --json` CLI 可直接接入自动化脚本，敏感数据全部加密留在本机。

---

## 信任边界与商业授权

- **源码可见，保留所有权利：** 本仓库中的 NoTrace Browser 源码与原创资源采用[源码可见、保留所有权利](LICENSE)方式公开，供审阅与评估。未经版权方事先书面许可，不得复制、修改、再分发、转授权或商业销售。
- **严格的第三方内核边界：** 本仓库**不打包、不上传、不再分发** CloakBrowser 二进制内核。上游 MIT wrapper 与 CloakBrowser 二进制条款由 [CloakHQ 官方许可](https://github.com/CloakHQ/CloakBrowser/blob/main/BINARY-LICENSE.md)独立管辖；独立 Chromix 152 内核保留其上游 BSD-3-Clause 声明。完整发布门禁见 [`docs/RELEASE-CONTRACT.md`](docs/RELEASE-CONTRACT.md)。
- **商业授权、团队部署与定制构建：** 如果你的团队或企业需要商业使用授权、内部签名分发版本、定制集成或专属技术支持，欢迎通过 [GitHub Issues](https://github.com/GravityPoet/notrace-browser/issues/new?title=Commercial+Licensing+Inquiry) 提交商业授权咨询，或通过 [`@GravityPoet`](https://github.com/GravityPoet) 联系作者。

---

## 完整技术参考（按需展开）

<details>
<summary><strong>1. <code>cloak</code> 命令行完整速查表</strong></summary>

全部账号与授权工作流均可通过 `/Applications/Cloak Picker.app/Contents/MacOS/cloak`（或 `cargo run -p cloak-cli -- ...`）脚本化执行。

| 命令 | 语法 | 说明 |
| :--- | :--- | :--- |
| **列出活跃账号** | `cloak account list [--json]` | 查看全部活跃账号及 Seed、分组、标记、区域、语言和代理状态。 |
| **列出回收站** | `cloak account list-trashed [--json]` | 查看已软删除的回收站账号。 |
| **创建账号** | `cloak account create <name> [--json]` | 创建独立沙盒目录并生成固定随机 Seed。 |
| **重命名账号** | `cloak account rename <old> <new> [--json]` | 修改显示名称，保留不可变 `profile_id` 与指纹 Seed。 |
| **移入回收站** | `cloak account delete <name>` | 软删除账号（回收站内仍可临时启动查看，关闭后保持在回收站）。 |
| **彻底删除** | `cloak account purge <name>` | 永久擦除账号目录及其私有 OAuth 授权目录。 |
| **恢复账号** | `cloak account restore <name> [--json]` | 将回收站账号恢复为活跃状态。 |
| **配置代理** | `cloak account set-proxy <name> [url] [--clear] [--json]` | 绑定或清空 `SOCKS5` / `HTTP` / `HTTPS` 上游代理。 |
| **设置预期区域** | `cloak account set-region <name> [code] [--clear] [--json]` | 设置地理区域标签，供启动出口核验对照。 |
| **设置分组** | `cloak account set-group <name> [group] [--clear] [--json]` | 将账号归入 Picker 管理分组。 |
| **设置标记** | `cloak account set-mark <name> [note] [--color COLOR] [--clear] [--json]` | 添加带颜色的提醒标记与最长 24 字符备注。 |
| **语言跟随开关** | `cloak account toggle-locale <name> [--json]` | 开启或关闭随出口 IP 自动对齐 `Accept-Language`。 |
| **查看详情** | `cloak account show <name> [--json]` | 输出该账号的完整元数据配置。 |
| **启动实例** | `cloak launch <name> [--dry-run] [--skip-geo] [--json]` | 启动账号浏览器（`--dry-run` 仅打印启动参数，不拉起进程）。 |
| **授权状态** | `cloak auth status <name>` | 查看当前账号的 OAuth 授权与刷新权威状态。 |
| **授权登录 / 续期** | `cloak auth login <name>` / `cloak auth refresh <name>` | 发起官方 Codex OAuth 登录，或续期到期窗口内的 NoTrace 授权。 |
| **设置刷新权威** | `cloak auth authority <name> <notrace\|codex\|cpa\|cockpit\|broker>` | 声明由哪个应用负责刷新令牌，避免多端并发撞坏 `refresh_token`。 |
| **推送至 Broker** | `cloak auth broker-push <name> --endpoint <url>` | 将本机授权推送至 `notrace-broker`（需设置 `NOTRACE_BROKER_ADMIN_KEY`）。 |
| **批量检查续期** | `cloak auth refresh-all` | 扫描活跃与回收站账号，仅刷新进入到期窗口的 NoTrace 自管授权。 |
| **环境自检** | `cloak self-check [--json]` | 校验当前内核 `current.sha256`、代码签名与伴侣扩展路径。 |

兼容启动脚本支持传入可选目标网址（默认打开 `https://chatgpt.com/`，参数直传 Chromium 不做 shell 拼接）：
```bash
./packaging/launch-account.sh <name> [https-url]
```

</details>

<details>
<summary><strong>2. 指纹机制、签名更新候选链与实机审计命令</strong></summary>

### 身份契约与内核策略
- **版本化身份契约：** 每个账号保存 `.cloak-profile.json` 及两份私有备份副本（损坏自动修复），锁定不可变 `profile_id`、永久环境编号、`hardware_profile_id`、固定 GPU bucket、渲染身份版本与实际内核版本。
- **Native-First 原则：** 现代 CloakBrowser（`148.0.7778.215.3`、`151`–`156`）与 Chromix `152` 直接采用内核原生 GPU 与 UA-CH 身份，不再额外叠加破坏高熵提示的 `--user-agent` 或外部 renderer 覆盖。旧版页面级 Canvas/Audio 噪声钩子默认关闭，仅在显式设置 `CLOAK_COMPANION_PAGE_SPOOF=1` 时启用。
- **WebRTC 处理：** CloakBrowser 版本通过 `--fingerprint-webrtc-ip` 呈现配置出口 IP；独立 Chromix 152 使用 `disable_non_proxied_udp` 阻止绕过代理的 UDP 泄露（依赖 UDP 的实时音视频需站点支持 TCP/TURN）。
- **签名候选更新与原子回滚：** 更新器锁定官方 MIT wrapper `0.7.3`（SHA256 + Ed25519 清单验签），绝不改写 wrapper 来源缓存，仅生成本地签名的 `-notrace` 运行副本，精确拦截已知回归版本（如 macOS `150.0.7871.114.3`），通过本地与有头门禁后原子切换 `current`；若已启用独立 Chromix 内核，定时更新器会校验并保留该选择，不会静默切回单席位内核。

```bash
# 只读演练更新决策
DRY_RUN=1 ./packaging/update-chromium.sh

# 安装每日候选检查，或在关闭所有浏览器窗口后运行有头门禁并提升候选
./packaging/install-updater.sh
CLOAK_UPDATE_LIVE_GATE=1 ./packaging/update-chromium.sh

# 查看或原子切换已保留的任意已验收内核版本
./packaging/rollback-chromium.sh --list
./packaging/rollback-chromium.sh <版本号>
```

### 自动化验证与有头实时审计
外部站点检测结果属于特定时点的实测观察，更换内核或代理后建议重新运行：

```bash
# 兼容矩阵、隐私契约与签名 macOS 原生 Picker E2E
node packaging/audit-cloakbrowser-compatibility.mjs
./packaging/verify-challenge-contract.sh
./packaging/test-picker-native-e2e.sh

# 独立 Chromix 三会话隔离、Canvas 区分与重启稳定性验收
node selftest/run-independent-multisession.mjs

# 通过真实代理出口执行有头指纹审计
node selftest/run-live-challenge-audit.mjs --headed --proxy-server http://127.0.0.1:7897 --site browserscan --site creepjs
```

</details>

<details>
<summary><strong>3. <code>.ntrace</code> 加密备份规格、OAuth Broker、目录映射与已知限制</strong></summary>

### 加密工作区备份（`.ntrace`）
在 Cloak Picker 工具栏点击 **工作区备份** 即可导出或恢复：
- **备份范围：** 包含全部活跃与回收站账号目录，以及分组/账号顺序、折叠与隐藏状态、侧栏宽度和自定义标记；排除单独安装的浏览器内核及可重建缓存/中继目录。
- **加密与安全校验：** 按 1 MiB 分帧流式写入 **AES-256-GCM** 认证密文，密钥由 `scrypt`（`N=32768`、`r=8`、`p=1`）派生；口令需 12–1024 字符且永不落盘。导入预览前完整验签并校验所有文件 SHA-256，拒绝路径穿越、符号链接与重复不可变 `profile_id`，支持同磁盘暂存原子提交与失败回滚（上限：2,000 个账号、500,000 个条目、单文件 64 GiB、总量 1 TiB）。

### 无头 OAuth Broker 与定时保活
- 运行 `./packaging/install-auth-refresh.sh` 安装 macOS LaunchAgent（登录时与每 24 小时检查一次，仅在到期前 36 小时窗口内刷新 NoTrace 自管授权；卸载运行 `./packaging/uninstall-auth-refresh.sh`）。
- 如需部署无头刷新权威服务、SSH 故障切换隧道、官方重置卡核销及一键向 Cockpit Tools / CPA 投递只读凭据，请参阅 [`docs/NOTRACE-BROKER.md`](docs/NOTRACE-BROKER.md)。

### 运行时路径与可选增强
- **Cloak Picker 桌面端：** `/Applications/Cloak Picker.app`
- **日常 PWA 快捷应用：** `~/Applications/Chromium Apps.localized/NoTrace Browser.app`（执行 `./packaging/set-pwa-icon.sh` 锁定全画幅绿色 Dock 图标）
- **wrapper 来源缓存：** `~/.cloakbrowser/chromium-<version>[-pro]/Chromium.app/Contents/MacOS/Chromium`
- **本机 TCC 运行副本：** `~/.cloakbrowser/chromium-<version>[-pro]-notrace/Chromium.app/Contents/MacOS/Chromium`（需修复 TCC 声明时可幂等运行 `./packaging/patch-chromium.sh`）
- **多账号隔离目录：** `~/Library/Application Support/NoTrace Browser/Accounts/<name>`
- **伴侣扩展（可选手动加载）：** 如需在独立窗口中手动控制出口 IP 时区同步，可在 `chrome://extensions` 开启开发者模式后加载 `extension/cloak-companion/`。

### 已知限制与避坑说明
- **首次蓝牙 / Passkey 授权：** macOS 要求用户亲自点击批准第一次蓝牙授权；使用持久签名证书后，后续新建账号与同证书内核更新不会反复弹窗，ad-hoc 签名在重编后可能需要重新批准一次。
- **内置网页翻译不可用：** ungoogled-chromium 剥离了 Google 网络端点（`chrome.9oo91e.qjz9zk`），右键内置翻译会失败；请改用已解压的第三方翻译扩展。
- **独立 PWA 图标启动限制：** 从 Dock/Launchpad 直接点开的单个 PWA 无法接收 `--proxy-server` 等运行参数；需要严格代理与指纹隔离时请从 **Cloak Picker** 或 `cloak launch` 启动。

</details>

---

<p align="center">
  准备摆脱高价卡顿的 Electron 订阅壳，换回真正属于你的 macOS 原生工作台？<br/>
  <a href="#极简上手"><strong>三步编译并启动第一个隔离账号 ↑</strong></a> · <a href="https://github.com/GravityPoet/notrace-browser/releases/latest"><strong>查看 v0.1.2 源码发布</strong></a>
</p>
