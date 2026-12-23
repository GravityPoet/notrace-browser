//! The same native process inventory drives seat checks and the Picker's
//! recovery action. Window counts do not describe Chromium's lifetime on Mac.

use crate::{CloakConfig, Result};
use serde::Serialize;
use std::path::Path;

pub(crate) struct AuthBrowserState {
    pub running: bool,
    pub has_window: Option<bool>,
}

pub(crate) fn auth_browser_state(
    pid: u32,
    binary: &Path,
    profile: &Path,
) -> Result<AuthBrowserState> {
    platform::auth_state(pid, binary, profile)
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct BrowserProcessStatus {
    pub browser_count: usize,
    pub helper_count: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ForceCloseResult {
    pub closed: usize,
    pub force_killed: usize,
    pub remaining: usize,
    pub seats: Option<SeatUsage>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SeatUsage {
    pub active: u32,
    pub limit: Option<u32>,
}

pub fn browser_process_status(config: &CloakConfig) -> Result<BrowserProcessStatus> {
    platform::status(config)
}

/// Query the uncached upstream seat count without exposing the license key.
/// `None` means the key is unavailable or the service could not answer.
pub fn license_session_status(config: &CloakConfig) -> Option<SeatUsage> {
    let browser = crate::resolve_browser(config).ok()?;
    if !crate::is_keyed_browser_binary(&browser.binary) {
        return None;
    }
    crate::resolve_cloakbrowser_license_key(&config.cloakbrowser_root)
        .and_then(|key| crate::license::query_session_seats(key.as_str()))
        .map(|seats| SeatUsage {
            active: seats.active,
            limit: seats.limit,
        })
}

fn query_seats_after_close(config: &CloakConfig, closed_any: bool) -> Option<SeatUsage> {
    let mut seats = license_session_status(config)?;
    if !closed_any {
        return Some(seats);
    }
    // A clean SIGTERM shutdown releases the upstream seat as the browser exits,
    // but server-side state can lag by a fraction of a second over slow routes.
    // Give the release a short bounded window before reporting a stale seat.
    for _ in 0..3 {
        if seats.limit.is_none_or(|limit| seats.active < limit) {
            return Some(seats);
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
        match license_session_status(config) {
            Some(next) => seats = next,
            None => return Some(seats),
        }
    }
    Some(seats)
}

pub fn force_close_all_browsers(config: &CloakConfig) -> Result<ForceCloseResult> {
    let mut result = platform::close_all(config)?;
    if result.remaining == 0 {
        result.seats = query_seats_after_close(config, result.closed > 0);
    }
    Ok(result)
}

/// Close managed Chromium instances whose last native window has disappeared.
/// Hidden, minimized and off-screen windows still count as live windows and are
/// left alone. This is the normal-exit cleanup path used before seat polling.
pub fn close_browsers_without_windows(config: &CloakConfig) -> Result<ForceCloseResult> {
    let mut result = platform::close_browsers_without_windows(config)?;
    if result.closed > 0 && result.remaining == 0 {
        result.seats = query_seats_after_close(config, true);
    }
    Ok(result)
}

pub fn close_account_browser(config: &CloakConfig, name: &str) -> Result<ForceCloseResult> {
    crate::validate_account_name(name)?;
    let profile_path = config.profile_dir(name);
    close_profile_browsers(config, &profile_path)
}

pub(crate) fn close_profile_browsers(
    config: &CloakConfig,
    profile_path: &Path,
) -> Result<ForceCloseResult> {
    platform::close_profile(config, profile_path)
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use std::collections::HashSet;
    use std::ffi::OsStr;
    use std::io;
    use std::mem::size_of;
    use std::os::unix::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use std::thread;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    const PRIMARY_GRACEFUL_TIMEOUT: Duration = Duration::from_secs(6);
    const HELPER_GRACEFUL_TIMEOUT: Duration = Duration::from_secs(2);
    const WINDOWLESS_STARTUP_GRACE: Duration = Duration::from_secs(3);
    const NO_STARTUP_WINDOW_GRACE: Duration = Duration::from_secs(15);

    #[derive(Debug, Clone, PartialEq, Eq, Hash)]
    struct BrowserProcess {
        pid: i32,
        executable: PathBuf,
        primary: bool,
        profile: Option<String>,
        no_startup_window: bool,
        code_sign_cleanup: bool,
    }

    struct Scope {
        root: PathBuf,
        custom_binary: Option<PathBuf>,
        profiles: Vec<String>,
        include_bare: bool,
        include_all_under_root: bool,
    }

    impl Scope {
        fn collect_account_profiles(config: &CloakConfig) -> Vec<String> {
            let mut seen = HashSet::new();
            let mut profiles = Vec::new();
            for entry in std::fs::read_dir(&config.account_base)
                .into_iter()
                .flatten()
                .flatten()
            {
                let path = entry.path();
                let raw_needle = crate::user_data_dir_needle(&path);
                if seen.insert(raw_needle.clone()) {
                    profiles.push(raw_needle);
                }
                let real_path = crate::real_browser_path(path);
                let real_needle = crate::user_data_dir_needle(&real_path);
                if seen.insert(real_needle.clone()) {
                    profiles.push(real_needle);
                }
            }
            profiles
        }

        fn new(config: &CloakConfig) -> Self {
            let root = crate::real_browser_path(config.cloakbrowser_root.clone());
            let custom_binary = crate::resolve_browser(config)
                .ok()
                .map(|resolved| resolved.binary)
                .filter(|binary| !binary.starts_with(&root));
            let profiles = Self::collect_account_profiles(config);
            Self {
                root,
                custom_binary,
                profiles,
                include_bare: true,
                include_all_under_root: false,
            }
        }

        /// Explicit force-close scope: every current-user Chromium binary and
        /// helper running from `config.cloakbrowser_root` shares this runtime's
        /// license key and seat pool, including bare launches, deleted/renamed
        /// profiles, and stuck audit profiles.
        fn all_under_root(config: &CloakConfig) -> Self {
            let mut scope = Self::new(config);
            scope.include_all_under_root = true;
            scope
        }

        fn for_profile(config: &CloakConfig, profile_path: &Path) -> Self {
            let root = crate::real_browser_path(config.cloakbrowser_root.clone());
            let custom_binary = crate::resolve_browser(config)
                .ok()
                .map(|resolved| resolved.binary)
                .filter(|binary| !binary.starts_with(&root));
            let mut profiles = vec![crate::user_data_dir_needle(profile_path)];
            let real_profile = crate::real_browser_path(profile_path.to_path_buf());
            let real_needle = crate::user_data_dir_needle(&real_profile);
            if real_needle != profiles[0] {
                profiles.push(real_needle);
            }
            Self {
                root,
                custom_binary,
                profiles,
                include_bare: false,
                include_all_under_root: false,
            }
        }

        fn classify(&self, executable: &Path) -> Option<bool> {
            if !executable.starts_with(&self.root) {
                return None;
            }
            let bundle = executable.ancestors().find(|path| {
                path.extension() == Some(OsStr::new("app"))
                    && path
                        .file_name()
                        .is_some_and(|name| name.to_string_lossy().starts_with("Chromium"))
            })?;
            if !bundle.starts_with(&self.root) {
                return None;
            }
            let primary = bundle.file_name() == Some(OsStr::new("Chromium.app"))
                && executable == bundle.join("Contents/MacOS/Chromium");
            let helper = bundle
                .file_name()
                .is_some_and(|name| name.to_string_lossy().starts_with("Chromium Helper"));
            (primary || helper).then_some(primary)
        }

        fn classify_command(&self, executable: &Path, command: &str) -> Option<bool> {
            let matched_profile = self
                .profiles
                .iter()
                .find(|profile| crate::command_line_mentions_user_data_dir(command, profile))
                .cloned();
            let managed_profile = matched_profile.is_some();
            if let Some(primary) = self.classify(executable) {
                // Explicit force-close covers every Chromium process running
                // from our runtime root so no orphaned/temp/deleted profile can
                // keep holding the shared seat. Background status/windowless
                // cleanup remains restricted to managed profiles + bare launches.
                // Never classify by command text alone: scripts may contain
                // browser paths.
                return (self.include_all_under_root
                    || managed_profile
                    || (self.include_bare && !command.contains("--user-data-dir=")))
                .then_some(primary);
            }
            (managed_profile
                && self.custom_binary.as_deref() == Some(executable)
                && !command.contains(" --type="))
            .then_some(true)
        }
    }

    fn executable_for_pid(pid: i32) -> Option<PathBuf> {
        let mut buffer = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        // The buffer has the size required by libproc and remains live for the call.
        let length =
            unsafe { libc::proc_pidpath(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
        if length <= 0 {
            return None;
        }
        let end = buffer
            .iter()
            .position(|byte| *byte == 0)
            .unwrap_or(length as usize);
        Some(PathBuf::from(OsStr::from_bytes(&buffer[..end])))
    }

    pub(super) fn auth_state(pid: u32, binary: &Path, profile: &Path) -> Result<AuthBrowserState> {
        let matching_process = i32::try_from(pid)
            .ok()
            .filter(|pid| *pid > 1)
            .is_some_and(|pid| {
                executable_for_pid(pid).as_ref() == Some(&crate::real_browser_path(binary.into()))
            });
        let running = matching_process && crate::running_browser_pid(binary, profile)? == Some(pid);
        Ok(AuthBrowserState {
            running,
            has_window: running.then(|| auth_window_exists(pid)).flatten(),
        })
    }

    fn auth_window_exists(pid: u32) -> Option<bool> {
        use core_foundation::array::CFArray;
        use core_foundation::base::{CFType, TCFType};
        use core_foundation::dictionary::CFDictionary;
        use core_foundation::number::CFNumber;
        use core_foundation::string::CFString;
        use core_graphics::window::{copy_window_info, kCGNullWindowID, kCGWindowListOptionAll};

        fn number(dictionary: &CFDictionary<CFString, CFType>, key: &str) -> Option<f64> {
            dictionary
                .find(CFString::new(key))?
                .downcast::<CFNumber>()?
                .to_f64()
        }
        // Include offscreen windows: minimizing, hiding or switching Spaces is
        // not cancellation. Only PID/layer/bounds are inspected, never titles.
        let array = copy_window_info(kCGWindowListOptionAll, kCGNullWindowID)?;
        // SAFETY: CGWindowListCopyWindowInfo returns an array of CFDictionary
        // objects with documented CFString keys and CFType values. This wrapper
        // retains the array; every value is type-checked before use.
        let windows: CFArray<CFDictionary<CFString, CFType>> =
            unsafe { CFArray::wrap_under_get_rule(array.as_concrete_TypeRef()) };
        Some(windows.iter().any(|window| {
            if number(&window, "kCGWindowOwnerPID") != Some(f64::from(pid))
                || number(&window, "kCGWindowLayer") != Some(0.0)
            {
                return false;
            }
            let Some(bounds) = window
                .find(CFString::new("kCGWindowBounds"))
                .and_then(|value| value.downcast::<CFDictionary>())
            else {
                return false;
            };
            // SAFETY: the documented bounds dictionary uses CFString keys;
            // number() validates each value as a CFNumber before reading it.
            let bounds: CFDictionary<CFString, CFType> =
                unsafe { CFDictionary::wrap_under_get_rule(bounds.as_concrete_TypeRef()) };
            number(&bounds, "Width").is_some_and(|width| width >= 100.0)
                && number(&bounds, "Height").is_some_and(|height| height >= 100.0)
        }))
    }

    fn scan(scope: &Scope) -> Result<Vec<BrowserProcess>> {
        let output = Command::new("/bin/ps")
            .args(["ax", "-o", "pid=,uid=,stat="])
            .output()?;
        if !output.status.success() {
            return Err(io::Error::other("无法读取本机浏览器进程状态").into());
        }
        // geteuid has no preconditions; the action only controls this user's processes.
        let uid = unsafe { libc::geteuid() };
        let mut processes = Vec::new();
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            let mut fields = line.split_whitespace();
            let Some(pid) = fields.next().and_then(|value| value.parse::<i32>().ok()) else {
                continue;
            };
            let owner = fields.next().and_then(|value| value.parse::<u32>().ok());
            let state = fields.next().unwrap_or_default();
            if pid <= 1
                || pid == std::process::id() as i32
                || owner != Some(uid)
                || state.starts_with('Z')
            {
                continue;
            }
            let Some(executable) = executable_for_pid(pid) else {
                continue;
            };
            if scope.classify(&executable).is_none()
                && scope.custom_binary.as_ref() != Some(&executable)
            {
                continue;
            }
            let command = Command::new("/bin/ps")
                .args(["-ww", "-p", &pid.to_string(), "-o", "command="])
                .output()?;
            if !command.status.success() {
                continue;
            }
            let command = String::from_utf8_lossy(&command.stdout);
            let Some(primary) = scope.classify_command(&executable, &command) else {
                continue;
            };
            let profile = scope
                .profiles
                .iter()
                .find(|profile| crate::command_line_mentions_user_data_dir(&command, profile))
                .cloned();
            processes.push(BrowserProcess {
                pid,
                executable,
                primary,
                profile,
                no_startup_window: command.contains("--no-startup-window"),
                code_sign_cleanup: command.contains("--type=code-sign-clone-cleanup"),
            });
        }
        Ok(processes)
    }

    fn process_age(pid: i32) -> Option<Duration> {
        let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
        let written = unsafe {
            libc::proc_pidinfo(
                pid,
                libc::PROC_PIDTBSDINFO,
                0,
                (&mut info as *mut libc::proc_bsdinfo).cast(),
                size_of::<libc::proc_bsdinfo>() as libc::c_int,
            )
        };
        if written != size_of::<libc::proc_bsdinfo>() as libc::c_int {
            return None;
        }
        let started = UNIX_EPOCH
            .checked_add(Duration::new(
                info.pbi_start_tvsec,
                (info.pbi_start_tvusec as u32).saturating_mul(1000),
            ))?;
        Some(
            SystemTime::now()
                .duration_since(started)
                .unwrap_or(Duration::ZERO),
        )
    }

    fn is_finished_launching(pid: i32) -> bool {
        objc2_app_kit::NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
            .map_or(true, |app| app.isFinishedLaunching())
    }

    pub(super) fn status(config: &CloakConfig) -> Result<BrowserProcessStatus> {
        let processes = scan(&Scope::new(config))?;
        Ok(BrowserProcessStatus {
            browser_count: processes.iter().filter(|process| process.primary).count(),
            helper_count: processes
                .iter()
                .filter(|process| !process.primary && !process.code_sign_cleanup)
                .count(),
        })
    }

    fn signal(process: &BrowserProcess, force: bool) -> Result<()> {
        // Revalidate the executable before every signal, including escalation.
        if executable_for_pid(process.pid).as_ref() != Some(&process.executable) {
            return Ok(());
        }
        // Always send POSIX SIGTERM (not NSRunningApplication::terminate) for
        // graceful Chromium shutdown on macOS:
        // 1. When all windows were closed via red X / Cmd+W, AppKit's
        //    kAEQuitApplication hits Chromium's windowless fast-exit path
        //    (~200ms) and skips CloakBrowser's license seat release, stranding
        //    the upstream seat until lease timeout.
        // 2. When a page holds a beforeunload handler, AppKit's quit stalls on
        //    a modal sheet until SIGKILL escalation, also stranding the seat.
        // SIGTERM runs Chromium's GracefulShutdownHandler in every state
        // (open window, windowless, beforeunload), flushes profile state, and
        // releases the upstream seat immediately (~0.4-0.5s).
        let result = unsafe {
            libc::kill(
                process.pid,
                if force { libc::SIGKILL } else { libc::SIGTERM },
            )
        };
        if result != 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(libc::ESRCH) {
                return Err(error.into());
            }
        }
        Ok(())
    }

    fn wait_for_exit(scope: &Scope, timeout: Duration) -> Result<Vec<BrowserProcess>> {
        let deadline = Instant::now() + timeout;
        loop {
            let remaining = scan(scope)?;
            if remaining.is_empty() || Instant::now() >= deadline {
                return Ok(remaining);
            }
            thread::sleep(Duration::from_millis(100));
        }
    }

    fn close_scope(scope: &Scope) -> Result<ForceCloseResult> {
        let initial = scan(scope)?;
        let mut seen: HashSet<_> = initial.iter().cloned().collect();
        // Let the primary application save state and release its license first.
        // Orphan helpers are also closed when no primary remains.
        let has_primary = initial.iter().any(|process| process.primary);
        for process in &initial {
            if process.primary || (!has_primary && !process.code_sign_cleanup) {
                signal(process, false)?;
            }
        }
        let graceful_timeout = if has_primary {
            PRIMARY_GRACEFUL_TIMEOUT
        } else {
            HELPER_GRACEFUL_TIMEOUT
        };
        let stubborn = wait_for_exit(scope, graceful_timeout)?;
        seen.extend(stubborn.iter().cloned());
        for process in &stubborn {
            if !process.code_sign_cleanup {
                signal(process, true)?;
            }
        }
        let remaining = wait_for_exit(scope, HELPER_GRACEFUL_TIMEOUT)?;
        let remaining_blocking: Vec<_> = remaining
            .into_iter()
            .filter(|process| !process.code_sign_cleanup)
            .collect();
        Ok(ForceCloseResult {
            closed: seen
                .iter()
                .filter(|process| !process.code_sign_cleanup && !remaining_blocking.contains(process))
                .count(),
            force_killed: stubborn
                .iter()
                .filter(|process| !process.code_sign_cleanup && !remaining_blocking.contains(process))
                .count(),
            remaining: remaining_blocking.len(),
            seats: None,
        })
    }

    pub(super) fn close_all(config: &CloakConfig) -> Result<ForceCloseResult> {
        close_scope(&Scope::all_under_root(config))
    }

    fn wait_for_targets(
        scope: &Scope,
        targets: &[BrowserProcess],
        timeout: Duration,
    ) -> Result<Vec<BrowserProcess>> {
        let deadline = Instant::now() + timeout;
        loop {
            let current = scan(scope)?;
            let remaining = current
                .into_iter()
                .filter(|process| targets.iter().any(|target| target.pid == process.pid))
                .collect::<Vec<_>>();
            if remaining.is_empty() || Instant::now() >= deadline {
                return Ok(remaining);
            }
            thread::sleep(Duration::from_millis(100));
        }
    }

    pub(super) fn close_browsers_without_windows(
        config: &CloakConfig,
    ) -> Result<ForceCloseResult> {
        close_browsers_without_windows_with_min_age(config, WINDOWLESS_STARTUP_GRACE)
    }

    fn close_browsers_without_windows_with_min_age(
        config: &CloakConfig,
        min_age: Duration,
    ) -> Result<ForceCloseResult> {
        let scope = Scope::new(config);
        let initial = scan(&scope)?;
        let orphaned = initial
            .iter()
            .filter(|process| {
                if !process.primary {
                    return false;
                }
                if !is_finished_launching(process.pid) {
                    return false;
                }
                if !min_age.is_zero() {
                    let required_age = if process.no_startup_window {
                        min_age.max(NO_STARTUP_WINDOW_GRACE)
                    } else {
                        min_age
                    };
                    if !process_age(process.pid).is_some_and(|age| age >= required_age) {
                        return false;
                    }
                }
                auth_window_exists(process.pid as u32) == Some(false)
            })
            .cloned()
            .collect::<Vec<_>>();
        if orphaned.is_empty() {
            return Ok(ForceCloseResult {
                closed: 0,
                force_killed: 0,
                remaining: 0,
                seats: None,
            });
        }

        let mut seen = HashSet::new();
        for process in &orphaned {
            seen.insert(process.clone());
            signal(process, false)?;
        }
        let stubborn = wait_for_targets(&scope, &orphaned, PRIMARY_GRACEFUL_TIMEOUT)?;
        for process in &stubborn {
            signal(process, true)?;
        }
        let remaining_primary = wait_for_targets(&scope, &stubborn, HELPER_GRACEFUL_TIMEOUT)?;

        // A Chromium helper can outlive its primary process. Reap only helpers
        // tied to the profiles whose primary window was already confirmed gone,
        // plus bare helpers when a bare primary was reaped and none remains.
        let orphaned_profiles = orphaned
            .iter()
            .filter_map(|process| process.profile.clone())
            .collect::<HashSet<_>>();
        let reaped_bare_primary = orphaned.iter().any(|process| process.profile.is_none());
        let post_scan = scan(&scope)?;
        let bare_primary_alive = post_scan
            .iter()
            .any(|process| process.primary && process.profile.is_none());
        let helpers = post_scan
            .into_iter()
            .filter(|process| {
                !process.primary
                    && !process.code_sign_cleanup
                    && (process
                        .profile
                        .as_ref()
                        .is_some_and(|profile| orphaned_profiles.contains(profile))
                        || (reaped_bare_primary && !bare_primary_alive && process.profile.is_none()))
            })
            .collect::<Vec<_>>();
        for process in &helpers {
            seen.insert(process.clone());
            signal(process, false)?;
        }
        let stubborn_helpers = wait_for_targets(&scope, &helpers, HELPER_GRACEFUL_TIMEOUT)?;
        for process in &stubborn_helpers {
            signal(process, true)?;
        }
        let remaining_helpers =
            wait_for_targets(&scope, &stubborn_helpers, HELPER_GRACEFUL_TIMEOUT)?;

        let remaining = remaining_primary.len() + remaining_helpers.len();
        let force_killed = stubborn.len() - remaining_primary.len()
            + stubborn_helpers.len()
            - remaining_helpers.len();
        Ok(ForceCloseResult {
            closed: seen.len() - remaining,
            force_killed,
            remaining,
            seats: None,
        })
    }

    pub(super) fn close_profile(
        config: &CloakConfig,
        profile_path: &Path,
    ) -> Result<ForceCloseResult> {
        close_scope(&Scope::for_profile(config, profile_path))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn scope_matches_old_binaries_and_orphan_helpers_but_excludes_other_apps() {
            let scope = Scope {
                root: PathBuf::from("/tmp/cloak"),
                custom_binary: None,
                profiles: vec![],
                include_bare: true,
                include_all_under_root: false,
            };
            assert_eq!(
                scope.classify(Path::new(
                    "/tmp/cloak/chromium-150/Chromium.app/Contents/MacOS/Chromium"
                )),
                Some(true)
            );
            assert_eq!(scope.classify(Path::new("/tmp/cloak/chromium-151-notrace/Chromium.app/Contents/Frameworks/Chromium Helper.app/Contents/MacOS/Chromium Helper")), Some(false));
            assert_eq!(
                scope.classify(Path::new(
                    "/tmp/cloak-other/Chromium.app/Contents/MacOS/Chromium"
                )),
                None
            );
            assert_eq!(
                scope.classify(Path::new(
                    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
                )),
                None
            );
            assert_eq!(scope.classify(Path::new("/tmp/cloak/updater")), None);
        }

        #[test]
        fn scope_includes_bare_runtime_but_excludes_external_profiles_and_path_text() {
            let binary = Path::new("/tmp/cloak/chromium-test/Chromium.app/Contents/MacOS/Chromium");
            let scope = Scope {
                root: PathBuf::from("/tmp/cloak"),
                custom_binary: None,
                profiles: vec![crate::user_data_dir_needle(Path::new("/tmp/accounts/work"))],
                include_bare: true,
                include_all_under_root: false,
            };
            assert_eq!(
                scope.classify_command(binary, &binary.to_string_lossy()),
                Some(true)
            );
            assert_eq!(
                scope.classify_command(
                    binary,
                    "Chromium --user-data-dir=/tmp/accounts/work --fingerprint=12345"
                ),
                Some(true)
            );
            assert_eq!(
                scope.classify_command(binary, "Chromium --user-data-dir=/tmp/accounts/work-other"),
                None
            );
            assert_eq!(
                scope.classify_command(Path::new("/bin/sh"), &binary.to_string_lossy()),
                None
            );

            let force_scope = Scope {
                include_all_under_root: true,
                ..scope
            };
            assert_eq!(
                force_scope
                    .classify_command(binary, "Chromium --user-data-dir=/tmp/accounts/work-other"),
                Some(true)
            );
            assert_eq!(
                force_scope.classify_command(Path::new("/bin/sh"), &binary.to_string_lossy()),
                None
            );
        }

        struct ChildGuard(std::process::Child);
        impl Drop for ChildGuard {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }

        #[test]
        fn auth_window_inventory_distinguishes_hidden_minimized_closed_and_unrelated_processes() {
            use std::io::{BufRead, BufReader, Write};
            use std::process::Stdio;
            use std::sync::mpsc;

            let directory = tempfile::tempdir().unwrap();
            let source = directory.path().join("auth-window.m");
            let browser_root = directory.path().join("browser");
            let binary = browser_root.join("chromium-test/Chromium.app/Contents/MacOS/Chromium");
            std::fs::create_dir_all(binary.parent().unwrap()).unwrap();
            std::fs::write(
                &source,
                include_str!("../../../packaging/auth-browser-window-fixture.m"),
            )
            .unwrap();
            assert!(Command::new("/usr/bin/xcrun")
                .args(["clang", "-framework", "AppKit", "-fblocks"])
                .arg(&source)
                .arg("-o")
                .arg(&binary)
                .status()
                .unwrap()
                .success());
            let account_base = directory.path().join("accounts");
            let profile = account_base.join("profile");
            std::fs::create_dir_all(&profile).unwrap();
            let mut child = ChildGuard(
                Command::new(&binary)
                    .arg(format!("--user-data-dir={}", profile.display()))
                    .env_remove("CLOAK_AUTH_TEST_TIMED")
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .spawn()
                    .unwrap(),
            );
            let stdout = child.0.stdout.take().unwrap();
            let (sender, receiver) = mpsc::channel();
            let reader = thread::spawn(move || {
                for line in BufReader::new(stdout).lines() {
                    if sender.send(line.unwrap()).is_err() {
                        break;
                    }
                }
            });
            assert_eq!(
                receiver.recv_timeout(Duration::from_secs(10)).unwrap(),
                "ready"
            );
            assert!(auth_state(child.0.id(), &binary, &profile)
                .unwrap()
                .has_window
                .unwrap());
            assert!(
                !auth_state(child.0.id(), Path::new("/bin/sleep"), &profile)
                    .unwrap()
                    .running
            );
            assert!(
                !auth_state(
                    child.0.id(),
                    &binary,
                    &directory.path().join("other-profile")
                )
                .unwrap()
                .running
            );
            for action in ["minimize", "show", "hide", "show", "close"] {
                writeln!(child.0.stdin.as_mut().unwrap(), "{action}").unwrap();
                assert_eq!(
                    receiver.recv_timeout(Duration::from_secs(10)).unwrap(),
                    action
                );
                let state = auth_state(child.0.id(), &binary, &profile).unwrap();
                if action == "close" {
                    let deadline = Instant::now() + Duration::from_secs(3);
                    let mut closed = false;
                    while Instant::now() < deadline {
                        let current = auth_state(child.0.id(), &binary, &profile).unwrap();
                        if !current.running || current.has_window == Some(false) {
                            closed = true;
                            break;
                        }
                        thread::sleep(Duration::from_millis(100));
                    }
                    assert!(closed, "native window did not disappear after close");
                } else {
                    assert!(
                        state.running,
                        "native process must remain alive after {action}"
                    );
                    assert_eq!(
                        state.has_window,
                        Some(true),
                        "native window state after {action}"
                    );
                }
            }
            let config = CloakConfig {
                repo_root: directory.path().into(),
                account_base,
                extension_source: directory.path().join("extension"),
                cloakbrowser_root: browser_root,
            };
            // A fresh process inside the startup grace period must not be
            // reaped prematurely while its first window may still be opening.
            let skipped =
                close_browsers_without_windows_with_min_age(&config, Duration::from_secs(60))
                    .unwrap();
            assert_eq!(skipped.closed, 0, "fresh process must respect startup grace");

            let result =
                close_browsers_without_windows_with_min_age(&config, Duration::ZERO).unwrap();
            assert_eq!(result.closed, 1, "closed native window should reap Chromium");
            assert_eq!(result.force_killed, 0, "graceful SIGTERM should suffice");
            assert_eq!(result.remaining, 0);
            let _ = child.0.kill();
            let _ = child.0.wait();
            reader.join().unwrap();
            assert!(!auth_state(child.0.id(), &binary, &profile).unwrap().running);
        }

        #[test]
        fn closes_real_processes_and_reopens_without_touching_unrelated_processes() {
            let dir = tempfile::tempdir().unwrap();
            let binary = dir
                .path()
                .join("chromium-test/Chromium.app/Contents/MacOS/Chromium");
            std::fs::create_dir_all(binary.parent().unwrap()).unwrap();
            let source = dir.path().join("fixture.c");
            std::fs::write(&source, "#include <signal.h>\n#include <string.h>\n#include <unistd.h>\nint main(int argc, char **argv) { if (argc > 1 && strcmp(argv[1], \"ignore-term\") == 0) signal(SIGTERM, SIG_IGN); for (;;) pause(); }\n").unwrap();
            let compiler = std::env::var_os("CC").unwrap_or_else(|| "cc".into());
            assert!(Command::new(compiler)
                .arg(&source)
                .arg("-o")
                .arg(&binary)
                .status()
                .unwrap()
                .success());
            let mut unrelated = ChildGuard(Command::new("/bin/sleep").arg("30").spawn().unwrap());
            let config = CloakConfig {
                repo_root: dir.path().into(),
                account_base: dir.path().join("accounts"),
                extension_source: dir.path().join("extension"),
                cloakbrowser_root: dir.path().into(),
            };
            for (force, bare) in [(false, false), (true, false), (false, true), (true, true)] {
                let helper = dir.path().join("chromium-test/Chromium.app/Contents/Frameworks/Chromium Helper.app/Contents/MacOS/Chromium Helper");
                if force {
                    std::fs::create_dir_all(helper.parent().unwrap()).unwrap();
                    std::fs::copy(&binary, &helper).unwrap();
                }
                let mut command = Command::new(if force { &helper } else { &binary });
                if force {
                    command.arg("ignore-term");
                }
                let profile = dir.path().join("accounts/work");
                std::fs::create_dir_all(&profile).unwrap();
                if !bare {
                    command.arg(format!("--user-data-dir={}", profile.display()));
                }
                let mut browser = ChildGuard(command.spawn().unwrap());
                thread::sleep(Duration::from_millis(100));
                let status = status(&config).unwrap();
                assert_eq!(status.browser_count + status.helper_count, 1);
                let result = close_all(&config).unwrap();
                browser.0.wait().unwrap();
                assert_eq!(result.remaining, 0);
                assert_eq!(result.closed, 1);
                assert!(result.force_killed <= 1);
                assert!(unrelated.0.try_wait().unwrap().is_none());
            }
            assert_eq!(close_all(&config).unwrap().closed, 0);
        }

        #[test]
        fn single_profile_scope_excludes_other_profiles_and_bare_launches() {
            let binary = Path::new("/tmp/cloak/chromium-test/Chromium.app/Contents/MacOS/Chromium");
            let helper = Path::new("/tmp/cloak/chromium-test/Chromium.app/Contents/Frameworks/Chromium Helper.app/Contents/MacOS/Chromium Helper");
            let scope = Scope {
                root: PathBuf::from("/tmp/cloak"),
                custom_binary: None,
                profiles: vec![crate::user_data_dir_needle(Path::new("/tmp/accounts/work"))],
                include_bare: false,
                include_all_under_root: false,
            };
            assert_eq!(
                scope.classify_command(
                    binary,
                    "Chromium --user-data-dir=/tmp/accounts/work --fingerprint=12345"
                ),
                Some(true)
            );
            assert_eq!(
                scope.classify_command(
                    helper,
                    "Chromium Helper --type=renderer --user-data-dir=/tmp/accounts/work"
                ),
                Some(false)
            );
            assert_eq!(
                scope.classify_command(binary, &binary.to_string_lossy()),
                None
            );
            assert_eq!(
                scope.classify_command(binary, "Chromium --user-data-dir=/tmp/accounts/work-other"),
                None
            );
            assert_eq!(
                scope.classify_command(
                    Path::new("/bin/sh"),
                    "sh --user-data-dir=/tmp/accounts/work"
                ),
                None
            );
        }

        #[test]
        fn close_profile_closes_only_target_account_without_touching_other_accounts_or_bare() {
            let dir = tempfile::tempdir().unwrap();
            let binary = dir
                .path()
                .join("chromium-test/Chromium.app/Contents/MacOS/Chromium");
            let helper = dir.path().join("chromium-test/Chromium.app/Contents/Frameworks/Chromium Helper.app/Contents/MacOS/Chromium Helper");
            std::fs::create_dir_all(binary.parent().unwrap()).unwrap();
            std::fs::create_dir_all(helper.parent().unwrap()).unwrap();
            let source = dir.path().join("fixture.c");
            std::fs::write(&source, "#include <signal.h>\n#include <string.h>\n#include <unistd.h>\nint main(int argc, char **argv) { if (argc > 1 && strcmp(argv[1], \"ignore-term\") == 0) signal(SIGTERM, SIG_IGN); for (;;) pause(); }\n").unwrap();
            let compiler = std::env::var_os("CC").unwrap_or_else(|| "cc".into());
            assert!(Command::new(compiler)
                .arg(&source)
                .arg("-o")
                .arg(&binary)
                .status()
                .unwrap()
                .success());
            std::fs::copy(&binary, &helper).unwrap();

            let config = CloakConfig {
                repo_root: dir.path().into(),
                account_base: dir.path().join("accounts"),
                extension_source: dir.path().join("extension"),
                cloakbrowser_root: dir.path().into(),
            };
            let target_profile = config.profile_dir("target");
            let other_profile = config.profile_dir("other");
            std::fs::create_dir_all(&target_profile).unwrap();
            std::fs::create_dir_all(&other_profile).unwrap();

            let mut target_primary = ChildGuard(
                Command::new(&binary)
                    .arg(format!("--user-data-dir={}", target_profile.display()))
                    .spawn()
                    .unwrap(),
            );
            let mut target_helper = ChildGuard(
                Command::new(&helper)
                    .arg("ignore-term")
                    .arg(format!("--user-data-dir={}", target_profile.display()))
                    .spawn()
                    .unwrap(),
            );
            let mut other_primary = ChildGuard(
                Command::new(&binary)
                    .arg(format!("--user-data-dir={}", other_profile.display()))
                    .spawn()
                    .unwrap(),
            );
            let mut bare_browser = ChildGuard(Command::new(&binary).spawn().unwrap());
            let mut unrelated = ChildGuard(Command::new("/bin/sleep").arg("30").spawn().unwrap());

            thread::sleep(Duration::from_millis(120));
            let result = close_profile(&config, &target_profile).unwrap();
            target_primary.0.wait().unwrap();
            target_helper.0.wait().unwrap();

            assert_eq!(result.remaining, 0);
            assert_eq!(result.closed, 2);
            assert_eq!(result.force_killed, 1);
            assert!(other_primary.0.try_wait().unwrap().is_none());
            assert!(bare_browser.0.try_wait().unwrap().is_none());
            assert!(unrelated.0.try_wait().unwrap().is_none());
        }

        #[test]
        fn force_close_all_reaps_untracked_profile_under_runtime_root_only() {
            let dir = tempfile::tempdir().unwrap();
            let binary = dir
                .path()
                .join("chromium-test/Chromium.app/Contents/MacOS/Chromium");
            std::fs::create_dir_all(binary.parent().unwrap()).unwrap();
            let source = dir.path().join("fixture.c");
            std::fs::write(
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

            let account_base = dir.path().join("accounts");
            std::fs::create_dir_all(&account_base).unwrap();
            let orphaned_profile = dir.path().join("deleted-or-audit-profile");
            std::fs::create_dir_all(&orphaned_profile).unwrap();
            let config = CloakConfig {
                repo_root: dir.path().into(),
                account_base,
                extension_source: dir.path().join("extension"),
                cloakbrowser_root: dir.path().into(),
            };

            let mut orphaned = ChildGuard(
                Command::new(&binary)
                    .arg(format!("--user-data-dir={}", orphaned_profile.display()))
                    .spawn()
                    .unwrap(),
            );
            let mut unrelated = ChildGuard(Command::new("/bin/sleep").arg("30").spawn().unwrap());
            thread::sleep(Duration::from_millis(120));

            // Automatic windowless cleanup leaves external/untracked profiles alone.
            assert_eq!(
                close_browsers_without_windows_with_min_age(&config, Duration::ZERO)
                    .unwrap()
                    .closed,
                0
            );
            assert!(orphaned.0.try_wait().unwrap().is_none());

            // Explicit force-close reaps every Chromium binary inside cloakbrowser_root.
            let result = close_all(&config).unwrap();
            orphaned.0.wait().unwrap();
            assert_eq!(result.closed, 1);
            assert_eq!(result.force_killed, 0);
            assert_eq!(result.remaining, 0);
            assert!(unrelated.0.try_wait().unwrap().is_none());
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::*;
    pub(super) fn auth_state(_: u32, _: &Path, profile: &Path) -> Result<AuthBrowserState> {
        Ok(AuthBrowserState {
            running: crate::account_profile_is_running(profile)?,
            has_window: None,
        })
    }
    pub(super) fn status(_: &CloakConfig) -> Result<BrowserProcessStatus> {
        Err(std::io::Error::other("浏览器进程管理目前仅支持 macOS").into())
    }
    pub(super) fn close_all(_: &CloakConfig) -> Result<ForceCloseResult> {
        Err(std::io::Error::other("浏览器进程管理目前仅支持 macOS").into())
    }
    pub(super) fn close_profile(_: &CloakConfig, _: &Path) -> Result<ForceCloseResult> {
        Err(std::io::Error::other("浏览器进程管理目前仅支持 macOS").into())
    }
    pub(super) fn close_browsers_without_windows(_: &CloakConfig) -> Result<ForceCloseResult> {
        Err(std::io::Error::other("浏览器进程管理目前仅支持 macOS").into())
    }
}
