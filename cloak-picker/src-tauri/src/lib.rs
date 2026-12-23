use cloak_core::{
    account_is_running as core_account_is_running, auth_status as core_auth_status,
    broker_consume_quota_reset as core_broker_consume_quota_reset,
    broker_convert_json as core_broker_convert_json, broker_export_json as core_broker_export_json,
    broker_import_cockpit_access as core_broker_import_cockpit_access,
    broker_import_json as core_broker_import_json, broker_overview as core_broker_overview,
    broker_preview_json as core_broker_preview_json,
    broker_push_account_for_profile as core_broker_push_account,
    broker_quota_snapshot as core_broker_quota_snapshot,
    broker_refresh_account as core_broker_refresh_account,
    broker_reset_identity as core_broker_reset_identity, broker_set_cpa as core_broker_set_cpa,
    build_launch_plan, close_account_browser_and_rename as core_close_account_browser_and_rename,
    create_account_with_group as core_create_account_with_group,
    delete_account as core_delete_account,
    export_workspace_with_picker_state_and_cancellation as core_export_workspace,
    import_workspace_with_cancellation as core_import_workspace, is_keyed_browser_binary,
    launch_account as core_launch_account, launch_chrome_web_store as core_launch_chrome_web_store,
    list_accounts as core_list_accounts, list_trashed_accounts as core_list_trashed_accounts,
    login_account_auth_for_profile as core_login_account_auth,
    permanently_delete_account as core_permanently_delete_account,
    preview_workspace_import_with_cancellation as core_preview_workspace_import,
    refresh_account_auth as core_refresh_account_auth,
    refresh_all_account_auth as core_refresh_all_account_auth,
    rename_account as core_rename_account, save_broker_connection as core_save_broker_connection,
    self_check_report as core_self_check_report, set_account_trashed as core_set_account_trashed,
    set_auth_authority as core_set_auth_authority,
    set_auth_auto_refresh as core_set_auth_auto_refresh, set_group as core_set_group,
    set_mark as core_set_mark, set_note as core_set_note, set_proxy as core_set_proxy,
    set_region as core_set_region, toggle_locale as core_toggle_locale,
    validate_rename_account as core_validate_rename_account, Account, AuthAuthority,
    AuthLoginProgress, AuthRefreshSummary, AuthStatus, BrokerCockpitImportSummary,
    BrokerIdentityResetSummary, BrokerJsonImportPreview, BrokerJsonImportSummary,
    BrokerJsonTransferSummary, BrokerMetadata, BrokerOverview, CloakConfig, CodexQuotaResetResult,
    CodexQuotaSnapshot, ForceCloseResult, LaunchOptions, LaunchPlan, LaunchResult,
    PrivacyConfirmation, SeatUsage, WorkspaceExportSummary, WorkspaceImportMapping,
    WorkspaceImportPreview, WorkspaceImportSummary, WorkspacePickerState,
};
use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;
use tauri::{Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use zeroize::Zeroizing;

mod cockpit_import_window;
mod native_e2e;

fn config() -> Result<CloakConfig, String> {
    CloakConfig::from_env().map_err(|err| err.to_string())
}

const AUTH_REFRESH_START_DELAY: Duration = Duration::from_secs(30);
// This is only a metadata check. An OAuth refresh is requested only when the
// access token is inside the lead window, so a long-lived token is not rotated
// every day.
const AUTH_REFRESH_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Debug)]
struct NativePrivacyConfirmation {
    app: tauri::AppHandle,
    account: String,
}

impl PrivacyConfirmation for NativePrivacyConfirmation {
    fn confirm(&self, failures: &[String]) -> bool {
        let message = format!(
            "账号：{}\n\n当前节点的出口信息未能通过一致性检查，切换节点或检测服务不可用时会出现此提示。继续打开后，出口 IP 与时区可能不一致。\n\n{}\n\n仅本次继续打开，下次启动仍会检查。",
            self.account,
            failures.join("\n")
        );
        let mut dialog = self
            .app
            .dialog()
            .message(message)
            .title("出口与隐私检查未通过")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                "仍要打开".into(),
                "取消".into(),
            ));
        if let Some(window) = self.app.get_webview_window("main") {
            dialog = dialog.parent(&window);
        }
        // Every caller runs in run_blocking; the main UI thread stays free.
        dialog.blocking_show()
    }
}

fn interactive_launch_options(app: tauri::AppHandle, account: &str) -> LaunchOptions {
    let mut options = LaunchOptions::from_env(false);
    options.privacy_confirmation = Some(Arc::new(NativePrivacyConfirmation {
        app,
        account: account.to_string(),
    }));
    options
}

/// Keep each account's managed ChatGPT OAuth session warm without sharing the
/// browser Cookie store or another client's refresh token.  The official
/// app-server owns token rotation; this scheduler only requests a refresh.
fn start_auth_refresh_scheduler() {
    let _ = std::thread::Builder::new()
        .name("notrace-auth-refresh".to_string())
        .spawn(|| {
            std::thread::sleep(AUTH_REFRESH_START_DELAY);
            loop {
                let Ok(config) = CloakConfig::from_env() else {
                    std::thread::sleep(AUTH_REFRESH_INTERVAL);
                    continue;
                };
                let Ok(mut accounts) = core_list_accounts(&config) else {
                    std::thread::sleep(AUTH_REFRESH_INTERVAL);
                    continue;
                };
                if let Ok(trashed) = core_list_trashed_accounts(&config) {
                    accounts.extend(trashed);
                }
                let names = accounts
                    .into_iter()
                    .map(|account| account.name)
                    .collect::<Vec<_>>();
                let summary = core_refresh_all_account_auth(&config, &names);
                std::thread::sleep(Duration::from_secs(
                    summary.next_check_in_seconds.clamp(30, 24 * 60 * 60),
                ));
            }
        });
}

/// Core launch/preflight work uses blocking filesystem, process and HTTP APIs.
/// Keep it off Tauri's main/UI thread so a slow proxy or GeoIP provider cannot
/// make the picker appear frozen.
async fn run_blocking<T, F>(operation: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(operation)
        .await
        .map_err(|err| format!("后台任务异常：{err}"))?
}

/// Bridge one bounded, post-return startup error from the core worker to the
/// Picker webview. The channel is optional so CLI/library callers keep their
/// original synchronous launch semantics. A short-lived forwarding thread
/// avoids holding the Tauri command future open while the official binary
/// finishes its license handshake.
fn startup_error_sender(
    channel: Option<tauri::ipc::Channel<String>>,
) -> Option<mpsc::Sender<String>> {
    let channel = channel?;
    let (sender, receiver) = mpsc::channel::<String>();
    let forwarded = std::thread::Builder::new()
        .name("cloak-picker-startup-error-channel".to_string())
        .spawn(move || {
            // This ends as soon as all core senders are dropped. Unlike a wall
            // clock timeout, it remains correct when GeoIP or stale-seat
            // preflight legitimately takes longer before the browser starts.
            if let Ok(message) = receiver.recv() {
                let _ = channel.send(message);
            }
        });
    if forwarded.is_err() {
        return None;
    }
    Some(sender)
}

struct PickerInstanceGuard {
    path: PathBuf,
}

