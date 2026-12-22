//! Per-profile ChatGPT OAuth, using the official Codex app-server over stdio.
//! Tokens stay in a private NoTrace directory. Only expiry/status metadata crosses
//! the UI boundary; browser cookies and other applications' credentials are never imported.

use crate::broker::{claim_subscription_active_start, claim_subscription_active_until};
use crate::{read_account, CloakConfig, CloakError, LaunchOptions, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashSet, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};
use url::Url;
use zeroize::Zeroizing;

const RPC_TIMEOUT: Duration = Duration::from_secs(45);
const LOGIN_TIMEOUT: Duration = Duration::from_secs(10 * 60);
// The OAuth success page can appear before the app-server has delivered the
// completed event and persisted the new credentials. Keep consuming the RPC
// stream for a short period after the browser closes so a successful callback
// is not mistaken for a failed authorization.
const BROWSER_CALLBACK_GRACE: Duration = Duration::from_secs(8);
const CHECK_INTERVAL: u64 = 24 * 60 * 60;
const REFRESH_LEAD_TIME: u64 = 36 * 60 * 60;
const MAX_AUTH_BYTES: u64 = 128 * 1024;
const ROOT_NAME: &str = ".notrace-oauth";
const STATE_FILE: &str = "notrace-state.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AuthState {
    Missing,
    Connected,
    Expiring,
    Expired,
    ReauthRequired,
    RefreshFailed,
}

/// The application that is allowed to rotate this OAuth credential chain.
///
/// A ChatGPT email address is not a credential identity: Cockpit, Codex, CPA,
/// and NoTrace may each have separate grants for the same email. When a grant
/// is deliberately handed to another application, NoTrace records that owner
/// and stops rotating the chain locally. This prevents accidental
/// `refresh_token_reused` errors without pretending that the applications share
/// a stable external API.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum AuthAuthority {
    #[default]
    NoTrace,
    Codex,
    Cpa,
    Cockpit,
    Broker,
}

impl AuthAuthority {
    pub fn label(self) -> &'static str {
        match self {
            Self::NoTrace => "NoTrace",
            Self::Codex => "官方 Codex",
            Self::Cpa => "CPA",
            Self::Cockpit => "Cockpit",
            Self::Broker => "NoTrace Broker",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthStatus {
    pub account: String,
    pub state: AuthState,
    pub email: Option<String>,
    pub plan_type: Option<String>,
    #[serde(default)]
    pub subscription_active_start: Option<String>,
    #[serde(default)]
    pub subscription_active_until: Option<String>,
    pub expires_at: Option<u64>,
    pub last_refresh_at: Option<u64>,
    pub auto_refresh: bool,
    pub authority: AuthAuthority,
    pub next_retry_at: Option<u64>,
    pub message: Option<String>,
    /// Only present in the result of an interactive login that changed (or
    /// tried to change) the environment's display name; not an identity key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authorization_name_update: Option<AuthorizationNameUpdate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AuthorizationNameUpdate {
    Updated {
        profile_id: String,
        authorized_name: Option<String>,
    },
    Conflict,
    NotSaved,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct AuthRefreshSummary {
    pub attempted: u32,
    pub refreshed: u32,
    pub skipped: u32,
    pub failed: u32,
    pub next_check_in_seconds: u64,
}

// Only these controlled messages may be persisted or shown. An app-server error
// can include a response body or authorization URL: never forward its raw text.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Failure {
    Busy,
    LoginBusy,
    CallbackInUse,
    SeatInUse,
    SeatStale,
    LicenseInvalid,
    LicenseNetwork,
    Cancelled,
    Timeout,
    Service,
    Credentials,
    Reauth,
    Identity,
    Unchanged,
    Recovery,
    Browser,
    BrowserClosed,
}
impl Failure {
    fn message(self) -> &'static str {
        match self {
            Self::Busy => "该账号正在授权或刷新，请等待当前操作完成",
            Self::LoginBusy => "另一个账号正在浏览器授权；请先完成或取消该授权，再授权此账号",
            Self::CallbackInUse => {
                "授权回调端口被其他程序占用；请先结束 Codex 或 Cockpit 中未完成的登录，再重试"
            }
            Self::SeatInUse => {
                "浏览器上游席位已占满。请关闭不用的 NoTrace 窗口；若已关闭，请等待上游释放席位后重试"
            }
            Self::SeatStale => "浏览器已关闭，但上游席位尚未释放；已等待 30 秒，请稍后重试",
            Self::LicenseInvalid => "浏览器上游许可证无效、过期或缺失，请检查 CloakBrowser 许可证",
            Self::LicenseNetwork => "无法连接浏览器上游许可证服务，请检查网络后重试",
            Self::Cancelled => "授权已取消，原有凭证保持不变",
            Self::Timeout => "官方授权服务响应超时，可稍后重试",
            Self::Service => "官方授权服务暂不可用，请检查网络或 Codex CLI",
            Self::Credentials => "授权文件缺失或格式无效，需要重新连接账号",
            Self::Reauth => "授权已过期、撤销或被其他程序轮换，请重新连接账号",
            Self::Identity => "授权账号与所选账号不匹配，原有凭证保持不变",
            Self::Unchanged => "尚未确认新凭证已写回，未报告刷新成功",
            Self::Recovery => "上次刷新尚未完成保存，已保留恢复副本；请点立即刷新恢复或重新连接",
            Self::Browser => "授权页尚未打开：所选账号的浏览器启动未成功，请查看启动提示后重试",
            Self::BrowserClosed => {
                "授权浏览器已关闭，等待凭证写回超时；原有凭证保持不变，可重新授权"
            }
        }
    }
    fn terminal(self) -> bool {
        matches!(
            self,
            Self::Reauth | Self::Credentials | Self::Identity | Self::Recovery
        )
    }
}
impl From<Failure> for CloakError {
    fn from(value: Failure) -> Self {
        Self::Auth(value.message().to_string())
    }
}
type AuthResult<T> = std::result::Result<T, Failure>;

#[derive(Default, Serialize, Deserialize)]
struct AuthPolicy {
    #[serde(default)]
    authority: AuthAuthority,
    enabled: bool,
    last_refresh_at: Option<u64>,
    next_retry_at: Option<u64>,
    failures: u32,
    error: Option<Failure>,
}

// Raw token contents are never Debug/Serialize and never leave this module.
struct Credentials {
    body: Zeroizing<String>,
    digest: String,
    expires_at: u64,
    email: Option<String>,
    plan_type: Option<String>,
    subscription_active_start: Option<String>,
    subscription_active_until: Option<String>,
    account_id: Option<String>,
}
impl Credentials {
    fn check_identity(&self, account_id: Option<&str>, email: Option<&str>) -> AuthResult<()> {
        ensure_identity(
            account_id,
            email,
            self.account_id.as_deref(),
            self.email.as_deref(),
        )
    }

