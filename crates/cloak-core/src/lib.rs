mod browser_processes;
pub use browser_processes::{
    browser_process_status, close_account_browser, force_close_all_browsers,
    license_session_status, BrowserProcessStatus, ForceCloseResult, SeatUsage,
};
mod broker;
mod broker_client;
mod broker_transfer;
pub use broker::{
    push_local_grant, AccessCredential, BrokerConfig, BrokerError, BrokerIdentityResetSummary,
    BrokerMetadata, BrokerStore, CodexQuotaResetResult, CodexQuotaSnapshot, CodexQuotaWindow,
};
pub use broker_client::{
    broker_consume_quota_reset, broker_convert_json, broker_export_json,
    broker_import_cockpit_access, broker_import_json, broker_overview, broker_preview_json,
    broker_push_account, broker_quota_snapshot, broker_refresh_account, broker_reset_identity,
    broker_set_cpa, save_broker_connection, BrokerCockpitImportSummary, BrokerJsonImportSummary,
    BrokerJsonTransferSummary, BrokerOverview,
};
pub use broker_transfer::{
    convert_file as convert_broker_json_file, format_access_credentials,
    preview_file as broker_preview_json_file, BrokerJsonAccountPreview, BrokerJsonFormat,
    BrokerJsonImportPreview,
};
mod auth;
pub use auth::{
    auth_status, login_account_auth, login_account_auth_with_cancellation,
    login_account_auth_with_progress, refresh_account_auth, refresh_all_account_auth,
    remove_account_auth, reset_account_auth, set_auth_authority, set_auth_auto_refresh,
    AuthAuthority, AuthLoginProgress, AuthRefreshSummary, AuthState, AuthStatus,
};
mod license;
mod profile_metadata;
mod relay;
mod workspace;

pub use profile_metadata::ProfileMetadata;
pub use workspace::{
    export_workspace, export_workspace_with_picker_state,
    export_workspace_with_picker_state_and_cancellation, import_workspace,
    import_workspace_with_cancellation, preview_workspace_import,
    preview_workspace_import_with_cancellation, WorkspaceExportSummary, WorkspaceImportAccount,
    WorkspaceImportMapping, WorkspaceImportPreview, WorkspaceImportSummary, WorkspacePickerState,
};
#[cfg(test)]
pub(crate) use workspace::{should_skip_archive_path, validate_workspace_archive_path};

use rand::Rng;
#[cfg(target_os = "macos")]
mod geo_system_route;
use regex::Regex;
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::env;
use std::ffi::OsStr;
use std::fs::{self, File, OpenOptions};
use std::io;
use std::io::Cursor;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream as StdTcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use thiserror::Error;
use url::Url;
use walkdir::WalkDir;

const CHATGPT_URL: &str = "https://chatgpt.com/";
const CHROME_WEB_STORE_URL: &str = "https://chromewebstore.google.com/";
const RELAY_PLACEHOLDER: &str = "socks5://127.0.0.1:<relay-port>";
const CLOAK_CHROME_MAJOR_FALLBACK: &str = "145";
const CLOAK_NATIVE_IDENTITY_148_RELEASE: &str = "148.0.7778.215.3";
const CLOAK_MAC_UA_VERSION: &str = "10_15_7";
const CLOAK_MAC_PLATFORM_VERSION: &str = "15.5.0";
const HTTPS_ONLY_MODE_PREF: &str = "https_only_mode_enabled";
const LOCAL_NETWORK_CONTENT_SETTINGS: &[&str] =
    &["local_network_access", "local_network", "loopback_network"];
const LOCAL_NETWORK_MIGRATION_PREF: &str = "has_migrated_local_network_access";
const FAKE_IP_ADDRESS_SPACE_OVERRIDE: &str =
    "--ip-address-space-overrides=198.18.0.0/15=public,[fdfe:dcba:9876::]/48=public";
const CONTENT_SETTING_ALLOW: i64 = 1;
const CONTENT_SETTING_BLOCK: i64 = 2;
const EXTENSION_MIME_REQUEST_HANDLING_FLAG: &str = "extension-mime-request-handling@2";
const GEO_ATTEMPT_TIMEOUT_SECS: u64 = 4;
const GEO_LOOKUP_ATTEMPTS: usize = 2;
const MAX_ACCOUNT_NOTE_CHARS: usize = 1000;
const BROWSER_STARTUP_TIMEOUT: Duration = Duration::from_secs(5);
// The conservative path still covers the observed delayed-denial window. The
// Picker can use the native macOS readiness signal because it also receives a
// bounded post-return denial notification from the core.
const BROWSER_STARTUP_STABILITY: Duration = Duration::from_secs(3);
const BROWSER_STARTUP_FAST_GRACE: Duration = Duration::from_millis(250);
const BROWSER_STARTUP_POLL: Duration = Duration::from_millis(50);
const BROWSER_EXIT_GRACE: Duration = Duration::from_millis(500);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StartupPolicy {
    Fast,
    Conservative,
}

/// Apple Silicon GPU renderer pool — base chips only, coherent with 8-core hardwareConcurrency.
/// Pro/Max/Ultra variants excluded to avoid "M4 Max + 8 cores" inconsistency.
/// Format is the exact ANGLE/Metal string a real Apple-Silicon Chrome reports via
/// UNMASKED_RENDERER_WEBGL (verified against the live binary). Apple Silicon always
/// uses the Metal backend, never OpenGL — an "OpenGL 4.1" suffix here would be an
/// impossible/fake string that CreepJS and BrowserScan flag instantly.
const CLOAK_GPU_BUCKETS: &[(&str, &str)] = &[
    (
        "bucket-m1",
        "ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)",
    ),
    (
        "bucket-m2",
        "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)",
    ),
    (
        "bucket-m3",
        "ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)",
    ),
    (
        "bucket-m4",
        "ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)",
    ),
];

/// Pin a versioned GPU bucket once per profile. Persisting the bucket prevents
/// later pool additions from silently changing an established identity.
fn gpu_bucket_for_seed(seed: &str) -> &'static str {
    let digest = Sha256::digest(format!("gpu:{seed}").as_bytes());
    let idx = u32::from_be_bytes([digest[0], digest[1], digest[2], digest[3]]) as usize;
    CLOAK_GPU_BUCKETS[idx % CLOAK_GPU_BUCKETS.len()].0
}

fn gpu_renderer_for_bucket(bucket: &str) -> Option<&'static str> {
    CLOAK_GPU_BUCKETS
        .iter()
        .find_map(|(id, renderer)| (*id == bucket).then_some(*renderer))
}

#[cfg(test)]
fn gpu_renderer_for_seed(seed: &str) -> &'static str {
    gpu_renderer_for_bucket(gpu_bucket_for_seed(seed)).expect("built-in GPU bucket")
}

/// Detected engine version from the actual CloakBrowser binary.
#[derive(Debug, Clone)]
struct EngineVersion {
    major: String,
    full: String,
    distribution: String,
    independent: bool,
}

#[derive(Debug, Clone)]
struct ResolvedBrowser {
    binary: PathBuf,
    selection: BrowserRuntimeSelection,
}

impl EngineVersion {
    fn is_keyless_macos_145(&self) -> bool {
        !self.independent && self.distribution == "145.0.7632.109.2"
    }

    fn uses_native_user_agent(&self) -> bool {
        self.independent || self.uses_native_identity() || self.is_keyless_macos_145()
    }

    fn fallback() -> Self {
        Self {
            major: CLOAK_CHROME_MAJOR_FALLBACK.to_string(),
            full: format!("{CLOAK_CHROME_MAJOR_FALLBACK}.0.0.0"),
            distribution: format!("{CLOAK_CHROME_MAJOR_FALLBACK}.0.0.0"),
            independent: false,
        }
    }

    fn uses_native_identity(&self) -> bool {
        if self.independent {
            return false;
        }
        match self.major.parse::<u64>() {
            Ok(major) if major >= 150 => true,
            Ok(148) => {
                numeric_version_components(&self.distribution)
                    >= numeric_version_components(CLOAK_NATIVE_IDENTITY_148_RELEASE)
            }
            _ => false,
        }
    }
}

/// Detect the Chrome major version from the actual CloakBrowser binary.
/// Runs `Chromium --version`, parses "Chromium 145.0.7632.109" → major="145", full="145.0.7632.109".
/// Falls back to path-based detection (directory name like `chromium-145`), then to the compile-time constant.
fn detect_engine_version(browser_binary: &Path) -> EngineVersion {
    let path_version = extract_version_from_path(browser_binary);
    // Strategy 1: run --version
    if let Ok(output) = Command::new(browser_binary)
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
    {
        let stdout = String::from_utf8_lossy(&output.stdout);
        if let Some(mut version) = parse_chromium_version(&stdout) {
            if let Some(path_version) = path_version.as_ref() {
                if path_version.major == version.major {
                    version.distribution = path_version.distribution.clone();
                }
            }
            return version;
        }
    }
    // Strategy 2: extract from binary path (e.g. .../chromium-145/...)
    if let Some(version) = path_version {
        return version;
    }
    // Strategy 3: fallback constant
    EngineVersion::fallback()
}

/// Parse "Chromium 145.0.7632.109" or "Chromium.app ... 145.0.7632.109" → EngineVersion
fn parse_chromium_version(output: &str) -> Option<EngineVersion> {
    let re = Regex::new(r"(\d+)\.(\d+)\.(\d+)\.(\d+)").ok()?;
    let caps = re.captures(output)?;
    let major = caps.get(1)?.as_str().to_string();
    let full = format!("{}.{}.{}.{}", &caps[1], &caps[2], &caps[3], &caps[4]);
    Some(EngineVersion {
        major,
        distribution: full.clone(),
        full,
        independent: false,
    })
}

fn numeric_version_components(version: &str) -> Vec<u64> {
    version
        .split('.')
        .map(|part| part.parse::<u64>().unwrap_or(0))
        .collect()
}

/// Extract the distribution revision from paths such as
/// `chromium-148.0.7778.215.3-pro-notrace`. Chromium's own `--version` omits
/// the final packaging revision even when that revision contains fingerprint
/// fixes. `-notrace` identifies the locally signed TCC-ready runtime copy.
fn extract_version_from_path(path: &Path) -> Option<EngineVersion> {
    let re =
        Regex::new(r"^chromium[-_](\d+(?:\.\d+){0,4})(?:-pro)?(?:-native)?(?:-notrace)?$").ok()?;
    for ancestor in path.ancestors() {
        let name = ancestor.file_name()?.to_string_lossy();
        if let Some(caps) = re.captures(&name) {
            let distribution = caps.get(1)?.as_str().to_string();
            let mut components = distribution.split('.').take(4).collect::<Vec<_>>();
            while components.len() < 4 {
                components.push("0");
            }
            let full = components.join(".");
            let major = components.first()?.to_string();
            return Some(EngineVersion {
                major,
                full,
                distribution,
                independent: false,
            });
        }
    }
    None
}

