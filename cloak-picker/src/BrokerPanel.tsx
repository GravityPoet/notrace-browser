import { invoke } from "@tauri-apps/api/core";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDownUp, CalendarDays, ChevronDown, Clock3, Download, FileJson, Hourglass, KeyRound, Link2, Loader2, RefreshCw, RotateCcw, Search, UploadCloud, X } from "lucide-react";
import { authProgressLabels, type ActiveAuth, type AuthCall, type AuthLoginPhase, type AuthStatus } from "./AuthPanel";

export type BrokerMetadata = {
  key: string; email: string; account_id: string; plan_type: string | null;
  subscription_active_start?: string | null;
  subscription_active_until?: string | null;
  expires_at: number; last_refresh_at: number; generation: number;
  refresh_count?: number; automatic_refresh_count?: number;
  next_refresh_at: number; next_retry_at: number | null; error: string | null;
  cpa_enabled: boolean; cpa_synced_generation: number | null; cpa_sync_error: string | null; cpa_sync_suspended?: boolean;
  cpa_projection_removed?: boolean;
  cockpit_synced_generation: number | null;
  quota_reset_pending?: boolean;
};
export type CodexQuotaWindow = {
  name: string; used_percent: number | null; remaining_percent: number | null;
  reset_at: number | null; window_minutes: number | null;
};
export type CodexQuotaSnapshot = {
  account_id: string; email: string; fetched_at: number; generation: number;
  windows: CodexQuotaWindow[]; reset_count: number | null; reset_count_available: boolean;
};
type CodexQuotaResetResult = { outcome: "reset" | "already_redeemed" | "nothing_to_reset" | "no_credit" };
export type BrokerRow = { name: string; authorized_name?: string | null; profile_id: string; trashed: boolean; local: AuthStatus; remote: BrokerMetadata | null };
export type AuthorizationLabel = Pick<BrokerRow, "profile_id" | "name" | "authorized_name">;
export function accountDisplayName(account: Pick<BrokerRow, "name" | "authorized_name">) {
  return account.authorized_name ?? account.name;
}
export type BrokerOverview = { configured: boolean; endpoint: string | null; connected: boolean; message: string | null; accounts: BrokerRow[]; unmatched: BrokerMetadata[] };
type BrokerJsonFormat = "cockpit_tools" | "auth_json" | "cpa" | "sub2api";
type BrokerJsonTransferSummary = { path: string; format: string; account_count: number; refresh_token_exported: boolean };
type BrokerCockpitImportSummary = { email: string; account_id: string; generation: number; expires_at: number; handed_off: boolean; background_requested: boolean; background_note?: string | null };
type BrokerJsonImportSummary = { email: string; account_id: string; profile_id: string; generation: number };
type BrokerJsonPreviewAccount = { email: string | null; account_id: string | null; has_access_token: boolean; has_id_token: boolean; has_refresh_token: boolean };
type BrokerJsonPreview = { path: string; detected_format: string; account_count: number; accounts: BrokerJsonPreviewAccount[]; contains_refresh_token: boolean; message: string };
export type BrokerAccountFilter = "all" | "authorized" | "unauthorized" | "reauth_required";
export type BrokerAccountSort = "default" | "recent" | "expiry" | "name";
export type BrokerAuthorizationState = "authorized" | "never_authorized" | "reauth_required" | "unknown";
const nativeCall: AuthCall = (command, args) => invoke(command, args);
const jsonFormats: Array<{ value: BrokerJsonFormat; label: string }> = [
  { value: "auth_json", label: "官方 auth.json" },
  { value: "cockpit_tools", label: "Cockpit Tools" },
  { value: "cpa", label: "CPA" },
  { value: "sub2api", label: "Sub2API" },
];
const errors: Record<string, string> = {
  reauth_required: "授权已失效",
  recovery_required: "授权链待确认，已停止续期",
  service_unavailable: "授权服务暂不可用，按计划重试",
  consumer_conflict: "CPA 有手动凭据，未覆盖",
  identity_mismatch: "账号身份不匹配",
  storage: "服务器文件读写失败，请检查同步服务",
  unchanged: "尚未获得新的凭据",
  consumer_missing: "CPA 托管凭据已被删除，自动同步已暂停",
};
const authorityNames = { no_trace: "NoTrace 本机", codex: "Codex", cockpit: "Cockpit Tools", cpa: "CPA", broker: "NoTrace Broker" };
function time(value: number | null) {
  return value ? new Date(value * 1000).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
}
function timeText(value: string | null | undefined) {
  const raw = value?.trim();
  if (!raw) return "未提供";
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) && parsed > 0
    ? new Date(parsed).toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" })
    : "未提供";
}
function nextBillingReference(value: string | null | undefined) {
  const raw = value?.trim();
  if (!raw) return null;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  const diff = parsed - Date.now();
  const date = timeText(raw);
  if (diff > 0) return { date, countdown: `剩余 ${Math.ceil(diff / 86_400_000)} 天` };
  if (diff === 0) return { date, countdown: "已到账单日" };
  const daysPast = Math.floor(-diff / 86_400_000);
  return { date, countdown: daysPast > 0 ? `已过账单日 ${daysPast} 天`
    : "已过账单日（不足 1 天）" };
}
function syncLabel({ cpa_enabled: enabled, cpa_synced_generation: synced, generation, cpa_sync_error: error, cpa_projection_removed: removed }: BrokerMetadata) {
  if (error) return errors[error] ?? "同步未完成";
  if (!enabled) return removed ? "已暂停并移出 CPA" : synced === generation ? "已暂停自动同步" : "待同步新凭据";
  return synced === generation ? "已同步" : "等待同步";
}
function refreshCountLabel(count: number | undefined) {
  return count === undefined ? "服务端尚未统计" : `${count} 次`;
}
function planLabel(value: string | null | undefined) {
  const raw = value?.trim();
  if (!raw) return "套餐未知";
  const normalized = raw.toLocaleLowerCase().replace(/[_-]+/g, " ");
  if (normalized === "plus") return "Plus";
  if (normalized === "pro") return "Pro";
  if (normalized === "max pro") return "Max Pro";
  if (normalized === "pro max") return "Pro Max";
  return raw;
}
function quotaWindowLabel(window: CodexQuotaWindow) {
  if (window.window_minutes === 300) return "5 小时";
  if (window.window_minutes === 10_080) return "周";
  if (window.window_minutes && window.window_minutes > 0) {
    return window.window_minutes % 1_440 === 0 ? `${window.window_minutes / 1_440} 天`
      : window.window_minutes % 60 === 0 ? `${window.window_minutes / 60} 小时`
      : `${window.window_minutes} 分钟`;
  }
  return window.name || "额度窗口";
}
function quotaTone(value: number | null | undefined) {
  if (value === null || value === undefined) return "unavailable";
  if (value < 15) return "danger";
  if (value < 30) return "warning";
  return "normal";
}
function QuotaWindowCard({ window }: { window: CodexQuotaWindow }) {
  const remaining = typeof window.remaining_percent === "number" && Number.isFinite(window.remaining_percent)
    && window.remaining_percent >= 0 && window.remaining_percent <= 100 ? window.remaining_percent : null;
  const tone = quotaTone(remaining);
  const label = quotaWindowLabel(window);
  return <div className={`brokerQuotaWindow brokerQuotaWindow-${tone}`}>
    <div className="brokerQuotaWindowHeader">
      <span>{label}剩余</span>
      <b>{remaining === null ? "未提供" : `${Math.round(remaining)}%`}</b>
    </div>
    {remaining !== null ? <div
      className="brokerQuotaProgress"
      role="progressbar"
      aria-label={`${label}额度剩余`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={remaining}
      aria-valuetext={`剩余 ${Math.round(remaining)}%`}
    >
      <span style={{ width: `${remaining}%` }} />
    </div> : <span className="brokerQuotaUnknown">上游未提供百分比</span>}
    <div className={`brokerQuotaWindowReset ${window.reset_at ? "" : "brokerQuotaWindowReset-unavailable"}`} aria-label={`${label}重置时间`}>
      <Clock3 size={13} aria-hidden="true" />
      <span><small>重置时间</small><b>{window.reset_at ? time(window.reset_at) : "上游未提供"}</b></span>
    </div>
  </div>;
}
function repeatsAuthorizationState(message: string) {
  return /reauth_required|recovery_required|授权已失效|授权链待确认|授权链状态不确定|上次刷新结果不确定/.test(message);
}
function isIdentityMismatchMessage(message: string | null | undefined) {
  return /账号.*不匹配|账号身份不匹配|其他授权账号|切换授权账号/.test(message ?? "");
}
export function authorizationState(row: BrokerRow): BrokerAuthorizationState {
  if (row.remote) {
    return row.remote.error === "reauth_required" || row.remote.error === "recovery_required"
      ? "reauth_required"
      : "authorized";
  }
  if (row.local.authority === "broker") return "unknown";
  if (row.local.state === "missing") return "never_authorized";
  return row.local.state === "reauth_required" ? "reauth_required" : "authorized";
}
export function BrokerPanel({ call = nativeCall, onBusyChange, embedded = false, focusedAccount = "", selectedProfileId, selectedAccount, accountVisible = true, workbenchHeader, inlineServiceControls = false, browserBusy = false, children, onOverviewChange, onImportedAccount, onAuthorizationNameSynced }: {
  call?: AuthCall; onBusyChange?: (busy: boolean) => void; embedded?: boolean; focusedAccount?: string;
  selectedProfileId?: string; selectedAccount?: Pick<BrokerRow, "name" | "trashed">; accountVisible?: boolean;
  workbenchHeader?: ReactNode | ((authorizationAction: ReactNode, serviceControls: ReactNode) => ReactNode); inlineServiceControls?: boolean; browserBusy?: boolean;
  children?: ReactNode; onOverviewChange?: (overview: BrokerOverview) => void;
  onImportedAccount?: (profileId: string) => void;
  onAuthorizationNameSynced?: (account: AuthorizationLabel) => void;
}) {
  const workbench = selectedProfileId !== undefined;
  const [overview, setOverview] = useState<BrokerOverview | null>(null);
  const [endpoint, setEndpoint] = useState("");
  const [adminKey, setAdminKey] = useState("");
  const [editing, setEditing] = useState(false);
  const [connectionDetailsOpen, setConnectionDetailsOpen] = useState(false);
  const connectionDetailsId = useId();
  const connectionTrigger = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState("");
  const [cpaAction, setCpaAction] = useState<{ profileId: string; enabled: boolean; pending: boolean } | null>(null);
  const [identityResetTarget, setIdentityResetTarget] = useState<string | null>(null);
  const [authorizationMenuTarget, setAuthorizationMenuTarget] = useState<string | null>(null);
  const [cockpitProfile, setCockpitProfile] = useState<string | null>(null);
  const [cockpitDeliveries, setCockpitDeliveries] = useState<Record<string, { endpoint: string | null; generation: number }>>({});
  const [quotaByProfile, setQuotaByProfile] = useState<Record<string, CodexQuotaSnapshot>>({});
  const [quotaLoadingProfile, setQuotaLoadingProfile] = useState<string | null>(null);
  const quotaRequestProfile = useRef<string | null>(null);
  const quotaAttempted = useRef(new Set<string>());
  const [quotaErrors, setQuotaErrors] = useState<Record<string, string>>({});
  const [resetConfirmTarget, setResetConfirmTarget] = useState<{ profileId: string; accountId: string; generation: number } | null>(null);
  const [resetPending, setResetPending] = useState<Record<string, boolean>>({});
  const resetRequests = useRef(new Map<string, string>());
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [readingConnection, setReadingConnection] = useState(false);
  const [errorTarget, setErrorTarget] = useState("");
  const [activeAuth, setActiveAuth] = useState<ActiveAuth | null>(null);
  const [login, setLogin] = useState<{ name: string; phase: AuthLoginPhase | "handoff"; cancelling: boolean } | null>(null);
  const [exportRow, setExportRow] = useState<BrokerRow | null>(null);
  const [jsonFormat, setJsonFormat] = useState<BrokerJsonFormat>("auth_json");
  const [importPreview, setImportPreview] = useState<BrokerJsonPreview | null>(null);
  const [importMode, setImportMode] = useState<"manage" | "convert">("manage");
  const [importAccountIndex, setImportAccountIndex] = useState(0);
  const [preserveRefreshToken, setPreserveRefreshToken] = useState(true);
  const [clearImportedRefreshToken, setClearImportedRefreshToken] = useState(false);
  const [accountFilter, setAccountFilter] = useState<BrokerAccountFilter>("all");
  const [accountSearch, setAccountSearch] = useState(focusedAccount);
  const [accountSort, setAccountSort] = useState<BrokerAccountSort>("default");
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const overviewRef = useRef<BrokerOverview | null>(null);
  const pendingRead = useRef<Promise<void> | null>(null);
  const endpointDirty = useRef(false);
  const overviewCallback = useRef(onOverviewChange);
  overviewCallback.current = onOverviewChange;
  const jsonDialogRef = useRef<HTMLDivElement | null>(null);
  const jsonTriggerRef = useRef<HTMLElement | null>(null);
  const jsonDialogBusy = useRef(false);
  jsonDialogBusy.current = Boolean(busy);
  const jsonDialogOpen = Boolean(exportRow || importPreview);
  useEffect(() => {
    if (!jsonDialogOpen) return;
    const previous = jsonTriggerRef.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const controls = () => Array.from(jsonDialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]') ?? []);
    (controls()[0] ?? jsonDialogRef.current)?.focus();
    const onKey = (event: KeyboardEvent) => {
      const dialog = jsonDialogRef.current;
      if (!dialog) return;
      if (event.key === "Escape") {
        event.preventDefault(); event.stopPropagation();
        if (!jsonDialogBusy.current) { setExportRow(null); setImportPreview(null); }
      } else if (event.key === "Tab") {
        const items = controls();
        const first = items[0]; const last = items.at(-1);
        if (!first || !last) { event.preventDefault(); dialog.focus(); return; }
        if (!dialog.contains(document.activeElement) || (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
          event.preventDefault(); (event.shiftKey ? last : first).focus();
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      window.requestAnimationFrame(() => { if (!jsonDialogRef.current && previous?.isConnected) previous.focus(); });
    };
  }, [jsonDialogOpen]);
  function acceptOverview(next: BrokerOverview) {
    const previous = overviewRef.current;
    if (next.connected && previous && !previous.connected) quotaAttempted.current.clear();
    // A temporary tunnel outage does not erase the last known managed grant.
    if (next.configured && !next.connected && previous?.endpoint === next.endpoint) {
      const previousRows = new Map(previous.accounts.map(row => [row.profile_id, row]));
      next = { ...next, accounts: next.accounts.map(row => ({ ...row, remote: row.remote ?? previousRows.get(row.profile_id)?.remote ?? null })) };
    }
    if (previous && previous.endpoint !== next.endpoint) {
      setQuotaByProfile({});
      setQuotaErrors({});
      quotaAttempted.current.clear();
    }
    overviewRef.current = next;
    setOverview(next);
    overviewCallback.current?.(next);
  }
  const read = useCallback((): Promise<void> => {
    if (pendingRead.current) return pendingRead.current;
    setReadingConnection(true);
    const request = Promise.resolve().then(async () => {
      try {
        const next = await call<BrokerOverview>("broker_overview", {});
        if (mounted.current) {
          acceptOverview(next);
          setConnectionError("");
           if (next.endpoint && !endpointDirty.current) setEndpoint(next.endpoint);
        }
      } catch (caught) {
        if (mounted.current) {
          setConnectionError("无法读取统一授权状态，正在重试连接");
          const previous = overviewRef.current;
          if (previous) acceptOverview({ ...previous, connected: false });
        }
        throw caught;
      } finally {
        pendingRead.current = null;
        if (mounted.current) setReadingConnection(false);
      }
    });
    pendingRead.current = request;
    return request;
  }, [call]);
  useEffect(() => {
    mounted.current = true;
    void read().catch(() => {});
    return () => { mounted.current = false; };
  }, [read]);
  useEffect(() => {
    const refresh = () => { if (!inFlight.current) void read().catch(() => {}); };
    const visible = () => { if (!document.hidden) refresh(); };
    const timer = window.setInterval(refresh, overview?.connected ? 30_000 : 5_000);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [read, overview?.connected]);
  useEffect(() => {
    setAccountSearch(focusedAccount);
    setAccountFilter("all");
  }, [focusedAccount]);
  useEffect(() => { setResetConfirmTarget(null); }, [selectedProfileId, overview?.endpoint]);
  useEffect(() => {
    if (!authorizationMenuTarget) return;
    const close = () => setAuthorizationMenuTarget(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [authorizationMenuTarget]);
  const readActiveAuth = useCallback(async () => {
    try {
      const next = await call<ActiveAuth | null>("active_account_auth", {});
      if (mounted.current) {
        setActiveAuth(next?.account ? next : null);
        if (next?.account) setLogin(current => current?.name === next.account && current.phase !== "handoff" ? { ...current, phase: next.phase, cancelling: current.cancelling || next.cancelling } : current);
      }
    } catch { /* Other operation errors remain visible; status polling never starts a login. */ }
  }, [call]);
  useEffect(() => {
    void readActiveAuth();
    const timer = window.setInterval(() => void readActiveAuth(), 1500);
    return () => { window.clearInterval(timer); };
  }, [readActiveAuth]);
  useEffect(() => { onBusyChange?.(Boolean(busy || activeAuth)); }, [busy, activeAuth, onBusyChange]);
  async function run(label: string, operation: () => Promise<void>) {
    if (inFlight.current) return;
    onBusyChange?.(true);
    inFlight.current = true; setBusy(label); setMessage(""); setError(""); setErrorTarget(label);
    try { await operation(); } catch (caught) { if (mounted.current) setError(String(caught)); }
    finally { inFlight.current = false; if (mounted.current) { setBusy(""); setLogin(null); } await readActiveAuth(); }
  }
  async function connect() {
    const next = await call<BrokerOverview>("save_broker_connection", { endpoint, adminKey });
    if (mounted.current) { endpointDirty.current = false; acceptOverview(next); setAdminKey(""); setEditing(false); setMessage("续期服务已连接"); }
  }
  function openConnectionEditor() {
    endpointDirty.current = false;
    setEndpoint(overviewRef.current?.endpoint ?? endpoint);
    setAdminKey("");
    setEditing(true);
    setConnectionDetailsOpen(false);
  }
  async function reconnect() {
    setMessage("");
    setError("");
    try {
      await read();
      if (mounted.current && overviewRef.current?.connected) setMessage("续期服务已重新连接");
    } catch {
      // read() already records the bounded connection error and retains the
      // last known authorization snapshot.
    }
  }
  async function browserLogin(row: BrokerRow) {
    if (browserBusy) throw new Error("浏览器正在启动或关闭，请稍后再授权");
    setLogin({ name: row.name, phase: "preparing", cancelling: false });
    const status = await call<AuthStatus>("login_account_auth", { name: row.name, profileId: row.profile_id });
    const update = status?.authorization_name_update;
    if (mounted.current && update?.kind === "updated" && update.profile_id === row.profile_id) {
      acceptOverviewLabel({ name: row.name, profile_id: update.profile_id, authorized_name: update.authorized_name });
    }
    const warning = update?.kind === "conflict" ? "；该邮箱已被其他环境使用，保留当前名称"
      : update?.kind === "not_saved" ? "；环境名称未更新，请重新读取账号列表" : "";
    return warning;
  }
  function acceptOverviewLabel(label: AuthorizationLabel) {
    const snapshot = overviewRef.current;
    if (snapshot) acceptOverview({ ...snapshot, accounts: snapshot.accounts.map(current =>
      current.profile_id === label.profile_id && current.name === label.name ? { ...current, ...label } : current) });
    onAuthorizationNameSynced?.(label);
  }
  async function completeAuthorization(row: BrokerRow, logIn: boolean, pushToBroker: boolean, message: string) {
    const warning = logIn ? await browserLogin(row) : "";
    try {
      if (pushToBroker) {
        if (logIn && mounted.current) setLogin({ name: row.name, phase: "handoff", cancelling: false });
        await call("broker_push_account", { name: row.name, profileId: row.profile_id });
      }
    } catch (caught) {
      try { await read(); } catch { /* Preserve the original handoff error. */ }
      throw caught;
    }
    if (mounted.current) {
      setIdentityResetTarget(current => current === row.profile_id ? null : current);
      setCpaAction(current => current?.profileId === row.profile_id ? null : current);
      setMessage(message + warning);
    }
    try { await read(); } catch { /* Status readback does not undo a saved authorization. */ }
  }
  async function authorize(row: BrokerRow, reauthorize: boolean) {
    try {
      await completeAuthorization(row, reauthorize || row.local.state === "missing", true, reauthorize
        ? "重新授权成功，新凭据已保存；请点击“同步到 CPA”更新凭据"
        : "授权已交给 Broker；本机已停止刷新这条授权链");
    } catch (caught) {
      // A normal reauthorization may discover that the OAuth page used a
      // different account. Keep the old grant intact and immediately expose
      // the explicit switch confirmation instead of making the user hunt for
      // the action after the error has been dismissed.
      if (isIdentityMismatchMessage(String(caught)) && mounted.current) setIdentityResetTarget(row.profile_id);
      throw caught;
    }
  }
  async function resetIdentityAndReauthorize(row: BrokerRow) {
    // An overview started before confirmation can still contain the old grant.
    await pendingRead.current?.catch(() => {});
    const shouldPushToBroker = Boolean(row.remote || brokerConnected);
    await call("broker_reset_identity", { name: row.name, profileId: row.profile_id });
    if (mounted.current) {
      const snapshot = overviewRef.current;
      if (snapshot) acceptOverview({ ...snapshot, accounts: snapshot.accounts.map(current => current.profile_id !== row.profile_id ? current : {
        ...current, remote: null, local: { account: current.name, state: "missing", email: null, plan_type: null, expires_at: null,
          last_refresh_at: null, auto_refresh: false, next_retry_at: null, authority: "no_trace", message: null },
      }) });
      setIdentityResetTarget(current => current === row.profile_id ? null : current);
      setQuotaByProfile(current => { const next = { ...current }; delete next[row.profile_id]; return next; });
      setQuotaErrors(current => { const next = { ...current }; delete next[row.profile_id]; return next; });
      const quotaKey = `${snapshot?.endpoint}:${row.profile_id}:`;
      for (const key of quotaAttempted.current) if (key.startsWith(quotaKey)) quotaAttempted.current.delete(key);
      setCockpitDeliveries(current => { const next = { ...current }; delete next[row.profile_id]; return next; });
      setMessage("旧授权已解除，正在打开授权页。请在授权页选择要绑定的账号。");
    }
    try {
      await completeAuthorization(row, true, shouldPushToBroker, shouldPushToBroker
        ? "新的授权账号已接入 Broker，请按需同步到 CPA" : "新的授权账号已保存");
    } catch (caught) {
      if (mounted.current) setMessage("旧授权已解除，新授权未完成；可再次点击“授权”，无需再次清理。");
      try { await read(); } catch { /* Keep the failed login visible. */ }
      throw caught;
    }
  }
  async function updateCpa(row: BrokerRow, enabled: boolean) {
    // A second click is a retry after the row recorded a consumer error. Clear
    // that stale alert at the retry boundary so the real WebView cannot keep
    // showing the first failure while the new request is already in flight.
    if (enabled && row.remote?.cpa_sync_error) {
      setError("");
      setErrorTarget("");
    }
    setCpaAction({ profileId: row.profile_id, enabled, pending: true });
    try {
      const result = await call<BrokerMetadata>("broker_set_cpa", { profileId: row.profile_id, enabled });
      await read();
      if (result.cpa_sync_error) throw new Error(errors[result.cpa_sync_error] ?? "CPA 操作未完成");
      if (result.cpa_enabled !== enabled) throw new Error("Broker 未确认请求的 CPA 同步状态，请重新读取状态");
      if (enabled && result.cpa_synced_generation !== result.generation) throw new Error("CPA 尚未收到最新凭据，请重试同步");
      if (mounted.current) {
        setCpaAction(null);
        // A retry can succeed after the previous attempt populated the shared
        // panel error. Clear that stale failure explicitly; otherwise the row
        // shows "CPA 已同步" and the old alert at the same time until a later
        // unrelated operation changes state.
        setError("");
        setErrorTarget("");
        setMessage(enabled ? "最新凭据已同步到 CPA，后续续期将自动同步" : result.cpa_projection_removed
          ? "已暂停 CPA 自动同步，托管对象已移除" : "已暂停 Broker 自动同步；服务端未确认从 CPA 移除凭据，请检查 Broker 版本及 CPA 目录配置");
      }
    } catch (caught) {
      if (mounted.current) setCpaAction(enabled ? { profileId: row.profile_id, enabled, pending: false } : null);
      throw caught;
    }
  }
  const readQuota = useCallback(async (row: BrokerRow) => {
    const remote = row.remote;
    if (!remote || authorizationState(row) !== "authorized" || quotaRequestProfile.current) return;
    const endpointAtStart = overviewRef.current?.endpoint;
    quotaAttempted.current.add(`${endpointAtStart}:${row.profile_id}:${remote.generation}`);
    quotaRequestProfile.current = row.profile_id;
    setQuotaLoadingProfile(row.profile_id);
    setQuotaErrors(current => ({ ...current, [row.profile_id]: "" }));
    try {
      const snapshot = await call<CodexQuotaSnapshot>("broker_quota_snapshot", { profileId: row.profile_id });
      const latest = overviewRef.current?.accounts.find(account => account.profile_id === row.profile_id)?.remote;
      if (overviewRef.current?.endpoint !== endpointAtStart || latest?.generation !== remote.generation || latest.account_id !== remote.account_id || latest.email !== remote.email) return;
      if (latest?.error === "reauth_required" || latest?.error === "recovery_required") return;
      if (snapshot.account_id !== remote.account_id || snapshot.email.toLowerCase() !== remote.email.toLowerCase()
        || snapshot.generation !== remote.generation || !Array.isArray(snapshot.windows)) {
        throw new Error("额度与当前账号授权不一致，请重新读取授权状态后重试");
      }
      if (mounted.current) setQuotaByProfile(current => ({ ...current, [row.profile_id]: snapshot }));
      return true;
    } catch (caught) {
      const latest = overviewRef.current?.accounts.find(account => account.profile_id === row.profile_id)?.remote;
      if (mounted.current && overviewRef.current?.endpoint === endpointAtStart && latest?.generation === remote.generation && latest.account_id === remote.account_id && latest.email === remote.email) {
        setQuotaErrors(current => ({ ...current, [row.profile_id]: String(caught) }));
      }
    } finally {
      if (quotaRequestProfile.current === row.profile_id) quotaRequestProfile.current = null;
      if (mounted.current) setQuotaLoadingProfile(current => current === row.profile_id ? null : current);
    }
  }, [call]);
  async function consumeQuotaReset(row: BrokerRow) {
    const remote = overviewRef.current?.accounts.find(account => account.profile_id === row.profile_id)?.remote;
    if (!remote || !overviewRef.current?.connected || authorizationState({ ...row, remote }) !== "authorized") return;
    if (remote.account_id !== row.remote?.account_id || remote.generation !== row.remote.generation) {
      throw new Error("账号授权已变化，请重新确认使用重置卡");
    }
    const endpointAtStart = overviewRef.current.endpoint;
    const requestKey = `notrace-quota-reset:${endpointAtStart}:${row.profile_id}:${remote.account_id}`;
    let requestId = resetRequests.current.get(requestKey);
    try { requestId ??= window.localStorage.getItem(requestKey) ?? undefined; } catch { /* The Broker also retains uncertain attempts. */ }
    requestId ??= typeof window.crypto?.randomUUID === "function"
      ? window.crypto.randomUUID()
      : `notrace-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    resetRequests.current.set(requestKey, requestId);
    try { window.localStorage.setItem(requestKey, requestId); } catch { /* Keep the same ID in memory. */ }
    setResetPending(current => ({ ...current, [row.profile_id]: true }));
    setResetConfirmTarget(null);
    let result: CodexQuotaResetResult;
    try {
      result = await call<CodexQuotaResetResult>("broker_consume_quota_reset", { profileId: row.profile_id, requestId, accountId: remote.account_id });
      if (!["reset", "already_redeemed", "nothing_to_reset", "no_credit"].includes(result?.outcome)) throw new Error("重置结果无效，请重试此次重置");
    } catch (caught) {
      throw new Error(`${String(caught).replace(/^Error:\s*/, "")}；重试会继续确认同一次重置`);
    }
    if (overviewRef.current?.endpoint !== endpointAtStart) return;
    const latest = overviewRef.current.accounts.find(account => account.profile_id === row.profile_id);
    if (latest?.remote?.account_id !== remote.account_id || latest.remote.generation !== remote.generation) return;
    try { await read(); } catch { /* A completed redemption stays complete when metadata cannot be read. */ }
    const quotaUpdated = await readQuota(latest);
    if (quotaUpdated) {
      resetRequests.current.delete(requestKey);
      try { window.localStorage.removeItem(requestKey); } catch { /* The in-memory attempt is complete. */ }
      setResetPending(current => ({ ...current, [row.profile_id]: false }));
    }
    if (mounted.current) setMessage(`${row.name}：${{
      reset: "已使用 1 张重置卡",
      already_redeemed: "此次重置已完成，未重复消耗重置卡",
      nothing_to_reset: "当前额度无需重置，未消耗重置卡",
      no_credit: "没有可用重置卡",
    }[result.outcome]}`);
  }
  async function cancelAuthorization(name: string) {
    setLogin(current => current && { ...current, cancelling: true });
    try {
      const cancelled = await call<boolean>("cancel_account_auth", { name });
      if (!cancelled && mounted.current) setLogin(current => current && { ...current, cancelling: false });
      if (mounted.current) setMessage(cancelled ? `${name}：正在取消授权…` : `${name}：当前没有待取消的浏览器授权`);
      await readActiveAuth();
    } catch (caught) { if (mounted.current) setError(String(caught)); }
  }
  async function importJson() {
    const path = await call<string | null>("choose_broker_json_import_path", {});
    if (!path) return;
    const preview = await call<BrokerJsonPreview>("broker_preview_json", { path });
    if (mounted.current) { setClearImportedRefreshToken(false); setImportMode("manage"); setImportAccountIndex(0); setJsonFormat("auth_json"); setExportRow(null); setImportPreview(preview); }
  }
  async function exportJson(row: BrokerRow) {
    // The native save panel owns the next interaction. Close this overlay
    // before entering that flow so its success message never overlaps a stale
    // export card during the final render.
    if (mounted.current) setExportRow(null);
    const result = await call<BrokerJsonTransferSummary>("broker_export_json", { profileId: row.profile_id, accountName: row.name, format: jsonFormat, includeRefreshToken: preserveRefreshToken });
    if (mounted.current) setMessage(`${row.name} 的 ${jsonFormats.find((item) => item.value === jsonFormat)?.label ?? "JSON"} 已保存（${result.refresh_token_exported ? "包含 refresh_token" : "access-only"}）`);
  }
  async function importCockpitAccess(row: BrokerRow) {
    setCockpitProfile(row.profile_id);
    const endpointAtStart = overviewRef.current?.endpoint ?? null;
    setCockpitDeliveries(current => { const next = { ...current }; delete next[row.profile_id]; return next; });
    let handedOff = false;
    try {
      const result = await call<BrokerCockpitImportSummary>("broker_import_cockpit_access", { profileId: row.profile_id });
      if (!result.handed_off) throw new Error("Cockpit 尚未读取导入包，未确认导入");
      handedOff = true;
      if (mounted.current && overviewRef.current?.endpoint === endpointAtStart) {
        setCockpitDeliveries(current => ({ ...current, [row.profile_id]: { endpoint: endpointAtStart, generation: result.generation } }));
        setMessage(`${result.email}：Cockpit 已接收凭据，将继续保存并读取一次额度；官方未回传最终结果，不必重复点击。${result.background_requested ? "" : result.background_note ?? "系统未确认窗口隐藏，可手动切回。"}`);
      }
    } finally {
      if (handedOff) {
        try { await read(); } catch { /* Keep the handoff result visible when status refresh fails. */ }
      }
      if (mounted.current) setCockpitProfile(null);
    }
  }
  async function convertImportedJson() {
    if (!importPreview) return;
    const result = await call<BrokerJsonTransferSummary>("broker_convert_json", { path: importPreview.path, format: jsonFormat, includeRefreshToken: !clearImportedRefreshToken });
    if (mounted.current) { setImportPreview(null); setMessage(`已转换为 ${jsonFormats.find((item) => item.value === jsonFormat)?.label ?? "JSON"}（${result.refresh_token_exported ? "包含 refresh_token" : "access-only"}，不会写入 Broker）`); }
  }
  async function importAndManageJson() {
    const account = importPreview?.accounts[importAccountIndex];
    if (!importPreview || !account?.email || !account.account_id) return;
    let result: BrokerJsonImportSummary;
    try {
      result = await call<BrokerJsonImportSummary>("broker_import_json", { path: importPreview.path, email: account.email, accountId: account.account_id });
    } catch (caught) {
      try { await read(); } catch { /* Keep the actionable import error in the dialog. */ }
      throw caught;
    }
    if (mounted.current) {
      setImportPreview(null);
      setAccountFilter("all");
      setAccountSearch(result.email);
      setCpaAction(current => current?.profileId === result.profile_id ? null : current);
      setMessage(`${result.email} 已导入并纳管；请点击“同步到 CPA”更新凭据`);
      onImportedAccount?.(result.profile_id);
    }
    try { await read(); } catch { if (mounted.current) setError("导入并纳管已完成，列表读取失败；请点击“读取状态”重试"); }
  }
  const authorized = useCallback((row: BrokerRow) => authorizationState(row) === "authorized", []);
  const authorizationTime = useCallback((row: BrokerRow) => row.remote?.last_refresh_at ?? row.local.last_refresh_at ?? 0, []);
  const expiryTime = useCallback((row: BrokerRow) => row.remote?.expires_at ?? row.local.expires_at ?? 0, []);
  const accountCounts = useMemo(() => {
    const accounts = overview?.accounts ?? [];
    const authorizedCount = accounts.filter(authorized).length;
    const reauthCount = accounts.filter((row) => authorizationState(row) === "reauth_required").length;
    return {
      all: accounts.length,
      authorized: authorizedCount,
      unauthorized: accounts.filter(row => ["never_authorized", "reauth_required"].includes(authorizationState(row))).length,
      reauth: reauthCount,
      never: accounts.filter(row => authorizationState(row) === "never_authorized").length,
    };
  }, [authorized, overview?.accounts]);
  const visibleAccounts = useMemo(() => {
    if (workbench) return accountVisible ? (overview?.accounts ?? []).filter(row => row.profile_id === selectedProfileId).map(row => selectedAccount ? { ...row, ...selectedAccount } : row) : [];
    const query = accountSearch.trim().toLocaleLowerCase();
    const rows = (overview?.accounts ?? []).filter((row) => {
      if (accountFilter === "authorized" && authorizationState(row) !== "authorized") return false;
      if (accountFilter === "unauthorized" && !["never_authorized", "reauth_required"].includes(authorizationState(row))) return false;
      if (accountFilter === "reauth_required" && authorizationState(row) !== "reauth_required") return false;
      if (!query) return true;
      return [accountDisplayName(row), row.local.email, row.remote?.email].some(value => value?.toLocaleLowerCase().includes(query));
    });
    if (accountSort === "default") return rows;
    return [...rows].sort((left, right) => {
      if (accountSort === "name") return accountDisplayName(left).localeCompare(accountDisplayName(right), "zh-CN");
      if (accountSort === "expiry") {
        const difference = expiryTime(left) - expiryTime(right);
        return difference || left.name.localeCompare(right.name, "zh-CN");
      }
      const difference = authorizationTime(right) - authorizationTime(left);
      return difference || left.name.localeCompare(right.name, "zh-CN");
    });
  }, [accountFilter, accountSearch, accountSort, authorized, authorizationTime, expiryTime, overview?.accounts, workbench, selectedProfileId, selectedAccount, accountVisible]);
  const brokerConnected = overview?.connected ?? false;
  useEffect(() => {
    // The workbench represents one selected account, so one bounded read is
    // useful after authorization. The all-account list remains opt-in to avoid
    // issuing hundreds of upstream usage requests at once.
    if (!workbench || !accountVisible || !brokerConnected || busy || activeAuth || visibleAccounts.length !== 1) return;
    const row = visibleAccounts[0];
    if (!row.remote || authorizationState(row) === "reauth_required" || quotaRequestProfile.current) return;
    const attemptKey = `${overview?.endpoint}:${row.profile_id}:${row.remote.generation}`;
    if (quotaAttempted.current.has(attemptKey)) return;
    void readQuota(row);
  }, [accountVisible, brokerConnected, busy, activeAuth, overview?.endpoint, quotaLoadingProfile, readQuota, visibleAccounts, workbench]);
  const filterLabels: Array<{ value: BrokerAccountFilter; label: string }> = [
    { value: "all", label: `全部 ${accountCounts.all}` },
    { value: "authorized", label: `已授权 ${accountCounts.authorized}` },
    { value: "unauthorized", label: `未授权 ${accountCounts.unauthorized}` },
  ];
  const disabled = Boolean(busy || activeAuth);
  const headerHasAuthorization = typeof workbenchHeader === "function";
  const matchedHeaderRow = overview?.accounts.find(row => row.profile_id === selectedProfileId);
  const headerRow = matchedHeaderRow && selectedAccount ? { ...matchedHeaderRow, ...selectedAccount } : matchedHeaderRow;
  const visibleLogin = login ?? (activeAuth ? { name: activeAuth.account, phase: activeAuth.phase, cancelling: activeAuth.cancelling } : null);
  const loginLabel = visibleLogin ? visibleLogin.cancelling ? "正在取消授权…" : visibleLogin.phase === "handoff" ? "授权成功，正在交给 Broker…" : authProgressLabels[visibleLogin.phase] : "";
  const authorizationCommitInFlight = visibleLogin?.phase === "confirming" || visibleLogin?.phase === "saving_credentials";
  const activity = visibleLogin && (<div className="brokerRowFeedback" role="status"><strong>{visibleLogin.name}</strong><p><Loader2 className="spin" size={14} /> {loginLabel}</p>{visibleLogin.phase !== "handoff" && !authorizationCommitInFlight && !(headerHasAuthorization && headerRow?.name === visibleLogin.name) && <button className="secondaryButton" type="button" disabled={visibleLogin.cancelling} onClick={() => void cancelAuthorization(visibleLogin.name)}>取消授权</button>}</div>);
  function authorizationAction(row: BrokerRow, compact = false) {
    const pending = visibleLogin?.name === row.name ? visibleLogin : null;
    const historical = authorizationState(row) === "reauth_required";
    const external = !["no_trace", "broker"].includes(row.local.authority) && row.local.state !== "missing";
    const reconnect = Boolean(row.remote || historical || external);
    const identityMismatch = isIdentityMismatchMessage(row.local.message)
      || (errorTarget === row.profile_id && isIdentityMismatchMessage(error));
    const label = reconnect ? "重新授权" : row.local.state === "missing" ? "授权" : "纳管授权";
    const fullLabel = row.remote ? "重新授权" : historical || external ? "重新授权并纳管" : row.local.state === "missing" ? "授权并纳管" : "交给 Broker";
    const hasCurrentAuthorization = Boolean(row.remote || (row.local.email && row.local.state !== "missing"));
    const canSwitchAuthorization = identityMismatch || hasCurrentAuthorization;
    const currentAuthorizationEmail = row.remote?.email ?? row.local.email;
    const switchDisabled = disabled || browserBusy || (Boolean(row.remote) && !brokerConnected);
    const rowBusy = busy === row.profile_id;
    if (compact && pending) return <button className="authorizationButton authorizationButton-secondary" type="button" disabled={pending.cancelling || pending.phase === "handoff" || authorizationCommitInFlight} onClick={() => void cancelAuthorization(row.name)}>
      {pending.cancelling || pending.phase === "handoff" || authorizationCommitInFlight ? <Loader2 size={16} className="spin" /> : <X size={16} />}{pending.phase === "handoff" ? "保存授权中…" : pending.phase === "confirming" ? "确认凭证中…" : pending.phase === "saving_credentials" ? "保存凭证中…" : pending.cancelling ? "取消中…" : "取消授权"}
    </button>;
    const authorization = <button className={compact ? `authorizationButton${row.remote && !historical ? " authorizationButton-secondary" : ""}` : workbench && (!row.remote || historical) ? "primaryButton" : "secondaryButton"}
      type="button" disabled={disabled || !brokerConnected || browserBusy}
      title={!brokerConnected ? "请先连接续期服务" : browserBusy ? "浏览器操作完成后可授权" : reconnect ? `重新授权 ${accountDisplayName(row)}` : `为 ${accountDisplayName(row)} 授权并启用自动续期`}
      onClick={() => void run(row.profile_id, () => authorize(row, reconnect))}>
      {rowBusy ? <Loader2 className="spin" size={compact ? 16 : 14} /> : <KeyRound size={compact ? 16 : 14} />}{rowBusy ? "授权处理中…" : compact ? label : fullLabel}
    </button>;
    const switchAuthorization = canSwitchAuthorization ? <span className="authorizationMenuWrap" onClick={event => event.stopPropagation()}>
      <button
        className="authorizationMenuTrigger"
        type="button"
        aria-label="更多授权操作"
        aria-haspopup="menu"
        aria-expanded={authorizationMenuTarget === row.profile_id}
        aria-controls={`authorization-menu-${row.profile_id}`}
        disabled={switchDisabled}
        title={switchDisabled && Boolean(row.remote) && !brokerConnected ? "续期服务暂不可用，连接恢复后才能切换 Broker 授权" : "更多授权操作"}
        onClick={() => setAuthorizationMenuTarget(current => current === row.profile_id ? null : row.profile_id)}
      >
        <ChevronDown size={compact ? 15 : 14} aria-hidden="true" />
      </button>
      {authorizationMenuTarget === row.profile_id && <div id={`authorization-menu-${row.profile_id}`} className="contextMenu authorizationMenu" role="menu" aria-label="更多授权操作" onClick={event => event.stopPropagation()}>
        <button
          className="contextMenuItem"
          type="button"
          role="menuitem"
          disabled={switchDisabled}
          title={currentAuthorizationEmail ? `当前授权为 ${currentAuthorizationEmail}` : "清理当前授权绑定并选择另一个 OAuth 账号"}
          onClick={() => {
            setAuthorizationMenuTarget(null);
            setIdentityResetTarget(row.profile_id);
          }}
        >
          <KeyRound size={14} />
          <span className="contextMenuItemLabel">切换授权账号</span>
        </button>
      </div>}
    </span> : null;
    return <>{authorization}{switchAuthorization}</>;
  }
  const headerAuthorization = headerRow ? authorizationAction(headerRow, true) : selectedAccount ? <button className="authorizationButton" type="button" disabled title="正在读取当前账号授权状态"><KeyRound size={16} />授权</button> : null;
  const serviceLabel = !overview ? "连接中" : !overview.configured ? "未配置续期服务" : brokerConnected ? "续期服务已连接" : "续期服务暂不可用";
  const importAccount = importPreview?.accounts[importAccountIndex];
  const importEmail = importAccount?.email?.toLocaleLowerCase() ?? "";
  const importTargets = (overview?.accounts ?? []).filter(row => Boolean(importEmail) && (
    row.name.toLocaleLowerCase() === importEmail
    || row.local.email?.toLocaleLowerCase() === importEmail
    || (row.remote?.account_id === importAccount?.account_id && row.remote?.email.toLocaleLowerCase() === importEmail)
  ));
  const importBlockedReason = !brokerConnected ? "请先连接统一续期服务，再导入并纳管。"
    : !importAccount?.has_refresh_token ? "此账号缺少 refresh_token，不能纳管；可以选择“仅转换文件”保存使用副本。"
    : !importAccount.has_access_token || !importAccount.has_id_token || !importAccount.email || !importAccount.account_id ? "授权文件缺少完整的账号身份或凭据，请使用完整 auth.json。"
    : importTargets.length === 0 ? `NoTrace 中找不到 ${importAccount.email}，请先新建同名账号环境。`
    : importTargets.length > 1 ? "多个 NoTrace 环境使用此邮箱，请先整理账号绑定后再导入。" : "";
  const serviceControls = <div className="brokerPanelHeaderActions">
    <button className="secondaryButton" type="button" disabled={disabled} onClick={event => { jsonTriggerRef.current = event.currentTarget; void run("import-json", importJson); }}><UploadCloud size={14} />{workbench ? "导入 JSON" : "导入/转换 JSON"}</button>
    <button className={workbench ? "iconButton" : "secondaryButton"} aria-label="读取授权状态" title="读取授权状态" type="button" disabled={disabled || readingConnection} onClick={() => void read().catch(() => {})}><RefreshCw size={14} />{!workbench && "读取状态"}</button>
    {workbench && <button ref={connectionTrigger} className={`brokerServiceButton ${brokerConnected ? "connected" : "disconnected"}`} type="button"
      title={overview?.configured ? "查看连接详情" : serviceLabel} aria-controls={connectionDetailsOpen ? connectionDetailsId : undefined}
      aria-expanded={connectionDetailsOpen} disabled={disabled || !overview?.configured || editing}
      onClick={() => setConnectionDetailsOpen(current => !current)}>
      <span className="brokerAuthDot" aria-hidden="true" />{serviceLabel}{overview?.configured && <ChevronDown size={12} aria-hidden="true" />}
    </button>}
  </div>;
  const connectionDetails = workbench && connectionDetailsOpen && !editing && overview?.configured ? <section id={connectionDetailsId} className="brokerConnectionDetails" aria-label="续期服务连接详情">
    <span><small>连接地址</small><strong title={overview.endpoint ?? undefined}>{overview.endpoint ?? "未配置"}</strong></span>
    <span><small>管理密钥</small><strong>已安全保存 · 不回显</strong></span>
    <button className="textButton brokerConnectionChange" type="button" disabled={disabled} onClick={openConnectionEditor}>更换连接</button>
  </section> : null;
  const useInlineServiceControls = workbench && inlineServiceControls && typeof workbenchHeader === "function";
  return <section className={`brokerPanel ${workbench ? "brokerPanelWorkbench" : embedded ? "brokerPanelEmbedded" : ""}`} aria-label={workbench ? "账号工作区" : "统一授权续期"}>
    {!useInlineServiceControls && <div className={`brokerPanelHeader ${embedded ? "brokerPanelHeaderEmbedded" : ""}`}>
      {!workbench && <div>{!embedded && <h2 id="cloak-editor-dialog-title">统一授权续期</h2>}</div>}
      {serviceControls}
    </div>}
    {!useInlineServiceControls && connectionDetails}
    {workbench && (typeof workbenchHeader === "function" ? workbenchHeader(headerAuthorization, serviceControls) : workbenchHeader)}
    {useInlineServiceControls && connectionDetails}
    <div className={workbench ? "workbenchBody" : "brokerPanelBody"}>
    {overview?.configured && !editing && (!workbench || !brokerConnected) && <div className={`brokerConnectionStatus ${brokerConnected ? "connected" : "disconnected"}`}>
      <div className="brokerConnectionStatusCopy" role="status">
        <span className="brokerConnectionStatusDot" aria-hidden="true" />
        <div>
          <strong>{workbench ? "正在自动重连" : serviceLabel}</strong>
          {!brokerConnected && <span>{workbench ? "已保存的连接配置会继续使用" : "正在自动重连；已保存的连接配置会继续使用"}</span>}
        </div>
      </div>
      <div className="brokerConnectionStatusActions">
        {!overview.connected && <button className="textButton brokerConnectionRetry" type="button" disabled={disabled || readingConnection} onClick={() => void reconnect()}>{readingConnection ? <><Loader2 size={13} className="spin" />连接中…</> : "重新连接"}</button>}
        {!workbench && <button ref={connectionTrigger} className="textButton brokerConnectionChange" type="button" onClick={openConnectionEditor} disabled={disabled}>更换连接</button>}
      </div>
    </div>}
    {overview && (!overview.configured || editing) && <div className="brokerConnection">
      <div className="brokerConnectionIntro">
        <strong>{overview.configured ? "更换续期服务" : "连接统一续期服务"}</strong>
        <span>{overview.configured ? "请输入新的管理密钥；原密钥不会回显。" : "首次连接后，地址和管理密钥会安全保存在本机。"}</span>
      </div>
      <input autoFocus={editing} aria-label="Broker 地址" placeholder="续期服务地址" value={endpoint} onChange={event => { endpointDirty.current = true; setEndpoint(event.target.value); }} disabled={disabled} />
      <input aria-label="Broker 管理密钥" type="password" autoComplete="off" placeholder={overview.configured ? "输入新的管理密钥" : "管理密钥"} value={adminKey} onChange={event => setAdminKey(event.target.value)} disabled={disabled} />
      <div className="brokerConnectionActions">
        <button className="primaryButton" type="button" disabled={!endpoint || !adminKey || disabled} onClick={() => void run("connect", connect)}>{busy === "connect" ? <Loader2 className="spin" size={14} /> : <Link2 size={14} />}连接</button>
        {overview.configured && <button className="secondaryButton" type="button" disabled={disabled} onClick={() => {
          endpointDirty.current = false;
          setEndpoint(overviewRef.current?.endpoint ?? endpoint);
          setAdminKey("");
          setEditing(false);
          window.requestAnimationFrame(() => connectionTrigger.current?.focus());
        }}>取消</button>}
      </div>
    </div>}
    {connectionError && <p className="inspectorHint" role={overview ? "status" : "alert"}>{connectionError}</p>}
    {overview?.message && <p className="inspectorHint">{overview.message}</p>}
    {error && !importPreview && !visibleAccounts.some(row => row.profile_id === errorTarget) && <div className="brokerRowFeedback error" role="alert"><strong>{overview?.accounts.find(row => row.profile_id === errorTarget)?.name ?? "操作未完成"}</strong><p>{error}</p></div>}
    {message && <p className="inspectorHint" role="status">{message}</p>}
    {!overview && !error && !connectionError && <p className="inspectorHint">正在读取授权状态…</p>}
    {!workbench && <div className="brokerListToolbar" aria-label="授权账号筛选与排序" aria-busy={!overview}>
      <div className="brokerFilterTabs" role="tablist" aria-label="授权状态筛选">
        {filterLabels.map((filter) => {
          const parentActive = accountFilter === "reauth_required" && filter.value === "unauthorized";
          return <button key={filter.value} className={`brokerFilterTab ${accountFilter === filter.value || parentActive ? "active" : ""}`} disabled={!overview} type="button" role="tab" aria-selected={accountFilter === filter.value || parentActive} onClick={() => setAccountFilter(filter.value)}>{filter.label}</button>;
        })}
      </div>
      {overview && <div className="brokerFilterSummary"><span className="brokerFilterSummaryItem"><span className="brokerAuthDot brokerAuthDot-authorized" aria-hidden="true" />可正常续期 {accountCounts.authorized}</span><button className={`brokerFilterSummaryItem brokerFilterSummaryItemDanger brokerIssueFilter ${accountFilter === "reauth_required" ? "active" : ""}`} type="button" aria-pressed={accountFilter === "reauth_required"} disabled={accountCounts.reauth === 0} onClick={() => { setAccountSearch(""); setAccountFilter(accountFilter === "reauth_required" ? "all" : "reauth_required"); }}><span className="brokerAuthDot brokerAuthDot-reauth_required" aria-hidden="true" />曾授权失效 {accountCounts.reauth}</button><span className="brokerFilterSummaryItem"><span className="brokerAuthDot brokerAuthDot-never_authorized" aria-hidden="true" />从未授权 {accountCounts.never}</span></div>}
      <div className="brokerListControls">
        <label className="brokerSearch"><Search aria-hidden="true" size={14} /><span className="visuallyHidden">搜索授权账号</span><input type="search" aria-label="搜索授权账号" placeholder="搜索邮箱后直接授权" value={accountSearch} onChange={(event) => setAccountSearch(event.target.value)} /></label>
        <label className="brokerSort"><ArrowDownUp aria-hidden="true" size={14} /><span className="visuallyHidden">排序方式</span><select aria-label="排序方式" value={accountSort} onChange={(event) => setAccountSort(event.target.value as BrokerAccountSort)}><option value="default">默认顺序</option><option value="recent">最近授权/续期</option><option value="expiry">访问凭据到期</option><option value="name">账号名称</option></select></label>
      </div>
      <p className="brokerListSummary">{overview ? `显示 ${visibleAccounts.length} / ${accountCounts.all} 个账号${accountFilter === "reauth_required" ? " · 仅显示曾授权失效账号" : accountSearch.trim() ? ` · 搜索“${accountSearch.trim()}”` : ""}` : error ? "授权状态读取失败，请点击“读取状态”重试" : "正在读取授权状态…"}</p>
    </div>}
    {visibleLogin && (workbench || !visibleAccounts.some(row => row.name === visibleLogin.name)) && activity}
    {workbench && busy && !visibleLogin && <p className="brokerOperationStatus" role="status"><Loader2 size={14} className="spin" />{overview?.accounts.find(row => row.profile_id === busy)?.name} · 正在处理，请稍候…</p>}
    <div className="brokerRows" id={workbench ? "workbench-authorization" : undefined} role={workbench ? "tabpanel" : undefined} aria-labelledby={workbench ? "workbench-broker-tab" : undefined} hidden={workbench && !accountVisible}>{visibleAccounts.map(row => {
      const remote = row.remote;
      const accountState = authorizationState(row);
      const historicalAuthorization = accountState === "reauth_required";
      const canManage = ["no_trace", "broker"].includes(row.local.authority);
      const needsLogin = row.local.state === "missing";
      const needsReauthLocal = row.local.state === "reauth_required";
      // Reconnect through the browser for external owners; do not hand over
      // their live refresh token as if NoTrace already owned it.
      const externalGrant = !canManage && !needsLogin && !needsReauthLocal;
      const grantEmail = remote?.email ?? row.local.email;
      const localCycleMatches = !remote || (remote.email.toLowerCase() === row.local.email?.toLowerCase()
        && (!remote.subscription_active_start || remote.subscription_active_start === row.local.subscription_active_start)
        && (!remote.subscription_active_until || remote.subscription_active_until === row.local.subscription_active_until));
      const nextBilling = nextBillingReference(remote?.subscription_active_until ?? (localCycleMatches ? row.local.subscription_active_until : null));
      const rowBusy = busy === row.profile_id;
      const identityMismatch = isIdentityMismatchMessage(row.local.message)
        || (errorTarget === row.profile_id && isIdentityMismatchMessage(error));
      const cachedQuota = quotaByProfile[row.profile_id];
      const quota = remote && cachedQuota?.generation === remote.generation
        && cachedQuota.account_id === remote.account_id && !historicalAuthorization ? cachedQuota : undefined;
      const quotaLoading = quotaLoadingProfile === row.profile_id;
      const cpaSynced = remote?.cpa_enabled && !remote.cpa_sync_error && remote.cpa_synced_generation === remote.generation;
      const cockpitDelivered = remote && !historicalAuthorization && cockpitDeliveries[row.profile_id]?.generation === remote.generation
        && cockpitDeliveries[row.profile_id]?.endpoint === overview?.endpoint;
      const rowCpaAction = cpaAction?.profileId === row.profile_id ? cpaAction : null;
      const retryPause = !remote?.cpa_enabled && remote?.cpa_projection_removed === false && Boolean(remote.cpa_sync_error);
      const headerOwnsAuthorization = headerHasAuthorization && row.profile_id === selectedProfileId;
      const cpaButtonLabel: string | null = rowCpaAction?.pending
        ? rowCpaAction.enabled ? "同步中…" : "暂停中…"
        : retryPause ? "重试移除" : historicalAuthorization
          ? remote?.cpa_enabled ? "暂停 CPA 同步" : null
          : cpaSynced ? "暂停 CPA 同步" : remote?.cpa_sync_error || rowCpaAction ? "重试同步" : "同步到 CPA";
      const localStatus = needsReauthLocal ? "历史授权失效" : needsLogin ? "尚未连接 OAuth" : externalGrant ? `当前凭据由 ${authorityNames[row.local.authority]} 管理` : "本机授权尚未纳管";
      const accountStatusLabel = historicalAuthorization
        ? `未授权 · ${remote?.error === "recovery_required" ? "授权链待确认" : "授权已失效"}`
        : remote
          ? "已授权 · NoTrace Broker 自动续期"
          : row.local.authority === "broker"
            ? "已授权 · 正在确认授权交接"
            : needsLogin
              ? `未授权 · ${localStatus}`
              : `已授权 · ${localStatus}`;
      return <article className={`brokerRow ${historicalAuthorization ? "brokerRowHistorical" : ""}`} key={row.profile_id}>
        <div className="brokerRowTop"><div className="brokerRowMain">{!workbench && <strong>{row.authorized_name ?? row.name}</strong>}<span className={`brokerAuthStatus brokerAuthStatus-${accountState}`}><span className={`brokerAuthDot brokerAuthDot-${accountState}`} aria-hidden="true" />{row.trashed ? "回收站账号" : "浏览器账号"} · {accountState === "unknown" ? "托管状态待确认" : accountStatusLabel}</span>{workbench && <div className="brokerPlanLine">
          <span>{remote?.plan_type || row.local.plan_type ? `套餐：${planLabel(remote ? remote.plan_type : row.local.plan_type)}` : "套餐未知"}</span>
          {nextBilling && <>
            <span className="brokerBillingDate brokerBillingDate-next"><CalendarDays size={13} aria-hidden="true" /><span>下个账单日 {nextBilling.date}</span></span>
            <span className="brokerBillingDate brokerBillingDate-countdown"><Hourglass size={13} aria-hidden="true" /><span>{nextBilling.countdown}</span></span>
          </>}
          {grantEmail && grantEmail !== accountDisplayName(row) ? <span>· 授权账号：{grantEmail}</span> : null}
        </div>}</div>
          <div className="brokerRowActions">{remote ? <>
            {!headerOwnsAuthorization && authorizationAction(row)}
            {!historicalAuthorization && <button className="secondaryButton" type="button" disabled={disabled || !brokerConnected} onClick={() => void run(row.profile_id, async () => { try { await call("broker_refresh_account", { profileId: row.profile_id }); } catch (caught) { await read(); throw caught; } await read(); setMessage("刷新结果已写回 Broker"); })}><RefreshCw size={14} />立即刷新</button>}
            {!historicalAuthorization && <button className="secondaryButton" type="button" disabled={disabled || !brokerConnected || quotaLoadingProfile !== null} title="仅读取上游 Codex 额度，不会刷新授权或消耗主动重置次数" onClick={() => void readQuota(row)}>{quotaLoading ? <Loader2 className="spin" size={14} /> : <RefreshCw size={14} />}{quotaLoading ? "读取中…" : "读取额度"}</button>}
            {cpaButtonLabel && <button className={workbench && !historicalAuthorization && !cpaSynced ? "primaryButton" : "secondaryButton"} type="button" disabled={disabled || !brokerConnected} onClick={() => void run(row.profile_id, () => updateCpa(row, !retryPause && !historicalAuthorization && !cpaSynced))}>{cpaButtonLabel}</button>}
            {!historicalAuthorization && <button className={workbench ? "primaryButton" : "secondaryButton"} type="button" disabled={disabled || !brokerConnected} title="仅导入当前 access token / id token；Cockpit 导入后自动读取一次额度，不刷新 Broker 授权、不发送 refresh_token" onClick={() => void run(row.profile_id, () => importCockpitAccess(row))}>{cockpitProfile === row.profile_id && <Loader2 className="spin" size={14} />}{cockpitProfile === row.profile_id ? "导入中…" : "导入 Cockpit"}</button>}
            <button className="secondaryButton" type="button" disabled={disabled || !brokerConnected} onClick={event => { jsonTriggerRef.current = event.currentTarget; setPreserveRefreshToken(true); setImportPreview(null); setExportRow(row); setJsonFormat("auth_json"); }}><Download size={14} />导出 JSON</button>
          </> : !headerOwnsAuthorization && authorizationAction(row)}</div>
        </div>
        {identityResetTarget === row.profile_id && <div className="brokerQuotaResetConfirm" role="group" aria-label="确认切换授权账号">
          <p>当前授权：{remote?.email ?? row.local.email ?? "身份待确认"}。确认后会归档此环境的旧授权及其 CPA 托管凭据，再打开授权页。无需关闭浏览器，不清除 Cookies；请在授权页选择新账号。授权成功后，环境名称统一更新为新授权邮箱；如有重名则保留当前名称。代理、备注和浏览器环境不变。</p>
          <button type="button" className="secondaryButton" disabled={disabled} onClick={() => setIdentityResetTarget(null)}>取消</button>
          <button type="button" className="primaryButton" disabled={disabled || browserBusy || (!brokerConnected && Boolean(row.remote))} onClick={() => void run(row.profile_id, () => resetIdentityAndReauthorize(row))}>{busy === row.profile_id ? <Loader2 className="spin" size={14} /> : <KeyRound size={14} />}{busy === row.profile_id ? "正在切换…" : "确认清理并重新授权"}</button>
        </div>}
        {!workbench && visibleLogin?.name === row.name && activity}
        {error && errorTarget === row.profile_id && !(historicalAuthorization && repeatsAuthorizationState(error)) && <div className="brokerRowFeedback error" role="alert"><p>{error}</p></div>}
        {historicalAuthorization && <p className="brokerAuthorizationReason" role="status">{remote?.error === "recovery_required" ? "上次刷新结果无法确认，已停止续期。" : "续期凭据失效，已停止自动续期。"}</p>}
        {externalGrant && <p className="brokerJsonHint">重新授权会打开此账号的浏览器，获取新的授权链后纳入统一续期。</p>}
        {workbench && !remote && row.local.expires_at && <div className="brokerStatus"><span>访问凭据到期<b>{time(row.local.expires_at)}</b></span><span>最近更新<b>{time(row.local.last_refresh_at)}</b></span><span>当前管理工具<b>{authorityNames[row.local.authority]}</b></span></div>}
        {remote && <>
          {quota && <section className="brokerQuota" aria-label="账号额度">
            <div className="brokerQuotaHeader"><strong>额度</strong><span>查询于 {time(quota.fetched_at)}</span></div>
            {quota.windows.length > 0 ? <div className="brokerQuotaWindows">{[...quota.windows].sort((a, b) => (a.window_minutes ?? Number.MAX_SAFE_INTEGER) - (b.window_minutes ?? Number.MAX_SAFE_INTEGER)).map((window, index) => <QuotaWindowCard key={`${window.name}-${window.window_minutes ?? "unknown"}-${index}`} window={window} />)}</div> : <p className="brokerQuotaUnavailable">上游未返回额度窗口</p>}
            {(() => {
              const resetCount = quota.reset_count_available && typeof quota.reset_count === "number" && Number.isSafeInteger(quota.reset_count) && quota.reset_count >= 0 ? quota.reset_count : null;
              const resetCreditsTone = resetCount === null ? "unavailable" : resetCount === 0 ? "empty" : "available";
              return <div className="brokerQuotaResetActions"><div className={`brokerQuotaResetCredits brokerQuotaResetCredits-${resetCreditsTone}`} role="status" aria-label="主动重置剩余次数">
                <RotateCcw size={13} aria-hidden="true" />
                <span>主动重置剩余</span>
                <b>{resetCount === null ? "上游未提供" : `${resetCount} 次`}</b>
              </div><button type="button" className="secondaryButton" disabled={disabled || !brokerConnected || quotaLoadingProfile !== null || (resetCount === null || resetCount < 1) && !resetPending[row.profile_id] && !remote.quota_reset_pending} onClick={() => setResetConfirmTarget({ profileId: row.profile_id, accountId: remote.account_id, generation: remote.generation })}><RotateCcw size={14} />{busy === row.profile_id && resetPending[row.profile_id] ? "正在重置…" : resetPending[row.profile_id] || remote.quota_reset_pending ? "重试此次重置" : "使用重置卡"}</button>
                {resetConfirmTarget?.profileId === row.profile_id && resetConfirmTarget.accountId === remote.account_id && resetConfirmTarget.generation === remote.generation && <div className="brokerQuotaResetConfirm" role="group" aria-label="确认使用重置卡">
                  <p>{accountDisplayName(row)}：{resetPending[row.profile_id] || remote.quota_reset_pending ? "继续确认上一次重置结果，复用同一请求，不额外消耗重置卡。" : "使用 1 张重置卡恢复官方支持的额度窗口。确认使用？"}</p>
                  <button type="button" className="secondaryButton" disabled={disabled} onClick={() => setResetConfirmTarget(null)}>取消</button>
                  <button type="button" className="primaryButton" disabled={disabled || !brokerConnected || quotaLoadingProfile !== null} onClick={() => void run(row.profile_id, () => consumeQuotaReset(row))}>确认使用</button>
                </div>}
              </div>;
            })()}
          </section>}
          <div className="brokerStatus"><span>访问凭据到期<b>{time(remote.expires_at)}</b></span><span>最近续期<b>{time(remote.last_refresh_at)}</b></span><span title="从启用统计起累计，只计成功续期；首次授权、重新授权和失败重试不计入。">成功续期<b>{refreshCountLabel(remote.refresh_count)}</b>{remote.refresh_count !== undefined && remote.automatic_refresh_count !== undefined && <small>自动 {remote.automatic_refresh_count} 次 · 手动 {Math.max(0, remote.refresh_count - remote.automatic_refresh_count)} 次</small>}<small>启用统计后累计</small></span><span>{remote.next_retry_at ? "计划重试" : "计划续期"}<b>{time(remote.next_retry_at ?? remote.next_refresh_at)}</b></span><span>CPA<b>{syncLabel(remote)}</b></span><span>Cockpit<b>{remote.cockpit_synced_generation === remote.generation ? "已确认" : cockpitDelivered ? "已接收 · 保存待确认" : "按需导入 · 不自动续期"}</b></span></div>
          {quotaErrors[row.profile_id] && !historicalAuthorization && <p className="brokerError" role="alert">{quotaErrors[row.profile_id].replace(/^(?:Error:\s*)?(?:ChatGPT 授权[：:]\s*)?/, "")}{quota ? "（保留上次快照）" : ""}</p>}
          {remote.error && !historicalAuthorization && <p className="brokerError brokerTransientError">{errors[remote.error] ?? "授权操作未完成"}</p>}
        </>}
      </article>;
    })}</div>
    {overview && visibleAccounts.length === 0 && (!workbench || accountVisible) && <p className="brokerEmpty">{workbench ? "在左侧选择账号，或在上方搜索邮箱后授权。" : "当前筛选没有匹配账号。可以切换“全部”或清空搜索。"}</p>}
    {!!overview?.unmatched.length && <p className="inspectorHint">服务端还有 {overview.unmatched.length} 条未绑定本机浏览器的授权。它们保留在 Broker，不会被窗口自动删除。</p>}
    {children}
    </div>
    {exportRow && createPortal(<div className="brokerJsonOverlay">
      <div ref={jsonDialogRef} tabIndex={-1} className="brokerJsonCard" role="dialog" aria-modal="true" aria-label="导出 JSON" aria-busy={busy === "export-json"}>
      <div className="brokerJsonCardHeader"><div><strong>导出 JSON</strong><span>{exportRow.name}</span></div><button className="iconButton" type="button" disabled={disabled} aria-label="关闭导出 JSON" onClick={() => setExportRow(null)}>×</button></div>
      <label className="brokerJsonField">导出格式<select value={jsonFormat} onChange={(event) => setJsonFormat(event.target.value as BrokerJsonFormat)} disabled={disabled}>{jsonFormats.map((format) => <option value={format.value} key={format.value}>{format.label}</option>)}</select></label>
      {jsonFormat === "auth_json" && <p className="brokerJsonHint">适用于官方 Codex；上传到 CPA 时，请选择“CPA”格式。</p>}
      <label className="brokerJsonCheckbox"><input type="checkbox" checked={!preserveRefreshToken} onChange={(event) => setPreserveRefreshToken(!event.target.checked)} /><span>清空 refresh_token（推荐）</span></label>
      <p className={`brokerJsonNotice ${preserveRefreshToken ? "warning" : ""}`}>{preserveRefreshToken ? "未勾选清空：真实 refresh_token 会写入导出文件；导入 Cockpit/CPA 后可能产生第二个刷新者，仅用于明确迁移或离线备份。" : "已勾选清空：只导出 access token / id token；refresh_token 为空，由 NoTrace Broker 继续负责续期。"}</p>
      {busy === "export-json" && <p className="brokerJsonHint" role="status"><Loader2 className="spin" size={13} />正在读取凭据并保存 JSON，请稍候…</p>}
      {error && errorTarget === "export-json" && <p className="brokerJsonNotice warning" role="alert">{error}</p>}
      <div className="brokerJsonActions"><button className="secondaryButton" type="button" disabled={disabled} onClick={() => setExportRow(null)}>取消</button><button className="primaryButton" type="button" disabled={disabled} onClick={() => void run("export-json", () => exportJson(exportRow))}>{busy === "export-json" ? <Loader2 className="spin" size={14} /> : <Download size={14} />}{busy === "export-json" ? "正在保存…" : "保存 JSON"}</button></div>
      </div>
    </div>, document.body)}
    {importPreview && createPortal(<div className="brokerJsonOverlay">
      <div ref={jsonDialogRef} tabIndex={-1} className="brokerJsonCard" role="dialog" aria-modal="true" aria-label="JSON 导入与转换">
      <div className="brokerJsonCardHeader"><div><strong>导入授权 JSON</strong><span>{importPreview.account_count} 个账号 · {importPreview.detected_format}</span></div><button className="iconButton" type="button" disabled={disabled} aria-label="关闭 JSON 导入与转换" onClick={() => setImportPreview(null)}>×</button></div>
      <p className="brokerJsonPath" title={importPreview.path}>{importPreview.path}</p>
      <div className="brokerFilterTabs brokerJsonMode" role="group" aria-label="JSON 处理方式"><button className={`brokerFilterTab ${importMode === "manage" ? "active" : ""}`} type="button" aria-pressed={importMode === "manage"} disabled={disabled} onClick={() => { setImportMode("manage"); setError(""); }}>导入并纳管</button><button className={`brokerFilterTab ${importMode === "convert" ? "active" : ""}`} type="button" aria-pressed={importMode === "convert"} disabled={disabled} onClick={() => { setImportMode("convert"); setError(""); }}>仅转换文件</button></div>
      {importMode === "manage" && <>
        {importPreview.account_count > 1 && <label className="brokerJsonField">选择要纳管的账号<select aria-label="选择要纳管的账号" value={importAccountIndex} disabled={disabled} onChange={event => { setImportAccountIndex(Number(event.target.value)); setError(""); }}>{importPreview.accounts.map((account, index) => <option key={index} value={index}>{account.email ?? account.account_id ?? `账号 ${index + 1}`}</option>)}</select></label>}
        <div className="brokerJsonImportAccount"><strong>{importAccount?.email ?? importAccount?.account_id ?? "无法识别账号"}</strong><span>{importTargets.length === 1 ? `绑定环境：${importTargets[0].name}${importTargets[0].trashed ? "（回收站）" : ""}` : "等待匹配账号环境"}</span></div>
        <p className={`brokerJsonNotice ${importBlockedReason ? "warning" : ""}`}>{importBlockedReason || `完整凭据将保存到统一续期服务，保留 refresh_token。${importTargets[0]?.remote ? "将更新此账号的授权凭据；" : "导入后无需再打开浏览器授权；"}CPA 同步由你手动点击。`}</p>
        {!importBlockedReason && <p className="brokerJsonHint">纳管后由统一续期服务负责刷新，请停用原工具对同一份凭据的自动刷新。</p>}
      </>}
      {importMode === "convert" && <>
      <div className="brokerJsonAccountList">{importPreview.accounts.slice(0, 6).map((account, index) => <span key={`${account.email ?? account.account_id ?? "account"}-${index}`}><FileJson size={13} />{account.email ?? account.account_id ?? `账号 ${index + 1}`}{account.has_refresh_token ? " · 含 refresh_token" : " · access-only"}</span>)}{importPreview.account_count > 6 && <small>还有 {importPreview.account_count - 6} 个账号</small>}</div>
      <label className="brokerJsonField">转换为<select value={jsonFormat} onChange={(event) => setJsonFormat(event.target.value as BrokerJsonFormat)} disabled={disabled}>{jsonFormats.map((format) => <option value={format.value} key={format.value}>{format.label}</option>)}</select></label>
      <label className="brokerJsonCheckbox"><input type="checkbox" checked={clearImportedRefreshToken} onChange={(event) => setClearImportedRefreshToken(event.target.checked)} /><span>清空 refresh_token（生成 access-only 副本）</span></label>
      <p className={`brokerJsonNotice ${!clearImportedRefreshToken && importPreview.contains_refresh_token ? "warning" : ""}`}>{clearImportedRefreshToken ? "已选择清空：保存的目标文件只含 access token / id token；不会写入 Broker。" : importPreview.contains_refresh_token ? "默认保留输入文件中的真实 refresh_token，用于完整凭据导入/转换；这里只保存目标 JSON，不会自动写入 Broker、CPA 或 Cockpit。" : "输入文件不含 refresh_token，将生成 access-only 目标文件；这里只保存目标 JSON。"}</p>
      </>}
      {error && <p className="brokerRowFeedback error" role="alert">{error}</p>}
      <div className="brokerJsonActions"><button className="secondaryButton" type="button" disabled={disabled} onClick={() => setImportPreview(null)}>关闭</button>{importMode === "manage" ? <button className="primaryButton" type="button" disabled={disabled || Boolean(importBlockedReason)} onClick={() => void run("manage-json", importAndManageJson)}>{busy === "manage-json" ? <Loader2 className="spin" size={14} /> : <UploadCloud size={14} />}{busy === "manage-json" ? "正在导入并纳管…" : "确认导入并纳管"}</button> : <button className="primaryButton" type="button" disabled={disabled} onClick={() => void run("convert-json", convertImportedJson)}><Download size={14} />转换并保存</button>}</div>
      </div>
    </div>, document.body)}
  </section>;
}