    fn read(home: &Path) -> AuthResult<Option<Self>> {
        let path = home.join("auth.json");
        reject_symlink(&path).map_err(|_| Failure::Credentials)?;
        let file = match File::open(&path) {
            Ok(file) => file,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(Failure::Credentials),
        };
        let mut body = Zeroizing::new(String::new());
        file.take(MAX_AUTH_BYTES + 1)
            .read_to_string(&mut body)
            .map_err(|_| Failure::Credentials)?;
        if body.len() as u64 > MAX_AUTH_BYTES {
            return Err(Failure::Credentials);
        }
        let root: Value = serde_json::from_str(&body).map_err(|_| Failure::Credentials)?;
        if root
            .get("OPENAI_API_KEY")
            .and_then(Value::as_str)
            .is_some_and(|key| !key.is_empty())
        {
            return Err(Failure::Credentials);
        }
        let access = root
            .pointer("/tokens/access_token")
            .and_then(Value::as_str)
            .ok_or(Failure::Credentials)?;
        let refresh = root
            .pointer("/tokens/refresh_token")
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
            .ok_or(Failure::Credentials)?;
        let claims = jwt_claims(access)?;
        let expires_at = claims
            .get("exp")
            .and_then(Value::as_u64)
            .filter(|v| *v > 0)
            .ok_or(Failure::Credentials)?;
        let identity = root
            .pointer("/tokens/id_token")
            .and_then(Value::as_str)
            .and_then(|v| jwt_claims(v).ok())
            .unwrap_or(Value::Null);
        // Match Broker's identity metadata: the ID token is the primary
        // identity claim; the access token is a fallback.
        let email =
            crate::broker::claim_email(&identity).or_else(|| crate::broker::claim_email(&claims));
        let plan_type = claims
            .pointer("/https:~1~1api.openai.com~1auth/chatgpt_plan_type")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let subscription_active_until = claim_subscription_active_until(&claims)
            .or_else(|| claim_subscription_active_until(&identity))
            .or_else(|| claim_subscription_active_until(&root));
        let subscription_active_start = claim_subscription_active_start(&claims)
            .or_else(|| claim_subscription_active_start(&identity))
            .or_else(|| claim_subscription_active_start(&root));
        let account_id = crate::broker::claim_account(&claims)
            .or_else(|| crate::broker::claim_account(&identity))
            .or_else(|| {
                root.pointer("/tokens/account_id")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned)
            });
        let mut hash = Sha256::new();
        hash.update(access.as_bytes());
        hash.update([0]);
        hash.update(refresh.as_bytes());
        let digest = format!("{:x}", hash.finalize());
        Ok(Some(Self {
            body,
            digest,
            expires_at,
            email,
            plan_type,
            subscription_active_start,
            subscription_active_until,
            account_id,
        }))
    }
}

// Decoding is only for scheduling and identity comparison after official login;
// it does not replace token validation by OpenAI.
fn jwt_claims(token: &str) -> AuthResult<Value> {
    let parts: Vec<_> = token.split('.').collect();
    if parts.len() != 3 {
        return Err(Failure::Credentials);
    }
    let payload = URL_SAFE_NO_PAD
        .decode(parts[1].trim_end_matches('='))
        .map_err(|_| Failure::Credentials)?;
    serde_json::from_slice(&payload).map_err(|_| Failure::Credentials)
}
fn now() -> u64 {
    crate::current_epoch_secs()
}
fn due_at(expiry: u64) -> u64 {
    expiry.saturating_sub(REFRESH_LEAD_TIME)
}

fn reject_symlink(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => Err(Failure::Credentials.into()),
        Ok(_) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err.into()),
    }
}
fn auth_home(config: &CloakConfig, name: &str, create: bool) -> Result<PathBuf> {
    auth_profile_and_home(config, name, create).map(|(_, home)| home)
}

