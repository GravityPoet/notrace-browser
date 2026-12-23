use serde::Serialize;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::Manager;

const REPORT_ENV: &str = "CLOAK_PICKER_NATIVE_E2E_REPORT";

#[derive(Serialize)]
struct NativeE2eReport {
    passed: bool,
    checks: Vec<String>,
    error: Option<String>,
}

pub(crate) fn enabled() -> bool {
    std::env::var_os(REPORT_ENV).is_some()
}

pub(crate) fn schedule(app: tauri::AppHandle) {
    if !enabled() {
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(350));
        let app_for_main_thread = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(window) = app_for_main_thread.get_webview_window("main") {
                if let Err(error) = window.eval(NATIVE_E2E_DRIVER) {
                    let _ =
                        write_report(Vec::new(), Some(format!("注入原生 E2E 驱动失败：{error}")));
                }
            } else {
                let _ = write_report(Vec::new(), Some("原生主窗口不存在".to_string()));
            }
        });
    });
}

pub(crate) fn write_report(checks: Vec<String>, error: Option<String>) -> Result<(), String> {
    let path = report_path()?;
    let report = NativeE2eReport {
        passed: error.is_none(),
        checks,
        error,
    };
    let body = serde_json::to_vec_pretty(&report)
        .map_err(|err| format!("序列化原生 E2E 报告失败：{err}"))?;
    let parent = path
        .parent()
        .ok_or_else(|| "原生 E2E 报告路径缺少父目录".to_string())?;
    fs::create_dir_all(parent).map_err(|err| format!("创建原生 E2E 报告目录失败：{err}"))?;

    let temporary = path.with_extension(format!("json.tmp.{}", std::process::id()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|err| format!("创建原生 E2E 临时报告失败：{err}"))?;
    file.write_all(&body)
        .and_then(|_| file.sync_all())
        .map_err(|err| format!("写入原生 E2E 报告失败：{err}"))?;
    set_private_file(&temporary)?;
    fs::rename(&temporary, &path).map_err(|err| format!("提交原生 E2E 报告失败：{err}"))?;
    sync_directory(parent)?;
    Ok(())
}

fn report_path() -> Result<PathBuf, String> {
    let path = std::env::var_os(REPORT_ENV)
        .map(PathBuf::from)
        .ok_or_else(|| "原生 E2E 模式未启用".to_string())?;
    if !path.is_absolute() || path.extension().and_then(|value| value.to_str()) != Some("json") {
        return Err("原生 E2E 报告必须是绝对 .json 路径".to_string());
    }
    let file_name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default();
    if !file_name.starts_with("cloak-picker-native-e2e-") {
        return Err("原生 E2E 报告文件名不在允许范围内".to_string());
    }
    let temporary_root = fs::canonicalize(std::env::temp_dir())
        .map_err(|err| format!("解析系统临时目录失败：{err}"))?;
    let parent = path
        .parent()
        .ok_or_else(|| "原生 E2E 报告路径缺少父目录".to_string())?;
    let canonical_parent = fs::canonicalize(parent)
        .or_else(|_| {
            fs::create_dir_all(parent)?;
            fs::canonicalize(parent)
        })
        .map_err(|err| format!("解析原生 E2E 报告目录失败：{err}"))?;
    if !canonical_parent.starts_with(&temporary_root) {
        return Err("原生 E2E 报告只能写入系统临时目录".to_string());
    }
    Ok(path)
}

fn set_private_file(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))
            .map_err(|err| format!("设置原生 E2E 报告权限失败：{err}"))?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn sync_directory(path: &Path) -> Result<(), String> {
    use std::ffi::c_int;
    use std::os::fd::AsRawFd;

    const F_FULLFSYNC: c_int = 51;
    unsafe extern "C" {
        fn fcntl(file_descriptor: c_int, command: c_int, ...) -> c_int;
    }

    let directory =
        fs::File::open(path).map_err(|err| format!("打开原生 E2E 报告目录失败：{err}"))?;
    // SAFETY: directory remains open during the call and F_FULLFSYNC takes no
    // third argument. macOS does not support fsync(2) on a directory descriptor.
    if unsafe { fcntl(directory.as_raw_fd(), F_FULLFSYNC) } == -1 {
        return Err(format!(
            "同步原生 E2E 报告目录失败：{}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn sync_directory(path: &Path) -> Result<(), String> {
    fs::File::open(path)
        .and_then(|directory| directory.sync_all())
        .map_err(|err| format!("同步原生 E2E 报告目录失败：{err}"))
}

#[cfg(not(unix))]
fn sync_directory(_: &Path) -> Result<(), String> {
    Ok(())
}

const NATIVE_E2E_DRIVER: &str = r#"
(async () => {
  const checks = [];
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitFor = async (read, label, timeoutMs = 15000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const value = read();
      if (value) return value;
      await sleep(50);
    }
    throw new Error(`等待超时：${label}`);
  };
  const tabKey = (element, key) => element.dispatchEvent(new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
  }));
  const invoke = (command, args) => window.__TAURI_INTERNALS__.invoke(command, args);
  try {
    const search = await waitFor(() => document.querySelector('.globalSearchDock input[aria-label="搜索账号"]'), '全局账号搜索');
    const topbar = document.querySelector('.topbar');
    const workspace = document.querySelector('.workspace');
    const pane = document.querySelector('.accountWorkbench');
    const scroll = pane.querySelector('.workbenchBody');
    const topbarBounds = topbar.getBoundingClientRect();
    const workspaceBounds = workspace.getBoundingClientRect();
    const searchDockBounds = search.closest('.globalSearchDock').getBoundingClientRect();
    const searchBounds = search.getBoundingClientRect();
    if (scroll.getBoundingClientRect().height < 150
        || searchBounds.top < topbarBounds.top - 1
        || searchBounds.bottom > topbarBounds.bottom + 1
        || searchBounds.bottom > workspaceBounds.top + 1) {
      throw new Error('全局搜索未位于顶部工具栏或工作区被裁切');
    }
    if (window.innerWidth > 680) {
      const topbarCenter = topbarBounds.left + topbarBounds.width / 2;
      const searchCenter = searchDockBounds.left + searchDockBounds.width / 2;
      if (Math.abs(searchCenter - topbarCenter) > 20) {
        throw new Error('全局搜索未居中位于顶栏中间上方');
      }
    }
    if (window.innerWidth > 1140) {
      const leadingBounds = topbar.querySelector('.topbarLeading').getBoundingClientRect();
      const actionsBounds = topbar.querySelector('.topActions').getBoundingClientRect();
      if (leadingBounds.right > searchDockBounds.left + 1
          || searchDockBounds.right > actionsBounds.left + 1) {
        throw new Error('全局搜索与两侧工具发生重叠');
      }
    }
    const hit = document.elementFromPoint(searchBounds.x + searchBounds.width / 2, searchBounds.y + searchBounds.height / 2);
    if (hit !== search) throw new Error('共享搜索被其他元素遮挡');
    if (document.querySelectorAll('input[type="search"]').length !== 1 || search.closest('.accountWorkbench') || search.closest('.sidebar')) throw new Error('账号搜索未收敛到全局工具栏');
    const assertSidebarGeometry = (stage) => {
      const headerEl = document.querySelector('.sidebarHeader');
      const viewSwitchEl = document.querySelector('.viewSwitch');
      const authFiltersEl = document.querySelector('.sidebarAuthFilters');
      const groupFilterEl = document.querySelector('.groupFilter');
      const listEl = document.querySelector('.accountList');
      const rHeader = headerEl.getBoundingClientRect();
      const rView = viewSwitchEl.getBoundingClientRect();
      const rAuth = authFiltersEl.getBoundingClientRect();
      const rGroup = groupFilterEl.getBoundingClientRect();
      const rList = listEl.getBoundingClientRect();
      if (rHeader.height < 36 || rView.height < 32 || rAuth.height < 28 || rGroup.height < 28 || rList.height < 120) {
        throw new Error(`左侧栏分区高度异常 (${stage})`);
      }
      if (rHeader.bottom > rView.top + 1
          || rView.bottom > rAuth.top + 1
          || rAuth.bottom > rGroup.top + 1
          || rGroup.bottom > rList.top + 1) {
        throw new Error(`左侧栏分区发生层级覆盖 (${stage})`);
      }
      const firstGroupBtn = groupFilterEl.querySelector('.groupFilterSelect');
      if (firstGroupBtn) {
        const gb = firstGroupBtn.getBoundingClientRect();
        const groupHit = document.elementFromPoint(gb.left + gb.width / 2, gb.top + gb.height / 2);
        if (!firstGroupBtn.contains(groupHit)) {
          throw new Error(`左侧分组筛选按钮被遮挡 (${stage})`);
        }
      }
      const firstRow = listEl.querySelector('.accountRow');
      if (firstRow) {
        const rb = firstRow.getBoundingClientRect();
        if (rb.top < rList.top - 1 || rb.top - rList.top > 96) {
          throw new Error(`账号列表首行位置异常偏移 (${stage}: offset=${Math.round(rb.top - rList.top)})`);
        }
      }
    };
    const firstTool = document.querySelector('#workbench-account-tab');
    if (!firstTool || !document.querySelector('#workbench-broker-tab')) throw new Error('两个账号页签不完整');
    const accountHeader = pane.querySelector('.workbenchAccountHeader');
    const tabBar = pane.querySelector('.workbenchTabBar');
    const serviceRefreshBtn = tabBar?.querySelector('button[aria-label="读取授权状态"]');
    if (!accountHeader || !tabBar || !serviceRefreshBtn || pane.querySelector('.brokerPanelHeader')) {
      throw new Error('右侧工作区顶部未收拢为账号头部与页签工具栏');
    }
    const paneRect = pane.getBoundingClientRect();
    const accountHeaderRect = accountHeader.getBoundingClientRect();
    const tabBarRect = tabBar.getBoundingClientRect();
    const refreshRect = serviceRefreshBtn.getBoundingClientRect();
    if (accountHeaderRect.top - paneRect.top > 4
        || accountHeaderRect.bottom > tabBarRect.top + 1
        || refreshRect.right > tabBarRect.right + 1
        || !serviceRefreshBtn.contains(document.elementFromPoint(refreshRect.left + refreshRect.width / 2, refreshRect.top + refreshRect.height / 2))) {
      throw new Error('右侧账号头部顶部留白过多或页签工具栏被裁切遮挡');
    }
    const visibleRangeTabs = Array.from(document.querySelectorAll('.viewSwitch [role="tab"]'));
    if (visibleRangeTabs.length !== 3 || visibleRangeTabs.some(tab => tab.getBoundingClientRect().bottom > tab.parentElement.getBoundingClientRect().bottom + 1)) {
      throw new Error('全环境、活跃或回收站范围入口被裁切');
    }
    const authFilterButtons = Array.from(document.querySelectorAll('.sidebarAuthFilters button'));
    if (authFilterButtons.length !== 4) throw new Error('授权筛选未收敛到左侧导航');
    const authContainerRect = document.querySelector('.sidebarAuthFilters').getBoundingClientRect();
    if (authFilterButtons.some(btn => {
      const b = btn.getBoundingClientRect();
      return b.right > authContainerRect.right + 1 || b.bottom > authContainerRect.bottom + 1 || btn.scrollWidth > btn.clientWidth + 1;
    })) {
      throw new Error('授权筛选按钮被裁切或截断');
    }
    assertSidebarGeometry('initial');
    checks.push('renewal-pane-visible-search');
    checks.push('sidebar-layout-no-overlap');
    await waitFor(() => document.querySelector('.brokerRow'), '真实 IPC 读取授权列表');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(search, 'native-e2e-account');
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFor(() => document.querySelectorAll('.brokerRow').length === 1 && pane.querySelector('h1')?.textContent === 'native-e2e-account', '搜索精确账号');
    assertSidebarGeometry('single-search-result');
    const authorize = pane.querySelector('.workbenchPrimaryActions .authorizationButton')
      || Array.from(document.querySelectorAll('.brokerRow button')).find(e => e.textContent.trim() === '授权并纳管')
      || Array.from(document.querySelectorAll('.brokerRow button')).find(e => e.textContent.trim() === '重新授权并纳管');
    if (!authorize || authorize.disabled) throw new Error('搜索结果未提供可点击的授权操作');
    authorize.click();
    await waitFor(() => document.querySelector('.brokerRowFeedback[role="alert"]')?.textContent.includes('上游席位已占满'), '浏览器席位错误显示');
    if (authorize.disabled) await waitFor(() => !authorize.disabled, '授权失败后恢复重试');
    checks.push('renewal-search-authorize-seat-error');
    setter.call(search, 'native-e2e-sync-account');
    search.dispatchEvent(new Event('input', { bubbles: true }));
    // React replaces the broker row after every IPC result. Keep a selector
    // instead of retaining the first DOM node; a detached row can still carry
    // the first failure alert even after the retry rendered a clean row.
    const findCurrentSyncRow = () => {
      const rows = document.querySelectorAll('.brokerRow');
      return rows.length === 1 ? rows[0] : null;
    };
    await waitFor(() => {
      const row = findCurrentSyncRow();
      return row?.textContent.includes('待同步新凭据') ? row : null;
    }, '新授权等待手动同步');
    await waitFor(() => findCurrentSyncRow()?.querySelector('.brokerQuotaWindow'), 'Pro 账号周额度进度条');
    const quotaRow = findCurrentSyncRow();
    const quotaCard = quotaRow.querySelector('.brokerQuota');
    const quotaStatus = quotaRow.querySelector('.brokerStatus');
    const quotaProgress = quotaRow.querySelector('[role="progressbar"][aria-label="周额度剩余"]');
    const quotaProgressFill = quotaProgress?.querySelector('span');
    const quotaCardBounds = quotaCard?.getBoundingClientRect();
    const quotaStatusBounds = quotaStatus?.getBoundingClientRect();
    const quotaProgressBounds = quotaProgress?.getBoundingClientRect();
    const quotaProgressFillBounds = quotaProgressFill?.getBoundingClientRect();
    const quotaReset = quotaRow.querySelector('.brokerQuotaWindowReset');
    const resetCredits = quotaRow.querySelector('.brokerQuotaResetCredits');
    const quotaProgressGeometryValid = Boolean(
      quotaProgressBounds && quotaProgressFillBounds
      && quotaProgressBounds.width > 10
      && quotaProgressFillBounds.width > quotaProgressBounds.width * 0.75
      && quotaProgressFillBounds.width < quotaProgressBounds.width,
    );
    if (!quotaCard || quotaRow.querySelectorAll('.brokerQuotaWindow').length !== 1
        || !quotaProgress?.matches('[aria-valuenow="84"]')
        || quotaRow.querySelector('[role="progressbar"][aria-label="5 小时额度剩余"]')
        || !quotaStatus
        || !quotaReset?.textContent.includes('重置时间')
        || !resetCredits?.textContent.includes('主动重置剩余')
        || !resetCredits?.textContent.includes('1 次')
        || quotaCard.compareDocumentPosition(quotaStatus) !== Node.DOCUMENT_POSITION_FOLLOWING
        || !quotaCardBounds || !quotaStatusBounds
        || quotaCardBounds.width <= 10 || quotaCardBounds.bottom > quotaStatusBounds.top + 1
        || !quotaProgressGeometryValid) {
      throw new Error('Pro 账号额度窗口或顺序不符合真实 UI 契约');
    }
    checks.push('native-quota-weekly-only-progress');
    const resetStyle = getComputedStyle(quotaReset);
    if (resetStyle.color !== 'rgb(0, 102, 204)'
        || resetStyle.backgroundColor !== 'rgba(0, 113, 227, 0.1)'
        || !quotaReset.querySelector('svg.lucide-clock3')) {
      throw new Error('正常重置时间必须显示为蓝字浅蓝底时钟，而非告警色');
    }
    for (const [tone, color, background] of [
      ['available', 'rgb(23, 100, 59)', 'rgb(237, 248, 240)'],
      ['empty', 'rgb(180, 35, 24)', 'rgb(255, 241, 240)'],
      ['unavailable', 'rgba(0, 0, 0, 0.58)', 'rgb(238, 238, 239)'],
    ]) {
      const probe = resetCredits.cloneNode(true);
      probe.className = `brokerQuotaResetCredits brokerQuotaResetCredits-${tone}`;
      probe.setAttribute('aria-hidden', 'true');
      probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
      quotaCard.append(probe);
      try {
        const style = getComputedStyle(probe);
        if (style.color !== color || style.backgroundColor !== background) {
          throw new Error(`主动重置次数 ${tone} 的实际状态颜色错误`);
        }
      } finally { probe.remove(); }
    }
    checks.push('native-quota-semantic-colors');
    const resetButton = () => Array.from(findCurrentSyncRow()?.querySelectorAll('button') ?? []).find(button => button.textContent.trim() === '使用重置卡');
    if (!resetButton() || resetButton().disabled) throw new Error('有重置卡时缺少可用的手动入口');
    resetButton().click();
    let resetConfirm = await waitFor(() => document.querySelector('[aria-label="确认使用重置卡"]'), '重置卡账号确认');
    if (!resetConfirm.textContent.includes('native-e2e-sync-account')) throw new Error('重置卡确认账号不匹配');
    Array.from(resetConfirm.querySelectorAll('button')).find(button => button.textContent.trim() === '取消').click();
    await waitFor(() => !document.querySelector('[aria-label="确认使用重置卡"]'), '取消重置卡');
    if (!findCurrentSyncRow()?.querySelector('.brokerQuotaResetCredits')?.textContent.includes('1 次')) throw new Error('取消确认消耗了重置卡');
    resetButton().click();
    resetConfirm = await waitFor(() => document.querySelector('[aria-label="确认使用重置卡"]'), '再次确认重置卡');
    Array.from(resetConfirm.querySelectorAll('button')).find(button => button.textContent.trim() === '确认使用').click();
    await waitFor(() => findCurrentSyncRow()?.querySelector('.brokerQuotaResetCredits')?.textContent.includes('0 次') && resetButton()?.disabled, '兑换后读取真实快照');
    if (!pane.textContent.includes('已使用 1 张重置卡')) throw new Error('重置卡成功结果未显示');
    checks.push('native-quota-reset-confirm-and-refresh');
    const syncButton = (label) => {
      const row = findCurrentSyncRow();
      return row ? Array.from(row.querySelectorAll('button')).find(e => e.textContent.trim() === label) : null;
    };
    const syncErrorAlert = () => Array.from(pane.querySelectorAll('[role="alert"]'))
      .find((alert) => alert.textContent.includes('服务器文件读写失败'));
    if (syncButton('暂停 CPA 同步')) throw new Error('新授权误显示为正在自动同步');
    const readyToSync = await waitFor(() => {
      const button = syncButton('同步到 CPA');
      return button && !button.disabled ? button : null;
    }, '授权结束后恢复同步入口');
    readyToSync.click();
    await waitFor(() => syncButton('同步中…')?.disabled, '显示同步进度');
    await waitFor(() => {
      const button = syncButton('重试同步');
      return button && syncErrorAlert() ? button : null;
    }, '同步失败提供具体原因和重试');
    const retry = await waitFor(() => {
      const button = syncButton('重试同步');
      return button && !button.disabled ? button : null;
    }, '同步失败恢复操作');
    retry.click();
    await waitFor(() => {
      const row = findCurrentSyncRow();
      return syncButton('暂停 CPA 同步')
        && row
        && Array.from(row.querySelectorAll('.brokerStatus > span')).some(e => e.textContent === 'CPA已同步')
        && !syncErrorAlert();
    }, '重试成功后开启自动同步');
    checks.push('cpa-sync-pending-retry-success');
    const pause = await waitFor(() => { const b = syncButton('暂停 CPA 同步'); return b && !b.disabled && b; }, '暂停 CPA 入口可用');
    pause.click();
    const resume = await waitFor(() => { const b = syncButton('同步到 CPA'); return b && !b.disabled && pane.textContent.includes('已暂停 CPA 自动同步，托管对象已移除') && b; }, '暂停后收到移除回执');
    checks.push('cpa-pause-removes-managed-object');
    resume.click();
    await waitFor(() => syncButton('暂停 CPA 同步'), '显式同步重新创建 CPA 对象');
    checks.push('cpa-explicit-sync-recreates-object');
    const cockpitButton = await waitFor(() => {
      const button = syncButton('导入 Cockpit');
      return button && !button.disabled ? button : null;
    }, 'Cockpit 一键导入入口');
    cockpitButton.scrollIntoView({ block: 'nearest' });
    const cockpitBounds = cockpitButton.getBoundingClientRect();
    const bodyBounds = pane.querySelector('.workbenchBody').getBoundingClientRect();
    if (cockpitBounds.width < 100 || cockpitBounds.height < 24
        || cockpitBounds.left < bodyBounds.left || cockpitBounds.right > bodyBounds.right
        || document.elementFromPoint(cockpitBounds.x + cockpitBounds.width / 2, cockpitBounds.y + cockpitBounds.height / 2)?.closest('button') !== cockpitButton) {
      throw new Error('Cockpit 导入按钮被裁切或遮挡');
    }
    if (cockpitButton.textContent.trim() !== '导入 Cockpit') throw new Error('Cockpit 导入入口文案不符合默认导入语义');
    if (Array.from(findCurrentSyncRow().querySelectorAll('.brokerRowActions button')).map(button => button.textContent.trim()).join('|') !== '立即刷新|读取额度|暂停 CPA 同步|导入 Cockpit|导出 JSON') {
      throw new Error('授权操作顺序不符合约定');
    }
    cockpitButton.click();
    const cockpitFailure = await waitFor(() => Array.from(pane.querySelectorAll('[role="alert"]')).find(alert => {
      const text = alert.textContent ?? '';
      // The release runner does not install the optional Cockpit Tools app.
      // Both that explicit environment error and the credential rejection
      // from an installed Cockpit path are valid, recoverable failures.
      return text.includes('授权已失效，需要重新授权') || text.includes('请先安装官方 Cockpit Tools');
    }), 'Cockpit 凭据读取失败提示');
    if (!cockpitFailure) throw new Error('Cockpit 导入失败未提供可恢复的原因');
    await waitFor(() => syncButton('导入 Cockpit') && !syncButton('导入 Cockpit').disabled, 'Cockpit 失败后恢复入口');
    if (pane.textContent.includes('Cockpit 已接收凭据') || pane.textContent.includes('已接收 · 保存待确认')) throw new Error('凭据读取失败被误报为 Cockpit 已接收');
    checks.push('native-cockpit-import-layout-and-order');
    // A context action must not reset the search and replace the targeted row.
    // Open only the confirmation, then cancel; both fixtures stay on disk.
    for (const [name, trashed] of [['native-e2e-account', false], ['native-e2e-sync-account', true]]) {
      setter.call(search, name);
      search.dispatchEvent(new Event('input', { bubbles: true }));
      const row = await waitFor(() => {
        const candidate = document.querySelector(`.accountRow[data-account-name="${name}"]`);
        return candidate?.classList.contains('selected') && pane.querySelector('h1')?.textContent === name ? candidate : null;
      }, '搜索后选中右键目标');
      const list = row.closest('.accountList');
      const scrollTop = list.scrollTop;
      const resultCount = document.querySelectorAll('.accountRow').length;
      const assertContextPreserved = () => {
        const current = document.querySelector(`.accountRow[data-account-name="${name}"]`);
        const rowBounds = row.getBoundingClientRect();
        const listBounds = list.getBoundingClientRect();
        if (search.value !== name || current !== row || !row.classList.contains('selected') || row.hidden
            || document.querySelectorAll('.accountRow').length !== resultCount || list.scrollTop !== scrollTop
            || rowBounds.height <= 0 || rowBounds.bottom <= listBounds.top || rowBounds.top >= listBounds.bottom
            || pane.querySelector('h1')?.textContent !== name) {
          throw new Error('右键菜单或取消彻底删除丢失了搜索、账号行、选中态或列表位置');
        }
      };
      const rowBounds = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: rowBounds.left + 20, clientY: rowBounds.top + 10 }));
      const menu = await waitFor(() => document.querySelector('.accountContextMenu'), '搜索结果右键菜单');
      assertContextPreserved();
      const permanent = Array.from(menu.querySelectorAll('button')).find(button => button.textContent.trim() === '彻底删除');
      if (!permanent || permanent.disabled) throw new Error('搜索结果缺少可用的彻底删除确认入口');
      permanent.click();
      const dialog = await waitFor(() => document.querySelector('[role="alertdialog"]'), '搜索结果删除确认');
      if (!dialog.textContent.includes(name)) throw new Error('搜索结果删除确认绑定了其他账号');
      assertContextPreserved();
      const cancel = Array.from(dialog.querySelectorAll('button')).find(button => button.textContent.trim() === '取消');
      if (!cancel || cancel.disabled) throw new Error('删除确认无法取消');
      cancel.click();
      await waitFor(() => !document.querySelector('[role="alertdialog"]') && document.activeElement === row, '取消后焦点回到原账号');
      assertContextPreserved();
      const accountsOnDisk = await invoke(trashed ? 'list_trashed_accounts' : 'list_accounts');
      if (!accountsOnDisk.some(account => account.name === name && account.trashed === trashed)) {
        throw new Error('仅查看或取消删除确认仍修改了账号数据');
      }
    }
    checks.push('searched-account-context-preserves-selection');
    const verifyHeaderLaunch = async (name, temporary) => {
      setter.call(search, '');
      search.dispatchEvent(new Event('input', { bubbles: true }));
      const row = await waitFor(() => document.querySelector(`.accountRow[data-account-name="${name}"]`), '左侧启动账号');
      row.click();
      const header = document.querySelector('.workbenchAccountHeader');
      const label = temporary ? '临时启动' : '启动';
      const button = await waitFor(() => {
        const candidate = header?.querySelector('.launchButton');
        return header?.querySelector('h1')?.textContent === name && candidate?.textContent.trim() === label && !candidate.disabled ? candidate : null;
      }, '右上角直接启动入口');
      const bounds = button.getBoundingClientRect();
      const headerBounds = header.getBoundingClientRect();
      const actionBounds = header.querySelector('.workbenchAccountActions').getBoundingClientRect();
      const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      if (bounds.right > headerBounds.right || headerBounds.right - actionBounds.right > 30 || bounds.top < headerBounds.top || bounds.bottom > headerBounds.bottom || !button.contains(hit)) {
        throw new Error('右上角启动按钮被裁切、折叠或遮挡');
      }
      if (temporary) {
        const restore = Array.from(header.querySelectorAll('.workbenchAccountActions button')).find(control => control.textContent.trim() === '恢复');
        if (!restore || restore.disabled || restore.closest('details')) throw new Error('临时启动旁没有可见的恢复按钮');
        const restoreBounds = restore.getBoundingClientRect();
        if (restoreBounds.left < bounds.right || restoreBounds.right > headerBounds.right) throw new Error('恢复按钮没有位于临时启动的右边');
        const restoreHit = document.elementFromPoint(restoreBounds.x + restoreBounds.width / 2, restoreBounds.y + restoreBounds.height / 2);
        if (!restore.contains(restoreHit)) throw new Error('恢复按钮被其他元素遮挡');
      }
      button.click();
      await waitFor(() => header.querySelector('.launchStatus')?.textContent.trim() === '启动失败，可重试', '真实启动命令反馈');
      if (temporary) {
        const trashed = await invoke('list_trashed_accounts');
        if (!trashed.some(account => account.name === name)) throw new Error('临时启动恢复了回收站账号');
        const currentRow = await waitFor(() => document.querySelector(`.accountRow[data-account-name="${name}"]`), '启动后的当前账号行');
        const rowBounds = currentRow.getBoundingClientRect();
        currentRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: rowBounds.left + 20, clientY: rowBounds.top + 10 }));
        const menu = await waitFor(() => document.querySelector('.accountContextMenu'), '一级账号右键菜单');
        const restore = Array.from(menu.querySelectorAll('button')).find(control => control.textContent.trim() === '恢复');
        if (!restore || restore.disabled || restore.closest('.accountGroupSubmenu')) throw new Error('恢复未直接显示在一级右键菜单');
        if (!Array.from(menu.querySelectorAll('button')).some(control => control.textContent.trim() === '彻底删除')) throw new Error('回收站右键菜单缺少彻底删除');
        restore.click();
        await waitFor(() => document.querySelector('#cloak-account-active-tab[aria-selected="true"]') && header.querySelector('h1')?.textContent === name && !header.textContent.includes('临时启动'), '从授权页恢复账号并保留选中');
        const restored = await invoke('list_accounts');
        if (!restored.some(account => account.name === name)) throw new Error('账号未实际恢复到活跃列表');
        if (document.querySelector('.brokerAuthStatus')?.textContent.includes('回收站账号')) throw new Error('恢复后授权页仍显示旧回收站状态');
      }
    };
    await verifyHeaderLaunch('native-e2e-account', false);
    document.querySelector('#cloak-account-trash-tab').click();
    await verifyHeaderLaunch('native-e2e-sync-account', true);
    checks.push('renewal-header-active-and-trash-launch');
    document.querySelector('#cloak-account-active-tab').click();
    await waitFor(() => document.querySelector('.accountRow[data-account-name="native-e2e-account"]'), '恢复活跃列表').then(row => row.click());
    firstTool.click();
    await waitFor(() => !document.querySelector('#workbench-details').hidden && document.querySelector('#workbench-authorization').hidden, '共享账号资料页签');
    if (getComputedStyle(document.querySelector('#workbench-authorization')).display !== 'none') throw new Error('授权页没有随页签隐藏');
    if (pane.querySelector('h1')?.textContent !== 'native-e2e-account') throw new Error('切换资料时账号改变');
    if (!document.querySelector('button[aria-label="读取授权状态"]')) throw new Error('资料页没有保留共享状态入口');
    const activeTab = await waitFor(
      () => document.querySelector('#cloak-account-active-tab[aria-selected="true"]'),
      '活跃账号 tab',
    );
    const activePanel = document.getElementById(activeTab.getAttribute('aria-controls'));
    if (!activePanel || activePanel.getAttribute('role') !== 'tabpanel' || activePanel.hidden) {
      throw new Error('活跃账号 tab 的 aria-controls 未指向可见面板');
    }
    checks.push('account-tab-aria-controls');

    activeTab.focus();
    tabKey(activeTab, 'ArrowRight');
    const trashTab = await waitFor(
      () => document.querySelector('#cloak-account-trash-tab[aria-selected="true"]'),
      '回收站键盘切换',
    );
    if (document.activeElement !== trashTab || trashTab.tabIndex !== 0) {
      throw new Error('回收站 tab 未取得 roving focus');
    }
    const trashPanel = document.getElementById(trashTab.getAttribute('aria-controls'));
    if (!trashPanel || trashPanel.hidden) throw new Error('回收站面板未随键盘切换显示');
    checks.push('account-tab-keyboard-focus');

    tabKey(trashTab, 'ArrowLeft');
    await waitFor(
      () => document.querySelector('#cloak-account-active-tab[aria-selected="true"]'),
      '返回活跃账号 tab',
    );
    const pathButton = await waitFor(
      () => document.querySelector('button[aria-label="复制账号目录"]'),
      '账号目录复制按钮',
    );
    const pathValue = pathButton.closest('.infoValueControl')?.querySelector('.infoValue');
    if (!pathValue || !pathValue.title || pathValue.textContent !== pathValue.title) {
      throw new Error('账号目录没有保留完整路径供省略显示和复制');
    }
    const pathStyle = getComputedStyle(pathValue);
    if (pathStyle.textOverflow !== 'ellipsis' || pathStyle.whiteSpace !== 'nowrap'
        || pathValue.scrollWidth <= pathValue.clientWidth) {
      throw new Error('长账号目录没有在真实 WebView 中以省略号收纳');
    }
    checks.push('path-ellipsis-copy-source');
    // Reproduce the hosted macOS WebView behavior where Clipboard API exposes
    // writeText but leaves its promise pending. This forces the native pbcopy
    // bridge instead of allowing a local runner's Clipboard implementation to
    // make the gate pass without exercising the recovery path.
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        Object.defineProperty(navigator.clipboard, 'writeText', {
          configurable: true,
          value: () => new Promise(() => {}),
        });
      } catch (_) {
        try {
          Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { ...navigator.clipboard, writeText: () => new Promise(() => {}) },
          });
        } catch (_) {}
      }
    }
    pathButton.click();
    await waitFor(
      () => pathButton.getAttribute('aria-label') === '已复制账号目录',
      '账号目录复制动作',
    );
    checks.push('path-copy-action');

    const runtimeRow = await waitFor(() => {
      const row = Array.from(document.querySelectorAll('.infoRow')).find(
        (candidate) => candidate.querySelector('.infoLabel')?.textContent?.trim() === '运行时来源',
      );
      return row && row.querySelector('.infoValue')?.textContent?.trim() !== '未解析' ? row : null;
    }, '运行时来源解析完成');
    const runtimeText = runtimeRow.querySelector('.infoValue')?.textContent ?? '';
    const sourceProvenanceValid = runtimeText.includes('上游源缓存') && runtimeText.includes('SHA-256 已验证');
    const fixtureOverrideValid = runtimeText.includes('显式指定的自定义浏览器（不由 current.sha256 管理）');
    if (!sourceProvenanceValid && !fixtureOverrideValid) {
      throw new Error(`运行时来源没有准确显示 provenance：${runtimeText}`);
    }
    checks.push('runtime-source-provenance');

    const closeButton = await waitFor(
      () => document.querySelector('button[aria-label="强制关闭所有 CloakBrowser 窗口"]'),
      '强制关闭所有窗口入口',
    );
    const closeBounds = closeButton.getBoundingClientRect();
    if (closeBounds.width < 60 || closeBounds.right > window.innerWidth || closeBounds.left < 0) {
      throw new Error('强制关闭按钮没有完整显示');
    }
    closeButton.focus();
    closeButton.click();
    await waitFor(
      () => document.body.textContent.includes('本机已无 CloakBrowser 窗口及后台进程') && !closeButton.disabled,
      '原生关闭命令与零进程结果',
    );
    if (!document.querySelector('.browserProcessCount')?.textContent.includes('运行中 0')) {
      throw new Error('关闭后运行状态没有归零');
    }
    checks.push('close-all-native-command');

    const accountRow = document.querySelector('.accountRow[data-account-name="native-e2e-account"]');
    const accountBounds = accountRow.getBoundingClientRect();
    accountRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: accountBounds.left + 20, clientY: accountBounds.top + 10 }));
    const accountMenu = await waitFor(() => document.querySelector('.accountContextMenu'), '紧凑账号菜单');
    const moveGroup = Array.from(accountMenu.querySelectorAll('button')).find(button => button.textContent.trim() === '移动分组');
    if (!moveGroup || document.querySelector('.accountGroupSubmenu')) throw new Error('分组未收纳为子菜单入口');
    moveGroup.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    const groupMenu = await waitFor(() => {
      const menu = document.querySelector('.accountGroupSubmenu');
      return menu && Number(getComputedStyle(menu).opacity) > 0.9 ? menu : null;
    }, '悬停打开分组子菜单');
    const flyoutBounds = groupMenu.getBoundingClientRect();
    if (flyoutBounds.left < 0 || flyoutBounds.top < 0 || flyoutBounds.right > innerWidth || flyoutBounds.bottom > innerHeight) throw new Error('分组子菜单越出窗口');
    const codexGroup = Array.from(groupMenu.querySelectorAll('button')).find(button => button.textContent.trim() === 'codex');
    if (!codexGroup) throw new Error('子菜单缺少实际分组');
    codexGroup.click();
    await waitFor(() => !document.querySelector('.accountContextMenu') && document.querySelector('.accountRow[data-account-name="native-e2e-account"]')?.dataset.accountGroup === 'codex', '右键移动分组完成');
    if (!(await invoke('list_accounts')).some(account => account.name === 'native-e2e-account' && account.group === 'codex')) throw new Error('分组未实际保存');
    if (document.querySelector('.sidebarManageButton')) throw new Error('重复管理入口仍然存在');
    checks.push('account-context-submenu-and-restore');

    const multiSelect = await waitFor(() => {
      const button = document.querySelector('.sidebarSelectButton');
      return button && !button.disabled ? button : null;
    }, '多选入口');
    multiSelect.click();
    await waitFor(() => document.querySelectorAll('.accountRow.selectionMode').length >= 3, '多选账号列表');
    Array.from(document.querySelectorAll('.accountRow.selectionMode')).slice(0, 3).forEach(row => row.click());
    await waitFor(() => document.querySelectorAll('.bulkSelectedPreview li').length === 3, '完整所选账号预览');
    const bulkActions = document.querySelectorAll('.bulkActionButton');
    if (bulkActions.length < 3 || Array.from(bulkActions).some(button => button.getBoundingClientRect().height < 72)) throw new Error('批量操作按钮过小或缺失');
    const exitSelection = Array.from(document.querySelectorAll('.bulkWorkspace button')).find(button => button.textContent.trim() === '退出多选');
    if (!exitSelection) throw new Error('批量工作区没有退出入口');
    exitSelection.click();
    await waitFor(() => !document.querySelector('.bulkWorkspace'), '退出多选');
    checks.push('bulk-workspace-large-actions');

    const visibleTools = Array.from(document.querySelectorAll('.workspaceTool'))
      .filter(button => button.getBoundingClientRect().width > 0 && button.getBoundingClientRect().height > 0)
      .map(button => button.textContent.trim());
    for (const label of ['工作区备份', '管理', '统计']) {
      if (!visibleTools.includes(label)) throw new Error(`首屏工具栏缺少：${label}`);
    }
    checks.push('workspace-tools-visible');

    const visibleWorkspaceButton = Array.from(document.querySelectorAll('.workspaceTool'))
      .find((button) => button.textContent?.includes('工作区备份'));
    const workspaceButton = visibleWorkspaceButton ?? (() => {
      const manageButton = Array.from(document.querySelectorAll('button')).find(
        (button) => button.textContent?.trim().startsWith('管理'),
      );
      if (!manageButton) throw new Error('找不到管理菜单按钮');
      manageButton.click();
      return null;
    })();
    const workspaceEntry = workspaceButton ?? await waitFor(
      () => Array.from(document.querySelectorAll('[role="menuitem"]')).find(
        (button) => button.textContent?.includes('工作区备份'),
      ),
      '工作区备份入口',
    );
    workspaceEntry.click();
    const exportTab = await waitFor(
      () => document.querySelector('#cloak-workspace-export-tab[aria-selected="true"]'),
      '导出备份 tab',
    );
    const exportPanel = document.getElementById(exportTab.getAttribute('aria-controls'));
    if (!exportPanel || exportPanel.hidden) throw new Error('导出 tab 未关联可见面板');
    exportTab.focus();
    tabKey(exportTab, 'End');
    const importTab = await waitFor(
      () => document.querySelector('#cloak-workspace-import-tab[aria-selected="true"]'),
      '导入恢复键盘切换',
    );
    const importPanel = document.getElementById(importTab.getAttribute('aria-controls'));
    if (document.activeElement !== importTab || !importPanel || importPanel.hidden || importTab.tabIndex !== 0) {
      throw new Error('迁移 tab 的键盘焦点或 aria-controls 关联失败');
    }
    checks.push('migration-tab-keyboard-aria-controls');

    // Both actions use the actual installed WebView and native filesystem
    // commands, but only the runner's disposable synthetic profiles.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await waitFor(() => !document.querySelector('[role="dialog"], [role="alertdialog"]'), '关闭迁移弹窗');

    // Tag membership must include both account locations, independently of
    // the main search. Mutate only the runner's synthetic profiles.
    const membershipTag = 'native-e2e-membership';
    await invoke('set_mark', { name: 'native-e2e-account', marked: true, note: membershipTag, color: 'green' });
    await invoke('set_mark', { name: 'native-e2e-sync-account', marked: true, note: membershipTag, color: 'blue' });
    await invoke('delete_account', { name: 'native-e2e-sync-account' });
    document.querySelector('button[aria-label="重新读取账号列表"]').click();
    const activeCount = () => document.querySelector('#cloak-account-active-tab .rangeCount')?.textContent.trim();
    await waitFor(() => activeCount() === '3', '标签成员元数据刷新');
    const openTagManagement = async () => {
      (await waitFor(() => Array.from(document.querySelectorAll('.workspaceTool')).find(button => button.textContent.trim() === '管理' && !button.disabled), '管理入口')).click();
      const dialog = await waitFor(() => document.querySelector('[role="dialog"]'), '管理对话框');
      const tab = Array.from(dialog.querySelectorAll('[role="tab"]')).find(button => button.textContent.trim() === '标签');
      if (!tab) throw new Error('管理对话框缺少标签页');
      tab.click();
      return waitFor(() => document.querySelector('[role="dialog"] [aria-label="标签管理"]'), '标签管理已打开');
    };
    setter.call(search, 'no-matching-native-account');
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFor(() => document.querySelectorAll('.accountRow').length === 0, '标签管理前主搜索无匹配');
    let tagsPane = await openTagManagement();
    const memberToggle = await waitFor(() => tagsPane.querySelector(`button[aria-label="查看标签 ${membershipTag} 的账号"]`), '未保存为快捷项的账号标签');
    if (!memberToggle.textContent.includes('2 个账号 · 活跃 1 · 回收站 1')) throw new Error('标签人数被主搜索或账号位置错误截断');
    memberToggle.click();
    let membersList = await waitFor(() => tagsPane.querySelector(`ul[aria-label="标签 ${membershipTag} 的账号"]`), '展开标签成员');
    if (membersList.querySelectorAll('.manageTagAccount').length !== 2) throw new Error('标签成员名单不完整');
    const modalBounds = document.querySelector('.manageModal').getBoundingClientRect();
    const memberBounds = membersList.getBoundingClientRect();
    const longAccount = membersList.querySelector('.manageTagAccount > span');
    if (modalBounds.left < 0 || modalBounds.right > innerWidth || modalBounds.bottom > innerHeight
        || memberBounds.left < modalBounds.left || memberBounds.right > modalBounds.right
        || longAccount.scrollWidth > longAccount.clientWidth + 1) throw new Error('标签成员或长账号被裁切');
    membersList.querySelector('button[aria-label="查看账号 native-e2e-sync-account"]').click();
    await waitFor(() => !document.querySelector('[role="dialog"]') && pane.querySelector('h1')?.textContent === 'native-e2e-sync-account', '标签成员定位到回收站账号');
    if (!document.querySelector('#cloak-account-trash-tab[aria-selected="true"]') || search.value
        || !document.querySelector('#workbench-account-tab[aria-selected="true"]')) throw new Error('标签导航没有清理旧搜索或切换账号位置');
    tagsPane = await openTagManagement();
    tagsPane.querySelector(`button[aria-label="查看标签 ${membershipTag} 的账号"]`).click();
    membersList = await waitFor(() => tagsPane.querySelector(`ul[aria-label="标签 ${membershipTag} 的账号"]`), '再次展开标签成员');
    membersList.querySelector('button[aria-label="查看账号 native-e2e-account"]').click();
    await waitFor(() => !document.querySelector('[role="dialog"]') && pane.querySelector('h1')?.textContent === 'native-e2e-account'
      && document.querySelector('#cloak-account-active-tab[aria-selected="true"]'), '标签成员定位到活跃账号');
    if (await invoke('account_is_running', { name: 'native-e2e-account' })) throw new Error('查看标签成员错误启动了浏览器');
    checks.push('native-tag-membership-counts-and-navigation');
    // Deleting a tag must clear the metadata on both account locations without
    // touching profile identity, group, seed, or browser data. Put the second
    // member back in the trash so the real UI exercises the mixed-location path.
    const tagDeleteBaseline = new Map((await invoke('list_accounts')).concat(await invoke('list_trashed_accounts'))
      .filter(account => account.name === 'native-e2e-account' || account.name === 'native-e2e-sync-account')
      .map(account => [account.name, {
        profile_id: account.profile_id,
        profile_path: account.profile_path,
        serial: account.serial,
        created_at: account.created_at,
        seed: account.seed,
        group: account.group,
      }]));
    const enabledTagAction = (parent, label) => {
      const button = Array.from(parent.querySelectorAll('button')).find(button => button.textContent.trim() === label);
      if (!button || button.disabled) throw new Error(`${label}按钮不可用`);
      return button;
    };
    await invoke('delete_account', { name: 'native-e2e-sync-account' });
    document.querySelector('button[aria-label="重新读取账号列表"]').click();
    await waitFor(() => activeCount() === '3', '删除标签前恢复回收站成员');
    tagsPane = await openTagManagement();
    const deleteTagButton = await waitFor(() => tagsPane.querySelector(`button[aria-label="删除标签 ${membershipTag}"]`), '删除标签入口');
    if (!deleteTagButton.closest('[data-tag-label]')?.textContent.includes('2 个账号 · 活跃 1 · 回收站 1')) throw new Error('删除标签确认范围未包含活跃与回收站账号');
    deleteTagButton.click();
    let deleteTagConfirmation = await waitFor(() => document.querySelector('[role="alertdialog"]'), '删除标签确认框');
    if (!deleteTagConfirmation.textContent.includes('活跃 1、回收站 1') || !deleteTagConfirmation.textContent.includes('不会删除账号')) {
      throw new Error('删除标签确认未说明账号不会删除或位置范围不完整');
    }
    enabledTagAction(deleteTagConfirmation, '取消').click();
    tagsPane = await waitFor(() => document.querySelector('[role="dialog"] [aria-label="标签管理"]'), '取消后返回标签管理');
    tagsPane.querySelector(`button[aria-label="删除标签 ${membershipTag}"]`).click();
    deleteTagConfirmation = await waitFor(() => document.querySelector('[role="alertdialog"]'), '再次打开删除标签确认框');
    enabledTagAction(deleteTagConfirmation, '只删除标签').click();
    await waitFor(() => !document.querySelector('[role="alertdialog"]')
      && !document.querySelector(`[data-tag-label="${membershipTag}"]`), '删除标签完成');
    const tagManageDialog = document.querySelector('[role="dialog"] [aria-label="标签管理"]');
    if (tagManageDialog) {
      enabledTagAction(tagManageDialog.closest('[role="dialog"]'), '完成').click();
      await waitFor(() => !document.querySelector('[role="dialog"]'), '关闭标签管理');
    }
    const tagDeleteActive = await invoke('list_accounts');
    const tagDeleteTrash = await invoke('list_trashed_accounts');
    const tagDeleteAll = tagDeleteActive.concat(tagDeleteTrash);
    for (const name of ['native-e2e-account', 'native-e2e-sync-account']) {
      const account = tagDeleteAll.find(candidate => candidate.name === name);
      const baseline = tagDeleteBaseline.get(name);
      if (!account || !baseline || account.profile_id !== baseline.profile_id || account.profile_path !== baseline.profile_path
          || account.serial !== baseline.serial || account.created_at !== baseline.created_at || account.seed !== baseline.seed
          || account.group !== baseline.group || account.marked || account.mark_note !== null || account.mark_color !== null) {
        throw new Error(`删除标签改变了账号或身份数据：${name}`);
      }
    }
    if (!tagDeleteTrash.some(account => account.name === 'native-e2e-sync-account')
        || !tagDeleteActive.some(account => account.name === 'native-e2e-account')) throw new Error('删除标签改变了账号所在位置');
    checks.push('native-tag-delete-removes-members-preserves-accounts');
    // The second action permanently deletes the same mixed-location set only
    // after its own counted confirmation. Cancel the first destructive prompt
    // and verify that no profile changes, then confirm and verify both profile
    // directories disappear while an unrelated fixture remains.
    await invoke('set_mark', { name: 'native-e2e-account', marked: true, note: membershipTag, color: 'green' });
    await invoke('set_mark', { name: 'native-e2e-sync-account', marked: true, note: membershipTag, color: 'blue' });
    await invoke('delete_account', { name: 'native-e2e-sync-account' });
    document.querySelector('button[aria-label="重新读取账号列表"]').click();
    await waitFor(() => activeCount() === '3', '永久删除标签前恢复混合位置');
    tagsPane = await openTagManagement();
    tagsPane.querySelector('button[aria-label="删除标签 ' + membershipTag + '"]').click();
    let firstPermanentTagPrompt = await waitFor(() => document.querySelector('[role="alertdialog"]'), '账号及标签删除入口');
    enabledTagAction(firstPermanentTagPrompt, '删除账号及标签…').click();
    let permanentTagPrompt = await waitFor(() => document.querySelector('[role="alertdialog"]'), '账号及标签二次确认');
    if (!permanentTagPrompt.textContent.includes('彻底删除账号及标签') || !permanentTagPrompt.textContent.includes('此操作不可恢复')) throw new Error('永久删除标签确认文案不完整');
    enabledTagAction(permanentTagPrompt, '取消').click();
    await waitFor(() => document.querySelector('[role="alertdialog"]')?.textContent.includes('不会删除账号'), '取消永久删除回到第一层');
    enabledTagAction(document.querySelector('[role="alertdialog"]'), '删除账号及标签…').click();
    permanentTagPrompt = await waitFor(() => document.querySelector('[role="alertdialog"]'), '再次打开账号及标签二次确认');
    enabledTagAction(permanentTagPrompt, '彻底删除账号及标签').click();
    await waitFor(() => !document.querySelector('[role="alertdialog"]') && !document.querySelector('[data-tag-label="' + membershipTag + '"]'), '永久删除账号及标签完成');
    const permanentTagManageDialog = document.querySelector('[role="dialog"] [aria-label="标签管理"]');
    if (permanentTagManageDialog) {
      enabledTagAction(permanentTagManageDialog.closest('[role="dialog"]'), '完成').click();
      await waitFor(() => !document.querySelector('[role="dialog"]'), '关闭永久删除后的标签管理');
    }
    if ((await invoke('list_accounts')).some(account => ['native-e2e-account', 'native-e2e-sync-account'].includes(account.name))
        || (await invoke('list_trashed_accounts')).some(account => ['native-e2e-account', 'native-e2e-sync-account'].includes(account.name))) {
      throw new Error('永久删除账号及标签后仍有目标账号');
    }
    if (!(await invoke('list_accounts')).some(account => account.name === 'native-e2e-auth-close-account')) throw new Error('永久删除标签误删了无关账号');
    checks.push('native-tag-permanent-delete-accounts-and-tag');
    // Later auth checks use the sync fixture; recreate only this disposable
    // test profile through the normal account command and let the runner clean
    // it with its temporary root.
    await invoke('create_account', { name: 'native-e2e-account', group: 'codex' });
    await invoke('create_account', { name: 'native-e2e-sync-account', group: 'codex' });
    await invoke('set_mark', { name: 'native-e2e-account', marked: false, note: null, color: null });
    await invoke('set_mark', { name: 'native-e2e-sync-account', marked: false, note: null, color: null });
    document.querySelector('button[aria-label="重新读取账号列表"]').click();
    await waitFor(() => document.querySelector('.accountRow[data-account-name="native-e2e-sync-account"]'), '永久删除后恢复后续测试夹具');

    // A native disposable browser window follows the real authorization IPC.
    // It hides/minimizes/restores before closing; no OAuth callback is sent.
    const closeAccount = 'native-e2e-auth-close-account';
    // This account is created in the disposable fixture before the Picker
    // starts, so the normal initial account-list read includes it.
    await waitFor(() => document.querySelector(`.accountRow[data-account-name="${closeAccount}"]`), '关闭授权测试账号加载');
    setter.call(search, closeAccount);
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFor(() => pane.querySelector('h1')?.textContent === closeAccount, '关闭授权测试账号被选中');
    document.querySelector('#workbench-broker-tab').click();
    const closeAuthorize = () => (
      pane.querySelector('.workbenchPrimaryActions .authorizationButton')
      || Array.from(pane.querySelectorAll('.brokerRow button')).find(button => button.textContent.trim() === '授权并纳管')
      || Array.from(pane.querySelectorAll('.brokerRow button')).find(button => button.textContent.trim() === '重新授权并纳管')
    );
    const closeLaunch = () => pane.querySelector('.workbenchPrimaryActions .launchButton');
    await waitFor(() => {
      const authorizeButton = closeAuthorize();
      const launchButton = closeLaunch();
      return authorizeButton && launchButton && authorizeButton.parentElement === launchButton.parentElement
        && authorizeButton.classList.contains('authorizationButton')
        && launchButton.classList.contains('launchButton')
        ? authorizeButton
        : null;
    }, '当前账号主操作同组');
    (await waitFor(() => { const button = closeAuthorize(); return button && !button.disabled ? button : null; }, '关闭授权测试入口可用')).click();
    await waitFor(() => document.body.textContent.includes('授权页已打开'), '原生授权等待开始');
    await sleep(12000);
    if (!(await invoke('active_account_auth'))
        || (!pane.textContent.includes('授权页已打开') && !pane.textContent.includes('正在处理'))
        || !Array.from(pane.querySelectorAll('button')).some(button => button.textContent.trim() === '取消授权')) {
      throw new Error(`隐藏或最小化错误取消了授权：active=${JSON.stringify(await invoke('active_account_auth'))}; pane=${pane.textContent.slice(0, 1200)}`);
    }
    await waitFor(() => closeAuthorize()?.textContent.includes('确认凭证中'), '关闭后确认授权结果', 7000);
    if (!closeAuthorize()?.disabled || pane.querySelector('[role="alert"]')?.textContent.includes('授权浏览器已关闭')) {
      throw new Error('浏览器关闭后在凭证写回宽限期内过早报告授权失败');
    }
    await waitFor(() => pane.querySelector('[role="alert"]')?.textContent.includes('授权浏览器已关闭'), '关闭窗口后结束授权', 15000);
    if (await invoke('active_account_auth')) throw new Error('窗口已关闭但原生授权注册表仍忙碌');
    if (Array.from(pane.querySelectorAll('button')).some(button => button.textContent.trim() === '取消授权')) throw new Error('窗口已关闭但取消授权进度仍未清理');
    const retryAuth = await waitFor(() => { const button = closeAuthorize(); return button && !button.disabled ? button : null; }, '关闭后允许重新授权');
    retryAuth.click();
    await waitFor(() => document.body.textContent.includes('授权页已打开'), '关闭后重新授权成功开始');
    (await waitFor(() => Array.from(pane.querySelectorAll('button')).find(button => button.textContent.trim() === '取消授权' && !button.disabled), '重新授权可取消')).click();
    await waitFor(() => closeAuthorize() && !closeAuthorize().disabled && !pane.textContent.includes('正在取消授权'), '取消重试后释放忙碌状态');
    checks.push('native-auth-browser-close-stops-and-retry-recovers');
    const fixtureClosed = await invoke('force_close_all_browsers');
    if (fixtureClosed.remaining !== 0) throw new Error('上一次授权的临时窗口未退出');
    const fixtureExitDeadline = Date.now() + 20000;
    while (await invoke('account_is_running', { name: closeAccount })) {
      if (Date.now() >= fixtureExitDeadline) throw new Error('取消后的临时授权窗口没有退出');
      await sleep(100);
    }
    // A separate disposable account delivers synthetic OAuth success 4.2
    // seconds after its real native window closes.
    const successAccount = 'native-e2e-work-profile';
    const testDomain = ['example', 'test'].join('.');
    const firstOAuthEmail = `native-e2e-auth-confirmed@${testDomain}`;
    const renamedOAuthEmail = `native-e2e-auth-renamed@${testDomain}`;
    const switchedOAuthEmail = `native-e2e-auth-switched@${testDomain}`;
    setter.call(search, successAccount);
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFor(() => pane.querySelector('h1')?.textContent === successAccount, '延迟成功账号被选中');
    document.querySelector('#workbench-account-tab').click();
    const successHeader = pane.querySelector('.workbenchAccountHeader');
    const successLaunch = await waitFor(() => {
      const button = successHeader?.querySelector('.launchButton');
      return button && button.textContent.trim() === '启动' && !button.disabled ? button : null;
    }, '先启动成功测试账号');
    successLaunch.click();
    await waitFor(() => successHeader?.querySelector('.launchStatus')?.textContent.includes('已启动'), '成功测试账号浏览器已启动', 20000);
    if (!(await invoke('account_is_running', { name: successAccount }))) throw new Error('成功测试账号浏览器未保持运行');
    const browserCountBeforeAuth = await invoke('browser_process_status');
    if (browserCountBeforeAuth.browser_count !== 1) throw new Error(`授权复用测试启动前浏览器实例数异常：${JSON.stringify(browserCountBeforeAuth)}`);
    document.querySelector('#workbench-broker-tab').click();
    const successAuthorize = () => pane.querySelector('.workbenchPrimaryActions .authorizationButton');
    await waitFor(() => successAuthorize() && !successAuthorize().disabled ? successAuthorize() : null, '延迟成功测试入口');
    successAuthorize().click();
    await sleep(750);
    const browserCountAfterAuth = await invoke('browser_process_status');
    if (browserCountAfterAuth.browser_count !== browserCountBeforeAuth.browser_count) {
      throw new Error(`授权没有复用已有账号实例，产生了第二个浏览器进程：${JSON.stringify(browserCountAfterAuth)}`);
    }
    checks.push('native-auth-reuses-existing-profile-tab');
    await waitFor(() => successAuthorize()?.textContent.includes('确认凭证中') && successAuthorize().disabled, '延迟成功等待凭证', 25000);
    const pendingAuth = await invoke('active_account_auth');
    if (pendingAuth?.phase !== 'confirming' || pendingAuth.cancelling) throw new Error('关闭后未进入确认阶段');
    if (await invoke('cancel_account_auth', { name: successAccount })) throw new Error('确认期间允许取消已在接收的凭证');
    try {
      await waitFor(() => pane.textContent.includes('已授权 · NoTrace Broker 自动续期') && successAuthorize()?.textContent.trim() === '重新授权' && !successAuthorize().disabled, '关闭后延迟授权成功并纳管', 15000);
    } catch (error) {
      const alerts = Array.from(pane.querySelectorAll('[role="alert"]'), node => node.textContent).join(' | ');
      throw new Error(`${error.message}; current=${successAuthorize()?.textContent}; alert=${alerts}`);
    }
    const localAuth = await invoke('auth_status', { name: successAccount });
    if (localAuth.state !== 'connected' || localAuth.authority !== 'broker' || localAuth.email !== firstOAuthEmail || await invoke('active_account_auth')) throw new Error('延迟成功凭证未保留或授权仍忙碌');
    if (pane.querySelector('[role="alert"]')?.textContent.includes('授权浏览器已关闭')) throw new Error('成功后仍显示关闭错误');
    const metadata = await invoke('broker_overview');
    const firstGrant = metadata.accounts.find(row => row.name === successAccount)?.remote;
    if (firstGrant?.email !== firstOAuthEmail || firstGrant.cpa_enabled) throw new Error('关闭后的成功凭证未到达 Broker，或被错误同步到 CPA');
    const initialProfile = (await invoke('list_accounts')).find(row => row.name === successAccount);
    if (initialProfile?.authorized_name !== firstOAuthEmail) throw new Error('自定义环境首授权邮箱未落盘');
    const expectOAuthLabel = async (email, accountId) => {
      await waitFor(() => pane.querySelector('h1')?.textContent === email && successAuthorize()?.textContent.trim() === '重新授权' && !successAuthorize().disabled, '标题跟随已完成的授权');
      const profile = (await invoke('list_accounts')).find(row => row.name === successAccount);
      const status = await invoke('auth_status', { name: successAccount });
      const broker = (await invoke('broker_overview')).accounts.find(row => row.profile_id === initialProfile.profile_id)?.remote;
      const sidebar = document.querySelector(`.accountRow[data-account-name="${successAccount}"]`);
      if (profile?.authorized_name !== email || profile.profile_id !== initialProfile.profile_id
          || profile.serial !== initialProfile.serial || profile.profile_path !== initialProfile.profile_path
          || status.email !== email || status.authority !== 'broker' || broker?.email !== email || broker.account_id !== accountId
          || broker.cpa_enabled || !sidebar?.textContent.includes(email)) throw new Error('文件、Broker、标题与侧栏的授权名称不一致');
    };
    await expectOAuthLabel(firstOAuthEmail, 'synthetic-account');
    checks.push('native-auth-first-login-replaces-custom-name-with-email');
    document.querySelector('#workbench-account-tab').click();
    await waitFor(() => !document.querySelector('#workbench-details').hidden, '成功后切换账号资料');
    document.querySelector('#workbench-broker-tab').click();
    await waitFor(() => pane.textContent.includes('已授权 · NoTrace Broker 自动续期'), '返回授权页仍保留成功状态');
    checks.push('native-auth-success-after-browser-close-retained');
    setter.call(search, '');
    search.dispatchEvent(new Event('input', { bubbles: true }));
    // Keep the original environment running through both operations. A new
    // provider email with the same account ID must not trigger reset.
    const startedAgain = await invoke('launch_account', { name: successAccount });
    const launchDeadline = Date.now() + 5000;
    while (!(await invoke('account_is_running', { name: successAccount })) && Date.now() < launchDeadline) await sleep(100);
    if (!(await invoke('account_is_running', { name: successAccount }))) throw new Error(`切换前浏览器未运行，launch pid=${startedAgain.pid}`);
    (await waitFor(() => successAuthorize() && !successAuthorize().disabled ? successAuthorize() : null, '重新授权可用')).click();
    await expectOAuthLabel(renamedOAuthEmail, 'synthetic-account');
    if (document.querySelector('[aria-label="确认切换授权账号"]')) throw new Error('同一账号换邮箱不应要求清理');
    checks.push('native-auth-same-account-email-change');
    pane.querySelector('.workbenchPrimaryActions [aria-label="更多授权操作"]').click();
    (await waitFor(() => Array.from(document.querySelectorAll('[role="menuitem"]')).find(button => button.textContent.trim() === '切换授权账号' && !button.disabled), '显示切换授权账号')).click();
    const confirmationBox = await waitFor(() => pane.querySelector('[aria-label="确认切换授权账号"]'), '确认切换授权');
    if (!confirmationBox.textContent.includes('无需关闭浏览器')) throw new Error('切换仍要求手动关窗');
    if ((await invoke('auth_status', { name: successAccount })).email !== renamedOAuthEmail) throw new Error('未确认时修改了授权');
    (await waitFor(() => Array.from(confirmationBox.querySelectorAll('button')).find(button => button.textContent.trim() === '确认清理并重新授权' && !button.disabled), '确认按钮可用')).click();
    await expectOAuthLabel(switchedOAuthEmail, 'synthetic-replacement');
    if (!(await invoke('account_is_running', { name: successAccount })) || (await invoke('browser_process_status')).browser_count !== 1) throw new Error('授权切换关闭了浏览器或打开了另一个进程');
    checks.push('native-auth-switch-without-closing-browser');
    if ((await invoke('force_close_all_browsers')).remaining !== 0) throw new Error('新授权测试的临时窗口未退出');
    document.querySelector('#cloak-account-active-tab').click();
    const deleteAccountMenu = async () => {
      const row = await waitFor(() => document.querySelector('.accountRow[data-account-name="native-e2e-account"]'), '删除测试账号行');
      const bounds = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: bounds.left + 20, clientY: bounds.top + 10 }));
      return waitFor(() => document.querySelector('.accountContextMenu'), '删除测试右键菜单');
    };
    const enabledAction = (parent, label) => waitFor(() => {
      const button = Array.from(parent.querySelectorAll('button')).find(button => button.textContent.trim() === label);
      return button && !button.disabled ? button : null;
    }, `${label}可用`);
    (await enabledAction(await deleteAccountMenu(), '移入回收站')).click();
    if (document.querySelector('[role="dialog"], [role="alertdialog"]')) throw new Error('移入回收站不应弹确认');
    await waitFor(() => !document.querySelector('.accountRow[data-account-name="native-e2e-account"]'), '直接移入回收站完成');
    if (!(await invoke('list_trashed_accounts')).some(account => account.name === 'native-e2e-account')) throw new Error('账号未实际进入回收站');
    document.querySelector('#cloak-account-trash-tab').click();
    (await enabledAction(await deleteAccountMenu(), '恢复')).click();
    await waitFor(() => document.querySelector('#cloak-account-active-tab[aria-selected="true"]'), '恢复后返回活跃列表');
    (await enabledAction(await deleteAccountMenu(), '彻底删除')).click();
    let confirmation = await waitFor(() => document.querySelector('[role="alertdialog"]'), '活跃账号彻底删除确认');
    if (!confirmation.textContent.includes('native-e2e-account')) throw new Error('删除确认未绑定目标账号');
    (await enabledAction(confirmation, '取消')).click();
    await waitFor(() => !document.querySelector('[role="alertdialog"]'), '取消永久删除');
    if (!(await invoke('list_accounts')).some(account => account.name === 'native-e2e-account')) throw new Error('取消删除仍修改了账号');
    (await enabledAction(await deleteAccountMenu(), '彻底删除')).click();
    confirmation = await waitFor(() => document.querySelector('[role="alertdialog"]'), '再次确认活跃账号删除');
    (await enabledAction(confirmation, '彻底删除')).click();
    await waitFor(() => !document.querySelector('[role="alertdialog"]'), '直接永久删除完成');
    const remaining = await invoke('list_accounts');
    if (remaining.some(account => account.name === 'native-e2e-account')
        || !remaining.some(account => account.name === 'native-e2e-sync-account')
        || (await invoke('list_trashed_accounts')).some(account => account.name === 'native-e2e-account')) {
      throw new Error('直接永久删除未完成或影响了其他账号');
    }
    checks.push('account-delete-native-confirmation');

    // Launch a disposable running account, open the rename dialog, verify the
    // explicit close-and-rename control appears, and confirm it closes the
    // running window and renames the directory.
    const renameRunningAccount = 'native-e2e-auth-close-account';
    const renameTargetAccount = 'native-e2e-auth-close-renamed';
    const renameRow = await waitFor(() => document.querySelector(`.accountRow[data-account-name="${renameRunningAccount}"]`), '待重命名运行中账号行');
    renameRow.click();
    await waitFor(() => pane.querySelector('h1')?.textContent === renameRunningAccount, '已选中待重命名运行中账号');
    document.querySelector('#workbench-account-tab').click();
    const renameHeader = pane.querySelector('.workbenchAccountHeader');
    const renameLaunch = await waitFor(() => {
      const button = renameHeader?.querySelector('.launchButton');
      return button && button.textContent.trim() === '启动' && !button.disabled ? button : null;
    }, '启动待重命名测试账号');
    renameLaunch.click();
    await waitFor(() => renameHeader?.querySelector('.launchStatus')?.textContent.startsWith('已启动 ·'), '待重命名测试账号已启动', 20000);
    if (!(await invoke('account_is_running', { name: renameRunningAccount }))) throw new Error('待重命名测试账号未处于运行状态');
    const renameMoreActions = pane.querySelector('.accountMoreActions');
    if (renameMoreActions && !renameMoreActions.open) renameMoreActions.querySelector('summary')?.click();
    (await enabledAction(pane, '重命名')).click();
    const renameDialog = await waitFor(() => document.querySelector('[role="dialog"]'), '重命名弹窗已打开');
    await waitFor(() => renameDialog.querySelector('.modalWarning')?.textContent.includes('正在运行'), '重命名弹窗检测到运行状态');
    const closeRenameButton = await waitFor(() => Array.from(renameDialog.querySelectorAll('button')).find(button => button.textContent.trim() === '关闭该窗口并重命名'), '显示关闭该窗口并重命名按钮');
    if (!closeRenameButton.disabled) throw new Error('名称未修改时关闭该窗口并重命名按钮应禁用');
    const renameInput = renameDialog.querySelector('.field input');
    setter.call(renameInput, renameTargetAccount);
    renameInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFor(() => !closeRenameButton.disabled, '修改名称后启用关闭该窗口并重命名按钮');
    closeRenameButton.click();
    await waitFor(() => !document.querySelector('[role="dialog"]'), '关闭该窗口并重命名弹窗关闭', 20000);
    await waitFor(() => pane.querySelector('h1')?.textContent === renameTargetAccount, '重命名后选中新账号', 10000);
    const postRenameProcessStatus = await invoke('browser_process_status');
    if (postRenameProcessStatus.browser_count !== 0 || await invoke('account_is_running', { name: renameTargetAccount })) {
      throw new Error(`关闭并重命名后仍有浏览器进程在运行：${JSON.stringify(postRenameProcessStatus)}`);
    }
    const postRenameAccounts = await invoke('list_accounts');
    if (postRenameAccounts.some(account => account.name === renameRunningAccount) || !postRenameAccounts.some(account => account.name === renameTargetAccount)) {
      throw new Error('关闭并重命名后账号列表未更新');
    }
    checks.push('rename-running-account-closes-window');

    await invoke('complete_native_e2e', { checks, error: null });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await invoke('complete_native_e2e', { checks, error: message });
  }
})().catch(() => {});
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_e2e_report_path_is_disabled_without_explicit_environment() {
        let previous = std::env::var_os(REPORT_ENV);
        std::env::remove_var(REPORT_ENV);
        assert!(report_path().is_err());
        if let Some(previous) = previous {
            std::env::set_var(REPORT_ENV, previous);
        }
    }
}
