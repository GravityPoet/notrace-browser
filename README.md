<h2 align="center">🌐 <a href="./README.zh-CN.md">中文用户：点击查看简体中文版 README</a></h2>

<div align="center">
  <img src="packaging/icon-cloak-picker.png" width="88" height="88" alt="NoTrace Browser application icon" />
  <h1>NoTrace Browser</h1>
  <p><strong>Native macOS multi-account browser workbench built with Rust &amp; Tauri — isolated fingerprints, embedded authenticated SOCKS5/HTTP proxy relay, Worker-synced timezones, and AES-256-GCM backups, without $50–$300/month Electron bloat.</strong></p>

  <p>
    <a href="https://github.com/GravityPoet/notrace-browser/releases/latest"><img src="https://img.shields.io/github/v/release/GravityPoet/notrace-browser?style=flat-square&color=2563eb" alt="Latest Release" /></a>
    <a href="#quick-start"><img src="https://img.shields.io/badge/platform-macOS%2012%2B-111827?style=flat-square&logo=apple&logoColor=white" alt="macOS 12+" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Source--Available-334155?style=flat-square" alt="Source-Available License" /></a>
  </p>

  <p>
    <a href="#quick-start"><strong>Quick Start on macOS</strong></a> ·
    <a href="https://github.com/GravityPoet/notrace-browser/releases/latest">Latest Source Release</a> ·
    <a href="#trust-licensing-and-commercial-inquiries">Commercial Licensing</a>
  </p>
</div>

```mermaid
flowchart LR
    A["Cloak Picker / cloak CLI"] --> B["Pinned Seed + Isolated Profile"]
    B --> C["Embedded Rust Proxy Relay<br/>(SOCKS5 auth / HTTP / HTTPS)"]
    B --> D["Dual-Source GeoIP Consensus<br/>(Main Page + Web Worker TZ)"]
    C --> E["Native macOS Signed Runtime<br/>(Chromix 152 or CloakBrowser)"]
    D --> E
    E --> F["AI · Web3 · Social · eCommerce"]
```

---

## Why NoTrace Browser?

Standard Chrome profiles and Tauri/WKWebView wrappers share your real hardware fingerprint, GPU renderer, and host OS timezone across every session — linking accounts together and triggering verification walls or restrictions. Commercial antidetect browsers solve part of that problem, then lock you into **$50–$300+/month subscriptions**, sluggish Electron shells, and closed-source cloud sync you cannot audit.

**NoTrace Browser puts the entire multi-account control plane locally on your Mac in Rust and Tauri.** Every account owns an immutable profile identity, a pinned fingerprint seed, a dedicated authenticated proxy relay, and encrypted local backups — with full source visibility so you can inspect every line before trusting it with critical accounts.

| Dimension | NoTrace Browser | Standard Chrome Profiles | Paid Antidetect SaaS |
| :--- | :--- | :--- | :--- |
| **Desktop Architecture** | **Native macOS Rust + Tauri** | Standard browser windows | Heavy Electron shells |
| **Profile & Fingerprint Isolation** | **Engine-native seed + versioned identity contract** | Cookies only (shared hardware fingerprint) | Yes (opaque implementation) |
| **Web Worker Timezone Sync** | **Main window + Web Workers (`--fingerprint-timezone` + `TZ`)** | Leaks host OS timezone | Inconsistent across Workers |
| **Authenticated SOCKS5 / HTTP** | **Built-in Tokio + Rustls relay with auto-teardown** | Needs fragile browser extensions | Yes |
| **Encrypted Local Backups** | **Streamed AES-256-GCM `.ntrace` archives** | Manual folder copy | Usually tied to vendor cloud |
| **Transparency & Cost** | **Source-available; choose BSD-3-Clause Chromix 152 or CloakBrowser** | Free, high cross-account link risk | **$50–$300+/month** |

> **When NOT to use NoTrace Browser:** Skip this project if you need a Windows/Linux GUI, want a one-click cloud-hosted SaaS without building from source on macOS, or expect a magic "zero-CAPTCHA forever" guarantee (detection logic changes continuously per site, engine, and proxy).

---

## Three Capabilities That Change Daily Operations