fn auth_profile_and_home(
    config: &CloakConfig,
    name: &str,
    create: bool,
) -> Result<(crate::Account, PathBuf)> {
    reject_symlink(&config.account_base)?;
    reject_symlink(&config.profile_dir(name))?;
    let account = read_account(config, name)?;
    let home = auth_home_for_profile(config, &account, create)?;
    Ok((account, home))
}
fn auth_home_for_profile(
    config: &CloakConfig,
    account: &crate::Account,
    create: bool,
) -> Result<PathBuf> {
    if !account
        .profile_id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(Failure::Credentials.into());
    }
    // Stable profile ID preserves the binding across account renames. Hidden
    // storage is intentionally excluded from portable browser-profile archives.
    let root = config
        .account_base
        .parent()
        .unwrap_or(&config.account_base)
        .join(ROOT_NAME);
    let home = root.join(&account.profile_id);
    for path in [&root, &home] {
        reject_symlink(path)?;
        if create {
            fs::create_dir_all(path)?;
            crate::secure_dir(path)?;
        }
    }
    for file in [
        "auth.json",
        STATE_FILE,
        ".operation.lock",
        ".pending-refresh",
        ".pending-login",
    ] {
        reject_symlink(&home.join(file))?;
    }
    Ok(home)
}
fn lock(path: &Path) -> Result<File> {
    reject_symlink(path)?;
    let mut options = OpenOptions::new();
    options.create(true).truncate(false).read(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options.open(path)?;
    fs4::FileExt::try_lock(&file).map_err(|_| Failure::Busy)?;
    Ok(file)
}
fn policy(home: &Path) -> Result<AuthPolicy> {
    let path = home.join(STATE_FILE);
    reject_symlink(&path)?;
    if !path.exists() {
        return Ok(AuthPolicy::default());
    }
    let file = File::open(path)?;
    serde_json::from_reader(file.take(16 * 1024)).map_err(|_| Failure::Credentials.into())
}
fn save_policy(home: &Path, value: &AuthPolicy) -> Result<()> {
    crate::write_secret_atomic(&home.join(STATE_FILE), &serde_json::to_string(value)?)
}
fn failed_policy(home: &Path, failure: Failure) -> Result<()> {
    if matches!(failure, Failure::Busy | Failure::Cancelled) {
        return Ok(());
    }
    let mut p = policy(home)?;
    p.failures = p.failures.saturating_add(1);
    p.error = Some(failure);
    p.next_retry_at = if failure.terminal() {
        None
    } else {
        Some(
            now()
                + match p.failures {
                    1 => 15 * 60,
                    2 => 60 * 60,
                    _ => 6 * 60 * 60,
                },
        )
    };
    save_policy(home, &p)
}
fn successful_policy(home: &Path, enable: bool) -> Result<()> {
    let mut p = policy(home)?;
    if enable {
        p.enabled = true;
    }
    p.last_refresh_at = Some(now());
    p.error = None;
    p.failures = 0;
    p.next_retry_at = None;
    save_policy(home, &p)
}

pub fn auth_status(config: &CloakConfig, name: &str) -> Result<AuthStatus> {
    let home = auth_home(config, name, false)?;
    status_at(&home, name)
}
fn status_at(home: &Path, name: &str) -> Result<AuthStatus> {
    let p = policy(home)?;
    let creds = Credentials::read(home);
    let (mut state, data) = match creds {
        Ok(None) => (AuthState::Missing, None),
        Ok(Some(c)) => {
            let state = if c.expires_at <= now() {
                AuthState::Expired
            } else if due_at(c.expires_at) <= now() {
                AuthState::Expiring
            } else {
                AuthState::Connected
            };
            (state, Some(c))
        }
        Err(_) => (AuthState::ReauthRequired, None),
    };
    if let Some(error) = p.error {
        state = if error.terminal() {
            AuthState::ReauthRequired
        } else {
            AuthState::RefreshFailed
        };
    }
    let message = p
        .error
        .map(|v| v.message().to_string())
        .or_else(|| {
            (p.authority != AuthAuthority::NoTrace).then(|| {
                format!(
                    "{} 负责刷新这条授权链；NoTrace 不会自动轮换它",
                    p.authority.label()
                )
            })
        })
        .or_else(|| match state {
            AuthState::Missing => {
                Some("连接一次后，NoTrace 会按到期时间自动续期此授权".to_string())
            }
            AuthState::ReauthRequired => Some(Failure::Credentials.message().to_string()),
            _ => None,
        });
    Ok(AuthStatus {
        account: name.to_string(),
        state,
        email: data.as_ref().and_then(|c| c.email.clone()),
        plan_type: data.as_ref().and_then(|c| c.plan_type.clone()),
        subscription_active_start: data
            .as_ref()
            .and_then(|c| c.subscription_active_start.clone()),
        subscription_active_until: data
            .as_ref()
            .and_then(|c| c.subscription_active_until.clone()),
        expires_at: data.as_ref().map(|c| c.expires_at),
        last_refresh_at: p.last_refresh_at,
        auto_refresh: p.enabled,
        authority: p.authority,
        next_retry_at: p.next_retry_at,
        message,
        authorization_name_update: None,
    })
}
pub fn set_auth_auto_refresh(
    config: &CloakConfig,
    name: &str,
    enabled: bool,
) -> Result<AuthStatus> {
    let home = auth_home(config, name, false)?;
    if !home.exists() {
        return status_at(&home, name);
    }
    let _lock = lock(&home.join(".operation.lock"))?;
    let mut p = policy(&home)?;
    if enabled && p.authority != AuthAuthority::NoTrace {
        return Err(CloakError::Auth(format!(
            "{} 已登记为这条授权链的刷新权威，请先切回 NoTrace",
            p.authority.label()
        )));
    }
    p.enabled = enabled;
    save_policy(&home, &p)?;
    status_at(&home, name)
}

/// Explicitly assign the refresh authority for an already-authorized grant.
/// Assigning an external authority disables both scheduled and manual NoTrace
/// refreshes. Switching back is an explicit takeover: callers must stop the
/// external application's refresh first.
pub fn set_auth_authority(
    config: &CloakConfig,
    name: &str,
    authority: AuthAuthority,
) -> Result<AuthStatus> {
    let home = auth_home(config, name, false)?;
    if !home.exists() {
        return status_at(&home, name);
    }
    let _lock = lock(&home.join(".operation.lock"))?;
    if Credentials::read(&home)
        .map_err(|_| CloakError::Auth("授权文件无效，需要先重新连接账号".to_string()))?
        .is_none()
    {
        return Err(CloakError::Auth(
            "账号尚未连接 OAuth，不能登记刷新权威".to_string(),
        ));
    }
    let mut p = policy(&home)?;
    if p.authority == AuthAuthority::Broker && authority != AuthAuthority::Broker {
        return Err(CloakError::Auth(
            "此授权链已交给 Broker，不能恢复本机旧刷新凭据；请重新连接获得新授权".to_string(),
        ));
    }
    p.authority = authority;
    p.enabled = authority == AuthAuthority::NoTrace;
    p.next_retry_at = None;
    p.error = None;
    p.failures = 0;
    save_policy(&home, &p)?;
    status_at(&home, name)
}

/// Hold the local operation lock throughout a file import, freezing refresh
/// before its first write request. An uncertain reply leaves refresh frozen;
/// retrying the same file is idempotent at Broker. No imported token is cached.
pub(crate) fn with_imported_broker_handoff<T>(
    config: &CloakConfig,
    name: &str,
    send: impl FnOnce() -> Result<T>,
) -> Result<T> {
    let home = auth_home(config, name, true)?;
    let _lock = lock(&home.join(".operation.lock"))?;
    let mut p = policy(&home)?;
    if !matches!(p.authority, AuthAuthority::NoTrace | AuthAuthority::Broker) {
        return Err(CloakError::Auth(
            "授权链由其他应用持有，不能直接导入 Broker".to_string(),
        ));
    }
    p.authority = AuthAuthority::Broker;
    p.enabled = false;
    save_policy(&home, &p)?;
    let result = send()?;
    p.next_retry_at = None;
    p.error = None;
    p.failures = 0;
    save_policy(&home, &p)?;
    Ok(result)
}

/// Remove the private OAuth grant when an account is permanently purged.
/// Soft-deleting an account intentionally leaves this directory untouched so
/// recycle-bin accounts remain refreshable.
pub fn remove_account_auth(config: &CloakConfig, name: &str) -> Result<()> {
    let home = auth_home(config, name, false)?;
    let profile_id = read_account(config, name)?.profile_id;
    let root = home
        .parent()
        .ok_or_else(|| CloakError::Auth("授权目录层级无效".to_string()))?;
    reject_symlink(root)?;
    if home.exists() {
        fs::remove_dir_all(&home)?;
    }
    let recovery = root.join(".recovery");
    reject_symlink(&recovery)?;
    if recovery.is_dir() {
        for entry in fs::read_dir(&recovery)? {
            let path = entry?.path();
            let entry_name = path
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or_default();
            if entry_name.starts_with(&format!("{profile_id}-")) {
                reject_symlink(&path)?;
                fs::remove_dir_all(path)?;
            }
        }
        crate::sync_directory(&recovery)?;
    }
    if root.is_dir() {
        crate::sync_directory(root)?;
    }
    Ok(())
}

/// Detach the current OAuth identity while preserving the browser profile.
/// The encrypted local grant and its policy move into a private recovery
/// directory so a cancelled identity switch does not destroy the old grant.
pub fn reset_account_auth(config: &CloakConfig, name: &str) -> Result<AuthStatus> {
    reset_account_auth_with(config, name, |_| Ok(())).map(|(status, ())| status)
}

/// Acquire the same locks as interactive login before the caller may detach
/// the Broker grant. A busy local login/refresh must not archive anything.
pub(crate) fn reset_account_auth_with<T>(
    config: &CloakConfig,
    name: &str,
    before_detach: impl FnOnce(&crate::Account) -> Result<T>,
) -> Result<(AuthStatus, T)> {
    let (profile, initial_home) = auth_profile_and_home(config, name, false)?;
    let root = initial_home
        .parent()
        .ok_or_else(|| CloakError::Auth("授权目录层级无效".into()))?;
    reject_symlink(root)?;
    if !root.exists() {
        fs::create_dir_all(root)?;
        crate::secure_dir(root)?;
    }
    let _login_lock = lock(&root.join(".login.lock"))?;
    let home = auth_home_for_profile(config, &profile, false)?;
    let _operation_lock = home
        .exists()
        .then(|| lock(&home.join(".operation.lock")))
        .transpose()?;
    let recovery = root.join(".recovery");
    reject_symlink(&recovery)?;
    fs::create_dir_all(&recovery)?;
    crate::secure_dir(&recovery)?;
    let profile_id = &profile.profile_id;
    let mut destination = recovery.join(format!("{}-{}", profile_id, now()));
    let mut suffix = 0u32;
    while destination.exists() {
        suffix = suffix.saturating_add(1);
        destination = recovery.join(format!("{}-{}-{}", profile_id, now(), suffix));
    }
    let metadata_guard = crate::profile_metadata::metadata_lock(config)?;
    if crate::profile_metadata::require_profile_owner(&profile.profile_path)?.profile_id
        != profile.profile_id
    {
        return Err(CloakError::Auth("环境已变化，未清理授权".into()));
    }
    let result = before_detach(&profile)?;
    if home.exists() {
        fs::rename(&home, &destination)?;
        crate::sync_directory(root)?;
        crate::sync_directory(&recovery)?;
    }
    let fresh_home = auth_home_for_profile(config, &profile, true)?;
    save_policy(&fresh_home, &AuthPolicy::default())?;
    drop(metadata_guard);
    Ok((status_at(&fresh_home, name)?, result))
}

fn ensure_identity(
    old_id: Option<&str>,
    old_email: Option<&str>,
    new_id: Option<&str>,
    new_email: Option<&str>,
) -> AuthResult<()> {
    // account_id is the stable provider identity. An email can change while
    // the underlying ChatGPT account remains the same, so only fall back to
    // email when one side does not expose an account ID.
    if let (Some(old_id), Some(new_id)) = (old_id, new_id) {
        if old_id != new_id {
            return Err(Failure::Identity);
        }
        return Ok(());
    }

    if let Some(expected) = old_email {
        if !new_email.is_some_and(|v| v.eq_ignore_ascii_case(expected)) {
            return Err(Failure::Identity);
        }
    }
    if old_id.is_some() && new_id.is_none() {
        return Err(Failure::Identity);
    }
    Ok(())
}
fn promote(home: &Path, candidate: &Credentials) -> Result<()> {
    // The pending directory remains intact until the canonical file is durable.
    // Never roll back to an old refresh token after the server has rotated it.
    crate::write_secret_atomic(&home.join("auth.json"), &candidate.body)
}

fn read_pending_credentials_with_grace(path: &Path) -> AuthResult<Credentials> {
    let deadline = Instant::now() + BROWSER_CALLBACK_GRACE;
    loop {
        match Credentials::read(path) {
            Ok(Some(credentials)) => return Ok(credentials),
            Ok(None) | Err(Failure::Credentials) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(100));
            }
            Ok(None) | Err(Failure::Credentials) => return Err(Failure::Credentials),
            Err(failure) => return Err(failure),
        }
    }
}
fn prepare_pending(home: &Path, kind: &str, previous: Option<&Credentials>) -> Result<PathBuf> {
    let pending = home.join(kind);
    reject_symlink(&pending)?;
    if pending.exists() {
        cleanup_pending(&pending)?;
    }
    fs::create_dir(&pending)?;
    crate::secure_dir(&pending)?;
    if let Some(previous) = previous {
        crate::write_secret_atomic(&pending.join("auth.json"), &previous.body)?;
    }
    Ok(pending)
}
fn cleanup_pending(path: &Path) -> Result<()> {
    if !path.exists() {
        return Ok(());
    }
    let mut last_error = None;
    for attempt in 0..10 {
        match fs::remove_dir_all(path) {
            Ok(()) => return Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) if is_directory_not_empty(&error) => {
                last_error = Some(error);
                if attempt < 9 {
                    std::thread::sleep(Duration::from_millis(100));
                } else {
                    break;
                }
            }
            Err(error) => return Err(error.into()),
        }
    }
    if let (Some(home), Some(kind)) = (path.parent(), path.file_name().and_then(|v| v.to_str())) {
        return quarantine_pending(home, path, kind).map_err(|quarantine_error| {
            CloakError::Auth(format!(
                "授权临时目录清理失败：{}；恢复隔离也失败：{quarantine_error}",
                last_error
                    .as_ref()
                    .map(ToString::to_string)
                    .unwrap_or_else(|| "未知错误".to_string())
            ))
        });
    }
    Err(last_error
        .unwrap_or_else(|| std::io::Error::other("pending authorization cleanup failed"))
        .into())
}

