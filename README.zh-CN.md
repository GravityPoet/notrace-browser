# NoTrace Browser

[English](README.md) | [简体中文](README.zh-CN.md)

NoTrace Browser 是一个源码可见、专注 macOS 的编排与多账号管理客户端，用于启动用户单独安装的 **CloakBrowser C++ 补丁 Chromium 内核**。本仓库包含原生选择器、CLI、账号目录隔离、代理中继、伴侣扩展和打包脚本；不包含、也不重新分发 CloakBrowser 二进制内核。

> [!IMPORTANT]
> **NoTrace 客户端、官方 wrapper 与浏览器内核的分发条款彼此独立。** 请通过 CloakBrowser [官方仓库](https://github.com/CloakHQ/CloakBrowser)、[官方 Releases](https://github.com/CloakHQ/CloakBrowser/releases) 或 [官网](https://cloakbrowser.dev/) 获取。上游目前以 MIT 许可发布 wrapper；经验证的免费 GitHub key 可获取最新 keyed 二进制，但限制为单会话，无 key 路径仍使用较旧版本。这不等于二进制已经开源。NoTrace 本身采用[源码可见、保留所有权利](LICENSE)的许可；三者的准确边界和发布门禁见[许可证与发布契约](docs/RELEASE-CONTRACT.md)。

---

## 💡 为什么选择 NoTrace Browser？

现代 Web 应用、AI 平台和各类在线服务采用了极其严格的风控与机器人检测机制（如 Cloudflare Turnstile、FingerprintJS 和 CreepJS 等），用来持续跟踪用户的硬件指纹与 IP-时区一致性。

当您使用普通的浏览器多开（例如 Chrome Profiles）或原生 WebView（如 Tauri、WKWebView）管理多个账号时，它们**实际上都在共享相同的物理设备指纹、进程环境和系统本地时区**。这极易导致您的多个账号被关联判定为“同设备同用户多开”，从而频繁触发验证码（CAPTCHA）、账号限制甚至被永久封号。

NoTrace Browser 通过为每个账号分配**稳定 Seed、独立 Profile 目录和可选的专属网络出口**，降低账号之间意外共用环境的概率。

```mermaid
graph TD
    A[Cloak Picker 账号选择器 / CLI] -->|携带特定 Seed & 代理启动| B(NoTrace 账号配置文件)
    B -->|C++ 底层指纹补丁| C[伪装的 Canvas, WebGL, Audio 与 Client Hints]
    B -->|内置代理中转| D[独享且带认证的 SOCKS5 出口]
    B -->|TZ 环境变量 + 引擎时区参数| E[主页面与 Worker 一致的 Intl 时区]
    B -->|具备 TCC 声明的签名引擎| F[麦克风语音输入 / 蓝牙 Passkey 登录]
    D -->|目标网络| G[目标网站 / AI / Web3 / 社交 / 电商]
```

### ⚡ 功能横向对比

| 功能特性 | NoTrace Browser | 普通 Chrome 多开 (Profiles) | 收费的指纹浏览器 |
| :--- | :---: | :---: | :---: |
| **数据与 Cookie 隔离** | **是** (完全独立的沙盒目录) | **是** (Cookie 隔离) | **是** (独立环境沙盒) |
| **C++ 物理指纹伪装** | **是** (自动随机化 WebGL/Canvas/Audio) | **否** (泄漏真实主机硬件指纹) | **是** (通常需要昂贵的订阅费) |
| **Web Worker 时区对齐**| **是** (深度对齐代理出口 IP 的时区) | **否** (泄漏操作系统的真实时区) | **情况不一** (常漏掉 Workers) |
| **带密码认证的 SOCKS5** | **是** (内置自动 relay 代理守护进程) | **否** (需要第三方慢速插件) | **是** |
| **系统原生桌面体验** | **是** (PWA 模式 + 权限/沙盒修护) | **否** (普通的浏览器窗口) | **否** (笨重的 Electron 多开壳) |
| **使用成本** | **NoTrace 源码可见；CloakBrowser 内核单独分为免费 / Pro** | **免费** (但多开 AI 账号风险极大) | **收费** (每月 $50–$300+ 不等) |

---

## 🛡️ 隐私防关联与检测绕过机制

NoTrace Browser 将 CloakBrowser 的源代码级内核补丁、伴侣扩展和按账号启动配置组合使用。这些机制用于降低账号关联信号；实际结果仍取决于具体内核版本、代理质量、网络路径和目标站点持续变化的检测逻辑。

正常启动采用 **native-first**：依赖 CloakBrowser 内核与稳定 Seed，不向所有网页注入 Navigator/Canvas/Audio hook，也不修改页面的 `Function.prototype.toString`。旧的页面级伪装仅用于兼容对比，可通过 `CLOAK_COMPANION_PAGE_SPOOF=1` 显式启用；严格 Bot 检测场景不建议开启。

### 1. WebGL/GPU 渲染器伪装
旧版 macOS 145 内核继续使用其所需的 Seed 稳定 Apple Metal 兼容参数。已修复的 macOS `148.0.7778.215.3` 发行版与 CloakBrowser 150 及以上版本以引擎原生 GPU 身份为准，NoTrace 不再把外部 renderer 覆盖叠加到这些源代码级补丁上。

### 2. WebRTC IP 泄露物理隔离
利用 CloakBrowser 底层的 `--fingerprint-webrtc-ip` 参数，NoTrace 会请求受支持的内核版本在 WebRTC candidate 中呈现已配置的代理出口 IP。浏览器、网络和代理行为仍可能影响泄漏测试，每次更换内核或代理后都应重新运行实时审计。

### 3. UA 与客户端提示 (Client Hints) 一致性
如果只修改 User Agent 却不改 Client Hints，会产生版本一致性矛盾。NoTrace 为 macOS 145 和较早的 148 修订保留显式 UA、品牌和平台参数；已修复的 `148.0.7778.215.3` 发行版与 CloakBrowser 150 及以上版本按上游对应指导使用引擎原生身份。显式启用伴侣请求头规则时，也只生成浏览器原本会主动发送的低熵提示，不把高熵提示强塞给所有请求。macOS 145 内核仍会返回空 `bitness`，实时审计会明确报告该上游限制。

每个账号还拥有版本化身份契约：不可变 `profile_id`、永久环境编号、`hardware_profile_id`、固定 GPU bucket、渲染身份版本、真实内核版本和真实浏览器引擎版本。Picker 只保留两种内部一致模板：受支持新内核使用“本机原生”，旧内核使用“稳定多账号”兼容模板；不向用户暴露会把 CPU、GPU、屏幕和 UA 组合成矛盾身份的独立滑杆。

### 4. 可选的旧版 Canvas 与 Audio 噪声扰动
以下页面 hook 仅在 `CLOAK_COMPANION_PAGE_SPOOF=1` 时启用；默认由内核 Seed 负责原生指纹隔离。

- **Canvas 噪声**：如果持续扭曲 Canvas 画布会导致网页图像绘制异常。NoTrace 仅在网页调用 `toDataURL` 和 `toBlob` 导出图像时拦截，临时为 8 个像素注入微小的 Seed 颜色偏置，提取数据后**立刻恢复像素原状**。这会产生按账号区分、对同一 Seed 稳定的输出，且不会故意改变可见画布。
- **Audio 噪声**：拦截 `OfflineAudioContext.startRendering` 生成的音频信号，并在返回的 `AudioBuffer` 采样点中，按特定步长注入 $10^{-7}$ 级别的微小偏置，从而干扰 Audio 唯一指纹。

### 5. Web Worker 级时区物理同步
普通插件无法将时区脚本注入到 Web Workers 线程中运行。NoTrace 在启动时同时应用 `--fingerprint-timezone` 参数与 `TZ` 环境变量，使受支持的内核版本能够对齐主页面与 Web Workers 的时区。

### 6. 旧版页面 hook 的掩码（仅显式启用时）
- 将所有劫持逻辑隐藏于 Proxy 之下，并修改 `Function.prototype.toString`，使每一个被 hook 的原生函数仍然返回 `[native code]`。
- 插件**不会**在 `window` 上留下任何属性。掩码状态保存在闭包里，调用方通过被 patch 的 `toString` 本身取回，因此没有任何页面全局变量可以指认本产品、关联共用它的多个账号，或把掩码关掉。

---

## ⚙️ 内置 Rust 多线程代理中转守护程序

Chromium 自身并不原生支持带有用户名密码认证的 SOCKS5 代理 (`socks5://user:pass@host:port`)。

NoTrace Browser 在 CLI 内部直接集成了一个用 Rust (基于 Tokio 与 Rustls 库) 编写的**多线程代理中转守护进程 (Proxy Relay)**。
- **自动生命周期管理**：当拉起配置了认证代理的账号时，CLI 会自动在后台开启该代理中转，随机绑定一个本地空闲 TCP 端口，通过 Socks5 握手自检成功后引导浏览器连接该端口。
- **零资源泄漏**：主进程退出时，Relay Supervisor 会自动销毁后台中转程序，防止残留进程占用系统端口和套接字。
- **支持协议**：SOCKS5 (无认证 / 用户名密码认证)、HTTP 以及 HTTPS (使用 Rustls 的 TLS 隧道)。

---

## 🛠️ `cloak` 命令行管理工具箱

NoTrace Browser 的每个账号工作区都可以通过编译生成的 `cloak` 命令行工具实现完全的自动化管理。

| 子命令 | 语法结构 | 描述 |
| :--- | :--- | :--- |
| **列出活跃账号** | `cloak account list [--json]` | 列出所有处于活跃状态的账号，展示 Seed 种子和代理配置。 |
| **列出回收站** | `cloak account list-trashed [--json]` | 列出已被移入回收站（软删除）的账号目录。 |
| **创建账号环境** | `cloak account create <name> [--json]` | 创建一个新的隔离账号工作区，生成并锁定独立的 Seed 指纹。 |
| **重命名账号** | `cloak account rename <old> <new>` | 重命名账号，同时安全继承其稳定的 Seed 和数据，不影响指纹。 |
| **软删除账号** | `cloak account delete <name>` | 安全将账号工作区移至回收站，可随时还原。 |
| **硬删除账号** | `cloak account purge <name>` | 永久从磁盘中擦除账号文件夹的全部数据。 |
| **还原账号** | `cloak account restore <name>` | 将处于回收站的账号恢复为活跃状态。 |
| **设置出口代理** | `cloak account set-proxy <name> [url] [--clear]`| 为账号绑定指定的代理服务器 (SOCKS5/HTTP/HTTPS)。 |
| **设置区域约束** | `cloak account set-region <name> [code] [--clear]`| 绑定地理区域标识，防止国家/时区对齐出现偏差。 |
| **设置账号分组** | `cloak account set-group <name> [group] [--clear]`| 将账号归入特定的分组，方便批量管理。 |
| **设置账号标记** | `cloak account set-mark <name> [note] [--clear]`| 为账号添加红色圆圈提醒和可选的 24 字符备注；使用 `--clear` 可取消。 |
| **语言跟随开关** | `cloak account toggle-locale <name>` | 开启/关闭让浏览器的 Accept-Language 等随出口 IP 自动同步。 |
| **显示账号配置** | `cloak account show <name> [--json]` | 打印账号环境的所有详细元数据配置。 |
| **启动浏览器实例**| `cloak launch <name> [--dry-run] [--skip-geo]`| 带指纹参数拉起实例。`--dry-run` 仅输出最终组装的启动 flags。 |
| **环境自我诊断** | `cloak self-check [--json]` | 校验 CloakBrowser 内核完整性、签名以及插件目录是否准备就绪。 |

### ChatGPT / Codex OAuth 授权保活

Picker 的账号详情页可以连接官方 Codex OAuth。NoTrace 只刷新自己发起并保存的授权，按每天检查、访问令牌到期前 36 小时续期；不会把 ChatGPT 网页 Cookie 当成 OAuth 凭据。活跃账号和回收站账号都参与到期检查，彻底删除账号时对应的私有 OAuth 目录也会一并清理。

同一邮箱在官方 Codex、CPA、Cockpit 中可能是不同的授权链。为避免轮换型 `refresh_token` 被多个程序同时使用，授权状态会记录刷新权威；登记为外部应用后，NoTrace 会停止自动和手动刷新。可用 CLI 显式切换：

```bash
cloak auth status <账号>
cloak auth authority <账号> cockpit   # 由 Cockpit 负责这条授权链
cloak auth authority <账号> notrace    # 外部应用停止刷新后，切回 NoTrace
cloak auth refresh-all                 # 只检查到期窗口，不做无条件轮换
```

账号环境名称与 OAuth 授权身份是两层信息。重命名“雨欣”这类本地环境只会改显示名称，环境编号和现有授权绑定会保留。已授权环境会一直显示 **切换授权账号**，不需要先授权失败一次。点击后确认，系统会归档本机/Broker 授权和 CPA access-only 投影，再打开新的 OAuth 授权页；如果普通重新授权时选中了不同账号，也会提示进入这个切换流程。浏览器环境、代理、备注和本地名称都会保留。CPA 中仍含 `refresh_token` 的外部凭据不会被自动覆盖，界面会要求先处理该外部刷新者。邮箱变化但 `account_id` 未变化时，按同一授权身份处理，不要求清理旧授权。点击 **暂停 CPA 同步** 会从 CPA 删除 NoTrace 托管的 access-only 对象；只有再次点击 **同步到 CPA** 才会重新创建并恢复自动同步。

安装 Picker 后，可运行 `packaging/install-auth-refresh.sh` 安装 macOS LaunchAgent。它在登录时和每 24 小时调用一次 App 内已签名的“授权续期后台任务”，但只有到期窗口内的 NoTrace 授权才会实际刷新；重新签名/安装 Picker 时会自动重载既有任务，避免 launchd 缓存旧 CDHash 而报 `OS_REASON_CODESIGNING`。`packaging/uninstall-auth-refresh.sh` 可移除该任务。NoTrace 不会直接修改 Cockpit 的 SQLite、Keychain 或 sidecar 凭据，也不会把刷新成功误报成 CPA/Cockpit 已完成导入。

## 🔐 加密工作区备份与恢复

点击 Cloak Picker 工具栏的 **工作区备份**，即可导出或恢复一个 `.ntrace` 文件。备份包含活跃账号、回收站账号的完整目录，以及 Picker 的分组/账号顺序、折叠与隐藏状态、侧栏宽度和自定义标签；不会打包单独安装的浏览器内核，也不会保存可重建的浏览器缓存、relay 和 companion 运行目录。

- 数据按 1 MiB 分帧流式写入，每帧独立使用 AES-256-GCM 认证加密；密钥由 scrypt（`N=32768`、`r=8`、`p=1`）派生。口令要求 12–1024 个字符，不落盘且无法找回。
- 加密清单记录每条可移植路径、文件大小、SHA-256 摘要、永久身份 ID 和环境编号。导入预览出现前，会完整认证归档并重新计算所有文件摘要。
- 路径穿越、符号链接、重复身份、未声明数据、截断、尾随数据和超限归档都会被拒绝。当前上限为 2,000 个账号、500,000 个条目、单文件 64 GiB、总数据 1 TiB。
- 名称冲突会生成可编辑的重命名建议；环境编号冲突会自动重新分配；相同不可变 `profile_id` 已存在时则阻止重复克隆同一身份。
- 恢复先解密到同磁盘隔离暂存区，再通过原子重命名提交。多账号提交中途失败时，会回滚已经移动的账号，绝不覆盖本机已有账号目录。
- 长时间扫描、校验和加解密可在对话框内安全取消；核心会在有界分块之间检查取消信号并删除临时产物。进入很短的原子提交阶段后则允许提交完成，不会在重命名中途强杀。

每个账号目录都包含 `.cloak-profile.json` 和两份私有备份副本；主文件或备份损坏时会自动用有效副本修复。永久环境编号在重命名后保持不变并显示于账号详情，但不会在 Dock 图标上显示数字角标。

### 独立指纹内核与多会话（2026-10-05）

本机可选择 BSD-3-Clause 开源的 [Chromix 152.0.7977.82](https://github.com/xiaozhou26/Chromix/releases/tag/v152.0.7977.82)，不使用 CloakBrowser 的许可或席位服务。这不是破解旧二进制，而是替换指纹内核；原 CloakBrowser 版本和许可证文件均保留。候选压缩包固定 SHA-256，安装后校验主程序及 Framework 哈希、版本、签名和 TCC 声明。

```bash
cd "$(git rev-parse --show-toplevel)" && bash packaging/install-independent-engine.sh
cd "$(git rev-parse --show-toplevel)" && bash packaging/install-cloak-picker-app.sh
cd "$(git rev-parse --show-toplevel)" && bash packaging/switch-independent-engine.sh activate
```

切换前须退出浏览器和 Picker。激活脚本会完整克隆并逐文件核对 `Accounts`，保存旧指针后原子切换；已激活时重复运行不会再切换。它保留账号 Seed 和存储，但更换指纹算法、GPU 模板和 Chromium 版本会改变部分网站可见指纹，不保证与旧内核字节级相同。正式启动仍走 LaunchServices；独立内核不读取/发送许可 key，不受单席位限制，也不关闭 Chromium sandbox。

- 已接入原生 Seed / Canvas 指纹、按账号固定的 Apple GPU 模板、主线程与 Worker 时区、8 核 / 8 GiB 模板，以及与真实 152 版本一致的 UA / UA-CH。原生 UA-CH 保留，不传入会清空高熵提示的原始 `--user-agent`；该内核的品牌参数为 `Google Chrome`，不能沿用旧内核的 `Chrome` token。
- WebRTC 使用 `disable_non_proxied_udp` 防止绕过代理，不声称支持旧内核的出口 IP 改写；依赖 UDP 的实时通话需站点支持 TCP/TURN。Audio 保持原生，两个 Seed 的 Audio hash 相同，与本机旧 151 基线一致。功能测试通过不等于所有网站永不要求挑战。
- 选择独立内核后，原 CloakBrowser 定时更新器只验收并保留它，不会自动切回单席位内核。新 Chromix 版本须重新验收；154 macOS 产物未通过实际指纹参数测试，不能仅凭版本号升级。
- 完整降级使用 `packaging/switch-independent-engine.sh restore <激活时输出的快照目录>`：恢复旧内核和切换前账号，切换后数据另存 `.noindex` 目录。不要仅切回旧内核再让旧版直接写已升级的 profile。
- 回滚快照根目录默认仍是 `~/.cloakbrowser/backups`。如需统一归类到外部目录，可在**备份和恢复两次**使用同一个绝对路径覆盖：`CLOAK_BACKUP_ROOT="/绝对路径/账号快照" bash packaging/switch-independent-engine.sh backup`；恢复时同样设置该变量。脚本拒绝符号链接和账号工作区内的路径，旧命令保持兼容。
- 真实默认 `~/.cloakbrowser` 执行 `backup` 或 `activate` 时，会在唯一 iCloud 根目录生成无密码 tar.gz 归档，并先完整解压校验；测试临时根目录不会触发。归档成功不会自动删除本机快照，上传和清理仍单独验收。恢复可用 `packaging/restore-independent-snapshot-archive.sh <归档.tar.gz>`，只取回并校验，不覆盖现行账号或内核。
- 更新器和授权续期 LaunchAgent 的旧 plist 也统一备份到这个根目录；根目录不可用或不可写时，安装脚本会停止并保留现行 plist，不会回落到本机旧备份目录。
- 回滚快照含浏览器登录数据库（例如 Cookies、Login Data、IndexedDB）。在用户已开启 iCloud 高级数据保护且归档只放私有 iCloud 根目录的前提，默认使用无密码压缩归档；不要公开分享、复制到不受信任云盘或把旧 OAuth 文件覆盖到现行 Broker 凭据。源码、账号包和启动配置统一平铺在同一根目录，用文件名区分，不再依赖子目录分类。

验收：`node selftest/run-independent-multisession.mjs` 验证三会话正式启动、原生 Canvas 区分、存储隔离和重启稳定；`bash packaging/verify-challenge-contract.sh` 核对 Rust/Bash 参数与浏览器实际能力。

### 启动体验与版本回滚（新增）

- **回收站可临时启动**：回收站账号可直接启动查看，关闭后仍保留在回收站；只有显式点击“恢复”才会重新变为活跃账号。
- **不阻塞界面**：Tauri 选择器把文件、GeoIP、代理中继和浏览器启动放到后台 worker；慢代理不会冻结账号列表。
- **一次预检**：点击启动时由核心完成一次隐私/出口检查并直接启动，不再先完整预检、再重复查询一次。
- **可取消、可重试**：启动检查期间按钮切换为“取消”；取消标记会中断 Geo 等待，并在真正创建浏览器进程前再次熔断。失败或取消后可直接重试，不改变账号 Seed、代理或 profile。
- **严格限时与双源共识**：`ipwho.is`、`ipinfo.io`、`geojs.io` 三家来源单轮并行请求 4 秒；只有规范化后的公网 IP、国家、时区和 ASN 至少 2/3 完全一致，才可驱动自动时区、语言、WebRTC 参数或写入 5 分钟代理缓存。界面和 JSON 明确区分“一致、单源、冲突、不可用”；首轮未达成共识会用全新连接再试一轮，总上限约 8 秒。直连或系统 VPN 不沿用旧出口缓存。
- **代理短缓存**：显式配置的账号代理只缓存 5 分钟，缓存文件按账号目录 0600 保存；缓存只绑定 `.cloak-proxy` 文件修订元数据，既不保存明文，也不保存密码派生哈希。代理配置一改就重新验证。
- **启动诊断**：界面显示实际引擎完整版本、代理出口、GeoIP 缓存命中和预检/启动耗时；不会把代理密码回传给前端。
- **单实例与窗口恢复**：重复打开选择器会聚焦已有窗口；浏览器账号窗口会恢复上次合法尺寸/位置，也可用 `CLOAK_WINDOW_GEOMETRY=x,y,width,height` 明确指定。
- **挑战信号**：实机审计同时检查挑战页 DOM/iframe 与 [Cloudflare 官方响应信号](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/detect-response/) `cf-mitigated: challenge`；嵌入式 Turnstile widget 与阻断式 Challenge Page 分开报告，不把正常控件误判成整页阻断。
- **官方测试密钥回归**：`--site cloudflare-turnstile-test` 只在本地合成页面使用 [Cloudflare 官方 dummy sitekey/secret](https://developers.cloudflare.com/turnstile/troubleshooting/testing/)，验证 widget、dummy token 与 Siteverify；测试凭据不会进入生产账号配置。
- **界面可见**：账号页的“挑战兼容”按钮在后台启动临时 profile，并显示版本一致性、widget、Siteverify 与阻断页四个结果；失败后可直接重试，临时目录自动清理。
- **签名更新与回滚**：更新器把官方 JavaScript wrapper 精确锁定为 `0.7.3`，由它完成许可证路由、SHA256 与 Ed25519 清单验签；NoTrace 只负责候选隔离、本地/实时门禁和 `current` 原子切换。wrapper、引擎、TCC、签名、回滚、实时挑战与原生 Picker E2E 的准入状态统一记录在 [`packaging/cloakbrowser-compatibility.json`](packaging/cloakbrowser-compatibility.json)，未知或未批准的 macOS 引擎会在 staging 前停止。`CLOAK_BROWSER_PIN=完整版本号` 表示请求该精确版本；已安装版本之间可执行：

  ```bash
  # 仅查看已安装版本
  ./packaging/rollback-chromium.sh --list
  # 先演练，不改 current
  DRY_RUN=1 ./packaging/rollback-chromium.sh 145.0.7632.109.2
  # 关闭所有 Cloak Chromium 后再切换；旧版本保留，可再次切回
  ./packaging/rollback-chromium.sh 145.0.7632.109.2
  ```

  该脚本只切换本机已有且版本自洽的目录，支持 `<版本>-pro`、`<版本>-notrace` 与 `<版本>-pro-notrace`，不改动账号 Seed、时区、WebRTC 或伴侣扩展隐私契约。已确认存在 `browserTampering` 回归的 macOS `150.0.7871.114.3` 被精确禁用；只有后续修复版通过本地门和有头实时门后才会提升为 `current`。

- **可替换引擎边界**：核心通过 `CLOAK_BROWSER_BIN` / `CLOAK_BROWSER_ROOT` 解析外部 Chromium-compatible 二进制，并始终以真实 `--version` 生成 UA/Client Hints 与诊断。未来自有引擎只需满足同一启动/版本/隐私契约，不需要把选择器耦合到 CloakBrowser 私有补丁。
- **兼容边界透明**：[Cloudflare 官方仅支持当前及前两个主版本，并说明深度修改的浏览器支持有限](https://developers.cloudflare.com/cloudflare-challenges/reference/supported-browsers/)。因此本轮不把 145 伪装成新版本；兼容测试通过代表当前合成链路正常，不承诺所有真实站点永不发起挑战。

---

## 🍎 macOS 原生桌面体验与 TCC 系统权限修护 (macOS 专属)

NoTrace Browser 针对 macOS 系统环境进行了深度的专属适配：

- **顽固的绿色桌面图标**：Chromium 在更新 PWA 快捷方式时会自动重写并覆盖 `app.icns`，导致自定义图标丢失。NoTrace 通过 `NSWorkspace setIcon:forFile:` 接口，强行在 Bundle 根目录下设置 Finder 级的自定义 Custom Icon (`kHasCustomIcon` 属性与 `Icon\r` 资源文件)。这使得 LaunchServices 和 Dock 能持久锁定绿色的应用图标，**即使浏览器内核重构更新也不会丢失**。
- **稳定的 TCC 权限身份**：更新器绝不改写 wrapper 管理的 `chromium-<版本>[-pro]` 来源目录，而是为本机复制一份明确标记的 `chromium-<版本>[-pro]-notrace` 运行副本，补入麦克风、摄像头和蓝牙隐私描述，并使用长期本地证书签名。新下载的官方压缩包由锁定的 wrapper 校验 checksum 与签名 manifest；已存在的缓存命中只能重新检查包体签名结构，不会被误称为“刚刚重新验签”。来源缓存独立保留，本地运行副本不会被打包或分发。所有账号入口仍统一通过 LaunchServices 启动。

---

## 📁 运行时路径与目录说明

* **日常 PWA 应用路径**：`~/Applications/Chromium Apps.localized/NoTrace Browser.app`
* **wrapper 管理的 CloakBrowser 来源缓存**：`~/.cloakbrowser/chromium-<version>[-pro]/Chromium.app/Contents/MacOS/Chromium`
* **本机 TCC 运行副本**：`~/.cloakbrowser/chromium-<version>[-pro]-notrace/Chromium.app/Contents/MacOS/Chromium`
* **主账号默认 Profile 路径**：`~/Library/Application Support/NoTrace Browser/Profiles/main`
* **多账号隔离沙盒目录**：`~/Library/Application Support/NoTrace Browser/Accounts/<name>`

---

## 🚀 安装与部署

### 前置步骤：单独获取 CloakBrowser 内核
请按当前[官方安装说明](https://github.com/CloakHQ/CloakBrowser#install)完成首次下载或启动，确保 Chromium 应用包存在于 `~/.cloakbrowser/chromium-*` 下（也支持可选的 `~/.cloakbrowser/current` 软链接）。请根据上游当前条款选择无 key、免费 key 或付费层级。NoTrace 不会创建或内嵌许可证 key；后续更新由精确锁定的官方 wrapper 完成下载与许可证验证。

### 第一步：克隆仓库并编译账号选择器
构建前需要 macOS 12 或更高版本、Xcode Command Line Tools、稳定版 Rust 工具链，以及带 npm 的 Node.js 20 或更高版本。当前端依赖缺失或与 `package.json` 不一致时，安装脚本会自动执行 `npm ci`。

如果您希望使用直观的原生多账号图形选择器（基于 Tauri 开发的日间模式界面）：
```bash
# 构建 Tauri 账号选择器并安装至 /Applications/Cloak Picker.app
./packaging/install-cloak-picker-app.sh
```

### 第二步：修护带标记的本机 TCC 运行副本
更新器会自动处理 `-notrace` 副本。以下命令也可幂等修复这个本机运行副本，或处理位于官方缓存之外的自备 Chromium：
```bash
./packaging/patch-chromium.sh
```
*提示：CloakHQ 当前二进制许可文字禁止修改所有官方版本，且没有“个人自用”例外。脚本因此拒绝改写无后缀的 wrapper 缓存 `chromium-<版本>[-pro]` 目录。本机 `-notrace` 派生副本是用户明确选择的本地行为，不会进入本仓库或被重新分发；使用者仍需自行承担上游条款责任。*

### 第三步：安装签名更新候选链

```bash
# 只读判断，不下载、不切换
DRY_RUN=1 ./packaging/update-chromium.sh
# 安装或刷新每日候选检查
./packaging/install-updater.sh
# 关闭所有 Cloak 窗口后，运行有头门禁并提升合格候选
CLOAK_UPDATE_LIVE_GATE=1 ./packaging/update-chromium.sh
# 查看保留的所有可回滚版本
./packaging/rollback-chromium.sh --list
```

更新器不会静默提升候选：官方 wrapper 对新下载的官方压缩包执行 SHA256 与 Ed25519 签名 manifest 校验，NoTrace 不改写 wrapper 来源缓存，只生成带长期本地签名的 `-notrace` 副本；只有该副本通过兼容矩阵、本地契约和有头挑战审计，才会原子切换 `current`。每次切换还会写入 `current.sha256`；该文件缺失、无效或与当前二进制不一致时，Picker 与 `cloak self-check` 都会明确显示来源状态并停止托管启动。NoTrace 应用自身的每次发布另由真实 macOS 窗口与 WKWebView E2E 门禁拦截。macOS `150.0.7871.114.3` 已因可复现的 `browserTampering` 回归被精确禁用。

### 第四步：应用原生绿色 Dock 图标
默认的 PWA 图标会在白底中内嵌一个绿色的缩略图。通过以下脚本将其替换为精美、全画幅的 macOS 绿底图标：
```bash
./packaging/set-pwa-icon.sh
```

### 第五步：安装时区同步浏览器插件
1. 在浏览器中打开 `chrome://extensions`。
2. 开启右上角的 **开发者模式 (Developer mode)**。
3. 点击 **加载已解压的扩展程序 (Load unpacked)**，并选择本仓库下的 `extension/cloak-companion/` 目录。
4. 点击工具栏的插件图标，勾选 **自动匹配当前 IP**。

---

## 🔍 指纹防关联审计与状态验证

本仓库提供本地契约检查与有头实时审计脚本。外部站点的检测结果只是特定时点的观测，不是永久保证；每次更换 CloakBrowser 版本、代理或网络路径后，都应对实际环境重新运行。

### 运行 headed 实时审计
要查看当前浏览器在有头模式下的具体指纹得分：
```bash
node selftest/run-live-challenge-audit.mjs --headed --site browserscan --site fingerprintjs
```

审计指定代理时必须使用正式代理入口，以便 GeoIP、时区、语言和 WebRTC 同步生成：
```bash
node selftest/run-live-challenge-audit.mjs --headed --proxy-server http://127.0.0.1:7897 --site browserscan --site creepjs
```

### 运行自动化一致性验证
验证 wrapper/引擎兼容矩阵、CLI 参数、扩展绑定、无头隐私环境和真实 macOS Picker 发布形态：
```bash
node packaging/audit-cloakbrowser-compatibility.mjs
./packaging/verify-challenge-contract.sh
./packaging/test-picker-native-e2e.sh
```

实时审计还会记录 Cloudflare/Turnstile 的挑战页信号（例如 `cf-chl-*`、Turnstile iframe、`Just a moment`），把“页面加载成功但实际被挑战拦截”单独标出来；这不是绕过挑战，而是让升级或代理故障可定位、可恢复。

### 验证目标
* **`navigator.webdriver`**：确认实时页面未暴露自动化状态。
* **WebRTC 真实 IP 泄漏**：确认 candidate 未暴露真实局域网或公网 IP。
* **BrowserScan**：记录当前内核版本的 Bot Detection 结果。
* **CreepJS**：检查 headless / stealth 警示与渲染器一致性。
* **FingerprintJS Pro**：对比同一账号内 Visitor ID 的稳定性与不同账号之间的区分度；欺诈/代理评分应视为站点依赖结果。

---

## ⚠️ 局限性与避坑指南

* **蓝牙 / Passkey 授权范围**：macOS 强制要求用户亲自批准第一次蓝牙授权，普通应用不能静默代点“允许”。完成这一次授权后，Picker、CLI 与账号启动器都会复用带长期证书的 Chromium 身份；新建账号以及使用同一证书签名的内核更新不会再次弹出系统蓝牙窗口。只有删除/更换签名证书或强制改回 ad-hoc 时，才需要对新 TCC 身份再批准一次。网页自己的 Passkey 选择器与这项 macOS 权限彼此独立，仍可能正常显示。
* **内置网页翻译不可用**：CloakBrowser 采用了 *ungoogled-chromium* 编译版，在网络底层剥离了 Google 域名（重定向至 `chrome.9oo91e.qjz9zk`）和 Chrome 应用商店接口。因此，Chromium 右键的“翻译此页”会报错失效。
  * *避坑方案*：将您喜欢的翻译插件打包为 **已解压的扩展程序** (unpacked) 并在您的账号 Profile 页面手动加载即可。
* **原生 PWA 的启动参数限制**：如果您从 Launchpad 或 Dock 直接点击创建的单 PWA 应用，macOS 的快捷方式机制不支持在启动时追加命令行 flag（例如 `--proxy-server` 或 `--fingerprint-webrtc-ip` 无法直接传入）。如需要严格的代理隔离与高级 Seed 指纹防关联，请务必使用 **多账号选择器 (Cloak Picker)** 启动独立实例。

---

## 🤝 致谢与致敬 (Credits & Acknowledgements)

NoTrace Browser 负责编排用户单独获取的 **CloakBrowser** Chromium 内核，并增加 macOS 原生选择器、账号工作区管理、代理工具和伴侣扩展集成。上游 wrapper 与二进制有各自的授权和发布条款；NoTrace 不捆绑内核二进制，用户与分发者应查阅当前 [CloakBrowser 二进制许可](https://github.com/CloakHQ/CloakBrowser/blob/main/BINARY-LICENSE.md)。