#[derive(Debug, Error)]
pub enum CloakError {
    #[error("account name is invalid; use letters, digits, ., @, +, - or _, and do not use main")]
    InvalidAccountName,
    #[error("account already exists: {0}")]
    AccountExists(String),
    #[error("account does not exist: {0}")]
    AccountMissing(String),
    #[error("account is running: {0}")]
    AccountRunning(String),
    #[error("account is in trash: {0}")]
    AccountTrashed(String),
    #[error("account is not in trash: {0}")]
    AccountNotTrashed(String),
    #[error("unsupported proxy URL; use socks5://, http://, or https://")]
    InvalidProxy,
    #[error("account mark is invalid; use one line with at most 24 characters")]
    InvalidAccountMark,
    #[error("account mark color is invalid; use green, blue, or red")]
    InvalidAccountMarkColor,
    #[error("account note is invalid; use at most 1000 characters")]
    InvalidAccountNote,
    #[error("CloakBrowser binary not found")]
    BrowserMissing,
    #[error("companion extension not found: {0}")]
    ExtensionMissing(PathBuf),
    #[error("privacy gate failed: {0}")]
    PrivacyGate(String),
    #[error("CloakBrowser license denied (exit code {code}): {message}")]
    LicenseDenied { code: u8, message: String },
    #[error("CloakBrowser license session limit reached while another local browser is running")]
    LicenseSeatInUse,
    #[error("CloakBrowser license session is still held by the server; no local browser process was found")]
    LicenseSeatStale,
    #[error("browser exited during startup: {0}")]
    BrowserStartup(String),
    #[error("launch cancelled")]
    LaunchCancelled,
    #[error("profile metadata is invalid: {0}")]
    InvalidProfileMetadata(String),
    #[error("profile owner marker is missing or does not belong to NoTrace: {0}")]
    ProfileOwnerMismatch(String),
    #[error("workspace archive is invalid: {0}")]
    InvalidWorkspaceArchive(String),
    #[error("workspace import conflict: {0}")]
    WorkspaceConflict(String),
    #[error("workspace passphrase must contain 12 to 1024 characters")]
    InvalidWorkspacePassphrase,
    #[error("workspace operation cancelled")]
    WorkspaceCancelled,
    #[error("io: {0}")]
    Io(#[from] io::Error),
    #[error("url: {0}")]
    Url(#[from] url::ParseError),
    #[error("http: {0}")]
    Http(#[from] reqwest::Error),
    #[error("json: {0}")]
    Json(#[from] serde_json::Error),
    #[error("relay: {0}")]
    Relay(String),
    #[error("ChatGPT 授权：{0}")]
    Auth(String),
}

pub type Result<T> = std::result::Result<T, CloakError>;

#[derive(Debug, Clone)]
pub struct CloakConfig {
    pub repo_root: PathBuf,
    pub account_base: PathBuf,
    pub extension_source: PathBuf,
    pub cloakbrowser_root: PathBuf,
}

impl CloakConfig {
    pub fn from_env() -> Result<Self> {
        let home = home_dir()?;
        let repo_root = env::var_os("CLOAK_REPO_ROOT")
            .map(PathBuf::from)
            .unwrap_or_else(default_repo_root);
        let account_base = env::var_os("CLOAK_ACCOUNT_BASE")
            .map(PathBuf::from)
            .unwrap_or_else(|| default_account_base(&home));
        let extension_source = env::var_os("CLOAK_EXTENSION_SOURCE")
            .map(PathBuf::from)
            .unwrap_or_else(|| repo_root.join("extension/cloak-companion"));
        let cloakbrowser_root = env::var_os("CLOAK_BROWSER_ROOT")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".cloakbrowser"));

        Ok(Self {
            repo_root,
            account_base,
            extension_source,
            cloakbrowser_root,
        })
    }

    pub fn profile_dir(&self, name: &str) -> PathBuf {
        self.account_base.join(name)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Account {
    pub name: String,
    /// Optional display label; native commands always address `name`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authorized_name: Option<String>,
    pub profile_path: PathBuf,
    pub profile_id: String,
    pub serial: u64,
    pub created_at: u64,
    #[serde(default)]
    pub deleted_at: Option<u64>,
    pub archived: bool,
    pub trashed: bool,
    pub seed: String,
    pub group: Option<String>,
    pub marked: bool,
    pub mark_note: Option<String>,
    pub mark_color: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    pub region: Option<String>,
    pub locale_enabled: bool,
    pub proxy_display: String,
    pub has_proxy: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyPlan {
    pub mode: ProxyMode,
    pub display: String,
    pub browser_arg: Option<String>,
    pub relay_needed: bool,
    /// Kept for the local launcher only; never serialize proxy credentials.
    #[serde(skip_serializing)]
    pub raw_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ProxyMode {
    None,
    Direct,
    Relay,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum GeoConsensus {
    Agreement,
    SingleSource,
    Conflict,
    #[default]
    Unavailable,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GeoObservation {
    pub source: String,
    pub exit_ip: String,
    pub country: String,
    pub timezone: String,
    pub asn: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct GeoPlan {
    pub exit_ip: Option<String>,
    pub country: Option<String>,
    pub timezone: Option<String>,
    #[serde(default)]
    pub asn: Option<String>,
    #[serde(default)]
    pub consensus: GeoConsensus,
    #[serde(default)]
    pub observations: Vec<GeoObservation>,
}

impl GeoPlan {
    pub fn is_trusted(&self) -> bool {
        self.consensus == GeoConsensus::Agreement
    }

    fn trusted_values(&self) -> Self {
        if self.is_trusted() {
            return self.clone();
        }
        Self {
            consensus: self.consensus.clone(),
            observations: self.observations.clone(),
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum IdentityTemplate {
    HostNative,
    StableMultiAccount,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct IdentityContract {
    pub identity_schema_version: u32,
    pub template: IdentityTemplate,
    pub hardware_profile_id: String,
    pub gpu_bucket: String,
    pub render_identity_version: u32,
    pub kernel_version: String,
    pub engine_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LaunchPlan {
    pub account: String,
    pub seed: String,
    pub profile_path: PathBuf,
    pub extension_runtime_path: PathBuf,
    pub load_extension_paths: Vec<PathBuf>,
    pub extra_extension_paths: Vec<PathBuf>,
    pub selftest_extension_paths: Vec<PathBuf>,
    pub browser_binary: PathBuf,
    pub runtime: BrowserRuntimeStatus,
    #[serde(default)]
    pub engine_major: String,
    #[serde(default)]
    pub engine_version: String,
    pub proxy: ProxyPlan,
    pub geo: GeoPlan,
    #[serde(default)]
    pub geo_cache_hit: bool,
    pub locale: Option<String>,
    pub browser_identity: Value,
    pub identity: IdentityContract,
    pub argv: Vec<String>,
    pub privacy_failures: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LaunchResult {
    pub account: String,
    pub profile_path: PathBuf,
    pub browser_binary: PathBuf,
    pub url: String,
    pub pid: u32,
    pub launched_at: u64,
    pub diagnostics: LaunchDiagnostics,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LaunchDiagnostics {
    pub engine_major: String,
    pub engine_version: String,
    pub proxy_mode: ProxyMode,
    pub proxy_display: String,
    pub exit_ip: Option<String>,
    pub country: Option<String>,
    pub timezone: Option<String>,
    pub asn: Option<String>,
    pub geo_consensus: GeoConsensus,
    pub identity: IdentityContract,
    pub geo_cache_hit: bool,
    pub preflight_ms: u64,
    pub launch_ms: u64,
    pub runtime: BrowserRuntimeStatus,
    /// Capabilities provided by the wrapper/current binary contract. This is
    /// deliberately explicit so a legacy engine is never presented as a newer
    /// native-identity distribution merely because a UI feature exists.
    pub capabilities: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum BrowserRuntimeKind {
    SourceCache,
    LocalTccRuntime,
    CustomBinary,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum BrowserRuntimeSelection {
    Current,
    ExplicitOverride,
    Fallback,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum BrowserRuntimeProvenance {
    Verified,
    Missing,
    Invalid,
    Mismatch,
    Unmanaged,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BrowserRuntimeStatus {
    pub kind: BrowserRuntimeKind,
    pub selection: BrowserRuntimeSelection,
    pub provenance: BrowserRuntimeProvenance,
    pub blocks_launch: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SelfCheckReport {
    pub ok: bool,
    pub message: String,
    pub account_count: usize,
    pub browser_binary: PathBuf,
    pub extension_path: PathBuf,
    pub runtime: BrowserRuntimeStatus,
}

#[derive(Debug, Clone, Default)]
pub struct LaunchOptions {
    pub dry_run: bool,
    pub skip_geo: bool,
    pub locale_override: Option<bool>,
    pub allow_privacy_fail: bool,
    /// Interactive callers can ask whether to continue this launch after a
    /// privacy warning. This never overrides an invalid browser runtime.
    pub privacy_confirmation: Option<Arc<dyn PrivacyConfirmation>>,
    pub preflight: PreflightMode,
    pub cancellation: Option<Arc<AtomicBool>>,
    /// Optional UI bridge for denials that the official binary reports just
    /// after its native application-ready signal. CLI callers leave this unset
    /// and retain the conservative synchronous observation window.
    pub startup_error_sender: Option<mpsc::Sender<String>>,
}

pub trait PrivacyConfirmation: std::fmt::Debug + Send + Sync {
    fn confirm(&self, failures: &[String]) -> bool;
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum PreflightMode {
    #[default]
    Off,
    Strict,
    Async,
}

fn preflight_mode_from(value: Option<&str>) -> PreflightMode {
    match value {
        Some("strict") => PreflightMode::Strict,
        Some("async") => PreflightMode::Async,
        _ => PreflightMode::Off,
    }
}

impl LaunchOptions {
    pub fn from_env(dry_run: bool) -> Self {
        let allow_privacy_fail = truthy_env("CLOAK_ALLOW_PRIVACY_FAIL");
        let skip_geo = truthy_env("CLOAK_SKIP_GEO");
        let locale_override = env::var("LOCALE").ok().map(|v| truthy(&v));
        let preflight_env = env::var("CLOAK_PREFLIGHT").ok();
        let preflight = preflight_mode_from(preflight_env.as_deref());
        Self {
            dry_run,
            skip_geo,
            locale_override,
            allow_privacy_fail,
            privacy_confirmation: None,
            preflight,
            cancellation: None,
            startup_error_sender: None,
        }
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancellation
            .as_deref()
            .map(|flag| flag.load(Ordering::Acquire))
            .unwrap_or(false)
    }
}

#[derive(Debug, Clone)]
struct ProxyConfig {
    raw_url: Option<String>,
    mode: ProxyMode,
    display: String,
    browser_arg: Option<String>,
    relay_needed: bool,
    reqwest_proxy_url: Option<String>,
}

struct ExtraExtensionPlan {
    load_extension_paths: Vec<PathBuf>,
    extra_extension_paths: Vec<PathBuf>,
    selftest_extension_paths: Vec<PathBuf>,
}

struct ExtraExtensionItem {
    source_path: PathBuf,
    load_path: PathBuf,
    include_in_selftest: bool,
    kind: ExtraExtensionKind,
}

#[derive(Debug, Serialize, Deserialize)]
struct RelayRequest {
    upstream_url: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct RelayState {
    upstream_hash: String,
    port: u16,
    pid: u32,
}

#[derive(PartialEq, Eq)]
enum ExtraExtensionKind {
    Directory,
    Crx,
}

pub fn validate_account_name(name: &str) -> Result<()> {
    if name.is_empty()
        || name.len() > 255
        || name == "main"
        || name.starts_with('.')
        || name.ends_with('.')
        || name.contains('/')
        || name.contains('\\')
        || name.contains("..")
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'@' | b'+' | b'-' | b'_'))
    {
        return Err(CloakError::InvalidAccountName);
    }
    Ok(())
}

pub fn legacy_seed(name: &str) -> String {
    let digest = Sha256::digest(name.as_bytes());
    let prefix = u32::from_be_bytes([digest[0], digest[1], digest[2], digest[3]]);
    (prefix % 90_000 + 10_000).to_string()
}

pub fn list_accounts(config: &CloakConfig) -> Result<Vec<Account>> {
    list_accounts_by_archive_state(config, false)
}

pub fn list_archived_accounts(config: &CloakConfig) -> Result<Vec<Account>> {
    list_accounts_by_archive_state(config, true)
}

pub fn list_trashed_accounts(config: &CloakConfig) -> Result<Vec<Account>> {
    let mut accounts = list_accounts_by_trash_state(config, true)?;
    accounts.sort_by(|a, b| {
        b.deleted_at
            .cmp(&a.deleted_at)
            .then_with(|| b.created_at.cmp(&a.created_at))
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(accounts)
}

fn list_accounts_by_archive_state(config: &CloakConfig, archived: bool) -> Result<Vec<Account>> {
    collect_accounts(config, |account| {
        !account.trashed && account.archived == archived
    })
}

fn list_accounts_by_trash_state(config: &CloakConfig, trashed: bool) -> Result<Vec<Account>> {
    collect_accounts(config, |account| account.trashed == trashed)
}

fn collect_accounts(
    config: &CloakConfig,
    mut keep: impl FnMut(&Account) -> bool,
) -> Result<Vec<Account>> {
    fs::create_dir_all(&config.account_base)?;
    secure_dir(&config.account_base)?;
    profile_metadata::ensure_workspace_profile_metadata(config)?;

    let mut accounts = Vec::new();
    for entry in fs::read_dir(&config.account_base)? {
        let entry = entry?;
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name == "main" || name.starts_with('.') {
            continue;
        }
        // A single stray directory (a copy with a space, a non-ASCII name, an
        // iCloud artefact) used to fail the whole listing, so the picker showed
        // no accounts at all and named none of them. Skip what cannot be read and
        // keep every account that can.
        let account = match read_account(config, &name) {
            Ok(account) => account,
            Err(err) => {
                eprintln!("skipping unreadable account directory {name:?}: {err}");
                continue;
            }
        };
        if keep(&account) {
            accounts.push(account);
        }
    }
    accounts.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(accounts)
}

pub fn read_account(config: &CloakConfig, name: &str) -> Result<Account> {
    validate_account_name(name)?;
    let profile_path = config.profile_dir(name);
    if !profile_path.is_dir() {
        return Err(CloakError::AccountMissing(name.to_string()));
    }
    secure_account_dir(&profile_path)?;
    let seed = pinned_seed(&profile_path)?.unwrap_or_else(|| legacy_seed(name));
    let metadata = profile_metadata::ensure_profile_metadata(config, name, &profile_path, &seed)?;
    let group = read_first_line(&profile_path.join(".cloak-group"))?;
    let mark_path = profile_path.join(".cloak-marked");
    let marked = mark_path.exists();
    let mark_note = read_first_line(&mark_path)?;
    let mark_color = read_first_line(&profile_path.join(".cloak-mark-color"))?
        .filter(|value| valid_mark_color(value));
    let note = read_account_note(&profile_path.join(".cloak-note"))?;
    let region = read_first_line(&profile_path.join(".cloak-region"))?;
    let locale_enabled = profile_path.join(".cloak-locale").exists();
    let proxy_raw = read_first_line(&profile_path.join(".cloak-proxy"))?;
    let proxy_display = proxy_raw
        .as_deref()
        .and_then(|raw| proxy_config(raw).ok())
        .map(|p| p.display)
        .unwrap_or_else(|| "关".to_string());
    let created_at = account_created_at(&profile_path)?;
    let archived = profile_path.join(".cloak-archived").exists();
    let trashed = profile_path.join(".cloak-trashed").exists() || archived;
    let deleted_at = if trashed {
        account_deleted_at(&profile_path)?
    } else {
        None
    };

    Ok(Account {
        name: name.to_string(),
        authorized_name: metadata.authorized_name,
        profile_path,
        profile_id: metadata.profile_id,
        serial: metadata.serial,
        created_at,
        deleted_at,
        archived,
        trashed,
        seed,
        group: group.filter(|s| !s.is_empty()),
        marked,
        mark_note,
        mark_color,
        note,
        region: region.filter(|s| !s.is_empty()),
        locale_enabled,
        proxy_display,
        has_proxy: proxy_raw.is_some(),
    })
}

/// Pick a fingerprint seed no existing account already uses.
///
/// The wrapper contract pins seeds to 4–5 digits, so there are only 90 000 of
/// them. Drawing blind, a profile set of ~180 accounts already has a ~17% chance
/// that two accounts share a seed — and a shared seed means shared derived
/// fingerprints (GPU renderer, canvas and audio noise), which is exactly the
/// cross-account link this browser exists to prevent.
fn allocate_unused_seed(config: &CloakConfig) -> String {
    const SEED_MIN: u32 = 10_000;
    const SEED_MAX: u32 = 100_000;

    let mut taken = std::collections::HashSet::new();
    if let Ok(entries) = fs::read_dir(&config.account_base) {
        for entry in entries.flatten() {
            if let Ok(Some(seed)) = pinned_seed(&entry.path()) {
                taken.insert(seed);
            }
        }
    }

    let mut rng = rand::thread_rng();
    for _ in 0..64 {
        let seed = rng.gen_range(SEED_MIN..SEED_MAX).to_string();
        if !taken.contains(&seed) {
            return seed;
        }
    }
    // Nearly the whole space is in use; take the first free value rather than
    // handing back a known duplicate.
    (SEED_MIN..SEED_MAX)
        .map(|value| value.to_string())
        .find(|seed| !taken.contains(seed))
        .unwrap_or_else(|| rng.gen_range(SEED_MIN..SEED_MAX).to_string())
}

pub fn create_account(config: &CloakConfig, name: &str) -> Result<Account> {
    create_account_with_group(config, name, None)
}

pub fn create_account_with_group(
    config: &CloakConfig,
    name: &str,
    group: Option<&str>,
) -> Result<Account> {
    validate_account_name(name)?;
    let profile = config.profile_dir(name);
    if profile.exists() {
        return Err(CloakError::AccountExists(name.to_string()));
    }
    // The existence check above is only an early, user-friendly fast path.
    // Claim the directory with a single mkdir so a concurrent Picker/CLI
    // caller cannot both initialise the same account.  In particular, do not
    // let a losing caller's cleanup remove the winner's profile.
    match create_account_dir(&profile) {
        Ok(()) => {}
        Err(CloakError::Io(err)) if err.kind() == io::ErrorKind::AlreadyExists => {
            return Err(CloakError::AccountExists(name.to_string()));
        }
        Err(err) => return Err(err),
    }
    let result = (|| {
        let seed = allocate_unused_seed(config);
        write_secret_atomic(&profile.join(".cloak-seed"), &seed)?;
        write_secret_atomic(
            &profile.join(".cloak-created-at"),
            &current_created_at().to_string(),
        )?;
        profile_metadata::ensure_profile_metadata(config, name, &profile, &seed)?;
        if let Some(raw) = group.map(str::trim).filter(|value| !value.is_empty()) {
            write_secret_atomic(&profile.join(".cloak-group"), raw)?;
        }
        read_account(config, name)
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&profile);
    }
    result
}

pub fn validate_rename_account(config: &CloakConfig, old_name: &str, new_name: &str) -> Result<()> {
    validate_account_name(old_name)?;
    validate_account_name(new_name)?;
    let old_path = config.profile_dir(old_name);
    let new_path = config.profile_dir(new_name);
    if !old_path.exists() {
        return Err(CloakError::AccountMissing(old_name.to_string()));
    }
    if old_name != new_name && new_path.exists() {
        return Err(CloakError::AccountExists(new_name.to_string()));
    }
    secure_account_dir(&old_path)?;
    let _guard = profile_metadata::metadata_lock(config)?;
    let metadata = profile_metadata::read_or_recover_profile_metadata(&old_path)?;
    if let Some(metadata) = metadata.as_ref() {
        if !metadata.is_owned_by_notrace() {
            return Err(CloakError::ProfileOwnerMismatch(
                old_path.display().to_string(),
            ));
        }
    }
    let had_alias = metadata
        .as_ref()
        .and_then(|item| item.authorized_name.as_ref())
        .is_some();
    if old_name == new_name && !had_alias {
        return Err(CloakError::AccountExists(new_name.to_string()));
    }
    Ok(())
}

pub fn close_account_browser_and_rename(
    config: &CloakConfig,
    old_name: &str,
    new_name: &str,
) -> Result<Account> {
    validate_rename_account(config, old_name, new_name)?;
    let old_path = config.profile_dir(old_name);
    let close_result = browser_processes::close_profile_browsers(config, &old_path)?;
    if close_result.remaining > 0 {
        return Err(io::Error::other(format!(
            "未能完全关闭账号「{old_name}」的浏览器进程（仍有 {} 个未退出），请手动关闭后重试",
            close_result.remaining
        ))
        .into());
    }
    if close_result.closed > 0 && account_profile_is_running(&old_path)? {
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline && account_profile_is_running(&old_path)? {
            thread::sleep(Duration::from_millis(100));
        }
    }
    if account_profile_is_running(&old_path)? {
        return Err(io::Error::other(format!(
            "账号「{old_name}」的目录仍被未托管进程占用，未能自动关闭；请手动关闭相关窗口后再重命名"
        ))
        .into());
    }
    rename_account(config, old_name, new_name)
}

pub fn rename_account(config: &CloakConfig, old_name: &str, new_name: &str) -> Result<Account> {
    validate_account_name(old_name)?;
    validate_account_name(new_name)?;
    let old_path = config.profile_dir(old_name);
    let new_path = config.profile_dir(new_name);
    if !old_path.exists() {
        return Err(CloakError::AccountMissing(old_name.to_string()));
    }
    if old_name != new_name && new_path.exists() {
        return Err(CloakError::AccountExists(new_name.to_string()));
    }
    secure_account_dir(&old_path)?;
    if account_profile_is_running(&old_path)? {
        return Err(CloakError::AccountRunning(old_name.to_string()));
    }
    let seed = pinned_seed(&old_path)?.unwrap_or_else(|| legacy_seed(old_name));
    profile_metadata::ensure_profile_metadata(config, old_name, &old_path, &seed)?;
    let guard = profile_metadata::metadata_lock(config)?;
    let mut metadata = profile_metadata::require_profile_owner(&old_path)?;
    let had_alias = metadata.authorized_name.take().is_some();
    if old_name == new_name {
        if !had_alias {
            return Err(CloakError::AccountExists(new_name.to_string()));
        }
        profile_metadata::replace_profile_metadata_all(&old_path, &metadata)?;
        drop(guard);
        return read_account(config, new_name);
    }
    write_secret_atomic(&old_path.join(".cloak-seed"), &seed)?;
    fs::rename(&old_path, &new_path)?;
    if had_alias {
        profile_metadata::replace_profile_metadata_all(&new_path, &metadata)?;
    }
    sync_directory(&config.account_base)?;
    secure_account_dir(&new_path)?;
    drop(guard);
    read_account(config, new_name)
}

/// Update only a verified email label. OAuth may leave Chromium using this
/// directory; moving it would split the browser session from the environment.
pub fn sync_authorization_name(
    config: &CloakConfig,
    name: &str,
    profile_id: &str,
    previous_email: &str,
    email: &str,
) -> Result<Account> {
    validate_account_name(name)?;
    validate_account_name(email)?;
    let valid_email = |s: &str| {
        s.split_once('@')
            .is_some_and(|(a, b)| !a.is_empty() && !b.is_empty() && !b.contains('@'))
    };
    if !valid_email(previous_email) || !valid_email(email) {
        return Err(CloakError::InvalidAccountName);
    }
    let auth = auth_status(config, name)?;
    if !auth
        .email
        .as_deref()
        .is_some_and(|current| current.eq_ignore_ascii_case(email))
    {
        return Err(CloakError::Auth("当前授权邮箱已变化，未改环境名称".into()));
    }
    let dir = config.profile_dir(name);
    {
        let _guard = profile_metadata::metadata_lock(config)?;
        let mut metadata = profile_metadata::require_profile_owner(&dir)?;
        let label = metadata.authorized_name.as_deref().unwrap_or(name);
        if metadata.profile_id != profile_id
            || !(label.eq_ignore_ascii_case(previous_email) || label.eq_ignore_ascii_case(email))
        {
            return Err(CloakError::Auth("环境或名称已变化，保留当前名称".into()));
        }
        if label != email {
            // Two environments can have different grants. Do not silently
            // label this one as another existing (including trashed) profile.
            for entry in fs::read_dir(&config.account_base)? {
                let entry = entry?;
                let other = entry.file_name();
                let Some(other) = other.to_str() else {
                    continue;
                };
                if other == name
                    || validate_account_name(other).is_err()
                    || !entry.file_type()?.is_dir()
                {
                    continue;
                }
                if other.eq_ignore_ascii_case(email)
                    || profile_metadata::stored_authorized_name_matches(&entry.path(), email)?
                {
                    return Err(CloakError::AccountExists(email.into()));
                }
            }
            metadata.authorized_name = (name != email).then(|| email.to_owned());
            profile_metadata::replace_profile_metadata_all(&dir, &metadata)?;
        }
    }
    read_account(config, name)
}

pub fn delete_account(config: &CloakConfig, name: &str) -> Result<()> {
    set_account_trashed(config, name, true).map(|_| ())
}

pub fn permanently_delete_account(config: &CloakConfig, name: &str) -> Result<()> {
    validate_account_name(name)?;
    let profile = config.profile_dir(name);
    if !profile.exists() {
        return Err(CloakError::AccountMissing(name.to_string()));
    }
    if account_profile_is_running(&profile)? {
        return Err(CloakError::AccountRunning(name.to_string()));
    }
    profile_metadata::require_profile_owner(&profile)?;

    // The OAuth grant lives beside Accounts so it is not included in browser
    // profile exports. Purge it before removing the account directory; a soft
    // delete never reaches this path and therefore keeps the grant usable.
    remove_account_auth(config, name)?;
    fs::remove_dir_all(profile)?;
    Ok(())
}

pub fn set_account_trashed(config: &CloakConfig, name: &str, trashed: bool) -> Result<Account> {
    validate_account_name(name)?;
    let profile = config.profile_dir(name);
    if !profile.exists() {
        return Err(CloakError::AccountMissing(name.to_string()));
    }
    secure_account_dir(&profile)?;
    if trashed && account_profile_is_running(&profile)? {
        return Err(CloakError::AccountRunning(name.to_string()));
    }

    pin_account_created_at(&profile)?;

    let trash_path = profile.join(".cloak-trashed");
    let deleted_at_path = profile.join(".cloak-deleted-at");
    let archived_path = profile.join(".cloak-archived");
    if trashed {
        write_secret_atomic(&trash_path, "")?;
        write_secret_atomic(&deleted_at_path, &current_created_at().to_string())?;
        remove_if_present(&archived_path)?;
    } else {
        remove_if_present(&trash_path)?;
        remove_if_present(&deleted_at_path)?;
        remove_if_present(&archived_path)?;
    }
    read_account(config, name)
}

pub fn set_account_archived(config: &CloakConfig, name: &str, archived: bool) -> Result<Account> {
    let profile = ensure_profile(config, name)?;
    let path = profile.join(".cloak-archived");
    if archived {
        write_secret_atomic(&path, "")?;
    } else {
        remove_if_present(&path)?;
    }
    read_account(config, name)
}

pub fn set_proxy(config: &CloakConfig, name: &str, value: Option<&str>) -> Result<Account> {
    let profile = ensure_profile(config, name)?;
    let path = profile.join(".cloak-proxy");
    match value.map(str::trim).filter(|v| !v.is_empty()) {
        Some(raw) => {
            let _ = proxy_config(raw)?;
            write_secret_atomic(&path, raw)?;
        }
        None => remove_if_present(&path)?,
    }
    read_account(config, name)
}

pub fn set_region(config: &CloakConfig, name: &str, value: Option<&str>) -> Result<Account> {
    let profile = ensure_profile(config, name)?;
    let path = profile.join(".cloak-region");
    match value.map(str::trim).filter(|v| !v.is_empty()) {
        Some(raw) => write_secret_atomic(&path, raw)?,
        None => remove_if_present(&path)?,
    }
    read_account(config, name)
}

pub fn set_group(config: &CloakConfig, name: &str, value: Option<&str>) -> Result<Account> {
    let profile = ensure_profile(config, name)?;
    let path = profile.join(".cloak-group");
    match value.map(str::trim).filter(|v| !v.is_empty()) {
        Some(raw) => write_secret_atomic(&path, raw)?,
        None => remove_if_present(&path)?,
    }
    read_account(config, name)
}

pub fn set_note(config: &CloakConfig, name: &str, value: Option<&str>) -> Result<Account> {
    let profile = ensure_profile(config, name)?;
    let path = profile.join(".cloak-note");
    let normalized = value
        .map(|raw| raw.replace("\r\n", "\n").replace('\r', "\n"))
        .map(|raw| raw.trim().to_string())
        .filter(|raw| !raw.is_empty());

    match normalized {
        Some(note) => {
            if note.chars().count() > MAX_ACCOUNT_NOTE_CHARS
                || note.chars().any(|character| {
                    character.is_control() && character != '\n' && character != '\t'
                })
            {
                return Err(CloakError::InvalidAccountNote);
            }
            write_secret_atomic(&path, &note)?;
        }
        None => remove_if_present(&path)?,
    }
    read_account(config, name)
}

pub fn set_mark(
    config: &CloakConfig,
    name: &str,
    marked: bool,
    note: Option<&str>,
    color: Option<&str>,
) -> Result<Account> {
    let profile = ensure_profile(config, name)?;
    let path = profile.join(".cloak-marked");
    let color_path = profile.join(".cloak-mark-color");
    if marked {
        let note = note.map(str::trim).filter(|value| !value.is_empty());
        if note
            .is_some_and(|value| value.chars().count() > 24 || value.chars().any(char::is_control))
        {
            return Err(CloakError::InvalidAccountMark);
        }
        let color = color.map(str::trim).filter(|value| !value.is_empty());
        if color.is_some_and(|value| !valid_mark_color(value)) {
            return Err(CloakError::InvalidAccountMarkColor);
        }
        write_secret_atomic(&path, note.unwrap_or(""))?;
        if let Some(color) = color {
            write_secret_atomic(&color_path, color)?;
        }
    } else {
        remove_if_present(&path)?;
        remove_if_present(&color_path)?;
    }
    read_account(config, name)
}

fn valid_mark_color(value: &str) -> bool {
    matches!(value, "green" | "blue" | "red")
}

pub fn toggle_locale(config: &CloakConfig, name: &str) -> Result<Account> {
    let profile = ensure_profile(config, name)?;
    let path = profile.join(".cloak-locale");
    if path.exists() {
        fs::remove_file(&path)?;
    } else {
        write_secret_atomic(&path, "")?;
    }
    read_account(config, name)
}

pub fn account_is_running(config: &CloakConfig, name: &str) -> Result<bool> {
    validate_account_name(name)?;
    let profile = config.profile_dir(name);
    if !profile.exists() {
        return Err(CloakError::AccountMissing(name.to_string()));
    }
    account_profile_is_running(&profile)
}

pub fn build_launch_plan(
    config: &CloakConfig,
    name: &str,
    options: &LaunchOptions,
) -> Result<LaunchPlan> {
    build_launch_plan_for_url(config, name, options, CHATGPT_URL)
}

fn build_launch_plan_for_url(
    config: &CloakConfig,
    name: &str,
    options: &LaunchOptions,
    launch_url: &str,
) -> Result<LaunchPlan> {
    validate_account_name(name)?;
    if !config.extension_source.is_dir() {
        return Err(CloakError::ExtensionMissing(
            config.extension_source.clone(),
        ));
    }

    let profile_path = config.profile_dir(name);
    if !profile_path.is_dir() {
        return Err(CloakError::AccountMissing(name.to_string()));
    }
    let seed = pinned_seed(&profile_path)?.unwrap_or_else(|| legacy_seed(name));
    let profile_metadata =
        profile_metadata::ensure_profile_metadata(config, name, &profile_path, &seed)?;
    let extension_runtime_path = profile_path.join(".cloak-companion");
    let extension_plan = discover_extra_extensions(config, &profile_path, &extension_runtime_path)?;
    let resolved_browser = resolve_browser(config)?;
    let runtime = browser_runtime_status(config, &resolved_browser)?;
    let browser_binary = resolved_browser.binary;
    let mut engine = detect_engine_version(&browser_binary);
    engine.independent =
        independent_runtime_marker(&browser_binary).is_some_and(|path| path.exists());

    let region = read_first_line(&profile_path.join(".cloak-region"))?;
    let proxy_raw = read_first_line(&profile_path.join(".cloak-proxy"))?;
    let proxy_config = proxy_raw
        .as_deref()
        .map(proxy_config)
        .transpose()?
        .unwrap_or_else(no_proxy_config);

    let mut privacy_failures = Vec::new();
    if runtime.blocks_launch {
        privacy_failures.push(runtime.message.clone());
    }
    let geo = if options.skip_geo {
        GeoPlan {
            // Explicit skip preserves caller-controlled launch behavior, not an IP observation.
            timezone: env::var("TZ").ok(),
            ..GeoPlan::default()
        }
    } else {
        // A proxy URL (notably a local node picker) can stay unchanged while
        // its actual exit rotates. Check the current route; do not read or
        // persist IP addresses in per-profile GeoIP caches.
        match lookup_geo(&proxy_config, options.cancellation.as_deref()) {
            Ok(geo) => geo,
            Err(CloakError::LaunchCancelled) => return Err(CloakError::LaunchCancelled),
            Err(err) => {
                privacy_failures.push(format!(
                    "无法通过账号出口解析公网 IP/timezone（proxy={}，error={}）。",
                    proxy_config.display, err
                ));
                GeoPlan::default()
            }
        }
    };

    if !options.skip_geo && !geo.is_trusted() {
        let detail = match geo.consensus {
            GeoConsensus::SingleSource => "仅有一个 GeoIP 来源返回完整结果",
            GeoConsensus::Conflict => "GeoIP 来源对 IP、国家、时区或 ASN 的判断冲突",
            GeoConsensus::Unavailable => "GeoIP 来源均不可用",
            GeoConsensus::Agreement => "",
        };
        privacy_failures.push(format!("GeoIP 未达到 2/3 共识：{detail}。"));
    }
    let trusted_geo = if options.skip_geo {
        geo.clone()
    } else {
        geo.trusted_values()
    };
    if trusted_geo.exit_ip.is_none() && !options.skip_geo {
        privacy_failures.push(format!(
            "无法通过账号出口获取公网 IP（proxy={}）。",
            proxy_config.display
        ));
    }
    if let Some(tz) = trusted_geo.timezone.as_deref() {
        if !valid_tz(tz) {
            privacy_failures.push(format!("无法通过账号出口解析有效 timezone（got={}）。", tz));
        }
    } else if !options.skip_geo {
        privacy_failures.push("无法通过账号出口解析有效 timezone（got=empty）。".to_string());
    }
    if let Some(label) = region.as_deref() {
        if !region_matches(
            label,
            trusted_geo.country.as_deref().unwrap_or(""),
            trusted_geo.timezone.as_deref().unwrap_or(""),
        ) {
            privacy_failures.push(format!(
                "区域标签「{}」与出口 country/timezone 不一致（country={}, timezone={}）。",
                label,
                trusted_geo.country.as_deref().unwrap_or("unknown"),
                trusted_geo.timezone.as_deref().unwrap_or("unknown")
            ));
        }
    }

    let locale_enabled = options
        .locale_override
        .unwrap_or_else(|| profile_path.join(".cloak-locale").exists());
    let locale = if locale_enabled {
        if let Some(country) = trusted_geo
            .country
            .as_deref()
            .filter(|value| !value.is_empty())
        {
            let primary = language_for_country(country);
            Some(accept_language(&primary))
        } else {
            if !options.skip_geo {
                privacy_failures.push(
                    "语言跟随已开启，但无法由账号出口国家码解析 Accept-Language（country=unknown）。"
                        .to_string(),
                );
            }
            None
        }
    } else {
        None
    };

    let browser_identity = browser_identity_plan(&engine);
    let identity = identity_contract_for(&profile_metadata, &engine, &host_kernel_version());

    // C5: Privacy gate — version consistency assertion (UA major == engine major)
    let ua_major = browser_identity
        .get("userAgent")
        .and_then(Value::as_str)
        .and_then(|ua| {
            let re = Regex::new(r"Chrome/(\d+)").ok()?;
            let caps = re.captures(ua)?;
            Some(caps.get(1)?.as_str().to_string())
        });
    if let Some(ref major) = ua_major {
        if *major != engine.major {
            privacy_failures.push(format!(
                "版本不一致：UA major={} 但引擎 major={}。这会导致 TLS/JA3 vs UA 矛盾。",
                major, engine.major
            ));
        }
    }

    let load_extensions = join_extension_paths(&extension_plan.load_extension_paths);
    let mut argv = vec![
        format!("--user-data-dir={}", profile_path.display()),
        format!("--fingerprint={seed}"),
        format!("--fingerprint-platform={}", fingerprint_platform()),
    ];
    // A raw UA override clears high-entropy hints, including bitness, on both
    // the verified keyless 145 and Chromix. Keep their engine-generated UA;
    // 145 still needs the separate legacy brand/platform/GPU flags below.
    if !engine.uses_native_user_agent() {
        let user_agent = browser_identity
            .get("userAgent")
            .and_then(Value::as_str)
            .unwrap_or_default();
        argv.push(format!("--user-agent={user_agent}"));
    }
    argv.extend([
        format!("--load-extension={load_extensions}"),
        // Clash-style fake-IP DNS uses reserved IPv4/IPv6 ranges. Chromium
        // otherwise classifies cross-origin CDN traffic as local-network access.
        // This leaves actual RFC1918 and loopback destinations protected.
        FAKE_IP_ADDRESS_SPACE_OVERRIDE.to_string(),
        // Chromium treats --disable-extensions-except as global extension
        // disablement, which makes Web Store CRX installs fail with
        // INSTALL_NOT_ENABLED even when the store companion is loaded.
        "--no-first-run".to_string(),
        "--no-default-browser-check".to_string(),
        "--ignore-gpu-blocklist".to_string(),
        // Suppress Chromium's bad-flags infobar without enabling automation mode.
        "--test-type".to_string(),
        "--disable-blink-features=AutomationControlled".to_string(),
    ]);
    append_native_fingerprint_args(
        &mut argv,
        &trusted_geo,
        locale.as_deref(),
        &engine,
        &identity,
    );
    append_window_geometry_args(&mut argv, &profile_path);
    append_legacy_host_display_args(&mut argv, &engine);
    if let Some(proxy_arg) = &proxy_config.browser_arg {
        argv.push(format!("--proxy-server={proxy_arg}"));
    }
    argv.push("--new-window".to_string());
    argv.push(launch_url.to_string());

    Ok(LaunchPlan {
        account: name.to_string(),
        seed,
        profile_path,
        extension_runtime_path,
        load_extension_paths: extension_plan.load_extension_paths,
        extra_extension_paths: extension_plan.extra_extension_paths,
        selftest_extension_paths: extension_plan.selftest_extension_paths,
        browser_binary,
        runtime,
        engine_major: engine.major,
        engine_version: engine.full,
        proxy: ProxyPlan {
            mode: proxy_config.mode,
            display: proxy_config.display,
            browser_arg: proxy_config.browser_arg,
            relay_needed: proxy_config.relay_needed,
            raw_url: proxy_config.raw_url,
        },
        geo,
        geo_cache_hit: false, // retained for existing JSON consumers
        locale,
        browser_identity,
        identity,
        argv,
        privacy_failures,
    })
}

pub fn launch_account(
    config: &CloakConfig,
    name: &str,
    options: &LaunchOptions,
) -> Result<LaunchResult> {
    let preflight_started = Instant::now();
    let plan = build_launch_plan(config, name, options)?;
    launch_plan(config, plan, options, preflight_started)
}

pub fn launch_chrome_web_store(
    config: &CloakConfig,
    name: &str,
    options: &LaunchOptions,
) -> Result<LaunchResult> {
    let preflight_started = Instant::now();
    let plan = build_launch_plan_for_url(config, name, options, CHROME_WEB_STORE_URL)?;
    launch_plan(config, plan, options, preflight_started)
}

fn launch_plan(
    config: &CloakConfig,
    plan: LaunchPlan,
    options: &LaunchOptions,
    preflight_started: Instant,
) -> Result<LaunchResult> {
    launch_plan_with_mode(config, plan, options, preflight_started, false)
}

/// Open an OAuth URL in the already-running account profile when possible.
///
/// Authorization is the only launch path that should reuse an existing
/// browser instance. Normal account launches keep their existing new-window
/// behaviour. The profile path remains the routing key, so two open accounts
/// cannot receive each other's OAuth URL.
pub(crate) fn launch_plan_reusing_profile_tab(
    config: &CloakConfig,
    plan: LaunchPlan,
    options: &LaunchOptions,
    preflight_started: Instant,
) -> Result<LaunchResult> {
    launch_plan_with_mode(config, plan, options, preflight_started, true)
}

fn confirm_launch_privacy(plan: &LaunchPlan, options: &LaunchOptions) -> Result<()> {
    ensure_launch_not_cancelled(options.cancellation.as_deref())?;
    if plan.runtime.blocks_launch {
        return Err(CloakError::PrivacyGate(plan.runtime.message.clone()));
    }
    if !plan.privacy_failures.is_empty() && !options.allow_privacy_fail {
        match options.privacy_confirmation.as_deref() {
            Some(confirmation) if confirmation.confirm(&plan.privacy_failures) => {}
            Some(_) => return Err(CloakError::LaunchCancelled),
            None => return Err(CloakError::PrivacyGate(plan.privacy_failures.join("\n"))),
        }
    }
    // A close/cancel request can arrive while the confirmation is on screen.
    ensure_launch_not_cancelled(options.cancellation.as_deref())
}

fn launch_plan_with_mode(
    config: &CloakConfig,
    plan: LaunchPlan,
    options: &LaunchOptions,
    preflight_started: Instant,
    prefer_existing_tab: bool,
) -> Result<LaunchResult> {
    confirm_launch_privacy(&plan, options)?;

    secure_account_dir(&plan.profile_path)?;
    ensure_legacy_rename_compat(config)?;

    // Launching an account that is already open (a double click, or picking it
    // again while its window is behind others) must not redo the profile setup.
    // prepare_account_extension deletes and rebuilds the companion directory
    // underneath the running browser, and the preference writes are overwritten
    // from memory when that browser exits — so the local-network and HTTPS-only
    // gates would silently revert while the UI reported success. Chromium's own
    // singleton then turns the second process into "open a window in the
    // existing instance", which is the behaviour we want anyway.
    let already_running = account_profile_is_running(&plan.profile_path)?;
    if !already_running {
        enforce_profile_preferences(&plan.profile_path)?;
        enforce_chromium_webstore_install_flag(&plan.profile_path)?;
        prepare_account_extension(config, &plan)?;
    }
    ensure_launch_not_cancelled(options.cancellation.as_deref())?;

    let mut argv = plan.argv.clone();
    if plan.proxy.relay_needed {
        let raw = plan
            .proxy
            .raw_url
            .as_deref()
            .ok_or_else(|| CloakError::Relay("missing relay upstream".to_string()))?;
        let relay_port = ensure_supervised_relay(&plan.profile_path, raw)?;
        let relay_arg = format!("socks5://127.0.0.1:{relay_port}");
        for arg in &mut argv {
            if arg == &format!("--proxy-server={RELAY_PLACEHOLDER}") {
                *arg = format!("--proxy-server={relay_arg}");
            }
        }
    }

    let url = argv.last().cloned().unwrap_or_default();
    if options.preflight == PreflightMode::Strict {
        run_selftest(config, &plan, &argv, true)?;
        ensure_launch_not_cancelled(options.cancellation.as_deref())?;
    }

    let launch_started = Instant::now();
    let preflight_duration = launch_started.saturating_duration_since(preflight_started);
    ensure_launch_not_cancelled(options.cancellation.as_deref())?;
    let license_key = is_keyed_browser_binary(&plan.browser_binary)
        .then(|| resolve_cloakbrowser_license_key(&config.cloakbrowser_root))
        .flatten();
    // The keyed binary owns the actual license decision.  We only do a
    // read-only seat preflight when a key is available, and only wait for a
    // stale lease when no managed browser process is present.  This avoids a
    // needless second launch attempt (which can create another lease) while
    // keeping the official binary as the final authority.
    if !already_running {
        if let Some(key) = license_key.as_deref() {
            if is_keyed_browser_binary(&plan.browser_binary) {
                ensure_license_seat_available(
                    config,
                    key,
                    &plan.browser_binary,
                    options.cancellation.as_deref(),
                )?;
            }
        }
    }
    ensure_launch_not_cancelled(options.cancellation.as_deref())?;
    // `account_profile_is_running` also sees orphaned Chromium helpers. Only
    // a live primary process can receive a singleton tab request; otherwise
    // the normal launch path must create the first window.
    #[cfg(target_os = "macos")]
    let primary_running = running_browser_pid(&plan.browser_binary, &plan.profile_path)?.is_some();
    #[cfg(not(target_os = "macos"))]
    let primary_running = already_running;
    let reuse_existing_tab = prefer_existing_tab && primary_running;
    let status_file = if is_keyed_browser_binary(&plan.browser_binary) && !reuse_existing_tab {
        license::mint_status_file(&config.cloakbrowser_root)
    } else {
        None
    };
    // The Picker supplies an error channel, so a keyed launch can return at
    // native readiness and still surface a denial written a moment later. CLI
    // and library callers omit the channel and keep the original synchronous
    // grace period, preserving their error timing and semantics.
    let startup_policy = if !is_keyed_browser_binary(&plan.browser_binary)
        || already_running
        || (options.startup_error_sender.is_some() && status_file.is_some())
    {
        StartupPolicy::Fast
    } else {
        StartupPolicy::Conservative
    };
    let pid = match if reuse_existing_tab {
        launch_existing_profile_tab(
            &plan.browser_binary,
            &plan.profile_path,
            &url,
            (options.skip_geo || plan.geo.is_trusted())
                .then_some(plan.geo.timezone.as_deref())
                .flatten(),
            license_key.as_deref().map(|key| key.as_str()),
        )
    } else {
        launch_browser_process(
            &plan.browser_binary,
            &plan.profile_path,
            &argv,
            (options.skip_geo || plan.geo.is_trusted())
                .then_some(plan.geo.timezone.as_deref())
                .flatten(),
            license_key.as_deref().map(|key| key.as_str()),
            status_file.as_deref(),
            startup_policy,
        )
    } {
        Ok(pid) => pid,
        Err(err) => {
            license::remove_status_file(status_file.as_deref());
            return Err(err);
        }
    };
    if startup_policy == StartupPolicy::Fast && !already_running {
        if let (Some(path), Some(sender)) =
            (status_file.clone(), options.startup_error_sender.clone())
        {
            if spawn_startup_error_monitor(path.clone(), sender).is_err() {
                // Thread creation is exceptionally unlikely, but do not turn
                // it into a silent authorization false-success. Fall back to
                // the same bounded observation synchronously.
                if let Some(error) = wait_for_startup_denial(&path) {
                    license::remove_status_file(Some(&path));
                    return Err(error);
                }
            }
        }
    }
    let result = LaunchResult {
        account: plan.account.clone(),
        profile_path: plan.profile_path.clone(),
        browser_binary: plan.browser_binary.clone(),
        url,
        pid,
        launched_at: current_created_at(),
        diagnostics: LaunchDiagnostics {
            engine_major: plan.engine_major.clone(),
            engine_version: plan.engine_version.clone(),
            proxy_mode: plan.proxy.mode.clone(),
            proxy_display: plan.proxy.display.clone(),
            exit_ip: plan.geo.exit_ip.clone(),
            country: plan.geo.country.clone(),
            timezone: plan.geo.timezone.clone(),
            asn: plan.geo.asn.clone(),
            geo_consensus: plan.geo.consensus.clone(),
            identity: plan.identity.clone(),
            geo_cache_hit: plan.geo_cache_hit,
            preflight_ms: duration_millis(preflight_duration),
            launch_ms: duration_millis(launch_started.elapsed()),
            runtime: plan.runtime.clone(),
            capabilities: launch_capabilities(
                plan.identity.template == IdentityTemplate::HostNative,
                is_local_notrace_runtime(&plan.browser_binary),
            )
            .into_iter()
            .filter(|capability| {
                capability != "webrtc-exit-ip-binding"
                    || plan
                        .argv
                        .iter()
                        .any(|arg| arg.starts_with("--fingerprint-webrtc-ip="))
            })
            .collect(),
        },
    };

    if options.preflight == PreflightMode::Async {
        let _ = run_selftest(config, &plan, &argv, false);
    }

    Ok(result)
}

fn existing_profile_tab_args(profile_path: &Path, url: &str) -> [String; 2] {
    [
        format!("--user-data-dir={}", profile_path.display()),
        url.to_string(),
    ]
}

#[cfg(target_os = "macos")]
fn launch_existing_profile_tab(
    browser_binary: &Path,
    profile_path: &Path,
    url: &str,
    timezone: Option<&str>,
    license_key: Option<&str>,
) -> Result<u32> {
    running_browser_pid(browser_binary, profile_path)?.ok_or_else(|| {
        CloakError::BrowserStartup("账号浏览器刚刚关闭，无法在已有实例中打开授权标签页".into())
    })?;
    let args = existing_profile_tab_args(profile_path, url);
    let mut command = Command::new(browser_binary);
    command.args(args);
    if let Some(tz) = timezone {
        command.env("TZ", tz);
    }
    if let Some(key) = license_key {
        command.env("CLOAKBROWSER_LICENSE_KEY", key);
    } else {
        command.env_remove("CLOAKBROWSER_LICENSE_KEY");
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let mut request = command.spawn()?;
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(status) = request.try_wait()? {
            if !status.success() {
                return Err(CloakError::BrowserStartup(
                    "已有账号浏览器未能接收授权标签页请求".into(),
                ));
            }
            return running_browser_pid(browser_binary, profile_path)?.ok_or_else(|| {
                CloakError::BrowserStartup(
                    "授权标签页请求完成后，账号浏览器实例没有保持运行".into(),
                )
            });
        }
        if Instant::now() >= deadline {
            let _ = request.kill();
            let _ = request.wait();
            return Err(CloakError::BrowserStartup(
                "已有账号浏览器未在规定时间内接收授权标签页请求".into(),
            ));
        }
        thread::sleep(Duration::from_millis(50));
    }
}

#[cfg(not(target_os = "macos"))]
fn launch_existing_profile_tab(
    browser_binary: &Path,
    profile_path: &Path,
    url: &str,
    timezone: Option<&str>,
    license_key: Option<&str>,
) -> Result<u32> {
    let args = existing_profile_tab_args(profile_path, url);
    launch_browser_direct(
        browser_binary,
        &args,
        timezone,
        license_key,
        None,
        StartupPolicy::Fast,
    )
}

#[cfg(target_os = "macos")]
fn launch_browser_process(
    browser_binary: &Path,
    profile_path: &Path,
    argv: &[String],
    timezone: Option<&str>,
    license_key: Option<&str>,
    status_file: Option<&Path>,
    startup_policy: StartupPolicy,
) -> Result<u32> {
    let Some(app_bundle) = macos_app_bundle_for_binary(browser_binary) else {
        return launch_browser_direct(
            browser_binary,
            argv,
            timezone,
            license_key,
            status_file,
            startup_policy,
        );
    };

    let locale_bootstrap = argv.iter().any(|arg| arg == "-AppleLanguages");
    let deferred_url = locale_bootstrap.then(|| argv.last().cloned().unwrap_or_default());
    let initial_argv = if locale_bootstrap {
        // Cocoa needs paired language arguments, but Chromium also treats
        // their values as startup URLs. Initialize the profile without a
        // window, then send only the real URL through its normal singleton.
        let mut initial = argv[..argv.len() - 1]
            .iter()
            .filter(|arg| arg.as_str() != "--new-window")
            .cloned()
            .collect::<Vec<_>>();
        initial.push("--no-startup-window".to_string());
        initial
    } else {
        argv.to_vec()
    };

    // LaunchServices makes Chromium, rather than whichever Picker/account tile
    // happened to invoke it, the responsible process for macOS TCC. All account
    // entry points can therefore reuse one Bluetooth/passkey permission grant.
    let mut command = Command::new("/usr/bin/open");
    command
        .arg("-n")
        .args(["--stdin", "/dev/null"])
        .args(["--stdout", "/dev/null"])
        .args(["--stderr", "/dev/null"]);
    if let Some(tz) = timezone {
        command.arg("--env").arg(format!("TZ={tz}"));
    }
    // `open` propagates its own environment to the app it launches on macOS.
    // The keyed CloakBrowser binary reads this value at startup; keep it out of
    // Chromium argv and let the process environment carry it instead.
    if let Some(key) = license_key {
        command.env("CLOAKBROWSER_LICENSE_KEY", key);
    } else {
        command.env_remove("CLOAKBROWSER_LICENSE_KEY");
    }
    if let Some(path) = status_file {
        command.env(license::STATUS_FILE_ENV, path);
    } else {
        command.env_remove(license::STATUS_FILE_ENV);
    }
    command.arg(app_bundle).arg("--args").args(&initial_argv);
    command.stdin(Stdio::null());

    let output = command.output()?;
    if !output.status.success() {
        if let Some(code) = status_file.and_then(license::read_denial_code) {
            return Err(license::denial_error(code).expect("validated denial code"));
        }
        let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(CloakError::Io(io::Error::other(if detail.is_empty() {
            format!("LaunchServices failed with status {}", output.status)
        } else {
            format!("LaunchServices failed: {detail}")
        })));
    }

    let pid = wait_for_macos_browser_startup(
        browser_binary,
        profile_path,
        status_file,
        startup_policy,
        locale_bootstrap,
    )?;
    if let Some(url) = deferred_url {
        let status = Command::new(browser_binary)
            .arg(format!("--user-data-dir={}", profile_path.display()))
            .arg("--new-window")
            .arg(url)
            .env_remove("CLOAKBROWSER_LICENSE_KEY")
            .env_remove(license::STATUS_FILE_ENV)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()?;
        if !status.success() {
            return Err(CloakError::BrowserStartup(
                "原生语言已初始化，但正常页面窗口启动失败".into(),
            ));
        }
    }
    Ok(pid)
}

#[cfg(not(target_os = "macos"))]
fn launch_browser_process(
    browser_binary: &Path,
    _profile_path: &Path,
    argv: &[String],
    timezone: Option<&str>,
    license_key: Option<&str>,
    status_file: Option<&Path>,
    startup_policy: StartupPolicy,
) -> Result<u32> {
    launch_browser_direct(
        browser_binary,
        argv,
        timezone,
        license_key,
        status_file,
        startup_policy,
    )
}

fn launch_browser_direct(
    browser_binary: &Path,
    argv: &[String],
    timezone: Option<&str>,
    license_key: Option<&str>,
    status_file: Option<&Path>,
    startup_policy: StartupPolicy,
) -> Result<u32> {
    let mut command = Command::new(browser_binary);
    command.args(argv);
    if let Some(tz) = timezone {
        command.env("TZ", tz);
    }
    if let Some(key) = license_key {
        command.env("CLOAKBROWSER_LICENSE_KEY", key);
    } else {
        command.env_remove("CLOAKBROWSER_LICENSE_KEY");
    }
    if let Some(path) = status_file {
        command.env(license::STATUS_FILE_ENV, path);
    } else {
        command.env_remove(license::STATUS_FILE_ENV);
    }
    command.stdin(Stdio::null());
    command.stdout(Stdio::null());
    command.stderr(Stdio::null());
    let mut child = command.spawn()?;
    let pid = child.id();
    let started = Instant::now();
    let startup_window = match startup_policy {
        StartupPolicy::Fast => BROWSER_STARTUP_FAST_GRACE,
        StartupPolicy::Conservative => BROWSER_STARTUP_STABILITY,
    };
    while started.elapsed() < startup_window {
        if let Some(code) = status_file.and_then(license::read_denial_code) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(license::denial_error(code).expect("validated denial code"));
        }
        if let Some(status) = child.try_wait()? {
            return Err(browser_exit_error(status));
        }
        thread::sleep(BROWSER_STARTUP_POLL);
    }
    if let Some(code) = status_file.and_then(license::read_denial_code) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(license::denial_error(code).expect("validated denial code"));
    }
    Ok(pid)
}

/// Whether this resolved runtime belongs to the vendor's licensed distribution.
pub fn is_keyed_browser_binary(browser_binary: &Path) -> bool {
    version_sort_key(browser_binary).1
}

fn ensure_license_seat_available(
    config: &CloakConfig,
    license_key: &str,
    browser_binary: &Path,
    cancellation: Option<&AtomicBool>,
) -> Result<()> {
    license::wait_for_available_seat(
        cancellation,
        || license::query_session_seats(license_key),
        || browser_has_primary_process(config, browser_binary),
    )
}

fn browser_has_primary_process(config: &CloakConfig, browser_binary: &Path) -> Result<bool> {
    #[cfg(target_os = "macos")]
    {
        let _ = browser_binary;
        let status = browser_process_status(config)?;
        Ok(status.browser_count + status.helper_count > 0)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = config;
        Ok(running_process_command_lines()?
            .lines()
            .any(|line| command_line_runs_browser(line, browser_binary)))
    }
}

#[cfg(any(test, not(target_os = "macos")))]
fn command_line_runs_browser(command: &str, browser_binary: &Path) -> bool {
    let command = command.trim_start();
    let executable = browser_binary.to_string_lossy();
    let direct = command
        .strip_prefix(executable.as_ref())
        .is_some_and(|rest| {
            rest.is_empty()
                || rest
                    .chars()
                    .next()
                    .map(char::is_whitespace)
                    .unwrap_or(false)
        });
    let quoted_executable = format!("\"{executable}\"");
    let quoted = command
        .strip_prefix(&quoted_executable)
        .is_some_and(|rest| {
            rest.is_empty()
                || rest
                    .chars()
                    .next()
                    .map(char::is_whitespace)
                    .unwrap_or(false)
        });
    (direct || quoted) && !command.contains(" --type=")
}

#[cfg(target_os = "macos")]
fn wait_for_macos_browser_startup(
    browser_binary: &Path,
    profile_path: &Path,
    status_file: Option<&Path>,
    startup_policy: StartupPolicy,
    locale_bootstrap: bool,
) -> Result<u32> {
    let deadline = Instant::now() + BROWSER_STARTUP_TIMEOUT;
    let mut stable_pid: Option<u32> = None;
    let mut stable_since: Option<Instant> = None;
    let mut missing_since: Option<Instant> = None;

    loop {
        if let Some(code) = status_file.and_then(license::read_denial_code) {
            return Err(license::denial_error(code).expect("validated denial code"));
        }

        let current_pid = running_browser_pid(browser_binary, profile_path)?;
        match current_pid {
            Some(pid) => {
                // Chromium may replace its browser process during early
                // LaunchServices hand-off. Treat continuous presence of a
                // matching primary process as stable even if the PID changes.
                stable_pid = Some(pid);
                stable_since.get_or_insert_with(Instant::now);
                missing_since = None;
                let ready = if locale_bootstrap {
                    profile_path.join("SingletonSocket").exists()
                } else {
                    match startup_policy {
                        StartupPolicy::Fast => macos_process_finished_launching(pid),
                        StartupPolicy::Conservative => stable_since
                            .map(|started| started.elapsed() >= BROWSER_STARTUP_STABILITY)
                            .unwrap_or(false),
                    }
                };
                if ready {
                    if let Some(code) = status_file.and_then(license::read_denial_code) {
                        return Err(license::denial_error(code).expect("validated denial code"));
                    }
                    return Ok(pid);
                }
            }
            None => {
                if stable_pid.is_some() {
                    missing_since.get_or_insert_with(Instant::now);
                }
                if missing_since
                    .map(|started| started.elapsed() >= BROWSER_EXIT_GRACE)
                    .unwrap_or(false)
                {
                    if let Some(code) = status_file.and_then(license::read_denial_code) {
                        return Err(license::denial_error(code).expect("validated denial code"));
                    }
                    return Err(CloakError::BrowserStartup(
                        "Chromium 在启动阶段退出，未能保持稳定进程".to_string(),
                    ));
                }
            }
        }

        if Instant::now() >= deadline {
            if let Some(code) = status_file.and_then(license::read_denial_code) {
                return Err(license::denial_error(code).expect("validated denial code"));
            }
            return Err(CloakError::BrowserStartup(format!(
                "LaunchServices 已返回，但 Chromium 未在 {} 秒内保持运行",
                BROWSER_STARTUP_TIMEOUT.as_secs()
            )));
        }
        thread::sleep(BROWSER_STARTUP_POLL);
    }
}

#[cfg(target_os = "macos")]
fn macos_process_finished_launching(pid: u32) -> bool {
    // This is the same LaunchServices/AppKit signal used by macOS to indicate
    // that an application has entered its main run loop. It is a stronger
    // readiness boundary than merely seeing a Chromium PID, while avoiding a
    // fixed sleep on the normal, preflight-validated path.
    objc2_app_kit::NSRunningApplication::runningApplicationWithProcessIdentifier(pid as _)
        .is_some_and(|application| application.isFinishedLaunching())
}

fn browser_exit_error(status: std::process::ExitStatus) -> CloakError {
    if let Some(code) = status.code() {
        if let Ok(code) = u8::try_from(code) {
            if let Some(error) = license::denial_error(code) {
                return error;
            }
        }
        return CloakError::BrowserStartup(format!("Chromium 在启动阶段退出（exit code {code}）"));
    }
    CloakError::BrowserStartup("Chromium 在启动阶段被信号终止".to_string())
}

/// Observe the status file after a fast Picker return. CloakBrowser performs
/// part of its license handshake inside the launched process and can write a
/// denial after the process has already entered its native run loop. Keeping
/// this bounded monitor in the core lets the UI be responsive without turning
/// that late denial into a silent false success. The file contains only the
/// documented numeric code and is consumed on read; no key or browser data is
/// exposed to the callback.
fn spawn_startup_error_monitor(path: PathBuf, sender: mpsc::Sender<String>) -> io::Result<()> {
    thread::Builder::new()
        .name("cloak-startup-license-monitor".to_string())
        .spawn(move || {
            let deadline = Instant::now() + BROWSER_STARTUP_STABILITY;
            while Instant::now() < deadline {
                if let Some(code) = license::read_denial_code(&path) {
                    if let Some(error) = license::denial_error(code) {
                        let _ = sender.send(error.to_string());
                    }
                    return;
                }
                thread::sleep(BROWSER_STARTUP_POLL);
            }
            license::remove_status_file(Some(&path));
        })
        .map(|_| ())
}

fn wait_for_startup_denial(path: &Path) -> Option<CloakError> {
    let deadline = Instant::now() + BROWSER_STARTUP_STABILITY;
    while Instant::now() < deadline {
        if let Some(code) = license::read_denial_code(path) {
            return license::denial_error(code);
        }
        thread::sleep(BROWSER_STARTUP_POLL);
    }
    None
}

fn macos_app_bundle_for_binary(browser_binary: &Path) -> Option<&Path> {
    let macos_dir = browser_binary.parent()?;
    let contents_dir = macos_dir.parent()?;
    let app_bundle = contents_dir.parent()?;
    if macos_dir.file_name()? != OsStr::new("MacOS")
        || contents_dir.file_name()? != OsStr::new("Contents")
        || app_bundle.extension()? != OsStr::new("app")
    {
        return None;
    }
    Some(app_bundle)
}

#[cfg(target_os = "macos")]
pub(crate) fn running_browser_pid(
    browser_binary: &Path,
    profile_path: &Path,
) -> Result<Option<u32>> {
    let output = Command::new("ps")
        .args(["axww", "-o", "pid=,command="])
        .output()?;
    Ok(browser_pid_from_process_listing(
        &String::from_utf8_lossy(&output.stdout),
        browser_binary,
        profile_path,
    ))
}

fn browser_pid_from_process_listing(
    listing: &str,
    browser_binary: &Path,
    profile_path: &Path,
) -> Option<u32> {
    let executable = browser_binary.to_string_lossy();
    let needle = user_data_dir_needle(profile_path);
    listing.lines().find_map(|line| {
        let mut fields = line.trim_start().splitn(2, |ch: char| ch.is_whitespace());
        let pid = fields.next()?.parse::<u32>().ok()?;
        let command = fields.next()?.trim_start();
        let rest = command.strip_prefix(executable.as_ref())?;
        if !rest.chars().next().is_some_and(char::is_whitespace)
            || command.contains(" --type=")
            || !command_line_mentions_user_data_dir(command, &needle)
        {
            return None;
        }
        Some(pid)
    })
}

pub fn maybe_run_relay_supervisor() -> Result<bool> {
    let mut args = env::args_os();
    let _program = args.next();
    let Some(mode) = args.next() else {
        return Ok(false);
    };
    if mode.as_os_str() != OsStr::new("--cloak-relay-supervisor") {
        return Ok(false);
    }
    let request_path = args
        .next()
        .ok_or_else(|| CloakError::Relay("missing relay request path".to_string()))?;
    let state_path = args
        .next()
        .ok_or_else(|| CloakError::Relay("missing relay state path".to_string()))?;
    if args.next().is_some() {
        return Err(CloakError::Relay(
            "unexpected relay supervisor arguments".to_string(),
        ));
    }
    run_relay_supervisor(&PathBuf::from(request_path), &PathBuf::from(state_path))?;
    Ok(true)
}

fn ensure_supervised_relay(profile_path: &Path, upstream_url: &str) -> Result<u16> {
    let relay_dir = profile_path.join(".cloak-relay");
    fs::create_dir_all(&relay_dir)?;
    secure_dir(&relay_dir)?;

    let upstream_hash = relay_hash(upstream_url);
    let request_path = relay_dir.join(format!("{upstream_hash}.request.json"));
    let state_path = relay_dir.join(format!("{upstream_hash}.state.json"));

    if let Some(port) = live_supervised_relay_port(&state_path, &upstream_hash)? {
        return Ok(port);
    }

    let request = RelayRequest {
        upstream_url: upstream_url.to_string(),
    };
    write_secret_atomic(&request_path, &serde_json::to_string(&request)?)?;

    let supervisor_bin = env::var_os("CLOAK_RELAY_SUPERVISOR_BIN")
        .map(PathBuf::from)
        .unwrap_or(env::current_exe()?);
    let mut command = Command::new(supervisor_bin);
    command
        .arg("--cloak-relay-supervisor")
        .arg(&request_path)
        .arg(&state_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command.spawn()?;

    let started_at = Instant::now();
    while started_at.elapsed() < Duration::from_secs(5) {
        if let Some(port) = live_supervised_relay_port(&state_path, &upstream_hash)? {
            return Ok(port);
        }
        std::thread::sleep(Duration::from_millis(100));
    }

    Err(CloakError::Relay(
        "background relay supervisor did not become ready".to_string(),
    ))
}

fn run_relay_supervisor(request_path: &Path, state_path: &Path) -> Result<()> {
    let body = fs::read_to_string(request_path)?;
    let request: RelayRequest = serde_json::from_str(&body)?;
    let upstream_hash = relay_hash(&request.upstream_url);
    if let Some(parent) = state_path.parent() {
        fs::create_dir_all(parent)?;
        secure_dir(parent)?;
    }

    relay::serve_forever(&request.upstream_url, |port| {
        let state = RelayState {
            upstream_hash,
            port,
            pid: std::process::id(),
        };
        let encoded = serde_json::to_string(&state).map_err(|err| err.to_string())?;
        write_secret_atomic(state_path, &encoded).map_err(|err| err.to_string())?;
        let _ = fs::remove_file(request_path);
        Ok(())
    })
    .map_err(CloakError::Relay)
}

fn live_supervised_relay_port(state_path: &Path, expected_hash: &str) -> Result<Option<u16>> {
    if !state_path.exists() {
        return Ok(None);
    }

    let Ok(body) = fs::read_to_string(state_path) else {
        return Ok(None);
    };
    let Ok(state) = serde_json::from_str::<RelayState>(&body) else {
        let _ = fs::remove_file(state_path);
        return Ok(None);
    };
    if state.upstream_hash != expected_hash || state.port == 0 {
        return Ok(None);
    }
    if local_socks5_ready(state.port) {
        Ok(Some(state.port))
    } else {
        let _ = fs::remove_file(state_path);
        Ok(None)
    }
}

fn local_socks5_ready(port: u16) -> bool {
    // Probe the IPv4 loopback address that relay::serve_forever binds. Resolving
    // "localhost" yields the IPv6 loopback first on macOS, so the probe used to
    // connect where nothing listens and reported every relay as dead.
    let loopback = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let Ok(mut stream) = StdTcpStream::connect_timeout(&loopback, Duration::from_millis(250))
    else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(250)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(250)));
    if stream.write_all(&[0x05, 0x01, 0x00]).is_err() {
        return false;
    }
    let mut response = [0u8; 2];
    stream.read_exact(&mut response).is_ok() && response == [0x05, 0x00]
}

fn relay_hash(upstream_url: &str) -> String {
    let digest = Sha256::digest(upstream_url.as_bytes());
    hex_digest(&digest)
}

fn account_profile_is_running(profile_path: &Path) -> Result<bool> {
    let needle = user_data_dir_needle(profile_path);
    running_process_command_lines().map(|commands| {
        commands
            .lines()
            .any(|command| command_line_mentions_user_data_dir(command, &needle))
    })
}

fn user_data_dir_needle(profile_path: &Path) -> String {
    format!("--user-data-dir={}", profile_path.display())
}

fn command_line_mentions_user_data_dir(command: &str, needle: &str) -> bool {
    let Some(index) = command.find(needle) else {
        return false;
    };
    let rest = &command[index + needle.len()..];
    rest.is_empty()
        || rest
            .chars()
            .next()
            .map(|ch| ch.is_whitespace() || matches!(ch, '"' | '\''))
            .unwrap_or(true)
}

#[cfg(target_os = "windows")]
fn running_process_command_lines() -> Result<String> {
    let output = Command::new("powershell")
        .args([
            "-NoProfile",
            "-Command",
            "Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }",
        ])
        .output()?;
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

#[cfg(not(target_os = "windows"))]
fn running_process_command_lines() -> Result<String> {
    let output = Command::new("ps")
        .args(["axww", "-o", "command="])
        .output()?;
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

fn hex_digest(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

pub fn prepare_account_extension(config: &CloakConfig, plan: &LaunchPlan) -> Result<()> {
    prepare_companion_extension(config, plan, companion_page_spoof_enabled())?;
    prepare_crx_extensions(config, &plan.profile_path)?;
    Ok(())
}

/// Emit the MAIN-world seed handoff. The seed is the value behind
/// `--fingerprint=<seed>`: unique per account and stable across cookie clears
/// and proxy changes, so a plain global would be a super-cookie that links every
/// account this browser exists to keep apart. A non-enumerable property lets
/// apply.js consume and delete it during document_start, before page scripts run.
fn seed_handoff_script(seed: &str) -> String {
    format!(
        "Object.defineProperty(window, \"__cloakSeedHandoff\", {{ value: \"{seed}\", configurable: true, enumerable: false, writable: true }});"
    )
}

fn prepare_companion_extension(
    config: &CloakConfig,
    plan: &LaunchPlan,
    page_spoof_enabled: bool,
) -> Result<()> {
    if plan.extension_runtime_path.exists() {
        fs::remove_dir_all(&plan.extension_runtime_path)?;
    }
    copy_dir(&config.extension_source, &plan.extension_runtime_path)?;
    secure_dir_recursive(&plan.extension_runtime_path)?;
    // Non-enumerable handoff: apply.js deletes it during document_start, so the
    // per-account fingerprint seed never reaches page scripts as a super-cookie.
    let seed_script = if page_spoof_enabled {
        format!("{}\n", seed_handoff_script(&plan.seed))
    } else {
        format!("{}\n", seed_handoff_script(""))
    };
    // Non-enumerable, and spoof.js deletes it the moment it reads it. A plain
    // assignment left the forged identity standing in Object.keys(window) for the
    // life of the page — the bare engine lists nothing there, so it both named
    // the companion and handed any page the forgery to diff against navigator.
    let identity_script = format!(
        "Object.defineProperty(window, \"__cloakBrowserIdentity\", {{ value: {}, configurable: true, enumerable: false, writable: true }});\n",
        serde_json::to_string(&plan.browser_identity)?
    );
    let worker_identity_script = format!(
        "self.__cloakBrowserIdentity = {};\n",
        serde_json::to_string(&plan.browser_identity)?
    );
    let header_rules = format!(
        "{}\n",
        serde_json::to_string_pretty(&browser_identity_header_rules(&plan.browser_identity))?
    );
    write_secret_atomic(
        &plan.extension_runtime_path.join("account-seed-main.js"),
        &seed_script,
    )?;
    write_secret_atomic(
        &plan.extension_runtime_path.join("browser-identity-main.js"),
        &identity_script,
    )?;
    write_secret_atomic(
        &plan
            .extension_runtime_path
            .join("browser-identity-worker.js"),
        &worker_identity_script,
    )?;
    write_secret_atomic(
        &plan
            .extension_runtime_path
            .join("rules/browser-identity-headers.json"),
        &header_rules,
    )?;
    if !page_spoof_enabled {
        strip_companion_page_scripts(&plan.extension_runtime_path.join("manifest.json"))?;
    }
    Ok(())
}

pub fn self_check(config: &CloakConfig) -> Result<String> {
    let report = self_check_report(config)?;
    if !report.ok {
        return Err(CloakError::PrivacyGate(report.runtime.message));
    }
    Ok(report.message)
}

pub fn self_check_report(config: &CloakConfig) -> Result<SelfCheckReport> {
    let accounts = list_accounts(config)?;
    if !config.extension_source.is_dir() {
        return Err(CloakError::ExtensionMissing(
            config.extension_source.clone(),
        ));
    }
    let resolved = resolve_browser(config)?;
    let runtime = browser_runtime_status(config, &resolved)?;
    let ok = !runtime.blocks_launch;
    let message = format!(
        "cloak: {} ({} account(s)); runtime={}; browser={}; extension={}",
        if ok { "ok" } else { "blocked" },
        accounts.len(),
        runtime.message,
        resolved.binary.display(),
        config.extension_source.display()
    );
    Ok(SelfCheckReport {
        ok,
        message,
        account_count: accounts.len(),
        browser_binary: resolved.binary,
        extension_path: config.extension_source.clone(),
        runtime,
    })
}

/// Profile directory of an account that must already exist. Every caller is a
/// mutator (proxy, region, group, mark, locale, archive); without the existence
/// check a mistyped name silently created a new account and wrote the proxy
/// credentials into it, and that ghost account had no pinned seed, so it fell
/// back to a name-derived fingerprint that is reproducible on any machine.
fn ensure_profile(config: &CloakConfig, name: &str) -> Result<PathBuf> {
    validate_account_name(name)?;
    let profile = config.profile_dir(name);
    if !profile.is_dir() {
        return Err(CloakError::AccountMissing(name.to_string()));
    }
    secure_account_dir(&profile)?;
    Ok(profile)
}

fn pinned_seed(profile_path: &Path) -> Result<Option<String>> {
    let Some(seed) = read_first_line(&profile_path.join(".cloak-seed"))? else {
        return Ok(None);
    };
    if seed.len() >= 4 && seed.len() <= 5 && seed.bytes().all(|b| b.is_ascii_digit()) {
        Ok(Some(seed))
    } else {
        Ok(None)
    }
}

fn account_created_at(profile_path: &Path) -> Result<u64> {
    if let Some(raw) = read_first_line(&profile_path.join(".cloak-created-at"))? {
        if let Ok(created_at) = raw.parse::<u64>() {
            return Ok(created_at);
        }
    }

    let metadata = fs::metadata(profile_path)?;
    let created_at = metadata.created().or_else(|_| metadata.modified()).ok();
    Ok(created_at.map(system_time_micros).unwrap_or(0))
}

fn account_deleted_at(profile_path: &Path) -> Result<Option<u64>> {
    if let Some(raw) = read_first_line(&profile_path.join(".cloak-deleted-at"))? {
        if let Ok(deleted_at) = raw.parse::<u64>() {
            if deleted_at > 0 {
                return Ok(Some(deleted_at));
            }
        }
    }

    // Accounts archived before the trash workflow existed do not have an
    // explicit deletion timestamp. Their marker modification time is the best
    // non-destructive approximation available without rewriting profile data.
    let fallback = [".cloak-trashed", ".cloak-archived"]
        .iter()
        .filter_map(|marker| fs::metadata(profile_path.join(marker)).ok())
        .filter_map(|metadata| metadata.modified().ok())
        .map(system_time_micros)
        .max()
        .filter(|deleted_at| *deleted_at > 0);
    Ok(fallback)
}

fn pin_account_created_at(profile_path: &Path) -> Result<u64> {
    let created_at = account_created_at(profile_path)?;
    write_secret_atomic(
        &profile_path.join(".cloak-created-at"),
        &created_at.to_string(),
    )?;
    Ok(created_at)
}

fn current_created_at() -> u64 {
    system_time_micros(SystemTime::now())
}

fn current_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn duration_millis(duration: Duration) -> u64 {
    duration.as_millis().min(u128::from(u64::MAX)) as u64
}

fn system_time_micros(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .map(|duration| {
            duration
                .as_secs()
                .saturating_mul(1_000_000)
                .saturating_add(u64::from(duration.subsec_micros()))
        })
        .unwrap_or(0)
}

fn proxy_config(raw: &str) -> Result<ProxyConfig> {
    let url = Url::parse(raw)?;
    let scheme = url.scheme();
    if !matches!(scheme, "socks5" | "http" | "https") {
        return Err(CloakError::InvalidProxy);
    }
    let host = url.host_str().ok_or(CloakError::InvalidProxy)?;
    let port = url.port().ok_or(CloakError::InvalidProxy)?;
    let hostport = format!("{host}:{port}");
    let has_auth = !url.username().is_empty();
    let mode = match scheme {
        "socks5" => ProxyMode::Relay,
        "http" | "https" if has_auth => ProxyMode::Relay,
        "http" | "https" => ProxyMode::Direct,
        _ => return Err(CloakError::InvalidProxy),
    };
    let relay_needed = mode == ProxyMode::Relay;
    let browser_arg = match mode {
        ProxyMode::None => None,
        ProxyMode::Direct => Some(raw.to_string()),
        ProxyMode::Relay => Some(RELAY_PLACEHOLDER.to_string()),
    };
    let reqwest_proxy_url = if scheme == "socks5" {
        Some(raw.replacen("socks5://", "socks5h://", 1))
    } else {
        Some(raw.to_string())
    };
    let display = if relay_needed {
        format!("{scheme}://{hostport}（经本机 SOCKS5 中继）")
    } else {
        format!("{scheme}://{hostport}")
    };
    Ok(ProxyConfig {
        raw_url: Some(raw.to_string()),
        mode,
        display,
        browser_arg,
        relay_needed,
        reqwest_proxy_url,
    })
}

fn no_proxy_config() -> ProxyConfig {
    ProxyConfig {
        raw_url: None,
        mode: ProxyMode::None,
        display: "关（系统 VPN / 直连）".to_string(),
        browser_arg: None,
        relay_needed: false,
        reqwest_proxy_url: None,
    }
}

fn discover_extra_extensions(
    _config: &CloakConfig,
    profile_path: &Path,
    extension_runtime_path: &Path,
) -> Result<ExtraExtensionPlan> {
    let mut load_extension_paths = vec![extension_runtime_path.to_path_buf()];
    let mut extra_extension_paths = Vec::new();
    let mut selftest_extension_paths = Vec::new();

    for item in extra_extension_items(profile_path)? {
        extra_extension_paths.push(item.load_path.clone());
        load_extension_paths.push(item.load_path.clone());
        if item.include_in_selftest {
            selftest_extension_paths.push(item.load_path);
        }
    }

    Ok(ExtraExtensionPlan {
        load_extension_paths,
        extra_extension_paths,
        selftest_extension_paths,
    })
}

fn extra_extension_items(profile_path: &Path) -> Result<Vec<ExtraExtensionItem>> {
    if !extra_extensions_enabled() {
        return Ok(Vec::new());
    }

    let root = extra_extensions_root()?;
    if !root.is_dir() {
        return Ok(Vec::new());
    }

    let mut items = Vec::new();
    let root_entries = extra_extension_root_entries(&root)?;
    let mut manifest_paths = Vec::new();
    for path in &root_entries {
        if path.is_dir() {
            let manifest = path.join("manifest.json");
            if manifest.is_file() {
                manifest_paths.push(manifest);
            }
        }
    }
    manifest_paths.sort();
    for manifest in manifest_paths {
        let Some(dir) = manifest.parent().map(Path::to_path_buf) else {
            continue;
        };
        let base = dir
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_default();
        if base == "cloak-companion" || path_contains_comma(&dir) {
            continue;
        }
        items.push(ExtraExtensionItem {
            source_path: dir.clone(),
            load_path: dir,
            include_in_selftest: base != "Chromium Web Store 插件",
            kind: ExtraExtensionKind::Directory,
        });
    }

    let extra_runtime = profile_path.join(".cloak-extra-extensions");
    let mut crx_paths = Vec::new();
    for path in &root_entries {
        if path.is_file() && path.extension().and_then(OsStr::to_str) == Some("crx") {
            crx_paths.push(path.clone());
        }
    }
    crx_paths.sort();
    for crx in crx_paths {
        if path_contains_comma(&crx) {
            continue;
        }
        if crx.to_string_lossy().contains("沉浸式翻译") {
            continue;
        }
        let slug = slug_for_path(&crx);
        if slug.is_empty() {
            continue;
        }
        items.push(ExtraExtensionItem {
            source_path: crx.clone(),
            load_path: extra_runtime.join(slug),
            include_in_selftest: true,
            kind: ExtraExtensionKind::Crx,
        });
    }

    Ok(items)
}

fn extra_extension_root_entries(root: &Path) -> Result<Vec<PathBuf>> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(err) if optional_extra_extension_io_error(&err) => {
            eprintln!(
                "warn: default extra extension directory is not readable; skipping optional extensions: {} ({})",
                root.display(),
                err
            );
            return Ok(Vec::new());
        }
        Err(err) => return Err(err.into()),
    };

    let mut paths = Vec::new();
    for entry in entries {
        match entry {
            Ok(entry) => paths.push(entry.path()),
            Err(err) if optional_extra_extension_io_error(&err) => {
                eprintln!(
                    "warn: failed to inspect an optional extension entry under {} ({})",
                    root.display(),
                    err
                );
            }
            Err(err) => return Err(err.into()),
        }
    }
    Ok(paths)
}

fn optional_extra_extension_io_error(err: &io::Error) -> bool {
    matches!(
        err.kind(),
        io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied
    )
}

fn prepare_crx_extensions(_config: &CloakConfig, profile_path: &Path) -> Result<()> {
    for item in extra_extension_items(profile_path)? {
        if item.kind != ExtraExtensionKind::Crx {
            continue;
        }
        if let Err(err) = unpack_crx_extension(&item.source_path, &item.load_path) {
            eprintln!(
                "warn: failed to unpack CRX extension: {} ({})",
                item.source_path.display(),
                err
            );
            continue;
        }
        secure_dir_recursive(&item.load_path)?;
    }
    Ok(())
}

fn unpack_crx_extension(crx: &Path, dest: &Path) -> Result<()> {
    if dest.exists() {
        fs::remove_dir_all(dest)?;
    }
    fs::create_dir_all(dest)?;

    let data = fs::read(crx)?;
    if data.len() < 12 || &data[0..4] != b"Cr24" {
        return Err(invalid_data("not a CRX file"));
    }
    let version = read_le_u32(&data[4..8])?;
    let start = match version {
        2 => {
            if data.len() < 16 {
                return Err(invalid_data("truncated CRX v2 header"));
            }
            let public_key_len = read_le_u32(&data[8..12])? as usize;
            let signature_len = read_le_u32(&data[12..16])? as usize;
            16usize
                .checked_add(public_key_len)
                .and_then(|offset| offset.checked_add(signature_len))
                .ok_or_else(|| {
                    io::Error::new(io::ErrorKind::InvalidData, "CRX v2 header overflow")
                })?
        }
        3 => {
            let header_len = read_le_u32(&data[8..12])? as usize;
            12usize.checked_add(header_len).ok_or_else(|| {
                io::Error::new(io::ErrorKind::InvalidData, "CRX v3 header overflow")
            })?
        }
        _ => return Err(invalid_data("unsupported CRX version")),
    };
    if start >= data.len() {
        return Err(invalid_data("CRX zip payload missing"));
    }

    let reader = Cursor::new(&data[start..]);
    let mut archive = zip::ZipArchive::new(reader).map_err(zip_error)?;
    for index in 0..archive.len() {
        let mut file = archive.by_index(index).map_err(zip_error)?;
        let Some(name) = file.enclosed_name() else {
            return Err(invalid_data("unsafe path in CRX"));
        };
        let target = dest.join(name);
        if file.is_dir() {
            fs::create_dir_all(&target)?;
            continue;
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut output = fs::File::create(&target)?;
        io::copy(&mut file, &mut output)?;
    }

    if !dest.join("manifest.json").is_file() {
        let _ = fs::remove_dir_all(dest);
        return Err(invalid_data("manifest.json missing after CRX unpack"));
    }
    Ok(())
}

fn join_extension_paths(paths: &[PathBuf]) -> String {
    paths
        .iter()
        .map(|path| path.display().to_string())
        .collect::<Vec<_>>()
        .join(",")
}

fn extra_extensions_enabled() -> bool {
    !matches!(
        env::var("CLOAK_EXTRA_EXTENSIONS").ok().as_deref(),
        Some("0" | "off" | "false" | "no" | "NO" | "FALSE" | "OFF")
    )
}

fn extra_extensions_root() -> Result<PathBuf> {
    if let Some(path) = env::var_os("CLOAK_EXTRA_EXTENSIONS_DIR") {
        return Ok(PathBuf::from(path));
    }
    let home = home_dir()?;
    let local_cache = default_extensions_root(&home);
    if local_cache.is_dir() {
        return Ok(local_cache);
    }
    Ok(home
        .join("Library/Mobile Documents/com~apple~CloudDocs/电脑文件/Google插件/Cloak 浏览器插件"))
}

#[cfg(target_os = "macos")]
fn default_extensions_root(home: &Path) -> PathBuf {
    home.join("Library/Application Support/NoTrace Browser/Default Extensions")
}

#[cfg(not(target_os = "macos"))]
fn default_extensions_root(home: &Path) -> PathBuf {
    home.join(".config/NoTrace Browser/Default Extensions")
}

fn legacy_default_extensions_root(home: &Path) -> PathBuf {
    home.join("Library/Application Support/ChatGPT Cloak/Default Extensions")
}

fn ensure_legacy_rename_compat(config: &CloakConfig) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        let home = home_dir()?;
        let legacy_root = home.join("Library/Application Support/ChatGPT Cloak");
        let legacy_accounts = legacy_root.join("Accounts");
        if config.account_base.is_dir() && !path_exists_or_symlink(&legacy_accounts) {
            fs::create_dir_all(&legacy_root)?;
            secure_dir(&legacy_root)?;
            symlink_path(&config.account_base, &legacy_accounts)?;
        }

        ensure_legacy_default_extension_links(
            &default_extensions_root(&home),
            &legacy_default_extensions_root(&home),
        )?;
    }
    Ok(())
}

fn ensure_legacy_default_extension_links(current_root: &Path, legacy_root: &Path) -> Result<()> {
    if !current_root.is_dir() {
        return Ok(());
    }
    if !path_exists_or_symlink(legacy_root) {
        if let Some(parent) = legacy_root.parent() {
            fs::create_dir_all(parent)?;
            secure_dir(parent)?;
        }
        symlink_path(current_root, legacy_root)?;
        return Ok(());
    }
    if !legacy_root.is_dir() {
        return Ok(());
    }

    for entry in fs::read_dir(current_root)? {
        let entry = entry?;
        let name = entry.file_name();
        if name == OsStr::new(".DS_Store") {
            continue;
        }
        let legacy_path = legacy_root.join(&name);
        if !path_exists_or_symlink(&legacy_path) {
            symlink_path(&entry.path(), &legacy_path)?;
        }
    }
    Ok(())
}

fn path_exists_or_symlink(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

#[cfg(unix)]
fn symlink_path(src: &Path, dst: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(src, dst)
}

#[cfg(windows)]
fn symlink_path(src: &Path, dst: &Path) -> io::Result<()> {
    if src.is_dir() {
        std::os::windows::fs::symlink_dir(src, dst)
    } else {
        std::os::windows::fs::symlink_file(src, dst)
    }
}

fn slug_for_path(path: &Path) -> String {
    let name = path
        .file_name()
        .map(|value| value.to_string_lossy())
        .unwrap_or_default();
    let mut out = String::new();
    let mut last_was_replacement = false;
    for ch in name.chars() {
        if ch == '_' {
            if !last_was_replacement {
                out.push('_');
                last_was_replacement = true;
            }
        } else if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-') {
            out.push(ch);
            last_was_replacement = false;
        } else if !last_was_replacement {
            out.push('_');
            last_was_replacement = true;
        }
    }
    out.trim_matches('_').to_string()
}

fn path_contains_comma(path: &Path) -> bool {
    path.to_string_lossy().contains(',')
}

fn read_le_u32(bytes: &[u8]) -> Result<u32> {
    if bytes.len() < 4 {
        return Err(invalid_data("not enough bytes for u32"));
    }
    Ok(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn invalid_data(message: &str) -> CloakError {
    io::Error::new(io::ErrorKind::InvalidData, message).into()
}

fn zip_error(err: zip::result::ZipError) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, err)
}

fn lookup_geo(proxy: &ProxyConfig, cancellation: Option<&AtomicBool>) -> Result<GeoPlan> {
    ensure_launch_not_cancelled(cancellation)?;
    let mut best_result: Option<GeoPlan> = None;
    for _ in 0..GEO_LOOKUP_ATTEMPTS {
        let Some(geo) = lookup_geo_attempt(proxy, cancellation)? else {
            continue;
        };
        if geo.is_trusted() {
            return Ok(geo);
        }
        let replace = best_result
            .as_ref()
            .map(|current| geo.observations.len() > current.observations.len())
            .unwrap_or(true);
        if replace {
            best_result = Some(geo);
        }
    }
    if let Some(geo) = best_result {
        return Ok(geo);
    }
    let total_timeout_secs = GEO_ATTEMPT_TIMEOUT_SECS * GEO_LOOKUP_ATTEMPTS as u64;
    Err(CloakError::Io(io::Error::new(
        io::ErrorKind::TimedOut,
        format!(
            "GeoIP providers did not return a complete IP/timezone result after {GEO_LOOKUP_ATTEMPTS} attempts ({total_timeout_secs} seconds total)"
        ),
    )))
}

#[cfg(test)]
fn first_complete_geo<F>(attempts: usize, mut attempt: F) -> Result<Option<GeoPlan>>
where
    F: FnMut() -> Result<Option<GeoPlan>>,
{
    for _ in 0..attempts {
        if let Some(geo) = attempt()? {
            return Ok(Some(geo));
        }
    }
    Ok(None)
}

fn lookup_geo_attempt(
    proxy: &ProxyConfig,
    cancellation: Option<&AtomicBool>,
) -> Result<Option<GeoPlan>> {
    ensure_launch_not_cancelled(cancellation)?;
    let sources = [
        ("https://ipwho.is/", "ipwho"),
        ("https://ipinfo.io/json", "ipinfo"),
        ("https://get.geojs.io/v1/ip/geo.json", "geojs"),
    ];
    // Race independent providers within a short round. lookup_geo starts a
    // second round with a fresh client when every request in the first round
    // stalls or returns incomplete data, avoiding reuse of a bad DNS/TLS path.
    let (sender, receiver) = mpsc::channel();
    let source_count = sources.len();
    for (url, source) in sources {
        let configured = proxy.reqwest_proxy_url.clone();
        let sender = sender.clone();
        thread::spawn(move || {
            let query = || -> Option<GeoObservation> {
                let mut builder = Client::builder()
                    .timeout(Duration::from_secs(GEO_ATTEMPT_TIMEOUT_SECS))
                    .redirect(reqwest::redirect::Policy::none());
                if let Some(route) = configured {
                    builder = builder.proxy(reqwest::Proxy::all(route).ok()?);
                } else {
                    // Explicit process proxies keep reqwest's NO_PROXY semantics.
                    // GUI launches normally lack those variables; consult the
                    // macOS per-URL route (including system proxy exceptions).
                    #[cfg(target_os = "macos")]
                    if !["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
                        .iter()
                        .any(|k| env::var_os(k).is_some_and(|v| !v.is_empty()))
                    {
                        builder = builder.no_proxy();
                        if let Some(route) = geo_system_route::proxy_for(url).ok()? {
                            builder = builder.proxy(reqwest::Proxy::all(route).ok()?);
                        }
                    }
                }
                let response = builder.build().ok()?.get(url).send().ok()?;
                if !response.status().is_success() {
                    return None;
                }
                let mut body = String::new();
                response.take(65537).read_to_string(&mut body).ok()?;
                (body.len() <= 65536)
                    .then(|| parse_geo_json(source, &body))
                    .flatten()
            };
            let _ = sender.send(query());
        });
    }
    drop(sender);
    receive_geo_consensus(
        &receiver,
        source_count,
        Duration::from_secs(GEO_ATTEMPT_TIMEOUT_SECS),
        cancellation,
    )
}

fn receive_geo_consensus(
    receiver: &mpsc::Receiver<Option<GeoObservation>>,
    source_count: usize,
    timeout: Duration,
    cancellation: Option<&AtomicBool>,
) -> Result<Option<GeoPlan>> {
    let deadline = Instant::now() + timeout;
    let mut completed = 0;
    let mut observations = Vec::new();
    while completed < source_count {
        ensure_launch_not_cancelled(cancellation)?;
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        let wait = remaining.min(Duration::from_millis(100));
        match receiver.recv_timeout(wait) {
            Ok(result) => {
                completed += 1;
                if let Some(observation) = result {
                    observations.push(observation);
                    if let Some(geo) = resolve_geo_consensus(observations.clone()) {
                        if geo.is_trusted() {
                            return Ok(Some(geo));
                        }
                    }
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    Ok(resolve_geo_consensus(observations))
}

#[cfg(test)]
fn receive_first_geo(
    receiver: &mpsc::Receiver<Option<GeoPlan>>,
    source_count: usize,
    timeout: Duration,
    cancellation: Option<&AtomicBool>,
) -> Result<Option<GeoPlan>> {
    let deadline = Instant::now() + timeout;
    let mut completed = 0;
    while completed < source_count {
        ensure_launch_not_cancelled(cancellation)?;
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Ok(None);
        }
        let wait = remaining.min(Duration::from_millis(100));
        match receiver.recv_timeout(wait) {
            Ok(Some(geo)) => return Ok(Some(geo)),
            Ok(None) => completed += 1,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => return Ok(None),
        }
    }
    Ok(None)
}

fn ensure_launch_not_cancelled(cancellation: Option<&AtomicBool>) -> Result<()> {
    if cancellation
        .map(|flag| flag.load(Ordering::Acquire))
        .unwrap_or(false)
    {
        return Err(CloakError::LaunchCancelled);
    }
    Ok(())
}

fn parse_geo_json(source: &str, body: &str) -> Option<GeoObservation> {
    let value: Value = serde_json::from_str(body).ok()?;
    let (ip, country, timezone, asn) = match source {
        "ipwho" => {
            if !value.get("success")?.as_bool()? {
                return None;
            }
            (
                value.get("ip")?.as_str()?,
                value.get("country_code")?.as_str().unwrap_or(""),
                value.get("timezone")?.get("id")?.as_str()?,
                json_scalar_string(value.get("connection")?.get("asn")?)?,
            )
        }
        "ipinfo" => {
            if value.get("error").is_some() {
                return None;
            }
            (
                value.get("ip")?.as_str()?,
                value.get("country").and_then(Value::as_str).unwrap_or(""),
                value.get("timezone")?.as_str()?,
                json_scalar_string(value.get("org")?)?,
            )
        }
        "geojs" => {
            let asn = value
                .get("asn")
                .and_then(json_scalar_string)
                .or_else(|| value.get("organization").and_then(json_scalar_string))?;
            (
                value.get("ip")?.as_str()?,
                value
                    .get("country_code")
                    .and_then(Value::as_str)
                    .unwrap_or(""),
                value.get("timezone")?.as_str()?,
                asn,
            )
        }
        _ => return None,
    };
    normalize_geo_observation(GeoObservation {
        source: source.to_string(),
        exit_ip: ip.to_string(),
        country: country.to_string(),
        timezone: timezone.to_string(),
        asn,
    })
}

fn resolve_geo_consensus(observations: Vec<GeoObservation>) -> Option<GeoPlan> {
    let mut by_source = std::collections::HashMap::new();
    for observation in observations
        .into_iter()
        .filter_map(normalize_geo_observation)
    {
        by_source
            .entry(observation.source.clone())
            .or_insert(observation);
    }
    let mut observations = by_source.into_values().collect::<Vec<_>>();
    observations.sort_by(|left, right| left.source.cmp(&right.source));
    if observations.is_empty() {
        return None;
    }

    let mut counts = std::collections::HashMap::<(String, String, String, String), usize>::new();
    for observation in &observations {
        *counts
            .entry((
                observation.exit_ip.clone(),
                observation.country.clone(),
                observation.timezone.clone(),
                observation.asn.clone(),
            ))
            .or_default() += 1;
    }
    if let Some(((exit_ip, country, timezone, asn), _)) =
        counts.into_iter().find(|(_, count)| *count >= 2)
    {
        return Some(GeoPlan {
            exit_ip: Some(exit_ip),
            country: Some(country),
            timezone: Some(timezone),
            asn: Some(asn),
            consensus: GeoConsensus::Agreement,
            observations,
        });
    }

    if observations.len() == 1 {
        let only = &observations[0];
        return Some(GeoPlan {
            exit_ip: Some(only.exit_ip.clone()),
            country: Some(only.country.clone()),
            timezone: Some(only.timezone.clone()),
            asn: Some(only.asn.clone()),
            consensus: GeoConsensus::SingleSource,
            observations,
        });
    }

    Some(GeoPlan {
        consensus: GeoConsensus::Conflict,
        observations,
        ..GeoPlan::default()
    })
}

fn normalize_geo_observation(mut observation: GeoObservation) -> Option<GeoObservation> {
    let address = observation
        .exit_ip
        .trim()
        .parse::<std::net::IpAddr>()
        .ok()?
        .to_canonical();
    let non_public = match address {
        std::net::IpAddr::V4(ip) => {
            ip.is_loopback()
                || ip.is_private()
                || ip.is_link_local()
                || ip.is_documentation()
                || ip.is_multicast()
                || ip.octets()[0] == 0
                || ip.octets()[0] >= 240
                || matches!(ip.octets(), [100, 64..=127, ..] | [198, 18..=19, ..] | [192, 0, 0, 0..=8 | 11..=255])
        }
        std::net::IpAddr::V6(ip) => {
            !(0x2000..0x4000).contains(&ip.segments()[0])
                || matches!(
                    ip.segments(),
                    [0x2001, 0xdb8, ..] | [0x2001, 2, 0, ..] | [0x3fff, 0..=0xfff, ..]
                )
        }
    };
    if non_public {
        return None;
    }
    observation.exit_ip = address.to_string();
    observation.country = observation.country.trim().to_ascii_uppercase();
    observation.timezone = canonical_geo_timezone(observation.timezone.trim())?;
    observation.asn = normalize_asn(&observation.asn)?;
    if !matches!(observation.source.as_str(), "ipwho" | "ipinfo" | "geojs")
        || observation.country.len() != 2
        || !observation.country.bytes().all(|b| b.is_ascii_uppercase())
    {
        return None;
    }
    Some(observation)
}

fn normalize_asn(value: &str) -> Option<String> {
    let value = value.trim();
    let number = if value.bytes().all(|byte| byte.is_ascii_digit()) {
        value.parse::<u64>().ok()?
    } else {
        let re = Regex::new(r"(?i)\bAS\s*(\d+)\b").ok()?;
        re.captures(value)?.get(1)?.as_str().parse::<u64>().ok()?
    };
    (number > 0).then(|| format!("AS{number}"))
}

fn json_scalar_string(value: &Value) -> Option<String> {
    match value {
        Value::String(value) => Some(value.clone()),
        Value::Number(value) => Some(value.to_string()),
        _ => None,
    }
}

fn run_selftest(
    config: &CloakConfig,
    plan: &LaunchPlan,
    argv: &[String],
    strict: bool,
) -> Result<()> {
    let selftest = config.repo_root.join("selftest/run-selftest.mjs");
    if !selftest.exists() {
        return Ok(());
    }
    let Some(tz) = plan.geo.timezone.as_deref() else {
        return Ok(());
    };
    let report_file = plan.profile_path.join(".cloak-selftest-last.json");
    let mut args = vec![
        selftest.as_os_str().to_owned(),
        OsStr::new("--seed").to_owned(),
        OsStr::new(&plan.seed).to_owned(),
        OsStr::new("--tz").to_owned(),
        OsStr::new(tz).to_owned(),
        OsStr::new("--expect-timezone").to_owned(),
        OsStr::new(tz).to_owned(),
        OsStr::new("--pair").to_owned(),
        OsStr::new("--headless").to_owned(),
        OsStr::new("--quiet").to_owned(),
        OsStr::new("--result-file").to_owned(),
        report_file.as_os_str().to_owned(),
    ];
    if let Some(ip) = plan.geo.exit_ip.as_deref() {
        args.push(OsStr::new("--expect-ip").to_owned());
        args.push(OsStr::new(ip).to_owned());
    }
    if let Some(proxy_arg) = argv
        .iter()
        .find_map(|arg| arg.strip_prefix("--proxy-server=").map(str::to_string))
    {
        args.push(OsStr::new("--proxy-server").to_owned());
        args.push(OsStr::new(&proxy_arg).to_owned());
    }
    if let Some(locale) = plan.locale.as_deref() {
        args.push(OsStr::new("--accept-lang").to_owned());
        args.push(OsStr::new(locale).to_owned());
    }
    for ext in &plan.selftest_extension_paths {
        args.push(OsStr::new("--extra-extension").to_owned());
        args.push(ext.as_os_str().to_owned());
    }

    let mut cmd = Command::new("node");
    cmd.args(args);
    let license_key = is_keyed_browser_binary(&plan.browser_binary)
        .then(|| resolve_cloakbrowser_license_key(&config.cloakbrowser_root))
        .flatten();
    if let Some(key) = license_key.as_ref() {
        cmd.env("CLOAKBROWSER_LICENSE_KEY", key.as_str());
    } else {
        cmd.env_remove("CLOAKBROWSER_LICENSE_KEY");
    }
    cmd.stdout(Stdio::null());
    cmd.stderr(if strict {
        Stdio::piped()
    } else {
        Stdio::null()
    });
    if strict {
        let output = cmd.output()?;
        if !output.status.success() {
            return Err(CloakError::PrivacyGate(
                String::from_utf8_lossy(&output.stderr).to_string(),
            ));
        }
    } else {
        let _ = cmd.spawn();
    }
    Ok(())
}

/// Launching through the `current` symlink makes the browser process report a
/// bundle path that its own helpers do not share, and macOS then refuses the
/// bundle's sandbox extension:
///   sandbox_extension_issue_file_to_process failed for .../current/Chromium.app: 1
/// Resolving to the real versioned path first keeps one consistent bundle
/// identity for the whole process tree.
pub(crate) fn real_browser_path(path: PathBuf) -> PathBuf {
    fs::canonicalize(&path).unwrap_or(path)
}

fn resolve_browser(config: &CloakConfig) -> Result<ResolvedBrowser> {
    if let Some(path) = env::var_os("CLOAK_BROWSER_BIN").map(PathBuf::from) {
        if is_executable(&path) {
            return Ok(ResolvedBrowser {
                binary: real_browser_path(path),
                selection: BrowserRuntimeSelection::ExplicitOverride,
            });
        }
    }
    let current = config
        .cloakbrowser_root
        .join(current_browser_relative_path());
    if is_executable(&current) {
        return Ok(ResolvedBrowser {
            binary: real_browser_path(current),
            selection: BrowserRuntimeSelection::Current,
        });
    }
    let mut candidates = Vec::new();
    let licensed_binary_available = cloakbrowser_license_configured(config);
    if let Ok(entries) = fs::read_dir(&config.cloakbrowser_root) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            let distribution = name.strip_suffix("-notrace").unwrap_or(name.as_ref());
            let distribution = distribution.strip_suffix("-native").unwrap_or(distribution);
            if distribution.ends_with("-pro") && !licensed_binary_available {
                continue;
            }
            let path = entry.path().join(browser_relative_in_version_dir());
            if is_executable(&path) && extract_version_from_path(&path).is_some() {
                candidates.push(path);
            }
        }
    }
    // Sort by parsed version, not lexicographically: "chromium-99" sorts above
    // "chromium-145" as a string, which would silently pick the older engine.
    candidates.sort_by_key(|path| version_sort_key(path));
    candidates
        .pop()
        .map(|path| ResolvedBrowser {
            binary: real_browser_path(path),
            selection: BrowserRuntimeSelection::Fallback,
        })
        .ok_or(CloakError::BrowserMissing)
}

fn browser_runtime_status(
    config: &CloakConfig,
    resolved: &ResolvedBrowser,
) -> Result<BrowserRuntimeStatus> {
    let independent = verify_independent_runtime(&resolved.binary)?;
    let managed_root = fs::canonicalize(&config.cloakbrowser_root)
        .unwrap_or_else(|_| config.cloakbrowser_root.clone());
    let kind = if resolved.selection == BrowserRuntimeSelection::ExplicitOverride {
        BrowserRuntimeKind::CustomBinary
    } else if is_local_notrace_runtime(&resolved.binary) {
        BrowserRuntimeKind::LocalTccRuntime
    } else if resolved.binary.starts_with(&managed_root) {
        BrowserRuntimeKind::SourceCache
    } else {
        BrowserRuntimeKind::CustomBinary
    };

    if resolved.selection == BrowserRuntimeSelection::ExplicitOverride {
        return Ok(BrowserRuntimeStatus {
            kind,
            selection: resolved.selection.clone(),
            provenance: BrowserRuntimeProvenance::Unmanaged,
            blocks_launch: false,
            message: "显式指定的自定义浏览器（不由 current.sha256 管理）".to_string(),
        });
    }

    if resolved.selection == BrowserRuntimeSelection::Fallback {
        return Ok(BrowserRuntimeStatus {
            kind,
            selection: resolved.selection.clone(),
            provenance: BrowserRuntimeProvenance::Missing,
            blocks_launch: true,
            message: "未找到 current 指针，已停止启动；请先通过更新或回滚流程选择并校验运行时"
                .to_string(),
        });
    }

    let marker = config.cloakbrowser_root.join("current.sha256");
    match fs::symlink_metadata(&marker) {
        Ok(metadata) if metadata.file_type().is_file() && metadata.len() <= 4096 => {}
        Ok(_) => {
            return Ok(BrowserRuntimeStatus {
                kind,
                selection: resolved.selection.clone(),
                provenance: BrowserRuntimeProvenance::Invalid,
                blocks_launch: true,
                message: "current.sha256 不是有效的普通文件，已停止启动".to_string(),
            });
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            return Ok(BrowserRuntimeStatus {
                kind,
                selection: resolved.selection.clone(),
                provenance: BrowserRuntimeProvenance::Missing,
                blocks_launch: true,
                message: "current.sha256 缺失，无法确认当前浏览器来源，已停止启动".to_string(),
            });
        }
        Err(err) => return Err(err.into()),
    }
    let expected = fs::read_to_string(&marker)?
        .split_whitespace()
        .next()
        .map(str::to_ascii_lowercase)
        .filter(|value| value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()));
    let Some(expected) = expected else {
        return Ok(BrowserRuntimeStatus {
            kind,
            selection: resolved.selection.clone(),
            provenance: BrowserRuntimeProvenance::Invalid,
            blocks_launch: true,
            message: "current.sha256 内容无效，已停止启动".to_string(),
        });
    };
    let actual = sha256_file(&resolved.binary)?;
    if expected != actual {
        return Ok(BrowserRuntimeStatus {
            kind,
            selection: resolved.selection.clone(),
            provenance: BrowserRuntimeProvenance::Mismatch,
            blocks_launch: true,
            message: "当前浏览器 SHA-256 与 current.sha256 不一致，已停止启动".to_string(),
        });
    }
    if kind == BrowserRuntimeKind::LocalTccRuntime {
        if let Some(issue) = local_tcc_runtime_contract_issue(&resolved.binary)? {
            return Ok(BrowserRuntimeStatus {
                kind,
                selection: resolved.selection.clone(),
                provenance: BrowserRuntimeProvenance::Invalid,
                blocks_launch: true,
                message: format!("本机 TCC 运行副本声明无效（{issue}），已停止启动"),
            });
        }
    }

    let message = if independent {
        "独立指纹内核 Chromix（无上游席位限制；本机哈希与权限声明已验证）"
    } else {
        match kind {
            BrowserRuntimeKind::SourceCache => "上游源缓存（SHA-256 已验证；不含本机 TCC 声明）",
            BrowserRuntimeKind::LocalTccRuntime => "本机 TCC 运行副本（SHA-256 与权限声明已验证）",
            BrowserRuntimeKind::CustomBinary => "自定义浏览器（SHA-256 已验证）",
        }
    };
    Ok(BrowserRuntimeStatus {
        kind,
        selection: resolved.selection.clone(),
        provenance: BrowserRuntimeProvenance::Verified,
        blocks_launch: false,
        message: message.to_string(),
    })
}

fn independent_runtime_marker(binary: &Path) -> Option<PathBuf> {
    Some(
        macos_app_bundle_for_binary(binary)?
            .parent()?
            .join(".notrace-independent-engine.json"),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IndependentRuntimeMetadata {
    provider: String,
    version: String,
    #[serde(default)]
    engine_version: Option<String>,
    #[serde(default)]
    archive_sha256: Option<String>,
    source_commit: String,
    #[serde(default)]
    source_lock_sha256: Option<String>,
    #[serde(default)]
    patch_stack_sha256: Option<String>,
    binary_sha256: String,
    framework_sha256: String,
}

fn verify_independent_runtime(binary: &Path) -> Result<bool> {
    let Some(marker) = independent_runtime_marker(binary) else {
        return Ok(false);
    };
    let file = match fs::symlink_metadata(&marker) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            if marker
                .parent()
                .and_then(Path::file_name)
                .is_some_and(|name| name.to_string_lossy().starts_with("chromium-152.0.7977.82"))
            {
                return Err(CloakError::PrivacyGate(
                    "独立内核来源标记缺失，已停止启动".into(),
                ));
            }
            return Ok(false);
        }
        Err(error) => return Err(error.into()),
    };
    let invalid = || CloakError::PrivacyGate("独立内核来源或哈希无效，已停止启动".into());
    if !file.file_type().is_file() || file.len() > 4096 {
        return Err(invalid());
    }
    let metadata: IndependentRuntimeMetadata =
        serde_json::from_slice(&fs::read(&marker)?).map_err(|_| invalid())?;
    let source_contract_valid = match metadata.provider.as_str() {
        "chromix" => {
            metadata.archive_sha256.as_deref()
                == Some("8ceefefced9018dfe917650ce156bd1ffdaa9bc2bc6b89b70b6d021262166eb4")
                && metadata.source_commit == "ca52ae0d01168a8bc118ccc28d484011a7eb0efb"
        }
        "notrace-native" => {
            metadata.engine_version.as_deref() == Some("152.0.7977.82")
                && metadata.source_commit.len() == 40
                && metadata
                    .source_commit
                    .bytes()
                    .all(|byte| byte.is_ascii_hexdigit())
                && metadata.source_lock_sha256.as_deref().is_some_and(|value| {
                    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
                })
                && metadata.patch_stack_sha256.as_deref().is_some_and(|value| {
                    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
                })
        }
        _ => false,
    };
    if metadata.version != "152.0.7977.82"
        || !source_contract_valid
        || sha256_file(binary)? != metadata.binary_sha256
    {
        return Err(invalid());
    }
    let app = macos_app_bundle_for_binary(binary).ok_or_else(invalid)?;
    let framework = app
        .join("Contents/Frameworks/Chromium Framework.framework/Versions")
        .join(&metadata.version)
        .join("Chromium Framework");
    if sha256_file(&framework)? != metadata.framework_sha256 {
        return Err(invalid());
    }
    Ok(true)
}

fn sha256_file(path: &Path) -> Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 1024 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex_digest(&hasher.finalize()))
}

fn cloakbrowser_license_configured(config: &CloakConfig) -> bool {
    if env::var_os("CLOAKBROWSER_LICENSE_KEY").is_some_and(|value| !value.is_empty()) {
        return true;
    }
    fs::metadata(config.cloakbrowser_root.join("license.key"))
        .is_ok_and(|metadata| metadata.is_file() && metadata.len() > 0)
}

/// Resolve the key for child processes that execute the official keyed binary.
/// The JavaScript/Python wrappers know how to read `license.key`, but a direct
/// Chromium launch (including macOS LaunchServices) only receives environment
/// variables. Keep the value transient and reject symlinked files so an
/// unexpected path cannot be used as a secret source.
fn resolve_cloakbrowser_license_key(root: &Path) -> Option<zeroize::Zeroizing<String>> {
    let from_env = env::var("CLOAKBROWSER_LICENSE_KEY")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if from_env.is_some() {
        return from_env.map(zeroize::Zeroizing::new);
    }

    let path = root.join("license.key");
    let metadata = fs::symlink_metadata(&path).ok()?;
    if !metadata.file_type().is_file() {
        return None;
    }
    fs::read_to_string(path)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .map(zeroize::Zeroizing::new)
}

/// Numeric components of a `chromium-<version>` directory, for version ordering.
/// `chromium-145.0.7632.109.2` yields
/// `([145, 0, 7632, 109, 2], false, false)`; the official keyed distribution
/// suffix (`-pro`) and the local runtime suffix (`-notrace`) are parsed
/// separately. For the same upstream build, the TCC-ready local runtime wins.
fn version_sort_key(path: &Path) -> (Vec<u64>, bool, bool) {
    for ancestor in path.ancestors() {
        let Some(name) = ancestor.file_name().map(|name| name.to_string_lossy()) else {
            continue;
        };
        let Some(rest) = name
            .strip_prefix("chromium-")
            .or_else(|| name.strip_prefix("chromium_"))
        else {
            continue;
        };
        let local_runtime = rest.ends_with("-notrace");
        let distribution = rest.strip_suffix("-notrace").unwrap_or(rest);
        let native = distribution.ends_with("-native");
        let distribution = distribution.strip_suffix("-native").unwrap_or(distribution);
        let pro = distribution.ends_with("-pro");
        let numeric = distribution.strip_suffix("-pro").unwrap_or(distribution);
        let parts: Vec<u64> = numeric
            .split('.')
            .map(|part| part.parse::<u64>().unwrap_or(0))
            .collect();
        if !parts.is_empty() {
            return (parts, pro, local_runtime || native);
        }
    }
    (Vec::new(), false, false)
}

fn local_notrace_runtime_root(path: &Path) -> Option<PathBuf> {
    path.ancestors()
        .find(|ancestor| {
            ancestor
                .file_name()
                .map(|name| {
                    let name = name.to_string_lossy();
                    name.starts_with("chromium-") && name.ends_with("-notrace")
                })
                .unwrap_or(false)
        })
        .map(Path::to_path_buf)
}

fn is_local_notrace_runtime(path: &Path) -> bool {
    local_notrace_runtime_root(path).is_some()
}

fn local_tcc_runtime_contract_issue(path: &Path) -> Result<Option<String>> {
    let Some(root) = local_notrace_runtime_root(path) else {
        return Ok(Some("目录名称没有 -notrace 标记".to_string()));
    };
    let marker = root.join(".notrace-local-runtime");
    let marker_valid = fs::symlink_metadata(&marker)
        .is_ok_and(|metadata| metadata.file_type().is_file() && metadata.len() <= 4096)
        && fs::read_to_string(&marker)
            .is_ok_and(|value| value.trim().starts_with("NoTrace local runtime v1"));
    if !marker_valid {
        return Ok(Some("缺少有效的 .notrace-local-runtime 标记".to_string()));
    }

    #[cfg(target_os = "macos")]
    {
        let plist = root.join("Chromium.app/Contents/Info.plist");
        if !plist.is_file() {
            return Ok(Some("缺少 Chromium.app/Contents/Info.plist".to_string()));
        }
        for key in [
            "NSMicrophoneUsageDescription",
            "NSCameraUsageDescription",
            "NSBluetoothAlwaysUsageDescription",
        ] {
            let output = Command::new("/usr/libexec/PlistBuddy")
                .arg("-c")
                .arg(format!("Print :{key}"))
                .arg(&plist)
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .output()?;
            if !output.status.success() || String::from_utf8_lossy(&output.stdout).trim().is_empty()
            {
                return Ok(Some(format!("缺少 {key}")));
            }
        }
    }

    Ok(None)
}

#[cfg(target_os = "macos")]
fn current_browser_relative_path() -> &'static str {
    "current/Chromium.app/Contents/MacOS/Chromium"
}

#[cfg(target_os = "windows")]
fn current_browser_relative_path() -> &'static str {
    r"current\Chromium\Application\chrome.exe"
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn current_browser_relative_path() -> &'static str {
    "current/chrome"
}

#[cfg(target_os = "macos")]
fn browser_relative_in_version_dir() -> &'static str {
    "Chromium.app/Contents/MacOS/Chromium"
}

#[cfg(target_os = "windows")]
fn browser_relative_in_version_dir() -> &'static str {
    r"Chromium\Application\chrome.exe"
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn browser_relative_in_version_dir() -> &'static str {
    "chrome"
}

#[cfg(target_os = "macos")]
fn fingerprint_platform() -> &'static str {
    "macos"
}

#[cfg(target_os = "windows")]
fn fingerprint_platform() -> &'static str {
    "windows"
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn fingerprint_platform() -> &'static str {
    "linux"
}

fn language_for_country(country: &str) -> String {
    match country.to_ascii_uppercase().as_str() {
        "JP" => "ja-JP",
        "CN" => "zh-CN",
        "TW" => "zh-TW",
        "HK" => "zh-HK",
        "KR" => "ko-KR",
        "FR" => "fr-FR",
        "DE" => "de-DE",
        "NL" => "nl-NL",
        "GB" | "UK" => "en-GB",
        "US" => "en-US",
        "CA" => "en-CA",
        "AU" => "en-AU",
        "SG" => "en-SG",
        "TH" => "th-TH",
        "VN" => "vi-VN",
        "ID" => "id-ID",
        "MY" => "ms-MY",
        "PH" => "en-PH",
        "IN" => "en-IN",
        "BR" => "pt-BR",
        "ES" => "es-ES",
        "IT" => "it-IT",
        "TR" => "tr-TR",
        "RU" => "ru-RU",
        _ => "en-US",
    }
    .to_string()
}

fn accept_language(primary: &str) -> String {
    let base = primary.split('-').next().unwrap_or(primary);
    if base == "en" {
        format!("{primary},en;q=0.9")
    } else {
        format!("{primary},{base};q=0.9,en-US;q=0.8,en;q=0.7")
    }
}

fn primary_locale_from_accept_language(accept_language: &str) -> &str {
    accept_language
        .split(',')
        .next()
        .unwrap_or(accept_language)
        .trim()
}

fn language_tags_from_accept_language(accept_language: &str) -> String {
    accept_language
        .split(',')
        .map(|item| item.split(';').next().unwrap_or(item).trim())
        .filter(|item| !item.is_empty())
        .collect::<Vec<_>>()
        .join(",")
}

fn append_native_fingerprint_args(
    argv: &mut Vec<String>,
    geo: &GeoPlan,
    locale: Option<&str>,
    engine: &EngineVersion,
    identity: &IdentityContract,
) {
    // Existing: timezone + locale + webrtc
    if let Some(tz) = geo.timezone.as_deref().filter(|value| !value.is_empty()) {
        argv.push(format!("--fingerprint-timezone={tz}"));
    }
    if let Some(locale) = locale {
        let primary_locale = primary_locale_from_accept_language(locale);
        argv.push(format!("--lang={primary_locale}"));
        argv.push(format!("--fingerprint-locale={primary_locale}"));
        let languages = language_tags_from_accept_language(locale);
        // The keyless 145 parser treats this switch as navigator language
        // tags, then generates HTTP q weights itself. Sending a weighted
        // header produces invalid tags and duplicate weights.
        argv.push(format!(
            "--accept-lang={}",
            if engine.is_keyless_macos_145() {
                &languages
            } else {
                locale
            }
        ));
        if engine.independent {
            // Chromix normalizes fingerprint-locale to uxr-languages and then
            // replaces accept-lang. Supply the full tag list first so the
            // primary locale alias cannot truncate fallback languages.
            argv.push(format!("--uxr-languages={languages}"));
        } else if engine.is_keyless_macos_145() {
            // Process-scoped Cocoa defaults initialize the native ICU locale;
            // no global preference writes or JavaScript Intl proxy is needed.
            argv.extend([
                "-AppleLanguages".to_string(),
                format!("({languages})"),
                "-AppleLocale".to_string(),
                primary_locale.replace('-', "_"),
            ]);
        }
    }
    if let Some(exit_ip) = geo
        .exit_ip
        .as_deref()
        .filter(|value| !value.is_empty() && !engine.independent && !engine.is_keyless_macos_145())
    {
        argv.push(format!("--fingerprint-webrtc-ip={exit_ip}"));
    }
    if engine.independent {
        argv.extend([
            "--uxr-synthetic-device-tests=true".to_string(),
            "--uxr-native-fingerprint-noise=true".to_string(),
            "--fingerprint-hardware-concurrency=8".to_string(),
            "--fingerprint-device-memory=8".to_string(),
            "--force-webrtc-ip-handling-policy=disable_non_proxied_udp".to_string(),
        ]);
    } else if engine.is_keyless_macos_145() {
        // This older Mac build has no verified exit-IP rewrite. Apply the
        // browser's native proxy-only UDP policy, not an unsupported switch.
        argv.push("--force-webrtc-ip-handling-policy=disable_non_proxied_udp".to_string());
    }
    if engine.uses_native_identity() {
        // Modern Cloak builds otherwise expose a host/seed-dependent macOS
        // UA-CH platformVersion on macOS 27.2. Pin only this version field so
        // every profile keeps the tested macOS identity; native UA, brand,
        // GPU, hardware and rendering surfaces remain engine-owned.
        if engine
            .major
            .parse::<u64>()
            .ok()
            .is_some_and(|major| major >= 150)
        {
            argv.push(format!(
                "--fingerprint-platform-version={CLOAK_MAC_PLATFORM_VERSION}"
            ));
        }
        return;
    }

    // Legacy 145 compatibility: brand-version, platform-version and GPU
    // overrides fill gaps in that engine. Newer builds own these surfaces.
    //
    // CloakBrowser accepts the product token "Chrome" here, not the emitted
    // Client-Hints label "Google Chrome". Passing the label leaves Chromium's
    // native full-version entries empty; the supported token versions both the
    // Chromium and Google Chrome entries coherently with the UA.
    argv.push(format!(
        "--fingerprint-brand={}",
        if engine.independent {
            "Google Chrome"
        } else {
            "Chrome"
        }
    ));
    argv.push(format!(
        "--fingerprint-brand-version={full}",
        full = engine.full
    ));
    argv.push(format!(
        "--fingerprint-platform-version={pv}",
        pv = CLOAK_MAC_PLATFORM_VERSION
    ));
    argv.push("--fingerprint-gpu-vendor=Google Inc. (Apple)".to_string());
    if let Some(renderer) = gpu_renderer_for_bucket(&identity.gpu_bucket) {
        argv.push(format!("--fingerprint-gpu-renderer={renderer}"));
    }
}

fn identity_contract_for(
    metadata: &ProfileMetadata,
    engine: &EngineVersion,
    kernel_version: &str,
) -> IdentityContract {
    let native = engine.uses_native_identity();
    IdentityContract {
        identity_schema_version: metadata.identity_schema_version,
        template: if native {
            IdentityTemplate::HostNative
        } else {
            IdentityTemplate::StableMultiAccount
        },
        hardware_profile_id: if native {
            "host-native-v1".to_string()
        } else {
            metadata.hardware_profile_id.clone()
        },
        gpu_bucket: if native {
            "host-native".to_string()
        } else {
            metadata.gpu_bucket.clone()
        },
        render_identity_version: metadata.render_identity_version,
        kernel_version: kernel_version.trim().to_string(),
        engine_version: engine.distribution.clone(),
    }
}

fn host_kernel_version() -> String {
    #[cfg(unix)]
    {
        if let Ok(output) = Command::new("/usr/bin/uname")
            .arg("-r")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
        {
            let value = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !value.is_empty() {
                return value;
            }
        }
    }
    "unknown".to_string()
}

fn append_window_geometry_args(argv: &mut Vec<String>, profile_path: &Path) {
    if argv.iter().any(|arg| arg.starts_with("--window-position="))
        || argv.iter().any(|arg| arg.starts_with("--window-size="))
    {
        return;
    }
    let geometry = env::var("CLOAK_WINDOW_GEOMETRY")
        .ok()
        .and_then(|value| parse_window_geometry(&value))
        .or_else(|| read_window_geometry(profile_path));
    let Some((left, top, width, height)) = geometry else {
        return;
    };
    argv.push(format!("--window-position={left},{top}"));
    argv.push(format!("--window-size={width},{height}"));
}

fn append_legacy_host_display_args(argv: &mut Vec<String>, engine: &EngineVersion) {
    if !engine.is_keyless_macos_145() {
        return;
    }
    #[cfg(target_os = "macos")]
    {
        #[repr(C)]
        struct DisplayBounds {
            x: f64,
            y: f64,
            width: f64,
            height: f64,
        }
        #[link(name = "CoreGraphics", kind = "framework")]
        unsafe extern "C" {
            fn CGMainDisplayID() -> u32;
            fn CGDisplayBounds(display: u32) -> DisplayBounds;
        }
        // CoreGraphics returns display bounds in the same logical points used
        // by CSS device dimensions. These read-only APIs are thread-safe.
        let bounds = unsafe { CGDisplayBounds(CGMainDisplayID()) };
        if bounds.width.is_finite()
            && bounds.height.is_finite()
            && (1.0..=16384.0).contains(&bounds.width)
            && (1.0..=16384.0).contains(&bounds.height)
        {
            argv.push(format!(
                "--fingerprint-screen-width={}",
                bounds.width.round() as u32
            ));
            argv.push(format!(
                "--fingerprint-screen-height={}",
                bounds.height.round() as u32
            ));
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = argv;
}

fn launch_capabilities(native_identity: bool, local_tcc_runtime: bool) -> Vec<String> {
    let mut capabilities = vec![
        "isolated-profile-storage".to_string(),
        "stable-seed-fingerprint".to_string(),
        "ua-client-hints-consistency".to_string(),
        "webrtc-exit-ip-binding".to_string(),
        "authenticated-proxy-relay-tcp".to_string(),
        "window-geometry-restore".to_string(),
        "https-only-profile".to_string(),
        "challenge-signal-reporting".to_string(),
        "engine-pin-rollback".to_string(),
    ];
    if native_identity {
        capabilities.push("native-coherent-engine-identity".to_string());
    } else {
        capabilities.push("legacy-engine-identity-overrides".to_string());
    }
    if local_tcc_runtime {
        capabilities.push("local-tcc-runtime".to_string());
    }
    capabilities
}

fn parse_window_geometry(value: &str) -> Option<(i64, i64, u32, u32)> {
    let mut parts = value.split(',').map(str::trim);
    let left = parts.next()?.parse::<i64>().ok()?;
    let top = parts.next()?.parse::<i64>().ok()?;
    let width = parts.next()?.parse::<u32>().ok()?;
    let height = parts.next()?.parse::<u32>().ok()?;
    if parts.next().is_some()
        || !(-10_000..=10_000).contains(&left)
        || !(-10_000..=10_000).contains(&top)
        || !(320..=7_680).contains(&width)
        || !(240..=4_320).contains(&height)
    {
        return None;
    }
    Some((left, top, width, height))
}

fn read_window_geometry(profile_path: &Path) -> Option<(i64, i64, u32, u32)> {
    let body = fs::read_to_string(profile_path.join("Local State")).ok()?;
    let root = serde_json::from_str::<Value>(&body).ok()?;
    let placement = root
        .pointer("/browser/window_placement")
        .or_else(|| root.pointer("/window_placement"))?;
    let left = placement.get("left")?.as_i64()?;
    let top = placement.get("top")?.as_i64()?;
    let right = placement.get("right")?.as_i64()?;
    let bottom = placement.get("bottom")?.as_i64()?;
    let width = u32::try_from(right.checked_sub(left)?).ok()?;
    let height = u32::try_from(bottom.checked_sub(top)?).ok()?;
    parse_window_geometry(&format!("{left},{top},{width},{height}"))
}

fn valid_tz(tz: &str) -> bool {
    canonical_geo_timezone(tz).is_some()
}

fn canonical_geo_timezone(tz: &str) -> Option<String> {
    // Use the same IANA data as the host; aliases on macOS can be hard links,
    // so resolving filesystem symlinks alone does not normalize provider votes.
    if tz.is_empty()
        || tz.len() > 128
        || !tz.split('/').all(|s| {
            !s.is_empty()
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_+-".contains(&b))
        })
    {
        return None;
    }
    static ZONES: std::sync::OnceLock<std::collections::HashMap<String, String>> =
        std::sync::OnceLock::new();
    let zones = ZONES.get_or_init(|| {
        let mut zones = std::collections::HashMap::new();
        if let Ok(table) = fs::read_to_string("/usr/share/zoneinfo/tzdata.zi") {
            for line in table.lines() {
                let mut fields = line.split_whitespace();
                match (fields.next(), fields.next(), fields.next()) {
                    (Some("Z" | "Zone"), Some(name), _) => {
                        zones.insert(name.to_owned(), name.to_owned());
                    }
                    (Some("L" | "Link"), Some(name), Some(alias)) => {
                        zones.insert(alias.to_owned(), name.to_owned());
                    }
                    _ => (),
                }
            }
        }
        zones
    });
    if !zones.is_empty() {
        let mut name = tz;
        for _ in 0..10 {
            let next = zones.get(name)?;
            if next == name {
                return Some(if name == "Etc/GMT" { "Etc/UTC" } else { name }.to_owned());
            }
            name = next;
        }
        return None;
    }
    // Older Unix systems may ship compiled zoneinfo only.
    #[cfg(unix)]
    {
        if matches!(tz, "UTC" | "GMT" | "Etc/GMT" | "Etc/UTC") {
            return Some("Etc/UTC".into());
        }
        if !tz.contains('/') || tz.starts_with("posix/") || tz.starts_with("right/") {
            return None;
        }
        let mut header = [0; 4];
        File::open(Path::new("/usr/share/zoneinfo").join(tz))
            .ok()?
            .read_exact(&mut header)
            .ok()?;
        (&header == b"TZif").then(|| tz.to_owned())
    }
    #[cfg(not(unix))]
    {
        // Preserve the existing non-Unix contract if there is no system tzdb.
        (tz.contains('/') || matches!(tz, "UTC" | "GMT")).then(|| tz.to_owned())
    }
}

fn browser_identity_plan(engine: &EngineVersion) -> Value {
    serde_json::json!({
        "userAgent": format!(
            "Mozilla/5.0 (Macintosh; Intel Mac OS X {CLOAK_MAC_UA_VERSION}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{major}.0.0.0 Safari/537.36",
            major = engine.major
        ),
        "platform": "MacIntel",
        "uaData": {
            "brands": [
                { "brand": "Google Chrome", "version": &engine.major },
                { "brand": "Chromium", "version": &engine.major },
                { "brand": "Not)A;Brand", "version": "24" }
            ],
            "mobile": false,
            "platform": "macOS",
            "fullVersionList": [
                { "brand": "Google Chrome", "version": &engine.full },
                { "brand": "Chromium", "version": &engine.full },
                { "brand": "Not)A;Brand", "version": "24.0.0.0" }
            ],
            "uaFullVersion": &engine.full,
            "platformVersion": CLOAK_MAC_PLATFORM_VERSION,
            "architecture": "arm",
            "bitness": "64",
            "model": ""
        }
    })
}

/// Static ruleset id; the companion's service worker mirrors it as a session rule.
const BROWSER_IDENTITY_RULE_ID: u32 = 91001;

fn browser_identity_header_rules(identity: &Value) -> Value {
    let Some(user_agent) = identity.get("userAgent").and_then(Value::as_str) else {
        return Value::Array(vec![]);
    };
    let ua_data = identity.get("uaData").unwrap_or(&Value::Null);

    // Chrome sends only these three hints unprompted. Overriding them on every
    // request matches what the engine already does, so the request shape is
    // unchanged.
    let mut low_entropy = vec![serde_json::json!({
        "header": "User-Agent",
        "operation": "set",
        "value": user_agent,
    })];
    if let Some(brands) = format_header_brands(ua_data.get("brands")) {
        low_entropy.push(serde_json::json!({
            "header": "Sec-CH-UA",
            "operation": "set",
            "value": brands,
        }));
    }
    low_entropy.push(serde_json::json!({
        "header": "Sec-CH-UA-Mobile",
        "operation": "set",
        "value": if ua_data.get("mobile").and_then(Value::as_bool).unwrap_or(false) { "?1" } else { "?0" },
    }));
    push_header_if_string(
        &mut low_entropy,
        "Sec-CH-UA-Platform",
        ua_data.get("platform").and_then(Value::as_str),
    );

    // The remaining hints are high-entropy: a real Chrome sends them only to an
    // origin that asked via Accept-CH. Forcing them onto every request — every
    // stylesheet, image and font included — is a shape no Chrome produces, so
    // every server sees it, and strict CDNs reject the unexpected header set,
    // which surfaces as a page whose subresources failed while the document
    // loaded. declarativeNetRequest cannot scope a rule to "only once the origin
    // opted in" here: condition.requestHeaders is silently ignored by this
    // engine, so the rule would still fire on every request.
    //
    // They are therefore left to the engine. Note that the engine gets two of
    // them wrong once an origin does opt in — Sec-CH-UA-Bitness comes through
    // empty, and Sec-CH-UA-Full-Version-List is built from its own greased brand
    // list, disagreeing with Sec-CH-UA and dropping the versions entirely
    // ("Not A(Brand";v="8.0.0.0", "Chromium", "Google Chrome"). That is an engine
    // bug worth fixing at the source; papering over it here costs a tell that
    // every origin can read, which is the worse trade.

    let resource_types = serde_json::json!([
        "main_frame",
        "sub_frame",
        "stylesheet",
        "script",
        "image",
        "font",
        "xmlhttprequest",
        "media",
        "other"
    ]);
    Value::Array(vec![serde_json::json!({
        "id": BROWSER_IDENTITY_RULE_ID,
        "priority": 1,
        "action": { "type": "modifyHeaders", "requestHeaders": low_entropy },
        "condition": {
            "regexFilter": "^https?://",
            "resourceTypes": resource_types,
        },
    })])
}

fn push_header_if_string(headers: &mut Vec<Value>, name: &str, value: Option<&str>) {
    if let Some(value) = value {
        headers.push(serde_json::json!({
            "header": name,
            "operation": "set",
            "value": quote_header(value),
        }));
    }
}

fn quote_header(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

fn format_header_brands(value: Option<&Value>) -> Option<String> {
    let brands = value?.as_array()?;
    let items = brands
        .iter()
        .filter_map(|item| {
            Some(format!(
                "{};v={}",
                quote_header(item.get("brand")?.as_str()?),
                quote_header(item.get("version")?.as_str()?)
            ))
        })
        .collect::<Vec<_>>();
    if items.is_empty() {
        None
    } else {
        Some(items.join(", "))
    }
}

fn region_matches(label: &str, country: &str, tz: &str) -> bool {
    let label = label.trim();
    if label.is_empty() {
        return true;
    }
    if label.len() == 2 && label.bytes().all(|c| c.is_ascii_alphabetic()) {
        return label.eq_ignore_ascii_case(country);
    }
    if !label.is_ascii() {
        return false;
    }
    if label.contains('/') {
        return canonical_geo_timezone(label)
            .zip(canonical_geo_timezone(tz))
            .is_some_and(|(a, b)| a == b);
    }
    let hay = format!("{country} {tz}").to_ascii_lowercase();
    let hay: Vec<_> = hay
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| !s.is_empty())
        .collect();
    let lower = label.to_ascii_lowercase();
    let tokens: Vec<_> = lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| !s.is_empty())
        .collect();
    !tokens.is_empty() && tokens.iter().all(|t| hay.contains(t))
}

fn copy_dir(src: &Path, dst: &Path) -> Result<()> {
    fs::create_dir_all(dst)?;
    for entry in WalkDir::new(src) {
        let entry = entry.map_err(io::Error::other)?;
        let rel = entry.path().strip_prefix(src).map_err(io::Error::other)?;
        let target = dst.join(rel);
        if entry.file_type().is_dir() {
            fs::create_dir_all(&target)?;
        } else if entry.file_type().is_file() {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

fn strip_companion_page_scripts(manifest_path: &Path) -> Result<()> {
    if !manifest_path.exists() {
        return Ok(());
    }

    let body = fs::read_to_string(manifest_path)?;
    let mut manifest: Value = serde_json::from_str(&body)?;
    if let Some(object) = manifest.as_object_mut() {
        let retained_scripts = object
            .get("content_scripts")
            .and_then(Value::as_array)
            .map(|scripts| {
                scripts
                    .iter()
                    .filter(|entry| {
                        entry
                            .get("js")
                            .and_then(Value::as_array)
                            .is_some_and(|files| {
                                files.len() == 1 && files[0].as_str() == Some("startup-recovery.js")
                            })
                    })
                    .cloned()
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        if retained_scripts.is_empty() {
            object.remove("content_scripts");
        } else {
            object.insert(
                "content_scripts".to_string(),
                Value::Array(retained_scripts),
            );
        }
        object.remove("host_permissions");
        object.remove("background");
        object.remove("declarative_net_request");
        object.insert(
            "permissions".to_string(),
            Value::Array(vec![Value::String("storage".to_string())]),
        );
    }
    write_secret_atomic(
        manifest_path,
        &format!("{}\n", serde_json::to_string_pretty(&manifest)?),
    )?;
    Ok(())
}

fn read_first_line(path: &Path) -> Result<Option<String>> {
    if !path.exists() {
        return Ok(None);
    }
    let content = fs::read_to_string(path)?;
    Ok(content
        .lines()
        .next()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty()))
}

fn read_account_note(path: &Path) -> Result<Option<String>> {
    if !path.exists() {
        return Ok(None);
    }
    let note = fs::read_to_string(path)?.trim().to_string();
    Ok((!note.is_empty()).then_some(note))
}

fn enforce_profile_preferences(profile_path: &Path) -> Result<()> {
    let prefs_path = profile_path.join("Default").join("Preferences");
    let mut root = if prefs_path.exists() {
        let body = fs::read_to_string(&prefs_path)?;
        serde_json::from_str::<Value>(&body)?
    } else {
        Value::Object(serde_json::Map::new())
    };
    if !root.is_object() {
        root = Value::Object(serde_json::Map::new());
    }
    let root = root.as_object_mut().expect("root object checked");
    root.insert(HTTPS_ONLY_MODE_PREF.to_string(), Value::Bool(true));

    let profile = root
        .entry("profile".to_string())
        .or_insert_with(|| Value::Object(serde_json::Map::new()));
    if !profile.is_object() {
        *profile = Value::Object(serde_json::Map::new());
    }
    let profile = profile.as_object_mut().expect("profile object checked");

    let defaults = profile
        .entry("default_content_setting_values".to_string())
        .or_insert_with(|| Value::Object(serde_json::Map::new()));
    if !defaults.is_object() {
        *defaults = Value::Object(serde_json::Map::new());
    }
    let defaults = defaults
        .as_object_mut()
        .expect("content setting defaults object checked");
    defaults.insert(LOCAL_NETWORK_MIGRATION_PREF.to_string(), Value::Bool(true));
    for content_setting in LOCAL_NETWORK_CONTENT_SETTINGS {
        defaults.insert(
            (*content_setting).to_string(),
            Value::from(CONTENT_SETTING_BLOCK),
        );
    }

    let content_settings = profile
        .entry("content_settings".to_string())
        .or_insert_with(|| Value::Object(serde_json::Map::new()));
    if !content_settings.is_object() {
        *content_settings = Value::Object(serde_json::Map::new());
    }
    let content_settings = content_settings
        .as_object_mut()
        .expect("content settings object checked");
    let exceptions = content_settings
        .entry("exceptions".to_string())
        .or_insert_with(|| Value::Object(serde_json::Map::new()));
    if !exceptions.is_object() {
        *exceptions = Value::Object(serde_json::Map::new());
    }
    let exceptions = exceptions
        .as_object_mut()
        .expect("content setting exceptions object checked");
    exceptions.insert(LOCAL_NETWORK_MIGRATION_PREF.to_string(), Value::Bool(true));
    for content_setting in LOCAL_NETWORK_CONTENT_SETTINGS {
        let local_network = exceptions
            .entry((*content_setting).to_string())
            .or_insert_with(|| Value::Object(serde_json::Map::new()));
        if !local_network.is_object() {
            *local_network = Value::Object(serde_json::Map::new());
        }
        local_network
            .as_object_mut()
            .expect("local network exceptions object checked")
            .retain(|_, exception| {
                exception.get("setting").and_then(Value::as_i64) != Some(CONTENT_SETTING_ALLOW)
            });
    }

    let encoded = format!("{}\n", serde_json::to_string_pretty(&root)?);
    write_secret_atomic(&prefs_path, &encoded)?;
    Ok(())
}

fn enforce_chromium_webstore_install_flag(profile_path: &Path) -> Result<()> {
    let state_path = profile_path.join("Local State");
    let mut root = if state_path.exists() {
        let body = fs::read_to_string(&state_path)?;
        serde_json::from_str::<Value>(&body)?
    } else {
        Value::Object(serde_json::Map::new())
    };
    if !root.is_object() {
        root = Value::Object(serde_json::Map::new());
    }
    let object = root.as_object_mut().expect("root object checked");
    let browser = object
        .entry("browser".to_string())
        .or_insert_with(|| Value::Object(serde_json::Map::new()));
    if !browser.is_object() {
        *browser = Value::Object(serde_json::Map::new());
    }
    let browser = browser.as_object_mut().expect("browser object checked");
    let existing = browser
        .get("enabled_labs_experiments")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut labs = existing
        .iter()
        .filter_map(Value::as_str)
        .filter(|value| !value.starts_with("extension-mime-request-handling@"))
        .map(ToString::to_string)
        .collect::<Vec<_>>();
    if !labs
        .iter()
        .any(|value| value == EXTENSION_MIME_REQUEST_HANDLING_FLAG)
    {
        labs.push(EXTENSION_MIME_REQUEST_HANDLING_FLAG.to_string());
    }
    browser.insert(
        "enabled_labs_experiments".to_string(),
        Value::Array(labs.into_iter().map(Value::String).collect()),
    );
    let encoded = format!("{}\n", serde_json::to_string_pretty(&root)?);
    write_secret_atomic(&state_path, &encoded)?;
    Ok(())
}

fn write_secret_atomic(path: &Path, value: &str) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
        secure_dir(parent)?;
    }
    // A PID-only temporary name collides when two Tauri commands (or a CLI
    // and the Picker) update the same marker concurrently.  `create_new`
    // makes the temporary file itself exclusive, while the random suffix
    // keeps independent writers from contending on one pathname.
    let tmp = path.with_extension(format!(
        "tmp.{}.{}",
        std::process::id(),
        rand::thread_rng().gen::<u128>()
    ));
    let encoded = if value.ends_with('\n') {
        value.to_string()
    } else {
        format!("{value}\n")
    };
    let result = (|| {
        let mut file = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        file.write_all(encoded.as_bytes())?;
        file.sync_all()?;
        drop(file);
        secure_file(&tmp)?;
        fs::rename(&tmp, path)?;
        if let Some(parent) = path.parent() {
            sync_directory(parent)?;
        }
        secure_file(path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

fn remove_if_present(path: &Path) -> Result<()> {
    if path.exists() {
        fs::remove_file(path)?;
    }
    Ok(())
}

fn secure_account_dir(path: &Path) -> Result<()> {
    fs::create_dir_all(path)?;
    secure_dir(path)?;
    for file in [
        ".cloak-seed",
        ".cloak-created-at",
        ".cloak-archived",
        ".cloak-trashed",
        ".cloak-deleted-at",
        ".cloak-proxy",
        ".cloak-locale",
        ".cloak-region",
        ".cloak-group",
        ".cloak-marked",
        ".cloak-mark-color",
        ".cloak-note",
        ".cloak-profile.json",
        ".cloak-profile.json.bak1",
        ".cloak-profile.json.bak2",
    ] {
        let path = path.join(file);
        if path.exists() {
            secure_file(&path)?;
        }
    }
    Ok(())
}

fn create_account_dir(path: &Path) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
        secure_dir(parent)?;
    }
    fs::create_dir(path)?;
    if let Some(parent) = path.parent() {
        sync_directory(parent)?;
    }
    secure_dir(path)?;
    Ok(())
}

fn secure_dir_recursive(path: &Path) -> Result<()> {
    for entry in WalkDir::new(path) {
        let entry = entry.map_err(io::Error::other)?;
        if entry.file_type().is_dir() {
            secure_dir(entry.path())?;
        } else if entry.file_type().is_file() {
            secure_file(entry.path())?;
        }
    }
    Ok(())
}

#[cfg(unix)]
fn secure_dir(path: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    Ok(())
}

#[cfg(not(unix))]
fn secure_dir(_path: &Path) -> Result<()> {
    Ok(())
}

#[cfg(unix)]
fn secure_file(path: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    Ok(())
}

#[cfg(not(unix))]
fn secure_file(_path: &Path) -> Result<()> {
    Ok(())
}

#[cfg(target_os = "macos")]
pub(crate) fn sync_directory(path: &Path) -> Result<()> {
    use std::ffi::c_int;
    use std::os::fd::AsRawFd;

    const F_FULLFSYNC: c_int = 51;
    unsafe extern "C" {
        fn fcntl(file_descriptor: c_int, command: c_int, ...) -> c_int;
    }

    let directory = File::open(path)?;
    // macOS rejects fsync(2) for directory descriptors with EPERM. Its
    // supported durability primitive is F_FULLFSYNC, which also asks the drive
    // to flush buffered metadata before the rename is considered committed.
    // SAFETY: directory owns a valid descriptor for the duration of the call;
    // F_FULLFSYNC takes no variadic third argument.
    if unsafe { fcntl(directory.as_raw_fd(), F_FULLFSYNC) } == -1 {
        let err = io::Error::last_os_error();
        return Err(io::Error::new(
            err.kind(),
            format!("F_FULLFSYNC failed for {}: {err}", path.display()),
        )
        .into());
    }
    Ok(())
}

#[cfg(all(unix, not(target_os = "macos")))]
pub(crate) fn sync_directory(path: &Path) -> Result<()> {
    File::open(path)?.sync_all()?;
    Ok(())
}

#[cfg(not(unix))]
pub(crate) fn sync_directory(_path: &Path) -> Result<()> {
    Ok(())
}

fn is_executable(path: &Path) -> bool {
    path.is_file()
}

fn home_dir() -> Result<PathBuf> {
    dirs::home_dir().ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "home directory").into())
}

fn default_repo_root() -> PathBuf {
    env::current_dir()
        .ok()
        .and_then(find_repo_root)
        .or_else(|| env::current_exe().ok().and_then(find_repo_root))
        .or_else(|| find_repo_root(PathBuf::from(env!("CARGO_MANIFEST_DIR"))))
        .unwrap_or_else(|| PathBuf::from("."))
}

fn find_repo_root(start: PathBuf) -> Option<PathBuf> {
    let start = if start.is_file() {
        start.parent()?.to_path_buf()
    } else {
        start
    };
    start.ancestors().find_map(|candidate| {
        let has_launcher = candidate.join("packaging/launch-account.sh").is_file();
        let has_extension = candidate.join("extension/cloak-companion").is_dir();
        (has_launcher && has_extension).then(|| candidate.to_path_buf())
    })
}

#[cfg(target_os = "macos")]
fn default_account_base(home: &Path) -> PathBuf {
    home.join("Library/Application Support/NoTrace Browser/Accounts")
}

#[cfg(target_os = "windows")]
fn default_account_base(_home: &Path) -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from(r"C:\Users").join(r"Default\AppData\Roaming"))
        .join("NoTrace Browser/Accounts")
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn default_account_base(home: &Path) -> PathBuf {
    home.join(".config/NoTrace Browser/Accounts")
}

fn truthy_env(key: &str) -> bool {
    env::var(key).map(|v| truthy(&v)).unwrap_or(false)
}

fn truthy(value: &str) -> bool {
    matches!(value, "1" | "on" | "true" | "yes" | "YES" | "TRUE" | "ON")
}

fn falsy(value: &str) -> bool {
    matches!(value, "0" | "off" | "false" | "no" | "NO" | "FALSE" | "OFF")
}

fn companion_page_spoof_enabled() -> bool {
    companion_page_spoof_enabled_from(
        env::var("CLOAK_COMPANION_PAGE_SPOOF").ok().as_deref(),
        env::var("CLOAK_JS_FINGERPRINT").ok().as_deref(),
    )
}

fn companion_page_spoof_enabled_from(primary: Option<&str>, legacy: Option<&str>) -> bool {
    if let Some(value) = primary {
        return !falsy(value);
    }
    if let Some(value) = legacy {
        return !falsy(value);
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn privacy_warning_confirmation_is_per_launch_and_preserves_runtime_gates() {
        #[derive(Debug)]
        struct Confirmation {
            accepted: bool,
            called: AtomicBool,
            cancel: Option<Arc<AtomicBool>>,
        }
        impl PrivacyConfirmation for Confirmation {
            fn confirm(&self, failures: &[String]) -> bool {
                assert_eq!(failures, ["GeoIP 未达到 2/3 共识"]);
                self.called.store(true, Ordering::Release);
                if let Some(cancel) = &self.cancel {
                    cancel.store(true, Ordering::Release);
                }
                self.accepted
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().into(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();
        fs::create_dir_all(config.profile_dir("work")).unwrap();
        let browser = config
            .cloakbrowser_root
            .join(current_browser_relative_path());
        fs::create_dir_all(browser.parent().unwrap()).unwrap();
        fs::write(&browser, "").unwrap();
        fs::write(
            config.cloakbrowser_root.join("current.sha256"),
            format!("{}  current browser\n", sha256_file(&browser).unwrap()),
        )
        .unwrap();
        let mut plan = build_launch_plan(
            &config,
            "work",
            &LaunchOptions {
                dry_run: true,
                skip_geo: true,
                ..LaunchOptions::default()
            },
        )
        .unwrap();
        assert!(!plan.runtime.blocks_launch);
        plan.privacy_failures = vec!["GeoIP 未达到 2/3 共识".into()];

        assert!(matches!(
            confirm_launch_privacy(&plan, &LaunchOptions::default()),
            Err(CloakError::PrivacyGate(_))
        ));
        for accepted in [false, true] {
            let confirmation = Arc::new(Confirmation {
                accepted,
                called: AtomicBool::new(false),
                cancel: None,
            });
            let options = LaunchOptions {
                privacy_confirmation: Some(confirmation.clone()),
                ..LaunchOptions::default()
            };
            let result = confirm_launch_privacy(&plan, &options);
            if accepted {
                result.unwrap();
            } else {
                assert!(matches!(result, Err(CloakError::LaunchCancelled)));
            }
            assert!(confirmation.called.load(Ordering::Acquire));
            assert!(
                !options.allow_privacy_fail,
                "confirmation must not persist an override"
            );
        }
        assert!(matches!(
            confirm_launch_privacy(&plan, &LaunchOptions::default()),
            Err(CloakError::PrivacyGate(_))
        ));

        let cancel = Arc::new(AtomicBool::new(false));
        let confirmation = Arc::new(Confirmation {
            accepted: true,
            called: AtomicBool::new(false),
            cancel: Some(cancel.clone()),
        });
        let options = LaunchOptions {
            privacy_confirmation: Some(confirmation.clone()),
            cancellation: Some(cancel),
            ..LaunchOptions::default()
        };
        assert!(matches!(
            confirm_launch_privacy(&plan, &options),
            Err(CloakError::LaunchCancelled)
        ));

        plan.runtime.blocks_launch = true;
        let confirmation = Arc::new(Confirmation {
            accepted: true,
            called: AtomicBool::new(false),
            cancel: None,
        });
        let options = LaunchOptions {
            privacy_confirmation: Some(confirmation.clone()),
            ..LaunchOptions::default()
        };
        assert!(matches!(
            confirm_launch_privacy(&plan, &options),
            Err(CloakError::PrivacyGate(_))
        ));
        assert!(!confirmation.called.load(Ordering::Acquire));
    }

    /// The readiness probe used to resolve "localhost", which returns ::1 first
    /// on macOS while the relay binds 127.0.0.1 only. Every relay then looked
    /// dead, so launching any account with a SOCKS5 or authenticated HTTP proxy
    /// failed outright and leaked the supervisor it had just started.
    #[test]
    fn relay_readiness_probe_finds_a_relay_bound_to_ipv4_loopback() {
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();

        let handshake = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut greeting = [0u8; 3];
            stream.read_exact(&mut greeting).unwrap();
            assert_eq!(greeting, [0x05, 0x01, 0x00]);
            stream.write_all(&[0x05, 0x00]).unwrap();
        });

        assert!(local_socks5_ready(port));
        handshake.join().unwrap();
    }

    #[test]
    fn relay_readiness_probe_reports_a_closed_port_as_dead() {
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        assert!(!local_socks5_ready(port));
    }

    /// "chromium-99" sorts above "chromium-145" as a string, which would fall
    /// back to an older engine whenever the `current` symlink is missing.
    #[test]
    fn browser_candidates_order_by_version_not_lexicographically() {
        let older = Path::new("/root/chromium-99.0.1.2/Chromium.app/Contents/MacOS/Chromium");
        let newer =
            Path::new("/root/chromium-145.0.7632.109.2/Chromium.app/Contents/MacOS/Chromium");
        let keyed =
            Path::new("/root/chromium-150.0.7871.114.3-pro/Chromium.app/Contents/MacOS/Chromium");
        let local = Path::new(
            "/root/chromium-150.0.7871.114.3-pro-notrace/Chromium.app/Contents/MacOS/Chromium",
        );

        assert!(version_sort_key(newer) > version_sort_key(older));
        assert_eq!(
            version_sort_key(newer),
            (vec![145, 0, 7632, 109, 2], false, false)
        );
        assert_eq!(
            version_sort_key(keyed),
            (vec![150, 0, 7871, 114, 3], true, false)
        );
        assert_eq!(
            version_sort_key(local),
            (vec![150, 0, 7871, 114, 3], true, true)
        );
        assert!(version_sort_key(local) > version_sort_key(keyed));
        assert!(is_local_notrace_runtime(local));
    }

    #[cfg(unix)]
    #[test]
    fn current_runtime_requires_matching_sha256_and_reports_its_source() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        let version_dir = config.cloakbrowser_root.join("chromium-145.0.7632.109.2");
        let browser = version_dir.join(browser_relative_in_version_dir());
        fs::create_dir_all(browser.parent().unwrap()).unwrap();
        fs::create_dir_all(&config.extension_source).unwrap();
        fs::write(&browser, b"verified source cache fixture").unwrap();
        symlink(&version_dir, config.cloakbrowser_root.join("current")).unwrap();

        let resolved = resolve_browser(&config).unwrap();
        let missing = browser_runtime_status(&config, &resolved).unwrap();
        assert_eq!(missing.kind, BrowserRuntimeKind::SourceCache);
        assert_eq!(missing.provenance, BrowserRuntimeProvenance::Missing);
        assert!(missing.blocks_launch);
        let missing_report = self_check_report(&config).unwrap();
        assert!(!missing_report.ok);
        assert_eq!(
            missing_report.runtime.provenance,
            BrowserRuntimeProvenance::Missing
        );
        create_account(&config, "blocked-runtime").unwrap();
        let blocked_launch = launch_account(
            &config,
            "blocked-runtime",
            &LaunchOptions {
                skip_geo: true,
                allow_privacy_fail: true,
                ..LaunchOptions::default()
            },
        )
        .unwrap_err();
        assert!(matches!(
            blocked_launch,
            CloakError::PrivacyGate(message) if message.contains("current.sha256 缺失")
        ));

        fs::write(
            config.cloakbrowser_root.join("current.sha256"),
            format!("{}  current browser\n", "0".repeat(64)),
        )
        .unwrap();
        let mismatch = browser_runtime_status(&config, &resolved).unwrap();
        assert_eq!(mismatch.provenance, BrowserRuntimeProvenance::Mismatch);
        assert!(mismatch.blocks_launch);

        fs::write(
            config.cloakbrowser_root.join("current.sha256"),
            format!("{}  current browser\n", sha256_file(&browser).unwrap()),
        )
        .unwrap();
        let verified = browser_runtime_status(&config, &resolved).unwrap();
        assert_eq!(verified.provenance, BrowserRuntimeProvenance::Verified);
        assert!(!verified.blocks_launch);
        assert!(verified.message.contains("上游源缓存"));
    }

    #[cfg(unix)]
    #[test]
    fn independent_runtime_requires_pinned_metadata_and_both_hashes() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("chromium-152.0.7977.82-notrace");
        let browser = root.join("Chromium.app/Contents/MacOS/Chromium");
        let framework = root.join("Chromium.app/Contents/Frameworks/Chromium Framework.framework/Versions/152.0.7977.82/Chromium Framework");
        fs::create_dir_all(browser.parent().unwrap()).unwrap();
        fs::create_dir_all(framework.parent().unwrap()).unwrap();
        fs::write(&browser, b"independent fixture").unwrap();
        fs::write(&framework, b"native fingerprint fixture").unwrap();
        assert!(verify_independent_runtime(&browser).is_err());
        let marker = root.join(".notrace-independent-engine.json");
        let mut metadata = serde_json::json!({
            "provider": "chromix", "version": "152.0.7977.82",
            "archive_sha256": "8ceefefced9018dfe917650ce156bd1ffdaa9bc2bc6b89b70b6d021262166eb4",
            "source_commit": "ca52ae0d01168a8bc118ccc28d484011a7eb0efb",
            "binary_sha256": sha256_file(&browser).unwrap(),
            "framework_sha256": sha256_file(&framework).unwrap(),
        });
        fs::write(&marker, serde_json::to_vec(&metadata).unwrap()).unwrap();
        assert!(verify_independent_runtime(&browser).unwrap());
        assert!(!is_keyed_browser_binary(&browser));
        fs::write(&framework, b"changed framework").unwrap();
        assert!(verify_independent_runtime(&browser).is_err());
        fs::write(&framework, b"native fingerprint fixture").unwrap();
        fs::write(&browser, b"changed launcher").unwrap();
        assert!(verify_independent_runtime(&browser).is_err());
        fs::write(&browser, b"independent fixture").unwrap();
        metadata["unexpected"] = serde_json::json!(true);
        fs::write(&marker, serde_json::to_vec(&metadata).unwrap()).unwrap();
        assert!(verify_independent_runtime(&browser).is_err());
        fs::remove_file(&marker).unwrap();
        symlink(root.join("missing"), &marker).unwrap();
        assert!(verify_independent_runtime(&browser).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn local_runtime_is_not_misreported_as_upstream_source_cache() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        let version_dir = config
            .cloakbrowser_root
            .join("chromium-150.0.7871.114.4-pro-notrace");
        let browser = version_dir.join(browser_relative_in_version_dir());
        fs::create_dir_all(browser.parent().unwrap()).unwrap();
        fs::write(&browser, b"verified local TCC fixture").unwrap();
        symlink(&version_dir, config.cloakbrowser_root.join("current")).unwrap();
        fs::write(
            config.cloakbrowser_root.join("current.sha256"),
            format!("{}  current browser\n", sha256_file(&browser).unwrap()),
        )
        .unwrap();

        let resolved = resolve_browser(&config).unwrap();
        let missing_marker = browser_runtime_status(&config, &resolved).unwrap();
        assert_eq!(missing_marker.kind, BrowserRuntimeKind::LocalTccRuntime);
        assert_eq!(missing_marker.provenance, BrowserRuntimeProvenance::Invalid);
        assert!(missing_marker.blocks_launch);

        fs::write(
            version_dir.join(".notrace-local-runtime"),
            "NoTrace local runtime v1; do not redistribute\n",
        )
        .unwrap();
        #[cfg(target_os = "macos")]
        fs::write(
            version_dir.join("Chromium.app/Contents/Info.plist"),
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>NSMicrophoneUsageDescription</key><string>microphone</string>
<key>NSCameraUsageDescription</key><string>camera</string>
<key>NSBluetoothAlwaysUsageDescription</key><string>bluetooth</string>
</dict></plist>
"#,
        )
        .unwrap();

        let status = browser_runtime_status(&config, &resolved).unwrap();
        assert_eq!(status.kind, BrowserRuntimeKind::LocalTccRuntime);
        assert_eq!(status.provenance, BrowserRuntimeProvenance::Verified);
        assert!(!status.blocks_launch);
        assert!(status.message.contains("本机 TCC 运行副本"));
        assert!(!status.message.contains("上游源缓存"));
    }

    #[test]
    fn mutating_a_missing_account_reports_it_instead_of_creating_it() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };

        let err =
            set_proxy(&config, "typo", Some("socks5://user:pass@example.net:1080")).unwrap_err();

        assert!(matches!(err, CloakError::AccountMissing(_)), "got {err:?}");
        assert!(
            !config.profile_dir("typo").exists(),
            "a mistyped name must not create a ghost account holding proxy credentials"
        );
    }

    /// Seeds are 4-5 digits, so blind draws collide often enough to matter: at
    /// ~180 accounts the birthday probability is already about 17%, and a shared
    /// seed means shared derived fingerprints across two supposedly separate
    /// identities.
    #[test]
    fn new_accounts_never_reuse_an_existing_seed() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };

        let mut seeds = std::collections::HashSet::new();
        for index in 0..25 {
            let account = create_account(&config, &format!("acct{index}")).unwrap();
            assert!(seeds.insert(account.seed.clone()), "duplicate seed issued");
        }
    }

    /// Real Chrome sends only the three low-entropy hints unprompted and waits
    /// for Accept-CH before sending the rest. Forcing the high-entropy set onto
    /// every request — stylesheets and images included — is a shape no Chrome
    /// produces, so every origin can spot it, and strict CDNs reject the request,
    /// which surfaces as a page whose subresources failed while the document
    /// loaded.
    #[test]
    fn header_rules_never_force_high_entropy_client_hints() {
        let identity = serde_json::json!({
            "userAgent": "Mozilla/5.0 (Macintosh) Chrome/145.0.0.0 Safari/537.36",
            "platform": "MacIntel",
            "uaData": {
                "brands": [{ "brand": "Google Chrome", "version": "145" }],
                "fullVersionList": [{ "brand": "Google Chrome", "version": "145.0.7632.109" }],
                "mobile": false,
                "platform": "macOS",
                "uaFullVersion": "145.0.7632.109",
                "platformVersion": "15.5.0",
                "architecture": "arm",
                "bitness": "64",
                "model": "",
            },
        });

        let rules = browser_identity_header_rules(&identity);
        let sent: Vec<String> = rules
            .as_array()
            .expect("rules array")
            .iter()
            .flat_map(|rule| rule["action"]["requestHeaders"].as_array().unwrap().clone())
            .map(|header| header["header"].as_str().unwrap().to_ascii_lowercase())
            .collect();

        assert_eq!(
            sent,
            vec![
                "user-agent",
                "sec-ch-ua",
                "sec-ch-ua-mobile",
                "sec-ch-ua-platform"
            ]
        );
        for high_entropy in [
            "sec-ch-ua-full-version-list",
            "sec-ch-ua-full-version",
            "sec-ch-ua-platform-version",
            "sec-ch-ua-arch",
            "sec-ch-ua-bitness",
            "sec-ch-ua-model",
        ] {
            assert!(
                !sent.contains(&high_entropy.to_string()),
                "{high_entropy} forced"
            );
        }
    }

    #[test]
    fn browser_selftest_is_opt_in_for_normal_launches() {
        assert_eq!(PreflightMode::default(), PreflightMode::Off);
        assert_eq!(preflight_mode_from(None), PreflightMode::Off);
        assert_eq!(preflight_mode_from(Some("0")), PreflightMode::Off);
        assert_eq!(preflight_mode_from(Some("off")), PreflightMode::Off);
        assert_eq!(preflight_mode_from(Some("false")), PreflightMode::Off);
        assert_eq!(preflight_mode_from(Some("unexpected")), PreflightMode::Off);
        assert_eq!(preflight_mode_from(Some("async")), PreflightMode::Async);
        assert_eq!(preflight_mode_from(Some("strict")), PreflightMode::Strict);
    }

    #[test]
    fn legacy_seed_matches_bash_contract() {
        assert_eq!(legacy_seed("demo-profile-88"), "90584");
        assert_eq!(legacy_seed("demo-alt-88"), "99363");
    }

    #[test]
    fn account_name_validation_matches_picker_rules() {
        assert!(validate_account_name("work_01").is_ok());
        assert!(validate_account_name("poet-quench-9i@example.com").is_ok());
        assert!(validate_account_name("poet+quench@example.com").is_ok());
        assert!(validate_account_name("main").is_err());
        assert!(validate_account_name("../x").is_err());
        assert!(validate_account_name("x\\y").is_err());
        assert!(validate_account_name("name.").is_err());
        assert!(validate_account_name("has space").is_err());
        assert!(validate_account_name(".hidden").is_err());
        assert!(validate_account_name("中文").is_err());
    }

    #[test]
    fn proxy_masking_and_mode_match_current_contract() {
        let socks = proxy_config("socks5://user:pass@example.net:1080").unwrap();
        assert_eq!(socks.mode, ProxyMode::Relay);
        assert_eq!(
            socks.display,
            "socks5://example.net:1080（经本机 SOCKS5 中继）"
        );
        assert_eq!(socks.browser_arg.as_deref(), Some(RELAY_PLACEHOLDER));

        let http = proxy_config("http://example.net:8080").unwrap();
        assert_eq!(http.mode, ProxyMode::Direct);
        assert_eq!(http.display, "http://example.net:8080");
    }

    #[test]
    fn proxy_credentials_never_cross_the_json_boundary() {
        let proxy = proxy_config("socks5://private-user:private-pass@example.net:1080").unwrap();
        let encoded = serde_json::to_string(&ProxyPlan {
            mode: proxy.mode,
            display: proxy.display,
            browser_arg: proxy.browser_arg,
            relay_needed: proxy.relay_needed,
            raw_url: proxy.raw_url,
        })
        .unwrap();
        assert!(!encoded.contains("private-user"));
        assert!(!encoded.contains("private-pass"));
        assert!(!encoded.contains("socks5://private-user"));
    }

    #[test]
    fn geo_preflight_never_trusts_legacy_disk_cache_over_current_proxy() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().into(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();
        let browser = config
            .cloakbrowser_root
            .join(current_browser_relative_path());
        fs::create_dir_all(browser.parent().unwrap()).unwrap();
        fs::write(&browser, "").unwrap();
        let profile = config.profile_dir("fixture");
        fs::create_dir_all(&profile).unwrap();
        // A local proxy accepts connections but is explicitly offline. It is
        // the only destination; no requests or profile data go to providers.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let proxy_file = profile.join(".cloak-proxy");
        write_secret_atomic(&proxy_file, &format!("http://127.0.0.1:{port}")).unwrap();
        let stat = fs::metadata(proxy_file).unwrap();
        let ns = stat
            .modified()
            .unwrap()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let key = hex_digest(&Sha256::digest(
            format!("geo-cache:v3:{}:{ns}", stat.len()).as_bytes(),
        ));
        let cache_path = profile.join(".cloak-geo-cache.json");
        let legacy=serde_json::json!({"cache_key":key,"checked_at":current_epoch_secs(),"geo":{"exit_ip":"8.8.8.8","country":"JP","timezone":"Asia/Tokyo","asn":"AS64501","consensus":"agreement"}}).to_string();
        write_secret_atomic(&cache_path, &legacy).unwrap();
        let before = fs::read(&cache_path).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let done = stop.clone();
        let responder = thread::spawn(move || {
            let mut connections = 0;
            while !done.load(Ordering::Acquire) {
                if let Ok((mut s, _)) = listener.accept() {
                    let _ = s.write_all(
                        b"HTTP/1.1 503 Offline\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
                    );
                    connections += 1;
                } else {
                    thread::sleep(Duration::from_millis(2));
                }
            }
            connections
        });
        let result = build_launch_plan(
            &config,
            "fixture",
            &LaunchOptions {
                dry_run: true,
                skip_geo: false,
                ..Default::default()
            },
        );
        stop.store(true, Ordering::Release);
        let connections = responder.join().unwrap();
        let plan = result.unwrap();
        assert!(connections > 0);
        assert!(!plan.geo_cache_hit);
        assert_eq!(plan.geo.consensus, GeoConsensus::Unavailable);
        assert!(plan.geo.exit_ip.is_none() && plan.geo.timezone.is_none());
        assert!(!plan.privacy_failures.is_empty());
        assert_eq!(fs::read(cache_path).unwrap(), before);
    }

    #[test]
    fn geo_wait_has_a_bounded_timeout() {
        let (_sender, receiver) = mpsc::channel();
        let started = Instant::now();
        let result = receive_first_geo(&receiver, 1, Duration::from_millis(40), None).unwrap();
        assert!(result.is_none());
        assert!(started.elapsed() < Duration::from_millis(500));
    }

    #[test]
    fn geo_lookup_retries_after_an_incomplete_round() {
        let mut calls = 0;
        let result = first_complete_geo(GEO_LOOKUP_ATTEMPTS, || {
            calls += 1;
            if calls == 1 {
                return Ok(None);
            }
            Ok(Some(GeoPlan {
                exit_ip: Some("203.0.113.20".to_string()),
                country: Some("JP".to_string()),
                timezone: Some("Asia/Tokyo".to_string()),
                asn: Some("AS64501".to_string()),
                consensus: GeoConsensus::Agreement,
                observations: Vec::new(),
            }))
        })
        .unwrap();

        assert_eq!(calls, 2);
        assert_eq!(
            result.and_then(|geo| geo.timezone),
            Some("Asia/Tokyo".to_string())
        );
    }

    #[test]
    fn geojs_response_parses_complete_ip_timezone() {
        let body = r#"{
            "ip": "8.8.8.8",
            "country_code": "JP",
            "timezone": "Asia/Tokyo",
            "asn": 64501
        }"#;
        let geo = parse_geo_json("geojs", body).unwrap();

        assert_eq!(geo.exit_ip, "8.8.8.8");
        assert_eq!(geo.country, "JP");
        assert_eq!(geo.timezone, "Asia/Tokyo");
        assert_eq!(geo.asn, "AS64501");

        let ipwho = parse_geo_json(
            "ipwho",
            r#"{
                "success": true,
                "ip": "8.8.8.8",
                "country_code": "jp",
                "timezone": {"id": "Asia/Tokyo"},
                "connection": {"asn": 64501}
            }"#,
        )
        .unwrap();
        let ipinfo = parse_geo_json(
            "ipinfo",
            r#"{
                "ip": "8.8.8.8",
                "country": "JP",
                "timezone": "Asia/Tokyo",
                "org": "AS64501 Example Network"
            }"#,
        )
        .unwrap();
        assert_eq!(ipwho.exit_ip, ipinfo.exit_ip);
        assert_eq!(ipwho.country, ipinfo.country);
        assert_eq!(ipwho.timezone, ipinfo.timezone);
        assert_eq!(ipwho.asn, ipinfo.asn);
    }

    #[test]
    fn geo_wait_can_be_cancelled_before_browser_spawn() {
        let (_sender, receiver) = mpsc::channel();
        let cancellation = Arc::new(AtomicBool::new(false));
        let cancellation_for_thread = Arc::clone(&cancellation);
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(25));
            cancellation_for_thread.store(true, Ordering::Release);
        });

        let started = Instant::now();
        let result = receive_first_geo(
            &receiver,
            1,
            Duration::from_secs(4),
            Some(cancellation.as_ref()),
        );
        assert!(matches!(result, Err(CloakError::LaunchCancelled)));
        assert!(started.elapsed() < Duration::from_millis(500));
    }

    #[test]
    fn window_geometry_is_validated_and_restored_from_local_state() {
        assert_eq!(
            parse_window_geometry("10,20,1280,900"),
            Some((10, 20, 1280, 900))
        );
        assert!(parse_window_geometry("10,20,10,900").is_none());
        assert!(parse_window_geometry("10,20,1280,900,extra").is_none());

        let dir = tempfile::tempdir().unwrap();
        let profile = dir.path().join("profile");
        fs::create_dir_all(&profile).unwrap();
        fs::write(
            profile.join("Local State"),
            r#"{"browser":{"window_placement":{"left":12,"top":24,"right":1292,"bottom":924}}}"#,
        )
        .unwrap();
        assert_eq!(read_window_geometry(&profile), Some((12, 24, 1280, 900)));
    }

    #[test]
    fn create_and_rename_keep_seed() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();
        let account = create_account(&config, "work").unwrap();
        let renamed = rename_account(&config, "work", "work2").unwrap();
        assert_eq!(account.seed, renamed.seed);
        assert_eq!(account.created_at, renamed.created_at);
        assert!(renamed.profile_path.join(".cloak-seed").exists());
        assert!(renamed.profile_path.join(".cloak-created-at").exists());
        assert!(!config.profile_dir("work").exists());
        assert_eq!(create_account(&config, "work").unwrap().name, "work");
        let duplicate = create_account(&config, "work").unwrap_err();
        assert!(matches!(duplicate, CloakError::AccountExists(name) if name == "work"));
    }

    #[test]
    fn concurrent_account_creation_has_one_winner() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(8));
        let handles = (0..8)
            .map(|_| {
                let config = config.clone();
                let barrier = std::sync::Arc::clone(&barrier);
                thread::spawn(move || {
                    barrier.wait();
                    create_account(&config, "same-name")
                })
            })
            .collect::<Vec<_>>();

        let results = handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
        assert_eq!(
            results
                .iter()
                .filter(|result| matches!(result, Err(CloakError::AccountExists(_))))
                .count(),
            7
        );
        assert!(read_account(&config, "same-name").is_ok());
    }

    #[test]
    fn concurrent_atomic_secret_writes_do_not_share_a_temp_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secret");
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(16));
        let handles = (0..16)
            .map(|index| {
                let path = path.clone();
                let barrier = std::sync::Arc::clone(&barrier);
                thread::spawn(move || {
                    barrier.wait();
                    write_secret_atomic(&path, &format!("value-{index}"))
                })
            })
            .collect::<Vec<_>>();

        for handle in handles {
            handle.join().unwrap().unwrap();
        }
        let value = fs::read_to_string(&path).unwrap();
        assert!(value.trim().starts_with("value-"));
        let leftovers = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_name().to_string_lossy().contains(".tmp."))
            .count();
        assert_eq!(leftovers, 0);
    }