fn is_directory_not_empty(error: &std::io::Error) -> bool {
    // macOS ENOTEMPTY is 66; Linux uses 39. The pending directory can still
    // receive Codex runtime files for a short period after OAuth completes.
    matches!(error.raw_os_error(), Some(66) | Some(39))
}

fn quarantine_pending(home: &Path, pending: &Path, kind: &str) -> Result<()> {
    if !pending.exists() {
        return Ok(());
    }
    let root = home
        .parent()
        .ok_or_else(|| CloakError::Auth("授权目录层级无效".into()))?;
    let recovery = root.join(".recovery");
    reject_symlink(&recovery)?;
    fs::create_dir_all(&recovery)?;
    crate::secure_dir(&recovery)?;
    let profile_id = home
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| CloakError::Auth("授权目录名称无效".into()))?;
    let mut destination = recovery.join(format!("{profile_id}-pending-{kind}-{}", now()));
    let mut suffix = 0u32;
    while destination.exists() {
        suffix = suffix.saturating_add(1);
        destination = recovery.join(format!("{profile_id}-pending-{kind}-{}-{suffix}", now()));
    }
    fs::rename(pending, &destination)?;
    crate::secure_dir_recursive(&destination)?;
    crate::sync_directory(&recovery)?;
    crate::sync_directory(root)?;
    Ok(())
}