#[derive(Clone, Default)]
struct LaunchCancellationRegistry {
    active: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    closing_accounts: Arc<Mutex<HashSet<String>>>,
    closing_all: Arc<AtomicBool>,
}

struct BrowserCloseGuard(LaunchCancellationRegistry);

impl Drop for BrowserCloseGuard {
    fn drop(&mut self) {
        self.0.closing_all.store(false, Ordering::Release);
    }
}

struct AccountCloseGuard {
    registry: LaunchCancellationRegistry,
    name: String,
}

impl Drop for AccountCloseGuard {
    fn drop(&mut self) {
        if let Ok(mut closing) = self.registry.closing_accounts.lock() {
            closing.remove(&self.name);
        }
    }
}

#[derive(Clone, Default)]
struct WorkspaceCancellationRegistry {
    active: Arc<Mutex<Option<Arc<AtomicBool>>>>,
}

#[derive(Clone, serde::Serialize)]
struct ActiveAuth {
    account: String,
    phase: AuthLoginProgress,
    started_at: u64,
    cancelling: bool,
}
type AuthOperation = Option<(ActiveAuth, Arc<AtomicBool>)>;
#[derive(Clone, Default)]
struct AuthCancellationRegistry(Arc<Mutex<AuthOperation>>);

impl AuthCancellationRegistry {
    fn begin(&self, name: &str) -> Result<Arc<AtomicBool>, String> {
        let mut active = self.0.lock().map_err(|_| "授权状态不可用")?;
        if let Some((status, _)) = active.as_ref() {
            return Err(format!(
                "已有授权正在进行：{}；请先完成或取消该授权",
                status.account
            ));
        }
        let flag = Arc::new(AtomicBool::new(false));
        *active = Some((
            ActiveAuth {
                account: name.to_string(),
                phase: AuthLoginProgress::Preparing,
                started_at: workspace_timestamp(),
                cancelling: false,
            },
            Arc::clone(&flag),
        ));
        Ok(flag)
    }
    fn status(&self) -> Result<Option<ActiveAuth>, String> {
        Ok(self
            .0
            .lock()
            .map_err(|_| "授权状态不可用")?
            .as_ref()
            .map(|(status, _)| status.clone()))
    }
    fn progress(&self, name: &str, phase: AuthLoginProgress) {
        if let Ok(mut active) = self.0.lock() {
            if let Some((status, _)) = active.as_mut().filter(|(status, _)| status.account == name)
            {
                status.phase = phase;
            }
        }
    }
    fn cancel(&self, name: &str) -> Result<bool, String> {
        let mut active = self.0.lock().map_err(|_| "授权状态不可用")?;
        if let Some((status, flag)) = active.as_mut().filter(|(status, _)| status.account == name) {
            if matches!(
                status.phase,
                AuthLoginProgress::Confirming | AuthLoginProgress::SavingCredentials
            ) {
                return Ok(false);
            }
            status.cancelling = true;
            flag.store(true, Ordering::Release);
            return Ok(true);
        }
        Ok(false)
    }
    fn is_active(&self) -> bool {
        self.0
            .lock()
            .map(|active| active.is_some())
            .unwrap_or(true)
    }

    fn finish(&self, name: &str) {
        if let Ok(mut active) = self.0.lock() {
            if active
                .as_ref()
                .is_some_and(|(status, _)| status.account == name)
            {
                *active = None;
            }
        }
    }
}

impl WorkspaceCancellationRegistry {
    fn begin(&self) -> Result<Arc<AtomicBool>, String> {
        let mut active = self
            .active
            .lock()
            .map_err(|_| "工作区取消状态已损坏".to_string())?;
        if let Some(previous) = active.replace(Arc::new(AtomicBool::new(false))) {
            previous.store(true, Ordering::Release);
        }
        Ok(active
            .as_ref()
            .expect("active flag was just inserted")
            .clone())
    }

    fn finish(&self, cancellation_flag: &Arc<AtomicBool>) {
        if let Ok(mut active) = self.active.lock() {
            if active
                .as_ref()
                .map(|current| Arc::ptr_eq(current, cancellation_flag))
                .unwrap_or(false)
            {
                *active = None;
            }
        }
    }

    fn cancel(&self) -> Result<bool, String> {
        let active = self
            .active
            .lock()
            .map_err(|_| "工作区取消状态已损坏".to_string())?;
        let Some(cancellation_flag) = active.as_ref() else {
            return Ok(false);
        };
        cancellation_flag.store(true, Ordering::Release);
        Ok(true)
    }
}

impl LaunchCancellationRegistry {
    fn begin(&self, name: &str) -> Result<Arc<AtomicBool>, String> {
        let closing = self
            .closing_accounts
            .lock()
            .map_err(|_| "启动取消状态已损坏".to_string())?;
        let mut active = self
            .active
            .lock()
            .map_err(|_| "启动取消状态已损坏".to_string())?;
        if self.closing_all.load(Ordering::Acquire) {
            return Err("正在关闭所有浏览器，请完成后再启动".to_string());
        }
        if closing.contains(name) {
            return Err(format!("正在关闭账号「{name}」的窗口，请完成后再启动"));
        }
        if let Some(previous) = active.remove(name) {
            previous.store(true, Ordering::Release);
        }
        let cancellation_flag = Arc::new(AtomicBool::new(false));
        active.insert(name.to_string(), Arc::clone(&cancellation_flag));
        Ok(cancellation_flag)
    }

    fn finish(&self, name: &str, cancellation_flag: &Arc<AtomicBool>) {
        if let Ok(mut active) = self.active.lock() {
            if active
                .get(name)
                .map(|current| Arc::ptr_eq(current, cancellation_flag))
                .unwrap_or(false)
            {
                active.remove(name);
            }
        }
    }

    fn cancel(&self, name: &str) -> Result<bool, String> {
        let active = self
            .active
            .lock()
            .map_err(|_| "启动取消状态已损坏".to_string())?;
        let Some(cancellation_flag) = active.get(name) else {
            return Ok(false);
        };
        cancellation_flag.store(true, Ordering::Release);
        Ok(true)
    }

    fn has_active_operations(&self) -> bool {
        if self.closing_all.load(Ordering::Acquire) {
            return true;
        }
        let launches_active = self
            .active
            .lock()
            .map(|active| !active.is_empty())
            .unwrap_or(true);
        if launches_active {
            return true;
        }
        self.closing_accounts
            .lock()
            .map(|closing| !closing.is_empty())
            .unwrap_or(true)
    }

    fn begin_close_all(&self) -> Result<BrowserCloseGuard, String> {
        let active = self
            .active
            .lock()
            .map_err(|_| "启动取消状态已损坏".to_string())?;
        if self.closing_all.swap(true, Ordering::AcqRel) {
            return Err("正在关闭所有浏览器".to_string());
        }
        for flag in active.values() {
            flag.store(true, Ordering::Release);
        }
        Ok(BrowserCloseGuard(self.clone()))
    }