    #[test]
    fn create_account_can_assign_group_immediately() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();

        let account = create_account_with_group(&config, "work", Some(" codex ")).unwrap();
        assert_eq!(account.group.as_deref(), Some("codex"));
        assert_eq!(
            read_first_line(&config.profile_dir("work").join(".cloak-group"))
                .unwrap()
                .as_deref(),
            Some("codex")
        );
    }

    #[test]
    fn account_group_persists_clears_and_survives_rename() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();

        create_account(&config, "work").unwrap();
        let grouped = set_group(&config, "work", Some(" codex ")).unwrap();
        assert_eq!(grouped.group.as_deref(), Some("codex"));
        assert_eq!(
            read_first_line(&config.profile_dir("work").join(".cloak-group"))
                .unwrap()
                .as_deref(),
            Some("codex")
        );

        let renamed = rename_account(&config, "work", "work2").unwrap();
        assert_eq!(renamed.group.as_deref(), Some("codex"));
        assert!(renamed.profile_path.join(".cloak-group").exists());

        let cleared = set_group(&config, "work2", None).unwrap();
        assert_eq!(cleared.group, None);
        assert!(!config.profile_dir("work2").join(".cloak-group").exists());
    }

    #[test]
    fn account_note_persists_clears_and_survives_account_lifecycle() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();

        create_account(&config, "work").unwrap();
        let noted = set_note(&config, "work", Some("  客户偏好日语\n下次确认账单  ")).unwrap();
        assert_eq!(noted.note.as_deref(), Some("客户偏好日语\n下次确认账单"));
        assert!(config.profile_dir("work").join(".cloak-note").exists());

        let renamed = rename_account(&config, "work", "work2").unwrap();
        assert_eq!(renamed.note.as_deref(), Some("客户偏好日语\n下次确认账单"));
        let trashed = set_account_trashed(&config, "work2", true).unwrap();
        assert_eq!(trashed.note.as_deref(), Some("客户偏好日语\n下次确认账单"));
        let restored = set_account_trashed(&config, "work2", false).unwrap();
        assert_eq!(restored.note.as_deref(), Some("客户偏好日语\n下次确认账单"));

        let cleared = set_note(&config, "work2", None).unwrap();
        assert_eq!(cleared.note, None);
        assert!(!config.profile_dir("work2").join(".cloak-note").exists());
    }

    #[test]
    fn account_note_rejects_overlong_and_unsafe_control_characters() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();
        create_account(&config, "work").unwrap();

        let overlong = "a".repeat(MAX_ACCOUNT_NOTE_CHARS + 1);
        assert!(matches!(
            set_note(&config, "work", Some(&overlong)),
            Err(CloakError::InvalidAccountNote)
        ));
        assert!(matches!(
            set_note(&config, "work", Some("safe\u{0000}unsafe")),
            Err(CloakError::InvalidAccountNote)
        ));
    }

    #[test]
    fn account_mark_persists_clears_and_survives_account_lifecycle() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();

        create_account(&config, "work").unwrap();
        let marked = set_mark(&config, "work", true, None, Some("green")).unwrap();
        assert!(marked.marked);
        assert_eq!(marked.mark_note, None);
        assert_eq!(marked.mark_color.as_deref(), Some("green"));
        assert!(config.profile_dir("work").join(".cloak-marked").exists());
        assert!(config
            .profile_dir("work")
            .join(".cloak-mark-color")
            .exists());

        let noted = set_mark(&config, "work", true, Some("  待复查  "), None).unwrap();
        assert!(noted.marked);
        assert_eq!(noted.mark_note.as_deref(), Some("待复查"));
        assert_eq!(noted.mark_color.as_deref(), Some("green"));

        let renamed = rename_account(&config, "work", "work2").unwrap();
        assert!(renamed.marked);
        assert_eq!(renamed.mark_note.as_deref(), Some("待复查"));
        assert_eq!(renamed.mark_color.as_deref(), Some("green"));
        let trashed = set_account_trashed(&config, "work2", true).unwrap();
        assert!(trashed.marked);
        assert_eq!(trashed.mark_note.as_deref(), Some("待复查"));
        assert_eq!(trashed.mark_color.as_deref(), Some("green"));
        let restored = set_account_trashed(&config, "work2", false).unwrap();
        assert!(restored.marked);
        assert_eq!(restored.mark_note.as_deref(), Some("待复查"));
        assert_eq!(restored.mark_color.as_deref(), Some("green"));

        let cleared = set_mark(&config, "work2", false, None, None).unwrap();
        assert!(!cleared.marked);
        assert_eq!(cleared.mark_note, None);
        assert_eq!(cleared.mark_color, None);
        assert!(!config.profile_dir("work2").join(".cloak-marked").exists());
        assert!(!config
            .profile_dir("work2")
            .join(".cloak-mark-color")
            .exists());
    }

    #[test]
    fn account_mark_rejects_multiline_and_overlong_notes() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();
        create_account(&config, "work").unwrap();

        assert!(matches!(
            set_mark(&config, "work", true, Some("first\nsecond"), None),
            Err(CloakError::InvalidAccountMark)
        ));
        assert!(matches!(
            set_mark(
                &config,
                "work",
                true,
                Some("1234567890123456789012345"),
                None
            ),
            Err(CloakError::InvalidAccountMark)
        ));
        assert!(matches!(
            set_mark(&config, "work", true, Some("work"), Some("orange")),
            Err(CloakError::InvalidAccountMarkColor)
        ));
        assert!(!read_account(&config, "work").unwrap().marked);

        fs::write(
            config.profile_dir("work").join(".cloak-mark-color"),
            "orange",
        )
        .unwrap();
        assert_eq!(read_account(&config, "work").unwrap().mark_color, None);
    }

    #[test]
    fn list_accounts_orders_newest_first() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();

        create_account(&config, "older").unwrap();
        create_account(&config, "newer").unwrap();
        write_secret_atomic(
            &config.profile_dir("older").join(".cloak-created-at"),
            "1000",
        )
        .unwrap();
        write_secret_atomic(
            &config.profile_dir("newer").join(".cloak-created-at"),
            "2000",
        )
        .unwrap();

        let accounts = list_accounts(&config).unwrap();
        assert_eq!(accounts[0].name, "newer");
        assert_eq!(accounts[1].name, "older");
    }

    #[test]
    fn legacy_archived_accounts_are_treated_as_trash_until_restored() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();

        create_account(&config, "active").unwrap();
        create_account(&config, "parked").unwrap();
        let archived = set_account_archived(&config, "parked", true).unwrap();
        assert!(archived.archived);
        assert!(archived.trashed);

        let active_accounts = list_accounts(&config).unwrap();
        assert_eq!(active_accounts.len(), 1);
        assert_eq!(active_accounts[0].name, "active");

        let archived_accounts = list_archived_accounts(&config).unwrap();
        assert!(archived_accounts.is_empty());

        let trashed_accounts = list_trashed_accounts(&config).unwrap();
        assert_eq!(trashed_accounts.len(), 1);
        assert_eq!(trashed_accounts[0].name, "parked");

        let restored = set_account_trashed(&config, "parked", false).unwrap();
        assert!(!restored.archived);
        assert!(!restored.trashed);
        assert!(!config
            .profile_dir("parked")
            .join(".cloak-archived")
            .exists());
        assert_eq!(list_archived_accounts(&config).unwrap().len(), 0);
        assert_eq!(list_trashed_accounts(&config).unwrap().len(), 0);
        assert_eq!(list_accounts(&config).unwrap().len(), 2);
    }

    #[test]
    fn deleted_accounts_move_to_trash_and_restore_with_seed() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();

        let account = create_account(&config, "work").unwrap();
        delete_account(&config, "work").unwrap();

        assert!(list_accounts(&config).unwrap().is_empty());
        let trashed = list_trashed_accounts(&config).unwrap();
        assert_eq!(trashed.len(), 1);
        assert!(trashed[0].trashed);
        assert!(trashed[0].deleted_at.is_some());
        assert_eq!(trashed[0].seed, account.seed);
        assert!(config.profile_dir("work").join(".cloak-trashed").exists());
        assert!(config
            .profile_dir("work")
            .join(".cloak-deleted-at")
            .exists());

        let restored = set_account_trashed(&config, "work", false).unwrap();
        assert!(!restored.trashed);
        assert_eq!(restored.deleted_at, None);
        assert_eq!(restored.seed, account.seed);
        assert_eq!(list_accounts(&config).unwrap().len(), 1);
        assert!(list_trashed_accounts(&config).unwrap().is_empty());
    }

    #[test]
    fn trashed_account_launch_plan_preserves_trash_state() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();
        let browser = config
            .cloakbrowser_root
            .join(current_browser_relative_path());
        fs::create_dir_all(browser.parent().unwrap()).unwrap();
        fs::write(&browser, "").unwrap();

        create_account(&config, "work").unwrap();
        delete_account(&config, "work").unwrap();

        let plan = build_launch_plan(
            &config,
            "work",
            &LaunchOptions {
                dry_run: true,
                skip_geo: true,
                ..LaunchOptions::default()
            },
        )
        .unwrap();

        assert_eq!(plan.account, "work");
        assert!(list_accounts(&config).unwrap().is_empty());
        assert_eq!(list_trashed_accounts(&config).unwrap()[0].name, "work");
    }

    #[test]
    fn trashed_accounts_are_listed_by_latest_deletion_first() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();

        create_account(&config, "created-later").unwrap();
        create_account(&config, "deleted-later").unwrap();
        write_secret_atomic(
            &config
                .profile_dir("created-later")
                .join(".cloak-created-at"),
            "200",
        )
        .unwrap();
        write_secret_atomic(
            &config
                .profile_dir("deleted-later")
                .join(".cloak-created-at"),
            "100",
        )
        .unwrap();
        delete_account(&config, "created-later").unwrap();
        delete_account(&config, "deleted-later").unwrap();
        write_secret_atomic(
            &config
                .profile_dir("created-later")
                .join(".cloak-deleted-at"),
            "300",
        )
        .unwrap();
        write_secret_atomic(
            &config
                .profile_dir("deleted-later")
                .join(".cloak-deleted-at"),
            "400",
        )
        .unwrap();

        let accounts = list_trashed_accounts(&config)
            .unwrap()
            .into_iter()
            .map(|account| (account.name, account.deleted_at))
            .collect::<Vec<_>>();
        assert_eq!(
            accounts,
            vec![
                ("deleted-later".to_string(), Some(400)),
                ("created-later".to_string(), Some(300)),
            ]
        );
    }

    #[test]
    fn legacy_account_creation_time_survives_trash_and_restore() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();

        let profile = config.profile_dir("legacy");
        fs::create_dir_all(&profile).unwrap();
        let original_created_at = read_account(&config, "legacy").unwrap().created_at;

        let trashed = set_account_trashed(&config, "legacy", true).unwrap();
        assert_eq!(trashed.created_at, original_created_at);
        assert!(profile.join(".cloak-created-at").exists());

        let restored = set_account_trashed(&config, "legacy", false).unwrap();
        assert_eq!(restored.created_at, original_created_at);
    }

    #[test]
    fn permanent_delete_removes_owned_active_trashed_and_archived_accounts() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();

        create_account(&config, "active").unwrap();
        create_account(&config, "keep").unwrap();
        permanently_delete_account(&config, "active").unwrap();
        assert!(!config.profile_dir("active").exists());
        assert!(config.profile_dir("keep").exists());

        let unowned = config.profile_dir("unowned");
        fs::create_dir_all(&unowned).unwrap();
        fs::write(unowned.join("keep.txt"), "not an owned profile").unwrap();
        assert!(matches!(
            permanently_delete_account(&config, "unowned").unwrap_err(),
            CloakError::ProfileOwnerMismatch(_)
        ));
        assert!(unowned.join("keep.txt").exists());

        create_account(&config, "trashed").unwrap();
        delete_account(&config, "trashed").unwrap();
        assert!(config.profile_dir("trashed").exists());

        permanently_delete_account(&config, "trashed").unwrap();
        assert!(!config.profile_dir("trashed").exists());
        assert!(list_trashed_accounts(&config).unwrap().is_empty());

        create_account(&config, "legacy-archived").unwrap();
        set_account_archived(&config, "legacy-archived", true).unwrap();
        permanently_delete_account(&config, "legacy-archived").unwrap();
        assert!(!config.profile_dir("legacy-archived").exists());
    }

    #[test]
    fn locale_mapping_matches_script_table() {
        assert_eq!(language_for_country("JP"), "ja-JP");
        assert_eq!(
            accept_language("ja-JP"),
            "ja-JP,ja;q=0.9,en-US;q=0.8,en;q=0.7"
        );
        assert_eq!(accept_language("en-US"), "en-US,en;q=0.9");
    }

    #[test]
    fn keyless_145_preserves_native_ua_and_uses_unweighted_language_tags() {
        let engine = EngineVersion {
            major: "145".into(),
            full: "145.0.7632.109".into(),
            distribution: "145.0.7632.109.2".into(),
            independent: false,
        };
        assert!(engine.uses_native_user_agent());
        assert!(!engine.uses_native_identity());
        let metadata = ProfileMetadata::new_for_test(1, "profile-id", "bucket-m3");
        let identity = identity_contract_for(&metadata, &engine, "27.2.0");
        let mut argv = Vec::new();
        append_native_fingerprint_args(
            &mut argv,
            &GeoPlan {
                exit_ip: Some("203.0.113.24".into()),
                timezone: Some("Asia/Tokyo".into()),
                ..GeoPlan::default()
            },
            Some("ja-JP,ja;q=0.9,en-US;q=0.8,en;q=0.7"),
            &engine,
            &identity,
        );
        assert!(argv.contains(&"--accept-lang=ja-JP,ja,en-US,en".to_string()));
        assert!(argv.contains(&"--fingerprint-brand-version=145.0.7632.109".to_string()));
        assert!(
            argv.contains(&"--force-webrtc-ip-handling-policy=disable_non_proxied_udp".to_string())
        );
        assert!(!argv
            .iter()
            .any(|arg| arg.starts_with("--fingerprint-webrtc-ip=")));
        assert!(argv.iter().any(|arg| arg.contains("Apple M3")));
        assert!(argv
            .windows(2)
            .any(|pair| pair == ["-AppleLanguages", "(ja-JP,ja,en-US,en)"]));
    }

    #[test]
    fn native_fingerprint_args_follow_cloakbrowser_wrapper_contract() {
        let mut argv = Vec::new();
        let engine = EngineVersion::fallback();
        let metadata = ProfileMetadata::new_for_test(1, "profile-id", gpu_bucket_for_seed("54321"));
        let identity = identity_contract_for(&metadata, &engine, "25.5.0");
        append_native_fingerprint_args(
            &mut argv,
            &GeoPlan {
                exit_ip: Some("203.0.113.24".to_string()),
                country: Some("JP".to_string()),
                timezone: Some("Asia/Tokyo".to_string()),
                ..GeoPlan::default()
            },
            Some("ja-JP,ja;q=0.9,en-US;q=0.8,en;q=0.7"),
            &engine,
            &identity,
        );

        let expected: Vec<String> = vec![
            "--fingerprint-timezone=Asia/Tokyo",
            "--lang=ja-JP",
            "--fingerprint-locale=ja-JP",
            "--accept-lang=ja-JP,ja;q=0.9,en-US;q=0.8,en;q=0.7",
            "--fingerprint-webrtc-ip=203.0.113.24",
            "--fingerprint-brand=Chrome",
            "--fingerprint-brand-version=145.0.0.0",
            "--fingerprint-platform-version=15.5.0",
            "--fingerprint-gpu-vendor=Google Inc. (Apple)",
        ]
        .into_iter()
        .map(String::from)
        .chain(std::iter::once(format!(
            "--fingerprint-gpu-renderer={}",
            gpu_renderer_for_seed("54321")
        )))
        .collect::<Vec<_>>();
        assert_eq!(argv, expected);
    }

    #[test]
    fn independent_fingerprint_args_preserve_seeded_identity_without_vendor_flags() {
        let engine = EngineVersion {
            major: "152".into(),
            full: "152.0.7977.82".into(),
            distribution: "152.0.7977.82".into(),
            independent: true,
        };
        let metadata = ProfileMetadata::new_for_test(1, "profile-id", "bucket-m3");
        let identity = identity_contract_for(&metadata, &engine, "25.5.0");
        assert!(!engine.uses_native_identity());
        assert_eq!(identity.gpu_bucket, "bucket-m3");
        let mut argv = Vec::new();
        append_native_fingerprint_args(
            &mut argv,
            &GeoPlan {
                exit_ip: Some("203.0.113.24".into()),
                timezone: Some("Asia/Tokyo".into()),
                ..GeoPlan::default()
            },
            Some("ja-JP,ja;q=0.9,en-US;q=0.8,en;q=0.7"),
            &engine,
            &identity,
        );
        for required in [
            "--uxr-synthetic-device-tests=true",
            "--uxr-native-fingerprint-noise=true",
            "--uxr-languages=ja-JP,ja,en-US,en",
            "--fingerprint-brand=Google Chrome",
            "--fingerprint-hardware-concurrency=8",
            "--fingerprint-device-memory=8",
            "--fingerprint-brand-version=152.0.7977.82",
            "--fingerprint-platform-version=15.5.0",
            "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
        ] {
            assert!(argv.iter().any(|arg| arg == required), "missing {required}");
        }
        assert!(argv.iter().any(|arg| arg.contains("Apple M3")));
        assert!(!argv
            .iter()
            .any(|arg| arg.starts_with("--fingerprint-webrtc-ip=")));
        assert!(!argv.iter().any(|arg| arg == "--no-sandbox"));
    }

    #[test]
    fn modern_engine_keeps_native_identity_surfaces_authoritative() {
        let mut argv = Vec::new();
        let engine = EngineVersion {
            major: "150".to_string(),
            full: "150.0.7871.114".to_string(),
            distribution: "150.0.7871.114.4".to_string(),
            independent: false,
        };
        let metadata = ProfileMetadata::new_for_test(1, "profile-id", "bucket-m3");
        let identity = identity_contract_for(&metadata, &engine, "25.5.0");
        append_native_fingerprint_args(
            &mut argv,
            &GeoPlan {
                exit_ip: Some("203.0.113.24".to_string()),
                country: Some("JP".to_string()),
                timezone: Some("Asia/Tokyo".to_string()),
                ..GeoPlan::default()
            },
            Some("ja-JP,ja;q=0.9,en-US;q=0.8,en;q=0.7"),
            &engine,
            &identity,
        );

        assert_eq!(
            argv,
            vec![
                "--fingerprint-timezone=Asia/Tokyo",
                "--lang=ja-JP",
                "--fingerprint-locale=ja-JP",
                "--accept-lang=ja-JP,ja;q=0.9,en-US;q=0.8,en;q=0.7",
                "--fingerprint-webrtc-ip=203.0.113.24",
                "--fingerprint-platform-version=15.5.0",
            ]
        );
        assert_eq!(
            launch_capabilities(true, false).last().map(String::as_str),
            Some("native-coherent-engine-identity")
        );
        assert_eq!(
            launch_capabilities(true, true).last().map(String::as_str),
            Some("local-tcc-runtime")
        );

        let fixed_148 = EngineVersion {
            major: "148".to_string(),
            full: "148.0.7778.215".to_string(),
            distribution: "148.0.7778.215.3".to_string(),
            independent: false,
        };
        let regressed_148 = EngineVersion {
            distribution: "148.0.7778.215.2".to_string(),
            ..fixed_148.clone()
        };
        assert!(fixed_148.uses_native_identity());
        assert!(!regressed_148.uses_native_identity());
    }

    #[cfg(unix)]
    #[test]
    fn modern_launch_plan_keeps_only_stable_platform_version_override() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();
        fs::create_dir_all(config.profile_dir("work")).unwrap();
        let version_dir = config
            .cloakbrowser_root
            .join("chromium-150.0.7871.114.4-pro");
        let browser = version_dir.join(browser_relative_in_version_dir());
        fs::create_dir_all(browser.parent().unwrap()).unwrap();
        fs::write(&browser, "").unwrap();
        symlink(&version_dir, config.cloakbrowser_root.join("current")).unwrap();

        let plan = build_launch_plan(
            &config,
            "work",
            &LaunchOptions {
                dry_run: true,
                skip_geo: true,
                ..LaunchOptions::default()
            },
        )
        .unwrap();

        assert_eq!(plan.engine_major, "150");
        for prefix in [
            "--user-agent=",
            "--fingerprint-brand=",
            "--fingerprint-brand-version=",
            "--fingerprint-gpu-vendor=",
            "--fingerprint-gpu-renderer=",
        ] {
            assert!(
                !plan.argv.iter().any(|arg| arg.starts_with(prefix)),
                "modern launch plan unexpectedly contained {prefix}"
            );
        }
        assert!(plan
            .argv
            .iter()
            .any(|arg| arg == "--fingerprint-platform-version=15.5.0"));
    }

    #[test]
    fn existing_profile_tab_request_reuses_profile_without_forcing_window() {
        let args = existing_profile_tab_args(
            Path::new("/tmp/NoTrace Browser/Accounts/work"),
            "https://auth.openai.com/oauth/authorize?state=test",
        );

        assert_eq!(
            args[0],
            "--user-data-dir=/tmp/NoTrace Browser/Accounts/work"
        );
        assert_eq!(
            args[1],
            "https://auth.openai.com/oauth/authorize?state=test"
        );
        assert!(!args.iter().any(|arg| arg == "--new-window"));
        assert!(!args.iter().any(|arg| arg.starts_with("--fingerprint=")));
        assert!(!args.iter().any(|arg| arg.starts_with("--proxy-server=")));
    }

    #[test]
    fn skip_geo_locale_does_not_invent_accept_language() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();
        let browser = config
            .cloakbrowser_root
            .join(current_browser_relative_path());
        fs::create_dir_all(browser.parent().unwrap()).unwrap();
        fs::write(&browser, "").unwrap();
        fs::write(
            config.cloakbrowser_root.join("current.sha256"),
            format!("{}  current browser\n", sha256_file(&browser).unwrap()),
        )
        .unwrap();
        let profile = config.profile_dir("work");
        fs::create_dir_all(&profile).unwrap();
        fs::write(profile.join(".cloak-locale"), "").unwrap();

        let plan = build_launch_plan(
            &config,
            "work",
            &LaunchOptions {
                dry_run: true,
                skip_geo: true,
                ..LaunchOptions::default()
            },
        )
        .unwrap();

        assert_eq!(plan.locale, None);
        assert!(plan
            .argv
            .iter()
            .any(|arg| arg.starts_with("--load-extension=")));
        assert!(!plan
            .argv
            .iter()
            .any(|arg| arg.starts_with("--disable-extensions-except=")));
        assert!(plan
            .argv
            .iter()
            .any(|arg| arg == FAKE_IP_ADDRESS_SPACE_OVERRIDE));
        assert!(plan.argv.iter().any(|arg| arg == "--ignore-gpu-blocklist"));
        assert!(plan.argv.iter().any(|arg| arg == "--test-type"));
        assert!(!plan.argv.iter().any(|arg| arg == "--enable-automation"));
        assert!(!plan
            .argv
            .iter()
            .any(|arg| arg.starts_with("--accept-lang=")));
        assert!(plan.privacy_failures.is_empty());
    }

    #[test]
    fn launch_plan_for_web_store_uses_store_url_without_changing_default() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        fs::create_dir_all(&config.extension_source).unwrap();
        let browser = config
            .cloakbrowser_root
            .join(current_browser_relative_path());
        fs::create_dir_all(browser.parent().unwrap()).unwrap();
        fs::write(&browser, "").unwrap();
        fs::create_dir_all(config.profile_dir("work")).unwrap();

        let options = LaunchOptions {
            dry_run: true,
            skip_geo: true,
            ..LaunchOptions::default()
        };
        let chatgpt_plan = build_launch_plan(&config, "work", &options).unwrap();
        let store_plan =
            build_launch_plan_for_url(&config, "work", &options, CHROME_WEB_STORE_URL).unwrap();

        assert_eq!(
            chatgpt_plan.argv.last().map(String::as_str),
            Some(CHATGPT_URL)
        );
        assert_eq!(
            store_plan.argv.last().map(String::as_str),
            Some(CHROME_WEB_STORE_URL)
        );
        assert!(store_plan
            .argv
            .iter()
            .any(|arg| arg.starts_with("--load-extension=")));
        assert!(!store_plan
            .argv
            .iter()
            .any(|arg| arg.starts_with("--disable-extensions-except=")));
        assert_eq!(
            chatgpt_plan.profile_path, store_plan.profile_path,
            "store launch must keep the selected account profile"
        );
    }

    #[test]
    fn running_profile_detection_uses_exact_user_data_dir_arg() {
        let profile = Path::new("/tmp/Cloak Accounts/work");
        let needle = user_data_dir_needle(profile);
        assert!(command_line_mentions_user_data_dir(
            "/Applications/Chromium --user-data-dir=/tmp/Cloak Accounts/work --fingerprint=12345",
            &needle,
        ));
        assert!(!command_line_mentions_user_data_dir(
            "/Applications/Chromium --user-data-dir=/tmp/Cloak Accounts/work2 --fingerprint=12345",
            &needle,
        ));
    }

    #[test]
    fn browser_pid_detection_ignores_helpers_and_other_profiles() {
        let browser = Path::new("/Applications/Cloak Chromium.app/Contents/MacOS/Chromium");
        let profile = Path::new("/tmp/Cloak Accounts/work");
        let listing = concat!(
            "  701 /Applications/Cloak Chromium.app/Contents/Frameworks/Chromium Helper ",
            "--type=renderer --user-data-dir=/tmp/Cloak Accounts/work\n",
            "  702 /Applications/Cloak Chromium.app/Contents/MacOS/Chromium ",
            "--user-data-dir=/tmp/Cloak Accounts/work2 --new-window\n",
            "  703 /Applications/Cloak Chromium.app/Contents/MacOS/Chromium ",
            "--user-data-dir=/tmp/Cloak Accounts/work --new-window\n",
        );

        assert_eq!(
            browser_pid_from_process_listing(listing, browser, profile),
            Some(703)
        );
    }

    #[test]
    fn browser_process_detection_ignores_helpers_and_prefix_collisions() {
        let browser = Path::new("/Applications/Cloak Chromium.app/Contents/MacOS/Chromium");
        assert!(command_line_runs_browser(
            "/Applications/Cloak Chromium.app/Contents/MacOS/Chromium --user-data-dir=/tmp/work",
            browser,
        ));
        assert!(command_line_runs_browser(
            "\"/Applications/Cloak Chromium.app/Contents/MacOS/Chromium\" --user-data-dir=/tmp/work",
            browser,
        ));
        assert!(!command_line_runs_browser(
            "/Applications/Cloak Chromium.app/Contents/MacOS/Chromium Helper --type=renderer",
            browser,
        ));
        assert!(!command_line_runs_browser(
            "/Applications/Cloak Chromium.app/Contents/MacOS/Chromium-helper --user-data-dir=/tmp/work",
            browser,
        ));
    }

    #[cfg(unix)]
    #[test]
    fn direct_launch_surfaces_license_denial_instead_of_reporting_success() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let browser = dir.path().join("fake-chromium");
        fs::write(
            &browser,
            "#!/bin/sh\nprintf '%s' 76 > \"$CLOAKBROWSER_LICENSE_STATUS_FILE\"\nexit 76\n",
        )
        .unwrap();
        fs::set_permissions(&browser, fs::Permissions::from_mode(0o700)).unwrap();
        let status_file = license::mint_status_file(dir.path()).expect("status path");

        let result = launch_browser_direct(
            &browser,
            &[],
            None,
            Some("fixture-key"),
            Some(&status_file),
            StartupPolicy::Conservative,
        );
        assert!(matches!(
            result,
            Err(CloakError::LicenseDenied { code: 76, .. })
        ));
        license::remove_status_file(Some(&status_file));
    }

    #[cfg(unix)]
    #[test]
    fn fast_direct_launch_does_not_wait_for_the_conservative_grace_period() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let browser = dir.path().join("slow-but-running-browser");
        fs::write(&browser, "#!/bin/sh\nexec sleep 5\n").unwrap();
        fs::set_permissions(&browser, fs::Permissions::from_mode(0o700)).unwrap();

        let started = Instant::now();
        let pid =
            launch_browser_direct(&browser, &[], None, None, None, StartupPolicy::Fast).unwrap();
        assert!(
            started.elapsed() < Duration::from_secs(1),
            "fast launch unexpectedly waited {:?}",
            started.elapsed()
        );
        let _ = Command::new("kill")
            .arg("-TERM")
            .arg(pid.to_string())
            .status();
    }

    #[test]
    fn startup_error_monitor_forwards_a_delayed_license_denial() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("denial.json");
        let (sender, receiver) = mpsc::channel();
        spawn_startup_error_monitor(path.clone(), sender).unwrap();

        thread::sleep(Duration::from_millis(100));
        fs::write(&path, "76").unwrap();
        let message = receiver
            .recv_timeout(Duration::from_secs(1))
            .expect("monitor should forward the denial");
        assert!(message.contains("exit code 76"));
        assert!(!path.exists(), "monitor should consume the status file");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn browser_binary_resolves_to_its_macos_app_bundle() {
        let binary = Path::new(
            "/tmp/notrace-example/.cloakbrowser/chromium-145/Chromium.app/Contents/MacOS/Chromium",
        );
        assert_eq!(
            macos_app_bundle_for_binary(binary),
            Some(Path::new(
                "/tmp/notrace-example/.cloakbrowser/chromium-145/Chromium.app"
            ))
        );
        assert_eq!(
            macos_app_bundle_for_binary(Path::new("/usr/local/bin/chromium")),
            None
        );
    }

    #[test]
    fn extra_extension_slug_matches_bash_contract() {
        assert_eq!(slug_for_path(Path::new("删除Cookies.crx")), "Cookies.crx");
        assert_eq!(
            slug_for_path(Path::new(
                "沉浸式翻译 - AI 双语网页翻译 _ PDF翻译 _ 视频翻译 _ 漫画翻译 1.30.1.crx"
            )),
            "-_AI_PDF_1.30.1.crx"
        );
    }

    #[test]
    fn companion_page_spoof_is_opt_in_for_current_binary() {
        assert!(!companion_page_spoof_enabled_from(None, None));
        assert!(companion_page_spoof_enabled_from(Some("1"), None));
        assert!(companion_page_spoof_enabled_from(None, Some("1")));
        assert!(!companion_page_spoof_enabled_from(Some("0"), None));
        assert!(!companion_page_spoof_enabled_from(None, Some("false")));
        assert!(!companion_page_spoof_enabled_from(Some("OFF"), Some("1")));
    }

    #[test]
    fn enforce_profile_preferences_blocks_local_network_and_preserves_other_values() {
        let dir = tempfile::tempdir().unwrap();
        let profile = dir.path().join("account");
        let prefs = profile.join("Default").join("Preferences");
        write_secret_atomic(
            &prefs,
            r#"{
                "profile": {
                    "exit_type": "Normal",
                    "default_content_setting_values": {"images": 1},
                    "content_settings": {
                        "exceptions": {
                            "local_network_access": {
                                "https://allowed.example:443,*": {"setting": 1},
                                "https://blocked.example:443,*": {"setting": 2}
                            },
                            "local_network": {
                                "https://allowed.example:443,*": {"setting": 1},
                                "https://blocked.example:443,*": {"setting": 2}
                            },
                            "loopback_network": {
                                "https://allowed.example:443,*": {"setting": 1},
                                "https://blocked.example:443,*": {"setting": 2}
                            }
                        }
                    }
                },
                "session": {"restore_on_startup": 5}
            }"#,
        )
        .unwrap();

        enforce_profile_preferences(&profile).unwrap();

        let root: Value = serde_json::from_str(&fs::read_to_string(&prefs).unwrap()).unwrap();
        assert_eq!(
            root.get("https_only_mode_enabled"),
            Some(&Value::Bool(true))
        );
        assert_eq!(
            root.pointer("/profile/exit_type").and_then(Value::as_str),
            Some("Normal")
        );
        assert_eq!(
            root.pointer("/session/restore_on_startup")
                .and_then(Value::as_i64),
            Some(5)
        );
        assert_eq!(
            root.pointer("/profile/default_content_setting_values/images")
                .and_then(Value::as_i64),
            Some(1)
        );
        assert_eq!(
            root.pointer(
                "/profile/default_content_setting_values/has_migrated_local_network_access"
            ),
            Some(&Value::Bool(true))
        );
        assert_eq!(
            root.pointer("/profile/content_settings/exceptions/has_migrated_local_network_access"),
            Some(&Value::Bool(true))
        );
        for content_setting in LOCAL_NETWORK_CONTENT_SETTINGS {
            assert_eq!(
                root.pointer(&format!(
                    "/profile/default_content_setting_values/{content_setting}"
                ))
                .and_then(Value::as_i64),
                Some(CONTENT_SETTING_BLOCK)
            );
            assert!(root
                .pointer(&format!(
                    "/profile/content_settings/exceptions/{content_setting}/https:~1~1allowed.example:443,*"
                ))
                .is_none());
            assert_eq!(
                root.pointer(&format!(
                    "/profile/content_settings/exceptions/{content_setting}/https:~1~1blocked.example:443,*/setting"
                ))
                .and_then(Value::as_i64),
                Some(CONTENT_SETTING_BLOCK)
            );
        }
    }

    #[test]
    fn enforce_chromium_webstore_install_flag_preserves_existing_labs() {
        let dir = tempfile::tempdir().unwrap();
        let profile = dir.path().join("account");
        let state = profile.join("Local State");
        write_secret_atomic(
            &state,
            r#"{"browser":{"enabled_labs_experiments":["other-flag@1","extension-mime-request-handling@1"]}}"#,
        )
        .unwrap();

        enforce_chromium_webstore_install_flag(&profile).unwrap();

        let root: Value = serde_json::from_str(&fs::read_to_string(&state).unwrap()).unwrap();
        let labs = root
            .pointer("/browser/enabled_labs_experiments")
            .and_then(Value::as_array)
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>();
        assert!(labs.contains(&"other-flag@1"));
        assert!(labs.contains(&EXTENSION_MIME_REQUEST_HANDLING_FLAG));
        assert!(!labs.contains(&"extension-mime-request-handling@1"));
    }

    #[test]
    fn ensure_legacy_default_extension_links_resolves_child_manifests() {
        let dir = tempfile::tempdir().unwrap();
        let current = dir.path().join("NoTrace Browser/Default Extensions");
        let legacy = dir.path().join("ChatGPT Cloak/Default Extensions");
        let cws = current.join("Chromium Web Store 插件");
        let cookies = current.join("get-cookies.txt-locally_v0.7.2_chrome");
        fs::create_dir_all(&cws).unwrap();
        fs::create_dir_all(&cookies).unwrap();
        fs::write(cws.join("manifest.json"), "{}").unwrap();
        fs::write(cookies.join("manifest.json"), "{}").unwrap();

        ensure_legacy_default_extension_links(&current, &legacy).unwrap();

        assert!(legacy
            .join("Chromium Web Store 插件/manifest.json")
            .is_file());
        assert!(legacy
            .join("get-cookies.txt-locally_v0.7.2_chrome/manifest.json")
            .is_file());
    }

    #[test]
    fn chromium_version_parsing_handles_standard_output() {
        let v = parse_chromium_version("Chromium 145.0.7632.109").unwrap();
        assert_eq!(v.major, "145");
        assert_eq!(v.full, "145.0.7632.109");

        let v2 = parse_chromium_version("Chromium.app 149.0.7700.0 Something").unwrap();
        assert_eq!(v2.major, "149");
        assert_eq!(v2.full, "149.0.7700.0");
    }

    #[test]
    fn chromium_version_parsing_returns_none_for_no_version() {
        assert!(parse_chromium_version("no version here").is_none());
        assert!(parse_chromium_version("").is_none());
    }

    #[test]
    fn extract_version_from_path_finds_chromium_dir() {
        let path = Path::new(
            "/tmp/notrace-example/.cloakbrowser/chromium-145/Chromium.app/Contents/MacOS/Chromium",
        );
        let v = extract_version_from_path(path).unwrap();
        assert_eq!(v.major, "145");

        let path2 = Path::new("/tmp/notrace-example/.cloakbrowser/chromium-149/chrome");
        let v2 = extract_version_from_path(path2).unwrap();
        assert_eq!(v2.major, "149");

        let path3 = Path::new(
            "/tmp/notrace-example/.cloakbrowser/chromium-148.0.7778.215.3-pro-notrace/Chromium.app/Contents/MacOS/Chromium",
        );
        let v3 = extract_version_from_path(path3).unwrap();
        assert_eq!(v3.distribution, "148.0.7778.215.3");
        assert!(v3.uses_native_identity());
    }

    #[test]
    fn gpu_renderer_pool_is_deterministic_and_diverse() {
        // Same seed → same renderer
        let r1 = gpu_renderer_for_seed("54321");
        let r2 = gpu_renderer_for_seed("54321");
        assert_eq!(r1, r2);

        // Different seeds should hit different renderers (with 4 slots, 5 tries should get ≥2)
        let mut seen = std::collections::HashSet::new();
        for seed in &["11111", "22222", "33333", "44444", "54321"] {
            seen.insert(gpu_renderer_for_seed(seed));
        }
        assert!(
            seen.len() >= 2,
            "GPU pool collision too high: only {} unique from 5 seeds",
            seen.len()
        );

        // All renderers use the real Apple-Silicon Metal format (not the Intel-Mac
        // OpenGL backend) — matching what the live binary actually reports.
        for seed in &["10000", "50000", "99999", "12345"] {
            let r = gpu_renderer_for_seed(seed);
            assert!(
                r.starts_with("ANGLE (Apple, ANGLE Metal Renderer: Apple M")
                    && r.ends_with(", Unspecified Version)"),
                "unexpected renderer format: {r}"
            );
        }
    }

    #[test]
    fn companion_prepare_writes_seed_and_keeps_page_scripts_when_enabled() {
        let dir = tempfile::tempdir().unwrap();
        let extension_source = dir.path().join("extension");
        fs::create_dir_all(&extension_source).unwrap();
        fs::write(
            extension_source.join("manifest.json"),
            r#"{
              "manifest_version": 3,
              "permissions": ["storage", "scripting", "tabs"],
              "host_permissions": ["<all_urls>"],
              "background": { "service_worker": "background.js" },
              "content_scripts": [{ "matches": ["https://*/*"], "js": ["account-seed-main.js", "spoof.js"] }]
            }"#,
        )
        .unwrap();

        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source,
            cloakbrowser_root: dir.path().join("browser"),
        };
        let profile_path = config.profile_dir("work");
        let plan = LaunchPlan {
            account: "work".to_string(),
            seed: "28041".to_string(),
            profile_path: profile_path.clone(),
            extension_runtime_path: profile_path.join(".cloak-companion"),
            load_extension_paths: Vec::new(),
            extra_extension_paths: Vec::new(),
            selftest_extension_paths: Vec::new(),
            browser_binary: dir.path().join("browser/Chromium"),
            runtime: BrowserRuntimeStatus {
                kind: BrowserRuntimeKind::CustomBinary,
                selection: BrowserRuntimeSelection::ExplicitOverride,
                provenance: BrowserRuntimeProvenance::Unmanaged,
                blocks_launch: false,
                message: "test runtime".to_string(),
            },
            engine_major: "145".to_string(),
            engine_version: "145.0.0.0".to_string(),
            proxy: ProxyPlan {
                mode: ProxyMode::None,
                display: "off".to_string(),
                browser_arg: None,
                relay_needed: false,
                raw_url: None,
            },
            geo: GeoPlan {
                exit_ip: None,
                country: None,
                timezone: None,
                ..GeoPlan::default()
            },
            geo_cache_hit: false,
            locale: None,
            browser_identity: browser_identity_plan(&EngineVersion::fallback()),
            identity: identity_contract_for(
                &ProfileMetadata::new_for_test(1, "profile-id", "bucket-m3"),
                &EngineVersion::fallback(),
                "25.5.0",
            ),
            argv: Vec::new(),
            privacy_failures: Vec::new(),
        };

        prepare_companion_extension(&config, &plan, true).unwrap();

        assert_eq!(
            fs::read_to_string(plan.extension_runtime_path.join("account-seed-main.js")).unwrap(),
            format!("{}\n", seed_handoff_script("28041"))
        );
        let identity_main =
            fs::read_to_string(plan.extension_runtime_path.join("browser-identity-main.js"))
                .unwrap();
        assert!(identity_main.contains("Chrome/145.0.0.0"));
        // A plain `window.__cloakBrowserIdentity = {...}` left the forged identity
        // in Object.keys(window) for the life of the page, which both names the
        // companion and hands any page the forgery to diff against navigator.
        assert!(identity_main.contains("enumerable: false"));
        assert!(!identity_main.contains("window.__cloakBrowserIdentity ="));
        let header_rules: Value = serde_json::from_str(
            &fs::read_to_string(
                plan.extension_runtime_path
                    .join("rules/browser-identity-headers.json"),
            )
            .unwrap(),
        )
        .unwrap();
        assert!(header_rules.to_string().contains("Sec-CH-UA"));
        let manifest: Value = serde_json::from_str(
            &fs::read_to_string(plan.extension_runtime_path.join("manifest.json")).unwrap(),
        )
        .unwrap();
        assert!(manifest.get("content_scripts").is_some());
        assert!(manifest.get("host_permissions").is_some());
        assert!(manifest.get("background").is_some());
    }

    #[test]
    fn companion_manifest_strips_page_scripts_when_disabled() {
        let dir = tempfile::tempdir().unwrap();
        let manifest = dir.path().join("manifest.json");
        fs::write(
            &manifest,
            r#"{
              "manifest_version": 3,
	              "permissions": ["storage", "scripting", "tabs"],
	              "host_permissions": ["<all_urls>"],
	              "background": { "service_worker": "background.js" },
	              "declarative_net_request": { "rule_resources": [] },
	              "content_scripts": [
	                { "matches": ["https://chatgpt.com/*"], "js": ["startup-recovery.js"] },
	                { "matches": ["https://auth.openai.com/*"], "js": ["startup-recovery.js"] },
	                { "matches": ["https://*/*"], "js": ["spoof.js"] }
	              ]
	            }"#,
        )
        .unwrap();

        strip_companion_page_scripts(&manifest).unwrap();
        let stripped: Value =
            serde_json::from_str(&fs::read_to_string(&manifest).unwrap()).unwrap();
        let scripts = stripped
            .get("content_scripts")
            .and_then(Value::as_array)
            .expect("the unrelated startup recovery script must remain");
        assert_eq!(scripts.len(), 2);
        assert_eq!(
            scripts[0].pointer("/js/0").and_then(Value::as_str),
            Some("startup-recovery.js")
        );
        assert_eq!(
            scripts[1].pointer("/matches/0").and_then(Value::as_str),
            Some("https://auth.openai.com/*")
        );
        assert!(stripped.get("host_permissions").is_none());
        assert!(stripped.get("background").is_none());
        assert!(stripped.get("declarative_net_request").is_none());
        assert_eq!(
            stripped.get("permissions").unwrap(),
            &Value::Array(vec![Value::String("storage".to_string())])
        );
    }

    #[test]
    fn extra_extension_plan_skips_immersive_translate_default() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("plugins");
        fs::create_dir_all(root.join("Chromium Web Store 插件")).unwrap();
        fs::write(root.join("Chromium Web Store 插件/manifest.json"), "{}").unwrap();
        fs::create_dir_all(root.join("get-cookies.txt-locally_v0.7.2_chrome")).unwrap();
        fs::write(
            root.join("get-cookies.txt-locally_v0.7.2_chrome/manifest.json"),
            "{}",
        )
        .unwrap();
        fs::write(root.join("删除Cookies.crx"), "placeholder").unwrap();
        fs::write(
            root.join("沉浸式翻译 - AI 双语网页翻译 _ PDF翻译 _ 视频翻译 _ 漫画翻译 1.30.1.crx"),
            "placeholder",
        )
        .unwrap();

        let old_root = env::var_os("CLOAK_EXTRA_EXTENSIONS_DIR");
        let old_enabled = env::var_os("CLOAK_EXTRA_EXTENSIONS");
        env::set_var("CLOAK_EXTRA_EXTENSIONS_DIR", &root);
        env::remove_var("CLOAK_EXTRA_EXTENSIONS");

        let profile = dir.path().join("account");
        let companion = profile.join(".cloak-companion");
        let plan = discover_extra_extensions(
            &CloakConfig {
                repo_root: dir.path().to_path_buf(),
                account_base: dir.path().join("accounts"),
                extension_source: dir.path().join("extension"),
                cloakbrowser_root: dir.path().join("browser"),
            },
            &profile,
            &companion,
        )
        .unwrap();

        if let Some(value) = old_root {
            env::set_var("CLOAK_EXTRA_EXTENSIONS_DIR", value);
        } else {
            env::remove_var("CLOAK_EXTRA_EXTENSIONS_DIR");
        }
        if let Some(value) = old_enabled {
            env::set_var("CLOAK_EXTRA_EXTENSIONS", value);
        } else {
            env::remove_var("CLOAK_EXTRA_EXTENSIONS");
        }

        assert_eq!(plan.load_extension_paths.len(), 4);
        assert_eq!(plan.extra_extension_paths.len(), 3);
        assert_eq!(plan.selftest_extension_paths.len(), 2);
        let load_extensions = join_extension_paths(&plan.load_extension_paths);
        assert!(!load_extensions.contains("-_AI_PDF_1.30.1.crx"));
        let selftest = join_extension_paths(&plan.selftest_extension_paths);
        assert!(selftest.contains("get-cookies.txt-locally_v0.7.2_chrome"));
        assert!(selftest.contains("Cookies.crx"));
        assert!(!selftest.contains("Chromium Web Store"));
        assert!(!selftest.contains("-_AI_PDF_1.30.1.crx"));
    }

    #[test]
    fn geo_consensus_requires_two_matching_complete_sources() {
        let matching = GeoObservation {
            source: "ipwho".to_string(),
            exit_ip: "8.8.8.8".to_string(),
            country: "jp".to_string(),
            timezone: "Asia/Tokyo".to_string(),
            asn: "AS64501".to_string(),
        };
        let mut second = matching.clone();
        second.source = "ipinfo".to_string();
        second.country = "JP".to_string();
        second.asn = "AS64501 Example Network".to_string();
        let conflicting = GeoObservation {
            source: "geojs".to_string(),
            exit_ip: "1.1.1.1".to_string(),
            country: "US".to_string(),
            timezone: "America/Los_Angeles".to_string(),
            asn: "AS64599".to_string(),
        };

        let geo = resolve_geo_consensus(vec![matching, second, conflicting]).unwrap();

        assert_eq!(geo.consensus, GeoConsensus::Agreement);
        assert_eq!(geo.exit_ip.as_deref(), Some("8.8.8.8"));
        assert_eq!(geo.country.as_deref(), Some("JP"));
        assert_eq!(geo.timezone.as_deref(), Some("Asia/Tokyo"));
        assert_eq!(geo.asn.as_deref(), Some("AS64501"));
        assert_eq!(geo.observations.len(), 3);
    }

    #[test]
    fn geo_consensus_distinguishes_single_source_from_conflict() {
        let tokyo = GeoObservation {
            source: "ipwho".to_string(),
            exit_ip: "8.8.8.8".to_string(),
            country: "JP".to_string(),
            timezone: "Asia/Tokyo".to_string(),
            asn: "AS64501".to_string(),
        };
        let single = resolve_geo_consensus(vec![tokyo.clone()]).unwrap();
        assert_eq!(single.consensus, GeoConsensus::SingleSource);
        assert!(!single.is_trusted());

        let conflict = resolve_geo_consensus(vec![
            tokyo,
            GeoObservation {
                source: "ipinfo".to_string(),
                exit_ip: "1.1.1.1".to_string(),
                country: "US".to_string(),
                timezone: "America/Los_Angeles".to_string(),
                asn: "AS64599".to_string(),
            },
        ])
        .unwrap();
        assert_eq!(conflict.consensus, GeoConsensus::Conflict);
        assert!(!conflict.is_trusted());

        let duplicate_source = resolve_geo_consensus(vec![
            GeoObservation {
                source: "ipwho".to_string(),
                exit_ip: "8.8.8.8".to_string(),
                country: "JP".to_string(),
                timezone: "Asia/Tokyo".to_string(),
                asn: "AS64501".to_string(),
            },
            GeoObservation {
                source: "ipwho".to_string(),
                exit_ip: "8.8.8.8".to_string(),
                country: "JP".to_string(),
                timezone: "Asia/Tokyo".to_string(),
                asn: "AS64501".to_string(),
            },
        ])
        .unwrap();
        assert_eq!(duplicate_source.consensus, GeoConsensus::SingleSource);
    }

    #[test]
    fn geo_does_not_vote_with_private_addresses_or_malformed_metadata() {
        let row = GeoObservation {
            source: "geojs".into(),
            exit_ip: "2606:4700:4700::1111".into(),
            country: "US".into(),
            timezone: "America/New_York".into(),
            asn: "AS64501".into(),
        };
        assert!(normalize_geo_observation(row.clone()).is_some());
        for ip in [
            "127.0.0.1",
            "::1",
            "100.64.0.8",
            "198.18.0.5",
            "192.168.2.1",
            "203.0.113.9",
            "224.0.0.1",
            "ff02::1",
            "::ffff:127.0.0.1",
            "2001:db8::1",
        ] {
            assert!(
                normalize_geo_observation(GeoObservation {
                    exit_ip: ip.into(),
                    ..row.clone()
                })
                .is_none(),
                "{ip}"
            );
        }
        for zone in [
            "Mars/Olympus",
            "../../etc/localtime",
            "posix/America/New_York",
        ] {
            assert!(normalize_geo_observation(GeoObservation {
                timezone: zone.into(),
                ..row.clone()
            })
            .is_none());
        }
        assert!(normalize_geo_observation(GeoObservation {
            country: "??".into(),
            ..row.clone()
        })
        .is_none());
        let geo = resolve_geo_consensus(vec![
            row.clone(),
            GeoObservation {
                source: "ipwho".into(),
                timezone: "US/Eastern".into(),
                ..row
            },
        ])
        .unwrap();
        assert!(geo.is_trusted());
        assert_eq!(geo.timezone.as_deref(), Some("America/New_York"));
    }

    #[test]
    fn region_constraint_is_not_satisfied_by_an_incidental_substring_or_no_tokens() {
        assert!(!region_matches("US", "AU", "Australia/Sydney"));
        assert!(!region_matches("日本", "US", "America/New_York"));
        assert!(!region_matches("!!!", "JP", "Asia/Tokyo"));
        assert!(!region_matches("Tok", "JP", "Asia/Tokyo"));
        assert!(region_matches(" jp ", "JP", "Asia/Tokyo"));
        assert!(region_matches("Tokyo", "JP", "Asia/Tokyo"));
        assert!(region_matches("US/Eastern", "US", "America/New_York"));
    }

    #[test]
    fn permanent_profile_metadata_survives_rename_and_recovers_from_backup() {
        let dir = tempfile::tempdir().unwrap();
        let config = CloakConfig {
            repo_root: dir.path().to_path_buf(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };

        let created = create_account(&config, "before").unwrap();
        assert_eq!(created.serial, 1);
        assert!(!created.profile_id.is_empty());
        assert!(created
            .profile_path
            .join(".cloak-profile.json.bak1")
            .is_file());
        assert!(created
            .profile_path
            .join(".cloak-profile.json.bak2")
            .is_file());

        let renamed = rename_account(&config, "before", "after").unwrap();
        assert_eq!(renamed.serial, created.serial);
        assert_eq!(renamed.profile_id, created.profile_id);

        fs::write(renamed.profile_path.join(".cloak-profile.json"), "{broken").unwrap();
        let recovered = read_account(&config, "after").unwrap();
        assert_eq!(recovered.serial, created.serial);
        assert_eq!(recovered.profile_id, created.profile_id);
        assert!(fs::read_dir(&recovered.profile_path)
            .unwrap()
            .flatten()
            .any(|entry| entry.file_name().to_string_lossy().contains(".corrupt.")));

        fs::write(
            recovered.profile_path.join(".cloak-profile.json.bak1"),
            "{broken",
        )
        .unwrap();
        let healed = read_account(&config, "after").unwrap();
        let backup: ProfileMetadata = serde_json::from_str(
            &fs::read_to_string(healed.profile_path.join(".cloak-profile.json.bak1")).unwrap(),
        )
        .unwrap();
        assert_eq!(backup.profile_id, healed.profile_id);
    }

    #[test]
    fn identity_contract_pins_legacy_gpu_but_yields_to_native_engine_identity() {
        let metadata = ProfileMetadata::new_for_test(7, "profile-id", "bucket-m3");
        let legacy = identity_contract_for(&metadata, &EngineVersion::fallback(), "25.5.0");
        assert_eq!(legacy.identity_schema_version, 1);
        assert_eq!(legacy.template, IdentityTemplate::StableMultiAccount);
        assert_eq!(legacy.hardware_profile_id, "mac-apple-silicon-base-v1");
        assert_eq!(legacy.gpu_bucket, "bucket-m3");
        assert_eq!(legacy.kernel_version, "25.5.0");

        let native_engine = EngineVersion {
            major: "150".to_string(),
            full: "150.0.7871.114".to_string(),
            distribution: "150.0.7871.114.4".to_string(),
            independent: false,
        };
        let native = identity_contract_for(&metadata, &native_engine, "25.5.0");
        assert_eq!(native.template, IdentityTemplate::HostNative);
        assert_eq!(native.gpu_bucket, "host-native");
    }

    #[test]
    fn encrypted_workspace_round_trip_previews_conflicts_and_renames_atomically() {
        let dir = tempfile::tempdir().unwrap();
        let source = CloakConfig {
            repo_root: dir.path().join("source-repo"),
            account_base: dir.path().join("source-accounts"),
            extension_source: dir.path().join("source-extension"),
            cloakbrowser_root: dir.path().join("source-browser"),
        };
        create_account(&source, "alpha").unwrap();
        create_account(&source, "beta").unwrap();
        fs::create_dir_all(source.profile_dir("alpha").join("Default")).unwrap();
        fs::write(
            source.profile_dir("alpha").join("Default/Cookies"),
            b"encrypted session data",
        )
        .unwrap();

        let archive = dir.path().join("workspace.ntrace");
        let migration_fixture = "public-test-only-passphrase";
        let exported = export_workspace_with_picker_state(
            &source,
            &archive,
            migration_fixture,
            Some(WorkspacePickerState {
                schema_version: 1,
                group_order: vec!["codex".to_string()],
                account_order: vec!["alpha".to_string(), "beta".to_string()],
                collapsed_groups: vec!["codex".to_string()],
                hidden_groups: Vec::new(),
                sidebar_width: 326,
                mark_presets: vec!["Plus".to_string(), "自用".to_string()],
            }),
        )
        .unwrap();
        assert_eq!(exported.account_count, 2);
        assert!(exported.file_count > 0);
        assert_eq!(exported.archive_sha256.len(), 64);

        let destination = CloakConfig {
            repo_root: dir.path().join("destination-repo"),
            account_base: dir.path().join("destination-accounts"),
            extension_source: dir.path().join("destination-extension"),
            cloakbrowser_root: dir.path().join("destination-browser"),
        };
        create_account(&destination, "alpha").unwrap();

        let preview = preview_workspace_import(&destination, &archive, migration_fixture).unwrap();
        assert!(preview.includes_picker_state);
        let alpha = preview
            .accounts
            .iter()
            .find(|account| account.source_name == "alpha")
            .unwrap();
        assert!(alpha.name_conflict);
        assert_ne!(alpha.suggested_name, "alpha");
        assert!(!preview
            .accounts
            .iter()
            .any(|account| account.profile_id_conflict));

        let mappings = preview
            .accounts
            .iter()
            .map(|account| WorkspaceImportMapping {
                source_name: account.source_name.clone(),
                target_name: account.suggested_name.clone(),
            })
            .collect::<Vec<_>>();
        let imported =
            import_workspace(&destination, &archive, migration_fixture, &mappings).unwrap();
        assert_eq!(imported.imported_accounts.len(), 2);
        assert_eq!(
            imported.picker_state.as_ref().unwrap().account_order,
            vec![alpha.suggested_name.clone(), "beta".to_string()]
        );
        assert_eq!(
            fs::read(
                destination
                    .profile_dir(&alpha.suggested_name)
                    .join("Default/Cookies")
            )
            .unwrap(),
            b"encrypted session data"
        );
        assert!(destination.profile_dir("alpha").is_dir());
        assert!(destination.profile_dir("beta").is_dir());
    }

    #[test]
    fn encrypted_workspace_rejects_wrong_password_and_tampering_without_pollution() {
        let dir = tempfile::tempdir().unwrap();
        let source = CloakConfig {
            repo_root: dir.path().join("source-repo"),
            account_base: dir.path().join("source-accounts"),
            extension_source: dir.path().join("source-extension"),
            cloakbrowser_root: dir.path().join("source-browser"),
        };
        create_account(&source, "alpha").unwrap();
        fs::write(source.profile_dir("alpha").join("payload"), b"private").unwrap();
        let cancelled_archive = dir.path().join("cancelled.ntrace");
        let cancellation = AtomicBool::new(true);
        assert!(matches!(
            export_workspace_with_picker_state_and_cancellation(
                &source,
                &cancelled_archive,
                "correct horse battery staple",
                None,
                Some(&cancellation),
            ),
            Err(CloakError::WorkspaceCancelled)
        ));
        assert!(!cancelled_archive.exists());
        let invalid_picker_archive = dir.path().join("invalid-picker-state.ntrace");
        assert!(export_workspace_with_picker_state(
            &source,
            &invalid_picker_archive,
            "correct horse battery staple",
            Some(WorkspacePickerState {
                schema_version: 1,
                group_order: Vec::new(),
                account_order: vec!["alpha".to_string()],
                collapsed_groups: Vec::new(),
                hidden_groups: Vec::new(),
                sidebar_width: 0,
                mark_presets: Vec::new(),
            }),
        )
        .is_err());
        assert!(!invalid_picker_archive.exists());
        let archive = dir.path().join("workspace.ntrace");
        export_workspace(&source, &archive, "correct horse battery staple").unwrap();

        let destination = CloakConfig {
            repo_root: dir.path().join("destination-repo"),
            account_base: dir.path().join("destination-accounts"),
            extension_source: dir.path().join("destination-extension"),
            cloakbrowser_root: dir.path().join("destination-browser"),
        };
        assert!(preview_workspace_import(&destination, &archive, "wrong password").is_err());

        let tampered = dir.path().join("tampered.ntrace");
        let mut bytes = fs::read(&archive).unwrap();
        let last = bytes.len() - 1;
        bytes[last] ^= 0x40;
        fs::write(&tampered, bytes).unwrap();
        assert!(
            preview_workspace_import(&destination, &tampered, "correct horse battery staple")
                .is_err()
        );
        assert!(!destination.account_base.exists());
        assert!(!fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .any(|entry| entry
                .file_name()
                .to_string_lossy()
                .starts_with(".notrace-import-")));
    }

    #[test]
    fn workspace_archive_paths_reject_traversal_and_absolute_components() {
        assert!(validate_workspace_archive_path("alpha/Default/Cookies").is_ok());
        assert!(validate_workspace_archive_path("alpha").is_err());
        assert!(validate_workspace_archive_path("../escape").is_err());
        assert!(validate_workspace_archive_path("alpha/../../escape").is_err());
        assert!(validate_workspace_archive_path("/absolute/path").is_err());
        assert!(validate_workspace_archive_path("alpha//payload").is_err());
        assert!(should_skip_archive_path(Path::new("Default/Cache/data")));
        assert!(should_skip_archive_path(Path::new(
            ".cloak-companion/manifest.json"
        )));
        assert!(!should_skip_archive_path(Path::new(
            "Default/Service Worker/CacheStorage/index"
        )));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn close_account_browser_and_rename_closes_only_target_and_validates_first() {
        struct ChildGuard(std::process::Child);
        impl Drop for ChildGuard {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }

        let dir = tempfile::tempdir().unwrap();
        let binary = dir
            .path()
            .join("browser/chromium-test/Chromium.app/Contents/MacOS/Chromium");
        fs::create_dir_all(binary.parent().unwrap()).unwrap();
        let source = dir.path().join("fixture.c");
        fs::write(
            &source,
            "#include <unistd.h>\nint main(void) { for (;;) pause(); }\n",
        )
        .unwrap();
        let compiler = std::env::var_os("CC").unwrap_or_else(|| "cc".into());
        assert!(Command::new(compiler)
            .arg(&source)
            .arg("-o")
            .arg(&binary)
            .status()
            .unwrap()
            .success());

        let config = CloakConfig {
            repo_root: dir.path().into(),
            account_base: dir.path().join("accounts"),
            extension_source: dir.path().join("extension"),
            cloakbrowser_root: dir.path().join("browser"),
        };
        let alpha = create_account(&config, "alpha").unwrap();
        let beta = create_account(&config, "beta").unwrap();

        let mut alpha_proc = ChildGuard(
            Command::new(&binary)
                .arg(format!("--user-data-dir={}", alpha.profile_path.display()))
                .spawn()
                .unwrap(),
        );
        let mut beta_proc = ChildGuard(
            Command::new(&binary)
                .arg(format!("--user-data-dir={}", beta.profile_path.display()))
                .spawn()
                .unwrap(),
        );
        thread::sleep(Duration::from_millis(120));

        // Normal rename refuses while the browser is running.
        assert!(matches!(
            rename_account(&config, "alpha", "alpha-renamed"),
            Err(CloakError::AccountRunning(_))
        ));

        // Invalid or duplicate targets must fail BEFORE closing the running browser.
        assert!(matches!(
            close_account_browser_and_rename(&config, "alpha", "beta"),
            Err(CloakError::AccountExists(_))
        ));
        assert!(matches!(
            close_account_browser_and_rename(&config, "alpha", "bad/name"),
            Err(CloakError::InvalidAccountName)
        ));
        assert!(matches!(
            close_account_browser_and_rename(&config, "alpha", "alpha"),
            Err(CloakError::AccountExists(_))
        ));
        assert!(alpha_proc.0.try_wait().unwrap().is_none());
        assert!(beta_proc.0.try_wait().unwrap().is_none());

        // Valid target closes only alpha's process and renames alpha while leaving beta running.
        let renamed = close_account_browser_and_rename(&config, "alpha", "alpha-renamed").unwrap();
        alpha_proc.0.wait().unwrap();
        assert_eq!(renamed.name, "alpha-renamed");
        assert_eq!(renamed.profile_id, alpha.profile_id);
        assert_eq!(renamed.seed, alpha.seed);
        assert!(!config.profile_dir("alpha").exists());
        assert!(config.profile_dir("alpha-renamed").exists());
        assert!(beta_proc.0.try_wait().unwrap().is_none());
        assert!(account_is_running(&config, "beta").unwrap());
        assert!(!account_is_running(&config, "alpha-renamed").unwrap());
    }
}