/// Read the complete local grant for a one-time, authenticated Broker import.
/// Callers must send it directly to the configured Broker and must never print
/// or persist the returned body outside the protected transport.
pub(crate) fn with_broker_handoff(
    config: &CloakConfig,
    name: &str,
    expected_profile_id: Option<&str>,
    send: impl FnOnce(&str, &str) -> Result<crate::BrokerMetadata>,
) -> Result<crate::BrokerMetadata> {
    let (profile, home) = auth_profile_and_home(config, name, false)?;
    if expected_profile_id.is_some_and(|expected| expected != profile.profile_id) {
        return Err(CloakError::Auth("环境已变化，未交接授权".into()));
    }
    let _guard = lock(&home.join(".operation.lock"))?;
    let credentials = Credentials::read(&home)
        .map_err(|_| CloakError::Auth("授权文件无效，需要重新连接账号".to_string()))?
        .ok_or_else(|| CloakError::Auth("账号尚未连接 OAuth".to_string()))?;
    let mut p = policy(&home)?;
    if !matches!(p.authority, AuthAuthority::NoTrace | AuthAuthority::Broker) {
        return Err(CloakError::Auth(
            "授权链由其他应用持有，不能交给 Broker".to_string(),
        ));
    }
    // Freeze before sending. On an ambiguous HTTP failure ownership remains
    // frozen; retrying the same handoff is idempotent at the Broker.
    p.authority = AuthAuthority::Broker;
    p.enabled = false;
    save_policy(&home, &p)?;
    let metadata = send(&profile.profile_id, &credentials.body)?;
    if metadata.key != profile.profile_id
        || ensure_identity(
            credentials.account_id.as_deref(),
            credentials.email.as_deref(),
            Some(&metadata.account_id),
            Some(&metadata.email),
        )
        .is_err()
    {
        return Err(CloakError::Auth(
            "Broker 未确认对应账号的授权，请重新读取状态".into(),
        ));
    }
    Ok(metadata)
}