### 1. Engine-Native Isolation Without Seat Lock-In
- **What you get:** Run multiple real macOS browser sessions simultaneously with per-account pinned seeds, coherent hardware templates (never contradictory CPU/GPU/UA sliders), and atomic engine rollback — without forcing a proprietary vendor seat limit.
- **How it works:** Pair NoTrace with either the independent BSD-3-Clause **[Chromix 152.0.7977.82](https://github.com/xiaozhou26/Chromix/releases/tag/v152.0.7977.82)** ARM64 runtime (no vendor seat check) or a separately obtained **CloakBrowser** binary (`145`–`156` tracked via [`packaging/cloakbrowser-compatibility.json`](packaging/cloakbrowser-compatibility.json)).
- **Boundary:** Normal launches are native-first (no invasive page-level `Function.prototype.toString` hooks by default). Different engines yield different fingerprints for the same seed; results always depend on engine version, proxy quality, and target site rules.

### 2. Built-In Rust Proxy Relay & Dual-Source Exit Verification
- **What you get:** Paste an authenticated `socks5://user:pass@host:port`, `http://`, or `https://` proxy directly onto an account — no third-party extensions, no orphaned background sockets, and no silent timezone mismatches.
- **How it works:** `cloak-core` embeds a multi-threaded **Tokio + Rustls** relay that binds an ephemeral local port, validates readiness via handshake, and tears down automatically when the browser exits. On launch (and via **Check Exit**), NoTrace queries `ipwho.is`, `ipinfo.io`, and `geojs.io` through the active route in parallel (4 s timeout, no stale disk cache) and requires **2-of-3 consensus** on public IP, country, ASN, and IANA timezone before syncing main-page and Web Worker timezones.
- **Boundary:** Single-source or conflicting GeoIP responses never silently apply automatic settings. Already-running browser windows must be relaunched to adopt a changed exit timezone.

### 3. Production macOS Ergonomics: AES-256-GCM Backups, Stable TCC & Codex OAuth Broker
- **What you get:** Migrate or recover hundreds of accounts safely in one encrypted file, keep macOS microphone/camera/Bluetooth Passkey approvals stable across updates, and automate ChatGPT/Codex OAuth renewals without token race conditions.
- **How it works:**
  - **Encrypted `.ntrace` Backups:** Streams 1 MiB authenticated **AES-256-GCM** frames (`scrypt` key derivation, passphrase never written to disk) with SHA-256 manifests, conflict preview, and atomic rollback-safe restore.
  - **macOS TCC & Durable Icon:** Signs your marked local `-notrace` runtime with a persistent identity so privacy prompts don't re-trigger on every account, and locks a Finder-level green icon that survives Chromium shim rebuilds.
  - **Codex OAuth Keepalive & Headless Broker:** Tracks refresh authority (`notrace`, `codex`, `cpa`, `cockpit`, `broker`) so rotating `refresh_token` grants never collide; supports explicit account switching, official reset-credit redemption, and one-click access-only Cockpit/CPA handoff ([`docs/NOTRACE-BROKER.md`](docs/NOTRACE-BROKER.md)).
- **Boundary:** Passphrases cannot be recovered if lost. macOS still requires you to approve the very first Bluetooth permission dialog once.

---

## Quick Start

**Prerequisites:** `macOS 12+` (Apple Silicon recommended for the independent Chromix runtime) · `Xcode Command Line Tools` · `Rust (stable)` · `Node.js 20+` & `npm`. No private signing certificate is required (the installer automatically falls back to ad-hoc signing when no local certificate is present).

### Step 1: Clone & Install Cloak Picker + `cloak` CLI
```bash
git clone https://github.com/GravityPoet/notrace-browser.git
cd notrace-browser
./packaging/install-cloak-picker-app.sh
```
This builds the Tauri desktop workbench and bundled `cloak` CLI, then installs `/Applications/Cloak Picker.app`.

### Step 2: Install & Activate a Browser Engine
**Option A — Independent BSD-3-Clause Chromix 152 (Apple Silicon, multi-session, no vendor seat service):**
```bash
./packaging/install-independent-engine.sh
./packaging/rollback-chromium.sh 152.0.7977.82-notrace
```
*(Migrating an existing CloakBrowser setup with accounts? Close browsers and Picker, then run `./packaging/switch-independent-engine.sh activate` instead so your entire `Accounts` tree is snapshotted first.)*

**Option B — Separately Obtained CloakBrowser Engine:**
Follow the [official CloakBrowser install guide](https://github.com/CloakHQ/CloakBrowser#install) so a bundle exists under `~/.cloakbrowser/chromium-*`, then stage and verify your local `-notrace` runtime with `./packaging/update-chromium.sh` (or list/select installed builds via `./packaging/rollback-chromium.sh --list`).

### Step 3: Verify & Launch Your First Isolated Account
```bash
"/Applications/Cloak Picker.app/Contents/MacOS/cloak" self-check
"/Applications/Cloak Picker.app/Contents/MacOS/cloak" account create demo-01
"/Applications/Cloak Picker.app/Contents/MacOS/cloak" launch demo-01
```

Expected output:
```text
account : demo-01
seed    : 847291034
status  : active
group   : -
mark    : -
profile : /Users/<you>/Library/Application Support/NoTrace Browser/Accounts/demo-01
region  : -
locale  : off
proxy   : direct
launched: demo-01 (pid 48210)
engine  : Chromium 152.0.7977.82
timing  : preflight 312 ms + launch 184 ms
proxy   : direct
exit ip : <your-exit-ip>
```

Or launch the graphical desktop app directly:
```bash
open -a "Cloak Picker"
```

> **Troubleshooting:** If launch stops with a runtime provenance error, run `"/Applications/Cloak Picker.app/Contents/MacOS/cloak" self-check --json` to inspect `current` and `current.sha256`, then re-run `./packaging/rollback-chromium.sh --list`.

---

## Who Needs NoTrace Browser

- **AI & Codex Power Users:** Manage multiple ChatGPT / Codex accounts with clean environment separation, explicit OAuth account switching, scheduled renewal, and zero `refresh_token` collisions with CPA or Cockpit.
- **Multi-Account Operators (Web3, eCommerce, Social & Growth):** Replace $50–$300/month bloated Electron antidetect subscriptions with a fast, local-first macOS workbench and per-account authenticated SOCKS5/HTTP relays.
- **Security-Conscious Teams & Indie Builders:** Audit the Rust/Tauri source yourself, automate profile lifecycles with `cloak ... --json`, and move complete workspaces across Macs in encrypted `.ntrace` archives.

---

## Trust, Licensing, and Commercial Inquiries

- **Source-Available, All Rights Reserved:** The NoTrace Browser source code and original assets in this repository are published for inspection under [All Rights Reserved](LICENSE). Copying, modifying, redistributing, sublicensing, or selling NoTrace Browser requires prior written permission from the copyright holder.
- **Strict Third-Party Engine Separation:** NoTrace Browser **never bundles, uploads, or redistributes** the CloakBrowser Chromium binary. Upstream wrapper (`MIT`) and CloakBrowser binary terms remain governed exclusively by [CloakHQ](https://github.com/CloakHQ/CloakBrowser/blob/main/BINARY-LICENSE.md). The independent Chromix 152 runtime retains its upstream BSD-3-Clause notices. See [`docs/RELEASE-CONTRACT.md`](docs/RELEASE-CONTRACT.md) for the exact release gates.
- **Commercial Licensing, Team Deployment & Custom Builds:** Need a commercial license, team distribution rights, custom signed macOS builds, or integration support for your organization? Open a licensing inquiry in [GitHub Issues](https://github.com/GravityPoet/notrace-browser/issues/new?title=Commercial+Licensing+Inquiry) or reach out via [`@GravityPoet`](https://github.com/GravityPoet).

---

## Deep Technical Reference

<details>
<summary><strong>1. Complete <code>cloak</code> CLI Command Reference</strong></summary>

Every workspace and OAuth flow can be scripted via `/Applications/Cloak Picker.app/Contents/MacOS/cloak` (or `cargo run -p cloak-cli -- ...`).

| Command | Syntax | Description |
| :--- | :--- | :--- |
| **List Accounts** | `cloak account list [--json]` | List active accounts with seed, group, mark, region, locale, and proxy status. |
| **List Trashed** | `cloak account list-trashed [--json]` | List soft-deleted accounts in the trash. |
| **Create Account** | `cloak account create <name> [--json]` | Create an isolated profile directory with a pinned random seed. |
| **Rename Account** | `cloak account rename <old> <new> [--json]` | Rename an account while keeping its immutable `profile_id` and seed. |
| **Soft Delete** | `cloak account delete <name>` | Move an account to the trash (can still be launched temporarily without restoring). |
| **Permanent Purge** | `cloak account purge <name>` | Permanently remove the profile folder and its private OAuth directory from disk. |
| **Restore Account** | `cloak account restore <name> [--json]` | Restore a trashed account back to active status. |
| **Set Proxy** | `cloak account set-proxy <name> [url] [--clear] [--json]` | Bind or clear a `SOCKS5`, `HTTP`, or `HTTPS` upstream proxy. |
| **Set Region** | `cloak account set-region <name> [code] [--clear] [--json]` | Set an expected region label for exit verification comparison. |
| **Set Group** | `cloak account set-group <name> [group] [--clear] [--json]` | Assign the account to a Picker organizational group. |
| **Set Mark** | `cloak account set-mark <name> [note] [--color COLOR] [--clear] [--json]` | Attach a colored reminder marker and optional 24-character note. |
| **Toggle Locale** | `cloak account toggle-locale <name> [--json]` | Toggle exit-IP-matched `Accept-Language` synchronization. |
| **Show Details** | `cloak account show <name> [--json]` | Print full workspace metadata. |
| **Launch Account** | `cloak launch <name> [--dry-run] [--skip-geo] [--json]` | Launch the browser instance (`--dry-run` prints resolved launch flags without starting). |
| **OAuth Status** | `cloak auth status <name>` | Inspect OAuth grant state and current refresh authority. |
| **OAuth Login / Refresh** | `cloak auth login <name>` / `cloak auth refresh <name>` | Run official Codex OAuth login or refresh a due NoTrace-owned grant. |
| **Set Refresh Authority** | `cloak auth authority <name> <notrace\|codex\|cpa\|cockpit\|broker>` | Mark which client owns token rotation to prevent `refresh_token` collisions. |
| **Push to Broker** | `cloak auth broker-push <name> --endpoint <url>` | Push a local grant to `notrace-broker` (requires `NOTRACE_BROKER_ADMIN_KEY`). |
| **Refresh Due Grants** | `cloak auth refresh-all` | Check all active & trashed accounts and rotate only due NoTrace-owned grants. |
| **Self Check** | `cloak self-check [--json]` | Verify active runtime provenance (`current.sha256`), signature, and extension paths. |

Compatibility launcher with optional target URL (defaults to `https://chatgpt.com/`, passed directly to Chromium without shell interpolation):
```bash
./packaging/launch-account.sh <name> [https-url]
```

</details>

<details>
<summary><strong>2. Fingerprint Mechanics, Engine Updates & Live Verification Pipeline</strong></summary>

### Identity & Stealth Architecture
- **Versioned Identity Contract:** Each profile persists `.cloak-profile.json` plus two private backup replicas (auto-repaired if damaged), binding an immutable `profile_id`, permanent environment number, `hardware_profile_id`, pinned GPU bucket, render-identity version, kernel version, and engine build.
- **Native-First Policy:** Modern CloakBrowser (`148.0.7778.215.3`, `151`–`156`) and Chromix `152` rely on native engine GPU/UA-CH identity rather than stacking external renderer or raw `--user-agent` overrides. Legacy page-level Canvas/Audio hooks exist strictly as opt-in (`CLOAK_COMPANION_PAGE_SPOOF=1`) and are off by default.
- **WebRTC Handling:** CloakBrowser builds receive `--fingerprint-webrtc-ip` to present the configured exit IP; the independent Chromix 152 runtime enforces `disable_non_proxied_udp` to prevent non-proxied UDP leaks (UDP-only calls require site TCP/TURN support).
- **Signed Update Staging & Rollback:** The CloakBrowser updater pins the official MIT wrapper (`0.7.3`, SHA256 + Ed25519 manifest checks), keeps the wrapper source cache untouched, creates a locally signed `-notrace` copy, blocks known regressed builds (e.g. macOS `150.0.7871.114.3`), and promotes `current` atomically only after passing local and headed gates. If an independent Chromix runtime is active, the updater verifies and preserves it without replacing it.

```bash
# Check update eligibility (read-only)
DRY_RUN=1 ./packaging/update-chromium.sh

# Install daily staging check or promote with headed gate (all Cloak windows closed)
./packaging/install-updater.sh
CLOAK_UPDATE_LIVE_GATE=1 ./packaging/update-chromium.sh

# List or atomically switch retained builds
./packaging/rollback-chromium.sh --list
./packaging/rollback-chromium.sh <version>
```

### Verification & Headed Live Audits
Detection scores are point-in-time observations; re-run audits after any engine or proxy change:

```bash
# Compatibility matrix, contract hooks, and signed native macOS Picker E2E
node packaging/audit-cloakbrowser-compatibility.mjs
./packaging/verify-challenge-contract.sh
./packaging/test-picker-native-e2e.sh

# Independent Chromix 3-session isolation & restart verification
node selftest/run-independent-multisession.mjs

# Headed live fingerprint audit through your proxy route
node selftest/run-live-challenge-audit.mjs --headed --proxy-server http://127.0.0.1:7897 --site browserscan --site creepjs
```

</details>

<details>
<summary><strong>3. Encrypted <code>.ntrace</code> Backups, OAuth Broker & macOS Runtime Map</strong></summary>

### Encrypted Workspace Backup (`.ntrace`)
Export or restore from the Cloak Picker toolbar (**Workspace Backup**):
- **Scope:** Includes all active and trashed account directories plus group/account ordering, collapsed/hidden group states, sidebar width, and custom mark presets. Excludes the browser engine binary and rebuildable caches/relay files.
- **Cryptography & Integrity:** Streamed 1 MiB **AES-256-GCM** authenticated frames with `scrypt` (`N=32768`, `r=8`, `p=1`), 12–1024 character passphrases (never stored), full SHA-256 manifest verification before conflict preview, symlink/path-traversal rejection, and atomic rollback-safe restore (limits: 2,000 accounts, 500,000 entries, 64 GiB/file, 1 TiB total).

### Headless OAuth Broker & Scheduled Keepalive
- Run `./packaging/install-auth-refresh.sh` to install the macOS LaunchAgent (checks login + every 24 h; refreshes only due NoTrace-owned grants inside a 36-hour lead window; remove via `./packaging/uninstall-auth-refresh.sh`).
- For headless multi-consumer setups (CPA, Cockpit Tools one-click access-only import, Sub2API JSON exchange, official reset-credit redemption, and SSH tunnel auto-failover), see [`docs/NOTRACE-BROKER.md`](docs/NOTRACE-BROKER.md).

### macOS Runtime Paths & Optional Extras
- **Cloak Picker App:** `/Applications/Cloak Picker.app`
- **Daily PWA App Bundle:** `~/Applications/Chromium Apps.localized/NoTrace Browser.app` (apply durable full-bleed green Dock icon via `./packaging/set-pwa-icon.sh`)
- **Engine Source Cache:** `~/.cloakbrowser/chromium-<version>[-pro]/Chromium.app/Contents/MacOS/Chromium`
- **Marked Local TCC Runtime:** `~/.cloakbrowser/chromium-<version>[-pro]-notrace/Chromium.app/Contents/MacOS/Chromium` (repair TCC metadata via `./packaging/patch-chromium.sh`)
- **Account Sandbox Root:** `~/Library/Application Support/NoTrace Browser/Accounts/<name>`
- **Companion Extension (optional manual load):** Load `extension/cloak-companion/` via `chrome://extensions` with Developer Mode enabled if you want manual IP-timezone controls inside a standalone session.

### Known Limitations & Workarounds
- **First Bluetooth / Passkey Prompt:** macOS requires one manual user approval for Bluetooth Passkeys. With a persistent signing certificate, subsequent accounts and signed engine updates reuse the same TCC identity; ad-hoc signing (`-`) may re-prompt after rebuilds.
- **Built-in Google Translate:** Ungoogled-Chromium decouples Google endpoints (`chrome.9oo91e.qjz9zk`), so the built-in Translate menu will fail. Load your preferred translation plugin as an unpacked extension instead.
- **Standalone PWA Flags:** macOS Launchpad/Dock PWA shims cannot pass runtime flags such as `--proxy-server`. Use **Cloak Picker** or `cloak launch` whenever per-account proxy and fingerprint isolation are required.

</details>

---

<p align="center">
  Ready to replace sluggish subscriptions with a native macOS workbench?<br/>
  <a href="#quick-start"><strong>Build &amp; Launch in 3 Steps ↑</strong></a> · <a href="https://github.com/GravityPoet/notrace-browser/releases/latest"><strong>View v0.1.2 Source Release</strong></a>
</p>