    fn wait_for_launches_to_stop(&self) -> Result<(), String> {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
        loop {
            if self
                .active
                .lock()
                .map_err(|_| "启动取消状态已损坏".to_string())?
                .is_empty()
            {
                return Ok(());
            }
            if std::time::Instant::now() >= deadline {
                return Err("启动任务尚未停止，请稍后再次关闭".to_string());
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }

    fn begin_close_account(&self, name: &str) -> Result<AccountCloseGuard, String> {
        let mut closing = self
            .closing_accounts
            .lock()
            .map_err(|_| "启动取消状态已损坏".to_string())?;
        let active = self
            .active
            .lock()
            .map_err(|_| "启动取消状态已损坏".to_string())?;
        if self.closing_all.load(Ordering::Acquire) {
            return Err("正在关闭所有浏览器，请完成后再重命名".to_string());
        }
        if !closing.insert(name.to_string()) {
            return Err("正在关闭该账号窗口并重命名，请稍候".to_string());
        }
        if let Some(flag) = active.get(name) {
            flag.store(true, Ordering::Release);
        }
        Ok(AccountCloseGuard {
            registry: self.clone(),
            name: name.to_string(),
        })
    }

    fn wait_for_account_launch_to_stop(&self, name: &str) -> Result<(), String> {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
        loop {
            if !self
                .active
                .lock()
                .map_err(|_| "启动取消状态已损坏".to_string())?
                .contains_key(name)
            {
                return Ok(());
            }
            if std::time::Instant::now() >= deadline {
                return Err("该账号的启动任务尚未停止，请稍后重试".to_string());
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }
}

impl Drop for PickerInstanceGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

fn acquire_picker_instance() -> Result<Option<PickerInstanceGuard>, String> {
    let lock_path = std::env::var_os("CLOAK_PICKER_LOCK")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            CloakConfig::from_env()
                .map(|config| {
                    config
                        .account_base
                        .parent()
                        .unwrap_or(&config.account_base)
                        .join(".cloak-picker.lock")
                })
                .unwrap_or_else(|_| PathBuf::from(".cloak-picker.lock"))
        });
    acquire_picker_instance_at(lock_path, focus_existing_picker)
}

fn acquire_picker_instance_at<F>(
    lock_path: PathBuf,
    focus_existing: F,
) -> Result<Option<PickerInstanceGuard>, String>
where
    F: Fn(),
{
    if let Some(parent) = lock_path.parent() {
        fs::create_dir_all(parent).map_err(|err| format!("创建单实例锁目录失败：{err}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
    }

    for _ in 0..2 {
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock_path)
        {
            Ok(mut file) => {
                if let Err(err) = file.write_all(std::process::id().to_string().as_bytes()) {
                    drop(file);
                    let _ = fs::remove_file(&lock_path);
                    return Err(format!("写入单实例锁失败：{err}"));
                }
                set_private_file(&lock_path);
                return Ok(Some(PickerInstanceGuard { path: lock_path }));
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                let pid = fs::read_to_string(&lock_path)
                    .ok()
                    .and_then(|value| value.trim().parse::<u32>().ok());
                if let Some(pid) = pid {
                    if process_is_current_picker(pid) {
                        focus_existing();
                        return Ok(None);
                    }
                }
                let _ = fs::remove_file(&lock_path);
            }
            Err(err) => return Err(format!("创建单实例锁失败：{err}")),
        }
    }
    Err("无法取得单实例锁".to_string())
}

fn process_is_current_picker(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(unix)]
    {
        let Ok(current_executable) = std::env::current_exe() else {
            return false;
        };
        let Ok(output) = Command::new("/bin/ps")
            .args(["-ww", "-p", &pid.to_string(), "-o", "command="])
            .output()
        else {
            return false;
        };
        output.status.success()
            && process_command_matches_executable(
                String::from_utf8_lossy(&output.stdout).trim(),
                &current_executable,
            )
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        false
    }
}

fn process_command_matches_executable(command: &str, executable: &Path) -> bool {
    let executable = executable.to_string_lossy();
    let Some(rest) = command.strip_prefix(executable.as_ref()) else {
        return false;
    };
    rest.is_empty()
        || rest
            .chars()
            .next()
            .map(char::is_whitespace)
            .unwrap_or(false)
}

fn set_private_file(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
}

fn focus_existing_picker() {
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("/usr/bin/open")
            .args(["-b", "local.cloak.picker"])
            .status();
    }
}

// Every command below touches the filesystem: listing walks each account
// directory and reads its dotfiles, and a permanent delete removes a whole
// Chromium profile — hundreds of megabytes and tens of thousands of files.
// Running that on Tauri's main thread beachballs the window, so they all go
// through run_blocking.

#[tauri::command]
async fn list_accounts() -> Result<Vec<Account>, String> {
    run_blocking(|| core_list_accounts(&config()?).map_err(|err| err.to_string())).await
}

#[tauri::command]
async fn list_trashed_accounts() -> Result<Vec<Account>, String> {
    run_blocking(|| core_list_trashed_accounts(&config()?).map_err(|err| err.to_string())).await
}

#[tauri::command]
async fn choose_workspace_export_path(app: tauri::AppHandle) -> Result<Option<String>, String> {
    run_blocking(move || {
        let file_name = format!("NoTrace-Workspace-{}.ntrace", workspace_timestamp());
        let selected = app
            .dialog()
            .file()
            .add_filter("NoTrace 加密工作区", &["ntrace"])
            .set_file_name(file_name)
            .blocking_save_file();
        selected
            .map(|path| {
                path.into_path()
                    .map(|path| path.to_string_lossy().to_string())
                    .map_err(|err| format!("无法读取备份保存路径：{err}"))
            })
            .transpose()
    })
    .await
}

#[tauri::command]
async fn choose_workspace_import_path(app: tauri::AppHandle) -> Result<Option<String>, String> {
    run_blocking(move || {
        let selected = app
            .dialog()
            .file()
            .add_filter("NoTrace 加密工作区", &["ntrace"])
            .blocking_pick_file();
        selected
            .map(|path| {
                path.into_path()
                    .map(|path| path.to_string_lossy().to_string())
                    .map_err(|err| format!("无法读取备份文件路径：{err}"))
            })
            .transpose()
    })
    .await
}

#[tauri::command]
async fn export_workspace(
    path: String,
    passphrase: String,
    picker_state: WorkspacePickerState,
    cancellations: State<'_, WorkspaceCancellationRegistry>,
) -> Result<WorkspaceExportSummary, String> {
    let registry = cancellations.inner().clone();
    let cancellation_flag = registry.begin()?;
    let worker_cancellation = Arc::clone(&cancellation_flag);
    let result = run_blocking(move || {
        let passphrase = Zeroizing::new(passphrase);
        core_export_workspace(
            &config()?,
            Path::new(&path),
            passphrase.as_str(),
            Some(picker_state),
            Some(worker_cancellation.as_ref()),
        )
        .map_err(|err| err.to_string())
    })
    .await;
    registry.finish(&cancellation_flag);
    result
}

#[tauri::command]
async fn preview_workspace_import(
    path: String,
    passphrase: String,
    cancellations: State<'_, WorkspaceCancellationRegistry>,
) -> Result<WorkspaceImportPreview, String> {
    let registry = cancellations.inner().clone();
    let cancellation_flag = registry.begin()?;
    let worker_cancellation = Arc::clone(&cancellation_flag);
    let result = run_blocking(move || {
        let passphrase = Zeroizing::new(passphrase);
        core_preview_workspace_import(
            &config()?,
            Path::new(&path),
            passphrase.as_str(),
            Some(worker_cancellation.as_ref()),
        )
        .map_err(|err| err.to_string())
    })
    .await;
    registry.finish(&cancellation_flag);
    result
}

#[tauri::command]
async fn import_workspace(
    path: String,
    passphrase: String,
    mappings: Vec<WorkspaceImportMapping>,
    cancellations: State<'_, WorkspaceCancellationRegistry>,
) -> Result<WorkspaceImportSummary, String> {
    let registry = cancellations.inner().clone();
    let cancellation_flag = registry.begin()?;
    let worker_cancellation = Arc::clone(&cancellation_flag);
    let result = run_blocking(move || {
        let passphrase = Zeroizing::new(passphrase);
        core_import_workspace(
            &config()?,
            Path::new(&path),
            passphrase.as_str(),
            &mappings,
            Some(worker_cancellation.as_ref()),
        )
        .map_err(|err| err.to_string())
    })
    .await;
    registry.finish(&cancellation_flag);
    result
}

#[tauri::command]
fn cancel_workspace_operation(
    cancellations: State<'_, WorkspaceCancellationRegistry>,
) -> Result<bool, String> {
    cancellations.cancel()
}

fn workspace_timestamp() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

#[tauri::command]
async fn create_account(name: String, group: Option<String>) -> Result<Account, String> {
    run_blocking(move || {
        core_create_account_with_group(&config()?, &name, group.as_deref())
            .map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn rename_account(old_name: String, new_name: String) -> Result<Account, String> {
    run_blocking(move || {
        core_rename_account(&config()?, &old_name, &new_name).map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn close_account_browser_and_rename(
    old_name: String,
    new_name: String,
    cancellations: State<'_, LaunchCancellationRegistry>,
    auth_cancellations: State<'_, AuthCancellationRegistry>,
) -> Result<Account, String> {
    if auth_cancellations
        .status()?
        .is_some_and(|status| status.account == old_name)
    {
        return Err(
            "该账号正在进行 ChatGPT 授权，请先完成或取消授权后再关闭窗口并重命名。".to_string(),
        );
    }
    let launch_registry = cancellations.inner().clone();
    run_blocking(move || {
        let config = config()?;
        core_validate_rename_account(&config, &old_name, &new_name)
            .map_err(|err| err.to_string())?;
        let _guard = launch_registry.begin_close_account(&old_name)?;
        launch_registry.wait_for_account_launch_to_stop(&old_name)?;
        core_close_account_browser_and_rename(&config, &old_name, &new_name)
            .map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn delete_account(name: String) -> Result<(), String> {
    run_blocking(move || core_delete_account(&config()?, &name).map_err(|err| err.to_string()))
        .await
}

#[tauri::command]
async fn permanently_delete_account(name: String) -> Result<(), String> {
    run_blocking(move || {
        core_permanently_delete_account(&config()?, &name).map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn restore_account(name: String) -> Result<Account, String> {
    run_blocking(move || {
        core_set_account_trashed(&config()?, &name, false).map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn set_proxy(name: String, value: Option<String>) -> Result<Account, String> {
    run_blocking(move || {
        core_set_proxy(&config()?, &name, value.as_deref()).map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn set_region(name: String, value: Option<String>) -> Result<Account, String> {
    run_blocking(move || {
        core_set_region(&config()?, &name, value.as_deref()).map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn set_group(name: String, value: Option<String>) -> Result<Account, String> {
    run_blocking(move || {
        core_set_group(&config()?, &name, value.as_deref()).map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn set_note(name: String, value: Option<String>) -> Result<Account, String> {
    run_blocking(move || {
        core_set_note(&config()?, &name, value.as_deref()).map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn set_mark(
    name: String,
    marked: bool,
    note: Option<String>,
    color: Option<String>,
) -> Result<Account, String> {
    run_blocking(move || {
        core_set_mark(&config()?, &name, marked, note.as_deref(), color.as_deref())
            .map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn toggle_locale(name: String) -> Result<Account, String> {
    run_blocking(move || core_toggle_locale(&config()?, &name).map_err(|err| err.to_string())).await
}

#[tauri::command]
async fn auth_status(name: String) -> Result<AuthStatus, String> {
    run_blocking(move || core_auth_status(&config()?, &name).map_err(|err| err.to_string())).await
}

#[tauri::command]
async fn broker_overview() -> Result<BrokerOverview, String> {
    run_blocking(|| core_broker_overview(&config()?).map_err(|err| err.to_string())).await
}

#[tauri::command]
async fn save_broker_connection(
    endpoint: String,
    admin_key: String,
) -> Result<BrokerOverview, String> {
    run_blocking(move || {
        core_save_broker_connection(&config()?, &endpoint, &admin_key)
            .map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn broker_push_account(
    name: String,
    profile_id: Option<String>,
) -> Result<BrokerMetadata, String> {
    run_blocking(move || {
        core_broker_push_account(&config()?, &name, profile_id.as_deref())
            .map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn broker_refresh_account(profile_id: String) -> Result<BrokerMetadata, String> {
    run_blocking(move || {
        core_broker_refresh_account(&config()?, &profile_id).map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn broker_import_cockpit_access(
    app: tauri::AppHandle,
    profile_id: String,
) -> Result<BrokerCockpitImportSummary, String> {
    let previous = cockpit_import_window::foreground_pid(&app).await;
    run_blocking(move || {
        let mut background_note = None;
        let mut summary = core_broker_import_cockpit_access(&config()?, &profile_id, || {
            match cockpit_import_window::restore_background(&app, previous) {
                Ok(()) => true,
                Err(note) => {
                    background_note = Some(note.to_string());
                    false
                }
            }
        })
        .map_err(|err| err.to_string())?;
        summary.background_note = background_note;
        Ok(summary)
    })
    .await
}

#[tauri::command]
async fn broker_quota_snapshot(profile_id: String) -> Result<CodexQuotaSnapshot, String> {
    run_blocking(move || {
        core_broker_quota_snapshot(&config()?, &profile_id).map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn broker_consume_quota_reset(
    profile_id: String,
    request_id: String,
    account_id: String,
) -> Result<CodexQuotaResetResult, String> {
    run_blocking(move || {
        core_broker_consume_quota_reset(&config()?, &profile_id, &request_id, &account_id)
            .map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn broker_set_cpa(profile_id: String, enabled: bool) -> Result<BrokerMetadata, String> {
    run_blocking(move || {
        core_broker_set_cpa(&config()?, &profile_id, enabled).map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn broker_reset_identity(
    name: String,
    profile_id: String,
) -> Result<BrokerIdentityResetSummary, String> {
    run_blocking(move || {
        core_broker_reset_identity(&config()?, &name, &profile_id).map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn choose_broker_json_import_path(app: tauri::AppHandle) -> Result<Option<String>, String> {
    run_blocking(move || {
        let selected = app
            .dialog()
            .file()
            .add_filter("JSON 文件", &["json"])
            .blocking_pick_file();
        selected
            .map(|path| {
                path.into_path()
                    .map(|path| path.to_string_lossy().to_string())
                    .map_err(|err| format!("无法读取 JSON 文件路径：{err}"))
            })
            .transpose()
    })
    .await
}

#[tauri::command]
async fn broker_preview_json(path: String) -> Result<BrokerJsonImportPreview, String> {
    run_blocking(move || core_broker_preview_json(Path::new(&path)).map_err(|err| err.to_string()))
        .await
}

#[tauri::command]
async fn broker_import_json(
    path: String,
    email: String,
    account_id: String,
) -> Result<BrokerJsonImportSummary, String> {
    run_blocking(move || {
        core_broker_import_json(&config()?, Path::new(&path), &email, &account_id)
            .map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn broker_export_json(
    window: tauri::WebviewWindow,
    profile_id: String,
    account_name: String,
    format: String,
    include_refresh_token: bool,
) -> Result<BrokerJsonTransferSummary, String> {
    let dialog = window
        .dialog()
        .file()
        .add_filter("JSON 文件", &["json"])
        .set_file_name(safe_json_component(&account_name));
    #[cfg(desktop)]
    let dialog = dialog.set_parent(&window);
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    dialog.save_file(move |selected| {
        let _ = sender.try_send(selected);
    });
    let Some(selected) = receiver.recv().await.ok_or("保存面板异常关闭")? else {
        return Err("已取消 JSON 导出".to_string());
    };
    let path = selected
        .into_path()
        .map_err(|err| format!("无法读取 JSON 保存路径：{err}"))?;
    run_blocking(move || {
        core_broker_export_json(
            &config()?,
            &profile_id,
            &format,
            &path,
            include_refresh_token,
        )
        .map_err(|err| err.to_string())
    })
    .await
}

fn safe_json_component(value: &str) -> String {
    let mut result = value
        .trim()
        .chars()
        .take(160)
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '@' | '.' | '_' | '-' | '+')
            {
                character
            } else {
                '_'
            }
        })
        .collect::<String>();
    while result.starts_with('.') || result.starts_with('_') {
        result.remove(0);
    }
    while result.ends_with('.') || result.ends_with('_') {
        result.pop();
    }
    if result.is_empty() {
        "account".into()
    } else {
        result
    }
}

#[tauri::command]
async fn broker_convert_json(
    app: tauri::AppHandle,
    path: String,
    format: String,
    include_refresh_token: bool,
) -> Result<BrokerJsonTransferSummary, String> {
    run_blocking(move || {
        let file_name = format!("notrace-converted-{}.json", format);
        let selected = app
            .dialog()
            .file()
            .add_filter("JSON 文件", &["json"])
            .set_file_name(file_name)
            .blocking_save_file();
        let Some(output) = selected else {
            return Err("已取消 JSON 转换导出".to_string());
        };
        let output = output
            .into_path()
            .map_err(|err| format!("无法读取 JSON 保存路径：{err}"))?;
        core_broker_convert_json(Path::new(&path), &format, &output, include_refresh_token)
            .map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn refresh_account_auth(name: String) -> Result<AuthStatus, String> {
    run_blocking(move || {
        core_refresh_account_auth(&config()?, &name).map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn login_account_auth(
    app: tauri::AppHandle,
    name: String,
    profile_id: Option<String>,
    registry: State<'_, AuthCancellationRegistry>,
) -> Result<AuthStatus, String> {
    let flag = registry.begin(&name)?;
    let worker_name = name.clone();
    let worker_registry = registry.inner().clone();
    let result = run_blocking(move || {
        let options = interactive_launch_options(app, &worker_name);
        core_login_account_auth(
            &config()?,
            &worker_name,
            profile_id.as_deref(),
            &options,
            &flag,
            |phase| {
                worker_registry.progress(&worker_name, phase);
            },
        )
        .map_err(|err| err.to_string())
    })
    .await;
    registry.finish(&name);
    result
}

#[tauri::command]
fn active_account_auth(
    registry: State<'_, AuthCancellationRegistry>,
) -> Result<Option<ActiveAuth>, String> {
    registry.status()
}

#[tauri::command]
fn cancel_account_auth(
    name: String,
    registry: State<'_, AuthCancellationRegistry>,
) -> Result<bool, String> {
    registry.cancel(&name)
}

#[tauri::command]
async fn set_auth_auto_refresh(name: String, enabled: bool) -> Result<AuthStatus, String> {
    run_blocking(move || {
        core_set_auth_auto_refresh(&config()?, &name, enabled).map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn set_auth_authority(name: String, authority: String) -> Result<AuthStatus, String> {
    let parsed = match authority.trim().to_ascii_lowercase().as_str() {
        "notrace" => AuthAuthority::NoTrace,
        "codex" => AuthAuthority::Codex,
        "cpa" => AuthAuthority::Cpa,
        "cockpit" => AuthAuthority::Cockpit,
        "broker" => AuthAuthority::Broker,
        _ => return Err("刷新权威必须是 NoTrace、Codex、CPA、Cockpit 或 Broker".to_string()),
    };
    run_blocking(move || {
        core_set_auth_authority(&config()?, &name, parsed).map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn refresh_all_account_auth() -> Result<AuthRefreshSummary, String> {
    run_blocking(|| {
        let config = config()?;
        let mut accounts = core_list_accounts(&config).map_err(|err| err.to_string())?;
        if let Ok(trashed) = core_list_trashed_accounts(&config) {
            accounts.extend(trashed);
        }
        let names = accounts
            .into_iter()
            .map(|account| account.name)
            .collect::<Vec<_>>();
        Ok(core_refresh_all_account_auth(&config, &names))
    })
    .await
}

#[tauri::command]
async fn launch_dry_run(name: String) -> Result<LaunchPlan, String> {
    run_blocking(move || {
        let mut options = LaunchOptions::from_env(true);
        options.dry_run = true;
        options.skip_geo = true;
        build_launch_plan(&config()?, &name, &options).map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn launch_preflight(name: String) -> Result<LaunchPlan, String> {
    run_blocking(move || {
        let mut options = LaunchOptions::from_env(true);
        options.dry_run = true;
        options.skip_geo = false;
        build_launch_plan(&config()?, &name, &options).map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn launch_account(
    app: tauri::AppHandle,
    name: String,
    startup_error: Option<tauri::ipc::JavaScriptChannelId>,
    webview: tauri::Webview,
    cancellations: State<'_, LaunchCancellationRegistry>,
) -> Result<LaunchResult, String> {
    let registry = cancellations.inner().clone();
    let cancellation_flag = registry.begin(&name)?;
    let startup_errors =
        startup_error_sender(startup_error.map(|channel| channel.channel_on(webview.clone())));
    let worker_name = name.clone();
    let worker_cancellation = Arc::clone(&cancellation_flag);
    let result = run_blocking(move || {
        let mut options = interactive_launch_options(app, &worker_name);
        options.cancellation = Some(worker_cancellation);
        options.startup_error_sender = startup_errors;
        core_launch_account(&config()?, &worker_name, &options).map_err(|err| err.to_string())
    })
    .await;
    registry.finish(&name, &cancellation_flag);
    result
}

#[tauri::command]
async fn launch_web_store(
    app: tauri::AppHandle,
    name: String,
    startup_error: Option<tauri::ipc::JavaScriptChannelId>,
    webview: tauri::Webview,
    cancellations: State<'_, LaunchCancellationRegistry>,
) -> Result<LaunchResult, String> {
    let registry = cancellations.inner().clone();
    let cancellation_flag = registry.begin(&name)?;
    let startup_errors =
        startup_error_sender(startup_error.map(|channel| channel.channel_on(webview.clone())));
    let worker_name = name.clone();
    let worker_cancellation = Arc::clone(&cancellation_flag);
    let result = run_blocking(move || {
        let mut options = interactive_launch_options(app, &worker_name);
        options.cancellation = Some(worker_cancellation);
        options.startup_error_sender = startup_errors;
        core_launch_chrome_web_store(&config()?, &worker_name, &options)
            .map_err(|err| err.to_string())
    })
    .await;
    registry.finish(&name, &cancellation_flag);
    result
}

#[tauri::command]
fn cancel_launch(
    name: String,
    cancellations: State<'_, LaunchCancellationRegistry>,
) -> Result<bool, String> {
    cancellations.cancel(&name)
}

#[tauri::command]
async fn account_is_running(name: String) -> Result<bool, String> {
    run_blocking(move || core_account_is_running(&config()?, &name).map_err(|err| err.to_string()))
        .await
}

#[tauri::command]
async fn force_close_all_browsers(
    cancellations: State<'_, LaunchCancellationRegistry>,
) -> Result<ForceCloseResult, String> {
    let guard = cancellations.begin_close_all()?;
    run_blocking(move || {
        guard.0.wait_for_launches_to_stop()?;
        cloak_core::force_close_all_browsers(&config()?).map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn browser_process_status() -> Result<cloak_core::BrowserProcessStatus, String> {
    run_blocking(|| cloak_core::browser_process_status(&config()?).map_err(|err| err.to_string()))
        .await
}

#[tauri::command]
async fn close_browsers_without_windows(
    cancellations: State<'_, LaunchCancellationRegistry>,
    auth_cancellations: State<'_, AuthCancellationRegistry>,
) -> Result<ForceCloseResult, String> {
    if cancellations.has_active_operations() || auth_cancellations.is_active() {
        return Ok(ForceCloseResult {
            closed: 0,
            force_killed: 0,
            remaining: 0,
            seats: None,
        });
    }
    let launch_registry = cancellations.inner().clone();
    let auth_registry = auth_cancellations.inner().clone();
    run_blocking(move || {
        if launch_registry.has_active_operations() || auth_registry.is_active() {
            return Ok(ForceCloseResult {
                closed: 0,
                force_killed: 0,
                remaining: 0,
                seats: None,
            });
        }
        cloak_core::close_browsers_without_windows(&config()?).map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
async fn license_session_status() -> Result<Option<SeatUsage>, String> {
    run_blocking(|| Ok(cloak_core::license_session_status(&config()?))).await
}

/// WebKit can expose `navigator.clipboard` without ever settling its promise
/// in a signed native window. Keep the clipboard boundary native and pass the
/// value through stdin so paths never enter a shell command line.
#[tauri::command]
fn copy_to_clipboard(value: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let mut process = Command::new("/usr/bin/pbcopy")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|err| format!("启动系统剪贴板失败：{err}"))?;
        let mut input = process
            .stdin
            .take()
            .ok_or_else(|| "系统剪贴板输入通道不可用".to_string())?;
        input
            .write_all(value.as_bytes())
            .map_err(|err| format!("写入系统剪贴板失败：{err}"))?;
        drop(input);
        let status = process
            .wait()
            .map_err(|err| format!("等待系统剪贴板完成失败：{err}"))?;
        if status.success() {
            Ok(())
        } else {
            Err("系统剪贴板未接受内容".to_string())
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = value;
        Err("当前平台没有可用的原生剪贴板通道".to_string())
    }
}

#[tauri::command]
async fn run_challenge_audit() -> Result<serde_json::Value, String> {
    run_blocking(run_challenge_audit_blocking).await
}

#[tauri::command]
fn complete_native_e2e(checks: Vec<String>, error: Option<String>) -> Result<(), String> {
    native_e2e::write_report(checks, error)
}

fn resolve_node_binary(candidates: &[PathBuf]) -> PathBuf {
    candidates
        .iter()
        .find(|candidate| candidate.is_file())
        .cloned()
        .unwrap_or_else(|| PathBuf::from("node"))
}

fn node_binary() -> PathBuf {
    resolve_node_binary(&[
        PathBuf::from("/opt/homebrew/bin/node"),
        PathBuf::from("/usr/local/bin/node"),
        PathBuf::from("/usr/bin/node"),
    ])
}

fn cloakbrowser_license_key(root: &Path) -> Option<Zeroizing<String>> {
    if let Ok(value) = std::env::var("CLOAKBROWSER_LICENSE_KEY") {
        let value = value.trim().to_string();
        if !value.is_empty() {
            return Some(Zeroizing::new(value));
        }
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
        .map(Zeroizing::new)
}

fn run_challenge_audit_blocking() -> Result<serde_json::Value, String> {
    let config = config()?;
    let self_check = core_self_check_report(&config).map_err(|err| err.to_string())?;
    if !self_check.ok {
        return Err(self_check.runtime.message);
    }
    let script = config
        .repo_root
        .join("selftest/run-live-challenge-audit.mjs");
    if !script.is_file() {
        return Err(format!("挑战审计脚本不存在：{}", script.display()));
    }
    let browser = self_check.browser_binary;
    if !browser.is_file() {
        return Err(format!("当前浏览器二进制不存在：{}", browser.display()));
    }
    let hash_output = Command::new("/usr/bin/shasum")
        .args(["-a", "256"])
        .arg(&browser)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|err| format!("计算浏览器 SHA256 失败：{err}"))?;
    if !hash_output.status.success() {
        return Err(format!(
            "计算浏览器 SHA256 失败：{}",
            String::from_utf8_lossy(&hash_output.stderr).trim()
        ));
    }
    let browser_sha256 = String::from_utf8_lossy(&hash_output.stdout)
        .split_whitespace()
        .next()
        .filter(|value| value.len() == 64)
        .ok_or_else(|| "浏览器 SHA256 输出无效".to_string())?
        .to_string();

    let unique = format!(
        "{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_millis())
            .unwrap_or(0)
    );
    let result_dir = std::env::temp_dir().join(format!("notrace-challenge-audit-{unique}"));
    fs::create_dir_all(&result_dir).map_err(|err| format!("创建挑战审计目录失败：{err}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&result_dir, fs::Permissions::from_mode(0o700));
    }

    let started = std::time::Instant::now();
    let node = node_binary();
    let mut command = Command::new(&node);
    command
        .arg(&script)
        .args([
            "--headed",
            "--site",
            "version-consistency",
            "--site",
            "cloudflare-turnstile-test",
            "--timeout-ms",
            "60000",
            "--no-screenshots",
            "--account-name",
        ])
        .arg(format!("picker-challenge-audit-{unique}"))
        .arg("--result-dir")
        .arg(&result_dir)
        .env("CLOAK_BROWSER_BIN", &browser)
        .env("CLOAK_BROWSER_EXPECTED_SHA256", &browser_sha256)
        .env("CLOAK_EXTRA_EXTENSIONS", "0");
    let license_key = is_keyed_browser_binary(&browser)
        .then(|| cloakbrowser_license_key(&config.cloakbrowser_root))
        .flatten();
    if let Some(key) = license_key.as_ref() {
        command.env("CLOAKBROWSER_LICENSE_KEY", key.as_str());
    } else {
        command.env_remove("CLOAKBROWSER_LICENSE_KEY");
    }
    let output = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|err| format!("无法启动挑战审计（{}）：{err}", node.display()));
    let report_path = result_dir.join("report.json");
    let result = match output {
        Ok(output) if report_path.is_file() => (|| {
            let body = fs::read_to_string(&report_path)
                .map_err(|err| format!("读取挑战审计报告失败：{err}"))?;
            let report: serde_json::Value = serde_json::from_str(&body)
                .map_err(|err| format!("解析挑战审计报告失败：{err}"))?;
            let results = report
                .get("results")
                .and_then(serde_json::Value::as_array)
                .cloned()
                .unwrap_or_default();
            let cancelled = report
                .get("cancelled")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false);
            let passed = output.status.success()
                && !results.is_empty()
                && results.iter().all(|item| {
                    item.get("passed").and_then(serde_json::Value::as_bool) == Some(true)
                });
            Ok(serde_json::json!({
                "passed": passed,
                "cancelled": cancelled,
                "duration_ms": started
                    .elapsed()
                    .as_millis()
                    .min(u128::from(u64::MAX)) as u64,
                "browser_sha256": browser_sha256,
                "results": results,
                "error": if passed {
                    serde_json::Value::Null
                } else if cancelled {
                    serde_json::Value::String("审计浏览器已关闭，检查已结束".to_string())
                } else {
                    serde_json::Value::String(
                        String::from_utf8_lossy(&output.stderr)
                            .trim()
                            .chars()
                            .take(800)
                            .collect()
                    )
                }
            }))
        })(),
        Ok(output) => Err(format!(
            "挑战审计未生成报告：{}",
            String::from_utf8_lossy(&output.stderr).trim()
        )),
        Err(err) => Err(err),
    };
    let _ = fs::remove_dir_all(&result_dir);
    result
}

pub fn run() {
    let instance_guard = match acquire_picker_instance() {
        Ok(Some(guard)) => Some(guard),
        Ok(None) => return,
        Err(err) => {
            // A damaged or unwritable lock must not turn into a silent startup
            // failure. Continue without de-duplication and keep the UI usable.
            eprintln!("{err}；本次将不启用单实例锁");
            None
        }
    };
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(instance_guard)
        .manage(LaunchCancellationRegistry::default())
        .manage(WorkspaceCancellationRegistry::default())
        .manage(AuthCancellationRegistry::default())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Regular);

            let window = if let Some(window) = app.get_webview_window("main") {
                window
            } else {
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title("Cloak 账号管理")
                    .inner_size(920.0, 620.0)
                    .min_inner_size(760.0, 540.0)
                    .visible(true)
                    .center()
                    .build()?
            };
            let _ = window.unminimize();
            let _ = window.maximize();
            window.show()?;
            window.set_focus()?;
            focus_main_window_after_launch(app.handle().clone());
            native_e2e::schedule(app.handle().clone());
            start_auth_refresh_scheduler();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_accounts,
            list_trashed_accounts,
            choose_workspace_export_path,
            choose_workspace_import_path,
            export_workspace,
            preview_workspace_import,
            import_workspace,
            cancel_workspace_operation,
            create_account,
            rename_account,
            close_account_browser_and_rename,
            delete_account,
            permanently_delete_account,
            restore_account,
            set_proxy,
            set_region,
            set_group,
            set_note,
            set_mark,
            toggle_locale,
            auth_status,
            broker_overview,
            save_broker_connection,
            broker_push_account,
            broker_quota_snapshot,
            broker_consume_quota_reset,
            broker_refresh_account,
            broker_reset_identity,
            broker_import_cockpit_access,
            broker_set_cpa,
            choose_broker_json_import_path,
            broker_preview_json,
            broker_import_json,
            broker_export_json,
            broker_convert_json,
            refresh_account_auth,
            login_account_auth,
            cancel_account_auth,
            active_account_auth,
            set_auth_auto_refresh,
            set_auth_authority,
            refresh_all_account_auth,
            launch_dry_run,
            launch_preflight,
            launch_account,
            launch_web_store,
            cancel_launch,
            account_is_running,
            force_close_all_browsers,
            browser_process_status,
            close_browsers_without_windows,
            license_session_status,
            copy_to_clipboard,
            run_challenge_audit,
            complete_native_e2e
        ])
        .run(tauri::generate_context!())
        .expect("error while running Cloak picker");
}

#[cfg(target_os = "macos")]
fn focus_main_window_after_launch(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(250));
        let app_for_main_thread = app.clone();
        let _ = app.run_on_main_thread(move || {
            let _ = app_for_main_thread.show();
            if let Some(window) = app_for_main_thread.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.maximize();
                let _ = window.set_focus();
            }
        });
    });
}

#[cfg(not(target_os = "macos"))]
fn focus_main_window_after_launch(_: tauri::AppHandle) {}

#[cfg(test)]
mod tests {
    #[test]
    fn auth_registry_reports_the_actual_account_and_cancellation_until_worker_finishes() {
        let registry = super::AuthCancellationRegistry::default();
        let flag = registry.begin("first@example.com").unwrap();
        assert!(registry
            .begin("other@example.com")
            .unwrap_err()
            .contains("first@example.com"));
        registry.progress(
            "first@example.com",
            super::AuthLoginProgress::WaitingBrowser,
        );
        assert!(matches!(
            registry.status().unwrap().unwrap().phase,
            super::AuthLoginProgress::WaitingBrowser
        ));
        assert!(!registry.cancel("other@example.com").unwrap());
        assert!(registry.cancel("first@example.com").unwrap());
        assert!(flag.load(std::sync::atomic::Ordering::Acquire));
        assert!(registry.status().unwrap().unwrap().cancelling);
        registry.finish("other@example.com");
        assert!(registry.begin("other@example.com").is_err());
        registry.finish("first@example.com");
        assert!(registry.status().unwrap().is_none());
        assert!(registry.begin("other@example.com").is_ok());
    }

    #[test]
    fn auth_registry_does_not_cancel_credential_confirmation_or_saving() {
        let registry = super::AuthCancellationRegistry::default();
        let flag = registry.begin("first@example.com").unwrap();
        for phase in [
            super::AuthLoginProgress::Confirming,
            super::AuthLoginProgress::SavingCredentials,
        ] {
            registry.progress("first@example.com", phase);
            assert!(!registry.cancel("first@example.com").unwrap());
            assert!(!flag.load(std::sync::atomic::Ordering::Acquire));
            assert!(!registry.status().unwrap().unwrap().cancelling);
        }
        registry.finish("first@example.com");
        assert!(registry.status().unwrap().is_none());
        assert!(!registry.is_active());
    }

    #[test]
    fn registries_report_active_operations_for_windowless_cleanup_guard() {
        let launches = super::LaunchCancellationRegistry::default();
        assert!(!launches.has_active_operations());
        let flag = launches.begin("alpha@example.com").unwrap();
        assert!(launches.has_active_operations());
        launches.finish("alpha@example.com", &flag);
        assert!(!launches.has_active_operations());

        let close_all_guard = launches.begin_close_all().unwrap();
        assert!(launches.has_active_operations());
        drop(close_all_guard);
        assert!(!launches.has_active_operations());

        let close_account_guard = launches.begin_close_account("alpha@example.com").unwrap();
        assert!(launches.has_active_operations());
        drop(close_account_guard);
        assert!(!launches.has_active_operations());

        let auth = super::AuthCancellationRegistry::default();
        assert!(!auth.is_active());
        let _auth_flag = auth.begin("alpha@example.com").unwrap();
        assert!(auth.is_active());
        auth.finish("alpha@example.com");
        assert!(!auth.is_active());
    }

    use super::*;

    #[test]
    fn single_instance_lock_focuses_live_process_and_cleans_up() {
        let dir = tempfile::tempdir().unwrap();
        let lock_path = dir.path().join("picker.lock");
        let guard = acquire_picker_instance_at(lock_path.clone(), || {})
            .unwrap()
            .expect("first instance should acquire lock");
        assert_eq!(
            fs::read_to_string(&lock_path).unwrap(),
            std::process::id().to_string()
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&lock_path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }

        let focused = Arc::new(AtomicBool::new(false));
        let focused_for_callback = Arc::clone(&focused);
        let second = acquire_picker_instance_at(lock_path.clone(), move || {
            focused_for_callback.store(true, Ordering::Release);
        })
        .unwrap();
        assert!(second.is_none());
        assert!(focused.load(Ordering::Acquire));

        drop(guard);
        assert!(!lock_path.exists());
    }

    #[test]
    fn stale_single_instance_lock_is_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let lock_path = dir.path().join("picker.lock");
        fs::write(&lock_path, "99999999").unwrap();

        let guard = acquire_picker_instance_at(lock_path.clone(), || {})
            .unwrap()
            .expect("stale lock should be replaced");
        assert_eq!(
            fs::read_to_string(&lock_path).unwrap(),
            std::process::id().to_string()
        );
        drop(guard);
        assert!(!lock_path.exists());
    }

    #[cfg(unix)]
    #[test]
    fn live_unrelated_pid_in_single_instance_lock_is_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let lock_path = dir.path().join("picker.lock");
        let mut unrelated = Command::new("/bin/sleep").arg("30").spawn().unwrap();
        fs::write(&lock_path, unrelated.id().to_string()).unwrap();

        let focused = Arc::new(AtomicBool::new(false));
        let focused_for_callback = Arc::clone(&focused);
        let result = acquire_picker_instance_at(lock_path.clone(), move || {
            focused_for_callback.store(true, Ordering::Release);
        });
        let _ = unrelated.kill();
        let _ = unrelated.wait();

        let guard = result
            .unwrap()
            .expect("a reused PID owned by another executable must not block startup");
        assert!(!focused.load(Ordering::Acquire));
        assert_eq!(
            fs::read_to_string(&lock_path).unwrap(),
            std::process::id().to_string()
        );
        drop(guard);
        assert!(!lock_path.exists());
    }

    #[test]
    fn process_command_match_requires_an_executable_boundary() {
        let executable = Path::new("/Applications/Cloak Picker.app/Contents/MacOS/cloak-picker");
        assert!(process_command_matches_executable(
            "/Applications/Cloak Picker.app/Contents/MacOS/cloak-picker",
            executable
        ));
        assert!(process_command_matches_executable(
            "/Applications/Cloak Picker.app/Contents/MacOS/cloak-picker --test",
            executable
        ));
        assert!(!process_command_matches_executable(
            "/Applications/Cloak Picker.app/Contents/MacOS/cloak-picker-helper",
            executable
        ));
        assert!(!process_command_matches_executable(
            "/usr/sbin/usernoted",
            executable
        ));
    }

    #[test]
    fn launch_cancellation_registry_cancels_and_replaces_tokens() {
        let registry = LaunchCancellationRegistry::default();
        let first = registry.begin("work").unwrap();
        let second = registry.begin("work").unwrap();
        assert!(first.load(Ordering::Acquire));
        assert!(!second.load(Ordering::Acquire));
        assert!(registry.cancel("work").unwrap());
        assert!(second.load(Ordering::Acquire));
        registry.finish("work", &second);
        assert!(!registry.cancel("work").unwrap());
    }

    #[test]
    fn close_all_cancels_pending_launches_and_blocks_new_ones_until_finished() {
        let registry = LaunchCancellationRegistry::default();
        let first = registry.begin("one").unwrap();
        let second = registry.begin("two").unwrap();
        let guard = registry.begin_close_all().unwrap();
        assert!(first.load(Ordering::Acquire));
        assert!(second.load(Ordering::Acquire));
        assert!(registry.begin("three").is_err());
        registry.finish("one", &first);
        registry.finish("two", &second);
        registry.wait_for_launches_to_stop().unwrap();
        drop(guard);
        assert!(registry.begin("three").is_ok());
    }

    #[test]
    fn close_account_cancels_and_blocks_only_that_account_while_others_continue() {
        let registry = LaunchCancellationRegistry::default();
        let target = registry.begin("target").unwrap();
        let other = registry.begin("other").unwrap();
        let guard = registry.begin_close_account("target").unwrap();
        assert!(target.load(Ordering::Acquire));
        assert!(!other.load(Ordering::Acquire));
        assert!(registry.begin("target").is_err());
        assert!(registry.begin("third").is_ok());
        registry.finish("target", &target);
        registry.wait_for_account_launch_to_stop("target").unwrap();
        drop(guard);
        assert!(registry.begin("target").is_ok());
    }

    #[test]
    fn workspace_cancellation_registry_cancels_and_clears_active_work() {
        let registry = WorkspaceCancellationRegistry::default();
        let first = registry.begin().unwrap();
        let second = registry.begin().unwrap();
        assert!(first.load(Ordering::Acquire));
        assert!(!second.load(Ordering::Acquire));
        assert!(registry.cancel().unwrap());
        assert!(second.load(Ordering::Acquire));
        registry.finish(&second);
        assert!(!registry.cancel().unwrap());
    }

    #[test]
    fn account_command_acl_covers_registered_commands() {
        let source = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/src/lib.rs"));
        let handler_block = source
            .split_once("tauri::generate_handler![")
            .expect("invoke handler list should exist")
            .1
            .split_once("])")
            .expect("invoke handler list should be closed")
            .0;
        let acl = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/permissions/account-commands.toml"
        ));
        let allowed_commands = acl
            .lines()
            .filter_map(|line| {
                line.trim()
                    .trim_end_matches(',')
                    .strip_prefix('"')?
                    .strip_suffix('"')
            })
            .collect::<Vec<_>>();

        for command in handler_block
            .split(',')
            .map(str::trim)
            .filter(|command| !command.is_empty())
        {
            assert!(
                allowed_commands.contains(&command),
                "registered Tauri command {command} is missing from account-commands ACL"
            );
        }
    }

    #[test]
    fn node_binary_resolution_prefers_an_existing_absolute_candidate() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("missing-node");
        let installed = dir.path().join("node");
        fs::write(&installed, "test node").unwrap();

        assert_eq!(
            resolve_node_binary(&[missing, installed.clone()]),
            installed
        );
        assert_eq!(resolve_node_binary(&[]), PathBuf::from("node"));
    }

    #[test]
    fn export_json_file_name_uses_only_the_account_name_without_extension() {
        assert_eq!(
            safe_json_component("barkley@example.com"),
            "barkley@example.com"
        );
        assert_eq!(safe_json_component("../unsafe/account"), "unsafe_account");
    }
}