pub fn refresh_account_auth(config: &CloakConfig, name: &str) -> Result<AuthStatus> {
    refresh_with(config, name, &resolve_codex_binary()?)
}
fn refresh_with(config: &CloakConfig, name: &str, binary: &Path) -> Result<AuthStatus> {
    let home = auth_home(config, name, false)?;
    if !home.exists() {
        return status_at(&home, name);
    }
    let _lock = lock(&home.join(".operation.lock"))?;
    let authority = policy(&home)?.authority;
    if authority != AuthAuthority::NoTrace {
        return Err(CloakError::Auth(format!(
            "{} 负责刷新这条授权链，NoTrace 不会并发轮换",
            authority.label()
        )));
    }
    let previous = match Credentials::read(&home) {
        Ok(Some(c)) => c,
        Ok(None) => return status_at(&home, name),
        Err(e) => {
            failed_policy(&home, e)?;
            return status_at(&home, name);
        }
    };
    let pending = home.join(".pending-refresh");
    if pending.exists() {
        // Recover a completed rotation interrupted before the canonical save.
        if let Ok(Some(candidate)) = Credentials::read(&pending) {
            if candidate.digest != previous.digest
                && candidate.expires_at > now()
                && candidate
                    .check_identity(previous.account_id.as_deref(), previous.email.as_deref())
                    .is_ok()
            {
                promote(&home, &candidate)?;
                successful_policy(&home, false)?;
                cleanup_pending(&pending)?;
                return status_at(&home, name);
            }
            if candidate.digest == previous.digest {
                cleanup_pending(&pending)?;
            } else {
                failed_policy(&home, Failure::Recovery)?;
                return status_at(&home, name);
            }
        } else {
            failed_policy(&home, Failure::Recovery)?;
            return status_at(&home, name);
        }
    }
    if policy(&home)?.error.is_some_and(|e| e.terminal()) {
        return status_at(&home, name);
    }
    let pending = prepare_pending(&home, ".pending-refresh", Some(&previous))?;
    let cancel = AtomicBool::new(false);
    let operation = (|| {
        let mut rpc = RpcSession::start(binary, &pending, proxy(config, name)?, &cancel)?;
        let response = rpc.request(
            2,
            "account/read",
            json!({"refreshToken": true}),
            RPC_TIMEOUT,
            &cancel,
        )?;
        if response.pointer("/account/type").and_then(Value::as_str) != Some("chatgpt") {
            return Err(Failure::Reauth);
        }
        Ok(())
    })();
    let candidate = Credentials::read(&pending);
    // Save rotated credentials even when a subsequent account-info request fails.
    // This is the recovery path; returning to the previous token would lose the rotation.
    if let Ok(Some(candidate)) = candidate.as_ref() {
        if candidate.digest != previous.digest && candidate.expires_at > now().saturating_add(60) {
            if let Err(e) =
                candidate.check_identity(previous.account_id.as_deref(), previous.email.as_deref())
            {
                failed_policy(&home, e)?;
                return status_at(&home, name);
            }
            promote(&home, candidate)?;
            successful_policy(&home, false)?;
            cleanup_pending(&pending)?;
            return status_at(&home, name);
        }
    }
    let failure = operation.err().unwrap_or(Failure::Unchanged);
    if candidate
        .as_ref()
        .ok()
        .and_then(Option::as_ref)
        .is_some_and(|c| c.digest == previous.digest)
    {
        cleanup_pending(&pending)?;
        failed_policy(&home, failure)?;
    } else {
        failed_policy(&home, Failure::Recovery)?;
    }
    status_at(&home, name)
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthLoginProgress {
    Preparing,
    OpeningBrowser,
    WaitingBrowser,
    Confirming,
    SavingCredentials,
}

pub fn login_account_auth(config: &CloakConfig, name: &str) -> Result<AuthStatus> {
    login_account_auth_with_cancellation(config, name, &Arc::new(AtomicBool::new(false)))
}
pub fn login_account_auth_with_cancellation(
    config: &CloakConfig,
    name: &str,
    cancel: &Arc<AtomicBool>,
) -> Result<AuthStatus> {
    login_account_auth_with_progress(
        config,
        name,
        &LaunchOptions::from_env(false),
        cancel,
        |_| {},
    )
}
pub fn login_account_auth_with_progress(
    config: &CloakConfig,
    name: &str,
    browser_options: &LaunchOptions,
    cancel: &Arc<AtomicBool>,
    progress: impl Fn(AuthLoginProgress),
) -> Result<AuthStatus> {
    login_account_auth_for_profile(config, name, None, browser_options, cancel, progress)
}

pub fn login_account_auth_for_profile(
    config: &CloakConfig,
    name: &str,
    expected_profile_id: Option<&str>,
    browser_options: &LaunchOptions,
    cancel: &Arc<AtomicBool>,
    progress: impl Fn(AuthLoginProgress),
) -> Result<AuthStatus> {
    progress(AuthLoginProgress::Preparing);
    login_with_progress(
        config,
        name,
        expected_profile_id,
        &resolve_codex_binary()?,
        cancel,
        |profile, raw| {
            validate_auth_url(raw)?;
            progress(AuthLoginProgress::OpeningBrowser);
            let mut options = browser_options.clone();
            options.preflight = crate::PreflightMode::Off;
            options.cancellation = Some(Arc::clone(cancel));
            let start = Instant::now();
            let plan = crate::build_launch_plan_for_url(config, name, &options, raw)
                .map_err(browser_failure)?;
            if !crate::profile_metadata::require_profile_owner(&plan.profile_path)
                .is_ok_and(|metadata| metadata.profile_id == profile.profile_id)
            {
                return Err(Failure::Identity);
            }
            let launched = crate::launch_plan_reusing_profile_tab(config, plan, &options, start)
                .map_err(browser_failure)?;
            progress(AuthLoginProgress::WaitingBrowser);
            Ok(Some(AuthBrowserMonitor::new(launched)))
        },
        &progress,
    )
}

struct AuthBrowserMonitor {
    pid: u32,
    binary: PathBuf,
    profile: PathBuf,
    started: Instant,
    next_check: Instant,
    seen_window: bool,
    closed_since: Option<Instant>,
}

impl AuthBrowserMonitor {
    fn new(launched: crate::LaunchResult) -> Self {
        let started = Instant::now();
        Self {
            pid: launched.pid,
            binary: launched.browser_binary,
            profile: launched.profile_path,
            started,
            next_check: started,
            seen_window: false,
            closed_since: None,
        }
    }

    fn check(&mut self) -> AuthResult<()> {
        let now = Instant::now();
        if now < self.next_check {
            return Ok(());
        }
        self.next_check = now + Duration::from_millis(500);
        let Ok(state) =
            crate::browser_processes::auth_browser_state(self.pid, &self.binary, &self.profile)
        else {
            // An unavailable OS observation is not proof of a user closure.
            self.closed_since = None;
            return Ok(());
        };
        self.observe(state, now)
    }

    fn observe(
        &mut self,
        state: crate::browser_processes::AuthBrowserState,
        now: Instant,
    ) -> AuthResult<()> {
        let browser_closed = if !state.running {
            true
        } else {
            match state.has_window {
                Some(true) => {
                    self.seen_window = true;
                    false
                }
                Some(false)
                    if self.seen_window
                        || now.duration_since(self.started) >= Duration::from_secs(10) =>
                {
                    true
                }
                _ => false,
            }
        };
        if browser_closed {
            let closed = *self.closed_since.get_or_insert(now);
            if now.duration_since(closed) >= BROWSER_CALLBACK_GRACE {
                return Err(Failure::BrowserClosed);
            }
        } else {
            self.closed_since = None;
        }
        Ok(())
    }
}

fn browser_failure(error: CloakError) -> Failure {
    match error {
        CloakError::LicenseSeatInUse | CloakError::LicenseDenied { code: 76, .. } => {
            Failure::SeatInUse
        }
        CloakError::LicenseSeatStale => Failure::SeatStale,
        CloakError::LicenseDenied { code: 77, .. } => Failure::LicenseInvalid,
        CloakError::LicenseDenied { code: 78, .. } => Failure::LicenseNetwork,
        CloakError::LaunchCancelled => Failure::Cancelled,
        _ => Failure::Browser,
    }
}
#[cfg(test)]
fn login_with(
    config: &CloakConfig,
    name: &str,
    binary: &Path,
    cancel: &AtomicBool,
    open: impl FnOnce(&str) -> AuthResult<Option<AuthBrowserMonitor>>,
) -> Result<AuthStatus> {
    test_login_with_progress(config, name, binary, cancel, open, &|_| {})
}

#[cfg(test)]
fn test_login_with_progress(
    config: &CloakConfig,
    name: &str,
    binary: &Path,
    cancel: &AtomicBool,
    open: impl FnOnce(&str) -> AuthResult<Option<AuthBrowserMonitor>>,
    progress: &impl Fn(AuthLoginProgress),
) -> Result<AuthStatus> {
    login_with_progress(
        config,
        name,
        None,
        binary,
        cancel,
        |_, url| open(url),
        progress,
    )
}

fn login_with_progress(
    config: &CloakConfig,
    name: &str,
    expected_profile_id: Option<&str>,
    binary: &Path,
    cancel: &AtomicBool,
    open: impl FnOnce(&crate::Account, &str) -> AuthResult<Option<AuthBrowserMonitor>>,
    progress: &impl Fn(AuthLoginProgress),
) -> Result<AuthStatus> {
    let (profile, home) = auth_profile_and_home(config, name, false)?;
    if expected_profile_id.is_some_and(|expected| expected != profile.profile_id) {
        return Err(CloakError::Auth("环境已变化，未发起授权".into()));
    }
    let root = home.parent().ok_or(Failure::Credentials)?;
    fs::create_dir_all(root)?;
    crate::secure_dir(root)?;
    let _login_lock = lock(&root.join(".login.lock")).map_err(|error| match error {
        CloakError::Auth(_) => CloakError::from(Failure::LoginBusy),
        other => other,
    })?;
    let home = auth_home_for_profile(config, &profile, true)?;
    let _lock = lock(&home.join(".operation.lock"))?;
    let mut p = policy(&home)?;
    let previous = Credentials::read(&home);
    let pending = home.join(".pending-login");
    if pending.exists() {
        cleanup_pending(&pending)?;
    }
    let pending = prepare_pending(&home, ".pending-login", None)?;
    let result = (|| -> AuthResult<Credentials> {
        let mut rpc = RpcSession::start(binary, &pending, proxy(config, name)?, cancel)?;
        let response = rpc.request(
            2,
            "account/login/start",
            json!({"type":"chatgpt", "useHostedLoginSuccessPage":false}),
            RPC_TIMEOUT,
            cancel,
        )?;
        let url = response
            .get("authUrl")
            .and_then(Value::as_str)
            .ok_or(Failure::Service)?;
        validate_auth_url(url)?;
        let login_id = response
            .get("loginId")
            .and_then(Value::as_str)
            .ok_or(Failure::Service)?;
        let browser = open(&profile, url)?;
        rpc.wait_login(login_id, cancel, LOGIN_TIMEOUT, browser, progress)?;
        // The matching success event has arrived. Browser lifetime and a late
        // cancellation must not discard its credentials while we commit them.
        progress(AuthLoginProgress::SavingCredentials);
        let response = rpc.request(
            3,
            "account/read",
            json!({"refreshToken":false}),
            RPC_TIMEOUT,
            &AtomicBool::new(false),
        )?;
        if response.pointer("/account/type").and_then(Value::as_str) != Some("chatgpt") {
            return Err(Failure::Reauth);
        }
        let candidate = read_pending_credentials_with_grace(&pending)?;
        // Keep the app-server alive until the pending credential file is
        // durable. Some providers emit the success event before their file
        // writer finishes; dropping the child here would kill that write.
        drop(rpc);
        if candidate.expires_at <= now() {
            return Err(Failure::Credentials);
        }
        if let Some(local) = previous.as_ref().ok().and_then(Option::as_ref) {
            candidate.check_identity(local.account_id.as_deref(), local.email.as_deref())?;
        }
        Ok(candidate)
    })();
    // Imported grants may exist solely in Broker. Check the current binding
    // before publishing a new auth file or label, even when the local file is
    // missing. A configured but unreachable Broker is not proof of no binding.
    let mut identity_mismatch = matches!(result, Err(Failure::Identity));
    let verified = (|| -> Result<_> {
        let candidate = result?;
        let remote = crate::broker_client::broker_oauth_binding(config, &profile.profile_id)?;
        let binding_check = if let Some(remote) = &remote {
            candidate.check_identity(Some(&remote.account_id), Some(&remote.email))
        } else if previous.is_err() {
            // Do not treat an unreadable existing grant as first use.
            let label = profile.authorized_name.as_deref().unwrap_or(name);
            if !crate::looks_like_email(label)
                || !candidate
                    .email
                    .as_deref()
                    .is_some_and(|v| v.eq_ignore_ascii_case(label))
            {
                Err(Failure::Identity)
            } else {
                Ok(())
            }
        } else {
            Ok(())
        };
        if let Err(error) = binding_check {
            identity_mismatch = true;
            return Err(error.into());
        }
        let guard = crate::profile_metadata::metadata_lock(config)?;
        if crate::profile_metadata::require_profile_owner(&profile.profile_path)?.profile_id
            != profile.profile_id
        {
            return Err(CloakError::Auth("环境已变化，未保存授权".into()));
        }
        Ok((candidate, guard))
    })();
    match verified {
        Ok((candidate, _profile_guard)) => {
            promote(&home, &candidate)?;
            p.authority = AuthAuthority::NoTrace;
            save_policy(&home, &p)?;
            successful_policy(&home, true)?;
            // A successful new authorization supersedes a recoverable interrupted refresh.
            let stale = home.join(".pending-refresh");
            if stale.exists() {
                cleanup_pending(&stale)?;
            }
            cleanup_pending(&pending)?;
            let mut status = status_at(&home, name)?;
            let label = profile.authorized_name.as_deref().unwrap_or(name);
            if let Some(email) = candidate.email.as_deref().filter(|email| *email != label) {
                // The authorized email is the user-facing environment name,
                // including after a user-defined label. The browser directory
                // remains keyed by the stable local environment name.
                status.authorization_name_update = Some(
                    match crate::sync_authorization_name_locked(config, &profile, email) {
                        Ok(authorized_name) => AuthorizationNameUpdate::Updated {
                            profile_id: profile.profile_id,
                            authorized_name,
                        },
                        Err(CloakError::AccountExists(_)) => AuthorizationNameUpdate::Conflict,
                        Err(_) => AuthorizationNameUpdate::NotSaved,
                    },
                );
            }
            Ok(status)
        }
        Err(error) => {
            cleanup_pending(&pending)?;
            if identity_mismatch {
                // Preserve the actionable mismatch across a panel reload so
                // the user can still reach the explicit identity-switch path.
                failed_policy(&home, Failure::Identity)?;
            }
            Err(error)
        }
    }
}

pub fn refresh_all_account_auth(config: &CloakConfig, accounts: &[String]) -> AuthRefreshSummary {
    let mut summary = AuthRefreshSummary {
        next_check_in_seconds: CHECK_INTERVAL,
        ..Default::default()
    };
    let mut seen = HashSet::new();
    for name in accounts {
        if !seen.insert(name) {
            continue;
        }
        let snapshot = auth_status(config, name);
        let Ok(status) = snapshot else {
            summary.failed += 1;
            continue;
        };
        if status.authority != AuthAuthority::NoTrace
            || !status.auto_refresh
            || matches!(status.state, AuthState::Missing | AuthState::ReauthRequired)
        {
            summary.skipped += 1;
            continue;
        }
        let Some(expiry) = status.expires_at else {
            summary.skipped += 1;
            continue;
        };
        let due = due_at(expiry).max(status.next_retry_at.unwrap_or(0));
        if due > now() {
            summary.next_check_in_seconds = summary
                .next_check_in_seconds
                .min(due.saturating_sub(now()).max(30));
            summary.skipped += 1;
            continue;
        }
        summary.attempted += 1;
        match refresh_account_auth(config, name) {
            Ok(status) if matches!(status.state, AuthState::Connected | AuthState::Expiring) => {
                summary.refreshed += 1
            }
            Ok(status) => {
                summary.failed += 1;
                if let Some(retry) = status.next_retry_at {
                    summary.next_check_in_seconds = summary
                        .next_check_in_seconds
                        .min(retry.saturating_sub(now()).max(30));
                }
            }
            Err(_) => {
                summary.failed += 1;
                summary.next_check_in_seconds = summary.next_check_in_seconds.min(15 * 60);
            }
        }
    }
    summary
}

fn proxy(config: &CloakConfig, name: &str) -> AuthResult<Option<String>> {
    crate::read_first_line(&config.profile_dir(name).join(".cloak-proxy"))
        .map_err(|_| Failure::Service)
}
fn resolve_codex_binary() -> Result<PathBuf> {
    if let Some(path) = std::env::var_os("CLOAK_CODEX_BINARY") {
        let path = PathBuf::from(path);
        if path.is_absolute() && path.is_file() {
            return Ok(path);
        }
        return Err(CloakError::Auth(
            "配置的官方 Codex CLI 路径无效".to_string(),
        ));
    }
    [
        "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
        "/Applications/Codex.app/Contents/Resources/codex",
        "/opt/homebrew/bin/codex",
        "/usr/local/bin/codex",
    ]
    .into_iter()
    .map(PathBuf::from)
    .find(|p| p.is_file())
    .ok_or_else(|| CloakError::Auth("未找到官方 Codex CLI，请先安装 Codex".to_string()))
}
fn classify_error(value: &Value) -> Failure {
    let message = value
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    if message.contains("address already in use") || message.contains("port 1455") {
        return Failure::CallbackInUse;
    }
    if [
        "refresh_token_invalidated",
        "refresh_token_reused",
        "refresh_token_expired",
        "refresh_token_revoked",
        "invalid_grant",
        "sign in again",
    ]
    .iter()
    .any(|v| message.contains(v))
    {
        Failure::Reauth
    } else {
        Failure::Service
    }
}
fn validate_auth_url(raw: &str) -> AuthResult<()> {
    let url = Url::parse(raw).map_err(|_| Failure::Service)?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || !matches!(url.port(), None | Some(443))
        || !matches!(url.host_str(), Some("auth.openai.com" | "chatgpt.com"))
    {
        return Err(Failure::Service);
    }
    Ok(())
}

struct RpcSession {
    child: Child,
    stdin: BufWriter<ChildStdin>,
    messages: Receiver<Value>,
    pending: VecDeque<Value>,
}
impl Drop for RpcSession {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl RpcSession {
    fn start(
        binary: &Path,
        home: &Path,
        proxy: Option<String>,
        cancel: &AtomicBool,
    ) -> AuthResult<Self> {
        let mut command = Command::new(binary);
        command
            .args([
                "app-server",
                "--listen",
                "stdio://",
                "-c",
                "cli_auth_credentials_store=\"file\"",
                "-c",
                "model_provider=\"openai\"",
                "-c",
                "analytics.enabled=false",
            ])
            .env("CODEX_HOME", home)
            .current_dir(home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        for (key, _) in std::env::vars_os() {
            let label = key.to_string_lossy();
            if (label.starts_with("OPENAI_") || label.starts_with("CODEX_"))
                && label != "CODEX_HOME"
                && label != "CODEX_CA_CERTIFICATE"
            {
                command.env_remove(key);
            }
        }
        if let Some(proxy) = proxy {
            for key in [
                "HTTP_PROXY",
                "HTTPS_PROXY",
                "ALL_PROXY",
                "http_proxy",
                "https_proxy",
                "all_proxy",
            ] {
                command.env(key, &proxy);
            }
        }
        command
            .env("NO_PROXY", "localhost,127.0.0.1,::1")
            .env("no_proxy", "localhost,127.0.0.1,::1");
        let mut child = command.spawn().map_err(|_| Failure::Service)?;
        let stdin = child.stdin.take().ok_or(Failure::Service)?;
        let stdout = child.stdout.take().ok_or(Failure::Service)?;
        let (sender, messages) = mpsc::sync_channel(32);
        let mut rpc = Self {
            child,
            stdin: BufWriter::new(stdin),
            messages,
            pending: VecDeque::new(),
        };
        std::thread::Builder::new()
            .name("notrace-auth-reader".into())
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                loop {
                    let mut line = Vec::new();
                    let count = (&mut reader)
                        .take(256 * 1024 + 1)
                        .read_until(b'\n', &mut line);
                    if count.is_err() || line.is_empty() || line.len() > 256 * 1024 {
                        break;
                    }
                    if let Ok(value) = serde_json::from_slice(&line) {
                        if sender.send(value).is_err() {
                            break;
                        }
                    }
                }
            })
            .map_err(|_| Failure::Service)?;
        rpc.request(1, "initialize", json!({"clientInfo":{"name":"notrace_browser","title":"NoTrace Browser","version":env!("CARGO_PKG_VERSION")}}), RPC_TIMEOUT, cancel)?;
        rpc.send(json!({"method":"initialized"}))?;
        Ok(rpc)
    }
    fn send(&mut self, value: Value) -> AuthResult<()> {
        serde_json::to_writer(&mut self.stdin, &value).map_err(|_| Failure::Service)?;
        self.stdin
            .write_all(b"\n")
            .and_then(|_| self.stdin.flush())
            .map_err(|_| Failure::Service)
    }
    fn receive(&self, deadline: Instant, cancel: &AtomicBool) -> AuthResult<Value> {
        self.receive_checked(deadline, cancel, || Ok(()))
    }
    fn receive_checked(
        &self,
        deadline: Instant,
        cancel: &AtomicBool,
        mut check: impl FnMut() -> AuthResult<()>,
    ) -> AuthResult<Value> {
        loop {
            if cancel.load(Ordering::Acquire) {
                return Err(Failure::Cancelled);
            }
            // A queued successful callback wins over a simultaneous browser
            // closure. Manual cancellation still has priority above.
            match self.messages.try_recv() {
                Ok(value) => return Ok(value),
                Err(mpsc::TryRecvError::Disconnected) => return Err(Failure::Service),
                Err(mpsc::TryRecvError::Empty) => {}
            }
            if let Err(error) = check() {
                if cancel.load(Ordering::Acquire) {
                    return Err(Failure::Cancelled);
                }
                // The OS inventory can take time. A callback delivered during
                // that observation still wins over its closure deadline.
                return self.messages.try_recv().map_err(|_| error);
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(Failure::Timeout);
            }
            match self
                .messages
                .recv_timeout(remaining.min(Duration::from_millis(200)))
            {
                Ok(value) => return Ok(value),
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => return Err(Failure::Service),
            }
        }
    }
    fn request(
        &mut self,
        id: u64,
        method: &str,
        params: Value,
        timeout: Duration,
        cancel: &AtomicBool,
    ) -> AuthResult<Value> {
        self.send(json!({"id":id,"method":method,"params":params}))?;
        let deadline = Instant::now() + timeout;
        loop {
            let value = self.receive(deadline, cancel)?;
            if value.get("id").and_then(Value::as_u64) == Some(id) {
                if let Some(error) = value.get("error") {
                    return Err(classify_error(error));
                }
                return value.get("result").cloned().ok_or(Failure::Service);
            }
            if value.get("method").and_then(Value::as_str) == Some("account/login/completed") {
                if self.pending.len() >= 16 {
                    return Err(Failure::Service);
                }
                self.pending.push_back(value);
            }
        }
    }
    fn wait_login(
        &mut self,
        id: &str,
        cancel: &AtomicBool,
        timeout: Duration,
        mut browser: Option<AuthBrowserMonitor>,
        progress: &impl Fn(AuthLoginProgress),
    ) -> AuthResult<()> {
        let deadline = Instant::now() + timeout;
        let mut confirming = false;
        loop {
            if cancel.load(Ordering::Acquire) {
                return Err(Failure::Cancelled);
            }
            let event = match self.pending.pop_front() {
                Some(event) => event,
                None => self.receive_checked(deadline, cancel, || {
                    if let Some(browser) = browser.as_mut() {
                        browser.check()?;
                        let closed = browser.closed_since.is_some();
                        if closed != confirming {
                            confirming = closed;
                            progress(if closed {
                                AuthLoginProgress::Confirming
                            } else {
                                AuthLoginProgress::WaitingBrowser
                            });
                        }
                    }
                    Ok(())
                })?,
            };
            if event.get("method").and_then(Value::as_str) != Some("account/login/completed") {
                continue;
            }
            let params = &event["params"];
            if params.get("loginId").and_then(Value::as_str) != Some(id) {
                continue;
            }
            return if params.get("success").and_then(Value::as_bool) == Some(true) {
                Ok(())
            } else {
                Err(classify_error(&json!({"message":params["error"]})))
            };
        }
    }
}

#[cfg(test)]
#[path = "auth_tests.rs"]
mod tests;
