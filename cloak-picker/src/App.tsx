import { BrokerPanel, accountDisplayName, authorizationState, type AuthorizationLabel, type BrokerAccountFilter, type BrokerAccountSort, type BrokerAuthorizationState, type BrokerMetadata, type BrokerOverview } from "./BrokerPanel";
import { Channel, invoke } from "@tauri-apps/api/core";
import {
  ArchiveRestore,
  ArrowDownUp,
  ChartNoAxesColumn,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Folder,
  GripVertical,
  Globe2,
  KeyRound,
  ListChecks,
  Loader2,
  MessageSquareText,
  MoreHorizontal,
  Network,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Store,
  Tag,
  Tags,
  Trash2,
  X,
} from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

const markColorValues = ["green", "blue", "red"] as const;
type MarkColor = (typeof markColorValues)[number];

type Account = {
  name: string;
  authorized_name?: string | null;
  profile_path: string;
  profile_id: string;
  serial: number;
  created_at: number;
  deleted_at: number | null;
  archived: boolean;
  trashed: boolean;
  seed: string;
  group: string | null;
  marked: boolean;
  mark_note: string | null;
  mark_color: MarkColor | null;
  note: string | null;
  region: string | null;
  locale_enabled: boolean;
  proxy_display: string;
  has_proxy: boolean;
};

type LaunchPlan = {
  account: string;
  seed: string;
  profile_path: string;
  extension_runtime_path: string;
  load_extension_paths: string[];
  extra_extension_paths: string[];
  selftest_extension_paths: string[];
  browser_binary: string;
  runtime: BrowserRuntimeStatus;
  engine_major: string;
  engine_version: string;
  proxy: {
    mode: "none" | "direct" | "relay";
    display: string;
    browser_arg: string | null;
    relay_needed: boolean;
  };
  geo: {
    exit_ip: string | null;
    country: string | null;
    timezone: string | null;
    asn: string | null;
    consensus: "agreement" | "single-source" | "conflict" | "unavailable";
    observations: Array<{
      source: string;
      exit_ip: string;
      country: string;
      timezone: string;
      asn: string;
    }>;
  };
  geo_cache_hit: boolean;
  locale: string | null;
  identity: {
    identity_schema_version: number;
    template: "host-native" | "stable-multi-account";
    hardware_profile_id: string;
    gpu_bucket: string;
    render_identity_version: number;
    kernel_version: string;
    engine_version: string;
  };
  argv: string[];
  privacy_failures: string[];
};

type LaunchResult = {
  account: string;
  profile_path: string;
  browser_binary: string;
  url: string;
  pid: number;
  launched_at: number;
  diagnostics: {
    engine_major: string;
    engine_version: string;
    proxy_mode: "none" | "direct" | "relay";
    proxy_display: string;
    exit_ip: string | null;
    country: string | null;
    timezone: string | null;
    asn: string | null;
    geo_consensus: "agreement" | "single-source" | "conflict" | "unavailable";
    identity: LaunchPlan["identity"];
    geo_cache_hit: boolean;
    preflight_ms: number;
    launch_ms: number;
    runtime: BrowserRuntimeStatus;
    capabilities: string[];
  };
};

type BrowserRuntimeStatus = {
  kind: "source-cache" | "local-tcc-runtime" | "custom-binary";
  selection: "current" | "explicit-override" | "fallback";
  provenance: "verified" | "missing" | "invalid" | "mismatch" | "unmanaged";
  blocks_launch: boolean;
  message: string;
};

type LaunchStatus = {
  accountName: string;
  target: "chatgpt" | "web-store";
  phase: "checking" | "starting" | "cancelling" | "cancelled" | "opened" | "failed";
  startedAt: number;
  result?: LaunchResult;
};

type ForceCloseResult = {
  closed: number;
  force_killed: number;
  remaining: number;
  seats: { active: number; limit: number | null } | null;
};

type SeatUsage = { active: number; limit: number | null };

type BrowserProcessStatus = { browser_count: number; helper_count: number };

type ChallengeAuditResult = {
  passed: boolean;
  cancelled?: boolean;
  duration_ms: number;
  browser_sha256: string;
  error: string | null;
  results: Array<{
    name: string;
    passed: boolean;
    details?: {
      issues?: string[];
      challenge?: {
        detected?: boolean;
        blocked?: boolean;
        kind?: string | null;
      };
      apiLoaded?: boolean;
      widgetCompleted?: boolean;
      serverValidation?: { success?: boolean };
    };
    error?: string;
  }>;
};

type ChallengeAuditStatus = {
  phase: "running" | "passed" | "failed" | "cancelled";
  result?: ChallengeAuditResult;
  error?: string;
};

type WorkspaceExportSummary = {
  path: string;
  account_count: number;
  file_count: number;
  total_bytes: number;
  archive_sha256: string;
  manifest_sha256: string;
};

type WorkspaceImportPreview = {
  created_at: number;
  account_count: number;
  file_count: number;
  total_bytes: number;
  manifest_sha256: string;
  includes_picker_state: boolean;
  accounts: Array<{
    source_name: string;
    suggested_name: string;
    name_conflict: boolean;
    profile_id: string;
    profile_id_conflict: boolean;
    source_serial: number;
    target_serial: number;
    serial_conflict: boolean;
  }>;
};

type WorkspacePickerState = {
  schema_version: number;
  group_order: string[];
  account_order: string[];
  collapsed_groups: string[];
  hidden_groups: string[];
  sidebar_width: number;
  mark_presets: string[];
};

type WorkspaceImportSummary = {
  imported_accounts: string[];
  total_bytes: number;
  remapped_serials: number;
  picker_state: WorkspacePickerState | null;
};

type DateCleanupField = "created_at" | "deleted_at";
type DateCleanupAction = "trash" | "permanent";
type DateCleanupScope = "all" | "active" | "trash";

type DateCleanupCriteria = {
  startDate: string;
  endDate: string;
  dateField: DateCleanupField;
  scope: DateCleanupScope;
  action: DateCleanupAction;
};

type DialogState =
  | { kind: "create"; value: string; group: string }
  | { kind: "createGroup"; value: string; returnToManage?: boolean }
  | { kind: "rename"; account: Account; value: string }
  | { kind: "renameGroup"; groupLabel: string; count: number; value: string; returnToManage?: boolean }
  | { kind: "manage"; section: "groups" | "marks" }
  | { kind: "stats" }
  | { kind: "workspace" }
  | { kind: "proxy"; account: Account; value: string }
  | { kind: "region"; account: Account; value: string }
  | { kind: "group"; account: Account; value: string }
  | { kind: "mark"; account: Account; value: string; color: MarkColor }
  | { kind: "note"; account: Account; value: string }
  | { kind: "delete"; account: Account }
  | { kind: "permanentDelete"; account: Account }
  | { kind: "bulkGroup"; accounts: Account[]; value: string }
  | { kind: "bulkMark"; accounts: Account[]; value: string; color: MarkColor }
  | { kind: "bulkDelete"; accounts: Account[] }
  | { kind: "bulkPermanentDelete"; accounts: Account[] }
  | { kind: "deleteGroup"; groupLabel: string; count: number; returnToManage?: boolean }
  | { kind: "deleteTag"; label: string; accounts: Account[] }
  | { kind: "permanentDeleteTag"; label: string; accounts: Account[] }
  | ({ kind: "dateCleanupConfirm"; accounts: Account[] } & DateCleanupCriteria);

type GroupContextMenuState = {
  groupLabel: string;
  count: number;
  returnFocusElement: HTMLElement | null;
  x: number;
  y: number;
};

type AccountContextMenuState = {
  account: Account;
  returnFocusElement: HTMLElement;
  x: number;
  y: number;
};

type AccountDropTarget = {
  name: string;
  edge: "before" | "after";
};

type GroupDropTarget = {
  label: string;
  edge: "before" | "after";
};

type GroupPointerDrag = {
  label: string;
  pointerId: number;
  startX: number;
  startY: number;
  latestX: number;
  latestY: number;
  grabOffsetX: number;
  grabOffsetY: number;
  width: number;
  height: number;
  active: boolean;
  initialOrder: string[];
  captureElement: HTMLElement;
};

type AccountPointerDrag = {
  accountName: string;
  sourceGroup: string;
  pointerId: number;
  startX: number;
  startY: number;
  latestX: number;
  latestY: number;
  grabOffsetX: number;
  grabOffsetY: number;
  width: number;
  height: number;
  active: boolean;
  captureElement: HTMLButtonElement;
};

const contextMenuWidth = 140;
const contextMenuHeight = 68;
const accountContextMenuWidth = 184;
const accountContextMenuMaxHeight = 320;
const contextMenuViewportPadding = 8;
const groupDragActivationDistance = 8;
const groupDragAutoScrollEdge = 24;
const groupDragAutoScrollStep = 9;
const accountDragActivationDistance = 8;
const accountDragAutoScrollEdge = 44;
const accountDragAutoScrollStep = 14;

const emptyAccounts: Account[] = [];
const mockMarkOverrides = new Map<string, { marked: boolean; note: string | null; color: MarkColor | null }>();
const mockNoteOverrides = new Map<string, string | null>();
const mockGroupOverrides = new Map<string, string | null>();
const mockCommandCounts = new Map<string, number>();
const mockCommandFailures = new Map<string, number>();
const mockCommandFailuresByAccount = new Map<string, number>();
const mockCancelledLaunches = new Set<string>();
const mockStartupErrorCallbacks = new Map<string, Array<(message: string) => void>>();
const mockTrashedOverrides = new Map<string, boolean>();
const mockPermanentlyDeletedAccounts = new Set<string>();
let mockChallengeAuditCancelled = false;
let mockWorkspaceCancellation = false;
const mockRunningAccounts = new Set<string>();
let mockWindowlessCleanupClosed = 0;
const mockBrokerAccounts = new Map<string, BrokerMetadata>();
const mockAuthorizedNames = new Map<string, string>();
const mockRenamedAccounts = new Map<string, string>();
const mockCreatedAccounts = new Map<string, Account>();
let mockCloseSeats: ForceCloseResult["seats"] = { active: 0, limit: 1 };

export function setMockCloseSeatsForTest(seats: ForceCloseResult["seats"]) {
  mockCloseSeats = seats;
}

export function setMockBrokerAccountsForTest(records: BrokerMetadata[]) {
  mockBrokerAccounts.clear();
  const accounts = mockAccounts();
  records.forEach(record => mockBrokerAccounts.set(accounts.find(account => account.profile_id === record.key)?.name ?? record.email, record));
}

export function resetMockCommandsForTest() {
  mockMarkOverrides.clear();
  mockNoteOverrides.clear();
  mockGroupOverrides.clear();
  mockCommandCounts.clear();
  mockCommandFailures.clear();
  mockCommandFailuresByAccount.clear();
  mockCancelledLaunches.clear();
  mockStartupErrorCallbacks.clear();
  mockTrashedOverrides.clear();
  mockPermanentlyDeletedAccounts.clear();
  mockChallengeAuditCancelled = false;
  mockWorkspaceCancellation = false;
  mockRunningAccounts.clear();
  mockBrokerAccounts.clear();
  mockAuthorizedNames.clear();
  mockRenamedAccounts.clear();
  mockCreatedAccounts.clear();
  mockCloseSeats = { active: 0, limit: 1 };
}

export function mockCommandCountForTest(command: string) {
  return mockCommandCounts.get(command) ?? 0;
}

export function failNextMockCommandForTest(command: string) {
  mockCommandFailures.set(command, (mockCommandFailures.get(command) ?? 0) + 1);
}

export function failNextMockCommandForAccountForTest(command: string, accountName: string) {
  mockCommandFailuresByAccount.set(`${command}:${accountName}`, (mockCommandFailuresByAccount.get(`${command}:${accountName}`) ?? 0) + 1);
}

export function readMockAccountsForTest() {
  return mockAccounts();
}

export function setMockMarkForTest(name: string, note: string, color: MarkColor = "green") {
  mockMarkOverrides.set(name, { marked: true, note, color });
}

export function setMockRunningAccountForTest(name: string) {
  mockRunningAccounts.add(name);
}

export function setMockWindowlessCleanupForTest(closed: number) {
  mockWindowlessCleanupClosed = closed;
}

export function clearMockRunningAccountsForTest() {
  mockRunningAccounts.clear();
  mockWindowlessCleanupClosed = 0;
}

export function setMockAuthorizedNameForTest(name: string, authorizedName: string) {
  mockAuthorizedNames.set(name, authorizedName);
}

export function cancelNextMockChallengeAuditForTest() {
  mockChallengeAuditCancelled = true;
}

/** Test-only hook for the delayed-denial path that the native Channel carries. */
export function emitMockStartupErrorForTest(name: string, message: string, attemptIndex?: number) {
  const callbacks = mockStartupErrorCallbacks.get(name) ?? [];
  const index = attemptIndex ?? callbacks.length - 1;
  callbacks[index]?.(message);
}

type AccountView = "all" | "active" | "trash";
type AccountSearchScope = "all" | "account" | "group" | "tag" | "note";
type RightPaneMode = "broker" | "account";
const allGroupsValue = "__all__";
const allGroupsLabel = "全部";
const ungroupedLabel = "未分组";
const defaultCreateGroup = "codex";
const commonGroups = [defaultCreateGroup, "antigravity", "claude"];
const groupOrderStorageKey = "cloak-picker.groupOrder.v1";
const accountOrderStorageKey = "cloak-picker.accountOrder.v1";
const collapsedGroupsStorageKey = "cloak-picker.collapsedGroups.v1";
const hiddenGroupsStorageKey = "cloak-picker.hiddenGroups.v1";
const sidebarWidthStorageKey = "cloak-picker.sidebarWidth.v1";
const legacyMarkPresetsStorageKey = "cloak-picker.markPresets.v1";
const colorAwareMarkPresetsStorageKey = "cloak-picker.markPresets.v2";
const markPresetsStorageKey = "cloak-picker.markPresets.v3";
const hiddenMarkPresetsStorageKey = "cloak-picker.markPresets.hidden.v1";
const defaultMarkPresets = ["Plus", "自用"] as const;
const maxMarkLength = 24;
const maxNoteLength = 1000;
const maxGroupLength = 40;
const defaultSidebarWidth = 360;
const minSidebarWidth = 280;
const minDetailWidth = 360;
const paneResizerWidth = 8;
const accountSearchScopes: Array<{ value: AccountSearchScope; label: string; placeholder: string }> = [
  { value: "all", label: "全部字段", placeholder: "搜索账号、分组、标签或备注" },
  { value: "account", label: "账号", placeholder: "搜索账号名称或邮箱" },
  { value: "group", label: "分组", placeholder: "搜索分组名称" },
  { value: "tag", label: "标签", placeholder: "搜索账号标签" },
  { value: "note", label: "备注", placeholder: "搜索账号备注" },
];

function accountSearchScopeLabel(scope: AccountSearchScope) {
  return accountSearchScopes.find((option) => option.value === scope)?.label ?? "全部字段";
}

type MarkColorDefinition = {
  label: string;
  solid: string;
  text: string;
  background: string;
  strongBackground: string;
  border: string;
  ring: string;
};

const markColorDefinitions: Record<MarkColor, MarkColorDefinition> = {
  green: {
    label: "绿色",
    solid: "#1a8f4b",
    text: "#13713b",
    background: "#edf9f1",
    strongBackground: "#ddf3e5",
    border: "#a8dbb9",
    ring: "rgba(26, 143, 75, 0.16)",
  },
  blue: {
    label: "蓝色",
    solid: "#0071e3",
    text: "#005fc2",
    background: "#eef6ff",
    strongBackground: "#dcecff",
    border: "#a9cdf3",
    ring: "rgba(0, 113, 227, 0.16)",
  },
  red: {
    label: "红色",
    solid: "#e02b20",
    text: "#b42318",
    background: "#fff2f1",
    strongBackground: "#ffe7e5",
    border: "#f2b9b4",
    ring: "rgba(217, 45, 32, 0.16)",
  },
};

type MarkColorStyle = CSSProperties & {
  "--mark-solid": string;
  "--mark-text": string;
  "--mark-bg": string;
  "--mark-bg-strong": string;
  "--mark-border": string;
  "--mark-ring": string;
};

function markColorStyle(value: unknown): MarkColorStyle {
  const definition = markColorDefinitions[normalizeMarkColor(value)];
  return {
    "--mark-solid": definition.solid,
    "--mark-text": definition.text,
    "--mark-bg": definition.background,
    "--mark-bg-strong": definition.strongBackground,
    "--mark-border": definition.border,
    "--mark-ring": definition.ring,
  };
}

function parseMarkColor(value: unknown): MarkColor | null {
  return typeof value === "string" && markColorValues.includes(value as MarkColor)
    ? (value as MarkColor)
    : null;
}

function normalizeMarkColor(value: unknown): MarkColor {
  return parseMarkColor(value) ?? "green";
}

function markColorLabel(value: unknown): string {
  return markColorDefinitions[normalizeMarkColor(value)].label;
}

type GroupOption = {
  label: string;
  value: string;
};

type GroupFilter = GroupOption & {
  count: number;
};

type ManagedGroup = {
  label: string;
  count: number;
};

export default function App() {
  const [activeAccounts, setActiveAccounts] = useState<Account[]>(emptyAccounts);
  const [trashedAccounts, setTrashedAccounts] = useState<Account[]>(emptyAccounts);
  const [accountView, setAccountView] = useState<AccountView>("active");
  const [selectedName, setSelectedName] = useState<string>("");
  const [rightPaneMode, setRightPaneMode] = useState<RightPaneMode>("broker");
  const [brokerBusy, setBrokerBusy] = useState(false);
  const brokerBusyRef = useRef(false);
  const handleBrokerBusyChange = useCallback((value: boolean) => {
    brokerBusyRef.current = value;
    setBrokerBusy(value);
  }, []);
  const [brokerOverview, setBrokerOverview] = useState<BrokerOverview | null>(null);
  const [authorizationFilter, setAuthorizationFilter] = useState<BrokerAccountFilter>("all");
  const [accountSort, setAccountSort] = useState<BrokerAccountSort>("default");
  const [selectedGroup, setSelectedGroup] = useState<string>(allGroupsValue);
  const [accountSearch, setAccountSearch] = useState("");
  const [accountSearchScope, setAccountSearchScope] = useState<AccountSearchScope>("all");
  const [draggingAccountName, setDraggingAccountName] = useState<string>("");
  const [pressedAccountName, setPressedAccountName] = useState<string>("");
  const [accountDropTarget, setAccountDropTarget] = useState<AccountDropTarget | null>(null);
  const [accountDropGroup, setAccountDropGroup] = useState("");
  const [accountReorderAnnouncement, setAccountReorderAnnouncement] = useState("");
  const [pressedGroupLabel, setPressedGroupLabel] = useState("");
  const [draggingGroupLabel, setDraggingGroupLabel] = useState<string>("");
  const [groupDropTarget, setGroupDropTarget] = useState<GroupDropTarget | null>(null);
  const [dropTargetGroup, setDropTargetGroup] = useState<string>("");
  const [groupOrder, setGroupOrder] = useState<string[]>(() => readStoredStringArray(groupOrderStorageKey));
  const [accountOrder, setAccountOrder] = useState<string[]>(() => readStoredStringArray(accountOrderStorageKey));
  const [sidebarWidth, setSidebarWidth] = useState<number>(() =>
    readStoredNumber(sidebarWidthStorageKey, defaultSidebarWidth),
  );
  const [resizingPane, setResizingPane] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>(() =>
    readStoredStringArray(collapsedGroupsStorageKey),
  );
  const [hiddenGroups, setHiddenGroups] = useState<string[]>(() => readStoredStringArray(hiddenGroupsStorageKey));
  const [busy, setBusy] = useState(false);
  const [planLoading, setPlanLoading] = useState(false);
  const [error, setError] = useState<string>("");
  const [copiedAccountName, setCopiedAccountName] = useState("");
  const [copyAnnouncement, setCopyAnnouncement] = useState("");
  const [launchStatus, setLaunchStatus] = useState<LaunchStatus | null>(null);
  const [challengeAudit, setChallengeAudit] = useState<ChallengeAuditStatus | null>(null);
  const [webStoreStatus, setWebStoreStatus] = useState<{
    accountName: string;
    phase: "opening";
    startedAt: number;
  } | {
    accountName: string;
    phase: "opened";
    result: LaunchResult;
  } | null>(null);
  const [dialogError, setDialogError] = useState<string>("");
  // Kept apart from `error`, which auto-dismisses after five seconds: a failed
  // list load has to stay on screen because it changes what the list means.
  const [loadError, setLoadError] = useState<string>("");
  const [accountsLoading, setAccountsLoading] = useState(true);
  const [plan, setPlan] = useState<LaunchPlan | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [renameAccountRunning, setRenameAccountRunning] = useState(false);
  const [renameClosing, setRenameClosing] = useState(false);
  const renameBusyRef = useRef(false);
  const [bulkSelectionMode, setBulkSelectionMode] = useState(false);
  const [bulkSelectedNames, setBulkSelectedNames] = useState<string[]>([]);
  const [bulkActionMenuOpen, setBulkActionMenuOpen] = useState(false);
  const [bulkStatus, setBulkStatus] = useState("");
  const [forceCloseStatus, setForceCloseStatus] = useState("");
  const [forceCloseBusy, setForceCloseBusy] = useState(false);
  const forceCloseRef = useRef(false);
  const previousBrowserCountRef = useRef<number | null>(null);
  const [browserStatus, setBrowserStatus] = useState<BrowserProcessStatus | null>(null);
  const [seatRecovery, setSeatRecovery] = useState<SeatUsage | null>(null);
  const [groupContextMenu, setGroupContextMenu] = useState<GroupContextMenuState | null>(null);
  const [accountContextMenu, setAccountContextMenu] = useState<AccountContextMenuState | null>(null);
  const groupPointerDragRef = useRef<GroupPointerDrag | null>(null);
  const groupDropTargetRef = useRef<GroupDropTarget | null>(null);
  const groupDragPreviewRef = useRef<HTMLDivElement | null>(null);
  const groupDragFrameRef = useRef<number | null>(null);
  const groupDragSuppressClickRef = useRef(false);
  const groupFilterPositionsRef = useRef<Map<string, { left: number; top: number }>>(new Map());
  const groupFilterAnimationsRef = useRef<Map<string, Animation>>(new Map());
  const accountPointerDragRef = useRef<AccountPointerDrag | null>(null);
  const accountDropTargetRef = useRef<AccountDropTarget | null>(null);
  const accountDropTargetGroupRef = useRef("");
  const accountDragPreviewRef = useRef<HTMLDivElement | null>(null);
  const accountDragFrameRef = useRef<number | null>(null);
  const accountDragSuppressClickRef = useRef(false);
  const accountRowPositionsRef = useRef<Map<string, number>>(new Map());
  const accountRowAnimationsRef = useRef<Map<string, Animation>>(new Map());
  const workspaceRef = useRef<HTMLElement | null>(null);
  const groupFilterRef = useRef<HTMLDivElement | null>(null);
  const accountListRef = useRef<HTMLDivElement | null>(null);
  const resizingPaneRef = useRef(false);
  const dialogTriggerRef = useRef<HTMLElement | null>(null);
  const bulkActionButtonRef = useRef<HTMLButtonElement | null>(null);
  const markSaveInFlightRef = useRef(false);
  const noteSaveInFlightRef = useRef(false);
  const tagDeleteInFlightRef = useRef(false);

  const allAccounts = useMemo(
    () => [...activeAccounts, ...trashedAccounts].sort(compareAccountsByCreatedAt),
    [activeAccounts, trashedAccounts],
  );
  const accounts = accountView === "all" ? allAccounts : accountView === "trash" ? trashedAccounts : activeAccounts;
  const brokerRows = useMemo(() => new Map(brokerOverview?.accounts.map(row => [row.profile_id, row]) ?? []), [brokerOverview]);
  const authorizationStates = useMemo(() => new Map(allAccounts.map(account => {
    const row = brokerRows.get(account.profile_id);
    return [account.profile_id, row ? authorizationState(row) : "unknown"] as const;
  })), [allAccounts, brokerRows]);
  function accountAuthorization(account: Account): BrokerAuthorizationState {
    return authorizationStates.get(account.profile_id) ?? "unknown";
  }
  function matchesAuthorization(account: Account) {
    const state = accountAuthorization(account);
    return authorizationFilter === "all"
      || (authorizationFilter === "authorized" && state === "authorized")
      || (authorizationFilter === "unauthorized" && (state === "never_authorized" || state === "reauth_required"))
      || (authorizationFilter === "reauth_required" && state === "reauth_required");
  }
  const authorizationCounts = {
    all: allAccounts.length,
    authorized: allAccounts.filter(account => accountAuthorization(account) === "authorized").length,
    unauthorized: allAccounts.filter(account => ["never_authorized", "reauth_required"].includes(accountAuthorization(account))).length,
    reauth_required: allAccounts.filter(account => accountAuthorization(account) === "reauth_required").length,
  };
  const orderedAccounts = useMemo(
    () => orderAccountsForView(accounts, accountOrder, accountView),
    [accountOrder, accountView, accounts],
  );
  const allOrderedAccounts = useMemo(() => orderAccounts(allAccounts, accountOrder), [allAccounts, accountOrder]);
  const normalizedAccountSearch = normalizeAccountSearch(accountSearch);
  const hasAccountSearch = normalizedAccountSearch.length > 0;
  const accountSearchMatches = useMemo(
    () =>
      hasAccountSearch
        ? searchAccounts(allOrderedAccounts, normalizedAccountSearch, accountSearchScope).filter(matchesAuthorization)
        : [],
    [accountSearchScope, allOrderedAccounts, hasAccountSearch, normalizedAccountSearch, authorizationFilter, brokerRows],
  );
  const selectedAccountSearchIndex = accountSearchMatches.findIndex((account) => account.name === selectedName);
  const accountSearchIndex = selectedAccountSearchIndex >= 0 ? selectedAccountSearchIndex : 0;
  const accountSearchMatch = accountSearchMatches[accountSearchIndex] ?? null;
  const groupFilters = useMemo(
    () => buildGroupFilters(accounts, groupOrder, hiddenGroups),
    [accounts, groupOrder, hiddenGroups],
  );
  const browsedAccounts = useMemo(
    () =>
      selectedGroup === allGroupsValue
        ? orderedAccounts
        : orderedAccounts.filter((account) => accountGroupLabel(account) === selectedGroup),
    [orderedAccounts, selectedGroup],
  );
  const visibleAccounts = useMemo(() => {
    const visible = hasAccountSearch ? accountSearchMatches : browsedAccounts.filter(matchesAuthorization);
    if (accountSort === "default") return visible;
    return [...visible].sort((left, right) => {
      if (accountSort === "name") return accountDisplayName(left).localeCompare(accountDisplayName(right), "zh-CN");
      const a = brokerRows.get(left.profile_id);
      const b = brokerRows.get(right.profile_id);
      const difference = accountSort === "recent"
        ? (b?.remote?.last_refresh_at ?? b?.local.last_refresh_at ?? 0) - (a?.remote?.last_refresh_at ?? a?.local.last_refresh_at ?? 0)
        : (a?.remote?.expires_at ?? a?.local.expires_at ?? Number.MAX_SAFE_INTEGER) - (b?.remote?.expires_at ?? b?.local.expires_at ?? Number.MAX_SAFE_INTEGER);
      return difference || left.name.localeCompare(right.name, "zh-CN");
    });
  }, [browsedAccounts, hasAccountSearch, accountSearchMatches, authorizationFilter, brokerRows, accountSort]);
  const selected = useMemo(
    () => visibleAccounts.find((account) => account.name === selectedName) ?? visibleAccounts[0] ?? null,
    [visibleAccounts, selectedName],
  );
  // Async handlers close over a stale `selected`; this ref always holds whoever
  // is on screen when a slow call finally resolves.
  const selectedNameRef = useRef<string>("");
  selectedNameRef.current = selected?.name ?? "";
  const launchInFlightRef = useRef<Set<string>>(new Set());
  const launchAttemptSerialRef = useRef(0);
  const launchAttemptRef = useRef<Map<string, number>>(new Map());
  const groupedAccounts = useMemo(() => {
    if (accountView === "trash" || hasAccountSearch || accountSort !== "default" || authorizationFilter !== "all") {
      return visibleAccounts.length > 0
        ? [{ label: accountView === "trash" ? "回收站" : "筛选结果", accounts: visibleAccounts }]
        : [];
    }
    return orderAccountGroups(groupAccounts(visibleAccounts), groupOrder);
  }, [accountView, groupOrder, visibleAccounts, hasAccountSearch, accountSort, authorizationFilter]);
  const groupOptions = useMemo(
    () => buildGroupOptions(accounts, groupOrder, hiddenGroups),
    [accounts, groupOrder, hiddenGroups],
  );
  const managedGroups = useMemo(
    () => buildManagedGroups(activeAccounts, trashedAccounts, groupOrder, hiddenGroups),
    [activeAccounts, groupOrder, hiddenGroups, trashedAccounts],
  );
  const bulkSelectedNameSet = useMemo(() => new Set(bulkSelectedNames), [bulkSelectedNames]);
  const bulkSelectedAccounts = useMemo(
    () => accounts.filter((account) => bulkSelectedNameSet.has(account.name)),
    [accounts, bulkSelectedNameSet],
  );
  const allVisibleAccountsSelected = visibleAccounts.length > 0
    && visibleAccounts.every((account) => bulkSelectedNameSet.has(account.name));
  const someVisibleAccountsSelected = visibleAccounts.some((account) => bulkSelectedNameSet.has(account.name));

  async function refresh(preferredName?: string, view: AccountView = accountView, preferredAccount?: Account) {
    setError("");
    setAccountsLoading(true);
    let nextActiveAccounts: Account[];
    let nextTrashedAccounts: Account[];
    try {
      [nextActiveAccounts, nextTrashedAccounts] = await Promise.all([
        call<Account[]>("list_accounts"),
        call<Account[]>("list_trashed_accounts"),
      ]);
    } catch (caught) {
      // Callers await refresh() outside run(), so an unhandled rejection here
      // used to leave a silently stale list with no message at all.
      setLoadError(errorMessage(caught));
      return;
    } finally {
      setAccountsLoading(false);
    }
    setLoadError("");
    // A successful create/restore can race the list watcher by one tick. Keep
    // the returned account visible for this refresh instead of falling back to
    // whichever older row happens to be first; the next normal poll reconciles
    // it with disk.
    if (preferredAccount && view === "active" && !nextActiveAccounts.some(account => account.name === preferredAccount.name)) {
      nextActiveAccounts = [preferredAccount, ...nextActiveAccounts];
    }
    setActiveAccounts(nextActiveAccounts);
    setTrashedAccounts(nextTrashedAccounts);
    const nextViewAccounts = view === "all" ? [...nextActiveAccounts, ...nextTrashedAccounts] : view === "trash" ? nextTrashedAccounts : nextActiveAccounts;
    const selectionPool = nextViewAccounts;
    const orderedNext = orderAccountsForView(selectionPool, accountOrder, view);
    setSelectedName((current) => {
      if (preferredName && selectionPool.some((account) => account.name === preferredName)) return preferredName;
      if (current && selectionPool.some((account) => account.name === current)) return current;
      return orderedNext[0]?.name ?? "";
    });
  }

  async function applyImportedWorkspaceState(state: WorkspacePickerState | null) {
    if (state?.schema_version === 1) {
      setGroupOrder((current) => mergeUniqueStrings(current, state.group_order));
      setAccountOrder((current) => mergeUniqueStrings(current, state.account_order));
      setCollapsedGroups((current) => mergeUniqueStrings(current, state.collapsed_groups));
      setHiddenGroups((current) => mergeUniqueStrings(current, state.hidden_groups));
      setSidebarWidth(clampNumber(state.sidebar_width, minSidebarWidth, 1_200));
      writeStoredMarkPresets(mergeUniqueStrings(readStoredMarkPresets(), state.mark_presets));
    }
    await refresh();
  }

  async function run<T>(operation: () => Promise<T>): Promise<T | null> {
    setBusy(true);
    setError("");
    setDialogError("");
    try {
      return await operation();
    } catch (caught) {
      const message = errorMessage(caught);
      setError(message);
      setDialogError(message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function forceCloseAllBrowsers() {
    if (forceCloseRef.current || busy) return;
    forceCloseRef.current = true;
    setForceCloseBusy(true);
    setForceCloseStatus("正在关闭所有 CloakBrowser 窗口及后台进程…");
    setBulkStatus("");
    setError("");
    // Invalidate old promises and delayed-denial callbacks before cancellation.
    launchAttemptRef.current.clear();
    setLaunchStatus(null);
    setWebStoreStatus(null);
    try {
      const result = await call<ForceCloseResult>("force_close_all_browsers");
      if (result.remaining > 0) {
        setForceCloseStatus("");
        setError(`仍有 ${result.remaining} 个 CloakBrowser 进程未退出，请再次关闭。`);
      } else {
        setBrowserStatus({ browser_count: 0, helper_count: 0 });
        const closed = result.closed > 0 ? `已关闭所有窗口，清理 ${result.closed} 个进程。` : "本机已无 CloakBrowser 窗口及后台进程。";
        const seatsFull = result.seats?.limit != null && result.seats.active >= result.seats.limit;
        setSeatRecovery(seatsFull ? result.seats : null);
        setForceCloseStatus(seatsFull
          ? `${closed}上游仍显示席位占用 ${result.seats?.active}/${result.seats?.limit}。选择器会自动复查，席位释放后再启动。`
          : result.seats
            ? `${closed}席位已可用，可以重新启动或新建账号。`
            : `${closed}上游席位暂时无法查询，尚未确认释放；重新启动时会再次检查。`);
      }
    } catch (caught) {
      setForceCloseStatus("");
      setError(`关闭浏览器失败：${errorMessage(caught)}`);
    } finally {
      forceCloseRef.current = false;
      setForceCloseBusy(false);
    }
  }

  async function checkSeatAfterBrowserExit(initialSeats?: SeatUsage | null) {
    try {
      const next = initialSeats !== undefined && initialSeats !== null
        ? initialSeats
        : await call<SeatUsage | null>("license_session_status");
      if (forceCloseRef.current) return;
      if (!next) {
        setForceCloseStatus("浏览器窗口已退出，但暂时无法查询上游席位释放状态。稍后会继续检查。");
        return;
      }
      const available = next.limit === null || next.active < next.limit;
      if (available) {
        setSeatRecovery(null);
        setForceCloseStatus("浏览器窗口已退出，上游席位已释放，可以启动浏览器了。");
      } else {
        setSeatRecovery(next);
        setForceCloseStatus(`浏览器窗口已退出；上游仍占用席位 ${next.active}/${next.limit}。自动复查中，释放时间由上游决定。`);
      }
    } catch {
      setForceCloseStatus("浏览器窗口已退出，但暂时无法查询上游席位释放状态。稍后会继续检查。");
    }
  }

  function handleAccountSearchChange(value: string) {
    if (bulkSelectionMode) exitBulkSelection();
    setAccountSearch(value);
    const normalizedSearch = normalizeAccountSearch(value);
    if (!normalizedSearch) return;

    setSelectedGroup(allGroupsValue);
    setAccountView("all");
    const match = searchAccounts(allOrderedAccounts, normalizedSearch, accountSearchScope).filter(matchesAuthorization)[0] ?? null;
    if (!match) return;

    const matchingGroup = accountGroupLabel(match);
    setCollapsedGroups((current) =>
      current.includes(matchingGroup) ? current.filter((label) => label !== matchingGroup) : current,
    );
    setSelectedName(match.name);
  }

  function handleAccountSearchScopeChange(scope: AccountSearchScope) {
    setAccountSearchScope(scope);
    if (!hasAccountSearch) return;
    const match = searchAccounts(allOrderedAccounts, normalizedAccountSearch, scope).filter(matchesAuthorization)[0] ?? null;
    if (match) setSelectedName(match.name);
  }

  function moveAccountSearchMatch(offset: number) {
    if (accountSearchMatches.length < 2) return;
    const nextIndex = (accountSearchIndex + offset + accountSearchMatches.length) % accountSearchMatches.length;
    const match = accountSearchMatches[nextIndex];
    const matchingGroup = accountGroupLabel(match);
    setSelectedGroup(allGroupsValue);
    setCollapsedGroups((current) =>
      current.includes(matchingGroup) ? current.filter((label) => label !== matchingGroup) : current,
    );
    setSelectedName(match.name);
  }

  function handleAccountSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      setAccountSearch("");
      event.currentTarget.blur();
      return;
    }
    if (event.key === "ArrowDown" || (event.key === "Enter" && !event.shiftKey)) {
      event.preventDefault();
      moveAccountSearchMatch(1);
      return;
    }
    if (event.key === "ArrowUp" || (event.key === "Enter" && event.shiftKey)) {
      event.preventDefault();
      moveAccountSearchMatch(-1);
    }
  }

  function handleAccountViewChange(view: AccountView) {
    exitBulkSelection();
    setAccountSearch("");
    setAuthorizationFilter("all");
    setAccountView(view);
  }

  function handleAccountViewTabKey(event: KeyboardEvent<HTMLButtonElement>) {
    moveRovingTabFocus(event, ["all", "active", "trash"], accountView, handleAccountViewChange);
  }

  function handleAccountSelection(name: string) {
    if (accountDragSuppressClickRef.current) return;
    if (bulkSelectionMode) {
      setBulkSelectedNames((current) => toggleStringInArray(current, name));
      setBulkActionMenuOpen(false);
      return;
    }
    setSelectedName(name);
  }

  function handleAuthorizationFilter(filter: BrokerAccountFilter) {
    exitBulkSelection();
    setAccountSearch("");
    setSelectedGroup(allGroupsValue);
    setAccountView("all");
    setAuthorizationFilter(filter);
  }

  function handleImportedAuthorization(profileId: string) {
    const account = allAccounts.find(account => account.profile_id === profileId);
    exitBulkSelection();
    setAccountSearch("");
    setSelectedGroup(allGroupsValue);
    setAccountView("all");
    setAuthorizationFilter("all");
    setRightPaneMode("broker");
    if (account) setSelectedName(account.name);
  }

  function handleAuthorizationNameSynced(synced: AuthorizationLabel) {
    // Only the label changed. Do not restore the view or selection from the start of OAuth.
    const update = (rows: Account[]) => rows.map(account => account.profile_id === synced.profile_id && account.name === synced.name
      ? { ...account, authorized_name: synced.authorized_name } : account);
    setActiveAccounts(update);
    setTrashedAccounts(update);
  }

  function selectManagedTagAccount(account: Account) {
    exitBulkSelection();
    setAccountSearch("");
    setAccountSearchScope("all");
    setAuthorizationFilter("all");
    setSelectedGroup(allGroupsValue);
    setAccountView(account.trashed ? "trash" : "active");
    setCollapsedGroups((current) => current.filter((label) => label !== accountGroupLabel(account)));
    setSelectedName(account.name);
    setRightPaneMode("account");
    setDialog(null);
    window.requestAnimationFrame(() => {
      const row = accountListRef.current?.querySelector<HTMLElement>(".accountRow.selected");
      row?.focus();
      row?.scrollIntoView?.({ block: "center", inline: "nearest" });
    });
  }

  function enterBulkSelection() {
    if (accountView === "all") {
      setAccountView(selected?.trashed ? "trash" : "active");
      setAuthorizationFilter("all");
      setBulkStatus(`批量操作范围：${selected?.trashed ? "回收站" : "活跃"}账号`);
    }
    setAccountSearch("");
    setGroupContextMenu(null);
    setAccountContextMenu(null);
    setBulkActionMenuOpen(false);
    setBulkSelectedNames([]);
    setBulkSelectionMode(true);
  }

  function exitBulkSelection() {
    setBulkActionMenuOpen(false);
    setBulkSelectedNames([]);
    setBulkSelectionMode(false);
  }

  function toggleAllVisibleAccounts() {
    const visibleNames = visibleAccounts.map((account) => account.name);
    setBulkSelectedNames((current) => {
      if (visibleNames.length > 0 && visibleNames.every((name) => current.includes(name))) {
        return current.filter((name) => !visibleNames.includes(name));
      }
      return Array.from(new Set([...current, ...visibleNames]));
    });
    setBulkActionMenuOpen(false);
  }

  async function copyAccountName(accountKey: string, accountName = accountKey) {
    setError("");
    try {
      await copyTextToClipboard(accountName);
      setCopiedAccountName(accountKey);
      setCopyAnnouncement(`已复制账号 ${accountName}`);
    } catch (caught) {
      setCopiedAccountName("");
      setCopyAnnouncement("");
      setError(`复制账号失败：${errorMessage(caught)}`);
    }
  }

  useEffect(() => {
    void run(() => refresh(undefined, "active"));
  }, []);

  const seatRecoveryActive = seatRecovery !== null;
  useEffect(() => {
    if (!seatRecoveryActive) return;
    let cancelled = false;
    let checking = false;
    async function checkSeat() {
      if (checking || forceCloseRef.current) return;
      checking = true;
      try {
        const next = await call<SeatUsage | null>("license_session_status");
        if (cancelled || forceCloseRef.current || !next) return;
        const available = next.limit === null || next.active < next.limit;
        if (available) {
          setSeatRecovery(null);
          setForceCloseStatus("上游席位已释放，可以启动浏览器了。");
        } else {
          setSeatRecovery(next);
          setForceCloseStatus(`本机进程已清理；上游仍占用席位 ${next.active}/${next.limit}。自动复查中，释放时间由上游决定。`);
        }
      } catch {
        // Keep the recovery state visible; a transient status-query failure
        // must not be mistaken for a released seat.
      } finally {
        checking = false;
      }
    }
    void checkSeat();
    const timer = window.setInterval(() => void checkSeat(), 5000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [seatRecoveryActive]);

  useEffect(() => {
    if (selectedGroup === allGroupsValue) return;
    if (!groupFilters.some((group) => group.value === selectedGroup)) {
      setSelectedGroup(allGroupsValue);
    }
  }, [groupFilters, selectedGroup]);

  useEffect(() => {
    if (!hasAccountSearch) return;
    if (selectedGroup !== allGroupsValue) setSelectedGroup(allGroupsValue);
    if (!accountSearchMatch) return;
    const matchingGroup = accountGroupLabel(accountSearchMatch);
    if (accountView !== "all") setAccountView("all");
    setCollapsedGroups((current) =>
      current.includes(matchingGroup) ? current.filter((label) => label !== matchingGroup) : current,
    );
    if (selectedName !== accountSearchMatch.name) setSelectedName(accountSearchMatch.name);
  }, [
    accountSearchMatch?.group,
    accountSearchMatch?.name,
    accountSearchMatch?.trashed,
    accountView,
    hasAccountSearch,
    selectedGroup,
    selectedName,
  ]);

  useEffect(() => {
    if (!accountSearchMatch || selected?.name !== accountSearchMatch.name) return;
    const frame = window.requestAnimationFrame(() => {
      accountListRef.current
        ?.querySelector<HTMLElement>(".accountRow.selected")
        ?.scrollIntoView?.({ block: "center", inline: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [accountSearchMatch?.name, accountView, collapsedGroups, selected?.name, selectedGroup]);

  useEffect(() => {
    writeStoredStringArray(groupOrderStorageKey, groupOrder);
  }, [groupOrder]);

  useLayoutEffect(() => {
    const previousPositions = groupFilterPositionsRef.current;
    groupFilterPositionsRef.current = new Map();
    if (previousPositions.size === 0) return;
    if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }

    const groups = groupFilterRef.current?.querySelectorAll<HTMLElement>(".groupFilterButton[data-group-label]");
    groups?.forEach((group) => {
      const label = group.dataset.groupLabel ?? "";
      if (!label || label === draggingGroupLabel || typeof group.animate !== "function") return;
      const previous = previousPositions.get(label);
      if (!previous) return;
      const bounds = group.getBoundingClientRect();
      const deltaX = previous.left - bounds.left;
      const deltaY = previous.top - bounds.top;
      if (Math.abs(deltaX) < 0.5 && Math.abs(deltaY) < 0.5) return;
      const animation = group.animate(
        [{ transform: `translate3d(${deltaX}px, ${deltaY}px, 0)` }, { transform: "translate3d(0, 0, 0)" }],
        { duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
      groupFilterAnimationsRef.current.set(label, animation);
      animation.addEventListener("finish", () => {
        if (groupFilterAnimationsRef.current.get(label) === animation) {
          groupFilterAnimationsRef.current.delete(label);
        }
      }, { once: true });
    });
  }, [draggingGroupLabel, groupOrder]);

  useEffect(() => {
    writeStoredStringArray(accountOrderStorageKey, accountOrder);
  }, [accountOrder]);

  useLayoutEffect(() => {
    const previousPositions = accountRowPositionsRef.current;
    accountRowPositionsRef.current = new Map();
    if (!draggingAccountName || previousPositions.size === 0) return;
    if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }

    const rows = accountListRef.current?.querySelectorAll<HTMLElement>(".accountRow[data-account-name]");
    rows?.forEach((row) => {
      const name = row.dataset.accountName ?? "";
      if (!name || name === draggingAccountName || typeof row.animate !== "function") return;
      const previousTop = previousPositions.get(name);
      if (previousTop === undefined) return;
      const deltaY = previousTop - row.getBoundingClientRect().top;
      if (Math.abs(deltaY) < 0.5) return;
      const animation = row.animate(
        [{ transform: `translate3d(0, ${deltaY}px, 0)` }, { transform: "translate3d(0, 0, 0)" }],
        { duration: 170, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
      accountRowAnimationsRef.current.set(name, animation);
      animation.addEventListener("finish", () => {
        if (accountRowAnimationsRef.current.get(name) === animation) {
          accountRowAnimationsRef.current.delete(name);
        }
      }, { once: true });
    });
  }, [accountDropGroup, accountDropTarget, draggingAccountName]);

  useEffect(() => {
    if (!draggingAccountName) return;
    scheduleAccountDragPreview();
    function cancelOnEscape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      cancelAccountPointerDrag();
    }
    window.addEventListener("keydown", cancelOnEscape);
    return () => window.removeEventListener("keydown", cancelOnEscape);
  }, [draggingAccountName]);

  useEffect(() => {
    if (!draggingGroupLabel) return;
    scheduleGroupDragPreview();
    function cancelOnEscape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      cancelGroupPointerDrag();
    }
    window.addEventListener("keydown", cancelOnEscape);
    return () => window.removeEventListener("keydown", cancelOnEscape);
  }, [draggingGroupLabel]);

  useEffect(() => () => {
    if (groupDragFrameRef.current !== null) {
      window.cancelAnimationFrame(groupDragFrameRef.current);
    }
    const drag = groupPointerDragRef.current;
    if (drag?.captureElement.hasPointerCapture(drag.pointerId)) {
      drag.captureElement.releasePointerCapture(drag.pointerId);
    }
    groupFilterAnimationsRef.current.forEach((animation) => animation.cancel());
    groupFilterAnimationsRef.current.clear();
    groupPointerDragRef.current = null;
  }, []);

  useEffect(() => () => {
    if (accountDragFrameRef.current !== null) {
      window.cancelAnimationFrame(accountDragFrameRef.current);
    }
    const drag = accountPointerDragRef.current;
    if (drag?.captureElement.hasPointerCapture(drag.pointerId)) {
      drag.captureElement.releasePointerCapture(drag.pointerId);
    }
    accountRowAnimationsRef.current.forEach((animation) => animation.cancel());
    accountRowAnimationsRef.current.clear();
    accountPointerDragRef.current = null;
  }, []);

  useEffect(() => {
    writeStoredStringArray(collapsedGroupsStorageKey, collapsedGroups);
  }, [collapsedGroups]);

  useEffect(() => {
    writeStoredStringArray(hiddenGroupsStorageKey, hiddenGroups);
  }, [hiddenGroups]);

  useEffect(() => {
    writeStoredNumber(sidebarWidthStorageKey, sidebarWidth);
  }, [sidebarWidth]);

  useEffect(() => {
    function clampSidebarToWorkspace() {
      const bounds = workspaceRef.current?.getBoundingClientRect();
      if (!bounds) return;
      const maxSidebarWidth = Math.max(minSidebarWidth, bounds.width - minDetailWidth - paneResizerWidth);
      setSidebarWidth((current) => Math.round(clampNumber(current, minSidebarWidth, maxSidebarWidth)));
    }

    clampSidebarToWorkspace();
    window.addEventListener("resize", clampSidebarToWorkspace);
    return () => window.removeEventListener("resize", clampSidebarToWorkspace);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let checking = false;
    async function check() {
      if (checking || forceCloseRef.current) return;
      checking = true;
      try {
        const cleanup = launchInFlightRef.current.size === 0
          ? await call<ForceCloseResult>("close_browsers_without_windows")
          : null;
        const next = await call<BrowserProcessStatus>("browser_process_status");
        const previous = previousBrowserCountRef.current;
        previousBrowserCountRef.current = next.browser_count;
        if (!cancelled && !forceCloseRef.current) {
          setBrowserStatus(next);
          if (((previous !== null && previous > 0) || (cleanup !== null && cleanup.closed > 0)) && next.browser_count === 0) {
            void checkSeatAfterBrowserExit(cleanup && cleanup.closed > 0 ? cleanup.seats : undefined);
          }
        }
      } catch {
        if (!cancelled) setBrowserStatus(null);
      } finally {
        checking = false;
      }
    }
    void check();
    const timer = window.setInterval(() => void check(), 2000);
    window.addEventListener("focus", check);
    return () => { cancelled = true; window.clearInterval(timer); window.removeEventListener("focus", check); };
  }, []);

  useEffect(() => {
    if (!forceCloseStatus || forceCloseBusy || seatRecoveryActive) return;
    const timer = window.setTimeout(() => setForceCloseStatus(""), 10000);
    return () => window.clearTimeout(timer);
  }, [forceCloseStatus, forceCloseBusy, seatRecoveryActive]);

  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => setError(""), 5000);
    return () => window.clearTimeout(timer);
  }, [error]);

  useEffect(() => {
    if (!copiedAccountName) return;
    const timer = window.setTimeout(() => {
      setCopiedAccountName("");
      setCopyAnnouncement("");
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [copiedAccountName]);

  useEffect(() => {
    if (!bulkStatus) return;
    const timer = window.setTimeout(() => setBulkStatus(""), 2600);
    return () => window.clearTimeout(timer);
  }, [bulkStatus]);

  useEffect(() => {
    const accountNames = new Set(accounts.map((account) => account.name));
    setBulkSelectedNames((current) => current.filter((name) => accountNames.has(name)));
  }, [accounts]);

  const renameTargetAccountName = dialog?.kind === "rename" ? dialog.account.name : "";

  useEffect(() => {
    if (!renameTargetAccountName) {
      setRenameAccountRunning(false);
      setRenameClosing(false);
      return;
    }
    let cancelled = false;
    let checking = false;
    setRenameAccountRunning(false);
    async function checkRunning() {
      if (checking || renameBusyRef.current) return;
      checking = true;
      try {
        const running = await call<boolean>("account_is_running", { name: renameTargetAccountName });
        if (!cancelled && !renameBusyRef.current) {
          setRenameAccountRunning(running);
        }
      } catch {
        // Ignore transient status probe failures; backend rename still enforces safety.
      } finally {
        checking = false;
      }
    }
    void checkRunning();
    const timer = window.setInterval(() => void checkRunning(), 1500);
    window.addEventListener("focus", checkRunning);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", checkRunning);
    };
  }, [renameTargetAccountName]);

  useEffect(() => {
    if (webStoreStatus?.phase !== "opened") return;
    let cancelled = false;
    const checkRunning = () => {
      call<boolean>("account_is_running", { name: webStoreStatus.accountName })
        .then((running) => {
          if (!cancelled && !running) setWebStoreStatus(null);
        })
        .catch(() => {
          if (!cancelled) setWebStoreStatus(null);
        });
    };
    const timer = window.setInterval(checkRunning, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [webStoreStatus]);

  useEffect(() => {
    if (!groupContextMenu && !accountContextMenu && !bulkActionMenuOpen) return;
    const close = () => {
      setGroupContextMenu(null);
      setAccountContextMenu(null);
        setBulkActionMenuOpen(false);
    };
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [accountContextMenu, bulkActionMenuOpen, groupContextMenu]);

  useEffect(() => {
    if (bulkSelectionMode || !selected) {
      setPlan(null);
      setPlanLoading(false);
      return;
    }
    let cancelled = false;
    // Clear first: the panel is already titled with the new account, so keeping
    // the previous plan would show one identity's seed, exit IP and profile path
    // under another account's name until the call returns.
    setPlan(null);
    setPlanLoading(true);
    setError("");
    call<LaunchPlan>("launch_dry_run", { name: selected.name })
      .then((dryRun) => {
        if (!cancelled) setPlan(dryRun);
      })
      .catch((caught) => {
        if (!cancelled) {
          setPlan(null);
          setError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) setPlanLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bulkSelectionMode, selected?.name, selected?.trashed]);

  async function submitDialog(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dialog) return;

    if (dialog.kind === "delete") {
      await confirmDeleteAccount(dialog.account);
      return;
    }

    if (dialog.kind === "permanentDelete") {
      await confirmPermanentDeleteAccount(dialog.account);
      return;
    }

    if (dialog.kind === "bulkDelete") {
      await confirmBulkDelete(dialog.accounts);
      return;
    }

    if (dialog.kind === "bulkPermanentDelete") {
      await confirmBulkPermanentDelete(dialog.accounts);
      return;
    }

    if (dialog.kind === "deleteGroup") {
      await confirmDeleteGroup(dialog.groupLabel);
      return;
    }
    if (dialog.kind === "deleteTag") {
      await confirmDeleteTag(dialog.label, dialog.accounts);
      return;
    }
    if (dialog.kind === "permanentDeleteTag") {
      await confirmBulkPermanentDelete(dialog.accounts, dialog.label);
      return;
    }

    if (dialog.kind === "dateCleanupConfirm") {
      await confirmDateCleanup(dialog, dialog.accounts);
      return;
    }

    if (dialog.kind === "manage" || dialog.kind === "workspace" || dialog.kind === "stats") return;

    const value = dialog.value.trim();
    if (dialog.kind === "createGroup") {
      if (createStandaloneGroup(value)) {
        setDialog(dialog.returnToManage ? { kind: "manage", section: "groups" } : null);
      }
      return;
    }

    if (dialog.kind === "renameGroup") {
      await renameGroup(dialog.groupLabel, value, dialog.returnToManage);
      return;
    }

    if (dialog.kind === "create") {
      if (!value) {
        setDialogError("请输入账号名称。");
        document.getElementById("cloak-account-name")?.focus();
        return;
      }
      const group = dialog.group.trim() || null;
      const account = await run(() => call<Account>("create_account", { name: value, group }));
      if (account) {
        setAccountOrder((current) => [
          account.name,
          ...mergedAccountOrder(current, accounts).filter((name) => name !== account.name),
        ]);
        if (group) {
          setHiddenGroups((current) => current.filter((label) => label !== group));
          setGroupOrder((current) => appendNewGroup(current, groupFilters, group));
          setCollapsedGroups((current) => current.filter((label) => label !== group));
        }
        setDialog(null);
        exitBulkSelection();
        setAccountView("active");
        setAccountSearch("");
        setAuthorizationFilter("all");
        setSelectedGroup(allGroupsValue);
        setSelectedName(account.name);
        await refresh(account.name, "active", account);
        // Keep the explicit post-create selection even if a list watcher
        // completed between the create response and the refresh.
        setSelectedName(account.name);
      }
      return;
    }

    if (dialog.kind === "rename") {
      if (!value || value === accountDisplayName(dialog.account)) {
        setDialog(null);
        return;
      }
      if (renameAccountRunning) {
        setDialogError("该账号浏览器窗口正在运行，请点击「关闭该窗口并重命名」确认关闭窗口后再保存。");
        return;
      }
      let failedWithRunning = false;
      const renamed = await run(async () => {
        try {
          return await call<Account>("rename_account", { oldName: dialog.account.name, newName: value });
        } catch (caught) {
          const raw = caught instanceof Error ? caught.message : String(caught);
          if (raw.startsWith("account is running: ")) {
            failedWithRunning = true;
          }
          throw caught;
        }
      });
      if (failedWithRunning) {
        setRenameAccountRunning(true);
        setDialogError("");
        setError("");
        return;
      }
      if (renamed) {
        setAccountOrder((current) =>
          current.map((name) => (name === dialog.account.name ? renamed.name : name)),
        );
        setDialog(null);
        await refresh(renamed.name);
      }
      return;
    }

    if (dialog.kind === "proxy") {
      const updated = await run(() =>
        call<Account>("set_proxy", {
          name: dialog.account.name,
          value: value || null,
        }),
      );
      if (updated) {
        setDialog(null);
        await refresh(updated.name);
      }
      return;
    }

    if (dialog.kind === "group") {
      await assignAccountGroup(dialog.account, value || null, true);
      return;
    }

    if (dialog.kind === "bulkGroup") {
      await applyBulkGroup(dialog.accounts, value);
      return;
    }

    if (dialog.kind === "note") {
      await saveAccountNote(dialog.account, value);
      return;
    }

    if (dialog.kind === "mark") {
      await saveAccountMark(dialog.account, value, dialog.color);
      return;
    }

    if (dialog.kind === "bulkMark") {
      await applyBulkMark(dialog.accounts, value, dialog.color);
      return;
    }

    const updated = await run(() =>
      call<Account>("set_region", {
        name: dialog.account.name,
        value: value || null,
      }),
    );
    if (updated) {
      setDialog(null);
      await refresh(updated.name);
    }
  }

  function openDialog(next: DialogState, trigger?: HTMLElement | null) {
    dialogTriggerRef.current =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    // Any failed action writes dialogError, so without this reset a brand new
    // dialog opens already showing the previous action's error.
    setDialogError("");
    setDialog(next);
  }

  async function closeAccountBrowserAndRename(account: Account, rawValue: string) {
    const value = rawValue.trim();
    if (!value) {
      setDialogError("请输入新的账号名称。");
      return;
    }
    if (value === accountDisplayName(account)) {
      setDialogError("新名称与当前名称相同，请修改后再重命名。");
      return;
    }
    renameBusyRef.current = true;
    setRenameClosing(true);
    try {
      const renamed = await run(() =>
        call<Account>("close_account_browser_and_rename", {
          oldName: account.name,
          newName: value,
        }),
      );
      if (renamed) {
        setLaunchStatus((current) => (current?.accountName === account.name ? null : current));
        setWebStoreStatus((current) => (current?.accountName === account.name ? null : current));
        setAccountOrder((current) =>
          current.map((name) => (name === account.name ? renamed.name : name)),
        );
        setRenameAccountRunning(false);
        setDialog(null);
        await refresh(renamed.name);
        try {
          const nextStatus = await call<BrowserProcessStatus>("browser_process_status");
          if (!forceCloseRef.current) setBrowserStatus(nextStatus);
        } catch {
          // Keep background browser status polling as fallback.
        }
      }
    } finally {
      renameBusyRef.current = false;
      setRenameClosing(false);
    }
  }

  async function saveAccountMark(account: Account, rawValue: string, color: MarkColor) {
    if (markSaveInFlightRef.current) return;
    const value = rawValue.trim();
    const currentNote = account.mark_note?.trim() || "";
    if (account.marked && value === currentNote && color === normalizeMarkColor(account.mark_color)) {
      setDialog(null);
      return;
    }

    markSaveInFlightRef.current = true;
    try {
      const updated = await run(() =>
        call<Account>("set_mark", {
          name: account.name,
          marked: true,
          note: value || null,
          color,
        }),
      );
      if (updated) {
        setDialog(null);
        await refresh(updated.name);
      }
    } finally {
      markSaveInFlightRef.current = false;
    }
  }

  async function saveAccountNote(account: Account, rawValue: string) {
    if (noteSaveInFlightRef.current) return;
    const value = rawValue.trim();
    if (value === (account.note?.trim() || "")) {
      setDialog(null);
      return;
    }

    noteSaveInFlightRef.current = true;
    try {
      const updated = await run(() =>
        call<Account>("set_note", {
          name: account.name,
          value: value || null,
        }),
      );
      if (updated) {
        setDialog(null);
        await refresh(updated.name);
      }
    } finally {
      noteSaveInFlightRef.current = false;
    }
  }

  function openCreateDialog(trigger?: HTMLElement | null) {
    setError("");
    setDialogError("");
    openDialog({ kind: "create", value: "", group: defaultCreateGroupValue() }, trigger);
  }

  function openManageDialog(section: "groups" | "marks", trigger?: HTMLElement | null) {
    setGroupContextMenu(null);
    setAccountContextMenu(null);
    openDialog({ kind: "manage", section }, trigger);
  }

  function openWorkspaceDialog(trigger?: HTMLElement | null) {
    setGroupContextMenu(null);
    setAccountContextMenu(null);
    openDialog({ kind: "workspace" }, trigger);
  }

  function defaultCreateGroupValue() {
    return defaultCreateGroup;
  }

  function createStandaloneGroup(rawValue: string): boolean {
    const value = rawValue.trim();
    const validationError = groupNameError(value);
    if (validationError) {
      setDialogError(validationError);
      return false;
    }
    if (managedGroups.some((group) => group.label === value)) {
      setDialogError(`分组“${value}”已经存在。`);
      return false;
    }
    setHiddenGroups((current) => current.filter((label) => label !== value));
    setGroupOrder((current) => appendNewGroup(current, groupFilters, value));
    setAccountView("active");
    setSelectedGroup(value);
    setDialogError("");
    return true;
  }

  async function renameGroup(groupLabel: string, rawValue: string, returnToManage = false) {
    const value = rawValue.trim();
    if (value === groupLabel) {
      setDialog(returnToManage ? { kind: "manage", section: "groups" } : null);
      return;
    }
    const validationError = groupNameError(value);
    if (validationError) {
      setDialogError(validationError);
      return;
    }
    if (managedGroups.some((group) => group.label === value && group.label !== groupLabel)) {
      setDialogError(`分组“${value}”已经存在，请换一个名称。`);
      return;
    }

    setBusy(true);
    setError("");
    setDialogError("");
    try {
      const [freshActiveAccounts, freshTrashedAccounts] = await Promise.all([
        call<Account[]>("list_accounts"),
        call<Account[]>("list_trashed_accounts"),
      ]);
      const accountsToRename = [...freshActiveAccounts, ...freshTrashedAccounts].filter(
        (account) => accountGroupLabel(account) === groupLabel,
      );
      const renamedAccounts: Account[] = [];
      try {
        for (const account of accountsToRename) {
          await call<Account>("set_group", { name: account.name, value });
          renamedAccounts.push(account);
        }
      } catch (caught) {
        const rollback = await Promise.allSettled(
          renamedAccounts.map((account) =>
            call<Account>("set_group", { name: account.name, value: groupLabel }),
          ),
        );
        if (rollback.some((result) => result.status === "rejected")) {
          throw new Error(`${errorMessage(caught)}；部分账号回滚失败，请刷新后重试。`);
        }
        throw caught;
      }

      setGroupOrder((current) => renameGroupInOrder(
        current,
        managedGroups.map((group) => group.label),
        groupLabel,
        value,
      ));
      setHiddenGroups((current) => {
        const next = current.filter((label) => label !== groupLabel && label !== value);
        return [...next, groupLabel];
      });
      setCollapsedGroups((current) => renameStringInArray(current, groupLabel, value));
      if (selectedGroup === groupLabel) setSelectedGroup(value);
      setDialog(returnToManage ? { kind: "manage", section: "groups" } : null);
      await refresh(selectedName, accountView);
    } catch (caught) {
      const message = errorMessage(caught);
      setDialogError(message);
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  async function assignAccountGroup(account: Account, value: string | null, closeDialog: boolean): Promise<boolean> {
    const nextGroup = value?.trim() || null;
    const currentGroup = account.group?.trim() || null;
    if (currentGroup === nextGroup) {
      if (closeDialog) setDialog(null);
      return true;
    }

    const updated = await run(() =>
      call<Account>("set_group", {
        name: account.name,
        value: nextGroup,
      }),
    );
    if (!updated) return false;
    if (nextGroup) {
      setHiddenGroups((current) => current.filter((label) => label !== nextGroup));
      setGroupOrder((current) => appendNewGroup(current, groupFilters, nextGroup));
    }
    if (closeDialog) setDialog(null);
    await refresh(updated.name);
    return true;
  }

  function captureAccountRowPositions() {
    const rows = accountListRef.current?.querySelectorAll<HTMLElement>(".accountRow[data-account-name]");
    const positions = new Map<string, number>();
    rows?.forEach((row) => {
      const name = row.dataset.accountName ?? "";
      if (name) positions.set(name, row.getBoundingClientRect().top);
    });
    accountRowAnimationsRef.current.forEach((animation) => animation.cancel());
    accountRowAnimationsRef.current.clear();
    accountRowPositionsRef.current = positions;
  }

  function updateAccountDropDestination(
    target: AccountDropTarget | null,
    groupLabel: string,
    animateLayout = true,
  ) {
    const currentTarget = accountDropTargetRef.current;
    if (
      currentTarget?.name === target?.name
      && currentTarget?.edge === target?.edge
      && accountDropTargetGroupRef.current === groupLabel
    ) {
      return;
    }
    if (animateLayout) captureAccountRowPositions();
    accountDropTargetRef.current = target;
    accountDropTargetGroupRef.current = groupLabel;
    setAccountDropGroup((current) => (current === groupLabel ? current : groupLabel));
    setAccountDropTarget((current) =>
      current?.name === target?.name && current?.edge === target?.edge ? current : target,
    );
    const sourceGroup = accountPointerDragRef.current?.sourceGroup ?? "";
    const highlightedGroup = groupLabel && groupLabel !== sourceGroup ? groupLabel : "";
    setDropTargetGroup((current) => (current === highlightedGroup ? current : highlightedGroup));
  }

  function scheduleAccountDragPreview() {
    if (accountDragFrameRef.current !== null) return;
    accountDragFrameRef.current = window.requestAnimationFrame(() => {
      accountDragFrameRef.current = null;
      const drag = accountPointerDragRef.current;
      const preview = accountDragPreviewRef.current;
      if (!drag?.active) return;
      scrollAccountListForPointer(drag.latestY);
      updateAccountPointerDestination(drag.latestX, drag.latestY, drag);
      if (!preview) return;
      const x = Math.round(drag.latestX - drag.grabOffsetX);
      const y = Math.round(drag.latestY - drag.grabOffsetY);
      preview.style.transform = `translate3d(${x}px, ${y}px, 0) scale(var(--account-drag-scale, 1.012))`;
    });
  }

  function startAccountPointerDrag(event: PointerEvent<HTMLButtonElement>, account: Account) {
    if (account.trashed || event.button !== 0 || event.isPrimary === false) return;
    const target = event.target;
    if (!(target instanceof Element) || !target.closest(".dragHandle")) return;

    const bounds = event.currentTarget.getBoundingClientRect();
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    accountPointerDragRef.current = {
      accountName: account.name,
      sourceGroup: accountGroupLabel(account),
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      latestX: event.clientX,
      latestY: event.clientY,
      grabOffsetX: event.clientX - bounds.left,
      grabOffsetY: event.clientY - bounds.top,
      width: bounds.width,
      height: bounds.height,
      active: false,
      captureElement: event.currentTarget,
    };
    updateAccountDropDestination(null, "", false);
    setPressedAccountName(account.name);
    setSelectedName(account.name);
  }

  function scrollAccountListForPointer(clientY: number) {
    const list = accountListRef.current;
    if (!list) return;
    const bounds = list.getBoundingClientRect();
    if (clientY < bounds.top - 12 || clientY > bounds.bottom + 12) return;
    if (clientY < bounds.top + accountDragAutoScrollEdge) {
      const strength = 1 - Math.max(clientY - bounds.top, 0) / accountDragAutoScrollEdge;
      list.scrollTop -= Math.ceil(accountDragAutoScrollStep * strength);
    } else if (clientY > bounds.bottom - accountDragAutoScrollEdge) {
      const strength = 1 - Math.max(bounds.bottom - clientY, 0) / accountDragAutoScrollEdge;
      list.scrollTop += Math.ceil(accountDragAutoScrollStep * strength);
    }
  }

  function updateAccountPointerDestination(clientX: number, clientY: number, source: AccountPointerDrag) {
    const hit = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    const groupFilter = hit?.closest<HTMLElement>("[data-group-label]");
    const filterGroup = groupFilter?.dataset.groupLabel ?? "";
    if (filterGroup) {
      updateAccountDropDestination(null, filterGroup);
      return;
    }

    let groupElement = hit?.closest<HTMLElement>(".accountGroup[data-account-group]") ?? null;
    if (!groupElement) {
      const list = accountListRef.current;
      const listBounds = list?.getBoundingClientRect();
      if (
        list
        && listBounds
        && clientX >= listBounds.left
        && clientX <= listBounds.right
        && clientY >= listBounds.top
        && clientY <= listBounds.bottom
      ) {
        let nearestDistance = Number.POSITIVE_INFINITY;
        list.querySelectorAll<HTMLElement>(".accountGroup[data-account-group]").forEach((candidate) => {
          const bounds = candidate.getBoundingClientRect();
          const distance = clientY < bounds.top
            ? bounds.top - clientY
            : clientY > bounds.bottom
              ? clientY - bounds.bottom
              : 0;
          if (distance < nearestDistance) {
            nearestDistance = distance;
            groupElement = candidate;
          }
        });
      }
    }

    const targetGroup = groupElement?.dataset.accountGroup ?? "";
    if (!groupElement || !targetGroup) {
      updateAccountDropDestination(null, "");
      return;
    }

    const rows = Array.from(
      groupElement.querySelectorAll<HTMLElement>(".accountRow[data-account-name]"),
    ).filter((row) => row.dataset.accountName !== source.accountName);
    const targetRow = rows.find((row) => {
      const bounds = row.getBoundingClientRect();
      return clientY < bounds.top + bounds.height / 2;
    });
    if (targetRow) {
      updateAccountDropDestination(
        { name: targetRow.dataset.accountName ?? "", edge: "before" },
        targetGroup,
      );
      return;
    }
    const lastRow = rows[rows.length - 1];
    updateAccountDropDestination(
      lastRow ? { name: lastRow.dataset.accountName ?? "", edge: "after" } : null,
      targetGroup,
    );
  }

  function moveAccountPointerDrag(event: PointerEvent<HTMLButtonElement>) {
    const drag = accountPointerDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.latestX = event.clientX;
    drag.latestY = event.clientY;

    if (!drag.active) {
      const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
      if (distance < accountDragActivationDistance) return;
      drag.active = true;
      setAccountSearch("");
      setPressedAccountName("");
      setDraggingAccountName(drag.accountName);
      updateAccountPointerDestination(event.clientX, event.clientY, drag);
    }

    event.preventDefault();
    event.stopPropagation();
    scheduleAccountDragPreview();
  }

  async function commitAccountPointerDrop(
    sourceName: string,
    target: AccountDropTarget | null,
    requestedGroup: string,
  ) {
    const source = accounts.find((account) => account.name === sourceName);
    const targetAccount = target ? accounts.find((account) => account.name === target.name) : null;
    if (!source) return;
    const sourceGroup = accountGroupLabel(source);
    const destinationGroup = requestedGroup || (targetAccount ? accountGroupLabel(targetAccount) : sourceGroup);

    if (destinationGroup === sourceGroup) {
      if (!targetAccount || targetAccount.name === source.name || !target) return;
      setAccountOrder((current) => reorderAccountNames(current, accounts, source.name, targetAccount.name, target.edge));
      setAccountReorderAnnouncement(`${source.name} 的顺序已调整`);
      return;
    }

    const moved = await assignAccountGroup(
      source,
      destinationGroup === ungroupedLabel ? null : destinationGroup,
      false,
    );
    if (!moved) return;
    setAccountOrder((current) => {
      if (targetAccount && target) {
        return reorderAccountNames(current, accounts, source.name, targetAccount.name, target.edge);
      }
      const destinationAccounts = orderAccounts(accounts, current).filter(
        (account) => account.name !== source.name && accountGroupLabel(account) === destinationGroup,
      );
      const lastAccount = destinationAccounts[destinationAccounts.length - 1];
      return lastAccount
        ? reorderAccountNames(current, accounts, source.name, lastAccount.name, "after")
        : mergedAccountOrder(current, accounts);
    });
    setAccountReorderAnnouncement(`${source.name} 已移动到 ${destinationGroup}`);
  }

  function clearAccountPointerDrag() {
    if (accountDragFrameRef.current !== null) {
      window.cancelAnimationFrame(accountDragFrameRef.current);
      accountDragFrameRef.current = null;
    }
    accountRowAnimationsRef.current.forEach((animation) => animation.cancel());
    accountRowAnimationsRef.current.clear();
    accountRowPositionsRef.current = new Map();
    setPressedAccountName("");
    setDraggingAccountName("");
    updateAccountDropDestination(null, "", false);
  }

  function finishAccountPointerDrag(event: PointerEvent<HTMLButtonElement>, cancelled: boolean) {
    const drag = accountPointerDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.active && !cancelled) {
      drag.latestX = event.clientX;
      drag.latestY = event.clientY;
      updateAccountPointerDestination(event.clientX, event.clientY, drag);
    }
    const target = accountDropTargetRef.current;
    const targetGroup = accountDropTargetGroupRef.current;
    accountPointerDragRef.current = null;
    if (drag.captureElement.hasPointerCapture(event.pointerId)) {
      drag.captureElement.releasePointerCapture(event.pointerId);
    }
    if (drag.active) {
      event.preventDefault();
      accountDragSuppressClickRef.current = true;
      window.setTimeout(() => {
        accountDragSuppressClickRef.current = false;
      }, 0);
    }
    if (drag.active && !cancelled) {
      void commitAccountPointerDrop(drag.accountName, target, targetGroup).finally(clearAccountPointerDrag);
    } else {
      clearAccountPointerDrag();
    }
  }

  function cancelAccountPointerDrag() {
    const drag = accountPointerDragRef.current;
    accountPointerDragRef.current = null;
    if (drag?.captureElement.hasPointerCapture(drag.pointerId)) {
      drag.captureElement.releasePointerCapture(drag.pointerId);
    }
    clearAccountPointerDrag();
  }

  function moveAccountFromKeyboard(event: KeyboardEvent<HTMLButtonElement>, account: Account) {
    if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key) || account.trashed) return;
    const siblings = orderedAccounts.filter((candidate) => accountGroupLabel(candidate) === accountGroupLabel(account));
    const sourceIndex = siblings.findIndex((candidate) => candidate.name === account.name);
    const direction = event.key === "ArrowUp" ? -1 : 1;
    const target = siblings[sourceIndex + direction];
    event.preventDefault();
    event.stopPropagation();
    if (!target) {
      setAccountReorderAnnouncement(`${account.name} 已在当前分组的${direction < 0 ? "顶部" : "底部"}`);
      return;
    }
    setAccountOrder((current) =>
      reorderAccountNames(current, accounts, account.name, target.name, direction < 0 ? "before" : "after"),
    );
    setSelectedName(account.name);
    setAccountReorderAnnouncement(
      `${account.name} 已移至第 ${sourceIndex + direction + 1} 位，共 ${siblings.length} 个账号`,
    );
  }

  async function moveAccountFromContextMenu(account: Account, value: string) {
    setAccountContextMenu(null);
    await assignAccountGroup(account, value || null, false);
  }

  function renameAccountFromContextMenu(account: Account, trigger: HTMLElement) {
    setAccountContextMenu(null);
    openDialog({ kind: "rename", account, value: accountDisplayName(account) }, trigger);
  }

  function markAccountFromContextMenu(account: Account, trigger: HTMLElement) {
    setAccountContextMenu(null);
    openDialog(
      {
        kind: "mark",
        account,
        value: account.mark_note ?? "",
        color: normalizeMarkColor(account.mark_color),
      },
      trigger,
    );
  }

  function noteAccountFromContextMenu(account: Account, trigger: HTMLElement) {
    setAccountContextMenu(null);
    openDialog({ kind: "note", account, value: account.note ?? "" }, trigger);
  }

  async function clearAccountMarkFromContextMenu(account: Account) {
    setAccountContextMenu(null);
    const updated = await run(() =>
      call<Account>("set_mark", {
        name: account.name,
        marked: false,
        note: null,
        color: null,
      }),
    );
    if (updated) await refresh(updated.name);
  }

  function deleteAccountFromContextMenu(account: Account, trigger: HTMLElement) {
    setAccountContextMenu(null);
    if (account.trashed) openDialog({ kind: "permanentDelete", account }, trigger);
    else void confirmDeleteAccount(account);
  }

  function openAccountContextMenu(event: MouseEvent<HTMLButtonElement>, account: Account) {
    event.preventDefault();
    event.stopPropagation();
    const menuPosition = placeContextMenu(
      event.clientX,
      event.clientY,
      accountContextMenuWidth,
      accountContextMenuHeight(account.marked, account.trashed),
    );
    setGroupContextMenu(null);
    // Opening a context menu is non-destructive. Preserve an active search so
    // the right-clicked row stays in the same filtered list and keeps its
    // selection while a confirmation dialog is opened or cancelled.
    setSelectedName(account.name);
    setAccountContextMenu({
      account,
      returnFocusElement: event.currentTarget,
      x: menuPosition.x,
      y: menuPosition.y,
    });
  }

  function captureGroupFilterPositions() {
    const positions = new Map<string, { left: number; top: number }>();
    groupFilterRef.current
      ?.querySelectorAll<HTMLElement>(".groupFilterButton[data-group-label]")
      .forEach((group) => {
        const label = group.dataset.groupLabel ?? "";
        if (!label) return;
        const bounds = group.getBoundingClientRect();
        positions.set(label, { left: bounds.left, top: bounds.top });
      });
    groupFilterAnimationsRef.current.forEach((animation) => animation.cancel());
    groupFilterAnimationsRef.current.clear();
    groupFilterPositionsRef.current = positions;
  }

  function resolveGroupDropTarget(clientX: number, clientY: number, sourceLabel: string): GroupDropTarget | null {
    const filter = groupFilterRef.current;
    if (!filter) return null;
    const filterBounds = filter.getBoundingClientRect();
    if (
      clientX < filterBounds.left - 12
      || clientX > filterBounds.right + 12
      || clientY < filterBounds.top - 12
      || clientY > filterBounds.bottom + 12
    ) {
      return groupDropTargetRef.current;
    }

    const candidates = Array.from(
      filter.querySelectorAll<HTMLElement>(".groupFilterButton[data-group-label]"),
    ).filter((group) => group.dataset.groupLabel && group.dataset.groupLabel !== sourceLabel);
    if (candidates.length === 0) return null;

    const hit = (document.elementFromPoint(clientX, clientY) as HTMLElement | null)
      ?.closest<HTMLElement>(".groupFilterButton[data-group-label]");
    let target = hit && hit.dataset.groupLabel !== sourceLabel ? hit : null;
    if (!target) {
      let nearestDistance = Number.POSITIVE_INFINITY;
      for (const candidate of candidates) {
        const bounds = candidate.getBoundingClientRect();
        const deltaX = clientX - (bounds.left + bounds.width / 2);
        const deltaY = clientY - (bounds.top + bounds.height / 2);
        const distance = deltaX * deltaX + deltaY * deltaY;
        if (distance < nearestDistance) {
          nearestDistance = distance;
          target = candidate;
        }
      }
    }
    const label = target?.dataset.groupLabel ?? "";
    if (!target || !label) return null;
    const bounds = target.getBoundingClientRect();
    return {
      label,
      edge: clientX >= bounds.left + bounds.width / 2 ? "after" : "before",
    };
  }

  function updateGroupDropDestination(target: GroupDropTarget | null) {
    const drag = groupPointerDragRef.current;
    if (!drag?.active) return;
    const current = groupDropTargetRef.current;
    if (current?.label === target?.label && current?.edge === target?.edge) return;
    captureGroupFilterPositions();
    groupDropTargetRef.current = target;
    setGroupDropTarget(target);
    if (!target) return;
    setGroupOrder((currentOrder) =>
      reorderGroupLabels(currentOrder, groupFilters, drag.label, target.label, target.edge),
    );
  }

  function updateGroupPointerDestination(clientX: number, clientY: number, drag: GroupPointerDrag) {
    updateGroupDropDestination(resolveGroupDropTarget(clientX, clientY, drag.label));
  }

  function scrollGroupFilterForPointer(clientY: number) {
    const filter = groupFilterRef.current;
    if (!filter) return;
    const bounds = filter.getBoundingClientRect();
    if (clientY < bounds.top - 8 || clientY > bounds.bottom + 8) return;
    if (clientY < bounds.top + groupDragAutoScrollEdge) {
      const strength = 1 - Math.max(clientY - bounds.top, 0) / groupDragAutoScrollEdge;
      filter.scrollTop -= Math.ceil(groupDragAutoScrollStep * strength);
    } else if (clientY > bounds.bottom - groupDragAutoScrollEdge) {
      const strength = 1 - Math.max(bounds.bottom - clientY, 0) / groupDragAutoScrollEdge;
      filter.scrollTop += Math.ceil(groupDragAutoScrollStep * strength);
    }
  }

  function scheduleGroupDragPreview() {
    if (groupDragFrameRef.current !== null) return;
    groupDragFrameRef.current = window.requestAnimationFrame(() => {
      groupDragFrameRef.current = null;
      const drag = groupPointerDragRef.current;
      const preview = groupDragPreviewRef.current;
      if (!drag?.active) return;
      scrollGroupFilterForPointer(drag.latestY);
      updateGroupPointerDestination(drag.latestX, drag.latestY, drag);
      if (!preview) return;
      const x = Math.round(drag.latestX - drag.grabOffsetX);
      const y = Math.round(drag.latestY - drag.grabOffsetY);
      preview.style.transform = `translate3d(${x}px, ${y}px, 0) scale(var(--group-drag-scale, 1.018))`;
    });
  }

  function startGroupPointerDrag(event: PointerEvent<HTMLElement>, group: GroupFilter) {
    if (group.value === allGroupsValue || event.button !== 0 || event.isPrimary === false) return;
    const groupElement = event.currentTarget.closest<HTMLElement>(".groupFilterButton[data-group-label]");
    const captureElement = groupFilterRef.current;
    if (!groupElement || !captureElement) return;
    const bounds = groupElement.getBoundingClientRect();
    event.preventDefault();
    event.stopPropagation();
    groupElement.querySelector<HTMLButtonElement>(".groupFilterSelect")?.focus({ preventScroll: true });
    captureElement.setPointerCapture(event.pointerId);
    const initialOrder = orderGroupLabels(
      groupFilters.filter((item) => item.value !== allGroupsValue).map((item) => item.label),
      groupOrder,
    );
    groupPointerDragRef.current = {
      label: group.label,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      latestX: event.clientX,
      latestY: event.clientY,
      grabOffsetX: event.clientX - bounds.left,
      grabOffsetY: event.clientY - bounds.top,
      width: bounds.width,
      height: bounds.height,
      active: false,
      initialOrder,
      captureElement,
    };
    groupDropTargetRef.current = null;
    setGroupDropTarget(null);
    setPressedGroupLabel(group.label);
  }

  function moveGroupPointerDrag(event: PointerEvent<HTMLElement>) {
    const drag = groupPointerDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.latestX = event.clientX;
    drag.latestY = event.clientY;
    if (!drag.active) {
      const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
      if (distance < groupDragActivationDistance) return;
      drag.active = true;
      setAccountSearch("");
      setPressedGroupLabel("");
      setDraggingGroupLabel(drag.label);
      updateGroupPointerDestination(event.clientX, event.clientY, drag);
    }
    event.preventDefault();
    event.stopPropagation();
    scheduleGroupDragPreview();
  }

  function clearGroupPointerDrag() {
    if (groupDragFrameRef.current !== null) {
      window.cancelAnimationFrame(groupDragFrameRef.current);
      groupDragFrameRef.current = null;
    }
    groupDropTargetRef.current = null;
    setPressedGroupLabel("");
    setDraggingGroupLabel("");
    setGroupDropTarget(null);
  }

  function finishGroupPointerDrag(event: PointerEvent<HTMLElement>, cancelled: boolean) {
    const drag = groupPointerDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const releaseMoved = event.clientX !== drag.latestX || event.clientY !== drag.latestY;
    if (drag.active && !cancelled && (releaseMoved || !groupDropTargetRef.current)) {
      drag.latestX = event.clientX;
      drag.latestY = event.clientY;
      updateGroupPointerDestination(event.clientX, event.clientY, drag);
    }
    groupPointerDragRef.current = null;
    if (drag.captureElement.hasPointerCapture(event.pointerId)) {
      drag.captureElement.releasePointerCapture(event.pointerId);
    }
    if (drag.active) {
      event.preventDefault();
      event.stopPropagation();
      groupDragSuppressClickRef.current = true;
      window.setTimeout(() => {
        groupDragSuppressClickRef.current = false;
      }, 0);
      if (cancelled) {
        captureGroupFilterPositions();
        setGroupOrder(drag.initialOrder);
      } else {
        setAccountReorderAnnouncement(`${drag.label} 分组顺序已调整`);
      }
    }
    clearGroupPointerDrag();
  }

  function cancelGroupPointerDrag() {
    const drag = groupPointerDragRef.current;
    groupPointerDragRef.current = null;
    if (drag?.captureElement.hasPointerCapture(drag.pointerId)) {
      drag.captureElement.releasePointerCapture(drag.pointerId);
    }
    if (drag?.active) {
      captureGroupFilterPositions();
      setGroupOrder(drag.initialOrder);
    }
    clearGroupPointerDrag();
  }

  function moveGroupFromKeyboard(event: KeyboardEvent<HTMLButtonElement>, group: GroupFilter) {
    if (!event.altKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const labels = orderGroupLabels(
      groupFilters.filter((item) => item.value !== allGroupsValue).map((item) => item.label),
      groupOrder,
    );
    const sourceIndex = labels.indexOf(group.label);
    const direction = event.key === "ArrowLeft" ? -1 : 1;
    const targetIndex = sourceIndex + direction;
    if (sourceIndex < 0 || targetIndex < 0 || targetIndex >= labels.length) {
      setAccountReorderAnnouncement(`${group.label} 分组已在${direction < 0 ? "最前" : "最后"}`);
      return;
    }
    captureGroupFilterPositions();
    const nextOrder = [...labels];
    nextOrder.splice(sourceIndex, 1);
    nextOrder.splice(targetIndex, 0, group.label);
    setGroupOrder(nextOrder);
    setAccountSearch("");
    setSelectedGroup(group.value);
    setAccountReorderAnnouncement(`${group.label} 分组已移至第 ${targetIndex + 1} 位`);
  }

  function handleGroupFilterClick(group: GroupFilter) {
    if (groupDragSuppressClickRef.current) {
      groupDragSuppressClickRef.current = false;
      return;
    }
    if (bulkSelectionMode) {
      setBulkSelectedNames([]);
      setBulkActionMenuOpen(false);
    }
    setAccountSearch("");
    if (group.value === allGroupsValue && selectedGroup === allGroupsValue) {
      if (bulkSelectionMode) return;
      toggleAllGroupsCollapsed();
      return;
    }
    setSelectedGroup(group.value);
  }

  function resizeSidebarFromPointer(clientX: number) {
    const bounds = workspaceRef.current?.getBoundingClientRect();
    if (!bounds) return;
    const maxSidebarWidth = Math.max(minSidebarWidth, bounds.width - minDetailWidth - paneResizerWidth);
    const next = clampNumber(clientX - bounds.left, minSidebarWidth, maxSidebarWidth);
    setSidebarWidth(Math.round(next));
  }

  function startPaneResize(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    resizingPaneRef.current = true;
    setResizingPane(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeSidebarFromPointer(event.clientX);
  }

  function movePaneResize(event: PointerEvent<HTMLDivElement>) {
    if (!resizingPaneRef.current) return;
    event.preventDefault();
    resizeSidebarFromPointer(event.clientX);
  }

  function endPaneResize(event: PointerEvent<HTMLDivElement>) {
    if (resizingPaneRef.current && event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    resizingPaneRef.current = false;
    setResizingPane(false);
  }

  function toggleGroupCollapse(groupLabel: string) {
    setAccountSearch("");
    setCollapsedGroups((current) => toggleStringInArray(current, groupLabel));
  }

  function toggleAllGroupsCollapsed() {
    const labels = groupedAccounts.map((group) => group.label);
    if (labels.length === 0) return;
    setCollapsedGroups((current) => {
      const next = new Set(current);
      const allCollapsed = labels.every((label) => next.has(label));
      for (const label of labels) {
        if (allCollapsed) {
          next.delete(label);
        } else {
          next.add(label);
        }
      }
      return [...next];
    });
  }

  async function toggleLocale(account: Account) {
    const updated = await run(() => call<Account>("toggle_locale", { name: account.name }));
    if (updated) await refresh(updated.name);
  }

  async function diagnoseAccount(account: Account) {
    if (account.trashed) return;
    setPlanLoading(true);
    setError("");
    try {
      // launch_preflight resolves GeoIP over the network and takes seconds, so
      // the user can switch accounts while it runs. Applying a late result would
      // pin one account's exit IP onto another's panel — the one thing this
      // button exists to let people trust.
      const checked = await call<LaunchPlan>("launch_preflight", { name: account.name });
      if (selectedNameRef.current !== account.name) return;
      setPlan(checked);
      if (checked.privacy_failures.length > 0) {
        setError(checked.runtime.blocks_launch ? checked.runtime.message : "出口与隐私检查未通过；启动时可选择“仍要打开”或“取消”。");
      }
    } catch (caught) {
      if (selectedNameRef.current !== account.name) return;
      setPlan(null);
      setError(errorMessage(caught));
    } finally {
      if (selectedNameRef.current === account.name) setPlanLoading(false);
    }
  }

  async function auditChallengeCompatibility() {
    setChallengeAudit({ phase: "running" });
    setError("");
    try {
      const result = await call<ChallengeAuditResult>("run_challenge_audit");
      setChallengeAudit({
        phase: result.cancelled ? "cancelled" : result.passed ? "passed" : "failed",
        result,
        error: result.error ?? undefined,
      });
    } catch (caught) {
      const message = errorMessage(caught);
      setChallengeAudit({ phase: "failed", error: message });
      setError(message);
    }
  }

  async function launchAccount(account: Account) {
    if (forceCloseRef.current) return;
    if (brokerBusyRef.current) { setError("授权操作进行中，请完成或取消后再启动浏览器。"); return; }
    setForceCloseStatus("");
    // A row launches on double click, which bypasses the button's disabled
    // state. Without this guard the second call cancels the first, so the user
    // is told "启动已取消" while a third launch quietly opens the browser.
    if (plan?.account === account.name && plan.runtime.blocks_launch) {
      setError(plan.runtime.message);
      return;
    }
    if (launchInFlightRef.current.has(account.name)) return;
    launchInFlightRef.current.add(account.name);
    const attemptId = launchAttemptSerialRef.current + 1;
    launchAttemptSerialRef.current = attemptId;
    launchAttemptRef.current.set(account.name, attemptId);
    let lateStartupError = false;
    const startupError = createStartupErrorChannel((rawMessage) => {
      if (launchAttemptRef.current.get(account.name) !== attemptId) return;
      const message = errorMessage(rawMessage);
      lateStartupError = true;
      setLaunchStatus((current) => {
        if (!current || current.accountName !== account.name || current.phase === "cancelled") return current;
        return { ...current, phase: "failed" };
      });
      if (selectedNameRef.current === account.name) setError(message);
    });
    setError("");
    setLaunchStatus({ accountName: account.name, target: "chatgpt", phase: "checking", startedAt: Date.now() });
    // The backend now performs the privacy/GeoIP preflight and launch in one
    // blocking worker. This avoids the old check-then-launch double network
    // round-trip and lets the native confirmation continue this launch only.
    setLaunchStatus((current) => current?.accountName === account.name ? { ...current, phase: "starting" } : current);
    try {
      const args: Record<string, unknown> = { name: account.name };
      if (startupError) args.startupError = startupError;
      const result = await call<LaunchResult>("launch_account", args);
      // A denial can arrive through the channel before the invoke promise has
      // settled. Never let the normal success continuation overwrite it.
      if (lateStartupError || launchAttemptRef.current.get(account.name) !== attemptId) return;
      applyLaunchDiagnostics(result);
      setLaunchStatus((current) => current?.accountName === account.name
        ? { accountName: result.account, target: "chatgpt", phase: "opened", startedAt: current.startedAt, result }
        : current);
    } catch (caught) {
      if (launchAttemptRef.current.get(account.name) !== attemptId) return;
      const message = errorMessage(caught);
      const cancelled = isLaunchCancelledError(message);
      setLaunchStatus((current) => current?.accountName === account.name
        ? { ...current, phase: cancelled ? "cancelled" : "failed" }
        : current);
      setError(cancelled ? "启动已取消，账号和隐私配置未改变。" : message);
    } finally {
      launchInFlightRef.current.delete(account.name);
    }
  }

  async function launchWebStore(account: Account) {
    if (forceCloseRef.current) return;
    if (brokerBusyRef.current) { setError("授权操作进行中，请完成或取消后再打开商店。"); return; }
    setForceCloseStatus("");
    if (account.trashed) return;
    if (plan?.account === account.name && plan.runtime.blocks_launch) {
      setError(plan.runtime.message);
      return;
    }
    if (launchInFlightRef.current.has(account.name)) return;
    launchInFlightRef.current.add(account.name);
    const attemptId = launchAttemptSerialRef.current + 1;
    launchAttemptSerialRef.current = attemptId;
    launchAttemptRef.current.set(account.name, attemptId);
    let lateStartupError = false;
    const startupError = createStartupErrorChannel((rawMessage) => {
      if (launchAttemptRef.current.get(account.name) !== attemptId) return;
      const message = errorMessage(rawMessage);
      lateStartupError = true;
      setWebStoreStatus((current) => current?.accountName === account.name ? null : current);
      setLaunchStatus((current) => {
        if (!current || current.accountName !== account.name || current.phase === "cancelled") return current;
        return { ...current, phase: "failed" };
      });
      if (selectedNameRef.current === account.name) setError(message);
    });
    setError("");
    setWebStoreStatus({ accountName: account.name, phase: "opening", startedAt: Date.now() });
    setLaunchStatus({ accountName: account.name, target: "web-store", phase: "checking", startedAt: Date.now() });
    setLaunchStatus((current) => current?.accountName === account.name ? { ...current, phase: "starting" } : current);
    try {
      const args: Record<string, unknown> = { name: account.name };
      if (startupError) args.startupError = startupError;
      const result = await call<LaunchResult>("launch_web_store", args);
      if (lateStartupError || launchAttemptRef.current.get(account.name) !== attemptId) return;
      applyLaunchDiagnostics(result);
      setWebStoreStatus({ accountName: result.account, phase: "opened", result });
      setLaunchStatus((current) => current?.accountName === account.name
        ? { accountName: result.account, target: "web-store", phase: "opened", startedAt: current.startedAt, result }
        : current);
    } catch (caught) {
      if (launchAttemptRef.current.get(account.name) !== attemptId) return;
      const message = errorMessage(caught);
      const cancelled = isLaunchCancelledError(message);
      setWebStoreStatus(null);
      setLaunchStatus((current) => current?.accountName === account.name
        ? { ...current, phase: cancelled ? "cancelled" : "failed" }
        : current);
      setError(cancelled ? "启动已取消，账号和隐私配置未改变。" : message);
    } finally {
      launchInFlightRef.current.delete(account.name);
    }
  }

  async function cancelLaunch(account: Account) {
    if (launchStatus?.accountName !== account.name) return;
    setLaunchStatus((current) => current?.accountName === account.name
      ? { ...current, phase: "cancelling" }
      : current);
    try {
      const cancelled = await call<boolean>("cancel_launch", { name: account.name });
      if (cancelled) {
        setLaunchStatus((current) => current?.accountName === account.name
          ? { ...current, phase: "cancelled" }
          : current);
        setWebStoreStatus((current) => current?.accountName === account.name ? null : current);
      } else {
        // cancel_launch returns false when the launch already finished. Only
        // undo our own "cancelling" label — writing "starting" unconditionally
        // would overwrite the "opened"/"failed" the launch just wrote, leaving a
        // spinner and a Cancel button that never resolve.
        setLaunchStatus((current) => current?.accountName === account.name && current.phase === "cancelling"
          ? { ...current, phase: "starting" }
          : current);
      }
    } catch (caught) {
      setError(errorMessage(caught));
      setLaunchStatus((current) => current?.accountName === account.name
        ? { ...current, phase: "failed" }
        : current);
    }
  }

  function applyLaunchDiagnostics(result: LaunchResult) {
    setPlan((current) => {
      if (!current || current.account !== result.account) return current;
      return {
        ...current,
        engine_major: result.diagnostics.engine_major,
        engine_version: result.diagnostics.engine_version,
        geo_cache_hit: result.diagnostics.geo_cache_hit,
        geo: {
          exit_ip: result.diagnostics.exit_ip,
          country: result.diagnostics.country,
          timezone: result.diagnostics.timezone,
          asn: result.diagnostics.asn,
          consensus: result.diagnostics.geo_consensus,
          // A launch is a new observation, not a continuation of an older inspection.
          observations: [],
        },
        identity: result.diagnostics.identity,
        runtime: result.diagnostics.runtime,
      };
    });
  }

  async function runAtomicBulkMutation({
    targets,
    actionLabel,
    successMessage,
    refreshView,
    preferredName,
    apply,
    rollback,
    onSuccess,
  }: {
    targets: Account[];
    actionLabel: string;
    successMessage: string;
    refreshView: AccountView;
    preferredName?: string;
    apply: (account: Account) => Promise<unknown>;
    rollback: (account: Account) => Promise<unknown>;
    onSuccess?: () => void;
  }): Promise<boolean> {
    if (targets.length === 0) return false;
    setBusy(true);
    setError("");
    setDialogError("");
    setBulkStatus("");
    setBulkActionMenuOpen(false);
    const applied: Account[] = [];
    try {
      for (const account of targets) {
        await apply(account);
        applied.push(account);
      }
    } catch (caught) {
      const rollbackResults = await Promise.allSettled(
        [...applied].reverse().map((account) => rollback(account)),
      );
      const rollbackFailed = rollbackResults.some((result) => result.status === "rejected");
      const message = `${actionLabel}失败：${errorMessage(caught)}${
        applied.length === 0
          ? "；尚未改动任何账号。"
          : rollbackFailed
            ? "；部分账号回滚失败，请刷新后逐项核对。"
            : "；已回滚本轮已完成的账号。"
      }`;
      setDialogError(message);
      setError(message);
      await refresh(selectedNameRef.current || undefined, accountView);
      setBusy(false);
      return false;
    }

    onSuccess?.();
    setDialog(null);
    setPlan(null);
    exitBulkSelection();
    await refresh(preferredName, refreshView);
    setBulkStatus(successMessage);
    setBusy(false);
    return true;
  }

  async function applyBulkGroup(targets: Account[], rawValue: string) {
    const nextGroup = rawValue.trim() || null;
    const changedTargets = targets.filter((account) => (account.group?.trim() || null) !== nextGroup);
    if (changedTargets.length === 0) {
      setDialog(null);
      exitBulkSelection();
      setBulkStatus(`${targets.length} 个账号已在${nextGroup ? `“${nextGroup}”` : "“未分组”"}。`);
      return;
    }
    await runAtomicBulkMutation({
      targets: changedTargets,
      actionLabel: "批量移动分组",
      successMessage: `已将 ${targets.length} 个账号移到${nextGroup ? `“${nextGroup}”` : "“未分组”"}。`,
      refreshView: accountView,
      preferredName: targets[0]?.name,
      apply: (account) => call<Account>("set_group", { name: account.name, value: nextGroup }),
      rollback: (account) => call<Account>("set_group", {
        name: account.name,
        value: account.group?.trim() || null,
      }),
      onSuccess: () => {
        if (!nextGroup) return;
        setHiddenGroups((current) => current.filter((label) => label !== nextGroup));
        setGroupOrder((current) => appendNewGroup(current, groupFilters, nextGroup));
      },
    });
  }

  async function applyBulkMark(targets: Account[], rawValue: string, color: MarkColor) {
    const note = rawValue.trim() || null;
    await runAtomicBulkMutation({
      targets,
      actionLabel: "批量设置标记",
      successMessage: `已为 ${targets.length} 个账号设置标记。`,
      refreshView: accountView,
      preferredName: targets[0]?.name,
      apply: (account) => call<Account>("set_mark", {
        name: account.name,
        marked: true,
        note,
        color,
      }),
      rollback: (account) => call<Account>("set_mark", {
        name: account.name,
        marked: account.marked,
        note: account.marked ? account.mark_note : null,
        color: account.marked ? account.mark_color : null,
      }),
    });
  }

  async function clearBulkMarks(targets: Account[]) {
    const markedTargets = targets.filter((account) => account.marked);
    if (markedTargets.length === 0) return;
    await runAtomicBulkMutation({
      targets: markedTargets,
      actionLabel: "批量取消标记",
      successMessage: `已取消 ${markedTargets.length} 个账号的标记。`,
      refreshView: accountView,
      preferredName: targets[0]?.name,
      apply: (account) => call<Account>("set_mark", {
        name: account.name,
        marked: false,
        note: null,
        color: null,
      }),
      rollback: (account) => call<Account>("set_mark", {
        name: account.name,
        marked: true,
        note: account.mark_note,
        color: account.mark_color,
      }),
    });
  }

  async function confirmBulkDelete(targets: Account[]) {
    await runAtomicBulkMutation({
      targets,
      actionLabel: "批量移入回收站",
      successMessage: `已将 ${targets.length} 个账号移入回收站。`,
      refreshView: "active",
      apply: (account) => call<void>("delete_account", { name: account.name }),
      rollback: (account) => call<Account>("restore_account", { name: account.name }),
    });
  }

  async function restoreBulkAccounts(targets: Account[]) {
    await runAtomicBulkMutation({
      targets,
      actionLabel: "批量恢复账号",
      successMessage: `已恢复 ${targets.length} 个账号。`,
      refreshView: "active",
      preferredName: targets[0]?.name,
      apply: (account) => call<Account>("restore_account", { name: account.name }),
      rollback: (account) => call<void>("delete_account", { name: account.name }),
      onSuccess: () => setAccountView("active"),
    });
  }

  async function confirmBulkPermanentDelete(targets: Account[], tagLabel?: string) {
    if (targets.length === 0) return;
    if (tagLabel && tagDeleteInFlightRef.current) return;
    if (tagLabel) tagDeleteInFlightRef.current = true;
    setBusy(true);
    setError("");
    setDialogError("");
    setBulkStatus("");
    setBulkActionMenuOpen(false);
    let deletedCount = 0;
    let currentTargets = targets;
    try {
      if (tagLabel) {
        const [active, trashed] = await Promise.all([
          call<Account[]>("list_accounts"), call<Account[]>("list_trashed_accounts"),
        ]);
        currentTargets = [...active, ...trashed].filter(account => account.marked && account.mark_note?.trim() === tagLabel);
        setActiveAccounts(active);
        setTrashedAccounts(trashed);
        if (!sameTagMembers(targets, currentTargets)) {
          setDialog({ kind: "permanentDeleteTag", label: tagLabel, accounts: currentTargets });
          setDialogError("标签成员已变化，已更新名单；尚未删除任何账号，请核对后再次确认。");
          return;
        }
      }
      const runningStates = await Promise.all(
        currentTargets.map(async (account) => ({
          account,
          running: await call<boolean>("account_is_running", { name: account.name }),
        })),
      );
      const runningNames = runningStates.filter((state) => state.running).map((state) => state.account.name);
      if (runningNames.length > 0) {
        throw new Error(`请先关闭正在运行的账号：${runningNames.map((name) => middleTruncate(name, 24)).join("、")}`);
      }
      for (const account of currentTargets) {
        await call<void>("permanently_delete_account", { name: account.name });
        deletedCount += 1;
      }
      if (tagLabel && !writeStoredMarkPresets(readStoredMarkPresets().filter(label => label !== tagLabel))) {
        throw new Error("账号已删除，但标签快捷项保存失败，请重试删除空标签。");
      }
      setDialog(tagLabel ? { kind: "manage", section: "marks" } : null);
      setPlan(null);
      exitBulkSelection();
      await refresh(undefined, accountView);
      setBulkStatus(tagLabel
        ? `已彻底删除标签“${tagLabel}”下 ${currentTargets.length} 个账号，并删除标签。`
        : `已彻底删除 ${targets.length} 个账号。`);
    } catch (caught) {
      const message = deletedCount > 0
        ? tagLabel
          ? `已彻底删除 ${deletedCount} 个账号，无法回滚；标签快捷项保留：${errorMessage(caught)}`
          : `已彻底删除 ${deletedCount} 个账号，其余账号未处理：${errorMessage(caught)}`
        : `批量彻底删除失败：${errorMessage(caught)}`;
      if (tagLabel) {
        setDialog(deletedCount >= currentTargets.length
          ? { kind: "deleteTag", label: tagLabel, accounts: [] }
          : { kind: "permanentDeleteTag", label: tagLabel, accounts: currentTargets.slice(deletedCount) });
      } else if (deletedCount > 0) {
        setDialog(null);
        setBulkSelectedNames(targets.slice(deletedCount).map((account) => account.name));
      }
      setDialogError(message);
      await refresh(undefined, accountView);
      setError(message);
    } finally {
      setBusy(false);
      if (tagLabel) tagDeleteInFlightRef.current = false;
    }
  }

  async function confirmDateCleanup(criteria: DateCleanupCriteria, confirmedTargets: Account[]) {
    if (confirmedTargets.length === 0) {
      setDialogError("当前日期范围内没有可处理的账号。");
      return;
    }
    setBusy(true);
    setError("");
    setDialogError("");
    setBulkStatus("");
    let appliedCount = 0;
    try {
      const [active, trashed] = await Promise.all([
        call<Account[]>("list_accounts"),
        call<Account[]>("list_trashed_accounts"),
      ]);
      const currentTargets = dateCleanupAccounts([...active, ...trashed], criteria);
      if (!sameDateCleanupTargets(confirmedTargets, currentTargets)) {
        setDialog({ kind: "dateCleanupConfirm", ...criteria, accounts: currentTargets });
        setDialogError("账号列表或日期已变化，已更新预览；尚未执行任何清理，请再次确认。");
        return;
      }
      if (currentTargets.length === 0) {
        setDialogError("当前日期范围内没有可处理的账号。");
        return;
      }

      const runningStates = await Promise.all(
        currentTargets.map(async (account) => ({
          account,
          running: await call<boolean>("account_is_running", { name: account.name }),
        })),
      );
      const runningNames = runningStates.filter((state) => state.running).map((state) => state.account.name);
      if (runningNames.length > 0) {
        throw new Error(`请先关闭正在运行的账号：${runningNames.map((name) => middleTruncate(name, 24)).join("、")}`);
      }

      const applied: Account[] = [];
      try {
        for (const account of currentTargets) {
          await call<void>(criteria.action === "trash" ? "delete_account" : "permanently_delete_account", { name: account.name });
          applied.push(account);
          appliedCount = applied.length;
        }
      } catch (caught) {
        if (criteria.action === "trash") {
          const rollbackResults = await Promise.allSettled(
            [...applied].reverse().map((account) => call<Account>("restore_account", { name: account.name })),
          );
          const rollbackFailed = rollbackResults.some((result) => result.status === "rejected");
          throw new Error(`${errorMessage(caught)}${applied.length === 0
            ? "；尚未改动任何账号。"
            : rollbackFailed
              ? "；部分账号回滚失败，请刷新后逐项核对。"
              : "；已回滚本轮已完成的账号。"}`);
        }
        throw new Error(`已彻底删除 ${applied.length} 个账号，其余账号未处理：${errorMessage(caught)}`);
      }

      setDialog(null);
      setPlan(null);
      exitBulkSelection();
      await refresh(undefined, accountView);
      setBulkStatus(`已按${dateCleanupFieldLabel(criteria.dateField)} ${criteria.startDate} 至 ${criteria.endDate} ${dateCleanupActionLabel(criteria.action)} ${currentTargets.length} 个账号。`);
    } catch (caught) {
      const message = errorMessage(caught);
      if (criteria.action === "permanent" && appliedCount > 0) {
        setDialog(null);
        exitBulkSelection();
      }
      setDialogError(message);
      setError(message);
      await refresh(undefined, accountView);
    } finally {
      setBusy(false);
    }
  }

  async function confirmDeleteAccount(account: Account) {
    setBusy(true);
    setError("");
    setDialogError("");
    try {
      await call<void>("delete_account", { name: account.name });
      setDialog(null);
      setPlan(null);
      await refresh(undefined, accountView);
    } catch (caught) {
      const message = errorMessage(caught);
      setDialogError(message);
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  async function confirmPermanentDeleteAccount(account: Account) {
    setBusy(true);
    setError("");
    setDialogError("");
    try {
      await call<void>("permanently_delete_account", { name: account.name });
      setDialog(null);
      setPlan(null);
      await refresh(undefined, accountView);
    } catch (caught) {
      const message = errorMessage(caught);
      setDialogError(message);
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  async function confirmDeleteGroup(groupLabel: string, returnToManage = false) {
    if (!groupLabel || groupLabel === allGroupsLabel || groupLabel === ungroupedLabel) {
      setDialog(returnToManage ? { kind: "manage", section: "groups" } : null);
      return;
    }
    setBusy(true);
    setError("");
    setDialogError("");
    try {
      const [activeAccounts, trashedAccounts] = await Promise.all([
        call<Account[]>("list_accounts"),
        call<Account[]>("list_trashed_accounts"),
      ]);
      const accountsToClear = [...activeAccounts, ...trashedAccounts].filter(
        (account) => accountGroupLabel(account) === groupLabel,
      );
      await Promise.all(
        accountsToClear.map((account) =>
          call<Account>("set_group", {
            name: account.name,
            value: null,
          }),
        ),
      );
      setHiddenGroups((current) => (current.includes(groupLabel) ? current : [...current, groupLabel]));
      setGroupOrder((current) => current.filter((label) => label !== groupLabel));
      setCollapsedGroups((current) => current.filter((label) => label !== groupLabel));
      if (selectedGroup === groupLabel) setSelectedGroup(allGroupsValue);
      setDialog(returnToManage ? { kind: "manage", section: "groups" } : null);
      await refresh(selectedName, accountView);
    } catch (caught) {
      const message = errorMessage(caught);
      setDialogError(message);
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  async function confirmDeleteTag(label: string, accountsToClear: Account[]) {
    if (tagDeleteInFlightRef.current) return;
    tagDeleteInFlightRef.current = true;
    setBusy(true);
    setError("");
    setDialogError("");
    setBulkStatus("");
    const attempted: Account[] = [];
    let previousPresets: string[] = [];
    let presetsWritten = false;
    try {
      const [active, trashed] = await Promise.all([
        call<Account[]>("list_accounts"),
        call<Account[]>("list_trashed_accounts"),
      ]);
      const changed = [...active, ...trashed].filter((account) => account.marked && account.mark_note?.trim() === label);
      setActiveAccounts(active);
      setTrashedAccounts(trashed);
      // Never silently expand the confirmed scope, or clear a different tag
      // after another window/CLI changes an account while the dialog is open.
      if (!sameTagMembers(accountsToClear, changed)) {
        setDialog({ kind: "deleteTag", label, accounts: changed });
        setDialogError("标签成员已变化，已更新数量；尚未修改任何账号，请核对后再删除。");
        return;
      }
      for (const account of changed) {
        // set_mark can fail after removing one of its two metadata files.
        // Include the failing attempt in rollback, not only resolved calls.
        attempted.push(account);
        await call<Account>("set_mark", { name: account.name, marked: false, note: null, color: null });
      }
      previousPresets = readStoredMarkPresets();
      const nextPresets = previousPresets.filter((preset) => preset !== label);
      if (!writeStoredMarkPresets(nextPresets)) throw new Error("无法保存标签列表，请检查本地存储后重试。");
      presetsWritten = true;
      setDialog({ kind: "manage", section: "marks" });
      await refresh(selectedNameRef.current || undefined, accountView);
      setBulkStatus(changed.length ? `已从 ${changed.length} 个账号移除标签“${label}”，账号本身未删除。` : `已删除未使用的标签“${label}”。`);
    } catch (caught) {
      const rollbackResults = await Promise.allSettled([...attempted].reverse().map((account) => call<Account>("set_mark", {
        name: account.name,
        marked: account.marked,
        note: account.mark_note,
        color: account.mark_color,
      })));
      const rollbackFailed = rollbackResults.some((result) => result.status === "rejected");
      const presetRollbackFailed = presetsWritten && !writeStoredMarkPresets(previousPresets);
      const message = `删除标签失败：${errorMessage(caught)}${attempted.length === 0
        ? "；尚未修改任何账号。"
        : rollbackFailed || presetRollbackFailed ? "；部分标签回滚失败，请刷新后核对。" : "；已恢复本轮账号的原标签与颜色。"}`;
      setDialogError(message);
      await refresh(selectedNameRef.current || undefined, accountView);
      setError(message);
    } finally {
      setBusy(false);
      tagDeleteInFlightRef.current = false;
    }
  }

  async function restoreAccount(account: Account) {
    const restored = await run(() => call<Account>("restore_account", { name: account.name }));
    if (!restored) return;
    setPlan(null);
    setAccountView("active");
    await refresh(restored.name, "active");
  }

  const emptyTitle = hasAccountSearch || authorizationFilter !== "all" ? "没有匹配账号" : accountView === "trash" ? "回收站为空" : "暂无活跃账号";
  const emptyAction = hasAccountSearch || authorizationFilter !== "all" ? "清除筛选" : accountView !== "trash" ? "新建账号" : "查看活跃";
  const accountListLoading = accountsLoading && activeAccounts.length === 0 && trashedAccounts.length === 0 && !loadError;
  const proxyLabel = selected ? middleTruncate(selected.proxy_display, 48) : "";

  const webStoreStatusIsCurrent = Boolean(selected && webStoreStatus?.accountName === selected.name);
  const webStoreStatusLabel = webStoreStatus
    ? webStoreStatus.phase === "opening"
      ? webStoreStatusIsCurrent
        ? "正在打开商店…"
        : `正在打开商店：${middleTruncate(webStoreStatus.accountName, 34)}`
      : webStoreStatusIsCurrent
        ? `商店已打开 · PID ${webStoreStatus.result.pid} · ${formatLaunchClock(webStoreStatus.result.launched_at)}`
        : `已打开商店：${middleTruncate(webStoreStatus.accountName, 34)} · PID ${webStoreStatus.result.pid} · ${formatLaunchClock(webStoreStatus.result.launched_at)}`
    : "";
  const launchStatusIsCurrent = Boolean(selected && launchStatus?.accountName === selected.name);
  const runtimeLaunchBlocked = Boolean(
    selected && plan?.account === selected.name && plan.runtime.blocks_launch,
  );
  const launchStatusIsPending = Boolean(
    launchStatusIsCurrent
    && launchStatus
    && ["checking", "starting", "cancelling"].includes(launchStatus.phase),
  );
  const launchStatusLabel = launchStatus
    ? launchStatus.phase === "checking"
      ? launchStatusIsCurrent ? "正在检查出口与隐私契约…" : `正在检查：${middleTruncate(launchStatus.accountName, 34)}`
      : launchStatus.phase === "starting"
        ? launchStatusIsCurrent ? "检查通过，正在启动…" : `正在启动：${middleTruncate(launchStatus.accountName, 34)}`
        : launchStatus.phase === "cancelling"
          ? launchStatusIsCurrent ? "正在取消…" : `正在取消：${middleTruncate(launchStatus.accountName, 34)}`
          : launchStatus.phase === "cancelled"
            ? launchStatusIsCurrent ? "已取消，可重新启动" : `已取消：${middleTruncate(launchStatus.accountName, 34)}`
        : launchStatus.phase === "failed"
          ? launchStatusIsCurrent ? "启动失败，可重试" : `启动失败：${middleTruncate(launchStatus.accountName, 34)}`
          : launchStatusIsCurrent
            ? `${launchStatus.target === "web-store" ? "商店" : "已启动"} · ${launchStatus.result?.diagnostics.launch_ms ?? 0} ms`
            : `已启动：${middleTruncate(launchStatus.accountName, 34)}`
    : "";
  const selectedBrowserLaunchPending = launchStatusIsPending && launchStatus?.target === "chatgpt";
  const selectedLaunchButton = selected ? (
    <button
      className={`launchButton ${selectedBrowserLaunchPending ? "launchButton-cancel" : ""}`}
      disabled={busy || brokerBusy || forceCloseBusy || planLoading || runtimeLaunchBlocked || (launchStatusIsPending && launchStatus?.target !== "chatgpt")}
      title={runtimeLaunchBlocked ? plan?.runtime.message : selected.trashed ? `临时启动 ${accountDisplayName(selected)}，保持回收站状态` : `启动 ${accountDisplayName(selected)}`}
      onClick={() => void (selectedBrowserLaunchPending ? cancelLaunch(selected) : launchAccount(selected))}
    >
      {selectedBrowserLaunchPending ? <X size={16} /> : <Play size={16} />}
      {selectedBrowserLaunchPending ? "取消" : selected.trashed ? "临时启动" : "启动"}
    </button>
  ) : null;
  const launchStatusIndicator = launchStatus && launchStatusLabel ? (
    <span className={`launchStatus ${launchStatus.phase === "failed" ? "failed" : launchStatus.phase === "opened" ? "current" : launchStatus.phase === "cancelled" ? "cancelled" : "pending"}`}>
      {["checking", "starting", "cancelling"].includes(launchStatus.phase) ? <Loader2 className="spin" size={12} /> : null}
      {launchStatusLabel}
    </span>
  ) : null;
  const challengeVersionResult = challengeAudit?.result?.results.find((item) => item.name === "version-consistency");
  const challengeTurnstileResult = challengeAudit?.result?.results.find((item) => item.name === "cloudflare-turnstile-test");
  const challengeAuditLabel = challengeAudit?.phase === "running"
    ? "正在用临时 profile 检查真实引擎与官方 Turnstile 测试密钥…"
    : challengeAudit?.phase === "passed"
      ? `兼容通过 · ${challengeAudit.result?.duration_ms ?? 0} ms`
      : challengeAudit?.phase === "failed"
        ? "兼容检查失败，可重试"
        : challengeAudit?.phase === "cancelled"
          ? "浏览器已关闭，检查已结束，可重试"
          : "";
  const workspaceStyle = { "--sidebar-width": `${sidebarWidth}px` } as CSSProperties & {
    "--sidebar-width": string;
  };
  const mockPreview = shouldUseMockTauri();
  const draggingGroup = draggingGroupLabel
    ? groupFilters.find((group) => group.label === draggingGroupLabel) ?? null
    : null;
  const activeGroupDrag = groupPointerDragRef.current;
  const groupDragPreviewStyle = activeGroupDrag?.active
    ? {
        width: activeGroupDrag.width,
        height: activeGroupDrag.height,
        transform: `translate3d(${Math.round(activeGroupDrag.latestX - activeGroupDrag.grabOffsetX)}px, ${Math.round(activeGroupDrag.latestY - activeGroupDrag.grabOffsetY)}px, 0) scale(var(--group-drag-scale, 1.018))`,
      }
    : undefined;
  const draggingAccount = draggingAccountName
    ? accounts.find((account) => account.name === draggingAccountName) ?? null
    : null;
  const activeAccountDrag = accountPointerDragRef.current;
  const accountDragPreviewStyle = activeAccountDrag?.active
    ? {
        width: activeAccountDrag.width,
        height: activeAccountDrag.height,
        transform: `translate3d(${Math.round(activeAccountDrag.latestX - activeAccountDrag.grabOffsetX)}px, ${Math.round(activeAccountDrag.latestY - activeAccountDrag.grabOffsetY)}px, 0) scale(var(--account-drag-scale, 1.012))`,
      }
    : undefined;
  const workbenchSearch = (
        <div className="accountSearch">
          <div className={`accountSearchField ${hasAccountSearch && !accountSearchMatch ? "notFound" : ""}`}>
            <Search aria-hidden="true" size={15} />
            <select
              aria-label="搜索范围"
              className="accountSearchScope"
              title={`限定搜索字段：${accountSearchScopeLabel(accountSearchScope)}`}
              value={accountSearchScope}
              onChange={(event) => handleAccountSearchScopeChange(event.currentTarget.value as AccountSearchScope)}
            >
              {accountSearchScopes.map((scope) => <option key={scope.value} value={scope.value}>{scope.label}</option>)}
            </select>
            <span className="accountSearchDivider" aria-hidden="true" />
            <input
              aria-describedby={hasAccountSearch ? "account-search-result-status" : undefined}
              aria-label="搜索账号"
              autoComplete="off"
              placeholder={accountSearchScopes.find((scope) => scope.value === accountSearchScope)?.placeholder ?? "搜索账号、分组、标签或备注"}
              spellCheck={false}
              type="search"
              value={accountSearch}
              onChange={(event) => handleAccountSearchChange(event.currentTarget.value)}
              onKeyDown={handleAccountSearchKeyDown}
            />
            {hasAccountSearch ? (
              <div className="accountSearchNavigator" aria-label="搜索结果导航">
                <span
                  className={`accountSearchResultStatus ${accountSearchMatch ? "" : "notFound"}`}
                  id="account-search-result-status"
                  role="status"
                  aria-live="polite"
                  aria-atomic="true"
                >
                  {accountSearchMatch ? `${accountSearchIndex + 1}/${accountSearchMatches.length}` : "无匹配"}
                </span>
                {accountSearchMatches.length > 1 ? (
                  <>
                    <button
                      aria-label="上一个匹配"
                      className="accountSearchNavButton"
                      title="上一个匹配（↑ 或 Shift+Enter）"
                      type="button"
                      onClick={() => moveAccountSearchMatch(-1)}
                    >
                      <ChevronUp aria-hidden="true" size={11} />
                    </button>
                    <button
                      aria-label="下一个匹配"
                      className="accountSearchNavButton"
                      title="下一个匹配（↓ 或 Enter）"
                      type="button"
                      onClick={() => moveAccountSearchMatch(1)}
                    >
                      <ChevronDown aria-hidden="true" size={11} />
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}
            {hasAccountSearch ? (
              <button
                aria-label="清除搜索"
                className="accountSearchClear"
                title="清除搜索"
                type="button"
                onClick={() => setAccountSearch("")}
              >
                <X aria-hidden="true" size={11} />
              </button>
            ) : null}
          </div>
        </div>
  );
  return (
    <main className={`shell ${draggingAccountName ? "accountDragging" : ""} ${draggingGroupLabel ? "groupDragging" : ""}`}>
      <header className="topbar">
        <div className="topbarLeading">
          <div className="brand">
            <span className="mark" aria-hidden="true" />
            <strong>账号工作区</strong>
          </div>
          <div className="workspaceToolbarActions" role="group" aria-label="工作区工具">
            <button
              className="workspaceTool"
              type="button"
              disabled={busy}
              onClick={(event) => openWorkspaceDialog(event.currentTarget)}
            >
              <ArchiveRestore aria-hidden="true" size={16} />
              <strong>工作区备份</strong>
            </button>
            <button
              className="workspaceTool"
              type="button"
              disabled={busy || bulkSelectionMode}
              onClick={(event) => openManageDialog("groups", event.currentTarget)}
            >
              <Settings2 aria-hidden="true" size={16} />
              <strong>管理</strong>
            </button>
            <button
              aria-label="打开账号统计"
              className="workspaceTool"
              type="button"
              disabled={busy || bulkSelectionMode}
              onClick={(event) => openDialog({ kind: "stats" }, event.currentTarget)}
            >
              <ChartNoAxesColumn aria-hidden="true" size={16} />
              <strong>统计</strong>
            </button>
          </div>
        </div>
        <div className="globalSearchDock">{workbenchSearch}</div>
        <div className="topActions">
          <span className="browserProcessCount" title="按进程统计；关闭窗口后后台进程仍可能短暂保留">
            {browserStatus ? `运行中 ${browserStatus.browser_count}${browserStatus.helper_count > 0 ? ` · 后台 ${browserStatus.helper_count}` : ""}` : "运行状态未知"}
          </span>
          <button
            aria-label="强制关闭所有 CloakBrowser 窗口"
            className="secondaryButton dangerText forceCloseButton"
            disabled={busy || forceCloseBusy}
            title="关闭所有由此选择器管理的 CloakBrowser 窗口；未保存内容可能丢失"
            type="button"
            onClick={() => void forceCloseAllBrowsers()}
          >
            {forceCloseBusy ? <Loader2 aria-hidden="true" className="spin" size={14} /> : <X aria-hidden="true" size={14} />}
            {forceCloseBusy ? "关闭中…" : "强制关闭所有窗口"}
          </button>
          <button className="primaryButton" disabled={busy} onClick={(event) => openCreateDialog(event.currentTarget)}>
            <Plus size={15} />
            新建
          </button>
        </div>
      </header>

      <section className={`workspace ${resizingPane ? "resizing" : ""}`} ref={workspaceRef} style={workspaceStyle}>
        <aside className="sidebar">
          <div className="sidebarHeader">
            <div className="sidebarTitle">
              账号
              <span className="accountListSummary" role="status">
                {!accountListLoading && !loadError && (hasAccountSearch || selectedGroup !== allGroupsValue || authorizationFilter !== "all") &&
                  `筛出 ${visibleAccounts.length} / ${hasAccountSearch ? allAccounts.length : accounts.length}`}
              </span>
            </div>
            <div className="sidebarHeaderActions">
              <label className="brokerSort"><ArrowDownUp aria-hidden="true" size={12} /><select aria-label="账号排序方式" value={accountSort} disabled={bulkSelectionMode} onChange={event => setAccountSort(event.target.value as BrokerAccountSort)}>
                <option value="default">默认顺序</option><option value="recent">最近授权/续期</option><option value="expiry">凭据到期</option><option value="name">邮箱名称</option>
              </select></label>
              <button
                aria-pressed={bulkSelectionMode}
                className={`sidebarSelectButton ${bulkSelectionMode ? "active" : ""}`}
                disabled={busy || brokerBusy || visibleAccounts.length === 0}
                type="button"
                onClick={bulkSelectionMode ? exitBulkSelection : enterBulkSelection}
              >
                <ListChecks aria-hidden="true" size={13} />
                {bulkSelectionMode ? "退出" : "多选"}
              </button>
              <IconButton label="重新读取账号列表" disabled={busy} onClick={() => void run(() => refresh())}>
                <RefreshCw aria-hidden="true" className={busy ? "spin" : undefined} size={13} />
              </IconButton>
            </div>
          </div>
          <div className="viewSwitch" role="tablist" aria-label="账号视图">
            {([["all", "全环境", allAccounts.length], ["active", "活跃", activeAccounts.length], ["trash", "回收站", trashedAccounts.length]] as const).map(([value, label, count]) => (
              <button aria-controls={`cloak-account-${value}-panel`} className={accountView === value ? "active" : ""}
                data-tab-value={value} id={`cloak-account-${value}-tab`} type="button" role="tab"
                aria-selected={accountView === value} tabIndex={accountView === value ? 0 : -1} key={value}
                onClick={() => handleAccountViewChange(value)} onKeyDown={handleAccountViewTabKey}>
                {label} <small className="rangeCount">{count}</small>
              </button>
            ))}
          </div>
          <div className="sidebarAuthFilters" aria-label="授权状态筛选">
            {([[
              "all", "全部", authorizationCounts.all,
            ], ["authorized", "已授权", authorizationCounts.authorized], ["unauthorized", "未授权", authorizationCounts.unauthorized], ["reauth_required", "需重新授权", authorizationCounts.reauth_required]] as const).map(([value, label, count]) => (
              <button key={value} className={`sidebarAuthFilter ${authorizationFilter === value ? "active" : ""} ${value === "reauth_required" ? "issue" : ""}`} type="button" aria-pressed={authorizationFilter === value} onClick={() => handleAuthorizationFilter(value)}>
                {label}<small>{count}</small>
              </button>
            ))}
          </div>
          {(["all", "active", "trash"] as const).filter(view => view !== accountView).map(view => (
            <div aria-labelledby={`cloak-account-${view}-tab`} hidden id={`cloak-account-${view}-panel`} role="tabpanel" key={view} />
          ))}
          <div
            className="groupFilter"
            aria-label="分组筛选"
            ref={groupFilterRef}
            onLostPointerCapture={(event) => finishGroupPointerDrag(event, true)}
            onPointerCancel={(event) => finishGroupPointerDrag(event, true)}
            onPointerMove={moveGroupPointerDrag}
            onPointerUp={(event) => finishGroupPointerDrag(event, false)}
          >
            {groupFilters.map((group) => {
              const isAll = group.value === allGroupsValue;
              const isActive = selectedGroup === group.value;
              const canDeleteGroup = !isAll && group.label !== ungroupedLabel;
              const reorderEdge = groupDropTarget?.label === group.label ? groupDropTarget.edge : undefined;
              return (
                <div
                  className={`groupFilterButton ${isActive ? "active" : ""} ${pressedGroupLabel === group.label ? "pressed" : ""} ${draggingGroupLabel === group.label ? "dragOrigin" : ""} ${dropTargetGroup === group.label ? "dropTarget" : ""} ${reorderEdge ? "reorderTarget" : ""}`}
                  data-drop-edge={reorderEdge}
                  data-group-label={isAll ? undefined : group.label}
                  key={group.value}
                  title={isAll ? "再次点击可折叠或展开全部分组" : "点击查看分组；拖动手柄调整顺序"}
                  onContextMenu={(event) => {
                    if (!canDeleteGroup) return;
                    event.preventDefault();
                    event.stopPropagation();
                    const menuPosition = placeContextMenu(event.clientX, event.clientY, contextMenuWidth, contextMenuHeight);
                    setAccountContextMenu(null);
                    setGroupContextMenu({
                      groupLabel: group.label,
                      count: group.count,
                      returnFocusElement: event.currentTarget.querySelector<HTMLElement>(".groupFilterSelect"),
                      x: menuPosition.x,
                      y: menuPosition.y,
                    });
                  }}
                >
                  <button
                    className="groupFilterSelect"
                    type="button"
                    aria-pressed={isActive}
                    aria-keyshortcuts={isAll ? undefined : "Alt+ArrowLeft Alt+ArrowRight"}
                    title={isAll ? "再次点击可折叠或展开全部分组" : "点击查看；拖动左侧手柄排序；⌥← / ⌥→ 微调"}
                    onClick={() => handleGroupFilterClick(group)}
                    onKeyDown={(event) => moveGroupFromKeyboard(event, group)}
                  >
                    {isAll ? null : (
                      <span
                        className="groupDragHandle"
                        aria-hidden="true"
                        title="拖动调整分组顺序"
                        onPointerDown={(event) => startGroupPointerDrag(event, group)}
                      >
                        <GripVertical size={12} />
                      </span>
                    )}
                    {isAll ? null : <Folder className="groupIcon" size={12} />}
                    <span className="groupFilterLabel">{group.label}</span>
                    {!isAll && <small>{group.count}</small>}
                  </button>
                </div>
              );
            })}
          </div>

          <div
            aria-labelledby={`cloak-account-${accountView}-tab`}
            className="accountList"
            id={`cloak-account-${accountView}-panel`}
            ref={accountListRef}
            role="tabpanel"
            aria-busy={accountsLoading}
            tabIndex={0}
          >
            {bulkSelectionMode ? (
              <div aria-label="批量操作" className="bulkActionBar">
                <button
                  aria-label={allVisibleAccountsSelected ? "取消全选当前列表" : "全选当前列表"}
                  aria-pressed={allVisibleAccountsSelected}
                  className="bulkSelectAllButton"
                  disabled={busy}
                  type="button"
                  onClick={toggleAllVisibleAccounts}
                >
                  <span
                    aria-hidden="true"
                    className={`bulkCheckbox ${allVisibleAccountsSelected ? "checked" : someVisibleAccountsSelected ? "mixed" : ""}`}
                  >
                    {allVisibleAccountsSelected ? <Check size={11} /> : someVisibleAccountsSelected ? "−" : null}
                  </span>
                  全选
                </button>
                <span aria-atomic="true" aria-live="polite" className="bulkSelectionCount" role="status">
                  已选 {bulkSelectedAccounts.length}
                </span>
                <div className="bulkActionMenuWrap">
                  <button
                    aria-expanded={bulkActionMenuOpen}
                    aria-haspopup="menu"
                    className={`bulkActionMenuButton ${bulkActionMenuOpen ? "active" : ""}`}
                    disabled={busy || bulkSelectedAccounts.length === 0}
                    ref={bulkActionButtonRef}
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                                        setGroupContextMenu(null);
                      setAccountContextMenu(null);
                      setBulkActionMenuOpen((current) => !current);
                    }}
                  >
                    <MoreHorizontal aria-hidden="true" size={13} />
                    操作
                    <ChevronDown aria-hidden="true" className="manageChevron" size={10} />
                  </button>
                  {bulkActionMenuOpen ? (
                    <div
                      aria-label="批量操作选项"
                      className="contextMenu bulkActionMenu"
                      role="menu"
                      onClick={(event) => event.stopPropagation()}
                      onContextMenu={(event) => event.preventDefault()}
                    >
                      <div className="contextMenuTitle">{bulkSelectedAccounts.length} 个账号</div>
                      {accountView === "active" ? (
                        <>
                          <button
                            autoFocus
                            className="contextMenuItem"
                            role="menuitem"
                            type="button"
                            onClick={() => {
                              setBulkActionMenuOpen(false);
                              openDialog(
                                { kind: "bulkGroup", accounts: bulkSelectedAccounts, value: "" },
                                bulkActionButtonRef.current,
                              );
                            }}
                          >
                            <Folder aria-hidden="true" size={14} />
                            <span className="contextMenuItemLabel">移动到分组…</span>
                          </button>
                          <button
                            className="contextMenuItem"
                            role="menuitem"
                            type="button"
                            onClick={() => {
                              setBulkActionMenuOpen(false);
                              openDialog(
                                { kind: "bulkMark", accounts: bulkSelectedAccounts, value: "", color: "green" },
                                bulkActionButtonRef.current,
                              );
                            }}
                          >
                            <Tag aria-hidden="true" size={14} />
                            <span className="contextMenuItemLabel">设置标记…</span>
                          </button>
                          {bulkSelectedAccounts.some((account) => account.marked) ? (
                            <button
                              className="contextMenuItem"
                              role="menuitem"
                              type="button"
                              onClick={() => void clearBulkMarks(bulkSelectedAccounts)}
                            >
                              <X aria-hidden="true" size={14} />
                              <span className="contextMenuItemLabel">取消已有标记</span>
                            </button>
                          ) : null}
                          <div className="contextMenuDivider" />
                          <button
                            className="contextMenuItem danger"
                            role="menuitem"
                            type="button"
                            onClick={() => {
                              setBulkActionMenuOpen(false);
                              void confirmBulkDelete(bulkSelectedAccounts);
                            }}
                          >
                            <Trash2 aria-hidden="true" size={14} />
                            <span className="contextMenuItemLabel">移入回收站</span>
                          </button>
                          <button className="contextMenuItem danger" role="menuitem" type="button"
                            onClick={() => {
                              setBulkActionMenuOpen(false);
                              openDialog({ kind: "bulkPermanentDelete", accounts: bulkSelectedAccounts }, bulkActionButtonRef.current);
                            }}>
                            <Trash2 aria-hidden="true" size={14} />
                            <span className="contextMenuItemLabel">彻底删除…</span>
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            autoFocus
                            className="contextMenuItem"
                            role="menuitem"
                            type="button"
                            onClick={() => void restoreBulkAccounts(bulkSelectedAccounts)}
                          >
                            <ArchiveRestore aria-hidden="true" size={14} />
                            <span className="contextMenuItemLabel">恢复账号</span>
                          </button>
                          <div className="contextMenuDivider" />
                          <button
                            className="contextMenuItem danger"
                            role="menuitem"
                            type="button"
                            onClick={() => {
                              setBulkActionMenuOpen(false);
                              openDialog(
                                { kind: "bulkPermanentDelete", accounts: bulkSelectedAccounts },
                                bulkActionButtonRef.current,
                              );
                            }}
                          >
                            <Trash2 aria-hidden="true" size={14} />
                            <span className="contextMenuItemLabel">彻底删除…</span>
                          </button>
                        </>
                      )}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
            {accountListLoading ? (
              <div className="emptyState accountLoadingState" role="status" aria-live="polite">
                <Loader2 aria-hidden="true" className="spin" size={24} />
                <strong>正在读取账号列表…</strong>
              </div>
            ) : visibleAccounts.length === 0 && loadError ? (
              // "暂无活跃账号" next to a full disk of accounts is a lie, and the
              // error toast has already auto-dismissed by the time anyone looks.
              <div className="emptyState">
                <ShieldAlert size={24} />
                <strong>账号列表加载失败</strong>
                <p className="emptyStateDetail">{loadError}</p>
                <button className="subtleButton" onClick={() => void refresh()}>
                  <RefreshCw size={14} />
                  重试
                </button>
              </div>
            ) : visibleAccounts.length === 0 ? (
              <div className="emptyState">
                {accountView === "active" ? <ShieldCheck size={24} /> : <Trash2 size={24} />}
                <strong>{emptyTitle}</strong>
                <button
                  className="subtleButton"
                  onClick={event => {
                    if (hasAccountSearch || authorizationFilter !== "all") handleAuthorizationFilter("all");
                    else if (accountView !== "trash") openCreateDialog(event.currentTarget);
                    else setAccountView("active");
                  }}
                >
                  {accountView === "active" ? (
                    <Plus size={14} />
                  ) : (
                    <ArchiveRestore size={14} />
                  )}
                  {emptyAction}
                </button>
              </div>
            ) : (
              groupedAccounts.map((group) => (
                <AccountGroupSection
                  accountDropTarget={accountDropTarget}
                  bulkSelectedNames={bulkSelectedNameSet}
                  chronological={accountView === "trash" || accountSort !== "default" || authorizationFilter !== "all"}
                  draggingAccountName={draggingAccountName}
                  pressedAccountName={pressedAccountName}
                  collapsed={!bulkSelectionMode && accountView === "active" && selectedGroup === allGroupsValue && collapsedGroups.includes(group.label)}
                  canCollapse={!bulkSelectionMode && accountView === "active" && selectedGroup === allGroupsValue}
                  dropTarget={dropTargetGroup === group.label}
                  dropPlaceholderAtEnd={Boolean(
                    draggingAccountName && accountDropGroup === group.label && !accountDropTarget,
                  )}
                  group={group}
                  key={group.label}
                  onFinishAccountDrag={finishAccountPointerDrag}
                  onLaunchAccount={launchAccount}
                  onMoveAccountDrag={moveAccountPointerDrag}
                  onMoveAccountFromKeyboard={moveAccountFromKeyboard}
                  onOpenAccountContextMenu={openAccountContextMenu}
                  onSelectAccount={handleAccountSelection}
                  onStartAccountDrag={startAccountPointerDrag}
                  onToggleCollapse={toggleGroupCollapse}
                  locatedName={hasAccountSearch ? accountSearchMatch?.name ?? "" : ""}
                  searching={hasAccountSearch}
                  authorizationStates={authorizationStates}
                  selectedName={bulkSelectionMode ? "" : selected?.name ?? ""}
                  selectionMode={bulkSelectionMode}
                />
              ))
            )}
          </div>
        </aside>

        <div
          className={`paneResizer ${resizingPane ? "dragging" : ""}`}
          role="separator"
          aria-label="调整账号列表宽度"
          aria-orientation="vertical"
          aria-valuemin={minSidebarWidth}
          aria-valuenow={sidebarWidth}
          onDoubleClick={() => setSidebarWidth(defaultSidebarWidth)}
          onPointerCancel={endPaneResize}
          onPointerDown={startPaneResize}
          onPointerMove={movePaneResize}
          onPointerUp={endPaneResize}
          title="左右拖动调整账号列表宽度，双击恢复默认"
        />

        <section className="detail accountWorkbench">
          <BrokerPanel
            call={call}
            embedded
            selectedProfileId={bulkSelectionMode ? "" : selected?.profile_id ?? ""}
            selectedAccount={selected ? { name: selected.name, trashed: selected.trashed } : undefined}
            accountVisible={!bulkSelectionMode && rightPaneMode === "broker"}
            onOverviewChange={setBrokerOverview}
            onBusyChange={handleBrokerBusyChange}
            browserBusy={busy || forceCloseBusy || Boolean(launchStatus && ["checking", "starting", "cancelling"].includes(launchStatus.phase))}
            onImportedAccount={handleImportedAuthorization}
            onAuthorizationNameSynced={handleAuthorizationNameSynced}
            inlineServiceControls={!bulkSelectionMode}
            workbenchHeader={(authorizationAction, serviceControls) => (
              <>
                {!bulkSelectionMode && <>
                  <header className="workbenchAccountHeader">
                    <div className="titleBlock">
                      <div className={`accountNameControl ${selected && copiedAccountName === selected.name ? "copied" : ""}`}>
                        <h1 className="accountNameHeading">{selected ? accountDisplayName(selected) : (hasAccountSearch ? "没有匹配账号" : "选择账号")}</h1>
                        {selected && <button className="accountNameCopy" type="button" aria-label={`复制账号 ${accountDisplayName(selected)}`} title={copiedAccountName === selected.name ? "已复制" : "复制账号邮箱"} onClick={() => void copyAccountName(selected.name, accountDisplayName(selected))}>
                          {copiedAccountName === selected.name ? <Check size={15} /> : <Copy size={15} />}
                        </button>}
                      </div>
                      {selected && <p className="workbenchAccountContext">{selected.trashed ? "已移入回收站" : "活跃"} · {accountGroupLabel(selected)} · 环境 #{selected.serial}</p>}
                      {launchStatusIndicator}
                      {webStoreStatusLabel && <span className="webStoreStatus">{webStoreStatusLabel}</span>}
                    </div>
                    <div className="workbenchAccountActions">
                      <div className="workbenchPrimaryActions" role="group" aria-label="当前账号操作">
                        {authorizationAction}
                        {selectedLaunchButton}
                      </div>
                      {selected?.trashed && <button className="secondaryButton" type="button" disabled={busy || brokerBusy} title="恢复到活跃列表，保留浏览器环境" onClick={() => void restoreAccount(selected)}><ArchiveRestore size={15} />恢复</button>}
                    </div>
                  </header>
                  <div className="workbenchTabBar">
                    <div className="rightPaneTabs" role="tablist" aria-label="当前账号工作区">
                      {([["broker", "授权与续期"], ["account", "账号资料"]] as const).map(([value, label]) => (
                        <button type="button" role="tab" className={`rightPaneTab ${rightPaneMode === value ? "active" : ""}`} key={value}
                          id={`workbench-${value}-tab`} data-tab-value={value} aria-selected={rightPaneMode === value}
                          aria-controls={value === "broker" ? "workbench-authorization" : "workbench-details"} tabIndex={rightPaneMode === value ? 0 : -1}
                          onClick={() => setRightPaneMode(value)}
                          onKeyDown={event => moveRovingTabFocus(event, ["broker", "account"], rightPaneMode, setRightPaneMode)}>
                          {value === "broker" ? <KeyRound size={14} /> : <Settings2 size={14} />}{label}
                        </button>
                      ))}
                    </div>
                    {serviceControls}
                  </div>
                </>}
              </>
            )}
          >
          {bulkSelectionMode ? (
            <section className="bulkWorkspace" aria-label="批量账号工作区">
              <header className="detailHeader bulkWorkspaceHeader">
                <div className="titleBlock">
                  <h1>
                    {bulkSelectedAccounts.length > 0
                      ? `已选择 ${bulkSelectedAccounts.length} 个账号`
                      : "在左侧勾选账号"}
                  </h1>
                </div>
                <div className="detailHeaderControl">
                  <button className="secondaryButton" disabled={busy} type="button" onClick={exitBulkSelection}>
                    <Check size={16} />
                    退出多选
                  </button>
                </div>
              </header>

              <section className="detailFooter bulkWorkspaceControls">
                <div aria-label="所选账号的批量操作" className="bulkWorkspaceActions">
                  {accountView === "active" ? (
                    <>
                      <BulkActionCard
                        disabled={busy || bulkSelectedAccounts.length === 0}
                        icon={<Folder size={20} />}
                        label="移动分组" description="将所选账号移动到同一个分组"
                        onClick={(event) => openDialog(
                          { kind: "bulkGroup", accounts: bulkSelectedAccounts, value: "" },
                          event.currentTarget,
                        )}
                      />
                      <BulkActionCard
                        disabled={busy || bulkSelectedAccounts.length === 0}
                        icon={<Tag size={20} />}
                        label="设置标记" description="为所选账号统一添加标记"
                        onClick={(event) => openDialog(
                          { kind: "bulkMark", accounts: bulkSelectedAccounts, value: "", color: "green" },
                          event.currentTarget,
                        )}
                      />
                      {bulkSelectedAccounts.some((account) => account.marked) ? (
                        <BulkActionCard
                          disabled={busy}
                          icon={<X size={20} />}
                          label="取消已有标记" description="清除所选账号已保存的标记"
                          onClick={() => void clearBulkMarks(bulkSelectedAccounts)}
                        />
                      ) : null}
                      <BulkActionCard
                        danger
                        disabled={busy || bulkSelectedAccounts.length === 0}
                        icon={<Trash2 size={20} />}
                        label="移入回收站" description="保留浏览器环境，可随时恢复"
                        onClick={() => void confirmBulkDelete(bulkSelectedAccounts)}
                      />
                      <BulkActionCard
                        danger disabled={busy || bulkSelectedAccounts.length === 0}
                        icon={<Trash2 size={20} />}
                        label="彻底删除" description="直接删除所选浏览器环境，需要确认"
                        onClick={event => openDialog({ kind: "bulkPermanentDelete", accounts: bulkSelectedAccounts }, event.currentTarget)}
                      />
                    </>
                  ) : (
                    <>
                      <BulkActionCard
                        disabled={busy || bulkSelectedAccounts.length === 0}
                        icon={<ArchiveRestore size={20} />}
                        primary label="恢复账号" description="移回活跃列表，保留浏览器环境"
                        onClick={() => void restoreBulkAccounts(bulkSelectedAccounts)}
                      />
                      <BulkActionCard
                        danger
                        disabled={busy || bulkSelectedAccounts.length === 0}
                        icon={<Trash2 size={20} />}
                        label="彻底删除" description="删除所选浏览器环境，需要确认"
                        onClick={(event) => openDialog(
                          { kind: "bulkPermanentDelete", accounts: bulkSelectedAccounts },
                          event.currentTarget,
                        )}
                      />
                    </>
                  )}
                </div>
              </section>
              {bulkSelectedAccounts.length > 0 && <section className="bulkSelectedPreview" aria-label="所选账号">
                <div className="bulkSelectedPreviewHeader"><strong>所选账号</strong><span>{accountView === "trash" ? "回收站" : "活跃列表"}</span></div>
                <ul>{visibleAccounts.filter(account => bulkSelectedNameSet.has(account.name)).map(account => <li key={account.profile_id}><span>{account.name}</span><small>{accountGroupLabel(account)}</small></li>)}</ul>
              </section>}
            </section>
          ) : (
            <div id="workbench-details" role="tabpanel" aria-labelledby="workbench-account-tab" hidden={rightPaneMode !== "account"}>
            {selected ? <>
              <div className="detailScroll">
                {selected.trashed ? (
                  <div className="detailInlineActions" aria-label="回收站账号操作">
                    <ActionButton danger icon={<Trash2 size={15} />} label="彻底删除" disabled={busy} onClick={event => openDialog({ kind: "permanentDelete", account: selected }, event.currentTarget)} />
                  </div>
                ) : (
                  <div className="detailInlineActions" aria-label="账号操作">
                    <ActionButton icon={<Store size={15} />} label={launchStatusIsPending && launchStatus?.target === "web-store" ? "取消" : "商店"}
                      disabled={busy || brokerBusy || forceCloseBusy || planLoading || runtimeLaunchBlocked || (launchStatusIsPending && launchStatus?.target !== "web-store")}
                      onClick={() => void (launchStatusIsPending && launchStatus?.target === "web-store" ? cancelLaunch(selected) : launchWebStore(selected))} />
                    <ActionButton icon={<Tag size={15} />} label="标记" onClick={event => openDialog({ kind: "mark", account: selected, value: selected.mark_note ?? "", color: normalizeMarkColor(selected.mark_color) }, event.currentTarget)} />
                    <ActionButton icon={<MessageSquareText size={15} />} label="备注" onClick={event => openDialog({ kind: "note", account: selected, value: selected.note ?? "" }, event.currentTarget)} />
                    <ActionButton icon={<Folder size={15} />} label="分组" onClick={(event) => openDialog({ kind: "group", account: selected, value: selected.group ?? "" }, event.currentTarget)} />
                    <ActionButton icon={<Network size={15} />} label="代理" onClick={(event) => openDialog({ kind: "proxy", account: selected, value: "" }, event.currentTarget)} />
                    <details className="accountMoreActions" key={selected.profile_id}>
                      <summary className="textButton">更多操作<ChevronDown aria-hidden="true" size={13} /></summary>
                      <div>
                        <ActionButton icon={<ShieldCheck size={15} />} label="检查出口" onClick={() => void diagnoseAccount(selected)} />
                        <ActionButton
                          icon={challengeAudit?.phase === "running" ? <Loader2 className="spin" size={15} /> : <ShieldCheck size={15} />}
                          label={challengeAudit?.phase === "running" ? "检查挑战中" : "挑战兼容"}
                          disabled={challengeAudit?.phase === "running" || launchStatusIsPending}
                          onClick={() => void auditChallengeCompatibility()}
                        />
                        <ActionButton icon={<Tag size={15} />} label="区域" onClick={(event) => openDialog({ kind: "region", account: selected, value: selected.region ?? "" }, event.currentTarget)} />
                        <ActionButton icon={<Globe2 size={15} />} label={selected.locale_enabled ? "关闭语言" : "开启语言"} onClick={() => void toggleLocale(selected)} />
                        <ActionButton icon={<Pencil size={15} />} label="重命名" onClick={(event) => openDialog({ kind: "rename", account: selected, value: accountDisplayName(selected) }, event.currentTarget)} />
                        <ActionButton danger icon={<Trash2 size={15} />} label="移入回收站" disabled={busy} onClick={() => void confirmDeleteAccount(selected)} />
                        <ActionButton danger icon={<Trash2 size={15} />} label="彻底删除" disabled={busy} onClick={event => openDialog({ kind: "permanentDelete", account: selected }, event.currentTarget)} />
                      </div>
                    </details>
                  </div>
                )}

                <section className="inspector">
                  <InspectorGroup title="身份">
                    <InfoRow icon={<KeyRound size={15} />} label="指纹" value={selected.seed} mono />
                    <InfoRow label="身份 ID" value={selected.profile_id} mono />
                    <InfoRow
                      label="身份模板"
                      value={plan ? identityTemplateLabel(plan.identity) : "未解析"}
                    />
                    <InfoRow
                      icon={<MessageSquareText size={15} />}
                      label="备注"
                      value={selected.note ?? "未填写"}
                      multiline={Boolean(selected.note)}
                    />
                    <InfoRow icon={<CalendarClock size={15} />} label="创建时间" value={formatCreatedAt(selected.created_at)} />
                    {selected.trashed ? (
                      <InfoRow icon={<Trash2 size={15} />} label="删除时间" value={formatCreatedAt(selected.deleted_at ?? 0)} />
                    ) : null}
                    <InfoRow copyable label="账号目录" value={selected.profile_path} mono />
                  </InspectorGroup>


                  <InspectorGroup title="网络">
                    <InfoRow icon={<Tag size={15} />} label="预期区域（标签）" value={selected.region ?? "未设置"} />
                    <InfoRow icon={<Globe2 size={15} />} label="语言" value={selected.locale_enabled ? "跟随出口" : "关"} />
                    <InfoRow icon={<Network size={15} />} label="代理" value={proxyLabel} />
                    <InfoRow label={mockPreview ? "出口 IP（开发模拟）" : "出口 IP"} value={plan?.geo.exit_ip ?? "启动时解析"} />
                    <InfoRow label="出口国家/地区" value={plan?.geo.consensus === "agreement" ? plan.geo.country ?? "未知" : "未确认"} />
                    <InfoRow label="出口时区" value={plan?.geo.consensus === "agreement" ? plan.geo.timezone ?? "未知" : "未确认"} />
                    <InfoRow label="ASN" value={plan?.geo.asn ?? "启动时解析"} />
                    <InfoRow label="GeoIP 交叉确认" value={plan ? geoConsensusLabel(plan.geo.consensus) : "未解析"} />
                  </InspectorGroup>

                  <InspectorGroup title="运行">
                    <InfoRow label="真实插件" value={plan ? extensionSummary(plan.extra_extension_paths) : "未解析"} />
                    <InfoRow label="自测插件" value={plan ? extensionSummary(plan.selftest_extension_paths) : "未解析"} />
                    <InfoRow label="引擎版本" value={plan?.engine_version ? `Chromium ${plan.engine_version}` : "未解析"} mono />
                    <InfoRow label="运行时来源" value={plan?.runtime.message ?? "未解析"} />
                    <InfoRow copyable={Boolean(plan)} label="浏览器" value={plan?.browser_binary ?? "未解析"} mono />
                  </InspectorGroup>
                </section>

                {launchStatusIsCurrent && launchStatus?.phase === "opened" && launchStatus.result?.diagnostics ? (
                  <div className="diagnosticBox">
                    <div className="diagnosticTitle"><ShieldCheck size={14} />启动诊断</div>
                    <div className="diagnosticGrid">
                      <span>预检</span><strong>{launchStatus.result.diagnostics.preflight_ms} ms</strong>
                      <span>启动</span><strong>{launchStatus.result.diagnostics.launch_ms} ms</strong>
                      <span>代理</span><strong>{launchStatus.result.diagnostics.proxy_display}</strong>
                      <span>{mockPreview ? "出口（开发模拟）" : "出口"}</span><strong>{launchStatus.result.diagnostics.exit_ip ?? "未取得"}</strong>
                      <span>地区</span><strong>{launchStatus.result.diagnostics.country ?? "未取得"}</strong>
                      <span>时区校验</span><strong>{geoConsensusLabel(launchStatus.result.diagnostics.geo_consensus)}</strong>
                    </div>
                    <div className="capabilityList" title="当前实际可用的编排能力，不代表引擎已升级到 Pro 版本">
                      {launchStatus.result.diagnostics.capabilities.map((capability) => (
                        <span key={capability}>{capabilityLabel(capability)}</span>
                      ))}
                    </div>
                  </div>
                ) : null}

                {challengeAudit ? (
                  <div className={`challengeAuditBox ${challengeAudit.phase}`}>
                    <div className="diagnosticTitle">
                      {challengeAudit.phase === "running" ? <Loader2 className="spin" size={14} /> : <ShieldCheck size={14} />}
                      Cloudflare / Turnstile
                    </div>
                    <strong>{challengeAuditLabel}</strong>
                    {challengeAudit.result ? (
                      <div className="challengeAuditSignals">
                        <span>版本一致性：{challengeVersionResult?.passed ? "通过" : "失败"}</span>
                        <span>官方 widget：{challengeTurnstileResult?.details?.widgetCompleted ? "完成" : "未完成"}</span>
                        <span>Siteverify：{challengeTurnstileResult?.details?.serverValidation?.success ? "通过" : "失败"}</span>
                        <span>阻断页：{challengeTurnstileResult?.details?.challenge?.blocked ? "检测到" : "未检测到"}</span>
                      </div>
                    ) : null}
                    {challengeAudit.error ? <p>{challengeAudit.error}</p> : null}
                  </div>
                ) : null}

                {plan?.privacy_failures.length ? (
                  <div className="warningBox">
                    {plan.privacy_failures.map((failure) => (
                      <p key={failure}>{failure}</p>
                    ))}
                  </div>
                ) : null}

                <details className="argv">
                  <summary>启动参数（敏感值已遮罩）</summary>
                  <code>{[plan?.browser_binary, ...(plan?.argv ?? [])].filter((arg): arg is string => Boolean(arg)).map(sanitizeLaunchArg).join(" ")}</code>
                </details>
              </div>

            </> : (
            <div className="emptyState detailEmpty">
              <ShieldCheck size={28} />
              <strong>选择账号</strong>
            </div>
            )}
            </div>
          )}
          </BrokerPanel>
        </section>
      </section>

      {draggingGroup && activeGroupDrag?.active && groupDragPreviewStyle ? (
        <div
          aria-hidden="true"
          className="groupDragPreview"
          ref={groupDragPreviewRef}
          style={groupDragPreviewStyle}
        >
          <span className="groupDragPreviewHandle">
            <GripVertical size={12} />
          </span>
          <Folder className="groupIcon" size={12} />
          <strong>{middleTruncate(draggingGroup.label, 28)}</strong>
          <small>{draggingGroup.count}</small>
        </div>
      ) : null}

      {draggingAccount && activeAccountDrag?.active && accountDragPreviewStyle ? (
        <div
          aria-hidden="true"
          className="accountDragPreview"
          ref={accountDragPreviewRef}
          style={accountDragPreviewStyle}
        >
          <span className="accountDragPreviewHandle">
            <GripVertical size={14} />
          </span>
          <strong>{middleTruncate(draggingAccount.name, 34)}</strong>
          {draggingAccount.marked ? (
            <span
              className={`accountMark ${draggingAccount.mark_note ? "withNote" : ""}`}
              style={markColorStyle(draggingAccount.mark_color)}
            >
              <span className="markDot" />
              {draggingAccount.mark_note ? (
                <span className="markNote">{middleTruncate(draggingAccount.mark_note, 16)}</span>
              ) : null}
            </span>
          ) : null}
          <code>{formatCreatedDate(draggingAccount.created_at)}</code>
        </div>
      ) : null}
      <span className="visuallyHidden" role="status" aria-live="polite" aria-atomic="true">
        {accountReorderAnnouncement}
      </span>

      {groupContextMenu ? (
        <div
          className="contextMenu"
          style={{ left: groupContextMenu.x, top: groupContextMenu.y }}
          role="menu"
          aria-label={`${groupContextMenu.groupLabel} 分组菜单`}
          onClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          <button
            className="contextMenuItem"
            disabled={busy}
            type="button"
            role="menuitem"
            onClick={() => {
              openDialog({
                kind: "renameGroup",
                groupLabel: groupContextMenu.groupLabel,
                count: groupContextMenu.count,
                value: groupContextMenu.groupLabel,
              }, groupContextMenu.returnFocusElement);
              setGroupContextMenu(null);
            }}
          >
            <Pencil size={14} />
            重命名分组
          </button>
          <button
            className="contextMenuItem danger"
            disabled={busy}
            type="button"
            role="menuitem"
            onClick={() => {
              openDialog({
                kind: "deleteGroup",
                groupLabel: groupContextMenu.groupLabel,
                count: groupContextMenu.count,
              }, groupContextMenu.returnFocusElement);
              setGroupContextMenu(null);
            }}
          >
            <Trash2 size={14} />
            删除分组
          </button>
        </div>
      ) : null}

      {accountContextMenu ? (
        <AccountContextMenu
          key={`${accountContextMenu.account.profile_id}:${accountContextMenu.x}:${accountContextMenu.y}`}
          menu={accountContextMenu}
          groups={groupOptions}
          busy={busy}
          onClose={() => setAccountContextMenu(null)}
          onMove={value => void moveAccountFromContextMenu(accountContextMenu.account, value)}
          onRestore={() => { setAccountContextMenu(null); void restoreAccount(accountContextMenu.account); }}
          onNote={() => noteAccountFromContextMenu(accountContextMenu.account, accountContextMenu.returnFocusElement)}
          onMark={() => markAccountFromContextMenu(accountContextMenu.account, accountContextMenu.returnFocusElement)}
          onClearMark={() => void clearAccountMarkFromContextMenu(accountContextMenu.account)}
          onRename={() => renameAccountFromContextMenu(accountContextMenu.account, accountContextMenu.returnFocusElement)}
          onTrash={() => deleteAccountFromContextMenu(accountContextMenu.account, accountContextMenu.returnFocusElement)}
          onPermanentDelete={() => { openDialog({ kind: "permanentDelete", account: accountContextMenu.account }, accountContextMenu.returnFocusElement); setAccountContextMenu(null); }}
        />
      ) : null}

      {/* A stale list looks exactly like a current one, so this stays until the
          next successful refresh rather than auto-dismissing like `error`. */}
      {loadError && !dialog ? (
        <div className="toast errorToast" role="alert">
          账号列表加载失败，显示的是上一次结果：{loadError}
          <button className="toastAction" onClick={() => void refresh()}>重试</button>
        </div>
      ) : null}
      {error && !dialog ? <div className="toast errorToast" role="alert">{error}</div> : null}
      {forceCloseStatus && !dialog && !error ? (
        <div className={`toast ${seatRecovery ? "warningToast" : "successToast"}`} role="status" aria-live="polite" aria-atomic="true">
          {forceCloseBusy ? <Loader2 aria-hidden="true" className="spin" size={14} /> : seatRecovery ? <ShieldAlert aria-hidden="true" size={14} /> : <Check aria-hidden="true" size={14} />}
          {forceCloseStatus}
        </div>
      ) : null}
      {bulkStatus && !forceCloseStatus && !dialog && !error && !loadError ? (
        <div className="toast successToast" role="status" aria-live="polite" aria-atomic="true">
          <Check aria-hidden="true" size={14} />
          {bulkStatus}
        </div>
      ) : null}
      {copyAnnouncement && !forceCloseStatus && !bulkStatus && !dialog && !error && !loadError ? (
        <div className="toast copyToast accountCopyStatus" role="status" aria-live="polite" aria-atomic="true">
          <Check aria-hidden="true" size={14} />
          {copyAnnouncement}
        </div>
      ) : null}
      {dialog ? (
        <EditorDialog
          dialog={dialog}
          busy={busy}
          error={dialogError}
          returnFocusElement={dialogTriggerRef.current}
          onChange={(next) => {
            setDialogError("");
            setDialog(next);
          }}
          onClose={() => {
            setDialogError("");
            setDialog(
              dialog.kind === "deleteTag"
                ? { kind: "manage", section: "marks" }
                : dialog.kind === "permanentDeleteTag"
                  ? { kind: "deleteTag", label: dialog.label, accounts: dialog.accounts }
                : dialog.kind === "dateCleanupConfirm"
                  ? { kind: "stats" }
                : dialog.kind === "createGroup" || dialog.kind === "renameGroup" || dialog.kind === "deleteGroup"
                ? dialog.returnToManage
                  ? { kind: "manage", section: "groups" }
                  : null
                : null,
            );
          }}
          onConfirmDelete={confirmDeleteAccount}
          onConfirmBulkDelete={confirmBulkDelete}
          onConfirmBulkPermanentDelete={confirmBulkPermanentDelete}
          onConfirmDeleteGroup={(groupLabel, returnToManage) => void confirmDeleteGroup(groupLabel, returnToManage)}
          onConfirmDeleteTag={(label, accountsToClear) => void confirmDeleteTag(label, accountsToClear)}
          onConfirmDeleteTagAndAccounts={(label, accountsToDelete) => void confirmBulkPermanentDelete(accountsToDelete, label)}
          onConfirmPermanentDelete={confirmPermanentDeleteAccount}
          onConfirmDateCleanup={(criteria, accountsToDelete) => void confirmDateCleanup(criteria, accountsToDelete)}
          onRefreshAccounts={() => { void run(() => refresh()); }}
          groupOptions={groupOptions}
          managedGroups={managedGroups}
          allAccounts={allAccounts}
          onSelectManagedAccount={selectManagedTagAccount}
          onCreateGroup={createStandaloneGroup}
          onGroupOrderChange={setGroupOrder}
          onQuickGroup={(account, value) => void assignAccountGroup(account, value || null, true)}
          onQuickBulkGroup={(accounts, value) => void applyBulkGroup(accounts, value)}
          onQuickBulkMark={(accounts, value, color) => void applyBulkMark(accounts, value, color)}
          onQuickMark={(account, value, color) => void saveAccountMark(account, value, color)}
          onWorkspaceImported={applyImportedWorkspaceState}
          workspacePickerState={{
            schema_version: 1,
            group_order: groupOrder,
            account_order: accountOrder,
            collapsed_groups: collapsedGroups,
            hidden_groups: hiddenGroups,
            sidebar_width: Math.round(sidebarWidth),
            mark_presets: readStoredMarkPresets(),
          }}
          renameAccountRunning={renameAccountRunning}
          renameClosing={renameClosing}
          onCloseAndRename={(account, value) => void closeAccountBrowserAndRename(account, value)}
          onSubmit={submitDialog}
        />
      ) : null}
    </main>
  );
}

function AccountContextMenu({ menu, groups, busy, onClose, onMove, onRestore, onNote, onMark, onClearMark, onRename, onTrash, onPermanentDelete }: {
  menu: AccountContextMenuState; groups: GroupOption[]; busy: boolean;
  onClose: () => void; onMove: (value: string) => void; onRestore: () => void;
  onNote: () => void; onMark: () => void; onClearMark: () => void;
  onRename: () => void; onTrash: () => void; onPermanentDelete: () => void;
}) {
  const [submenu, setSubmenu] = useState<{ x: number; y: number; side: "left" | "right" } | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const closeTimer = useRef<number | null>(null);
  function keepSubmenu() {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }
  useEffect(() => () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
  }, []);
  function closeSubmenuLater() {
    keepSubmenu();
    closeTimer.current = window.setTimeout(() => setSubmenu(null), 180);
  }
  function openSubmenu(focus = false) {
    if (!trigger.current || busy) return;
    keepSubmenu();
    const parent = trigger.current.closest(".contextMenu")!.getBoundingClientRect();
    const row = trigger.current.getBoundingClientRect();
    const width = 220;
    const height = Math.min(groups.length * 30 + 12, window.innerHeight - 16);
    const side = parent.right + width + 4 <= window.innerWidth - contextMenuViewportPadding ? "right" : "left";
    const position = placeContextMenu(side === "right" ? parent.right + 4 : parent.left - width - 4, row.top - 4, width, height);
    setSubmenu({ ...position, side });
    if (focus) window.requestAnimationFrame(() => document.querySelector<HTMLButtonElement>("#account-group-submenu button:not(:disabled)")?.focus());
  }
  function closeAndFocus() {
    onClose();
    window.requestAnimationFrame(() => {
      const target = menu.returnFocusElement.isConnected ? menu.returnFocusElement : document.querySelector<HTMLElement>(".accountRow.selected");
      target?.focus();
    });
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>, nested = false) {
    if (event.key === "Escape" || (nested && event.key === "ArrowLeft")) {
      event.preventDefault(); event.stopPropagation();
      if (nested) { keepSubmenu(); setSubmenu(null); trigger.current?.focus(); }
      else closeAndFocus();
      return;
    }
    if (event.key === "ArrowRight" && document.activeElement === trigger.current) {
      event.preventDefault(); openSubmenu(true); return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const index = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (current + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
    items[index]?.focus();
  }
  const account = menu.account;
  const activeGroup = account.group?.trim() || "";
  return <>
    <div className="contextMenu accountContextMenu" role="menu" aria-label={`${account.name} 账号菜单`}
      style={{ left: menu.x, top: menu.y }} onClick={event => event.stopPropagation()} onContextMenu={event => event.preventDefault()}
      onKeyDown={event => navigate(event)} onMouseLeave={closeSubmenuLater}
      onMouseOver={event => { const button = (event.target as HTMLElement).closest("button"); if (button && button !== trigger.current) setSubmenu(null); }}>
      {account.trashed && <><button autoFocus type="button" role="menuitem" className="contextMenuItem" disabled={busy} onClick={onRestore}><ArchiveRestore size={14} /><span className="contextMenuItemLabel">恢复</span></button><div className="contextMenuDivider" /></>}
      <button ref={trigger} autoFocus={!account.trashed} type="button" role="menuitem" className={`contextMenuItem ${submenu ? "active" : ""}`} disabled={busy}
        aria-haspopup="menu" aria-expanded={Boolean(submenu)} aria-controls="account-group-submenu" onMouseEnter={() => openSubmenu()} onClick={() => openSubmenu(true)}>
        <Folder size={14} /><span className="contextMenuItemLabel">移动分组</span><ChevronRight size={13} />
      </button>
      <div className="contextMenuDivider" />
      <button type="button" role="menuitem" className="contextMenuItem" disabled={busy} onClick={onNote}><MessageSquareText size={14} /><span className="contextMenuItemLabel">{account.note ? "编辑备注" : "写备注"}</span></button>
      <button type="button" role="menuitem" className="contextMenuItem" disabled={busy} onClick={onMark}><span className="contextMarkDot" style={markColorStyle(account.mark_color)} /><span className="contextMenuItemLabel">{account.marked ? "编辑标记" : "标记"}</span></button>
      {account.marked && <button type="button" role="menuitem" className="contextMenuItem" disabled={busy} onClick={onClearMark}><span className="contextMarkDot clear" style={markColorStyle(account.mark_color)} /><span className="contextMenuItemLabel">取消标记</span></button>}
      <button type="button" role="menuitem" className="contextMenuItem" disabled={busy} onClick={onRename}><Pencil size={14} /><span className="contextMenuItemLabel">重命名</span></button>
      <div className="contextMenuDivider" />
      {!account.trashed && <button type="button" role="menuitem" className="contextMenuItem danger" disabled={busy} onClick={onTrash}><Trash2 size={14} /><span className="contextMenuItemLabel">移入回收站</span></button>}
      <button type="button" role="menuitem" className="contextMenuItem danger" disabled={busy} onClick={onPermanentDelete}><Trash2 size={14} /><span className="contextMenuItemLabel">彻底删除</span></button>
    </div>
    {submenu && <div id="account-group-submenu" className="contextMenu accountGroupSubmenu" role="menu" aria-label="选择目标分组" data-side={submenu.side}
      style={{ left: submenu.x, top: submenu.y }} onMouseEnter={keepSubmenu} onMouseLeave={closeSubmenuLater}
      onKeyDown={event => navigate(event, true)} onClick={event => event.stopPropagation()} onContextMenu={event => event.preventDefault()}>
      {groups.map(group => <button key={group.value} type="button" role="menuitem" className={`contextMenuItem ${group.value === activeGroup ? "active" : ""}`} disabled={busy} aria-pressed={group.value === activeGroup} title={group.label}
        onClick={() => group.value === activeGroup ? onClose() : onMove(group.value)}><Folder size={14} /><span className="contextMenuItemLabel">{group.label}</span>{group.value === activeGroup && <Check size={14} />}</button>)}
    </div>}
  </>;
}

function AccountDropPlaceholder() {
  return <div aria-hidden="true" className="accountDropPlaceholder" />;
}

function AccountGroupSection({
  accountDropTarget,
  authorizationStates,
  bulkSelectedNames,
  canCollapse,
  chronological,
  collapsed,
  draggingAccountName,
  dropPlaceholderAtEnd,
  dropTarget,
  group,
  locatedName,
  pressedAccountName,
  searching,
  selectionMode,
  selectedName,
  onFinishAccountDrag,
  onLaunchAccount,
  onMoveAccountDrag,
  onMoveAccountFromKeyboard,
  onOpenAccountContextMenu,
  onSelectAccount,
  onStartAccountDrag,
  onToggleCollapse,
}: {
  accountDropTarget: AccountDropTarget | null;
  authorizationStates: Map<string, BrokerAuthorizationState>;
  bulkSelectedNames: Set<string>;
  canCollapse: boolean;
  chronological: boolean;
  collapsed: boolean;
  draggingAccountName: string;
  dropPlaceholderAtEnd: boolean;
  dropTarget: boolean;
  group: AccountGroup;
  locatedName: string;
  pressedAccountName: string;
  searching: boolean;
  selectionMode: boolean;
  selectedName: string;
  onFinishAccountDrag: (event: PointerEvent<HTMLButtonElement>, cancelled: boolean) => void;
  onLaunchAccount: (account: Account) => Promise<void>;
  onMoveAccountDrag: (event: PointerEvent<HTMLButtonElement>) => void;
  onMoveAccountFromKeyboard: (event: KeyboardEvent<HTMLButtonElement>, account: Account) => void;
  onOpenAccountContextMenu: (event: MouseEvent<HTMLButtonElement>, account: Account) => void;
  onSelectAccount: (name: string) => void;
  onStartAccountDrag: (event: PointerEvent<HTMLButtonElement>, account: Account) => void;
  onToggleCollapse: (groupLabel: string) => void;
}) {
  return (
    <section
      className={`accountGroup ${searching ? "searching" : ""} ${chronological ? "chronological" : ""} ${dropTarget ? "dropTarget" : ""} ${collapsed ? "collapsed" : ""}`}
      data-account-group={searching || chronological ? undefined : group.label}
    >
      {searching || chronological ? null : (
        <div className="accountGroupHeader">
          <button
            className="accountGroupName"
            type="button"
            title={canCollapse ? "点击折叠或展开该分组" : group.label}
            onClick={() => {
              if (canCollapse) onToggleCollapse(group.label);
            }}
          >
            {canCollapse ? (
              collapsed ? (
                <ChevronRight className="collapseIcon" size={13} />
              ) : (
                <ChevronDown className="collapseIcon" size={13} />
              )
            ) : (
              <Folder size={13} />
            )}
            <strong>{middleTruncate(group.label, 28)}</strong>
          </button>
          <span className="accountGroupCount">{group.accounts.length}</span>
        </div>
      )}
      {collapsed ? null : (
        <>
          {group.accounts.map((account) => {
            const isLocated = account.name === locatedName;
            const isBulkSelected = bulkSelectedNames.has(account.name);
            const showPlaceholderBefore = !searching
              && !chronological
              && accountDropTarget?.name === account.name
              && accountDropTarget.edge === "before";
            const showPlaceholderAfter = !searching
              && !chronological
              && accountDropTarget?.name === account.name
              && accountDropTarget.edge === "after";
            return (
              <Fragment key={account.name}>
                {showPlaceholderBefore ? <AccountDropPlaceholder /> : null}
                <button
                  aria-current={isLocated ? "true" : undefined}
                  aria-keyshortcuts={!selectionMode && !searching && !chronological && !account.trashed ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
                  aria-label={selectionMode ? `${isBulkSelected ? "取消选择" : "选择"}账号 ${accountDisplayName(account)}` : undefined}
                  aria-pressed={selectionMode ? isBulkSelected : undefined}
                  className={`accountRow ${searching ? "searchResult" : ""} ${chronological ? "chronological" : ""} ${account.name === selectedName ? "selected" : ""} ${isBulkSelected ? "bulkSelected" : ""} ${selectionMode ? "selectionMode" : ""} ${isLocated ? "searchLocated" : ""} ${account.name === pressedAccountName ? "dragPressed" : ""} ${account.name === draggingAccountName ? "dragOrigin" : ""}`}
                  data-account-group={searching ? undefined : accountGroupLabel(account)}
                  data-account-name={account.name}
                  hidden={!searching && account.name === draggingAccountName}
                  title={`${accountDisplayName(account)}${selectionMode ? isBulkSelected ? "｜已选择" : "｜点击选择" : ""}${isLocated ? "｜当前搜索匹配" : ""}${account.marked ? `｜已标记${account.mark_note ? `：${account.mark_note}` : ""}` : ""}${account.note ? `｜备注：${account.note.replace(/\s+/g, " ")}` : ""}${selectionMode || searching || chronological || account.trashed ? "" : "｜拖动左侧手柄排序或移动分组；⌥↑ / ⌥↓ 微调"}`}
                  onClick={() => onSelectAccount(account.name)}
                  onContextMenu={selectionMode ? (event) => event.preventDefault() : (event) => onOpenAccountContextMenu(event, account)}
                  onDoubleClick={selectionMode ? undefined : (event) => {
                    const target = event.target;
                    if (target instanceof Element && target.closest(".dragHandle")) return;
                    void onLaunchAccount(account);
                  }}
                  onKeyDown={searching || chronological || selectionMode ? undefined : (event) => onMoveAccountFromKeyboard(event, account)}
                  onLostPointerCapture={searching || chronological || selectionMode ? undefined : (event) => onFinishAccountDrag(event, true)}
                  onPointerCancel={searching || chronological || selectionMode ? undefined : (event) => onFinishAccountDrag(event, true)}
                  onPointerDown={searching || chronological || selectionMode ? undefined : (event) => onStartAccountDrag(event, account)}
                  onPointerMove={searching || chronological || selectionMode ? undefined : onMoveAccountDrag}
                  onPointerUp={searching || chronological || selectionMode ? undefined : (event) => onFinishAccountDrag(event, false)}
                >
                  <span className="accountRail" />
                  <span className="accountMain">
                    <span className="accountTitle">
                      {selectionMode ? (
                        <span aria-hidden="true" className={`accountSelectionCheckbox ${isBulkSelected ? "checked" : ""}`}>
                          {isBulkSelected ? <Check size={11} /> : null}
                        </span>
                      ) : searching ? null : isLocated ? (
                        <Search className="searchMatchIcon" size={14} />
                      ) : account.trashed ? (
                        <Trash2 className="trashRowIcon" size={14} />
                      ) : chronological ? null : (
                        <span className="dragHandle" title="拖动调整顺序或移动分组">
                          <GripVertical size={14} />
                        </span>
                      )}
                      <strong title={accountDisplayName(account)}>{accountDisplayName(account)}</strong>
                      {account.note ? (
                        <span className="accountNoteIndicator" title={account.note} aria-label={`备注：${account.note}`}>
                          <MessageSquareText aria-hidden="true" size={13} />
                        </span>
                      ) : null}
                    </span>
                    <span className="accountRowMeta">
                    <span className={`accountAuthorization accountAuthorization-${authorizationStates.get(account.profile_id) ?? "unknown"}`}>
                      {authorizationStates.get(account.profile_id) === "authorized" ? "已授权" : authorizationStates.get(account.profile_id) === "reauth_required" ? "需重新授权" : authorizationStates.get(account.profile_id) === "never_authorized" ? "未授权" : "授权待确认"}
                      {account.trashed && !searching && !chronological ? " · 回收站" : ""}
                    </span>
                      {searching || chronological ? (
                        <span
                          className={`accountLocationTag ${account.trashed ? "trashed" : "active"}`}
                          title={`${account.trashed ? "回收站" : "活跃"} · ${accountGroupLabel(account)}`}
                        >
                          {account.trashed ? "回收站" : "活跃"} · {accountGroupLabel(account)}
                        </span>
                      ) : null}
                    {account.marked ? (
                        <span
                          className={`accountMark ${account.mark_note ? "withNote" : ""}`}
                          style={markColorStyle(account.mark_color)}
                          title={account.mark_note
                            ? `${account.mark_note}（${markColorLabel(account.mark_color)}）`
                            : `已标记（${markColorLabel(account.mark_color)}）`}
                          aria-label={account.mark_note
                            ? `标记：${account.mark_note}，颜色：${markColorLabel(account.mark_color)}`
                            : `已标记，颜色：${markColorLabel(account.mark_color)}`}
                        >
                          <span className="markDot" aria-hidden="true" />
                          {account.mark_note ? <span className="markNote">{middleTruncate(account.mark_note, 16)}</span> : null}
                        </span>
                    ) : null}
                    <code title={account.trashed ? "删除日期" : "创建日期"}>
                        {formatCreatedDate(account.trashed ? account.deleted_at ?? 0 : account.created_at)}
                    </code>
                    </span>

                  </span>
                </button>
                {showPlaceholderAfter ? <AccountDropPlaceholder /> : null}
              </Fragment>
            );
          })}
          {dropPlaceholderAtEnd && !chronological ? <AccountDropPlaceholder /> : null}
        </>
      )}
    </section>
  );
}

function AccountStatisticsDialog({
  accounts,
  busy,
  dialogTitleId,
  onClose,
  onPreviewDateCleanup,
  onRefresh,
  setModalRef,
}: {
  accounts: Account[];
  busy: boolean;
  dialogTitleId: string;
  onClose: () => void;
  onPreviewDateCleanup: (criteria: DateCleanupCriteria, accounts: Account[]) => void;
  onRefresh: () => void;
  setModalRef: (node: HTMLElement | null) => void;
}) {
  const activeAccounts = useMemo(() => accounts.filter((account) => !account.trashed), [accounts]);
  const trashedAccounts = useMemo(() => accounts.filter((account) => account.trashed), [accounts]);
  const groups = useMemo(() => {
    const result = new Map<string, { total: number; active: number; trash: number }>();
    for (const account of accounts) {
      const label = accountGroupLabel(account);
      const current = result.get(label) ?? { total: 0, active: 0, trash: 0 };
      current.total += 1;
      if (account.trashed) current.trash += 1;
      else current.active += 1;
      result.set(label, current);
    }
    return [...result.entries()].sort((left, right) => right[1].total - left[1].total || left[0].localeCompare(right[0], "zh-CN"));
  }, [accounts]);
  const newestCreated = accounts.reduce<Account | null>((latest, account) =>
    !latest || account.created_at > latest.created_at ? account : latest, null);
  const oldestCreated = accounts.reduce<Account | null>((earliest, account) =>
    !earliest || account.created_at < earliest.created_at ? account : earliest, null);
  const newestDeleted = trashedAccounts.reduce<Account | null>((latest, account) =>
    !latest || (account.deleted_at ?? 0) > (latest.deleted_at ?? 0) ? account : latest, null);

  return (
    <div className="modalBackdrop">
      <section
        aria-labelledby={dialogTitleId}
        aria-modal="true"
        className="modal accountStatsModal"
        ref={setModalRef}
        role="dialog"
        tabIndex={-1}
      >
        <button className="modalClose" disabled={busy} type="button" aria-label="关闭" onClick={onClose}>
          <X size={15} />
        </button>
        <div className="accountStatsHeader">
          <div>
            <h2 id={dialogTitleId}>账号统计</h2>
            <p>只读统计当前已读取的账号列表；需要核对清理结果时点击重新读取。</p>
          </div>
          <button className="secondaryButton" disabled={busy} type="button" onClick={onRefresh}>
            <RefreshCw className={busy ? "spin" : undefined} size={14} />
            重新读取
          </button>
        </div>

        <div className="accountStatsCards" aria-label="账号数量统计">
          <div className="accountStatCard total">
            <span>全环境</span>
            <strong>{accounts.length}</strong>
            <small>全部账号目录</small>
          </div>
          <div className="accountStatCard active">
            <span>活跃</span>
            <strong>{activeAccounts.length}</strong>
            <small>可直接启动</small>
          </div>
          <div className="accountStatCard trash">
            <span>回收站</span>
            <strong>{trashedAccounts.length}</strong>
            <small>仍保留目录</small>
          </div>
        </div>

        <section className="accountStatsSection" aria-labelledby="account-stats-groups-title">
          <div className="accountStatsSectionHeader">
            <h3 id="account-stats-groups-title">分组分布</h3>
            <span>{groups.length} 个分组</span>
          </div>
          {groups.length > 0 ? (
            <div className="accountStatsGroups">
              {groups.map(([label, counts]) => (
                <div className="accountStatsGroupRow" key={label}>
                  <span className="accountStatsGroupName" title={label}>{label}</span>
                  <span className="accountStatsGroupCounts">
                    <strong>{counts.total}</strong>
                    <small>活跃 {counts.active} · 回收站 {counts.trash}</small>
                  </span>
                </div>
              ))}
            </div>
          ) : <p className="accountStatsEmpty">暂无账号。</p>}
        </section>

        <section className="accountStatsSection accountStatsDates" aria-labelledby="account-stats-dates-title">
          <div className="accountStatsSectionHeader">
            <h3 id="account-stats-dates-title">日期概览</h3>
          </div>
          <div className="accountStatsDateRows">
            <div><span>最新创建</span><strong>{newestCreated ? formatCreatedAt(newestCreated.created_at) : "无"}</strong></div>
            <div><span>最早创建</span><strong>{oldestCreated ? formatCreatedAt(oldestCreated.created_at) : "无"}</strong><small>{oldestCreated?.name ?? ""}</small></div>
            <div><span>最近移入回收站</span><strong>{newestDeleted?.deleted_at ? formatCreatedAt(newestDeleted.deleted_at) : "无"}</strong></div>
          </div>
        </section>

        <div className="accountStatsNote" role="note">
          彻底删除的账号不会出现在统计中；移入回收站的账号仍计入全环境和回收站。
        </div>
        <section className="accountStatsCleanup" aria-labelledby="account-stats-cleanup-title">
          <div className="accountStatsSectionHeader">
            <h3 id="account-stats-cleanup-title">按日期清理账号</h3>
            <span>预览后确认</span>
          </div>
          <DateCleanupPanel
            busy={busy}
            accounts={accounts}
            compact
            onPreview={onPreviewDateCleanup}
          />
        </section>
        <div className="modalActions">
          <button className="secondaryButton" disabled={busy} type="button" onClick={onClose}>完成</button>
        </div>
      </section>
    </div>
  );
}

function EditorDialog({
  dialog,
  busy,
  error,
  returnFocusElement,
  onChange,
  onClose,
  onConfirmDelete,
  onConfirmBulkDelete,
  onConfirmBulkPermanentDelete,
  onConfirmDeleteGroup,
  onConfirmDeleteTag,
  onConfirmDeleteTagAndAccounts,
  onConfirmPermanentDelete,
  onConfirmDateCleanup,
  onRefreshAccounts,
  groupOptions,
  managedGroups,
  allAccounts,
  onSelectManagedAccount,
  onCreateGroup,
  onGroupOrderChange,
  onQuickGroup,
  onQuickBulkGroup,
  onQuickBulkMark,
  onQuickMark,
  onWorkspaceImported,
  workspacePickerState,
  renameAccountRunning,
  renameClosing,
  onCloseAndRename,
  onSubmit,
}: {
  dialog: DialogState;
  busy: boolean;
  error: string;
  returnFocusElement: HTMLElement | null;
  onChange: (next: DialogState | null) => void;
  onClose: () => void;
  onConfirmDelete: (account: Account) => void;
  onConfirmBulkDelete: (accounts: Account[]) => void;
  onConfirmBulkPermanentDelete: (accounts: Account[]) => void;
  onConfirmDeleteGroup: (groupLabel: string, returnToManage?: boolean) => void;
  onConfirmDeleteTag: (label: string, accountsToClear: Account[]) => void;
  onConfirmDeleteTagAndAccounts: (label: string, accountsToDelete: Account[]) => void;
  onConfirmPermanentDelete: (account: Account) => void;
  onConfirmDateCleanup: (criteria: DateCleanupCriteria, accounts: Account[]) => void;
  onRefreshAccounts: () => void;
  groupOptions: GroupOption[];
  managedGroups: ManagedGroup[];
  allAccounts: Account[];
  onSelectManagedAccount: (account: Account) => void;
  onCreateGroup: (value: string) => boolean;
  onGroupOrderChange: (labels: string[]) => void;
  onQuickGroup: (account: Account, value: string) => void;
  onQuickBulkGroup: (accounts: Account[], value: string) => void;
  onQuickBulkMark: (accounts: Account[], value: string, color: MarkColor) => void;
  onQuickMark: (account: Account, value: string, color: MarkColor) => void;
  onWorkspaceImported: (state: WorkspacePickerState | null) => Promise<void>;
  workspacePickerState: WorkspacePickerState;
  renameAccountRunning: boolean;
  renameClosing: boolean;
  onCloseAndRename: (account: Account, value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const modalRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const busyRef = useRef(busy);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const previouslyFocusedRef = useRef<HTMLElement | null>(
    returnFocusElement ??
      (typeof document !== "undefined" && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null),
  );
  const dialogTitleId = "cloak-editor-dialog-title";

  onCloseRef.current = onClose;
  busyRef.current = busy;

  useEffect(() => {
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      const modal = modalRef.current;
      if (!modal) return;

      if (event.key === "Escape") {
        if (busyRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (event.key !== "Tab") return;
      const focusable = dialogFocusableElements(modal);
      if (focusable.length === 0) {
        event.preventDefault();
        modal.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !modal.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !modal.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      const previous = previouslyFocusedRef.current;
      window.requestAnimationFrame(() => {
        if (!modalRef.current && previous?.isConnected) previous.focus();
      });
    };
  }, []);

  if (dialog.kind === "workspace") {
    return (
      <WorkspaceMigrationDialog
        dialogTitleId={dialogTitleId}
        onClose={onClose}
        onImported={onWorkspaceImported}
        pickerState={workspacePickerState}
        setModalRef={(node) => {
          modalRef.current = node;
        }}
      />
    );
  }

  if (dialog.kind === "stats") {
    return (
      <AccountStatisticsDialog
        accounts={allAccounts}
        busy={busy}
        dialogTitleId={dialogTitleId}
        onClose={onClose}
        onPreviewDateCleanup={(criteria, accountsToDelete) => onChange({ kind: "dateCleanupConfirm", ...criteria, accounts: accountsToDelete })}
        onRefresh={onRefreshAccounts}
        setModalRef={(node) => {
          modalRef.current = node;
        }}
      />
    );
  }

  if (dialog.kind === "dateCleanupConfirm") {
    const actionLabel = dateCleanupActionLabel(dialog.action);
    const permanent = dialog.action === "permanent";
    return (
      <div className="modalBackdrop">
        <div
          aria-labelledby={dialogTitleId}
          aria-modal="true"
          className="modal dateCleanupConfirmModal"
          ref={(node) => {
            modalRef.current = node;
          }}
          role={permanent ? "alertdialog" : "dialog"}
          tabIndex={-1}
        >
          <button className="modalClose" disabled={busy} type="button" aria-label="关闭" onClick={onClose}>
            <X size={15} />
          </button>
          <h2 id={dialogTitleId}>{actionLabel} {dialog.accounts.length} 个账号？</h2>
          <p>
            按{dateCleanupFieldLabel(dialog.dateField)} {dialog.startDate} 至 {dialog.endDate}，范围为{dateCleanupScopeLabel(dialog.scope)}。
            {permanent ? "彻底删除不可恢复，请核对名单后继续。" : "账号会保留在回收站，之后仍可恢复。"}
          </p>
          <ul aria-label="日期清理确认账号" className="bulkDialogAccountList">
            {dialog.accounts.slice(0, 6).map((account) => <li key={account.profile_id}>{account.name}</li>)}
            {dialog.accounts.length > 6 ? <li>以及另外 {dialog.accounts.length - 6} 个账号</li> : null}
          </ul>
          {error ? <p className="modalError" role="alert">{error}</p> : null}
          <div className="modalActions">
            <button autoFocus className="secondaryButton" disabled={busy} type="button" onClick={onClose}>
              返回修改
            </button>
            <button
              className={permanent ? "dangerButton" : "primaryButton"}
              disabled={busy || dialog.accounts.length === 0}
              type="button"
              onClick={() => onConfirmDateCleanup(dialog, dialog.accounts)}
            >
              {busy ? "处理中..." : `确认${actionLabel}`}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (dialog.kind === "manage") {
    return (
      <div className="modalBackdrop">
        <section
          aria-labelledby={dialogTitleId}
          aria-modal="true"
          className="modal manageModal"
          ref={(node) => {
            modalRef.current = node;
          }}
          role="dialog"
          tabIndex={-1}
        >
          <button className="modalClose" type="button" aria-label="关闭" onClick={onClose}>
            <X size={15} />
          </button>
          <div className="manageHeader">
            <h2 id={dialogTitleId}>分组与标签</h2>
          </div>
          <div className="manageTabs" role="tablist" aria-label="管理类型">
            <button
              aria-controls="cloak-manage-groups"
              aria-selected={dialog.section === "groups"}
              autoFocus={dialog.section === "groups"}
              className={dialog.section === "groups" ? "active" : ""}
              role="tab"
              type="button"
              onClick={() => onChange({ kind: "manage", section: "groups" })}
            >
              <Folder aria-hidden="true" size={14} />
              分组
            </button>
            <button
              aria-controls="cloak-manage-marks"
              aria-selected={dialog.section === "marks"}
              autoFocus={dialog.section === "marks"}
              className={dialog.section === "marks" ? "active" : ""}
              role="tab"
              type="button"
              onClick={() => onChange({ kind: "manage", section: "marks" })}
            >
              <Tags aria-hidden="true" size={14} />
              标签
            </button>
          </div>
          {dialog.section === "groups" ? (
            <section aria-label="分组管理" className="manageSection" id="cloak-manage-groups" role="tabpanel">
              <div className="manageSectionHeader">
                <div>
                  <span>重命名也会更新回收站中的账号，分组顺序不变。</span>
                </div>
                <button
                  className="primaryButton"
                  disabled={busy}
                  type="button"
                  onClick={() => onChange({ kind: "createGroup", value: "", returnToManage: true })}
                >
                  <Plus aria-hidden="true" size={13} />
                  新建分组
                </button>
              </div>
              <div className="manageList">
                {managedGroups.map((group) => (
                  <div className="manageRow" key={group.label}>
                    <span className="manageRowIcon" aria-hidden="true"><Folder size={14} /></span>
                    <span className="manageRowMain">
                      <strong title={group.label}>{middleTruncate(group.label, 34)}</strong>
                      <small>{group.count > 0 ? `${group.count} 个账号` : "空分组"}</small>
                    </span>
                    <span className="manageRowActions">
                      <button
                        aria-label={`重命名分组 ${group.label}`}
                        className="manageRowAction"
                        disabled={busy}
                        title="重命名"
                        type="button"
                        onClick={() => onChange({
                          kind: "renameGroup",
                          groupLabel: group.label,
                          count: group.count,
                          value: group.label,
                          returnToManage: true,
                        })}
                      >
                        <Pencil aria-hidden="true" size={13} />
                      </button>
                      <button
                        aria-label={`删除分组 ${group.label}`}
                        className="manageRowAction danger"
                        disabled={busy}
                        title="删除分组"
                        type="button"
                        onClick={() => onChange({
                          kind: "deleteGroup",
                          groupLabel: group.label,
                          count: group.count,
                          returnToManage: true,
                        })}
                      >
                        <Trash2 aria-hidden="true" size={13} />
                      </button>
                    </span>
                  </div>
                ))}
              </div>
            </section>
          ) : (
            <ManageMarkPresets
              busy={busy}
              accounts={allAccounts}
              onSelectAccount={(account) => {
                // Account navigation replaces the modal's return target.
                // Do not restore focus to the toolbar after selecting a row.
                previouslyFocusedRef.current = null;
                onSelectManagedAccount(account);
              }}
              onDeleteTag={(label, members) => onChange({ kind: "deleteTag", label, accounts: members })}
            />
          )}
          <div className="modalActions manageModalActions">
            <button className="secondaryButton" type="button" onClick={onClose}>完成</button>
          </div>
        </section>
      </div>
    );
  }

  if (dialog.kind === "delete") {
    return (
      <div className="modalBackdrop">
        <div
          aria-labelledby={dialogTitleId}
          aria-modal="true"
          className="modal"
          ref={(node) => {
            modalRef.current = node;
          }}
          role="dialog"
          tabIndex={-1}
        >
          <button className="modalClose" type="button" aria-label="关闭" onClick={onClose}>
            <X size={15} />
          </button>
          <h2 id={dialogTitleId} title={`删除「${accountDisplayName(dialog.account)}」？`}>
            删除「<span className="dialogAccountName">{middleTruncate(accountDisplayName(dialog.account), 28)}</span>」？
          </h2>
          <p>账号会移入回收站，可恢复；账号目录、登录数据和缓存会保留，不会立即释放磁盘。</p>
          {error ? <p className="modalError">{error}</p> : null}
          <div className="modalActions">
            <button autoFocus className="secondaryButton" disabled={busy} type="button" onClick={onClose}>
              取消
            </button>
            <button className="dangerButton" disabled={busy} type="button" onClick={() => onConfirmDelete(dialog.account)}>
              {busy ? "删除中..." : "删除"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (dialog.kind === "permanentDelete") {
    return (
      <div className="modalBackdrop">
        <div
          aria-labelledby={dialogTitleId}
          aria-modal="true"
          className="modal"
          ref={(node) => {
            modalRef.current = node;
          }}
          role="alertdialog"
          tabIndex={-1}
        >
          <button className="modalClose" type="button" aria-label="关闭" onClick={onClose}>
            <X size={15} />
          </button>
          <h2 id={dialogTitleId} title={`彻底删除「${accountDisplayName(dialog.account)}」？`}>
            彻底删除「<span className="dialogAccountName">{middleTruncate(accountDisplayName(dialog.account), 28)}</span>」？
          </h2>
          <p>将永久删除该账号目录、登录数据和缓存。此操作不可恢复。</p>
          {error ? <p className="modalError">{error}</p> : null}
          <div className="modalActions">
            <button autoFocus className="secondaryButton" disabled={busy} type="button" onClick={onClose}>
              取消
            </button>
            <button className="dangerButton" disabled={busy} type="button" onClick={() => onConfirmPermanentDelete(dialog.account)}>
              {busy ? "删除中..." : "彻底删除"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (dialog.kind === "bulkDelete" || dialog.kind === "bulkPermanentDelete") {
    const permanent = dialog.kind === "bulkPermanentDelete";
    const accountPreview = dialog.accounts.slice(0, 4);
    return (
      <div className="modalBackdrop">
        <div
          aria-labelledby={dialogTitleId}
          aria-modal="true"
          className="modal"
          ref={(node) => {
            modalRef.current = node;
          }}
          role={permanent ? "alertdialog" : "dialog"}
          tabIndex={-1}
        >
          <button className="modalClose" type="button" aria-label="关闭" onClick={onClose}>
            <X size={15} />
          </button>
          <h2 id={dialogTitleId}>{permanent ? "彻底删除" : "移入回收站"} {dialog.accounts.length} 个账号？</h2>
          <p>
            {permanent
              ? "将永久删除这些账号的目录、登录数据和缓存。此操作不可恢复。"
              : "这些账号会移入回收站，账号目录、登录数据和缓存会保留，之后仍可恢复。"}
          </p>
          <ul aria-label="受影响账号" className="bulkDialogAccountList">
            {accountPreview.map((account) => <li key={account.name}>{account.name}</li>)}
            {dialog.accounts.length > accountPreview.length ? (
              <li>以及另外 {dialog.accounts.length - accountPreview.length} 个账号</li>
            ) : null}
          </ul>
          {error ? <p className="modalError">{error}</p> : null}
          <div className="modalActions">
            <button autoFocus className="secondaryButton" disabled={busy} type="button" onClick={onClose}>
              取消
            </button>
            <button
              className="dangerButton"
              disabled={busy}
              type="button"
              onClick={() => permanent
                ? onConfirmBulkPermanentDelete(dialog.accounts)
                : onConfirmBulkDelete(dialog.accounts)}
            >
              {busy ? "处理中..." : permanent ? "彻底删除" : "移入回收站"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (dialog.kind === "deleteGroup") {
    return (
      <div className="modalBackdrop">
        <div
          aria-labelledby={dialogTitleId}
          aria-modal="true"
          className="modal"
          ref={(node) => {
            modalRef.current = node;
          }}
          role="alertdialog"
          tabIndex={-1}
        >
          <button className="modalClose" type="button" aria-label="关闭" onClick={onClose}>
            <X size={15} />
          </button>
          <h2 id={dialogTitleId} title={`删除分组「${dialog.groupLabel}」？`}>
            删除分组「<span className="dialogAccountName">{middleTruncate(dialog.groupLabel, 28)}</span>」？
          </h2>
          <p>
            {dialog.count > 0
              ? `该分组下 ${dialog.count} 个账号会移到“未分组”，账号本身不会删除。`
              : "该空分组会从分组栏隐藏，账号本身不会删除。"}
          </p>
          {error ? <p className="modalError">{error}</p> : null}
          <div className="modalActions">
            <button autoFocus className="secondaryButton" disabled={busy} type="button" onClick={onClose}>
              取消
            </button>
            <button
              className="dangerButton"
              disabled={busy}
              type="button"
              onClick={() => onConfirmDeleteGroup(dialog.groupLabel, dialog.returnToManage)}
            >
              {busy ? "删除中..." : "删除分组"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (dialog.kind === "deleteTag") {
    const activeCount = dialog.accounts.filter((account) => !account.trashed).length;
    const trashedCount = dialog.accounts.length - activeCount;
    return (
      <div className="modalBackdrop">
        <div aria-labelledby={dialogTitleId} aria-modal="true" className="modal" ref={(node) => { modalRef.current = node; }} role="alertdialog" tabIndex={-1}>
          <button className="modalClose" disabled={busy} type="button" aria-label="关闭" onClick={onClose}><X size={15} /></button>
          <h2 id={dialogTitleId} title={`删除标签「${dialog.label}」？`}>
            删除标签「<span className="dialogAccountName">{middleTruncate(dialog.label, 28)}</span>」？
          </h2>
          <p>{dialog.accounts.length
            ? `关联 ${dialog.accounts.length} 个账号（活跃 ${activeCount}、回收站 ${trashedCount}）。只删除标签不会删除账号或登录数据；删除账号及标签将永久删除，需再次确认。`
            : "该标签目前没有关联账号，将从标签列表移除，不会删除账号。"}</p>
          {error ? <p className="modalError" role="alert">{error}</p> : null}
          <div className="modalActions">
            <button autoFocus className="secondaryButton" disabled={busy} type="button" onClick={onClose}>取消</button>
            <button className="secondaryButton" disabled={busy} type="button" onClick={() => onConfirmDeleteTag(dialog.label, dialog.accounts)}>
              {busy ? "处理中..." : "只删除标签"}
            </button>
            {dialog.accounts.length > 0 ? <button className="dangerButton" disabled={busy} type="button" onClick={() => onChange({ kind: "permanentDeleteTag", label: dialog.label, accounts: dialog.accounts })}>
              删除账号及标签…
            </button> : null}
          </div>
        </div>
      </div>
    );
  }

  if (dialog.kind === "permanentDeleteTag") {
    const activeCount = dialog.accounts.filter((account) => !account.trashed).length;
    const trashedCount = dialog.accounts.length - activeCount;
    return (
      <div className="modalBackdrop">
        <div aria-labelledby={dialogTitleId} aria-modal="true" className="modal" ref={(node) => { modalRef.current = node; }} role="alertdialog" tabIndex={-1}>
          <button className="modalClose" disabled={busy} type="button" aria-label="关闭" onClick={onClose}><X size={15} /></button>
          <h2 id={dialogTitleId} title={`彻底删除账号及标签「${dialog.label}」？`}>
            彻底删除账号及标签「<span className="dialogAccountName">{middleTruncate(dialog.label, 28)}</span>」？
          </h2>
          <p>
            将永久删除 {dialog.accounts.length} 个账号（活跃 {activeCount}、回收站 {trashedCount}）的账号目录、登录数据和缓存，并移除该标签。此操作不可恢复。
          </p>
          <ul aria-label="将永久删除的账号" className="bulkDialogAccountList">
            {dialog.accounts.slice(0, 4).map((account) => <li key={account.profile_id}>{account.name}</li>)}
            {dialog.accounts.length > 4 ? <li>以及另外 {dialog.accounts.length - 4} 个账号</li> : null}
          </ul>
          {error ? <p className="modalError" role="alert">{error}</p> : null}
          <div className="modalActions">
            <button autoFocus className="secondaryButton" disabled={busy} type="button" onClick={onClose}>取消</button>
            <button className="dangerButton" disabled={busy} type="button" onClick={() => onConfirmDeleteTagAndAccounts(dialog.label, dialog.accounts)}>
              {busy ? "删除中..." : "彻底删除账号及标签"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const config = dialogConfig(dialog);
  const groupPicker =
    dialog.kind === "group" || dialog.kind === "create" || dialog.kind === "bulkGroup" ? (
      <SortableGroupPicker
        activeValue={dialog.kind === "create" ? dialog.group.trim() : dialog.value.trim()}
        busy={busy}
        options={groupOptions}
        onOrderChange={onGroupOrderChange}
        onSelect={(option) => {
          if (dialog.kind === "create") {
            setCreatingGroup(false);
            onChange({ ...dialog, group: option.value });
            return;
          }
          if (dialog.kind === "bulkGroup") {
            onQuickBulkGroup(dialog.accounts, option.value);
            return;
          }
          onQuickGroup(dialog.account, option.value);
        }}
      >
        {dialog.kind === "create" ? (
          <button
            aria-controls="cloak-new-group-name"
            aria-expanded={creatingGroup}
            className="groupOption groupOptionCreate"
            disabled={busy}
            title="输入一个新的分组名称"
            type="button"
            onClick={() => {
              setCreatingGroup(true);
              if (dialog.group) onChange({ ...dialog, group: "" });
            }}
          >
            <Plus aria-hidden="true" size={13} />
            <span>新建分组</span>
          </button>
        ) : null}
        {dialog.kind === "create" && creatingGroup ? (
          <div className="groupCreateEditor">
            <label htmlFor="cloak-new-group-name">新分组名称</label>
            <div className="groupCreateControls">
              <input
                aria-label="新分组名称"
                autoComplete="off"
                autoFocus
                id="cloak-new-group-name"
                placeholder="例如：client-a"
                value={dialog.group}
                onChange={(event) => onChange({ ...dialog, group: event.currentTarget.value })}
              />
              <button
                className="secondaryButton"
                disabled={!dialog.group.trim()}
                type="button"
                onClick={() => {
                  if (onCreateGroup(dialog.group)) setCreatingGroup(false);
                }}
              >
                创建分组
              </button>
            </div>
            <small>可先创建空分组；创建账号时也会自动保存并选中该分组。</small>
          </div>
        ) : null}
      </SortableGroupPicker>
    ) : null;
  const renameTrimmed = dialog.kind === "rename" ? dialog.value.trim() : "";
  const renameUnchanged = dialog.kind === "rename"
    && (!renameTrimmed || renameTrimmed === accountDisplayName(dialog.account));
  return (
    <div className="modalBackdrop">
      <form
        aria-labelledby={dialogTitleId}
        aria-modal="true"
        className="modal"
        onSubmit={onSubmit}
        ref={(node) => {
          modalRef.current = node;
        }}
        role="dialog"
        tabIndex={-1}
      >
        <button className="modalClose" disabled={busy} type="button" aria-label="关闭" onClick={onClose}>
          <X size={15} />
        </button>
        <h2 id={dialogTitleId}>{config.title}</h2>
        {config.description ? <p>{config.description}</p> : null}
        {dialog.kind === "group" || dialog.kind === "bulkGroup" ? groupPicker : null}
        {dialog.kind === "mark" || dialog.kind === "bulkMark" ? (
          <MarkPresetPicker
            activeValue={dialog.value.trim()}
            activeColor={dialog.color}
            busy={busy}
            onActiveColorChange={(color) => onChange({ ...dialog, color })}
            onApply={(value) => dialog.kind === "bulkMark"
              ? onQuickBulkMark(dialog.accounts, value, dialog.color)
              : onQuickMark(dialog.account, value, dialog.color)}
          />
        ) : null}
        <label className="field">
          <span>{config.label}</span>
          {dialog.kind === "note" ? (
            <>
              <textarea
                autoFocus
                maxLength={maxNoteLength}
                placeholder={config.placeholder}
                rows={7}
                value={dialog.value}
                onChange={(event) => onChange({ ...dialog, value: event.currentTarget.value })}
              />
              <small className="fieldCounter">{dialog.value.length}/{maxNoteLength}</small>
            </>
          ) : (
            <input
              aria-describedby={
                dialog.kind === "create" && error && !dialog.value.trim()
                  ? "cloak-account-name-error"
                  : undefined
              }
              aria-invalid={dialog.kind === "create" && Boolean(error) && !dialog.value.trim() ? true : undefined}
              aria-required={["create", "createGroup", "renameGroup"].includes(dialog.kind) ? true : undefined}
              autoFocus
              id={dialog.kind === "create" ? "cloak-account-name" : undefined}
              maxLength={dialog.kind === "mark" || dialog.kind === "bulkMark"
                ? maxMarkLength
                : dialog.kind === "createGroup" || dialog.kind === "renameGroup"
                  ? maxGroupLength
                  : undefined}
              value={dialog.value}
              placeholder={config.placeholder}
              onChange={(event) => onChange({ ...dialog, value: event.currentTarget.value })}
            />
          )}
        </label>
        {dialog.kind === "create" ? groupPicker : null}
        {dialog.kind === "rename" && renameAccountRunning ? (
          <div className="modalWarning" role="status">
            <ShieldAlert aria-hidden="true" size={15} />
            <span>
              该账号窗口正在运行。重命名会修改账号目录，需先关闭该窗口（仅关闭此账号，不影响其他账号；未保存内容可能丢失）。
            </span>
          </div>
        ) : null}
        {error ? (
          <p
            className="modalError"
            id={dialog.kind === "create" && !dialog.value.trim() ? "cloak-account-name-error" : undefined}
            role="alert"
          >
            {error}
          </p>
        ) : null}
        <div className="modalActions">
          <button className="secondaryButton" disabled={busy} type="button" onClick={onClose}>
            取消
          </button>
          {dialog.kind === "rename" && renameAccountRunning ? (
            <button
              className="dangerButton"
              disabled={busy || renameUnchanged}
              title={renameUnchanged ? "请先输入不同的新名称" : "仅关闭当前账号浏览器窗口并重命名"}
              type="button"
              onClick={() => onCloseAndRename(dialog.account, dialog.value)}
            >
              {renameClosing ? "正在关闭并重命名..." : "关闭该窗口并重命名"}
            </button>
          ) : (
            <button className="primaryButton" disabled={busy} type="submit">
              {config.action}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

function WorkspaceMigrationDialog({
  dialogTitleId,
  onClose,
  onImported,
  pickerState,
  setModalRef,
}: {
  dialogTitleId: string;
  onClose: () => void;
  onImported: (state: WorkspacePickerState | null) => Promise<void>;
  pickerState: WorkspacePickerState;
  setModalRef: (node: HTMLElement | null) => void;
}) {
  const [mode, setMode] = useState<"export" | "import">("export");
  const [passphrase, setPassphrase] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [status, setStatus] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [archivePath, setArchivePath] = useState("");
  const [exported, setExported] = useState<WorkspaceExportSummary | null>(null);
  const [preview, setPreview] = useState<WorkspaceImportPreview | null>(null);
  const [imported, setImported] = useState<WorkspaceImportSummary | null>(null);
  const [targetNames, setTargetNames] = useState<Record<string, string>>({});

  const passphraseLength = unicodeScalarCount(passphrase);
  const passphraseValid = passphraseLength >= 12 && passphraseLength <= 1024;
  const exportReady = passphraseValid && passphrase === confirmation;
  const hasIdentityConflict = preview?.accounts.some((account) => account.profile_id_conflict) ?? false;
  const targetValues = preview?.accounts.map((account) => targetNames[account.source_name]?.trim() ?? "") ?? [];
  const targetNamesValid = targetValues.length > 0
    && targetValues.every(Boolean)
    && new Set(targetValues).size === targetValues.length;

  function changeMode(next: "export" | "import") {
    if (busy) return;
    setMode(next);
    setPassphrase("");
    setConfirmation("");
    setStatus("");
    setNotice("");
    setError("");
    setArchivePath("");
    setExported(null);
    setPreview(null);
    setImported(null);
    setTargetNames({});
  }

  function handleModeTabKey(event: KeyboardEvent<HTMLButtonElement>) {
    moveRovingTabFocus(event, ["export", "import"], mode, changeMode);
  }

  async function runExport() {
    if (!exportReady || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    setExported(null);
    setStatus("正在选择备份位置…");
    try {
      const path = await call<string | null>("choose_workspace_export_path");
      if (!path) {
        setStatus("");
        return;
      }
      setArchivePath(path);
      setStatus("正在扫描、校验并加密工作区…");
      const summary = await call<WorkspaceExportSummary>("export_workspace", {
        path,
        passphrase,
        pickerState,
      });
      setExported(summary);
      setPassphrase("");
      setConfirmation("");
      setStatus("");
    } catch (caught) {
      handleWorkspaceOperationError(caught, setError, setNotice);
      setStatus("");
    } finally {
      setCancelling(false);
      setBusy(false);
    }
  }

  async function runPreview() {
    if (!passphraseValid || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    setPreview(null);
    setImported(null);
    setStatus("正在选择加密备份…");
    try {
      const path = await call<string | null>("choose_workspace_import_path");
      if (!path) {
        setStatus("");
        return;
      }
      setArchivePath(path);
      setStatus("正在验证口令、清单与所有文件摘要…");
      const nextPreview = await call<WorkspaceImportPreview>("preview_workspace_import", {
        path,
        passphrase,
      });
      setPreview(nextPreview);
      setTargetNames(Object.fromEntries(
        nextPreview.accounts.map((account) => [account.source_name, account.suggested_name]),
      ));
      setStatus("");
    } catch (caught) {
      handleWorkspaceOperationError(caught, setError, setNotice);
      setStatus("");
    } finally {
      setCancelling(false);
      setBusy(false);
    }
  }

  async function runImport() {
    if (!preview || !archivePath || hasIdentityConflict || !targetNamesValid || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    setStatus("正在解密到隔离暂存区并执行原子恢复…");
    try {
      const summary = await call<WorkspaceImportSummary>("import_workspace", {
        path: archivePath,
        passphrase,
        mappings: preview.accounts.map((account) => ({
          source_name: account.source_name,
          target_name: targetNames[account.source_name],
        })),
      });
      setImported(summary);
      setPassphrase("");
      setStatus("");
      await onImported(summary.picker_state);
    } catch (caught) {
      handleWorkspaceOperationError(caught, setError, setNotice);
      setStatus("");
    } finally {
      setCancelling(false);
      setBusy(false);
    }
  }

  async function cancelCurrentOperation() {
    if (!busy || cancelling) return;
    setCancelling(true);
    setStatus("正在安全停止并清理临时文件…");
    try {
      const cancellationStarted = await call<boolean>("cancel_workspace_operation");
      if (!cancellationStarted) {
        setCancelling(false);
        setStatus("当前步骤即将完成…");
      }
    } catch (caught) {
      setCancelling(false);
      setError(`取消失败：${errorMessage(caught)}`);
    }
  }

  return (
    <div className="modalBackdrop">
      <section
        aria-labelledby={dialogTitleId}
        aria-modal="true"
        className="modal workspaceMigrationModal"
        ref={setModalRef}
        role="dialog"
        tabIndex={-1}
      >
        <button className="modalClose" disabled={busy} type="button" aria-label="关闭" onClick={onClose}>
          <X size={15} />
        </button>
        <div className="manageHeader">
          <h2 id={dialogTitleId}>加密备份与恢复</h2>
          <p>完整迁移账号目录、登录状态与 NoTrace 元数据；不会打包浏览器内核。</p>
        </div>
        <div className="manageTabs workspaceMigrationTabs" role="tablist" aria-label="工作区迁移方式">
          <button
            aria-controls="cloak-workspace-export-panel"
            aria-selected={mode === "export"}
            autoFocus={mode === "export"}
            className={mode === "export" ? "active" : ""}
            data-tab-value="export"
            id="cloak-workspace-export-tab"
            role="tab"
            tabIndex={mode === "export" ? 0 : -1}
            type="button"
            onClick={() => changeMode("export")}
            onKeyDown={handleModeTabKey}
          >
            <ShieldCheck aria-hidden="true" size={14} />
            导出备份
          </button>
          <button
            aria-controls="cloak-workspace-import-panel"
            aria-selected={mode === "import"}
            className={mode === "import" ? "active" : ""}
            data-tab-value="import"
            id="cloak-workspace-import-tab"
            role="tab"
            tabIndex={mode === "import" ? 0 : -1}
            type="button"
            onClick={() => changeMode("import")}
            onKeyDown={handleModeTabKey}
          >
            <ArchiveRestore aria-hidden="true" size={14} />
            导入恢复
          </button>
        </div>
        <div className="workspaceSecurityNote">
          <KeyRound aria-hidden="true" size={15} />
          <span><strong>AES-256-GCM</strong> 分帧认证 · scrypt N=32768 · 路径、文件数、容量与摘要校验</span>
        </div>

        <div
          aria-labelledby="cloak-workspace-export-tab"
          className="workspaceMigrationPanel"
          hidden={mode !== "export"}
          id="cloak-workspace-export-panel"
          role="tabpanel"
          tabIndex={0}
        >
          {mode === "export" ? (
            <>
            <label className="field">
              <span>备份口令</span>
              <input
                autoComplete="new-password"
                disabled={busy}
                minLength={12}
                type="password"
                value={passphrase}
                onChange={(event) => setPassphrase(event.currentTarget.value)}
              />
            </label>
            <label className="field">
              <span>再次输入口令</span>
              <input
                autoComplete="new-password"
                disabled={busy}
                minLength={12}
                type="password"
                value={confirmation}
                onChange={(event) => setConfirmation(event.currentTarget.value)}
              />
            </label>
            {confirmation && passphrase !== confirmation ? (
              <p className="workspaceInlineHint error">两次口令不一致。</p>
            ) : (
              <p className="workspaceInlineHint">至少 12 个字符。口令不写入磁盘，也无法找回。</p>
            )}
            {exported ? (
              <div className="workspaceResult success" role="status">
                <ShieldCheck aria-hidden="true" size={17} />
                <div>
                  <strong>备份已完成</strong>
                  <span>{exported.account_count} 个账号 · {exported.file_count} 个文件 · {formatByteCount(exported.total_bytes)}</span>
                  <span className="workspacePathValue">
                    <code title={exported.path}>{exported.path}</code>
                    <CopyValueButton label="备份路径" value={exported.path} />
                  </span>
                  <small>SHA256 {exported.archive_sha256.slice(0, 16)}…</small>
                </div>
              </div>
            ) : null}
            </>
          ) : null}
        </div>
        <div
          aria-labelledby="cloak-workspace-import-tab"
          className="workspaceMigrationPanel"
          hidden={mode !== "import"}
          id="cloak-workspace-import-panel"
          role="tabpanel"
          tabIndex={0}
        >
          {mode === "import" ? (
            <>
            {!preview && !imported ? (
              <label className="field">
                <span>备份口令</span>
                <input
                  autoComplete="current-password"
                  disabled={busy}
                  minLength={12}
                  type="password"
                  value={passphrase}
                  onChange={(event) => setPassphrase(event.currentTarget.value)}
                />
              </label>
            ) : null}
            {preview && !imported ? (
              <div className="workspacePreview">
                <div className="workspacePreviewSummary">
                  <strong>发现 {preview.account_count} 个账号</strong>
                  <span>
                    {preview.file_count} 个文件 · {formatByteCount(preview.total_bytes)}
                    {preview.includes_picker_state ? " · 含 Picker 布局" : ""}
                  </span>
                </div>
                <div className="workspaceAccountMappings">
                  {preview.accounts.map((account) => (
                    <label className={account.profile_id_conflict ? "workspaceMapping identityConflict" : "workspaceMapping"} key={account.source_name}>
                      <span>
                        <strong>{account.source_name}</strong>
                        <small>
                          {account.profile_id_conflict
                            ? "相同身份已存在，不能重复导入"
                            : account.name_conflict
                              ? "名称冲突，已建议重命名"
                              : account.serial_conflict
                                ? `环境编号将调整为 #${account.target_serial}`
                                : `保留环境编号 #${account.target_serial}`}
                        </small>
                      </span>
                      <input
                        aria-label={`${account.source_name} 导入名称`}
                        disabled={busy || account.profile_id_conflict}
                        value={targetNames[account.source_name] ?? account.suggested_name}
                        onChange={(event) => setTargetNames((current) => ({
                          ...current,
                          [account.source_name]: event.currentTarget.value,
                        }))}
                      />
                    </label>
                  ))}
                </div>
              </div>
            ) : null}
            {imported ? (
              <div className="workspaceResult success" role="status">
                <ShieldCheck aria-hidden="true" size={17} />
                <div>
                  <strong>恢复已完成</strong>
                  <span>{imported.imported_accounts.length} 个账号已原子写入工作区</span>
                  {imported.remapped_serials > 0 ? (
                    <small>{imported.remapped_serials} 个环境编号因本机冲突已重新分配</small>
                  ) : null}
                </div>
              </div>
            ) : null}
            </>
          ) : null}
        </div>

        {busy ? (
          <div className="workspaceProgressBlock" role="status" aria-live="polite">
            <div aria-label={status} className="workspaceProgress" role="progressbar"><span /></div>
            <span>{status}</span>
          </div>
        ) : null}
        {notice ? <p className="workspaceNotice" role="status">{notice}</p> : null}
        {error ? <p className="modalError" role="alert">{error}</p> : null}
        <div className="modalActions">
          <button
            className="secondaryButton"
            disabled={cancelling}
            type="button"
            onClick={busy ? () => void cancelCurrentOperation() : onClose}
          >
            {busy ? (cancelling ? "正在取消…" : "取消操作") : exported || imported ? "完成" : "取消"}
          </button>
          {mode === "export" && !exported ? (
            <button className="primaryButton" disabled={!exportReady || busy} type="button" onClick={() => void runExport()}>
              {busy ? "正在导出…" : "选择位置并导出"}
            </button>
          ) : null}
          {mode === "import" && !preview && !imported ? (
            <button className="primaryButton" disabled={!passphraseValid || busy} type="button" onClick={() => void runPreview()}>
              {busy ? "正在验证…" : "选择备份并预览"}
            </button>
          ) : null}
          {mode === "import" && preview && !imported ? (
            <button
              className="primaryButton"
              disabled={busy || hasIdentityConflict || !targetNamesValid}
              type="button"
              onClick={() => void runImport()}
            >
              {busy ? "正在恢复…" : `导入 ${preview.account_count} 个账号`}
            </button>
          ) : null}
        </div>
      </section>
    </div>
  );
}

function SortableGroupPicker({
  activeValue,
  busy,
  children,
  onOrderChange,
  onSelect,
  options,
}: {
  activeValue: string;
  busy: boolean;
  children?: ReactNode;
  onOrderChange: (labels: string[]) => void;
  onSelect: (option: GroupOption) => void;
  options: GroupOption[];
}) {
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<GroupPointerDrag | null>(null);
  const dropTargetRef = useRef<GroupDropTarget | null>(null);
  const previewOrderRef = useRef<string[] | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const previewFrameRef = useRef<number | null>(null);
  const suppressClickRef = useRef(false);
  const positionsRef = useRef<Map<string, { left: number; top: number }>>(new Map());
  const [draggingLabel, setDraggingLabel] = useState("");
  const [pressedLabel, setPressedLabel] = useState("");
  const [dropTarget, setDropTarget] = useState<GroupDropTarget | null>(null);
  const [previewOrder, setPreviewOrder] = useState<string[] | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const optionsKey = options.map((option) => option.label).join("\u0000");
  const optionsByLabel = useMemo(
    () => new Map(options.map((option) => [option.label, option])),
    [options],
  );
  const displayedOptions = (previewOrder ?? options.map((option) => option.label))
    .map((label) => optionsByLabel.get(label))
    .filter((option): option is GroupOption => Boolean(option));

  function capturePositions() {
    const next = new Map<string, { left: number; top: number }>();
    pickerRef.current
      ?.querySelectorAll<HTMLElement>(".groupOption[data-group-label]")
      .forEach((option) => {
        const label = option.dataset.groupLabel ?? "";
        if (!label) return;
        const bounds = option.getBoundingClientRect();
        next.set(label, { left: bounds.left, top: bounds.top });
      });
    positionsRef.current = next;
  }

  useLayoutEffect(() => {
    const previous = positionsRef.current;
    positionsRef.current = new Map();
    if (previous.size === 0) return;
    if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    pickerRef.current
      ?.querySelectorAll<HTMLElement>(".groupOption[data-group-label]")
      .forEach((option) => {
        const label = option.dataset.groupLabel ?? "";
        if (!label || label === draggingLabel || typeof option.animate !== "function") return;
        const before = previous.get(label);
        if (!before) return;
        const after = option.getBoundingClientRect();
        const deltaX = before.left - after.left;
        const deltaY = before.top - after.top;
        if (Math.abs(deltaX) < 0.5 && Math.abs(deltaY) < 0.5) return;
        option.animate(
          [{ transform: `translate3d(${deltaX}px, ${deltaY}px, 0)` }, { transform: "translate3d(0, 0, 0)" }],
          { duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
        );
      });
  }, [draggingLabel, optionsKey, previewOrder]);

  function resolveDropTarget(clientX: number, clientY: number, sourceLabel: string): GroupDropTarget | null {
    const candidates = Array.from(
      pickerRef.current?.querySelectorAll<HTMLElement>(".groupOption[data-group-label]") ?? [],
    ).filter((option) => option.dataset.groupLabel !== sourceLabel);
    if (candidates.length === 0) return null;
    const hit = (document.elementFromPoint(clientX, clientY) as HTMLElement | null)
      ?.closest<HTMLElement>(".groupOption[data-group-label]");
    let target = hit && hit.dataset.groupLabel !== sourceLabel && pickerRef.current?.contains(hit) ? hit : null;
    if (!target) {
      let nearestDistance = Number.POSITIVE_INFINITY;
      for (const candidate of candidates) {
        const bounds = candidate.getBoundingClientRect();
        const deltaX = clientX - (bounds.left + bounds.width / 2);
        const deltaY = clientY - (bounds.top + bounds.height / 2);
        const distance = deltaX * deltaX + deltaY * deltaY;
        if (distance < nearestDistance) {
          nearestDistance = distance;
          target = candidate;
        }
      }
    }
    const label = target?.dataset.groupLabel ?? "";
    if (!target || !label) return null;
    const bounds = target.getBoundingClientRect();
    const centerY = bounds.top + bounds.height / 2;
    const verticalOffset = clientY - centerY;
    const edge = Math.abs(verticalOffset) > bounds.height * 0.35
      ? verticalOffset > 0 ? "after" : "before"
      : clientX >= bounds.left + bounds.width / 2 ? "after" : "before";
    return { label, edge };
  }

  function updateDestination(clientX: number, clientY: number, drag: GroupPointerDrag) {
    const target = resolveDropTarget(clientX, clientY, drag.label);
    const currentTarget = dropTargetRef.current;
    if (currentTarget?.label === target?.label && currentTarget?.edge === target?.edge) return;
    dropTargetRef.current = target;
    setDropTarget(target);
    if (!target) return;
    const currentOrder = previewOrderRef.current ?? drag.initialOrder;
    const nextOrder = reorderLabelList(currentOrder, drag.label, target.label, target.edge);
    if (nextOrder.every((label, index) => label === currentOrder[index])) return;
    capturePositions();
    previewOrderRef.current = nextOrder;
    setPreviewOrder(nextOrder);
  }

  function schedulePreview() {
    if (previewFrameRef.current !== null) return;
    previewFrameRef.current = window.requestAnimationFrame(() => {
      previewFrameRef.current = null;
      const drag = dragRef.current;
      if (!drag?.active) return;
      updateDestination(drag.latestX, drag.latestY, drag);
      const preview = previewRef.current;
      if (!preview) return;
      const x = Math.round(drag.latestX - drag.grabOffsetX);
      const y = Math.round(drag.latestY - drag.grabOffsetY);
      preview.style.transform = `translate3d(${x}px, ${y}px, 0) scale(1.018)`;
    });
  }

  function startPointerDrag(event: PointerEvent<HTMLElement>, option: GroupOption) {
    if (busy || event.button !== 0 || event.isPrimary === false) return;
    const optionElement = event.currentTarget.closest<HTMLButtonElement>(".groupOption[data-group-label]");
    const captureElement = pickerRef.current;
    if (!optionElement || !captureElement) return;
    const bounds = optionElement.getBoundingClientRect();
    event.preventDefault();
    event.stopPropagation();
    optionElement.focus({ preventScroll: true });
    captureElement.setPointerCapture(event.pointerId);
    dragRef.current = {
      label: option.label,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      latestX: event.clientX,
      latestY: event.clientY,
      grabOffsetX: event.clientX - bounds.left,
      grabOffsetY: event.clientY - bounds.top,
      width: bounds.width,
      height: bounds.height,
      active: false,
      initialOrder: options.map((item) => item.label),
      captureElement,
    };
    dropTargetRef.current = null;
    previewOrderRef.current = null;
    setDropTarget(null);
    setPreviewOrder(null);
    setPressedLabel(option.label);
  }

  function movePointerDrag(event: PointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.latestX = event.clientX;
    drag.latestY = event.clientY;
    if (!drag.active) {
      const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
      if (distance < groupDragActivationDistance) return;
      drag.active = true;
      setPressedLabel("");
      setDraggingLabel(drag.label);
      updateDestination(event.clientX, event.clientY, drag);
    }
    event.preventDefault();
    event.stopPropagation();
    schedulePreview();
  }

  function clearPointerDrag() {
    if (previewFrameRef.current !== null) {
      window.cancelAnimationFrame(previewFrameRef.current);
      previewFrameRef.current = null;
    }
    dropTargetRef.current = null;
    previewOrderRef.current = null;
    setPressedLabel("");
    setDraggingLabel("");
    setDropTarget(null);
    setPreviewOrder(null);
  }

  function finishPointerDrag(event: PointerEvent<HTMLElement>, cancelled: boolean) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const releaseMoved = event.clientX !== drag.latestX || event.clientY !== drag.latestY;
    if (drag.active && !cancelled && (releaseMoved || !dropTargetRef.current)) {
      drag.latestX = event.clientX;
      drag.latestY = event.clientY;
      updateDestination(event.clientX, event.clientY, drag);
    }
    const nextOrder = previewOrderRef.current ?? drag.initialOrder;
    dragRef.current = null;
    if (drag.captureElement.hasPointerCapture(event.pointerId)) {
      drag.captureElement.releasePointerCapture(event.pointerId);
    }
    if (drag.active) {
      event.preventDefault();
      event.stopPropagation();
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
      if (!cancelled && nextOrder.some((label, index) => label !== drag.initialOrder[index])) {
        onOrderChange(nextOrder);
        setAnnouncement(`${drag.label} 分组顺序已调整`);
      }
    }
    clearPointerDrag();
  }

  function cancelPointerDrag() {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag?.captureElement.hasPointerCapture(drag.pointerId)) {
      drag.captureElement.releasePointerCapture(drag.pointerId);
    }
    clearPointerDrag();
  }

  useEffect(() => {
    if (!draggingLabel) return;
    function cancelOnEscape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancelPointerDrag();
    }
    window.addEventListener("keydown", cancelOnEscape, true);
    return () => window.removeEventListener("keydown", cancelOnEscape, true);
  }, [draggingLabel]);

  useEffect(() => () => {
    if (previewFrameRef.current !== null) window.cancelAnimationFrame(previewFrameRef.current);
    const drag = dragRef.current;
    if (drag?.captureElement.hasPointerCapture(drag.pointerId)) {
      drag.captureElement.releasePointerCapture(drag.pointerId);
    }
  }, []);

  function moveFromKeyboard(event: KeyboardEvent<HTMLButtonElement>, option: GroupOption) {
    if (!event.altKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const labels = options.map((item) => item.label);
    const sourceIndex = labels.indexOf(option.label);
    const direction = event.key === "ArrowLeft" ? -1 : 1;
    const targetIndex = sourceIndex + direction;
    if (sourceIndex < 0 || targetIndex < 0 || targetIndex >= labels.length) {
      setAnnouncement(`${option.label} 分组已在${direction < 0 ? "最前" : "最后"}`);
      return;
    }
    capturePositions();
    const nextOrder = [...labels];
    nextOrder.splice(sourceIndex, 1);
    nextOrder.splice(targetIndex, 0, option.label);
    onOrderChange(nextOrder);
    setAnnouncement(`${option.label} 分组已移至第 ${targetIndex + 1} 位`);
  }

  const activeDrag = dragRef.current;
  const previewStyle: CSSProperties | null = activeDrag?.active
    ? {
        width: activeDrag.width,
        height: activeDrag.height,
        transform: `translate3d(${Math.round(activeDrag.latestX - activeDrag.grabOffsetX)}px, ${Math.round(activeDrag.latestY - activeDrag.grabOffsetY)}px, 0) scale(1.018)`,
      }
    : null;

  return (
    <div
      aria-describedby="cloak-group-order-hint"
      aria-label="可选分组"
      className={`groupPicker ${draggingLabel ? "dragging" : ""}`}
      onLostPointerCapture={(event) => finishPointerDrag(event, true)}
      onPointerCancel={(event) => finishPointerDrag(event, true)}
      onPointerMove={movePointerDrag}
      onPointerUp={(event) => finishPointerDrag(event, false)}
      ref={pickerRef}
      role="group"
    >
      <span className="groupPickerHeader">
        <span className="groupPickerLabel">分组</span>
        <small className="groupPickerHint" id="cloak-group-order-hint">
          <GripVertical aria-hidden="true" size={11} />
          拖动手柄排序
        </small>
      </span>
      {displayedOptions.map((option) => {
        const isActive = option.value === activeValue || (!option.value && !activeValue);
        const reorderEdge = dropTarget?.label === option.label ? dropTarget.edge : undefined;
        return (
          <button
            aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
            aria-pressed={isActive}
            className={`groupOption ${isActive ? "active" : ""} ${pressedLabel === option.label ? "pressed" : ""} ${draggingLabel === option.label ? "dragOrigin" : ""} ${reorderEdge ? "reorderTarget" : ""}`}
            data-drop-edge={reorderEdge}
            data-group-label={option.label}
            disabled={busy}
            key={option.label}
            title="点击选择；拖动左侧手柄排序；⌥← / ⌥→ 微调"
            type="button"
            onClick={(event) => {
              if (suppressClickRef.current) {
                suppressClickRef.current = false;
                return;
              }
              if ((event.target as HTMLElement).closest(".groupOptionDragHandle")) return;
              onSelect(option);
            }}
            onKeyDown={(event) => moveFromKeyboard(event, option)}
          >
            <span
              aria-hidden="true"
              className="groupOptionDragHandle"
              title="拖动调整分组顺序"
              onPointerDown={(event) => startPointerDrag(event, option)}
            >
              <GripVertical size={11} />
            </span>
            <Folder aria-hidden="true" size={13} />
            <span>{option.label}</span>
          </button>
        );
      })}
      {children}
      {draggingLabel && activeDrag?.active && previewStyle ? (
        <div aria-hidden="true" className="groupPickerDragPreview" ref={previewRef} style={previewStyle}>
          <span className="groupOptionDragHandle"><GripVertical size={11} /></span>
          <Folder size={13} />
          <strong>{middleTruncate(draggingLabel, 28)}</strong>
        </div>
      ) : null}
      <span aria-atomic="true" aria-live="polite" className="visuallyHidden" role="status">
        {announcement}
      </span>
    </div>
  );
}

function DateCleanupPanel({
  busy,
  accounts,
  compact = false,
  onPreview,
}: {
  busy: boolean;
  accounts: Account[];
  compact?: boolean;
  onPreview: (criteria: DateCleanupCriteria, accounts: Account[]) => void;
}) {
  const [criteria, setCriteria] = useState<DateCleanupCriteria>({
    startDate: "",
    endDate: "",
    dateField: "created_at",
    scope: "active",
    action: "trash",
  });
  const [formError, setFormError] = useState("");
  const targets = useMemo(() => dateCleanupAccounts(accounts, criteria), [accounts, criteria]);
  const validationError = dateCleanupValidation(criteria);
  const canPreview = !busy && !validationError && targets.length > 0;
  const actionLabel = dateCleanupActionLabel(criteria.action);

  function updateCriteria(next: Partial<DateCleanupCriteria>) {
    setCriteria((current) => ({ ...current, ...next }));
    setFormError("");
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const error = dateCleanupValidation(criteria);
    if (error) {
      setFormError(error);
      return;
    }
    if (targets.length === 0) {
      setFormError("当前条件没有匹配账号，请调整日期字段、范围或日期区间。");
      return;
    }
    onPreview(criteria, targets);
  }

  return (
    <section aria-label="日期清理" className={`manageSection dateCleanupSection ${compact ? "compactDateCleanup" : ""}`} id={compact ? undefined : "cloak-manage-cleanup"} role="tabpanel">
      {!compact ? <div className="manageSectionHeader">
        <div>
          <strong>按日期范围批量处理账号</strong>
          <span>日期含首尾两天；按本机时区计算。先查看命中名单，再确认清理。</span>
        </div>
      </div> : null}
      <form className="dateCleanupForm" onSubmit={submit}>
        <div className="dateCleanupGrid">
          <label className="field">
            <span>开始日期</span>
            <input
              aria-label="清理开始日期"
              disabled={busy}
              required
              type="date"
              value={criteria.startDate}
              onChange={(event) => updateCriteria({ startDate: event.currentTarget.value })}
            />
          </label>
          <label className="field">
            <span>结束日期（含当天）</span>
            <input
              aria-label="清理结束日期"
              disabled={busy}
              required
              type="date"
              value={criteria.endDate}
              onChange={(event) => updateCriteria({ endDate: event.currentTarget.value })}
            />
          </label>
        </div>
        <label className="field">
          <span>日期字段</span>
          <select
            aria-label="清理日期字段"
            disabled={busy}
            value={criteria.dateField}
            onChange={(event) => updateCriteria({ dateField: event.currentTarget.value as DateCleanupField })}
          >
            <option value="created_at">创建日期</option>
            <option value="deleted_at">移入回收站日期</option>
          </select>
        </label>
        <label className="field">
          <span>账号范围</span>
          <select
            aria-label="清理账号范围"
            disabled={busy}
            value={criteria.scope}
            onChange={(event) => updateCriteria({ scope: event.currentTarget.value as DateCleanupScope })}
          >
            <option value="active">活跃账号</option>
            <option value="trash">回收站账号</option>
            <option value="all">全部账号</option>
          </select>
        </label>
        <label className="field">
          <span>处理方式</span>
          <select
            aria-label="清理处理方式"
            disabled={busy}
            value={criteria.action}
            onChange={(event) => updateCriteria({ action: event.currentTarget.value as DateCleanupAction })}
          >
            <option value="trash">移入回收站（可恢复）</option>
            <option value="permanent">彻底删除（不可恢复）</option>
          </select>
        </label>
        <div className="dateCleanupHint" role="note">
          {criteria.action === "trash"
            ? "移入回收站只会处理当前仍活跃的账号；账号目录和登录数据会保留。"
            : "彻底删除会删除账号目录、登录数据和缓存，并清理对应授权；运行中的账号会被跳过并要求先关闭。"}
        </div>
        <div className="dateCleanupPreview" aria-live="polite" role="status">
          <div>
            <strong>{validationError ? "等待日期范围" : `将${actionLabel} ${targets.length} 个账号`}</strong>
            <span>
              {validationError
                ? "请选择开始和结束日期"
                : `${dateCleanupScopeLabel(criteria.scope)} · ${dateCleanupFieldLabel(criteria.dateField)}`}
            </span>
          </div>
          {targets.length > 0 ? (
            <ul aria-label="日期清理预览账号">
              {targets.slice(0, 4).map((account) => <li key={account.profile_id}>{account.name}</li>)}
              {targets.length > 4 ? <li>以及另外 {targets.length - 4} 个账号</li> : null}
            </ul>
          ) : null}
        </div>
        {formError ? <p className="manageInlineError" role="alert">{formError}</p> : null}
        <div className="dateCleanupActions">
          <button className={criteria.action === "permanent" ? "dangerButton" : "primaryButton"} disabled={!canPreview} type="submit">
            <CalendarClock aria-hidden="true" size={14} />
            预览并确认{actionLabel}
          </button>
        </div>
      </form>
    </section>
  );
}

function ManageMarkPresets({ busy, accounts, onSelectAccount, onDeleteTag }: {
  busy: boolean;
  accounts: Account[];
  onSelectAccount: (account: Account) => void;
  onDeleteTag: (label: string, members: Account[]) => void;
}) {
  const [presets, setPresets] = useState<string[]>(readStoredMarkPresets);
  const [newPreset, setNewPreset] = useState("");
  const [editingPreset, setEditingPreset] = useState("");
  const [editingValue, setEditingValue] = useState("");
  const [presetError, setPresetError] = useState("");
  const [expandedLabel, setExpandedLabel] = useState("");
  const accountListId = useId();
  const builtInLabels = new Set<string>(defaultMarkPresets);
  const accountsByLabel = useMemo(() => {
    const result = new Map<string, Account[]>();
    for (const account of accounts) {
      const label = account.marked ? account.mark_note?.trim() : "";
      if (!label) continue;
      const members = result.get(label) ?? [];
      members.push(account);
      result.set(label, members);
    }
    return result;
  }, [accounts]);
  const labels = [...new Set([...presets, ...accountsByLabel.keys()])];

  function persistPresets(next: string[]) {
    setPresets(next);
    writeStoredMarkPresets(next);
  }

  function addPreset() {
    const value = normalizeMarkPreset(newPreset);
    if (!value) {
      setPresetError(`请输入 1–${maxMarkLength} 个字符的标签。`);
      return;
    }
    if (presets.includes(value)) {
      setPresetError(`标签“${value}”已经存在。`);
      return;
    }
    persistPresets([...presets, value]);
    setNewPreset("");
    setPresetError("");
  }

  function beginRenamePreset(value: string) {
    setEditingPreset(value);
    setEditingValue(value);
    setPresetError("");
  }

  function renamePreset() {
    const value = normalizeMarkPreset(editingValue);
    if (!value) {
      setPresetError(`请输入 1–${maxMarkLength} 个字符的标签。`);
      return;
    }
    if (value !== editingPreset && presets.includes(value)) {
      setPresetError(`标签“${value}”已经存在。`);
      return;
    }
    persistPresets(presets.map((preset) => (preset === editingPreset ? value : preset)));
    setEditingPreset("");
    setEditingValue("");
    setPresetError("");
  }

  return (
    <section aria-label="标签管理" className="manageSection" id="cloak-manage-marks" role="tabpanel">
      <div className="manageSectionHeader">
        <div>
          <span>成员含回收站账号。可只删除标签，或彻底删除账号及标签。</span>
        </div>
      </div>
      <form
        className="manageAddRow"
        onSubmit={(event) => {
          event.preventDefault();
          addPreset();
        }}
      >
        <input
          aria-label="新标签名称"
          autoComplete="off"
          disabled={busy}
          maxLength={maxMarkLength}
          placeholder="输入常用标签"
          value={newPreset}
          onChange={(event) => {
            setNewPreset(event.currentTarget.value);
            setPresetError("");
          }}
        />
        <button className="primaryButton" disabled={busy || !newPreset.trim()} type="submit">
          <Plus aria-hidden="true" size={13} />
          新增标签
        </button>
      </form>
      {presetError ? <p className="manageInlineError" role="alert">{presetError}</p> : null}
      <div className="manageList">
        {labels.map((preset, index) => {
          const isBuiltIn = builtInLabels.has(preset);
          const isPreset = presets.includes(preset);
          const isEditing = editingPreset === preset;
          const members = accountsByLabel.get(preset) ?? [];
          const activeCount = members.filter((account) => !account.trashed).length;
          const trashedCount = members.length - activeCount;
          const expanded = expandedLabel === preset;
          const membersId = `${accountListId}-${index}`;
          return (
            <div className="manageTagGroup" data-tag-label={preset} key={preset}>
            <div className={`manageRow ${isEditing ? "editing" : ""}`}>
              <span className="manageRowIcon label" aria-hidden="true"><Tag size={14} /></span>
              {isEditing ? (
                <input
                  aria-label={`标签 ${preset} 的新名称`}
                  autoFocus
                  className="manageInlineInput"
                  disabled={busy}
                  maxLength={maxMarkLength}
                  value={editingValue}
                  onChange={(event) => {
                    setEditingValue(event.currentTarget.value);
                    setPresetError("");
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      renamePreset();
                    } else if (event.key === "Escape") {
                      event.stopPropagation();
                      setEditingPreset("");
                      setEditingValue("");
                      setPresetError("");
                    }
                  }}
                />
              ) : (
                <button
                  className="manageRowMain manageTagToggle"
                  type="button"
                  aria-label={`查看标签 ${preset} 的账号`}
                  aria-expanded={expanded}
                  aria-controls={membersId}
                  disabled={busy}
                  onClick={() => setExpandedLabel(expanded ? "" : preset)}
                >
                  <span className="manageTagTitle">
                    <strong title={preset}>{middleTruncate(preset, 34)}</strong>
                    {expanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                  </span>
                  <small>{members.length} 个账号 · 活跃 {activeCount} · 回收站 {trashedCount}</small>
                </button>
              )}
              <span className="manageRowActions">
                {isEditing ? (
                  <>
                    <button
                      aria-label={`保存标签 ${preset}`}
                      className="manageRowAction confirm"
                      disabled={busy || !editingValue.trim()}
                      title="保存"
                      type="button"
                      onClick={renamePreset}
                    >
                      <Check aria-hidden="true" size={13} />
                    </button>
                    <button
                      aria-label={`取消重命名标签 ${preset}`}
                      className="manageRowAction"
                      disabled={busy}
                      title="取消"
                      type="button"
                      onClick={() => {
                        setEditingPreset("");
                        setEditingValue("");
                        setPresetError("");
                      }}
                    >
                      <X aria-hidden="true" size={13} />
                    </button>
                  </>
                ) : (
                  <>
                    {!isBuiltIn && isPreset ? <button
                      aria-label={`重命名标签 ${preset}`}
                      className="manageRowAction"
                      disabled={busy}
                      title="重命名快捷项，不改动账号标记"
                      type="button"
                      onClick={() => beginRenamePreset(preset)}
                    ><Pencil aria-hidden="true" size={13} /></button> : null}
                    <button
                      aria-label={`删除标签 ${preset}`}
                      className="manageRowAction danger"
                      disabled={busy}
                      title={members.length ? `移除 ${members.length} 个账号上的标签，不删除账号` : "删除未使用的快捷项"}
                      type="button"
                      onClick={() => onDeleteTag(preset, members)}
                    >
                      <Trash2 aria-hidden="true" size={13} />
                    </button>
                    {members.length === 0 && isBuiltIn ? <span className="manageBuiltInBadge">默认</span> : null}
                    {members.length === 0 && !isPreset ? <span className="manageBuiltInBadge">账号标签</span> : null}
                  </>
                )}
              </span>
            </div>
            <div id={membersId} hidden={!expanded}>
              {expanded && (members.length ? (
                <ul className="manageTagAccounts" aria-label={`标签 ${preset} 的账号`}>
                  {members.map((account) => (
                    <li key={account.profile_id}>
                      <button className="manageTagAccount" type="button" aria-label={`查看账号 ${account.name}`} disabled={busy} onClick={() => onSelectAccount(account)}>
                        <span>{account.name}</span>
                        <small>{account.trashed ? "回收站" : "活跃"} · {accountGroupLabel(account)}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <p className="manageTagEmpty">尚无账号使用此标签。</p>)}
            </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function MarkPresetPicker({
  activeValue,
  activeColor,
  busy,
  onActiveColorChange,
  onApply,
}: {
  activeValue: string;
  activeColor: MarkColor;
  busy: boolean;
  onActiveColorChange: (color: MarkColor) => void;
  onApply: (value: string) => void;
}) {
  const [presets, setPresets] = useState<string[]>(readStoredMarkPresets);
  const [addingPreset, setAddingPreset] = useState(false);
  const [newPreset, setNewPreset] = useState("");
  const newPresetInputRef = useRef<HTMLInputElement | null>(null);
  const normalizedNewPreset = normalizeMarkPreset(newPreset);
  const canAddPreset = Boolean(normalizedNewPreset && !presets.includes(normalizedNewPreset));
  const builtInLabels = new Set<string>(defaultMarkPresets);

  useEffect(() => {
    if (!addingPreset) return;
    newPresetInputRef.current?.focus();
  }, [addingPreset]);

  function addPreset() {
    if (!normalizedNewPreset || presets.includes(normalizedNewPreset)) return;
    const next = [...presets, normalizedNewPreset];
    setPresets(next);
    writeStoredMarkPresets(next);
    setNewPreset("");
    setAddingPreset(false);
  }

  function removePreset(value: string) {
    const next = presets.filter((preset) => preset !== value);
    setPresets(next);
    writeStoredMarkPresets(next);
  }

  return (
    <section className="markPresetPicker" aria-label="快捷标记">
      <div className="markPresetHeader">
        <span className="markPresetLabel">快捷标记</span>
        <span className="markPresetHint">使用下方颜色，点击即保存</span>
      </div>
      <div className="markPresetList">
        {presets.map((preset) => {
          const isCustom = !builtInLabels.has(preset);
          const isActive = activeValue === preset;
          return (
            <span className={`markPresetItem ${isActive ? "active" : ""}`} key={preset}>
              <button
                aria-label={`使用快捷标记 ${preset}，采用当前${markColorLabel(activeColor)}，立即保存`}
                aria-pressed={isActive}
                className="markPresetApply"
                disabled={busy}
                type="button"
                onClick={() => onApply(preset)}
              >
                <span className="markPresetDot" aria-hidden="true" />
                <span>{preset}</span>
              </button>
              {isCustom ? (
                <button
                  aria-label={`删除快捷标记 ${preset}`}
                  className="markPresetRemove"
                  disabled={busy}
                  title="只删除快捷项，不更改账号标记"
                  type="button"
                  onClick={() => removePreset(preset)}
                >
                  <X aria-hidden="true" size={12} />
                </button>
              ) : null}
            </span>
          );
        })}
        <button
          className="markPresetAdd"
          disabled={busy}
          type="button"
          onClick={() => setAddingPreset((current) => !current)}
        >
          <Plus aria-hidden="true" size={13} />
          新增快捷项
        </button>
      </div>
      {addingPreset ? (
        <div className="markPresetEditor">
          <input
            aria-label="新的快捷标记"
            autoComplete="off"
            maxLength={maxMarkLength}
            placeholder="输入常用标记"
            ref={newPresetInputRef}
            value={newPreset}
            onChange={(event) => setNewPreset(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              addPreset();
            }}
          />
          <button className="secondaryButton" type="button" onClick={() => setAddingPreset(false)}>
            取消新增
          </button>
          <button className="primaryButton" disabled={!canAddPreset} type="button" onClick={addPreset}>
            添加
          </button>
        </div>
      ) : null}
      <div className="markCurrentColor">
        <div className="markColorEditorHeader">
          <span>当前标记颜色</span>
          <span className="markCurrentColorName" style={markColorStyle(activeColor)}>
            <span aria-hidden="true" />
            {markColorLabel(activeColor)}
          </span>
        </div>
        <MarkColorPicker
          ariaLabel="选择当前标记颜色"
          buttonLabelPrefix="使用"
          busy={busy}
          value={activeColor}
          onChange={onActiveColorChange}
        />
      </div>
    </section>
  );
}

function MarkColorPicker({
  ariaLabel,
  buttonLabelPrefix,
  busy,
  value,
  onChange,
}: {
  ariaLabel: string;
  buttonLabelPrefix: string;
  busy: boolean;
  value: MarkColor;
  onChange: (color: MarkColor) => void;
}) {
  return (
    <div className="markColorPalette" role="radiogroup" aria-label={ariaLabel}>
      {markColorValues.map((color) => {
        const isActive = color === value;
        return (
          <button
            aria-checked={isActive}
            aria-label={`${buttonLabelPrefix}${markColorLabel(color)}`}
            className={`markColorOption ${isActive ? "active" : ""}`}
            disabled={busy}
            key={color}
            role="radio"
            style={markColorStyle(color)}
            type="button"
            onClick={() => onChange(color)}
          >
            <span className="markColorOptionDot" aria-hidden="true" />
            <span>{markColorLabel(color)}</span>
            {isActive ? <Check aria-hidden="true" size={12} /> : null}
          </button>
        );
      })}
    </div>
  );
}

function dialogConfig(
  dialog: Exclude<
    DialogState,
    | { kind: "delete" }
    | { kind: "permanentDelete" }
    | { kind: "bulkDelete" }
    | { kind: "bulkPermanentDelete" }
    | { kind: "deleteGroup" }
    | { kind: "deleteTag" }
    | { kind: "permanentDeleteTag" }
    | { kind: "manage" }
    | { kind: "workspace" }
    | { kind: "stats" }
    | { kind: "dateCleanupConfirm" }
  >,
): {
  title: string;
  label: string;
  placeholder: string;
  action: string;
  description?: string;
} {
  switch (dialog.kind) {
    case "create":
      return { title: "新建账号", label: "名称（必填）", placeholder: "例如：work_01", action: "创建账号" };
    case "createGroup":
      return {
        title: "新建分组",
        label: "分组名称",
        placeholder: "例如：client-a",
        action: "创建分组",
        description: "新分组会追加到当前分组顺序末尾，之后可直接拖动调整位置。",
      };
    case "rename": {
      const accountName = accountDisplayName(dialog.account);
      return { title: `重命名「${middleTruncate(accountName, 28)}」`, label: "新名称", placeholder: accountName, action: "保存" };
    }
    case "renameGroup": {
      const groupLabel = middleTruncate(dialog.groupLabel, 28);
      return {
        title: `重命名分组「${groupLabel}」`,
        label: "新分组名称",
        placeholder: dialog.groupLabel,
        action: "保存名称",
        description: dialog.count > 0
          ? `会同步更新该分组下 ${dialog.count} 个账号，分组顺序保持不变。`
          : "空分组会原位改名，分组顺序保持不变。",
      };
    }
    case "proxy": {
      const accountName = middleTruncate(dialog.account.name, 28);
      return {
        title: `代理「${accountName}」`,
        label: "代理地址",
        placeholder: "socks5://user:pass@host:1080",
        action: dialog.account.has_proxy ? "保存 / 清除" : "保存",
        description: dialog.account.has_proxy
          ? "现有代理已配置但不会回显。输入完整新地址可替换；留空并保存会清除当前代理。"
          : "支持 socks5://、http:// 和 https://。包含凭据时不会在账号详情中回显。",
      };
    }
    case "region": {
      const accountName = middleTruncate(dialog.account.name, 28);
      return { title: `区域「${accountName}」`, label: "区域代码", placeholder: "US / JP / Tokyo", action: dialog.account.region ? "保存 / 清除" : "保存" };
    }
    case "group": {
      const accountName = middleTruncate(dialog.account.name, 28);
      return { title: `分组「${accountName}」`, label: "分组名称", placeholder: "codex / antigravity / claude", action: dialog.account.group ? "保存 / 清除" : "保存" };
    }
    case "bulkGroup":
      return {
        title: `移动 ${dialog.accounts.length} 个账号`,
        label: "目标分组",
        placeholder: "codex / antigravity / claude",
        action: "移动账号",
        description: "选择已有分组，或输入新分组名称；留空会移到“未分组”。",
      };
    case "note": {
      const accountName = middleTruncate(dialog.account.name, 28);
      return {
        title: `${dialog.account.note ? "编辑" : "写"}备注「${accountName}」`,
        label: "备注内容",
        placeholder: "记录用途、登录状态、客户偏好或下次要处理的事项…",
        action: !dialog.value.trim() && dialog.account.note ? "清除备注" : "保存备注",
        description: "支持多行，最多 1000 个字符；备注只保存在这个账号的本地目录中。",
      };
    }
    case "mark": {
      const accountName = middleTruncate(dialog.account.name, 28);
      return {
        title: `标记「${accountName}」`,
        label: "标记内容（可选，最多 24 个字符）",
        placeholder: "例如：待处理 / 备用 / 已验证",
        action: "保存标记",
        description: "可选择标记颜色；不输入文字时只显示圆点，输入后会显示彩色标记。",
      };
    }
    case "bulkMark":
      return {
        title: `标记 ${dialog.accounts.length} 个账号`,
        label: "标记内容（可选，最多 24 个字符）",
        placeholder: "例如：待处理 / 备用 / 已验证",
        action: "应用到所选账号",
        description: "同一颜色和文字会应用到所有已选账号；失败时会回滚本轮已完成的账号。",
      };
  }
}

function dialogFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((element) => element.getClientRects().length > 0 && element.getAttribute("aria-hidden") !== "true");
}

function IconButton({
  label,
  children,
  onClick,
  disabled,
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button className="iconButton" type="button" title={label} aria-label={label} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

function BulkActionCard({ icon, label, description, disabled, danger, primary, onClick }: {
  icon: ReactNode; label: string; description: string; disabled?: boolean; danger?: boolean; primary?: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return <button className={`bulkActionButton ${danger ? "danger" : primary ? "primary" : ""}`} type="button" aria-label={label} disabled={disabled} onClick={onClick}>
    <span className="bulkActionIcon" aria-hidden="true">{icon}</span><span className="bulkActionText"><strong>{label}</strong><span className="bulkActionDescription" aria-hidden="true">{description}</span></span><ChevronRight size={16} aria-hidden="true" />
  </button>;
}

function ActionButton({
  icon,
  label,
  onClick,
  danger,
  disabled,
}: {
  icon: ReactNode;
  label: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      className={`actionButton ${danger ? "dangerText" : ""}`}
      type="button"
      disabled={disabled}
      onClick={onClick}
    >
      {icon}
      {label}
    </button>
  );
}

function InspectorGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="inspectorGroup">
      <h2>{title}</h2>
      <div>{children}</div>
    </div>
  );
}

function InfoRow({
  icon,
  label,
  value,
  mono,
  multiline,
  copyable,
}: {
  icon?: ReactNode;
  label: string;
  value: string;
  mono?: boolean;
  multiline?: boolean;
  copyable?: boolean;
}) {
  return (
    <div className="infoRow">
      <span className="infoLabel">
        {icon}
        {label}
      </span>
      {copyable ? (
        <span className="infoValueControl">
          <span className={`infoValue ${mono ? "mono" : ""} ${multiline ? "multiline" : ""}`} title={value}>
            {value}
          </span>
          <CopyValueButton label={label} value={value} />
        </span>
      ) : (
        <span className={`infoValue ${mono ? "mono" : ""} ${multiline ? "multiline" : ""}`} title={value}>
          {value}
        </span>
      )}
    </div>
  );
}

function CopyValueButton({ label, value }: { label: string; value: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  async function copyValue() {
    try {
      await copyTextToClipboard(value);
      setState("copied");
    } catch {
      setState("failed");
    }
  }

  const status = state === "copied" ? `已复制${label}` : state === "failed" ? `${label}复制失败` : "";
  return (
    <>
      <button
        aria-label={state === "copied" ? `已复制${label}` : `复制${label}`}
        className={`valueCopyButton ${state}`}
        title={state === "copied" ? "已复制" : state === "failed" ? "复制失败，请重试" : `复制${label}`}
        type="button"
        onClick={() => void copyValue()}
      >
        {state === "copied" ? <Check aria-hidden="true" size={13} /> : <Copy aria-hidden="true" size={13} />}
      </button>
      {status ? <span aria-live="polite" className="visuallyHidden" role="status">{status}</span> : null}
    </>
  );
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (shouldUseMockTauri()) {
    return mockInvoke<T>(command, args);
  }
  return invoke<T>(command, args);
}

type AccountGroup = {
  label: string;
  accounts: Account[];
};

function compareAccountsByCreatedAt(left: Account, right: Account) {
  if (left.created_at !== right.created_at) return left.created_at < right.created_at ? 1 : -1;
  return left.name.localeCompare(right.name);
}

function compareAccountsByDeletedAt(left: Account, right: Account) {
  const leftDeletedAt = left.deleted_at ?? 0;
  const rightDeletedAt = right.deleted_at ?? 0;
  if (leftDeletedAt !== rightDeletedAt) return leftDeletedAt < rightDeletedAt ? 1 : -1;
  return compareAccountsByCreatedAt(left, right);
}

function localDateBoundaryMicros(value: string, endExclusive = false): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (
    date.getFullYear() !== year
    || date.getMonth() !== month - 1
    || date.getDate() !== day
  ) return null;
  if (endExclusive) date.setDate(date.getDate() + 1);
  return date.getTime() * 1000;
}

function dateCleanupAccounts(accounts: Account[], criteria: DateCleanupCriteria): Account[] {
  const start = localDateBoundaryMicros(criteria.startDate);
  const end = localDateBoundaryMicros(criteria.endDate, true);
  if (start === null || end === null || start >= end) return [];
  return accounts.filter((account) => {
    if (criteria.scope === "active" && account.trashed) return false;
    if (criteria.scope === "trash" && !account.trashed) return false;
    // Moving an already trashed account to the trash would rewrite its
    // deletion timestamp, so soft cleanup only considers active accounts.
    if (criteria.action === "trash" && account.trashed) return false;
    const timestamp = criteria.dateField === "created_at" ? account.created_at : account.deleted_at;
    return timestamp !== null && timestamp >= start && timestamp < end;
  });
}

function sameDateCleanupTargets(left: Account[], right: Account[]): boolean {
  if (left.length !== right.length) return false;
  const rightById = new Map(right.map((account) => [account.profile_id, account]));
  return left.every((account) => {
    const current = rightById.get(account.profile_id);
    return Boolean(
      current
      && current.name === account.name
      && current.profile_path === account.profile_path
      && current.trashed === account.trashed
      && current.created_at === account.created_at
      && current.deleted_at === account.deleted_at,
    );
  });
}

function dateCleanupFieldLabel(field: DateCleanupField): string {
  return field === "created_at" ? "创建日期" : "移入回收站日期";
}

function dateCleanupScopeLabel(scope: DateCleanupScope): string {
  if (scope === "active") return "活跃账号";
  if (scope === "trash") return "回收站账号";
  return "全部账号";
}

function dateCleanupActionLabel(action: DateCleanupAction): string {
  return action === "trash" ? "移入回收站" : "彻底删除";
}

function normalizeAccountSearch(value: string) {
  return value.normalize("NFKC").trim().toLocaleLowerCase();
}

function accountSearchValues(account: Account, scope: AccountSearchScope): string[] {
  const group = accountGroupLabel(account);
  const authorizedName = account.authorized_name ?? "";
  const tags = [
    account.mark_note ?? "",
    account.marked ? "已标记" : "",
    account.marked && account.mark_color ? markColorLabel(account.mark_color) : "",
  ];
  switch (scope) {
    case "account":
      return [account.name, authorizedName];
    case "group":
      return [group];
    case "tag":
      return tags;
    case "note":
      return [account.note ?? ""];
    case "all":
    default:
      return [account.name, authorizedName, group, ...tags, account.note ?? ""];
  }
}

function accountSearchRank(account: Account, normalizedSearch: string, scope: AccountSearchScope): number | null {
  const name = normalizeAccountSearch(accountDisplayName(account));
  const values = accountSearchValues(account, scope).map(normalizeAccountSearch);
  if ((scope === "all" || scope === "account") && name === normalizedSearch) return 0;
  if (values.some((value) => value === normalizedSearch)) return scope === "account" ? 0 : 1;
  if ((scope === "all" || scope === "account") && name.startsWith(normalizedSearch)) return 2;
  if (values.some((value) => value.startsWith(normalizedSearch))) return 3;
  if ((scope === "all" || scope === "account") && name.includes(normalizedSearch)) return 4;
  if (values.some((value) => value.includes(normalizedSearch))) return 5;
  return null;
}

function dateCleanupValidation(criteria: DateCleanupCriteria): string {
  const start = localDateBoundaryMicros(criteria.startDate);
  const end = localDateBoundaryMicros(criteria.endDate, true);
  if (start === null || end === null) return "请选择有效的开始日期和结束日期。";
  if (start >= end) return "结束日期不能早于开始日期。";
  return "";
}

function searchAccounts(accounts: Account[], normalizedSearch: string, scope: AccountSearchScope = "all"): Account[] {
  return accounts
    .map((account, index) => ({ account, index, rank: accountSearchRank(account, normalizedSearch, scope) }))
    .filter((result): result is { account: Account; index: number; rank: number } => result.rank !== null)
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map((result) => result.account);
}

function orderAccounts(accounts: Account[], accountOrder: string[]): Account[] {
  const accountsByName = new Map(accounts.map((account) => [account.name, account]));
  return orderedAccountNames(accounts, accountOrder)
    .map((name) => accountsByName.get(name))
    .filter((account): account is Account => Boolean(account));
}

function orderAccountsForView(accounts: Account[], accountOrder: string[], view: AccountView): Account[] {
  return view === "trash"
    ? [...accounts].sort(compareAccountsByDeletedAt)
    : orderAccounts(accounts, accountOrder);
}

/// Order to persist. Unlike orderedAccountNames this keeps entries it does not
/// recognise: callers only ever hold one view's accounts, so dropping unknown
/// names would erase the saved position of every account in the other view —
/// reordering once in the active list wiped the trash's order, and creating an
/// account while viewing the trash wiped the active list's.
function mergedAccountOrder(currentOrder: string[], accounts: Account[]): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const name of currentOrder) {
    if (seen.has(name)) continue;
    seen.add(name);
    ordered.push(name);
  }
  for (const account of accounts) {
    if (seen.has(account.name)) continue;
    seen.add(account.name);
    ordered.push(account.name);
  }
  return ordered;
}

/// Order to render: restricted to the accounts actually on screen.
function orderedAccountNames(accounts: Account[], accountOrder: string[]): string[] {
  const known = new Set(accounts.map((account) => account.name));
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const name of accountOrder) {
    if (!known.has(name) || seen.has(name)) continue;
    seen.add(name);
    ordered.push(name);
  }
  for (const account of accounts) {
    if (seen.has(account.name)) continue;
    seen.add(account.name);
    ordered.push(account.name);
  }
  return ordered;
}

function reorderAccountNames(
  currentOrder: string[],
  accounts: Account[],
  source: string,
  target: string,
  edge: AccountDropTarget["edge"],
): string[] {
  if (!source || source === target) return currentOrder;
  const names = mergedAccountOrder(currentOrder, accounts).filter((name) => name !== source);
  const targetIndex = names.indexOf(target);
  if (targetIndex < 0) return currentOrder;
  names.splice(targetIndex + (edge === "after" ? 1 : 0), 0, source);
  return names;
}

function groupAccounts(accounts: Account[]): AccountGroup[] {
  const groups: AccountGroup[] = [];
  const indexes = new Map<string, number>();
  for (const account of accounts) {
    const label = accountGroupLabel(account);
    const existing = indexes.get(label);
    if (existing === undefined) {
      indexes.set(label, groups.length);
      groups.push({ label, accounts: [account] });
    } else {
      groups[existing].accounts.push(account);
    }
  }
  return groups;
}

function buildGroupOptions(accounts: Account[], groupOrder: string[], hiddenGroups: string[]): GroupOption[] {
  const labels = [ungroupedLabel];
  const seen = new Set<string>(labels);
  const hidden = new Set(hiddenGroups);
  for (const account of accounts) {
    const label = account.group?.trim();
    if (!label || seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  for (const rawLabel of groupOrder) {
    const label = rawLabel.trim();
    if (!label || label === allGroupsLabel || label === allGroupsValue || seen.has(label) || hidden.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  for (const label of commonGroups) {
    if (seen.has(label) || hidden.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  return orderGroupLabels(labels, groupOrder).map((label) => ({
    label,
    value: label === ungroupedLabel ? "" : label,
  }));
}

function orderAccountGroups(groups: AccountGroup[], groupOrder: string[]): AccountGroup[] {
  const labels = orderGroupLabels(
    groups.map((group) => group.label),
    groupOrder,
  );
  const groupsByLabel = new Map(groups.map((group) => [group.label, group]));
  return labels.map((label) => groupsByLabel.get(label)).filter((group): group is AccountGroup => Boolean(group));
}

function buildGroupFilters(accounts: Account[], groupOrder: string[], hiddenGroups: string[]): GroupFilter[] {
  const groups = groupAccounts(accounts);
  const counts = new Map(groups.map((group) => [group.label, group.accounts.length]));
  const hidden = new Set(hiddenGroups);
  for (const rawLabel of groupOrder) {
    const label = rawLabel.trim();
    if (!label || label === allGroupsLabel || label === allGroupsValue || hidden.has(label)) continue;
    if (!counts.has(label)) counts.set(label, 0);
  }
  for (const label of commonGroups) {
    if (!counts.has(label) && !hidden.has(label)) counts.set(label, 0);
  }
  const labels = orderGroupLabels([...counts.keys()], groupOrder);
  const filters: GroupFilter[] = [{ label: allGroupsLabel, value: allGroupsValue, count: accounts.length }];
  for (const label of labels) {
    filters.push({ label, value: label, count: counts.get(label) ?? 0 });
  }
  return filters;
}

function buildManagedGroups(
  activeAccounts: Account[],
  trashedAccounts: Account[],
  groupOrder: string[],
  hiddenGroups: string[],
): ManagedGroup[] {
  const activeLabels = buildGroupFilters(activeAccounts, groupOrder, hiddenGroups)
    .filter((group) => group.value !== allGroupsValue && group.label !== ungroupedLabel)
    .map((group) => group.label);
  const allGroups = buildGroupFilters([...activeAccounts, ...trashedAccounts], groupOrder, hiddenGroups)
    .filter((group) => group.value !== allGroupsValue && group.label !== ungroupedLabel);
  const counts = new Map(allGroups.map((group) => [group.label, group.count]));
  const labels = orderGroupLabels(
    allGroups.map((group) => group.label),
    [...groupOrder, ...activeLabels],
  );
  return labels.map((label) => ({ label, count: counts.get(label) ?? 0 }));
}

function orderGroupLabels(labels: string[], groupOrder: string[]): string[] {
  const known = new Set(labels);
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const label of groupOrder) {
    if (!known.has(label) || seen.has(label)) continue;
    seen.add(label);
    ordered.push(label);
  }
  const remaining = labels.filter((label) => !seen.has(label));
  return [...ordered, ...remaining];
}

function appendNewGroup(currentOrder: string[], filters: GroupFilter[], label: string): string[] {
  const existingLabels = filters
    .filter((group) => group.value !== allGroupsValue)
    .map((group) => group.label);
  if (existingLabels.includes(label)) return currentOrder;
  return [...orderGroupLabels(existingLabels, currentOrder), label];
}

function renameGroupInOrder(
  currentOrder: string[],
  labels: string[],
  source: string,
  target: string,
): string[] {
  const seen = new Set<string>();
  const renamed: string[] = [];
  for (const label of orderGroupLabels(labels, currentOrder)) {
    const nextLabel = label === source ? target : label;
    if (seen.has(nextLabel)) continue;
    seen.add(nextLabel);
    renamed.push(nextLabel);
  }
  return renamed;
}

function reorderGroupLabels(
  currentOrder: string[],
  filters: GroupFilter[],
  source: string,
  target: string,
  edge: GroupDropTarget["edge"],
): string[] {
  if (!source || source === target || target === allGroupsLabel) return currentOrder;
  const effectiveOrder = orderGroupLabels(
    filters.filter((group) => group.value !== allGroupsValue).map((group) => group.label),
    currentOrder,
  );
  const labels = effectiveOrder.filter((label) => label !== source);
  const targetIndex = labels.indexOf(target);
  labels.splice(targetIndex >= 0 ? targetIndex + (edge === "after" ? 1 : 0) : labels.length, 0, source);
  if (labels.every((label, index) => label === effectiveOrder[index])) return currentOrder;
  return labels;
}

function reorderLabelList(
  labels: string[],
  source: string,
  target: string,
  edge: GroupDropTarget["edge"],
): string[] {
  if (!source || source === target) return labels;
  const next = labels.filter((label) => label !== source);
  const targetIndex = next.indexOf(target);
  if (targetIndex < 0) return labels;
  next.splice(targetIndex + (edge === "after" ? 1 : 0), 0, source);
  return next;
}

function toggleStringInArray(values: string[], value: string): string[] {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

function renameStringInArray(values: string[], source: string, target: string): string[] {
  const seen = new Set<string>();
  const renamed: string[] = [];
  for (const value of values) {
    const nextValue = value === source ? target : value;
    if (seen.has(nextValue)) continue;
    seen.add(nextValue);
    renamed.push(nextValue);
  }
  return renamed;
}

function groupNameError(value: string): string {
  if (!value) return "请输入分组名称。";
  if (value.length > maxGroupLength) return `分组名称不能超过 ${maxGroupLength} 个字符。`;
  if (/[\u0000-\u001f\u007f]/.test(value)) return "分组名称不能包含换行或控制字符。";
  if ([allGroupsLabel, allGroupsValue, ungroupedLabel].includes(value)) {
    return `“${value}”是系统保留名称，请换一个分组名称。`;
  }
  return "";
}

function readStoredStringArray(key: string): string[] {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  } catch {
    return [];
  }
}

function writeStoredStringArray(key: string, values: string[]) {
  try {
    window.localStorage.setItem(key, JSON.stringify(values));
  } catch {
    // Ignore storage failures; grouping still works for the current session.
  }
}

function normalizeMarkPreset(value: string): string | null {
  const normalized = value.trim();
  if (!normalized || normalized.length > maxMarkLength || /[\r\n]/.test(normalized)) return null;
  return normalized;
}

function readStoredMarkPresets(): string[] {
  const hidden = new Set(readStoredStringArray(hiddenMarkPresetsStorageKey));
  const defaults = defaultMarkPresets.filter((label) => !hidden.has(label));
  try {
    const raw = window.localStorage.getItem(markPresetsStorageKey);
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? normalizeMarkPresets(parsed, defaults) : defaults;
    }

    const colorAwareRaw = window.localStorage.getItem(colorAwareMarkPresetsStorageKey);
    if (colorAwareRaw !== null) {
      const parsed: unknown = JSON.parse(colorAwareRaw);
      return Array.isArray(parsed) ? normalizeMarkPresets(parsed, defaults) : defaults;
    }
  } catch {
    return defaults;
  }

  return normalizeMarkPresets(readStoredStringArray(legacyMarkPresetsStorageKey), defaults);
}

function writeStoredMarkPresets(values: string[]): boolean {
  const safeValues = normalizeMarkPresets(values, []);
  const builtInLabels = new Set<string>(defaultMarkPresets);
  let previousPresets: string | null | undefined;
  let previousHidden: string | null | undefined;
  try {
    previousPresets = window.localStorage.getItem(markPresetsStorageKey);
    previousHidden = window.localStorage.getItem(hiddenMarkPresetsStorageKey);
    window.localStorage.setItem(hiddenMarkPresetsStorageKey, JSON.stringify(defaultMarkPresets.filter((label) => !safeValues.includes(label))));
    window.localStorage.setItem(markPresetsStorageKey, JSON.stringify(safeValues.filter((value) => !builtInLabels.has(value))));
    return true;
  } catch {
    // Preserve both previous keys if only the second write fails.
    try {
      for (const [key, previous] of [[markPresetsStorageKey, previousPresets], [hiddenMarkPresetsStorageKey, previousHidden]] as const) {
        if (previous === null) window.localStorage.removeItem(key);
        else if (previous !== undefined) window.localStorage.setItem(key, previous);
      }
    } catch {
      // The caller reports the persistence failure; no account is deleted.
    }
    return false;
  }
}

function normalizeMarkPresets(values: unknown[], defaults: readonly string[]): string[] {
  const result = [...defaults];
  const seen = new Set<string>(result);
  for (const value of values) {
    const rawLabel = typeof value === "string"
      ? value
      : value && typeof value === "object"
        ? (value as { label?: unknown }).label
        : null;
    if (typeof rawLabel !== "string") continue;
    const label = normalizeMarkPreset(rawLabel);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    result.push(label);
  }
  return result;
}

function readStoredNumber(key: string, fallback: number) {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeStoredNumber(key: string, value: number) {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    // Ignore storage failures; resizing still works for the current session.
  }
}

function mergeUniqueStrings(current: readonly string[], incoming: readonly string[]): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const value of [...current, ...incoming]) {
    const normalized = value.trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    merged.push(normalized);
  }
  return merged;
}

function clampNumber(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function accountContextMenuHeight(marked: boolean, trashed: boolean) {
  return Math.min(accountContextMenuMaxHeight, 218 + (marked ? 30 : 0) + (trashed ? 9 : 0));
}

function placeContextMenu(x: number, y: number, width: number, height: number) {
  const maxX = Math.max(contextMenuViewportPadding, window.innerWidth - width - contextMenuViewportPadding);
  const maxY = Math.max(contextMenuViewportPadding, window.innerHeight - height - contextMenuViewportPadding);
  return {
    x: clampNumber(x, contextMenuViewportPadding, maxX),
    y: clampNumber(y, contextMenuViewportPadding, maxY),
  };
}

function accountGroupLabel(account: Account) {
  return account.group?.trim() || ungroupedLabel;
}

function sameTagMembers(confirmed: Account[], current: Account[]): boolean {
  const confirmedById = new Map(confirmed.map(account => [account.profile_id, account]));
  return current.length === confirmedById.size && current.every(account => {
    const previous = confirmedById.get(account.profile_id);
    return previous && previous.name === account.name && previous.profile_path === account.profile_path
      && previous.trashed === account.trashed;
  });
}

function shouldUseMockTauri() {
  return import.meta.env.DEV && !("__TAURI_INTERNALS__" in window);
}

type StartupErrorChannel = Pick<Channel<string>, "onmessage">;

function createStartupErrorChannel(onmessage: (message: string) => void): StartupErrorChannel | undefined {
  if (shouldUseMockTauri()) return { onmessage };
  return new Channel<string>(onmessage);
}

async function mockInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  mockCommandCounts.set(command, (mockCommandCounts.get(command) ?? 0) + 1);
  const requestedName = String(args?.name ?? "");
  if (command === "cancel_launch") {
    if (requestedName) mockCancelledLaunches.add(requestedName);
    return true as T;
  }
  if (command === "cancel_workspace_operation") {
    mockWorkspaceCancellation = true;
    return true as T;
  }
  await new Promise((resolve) => window.setTimeout(resolve, 80));
  if (
    mockWorkspaceCancellation
    && ["export_workspace", "preview_workspace_import", "import_workspace"].includes(command)
  ) {
    mockWorkspaceCancellation = false;
    throw new Error("workspace operation cancelled");
  }
  const failureKey = `${command}:${requestedName}`;
  const accountFailures = mockCommandFailuresByAccount.get(failureKey) ?? 0;
  if (accountFailures > 0) {
    mockCommandFailuresByAccount.set(failureKey, accountFailures - 1);
    throw new Error(`mock ${command} failed for ${requestedName}`);
  }
  const failures = mockCommandFailures.get(command) ?? 0;
  if (failures > 0) {
    mockCommandFailures.set(command, failures - 1);
    throw new Error(`mock ${command} failed`);
  }
  if (command === "browser_process_status") return { browser_count: mockRunningAccounts.size, helper_count: 0 } as T;
  if (command === "close_browsers_without_windows") {
    const closed = mockWindowlessCleanupClosed;
    if (closed > 0) {
      mockWindowlessCleanupClosed = 0;
      mockRunningAccounts.clear();
    }
    return { closed, force_killed: 0, remaining: 0, seats: closed > 0 ? mockCloseSeats : null } as T;
  }
  if (command === "account_is_running") return mockRunningAccounts.has(requestedName) as T;
  if (command === "license_session_status") return mockCloseSeats as T;
  if (command === "force_close_all_browsers") {
    const closed = mockRunningAccounts.size;
    mockRunningAccounts.clear();
    return { closed, force_killed: 0, remaining: 0, seats: mockCloseSeats } as T;
  }
  const accounts = mockAccounts();
  if (command === "run_challenge_audit") {
    const cancelled = mockChallengeAuditCancelled;
    mockChallengeAuditCancelled = false;
    return {
      passed: !cancelled,
      cancelled,
      duration_ms: 2480,
      browser_sha256: "0".repeat(64),
      error: cancelled ? "审计浏览器已关闭，检查已结束" : null,
      results: [
        {
          name: "version-consistency",
          passed: true,
          details: { issues: [], challenge: { detected: false, blocked: false, kind: null } },
        },
        {
          name: "cloudflare-turnstile-test",
          passed: !cancelled,
          details: {
            apiLoaded: true,
            widgetCompleted: !cancelled,
            serverValidation: { success: !cancelled },
            challenge: { detected: true, blocked: false, kind: "turnstile-widget" },
          },
        },
      ],
    } as T;
  }
  if (command === "choose_workspace_export_path") {
    return "/tmp/notrace-example/Desktop/NoTrace-Workspace.ntrace" as T;
  }
  if (command === "export_workspace") {
    return {
      path: String(args?.path ?? "/tmp/notrace-example/Desktop/NoTrace-Workspace.ntrace"),
      account_count: 2,
      file_count: 128,
      total_bytes: 24_000_000,
      archive_sha256: "a".repeat(64),
      manifest_sha256: "b".repeat(64),
    } as T;
  }
  if (command === "choose_workspace_import_path") {
    return "/tmp/notrace-example/Desktop/NoTrace-Workspace.ntrace" as T;
  }
  if (command === "preview_workspace_import") {
    return {
      created_at: 1_700_000_000,
      account_count: 2,
      file_count: 128,
      total_bytes: 24_000_000,
      manifest_sha256: "b".repeat(64),
      includes_picker_state: true,
      accounts: [
        {
          source_name: "alpha",
          suggested_name: "alpha-imported",
          name_conflict: true,
          profile_id: "ntp_alpha",
          profile_id_conflict: false,
          source_serial: 1,
          target_serial: 6,
          serial_conflict: true,
        },
        {
          source_name: "beta",
          suggested_name: "beta",
          name_conflict: false,
          profile_id: "ntp_beta",
          profile_id_conflict: false,
          source_serial: 7,
          target_serial: 7,
          serial_conflict: false,
        },
      ],
    } as T;
  }
  if (command === "import_workspace") {
    return {
      imported_accounts: ["alpha-imported", "beta"],
      total_bytes: 24_000_000,
      remapped_serials: 1,
      picker_state: {
        schema_version: 1,
        group_order: ["restored-group"],
        account_order: ["alpha-imported", "beta"],
        collapsed_groups: [],
        hidden_groups: [],
        sidebar_width: 340,
        mark_presets: ["迁移标签"],
      },
    } as T;
  }
  if (command === "active_account_auth") return null as T;
  if (command === "broker_overview") return {
    configured: true, connected: true, endpoint: "http://127.0.0.1:18555", message: null, unmatched: [],
    accounts: accounts.map(account => ({ name: account.name, authorized_name: account.authorized_name ?? null, profile_id: account.profile_id, trashed: account.trashed,
      local: { account: account.name, state: "missing", email: null, plan_type: null, expires_at: null,
        last_refresh_at: null, auto_refresh: false, next_retry_at: null, authority: "no_trace", message: null },
      remote: mockBrokerAccounts.get(account.name) ?? null,
    })),
  } as T;
  if (command === "broker_push_account") {
    const account = accounts.find(account => account.name === requestedName)!;
    const seconds = Math.floor(Date.now() / 1000);
    const metadata: BrokerMetadata = { key: account.profile_id, email: requestedName, account_id: account.profile_id,
      plan_type: "plus", expires_at: seconds + 864000, last_refresh_at: seconds, generation: 1,
      refresh_count: 0, automatic_refresh_count: 0, next_refresh_at: seconds + 734400, next_retry_at: null,
      error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    mockBrokerAccounts.set(requestedName, metadata);
    return metadata as T;
  }
  if (command === "login_account_auth") {
    const account = accounts.find(account => account.name === requestedName) ?? accounts[0];
    const email = account.name;
    const changed = Boolean(account.authorized_name && account.authorized_name !== email);
    if (changed) mockAuthorizedNames.delete(account.name);
    return {
      account: account.name, state: "connected", email, plan_type: "plus", authority: "no_trace",
      authorization_name_update: changed ? { kind: "updated", profile_id: account.profile_id, authorized_name: null } : undefined,
    } as T;
  }
  if (command === "broker_reset_identity") {
    const account = accounts.find(account => account.name === requestedName) ?? accounts[0];
    const previous = mockBrokerAccounts.get(account.name);
    mockBrokerAccounts.delete(account.name);
    return {
      key: account.profile_id,
      old_email: previous?.email ?? account.name,
      archived: Boolean(previous),
      cpa_archived_files: 0,
    } as T;
  }
  if (command === "broker_quota_snapshot") {
    return {
      account_id: requestedName,
      email: requestedName,
      fetched_at: Math.floor(Date.now() / 1000),
      generation: mockBrokerAccounts.get(requestedName)?.generation ?? 1,
      windows: [
        { name: "5 小时", used_percent: 25, remaining_percent: 75, reset_at: Math.floor(Date.now() / 1000) + 3600, window_minutes: 300 },
        { name: "周", used_percent: 50, remaining_percent: 50, reset_at: Math.floor(Date.now() / 1000) + 86400, window_minutes: 10080 },
      ],
      reset_count: null,
      reset_count_available: false,
    } as T;
  }
  if (command === "list_accounts") return accounts.filter((account) => !account.archived && !account.trashed) as T;
  if (command === "list_trashed_accounts") return accounts.filter((account) => account.trashed || account.archived) as T;
  if (command === "launch_dry_run" || command === "launch_preflight") {
    const name = String(args?.name ?? accounts[0].name);
    const account = accounts.find((item) => item.name === name) ?? accounts[0];
    return mockLaunchPlan(account, command === "launch_preflight") as T;
  }
  if (command === "launch_account" || command === "launch_web_store") {
    const name = String(args?.name ?? accounts[0].name);
    const startupErrorChannel = args?.startupError as StartupErrorChannel | undefined;
    if (startupErrorChannel) {
      const callbacks = mockStartupErrorCallbacks.get(name) ?? [];
      callbacks.push((message) => startupErrorChannel.onmessage(message));
      mockStartupErrorCallbacks.set(name, callbacks);
    }
    if (mockCancelledLaunches.delete(name)) {
      throw new Error("launch cancelled");
    }
    const account = accounts.find((item) => item.name === name) ?? accounts[0];
    const plan = mockLaunchPlan(account, true);
    mockRunningAccounts.add(account.name);
    return {
      account: account.name,
      profile_path: account.profile_path,
      browser_binary: plan.browser_binary,
      url: command === "launch_web_store" ? "https://chromewebstore.google.com/" : "https://chatgpt.com/",
      pid: 54321,
      launched_at: Date.now() * 1000,
      diagnostics: {
        engine_major: plan.engine_major,
        engine_version: plan.engine_version,
        proxy_mode: plan.proxy.mode,
        proxy_display: plan.proxy.display,
        exit_ip: plan.geo.exit_ip,
        country: plan.geo.country,
        timezone: plan.geo.timezone,
        asn: plan.geo.asn,
        geo_consensus: plan.geo.consensus,
        identity: plan.identity,
        geo_cache_hit: plan.geo_cache_hit,
        preflight_ms: 420,
        launch_ms: 180,
        runtime: plan.runtime,
        capabilities: ["isolated-profile-storage", "stable-seed-fingerprint", "challenge-signal-reporting"],
      },
    } as T;
  }
  if (command === "create_account") {
    const createdName = String(args?.name ?? "new");
    const createdId = `ntp_${createdName.replace(/[^a-zA-Z0-9_-]+/g, "_")}`;
    const created = {
      ...accounts[0],
      name: createdName,
      profile_id: createdId,
      profile_path: `/tmp/notrace-example/Library/Application Support/NoTrace Browser/Accounts/${createdName}`,
      serial: Math.max(...accounts.map(account => account.serial), 0) + 1,
      created_at: Date.now() * 1000,
      archived: false,
      trashed: false,
      seed: "68122",
      group: (args?.group as string | null | undefined) ?? null,
      marked: false,
      mark_note: null,
      mark_color: null,
      note: null,
    } as Account;
    mockCreatedAccounts.set(created.name, created);
    return created as T;
  }
  if (command === "rename_account" || command === "close_account_browser_and_rename") {
    const oldName = String(args?.oldName ?? accounts[0].name);
    const newName = String(args?.newName ?? "renamed");
    if (
      !newName
      || newName === "main"
      || newName.startsWith(".")
      || newName.endsWith(".")
      || newName.includes("/")
      || newName.includes("\\")
      || newName.includes("..")
      || !/^[A-Za-z0-9.@+_-]+$/.test(newName)
    ) {
      throw new Error("account name is invalid; use letters, digits, ., @, +, - or _, and do not use main");
    }
    const source = accounts.find((item) => item.name === oldName);
    if (!source) throw new Error(`account does not exist: ${oldName}`);
    if (oldName !== newName && accounts.some((item) => item.name === newName)) {
      throw new Error(`account already exists: ${newName}`);
    }
    if (oldName === newName && !source.authorized_name) {
      throw new Error(`account already exists: ${newName}`);
    }
    if (command === "rename_account" && mockRunningAccounts.has(oldName)) {
      throw new Error(`account is running: ${oldName}`);
    }
    if (command === "close_account_browser_and_rename") {
      mockRunningAccounts.delete(oldName);
    }
    mockAuthorizedNames.delete(oldName);
    const renamedAccount: Account = {
      ...source,
      name: newName,
      authorized_name: null,
      profile_path: `/tmp/notrace-example/Library/Application Support/NoTrace Browser/Accounts/${newName}`,
    };
    if (mockCreatedAccounts.has(oldName)) {
      mockCreatedAccounts.delete(oldName);
      mockCreatedAccounts.set(newName, renamedAccount);
    } else {
      let baseName = oldName;
      for (const [original, current] of mockRenamedAccounts.entries()) {
        if (current === oldName) {
          baseName = original;
          break;
        }
      }
      mockRenamedAccounts.set(baseName, newName);
    }
    return renamedAccount as T;
  }
  if (command === "delete_account") {
    const name = String(args?.name ?? accounts[0].name);
    mockTrashedOverrides.set(name, true);
    return undefined as T;
  }
  if (command === "restore_account") {
    const name = String(args?.name ?? accounts[0].name);
    mockTrashedOverrides.set(name, false);
    const account = accounts.find((item) => item.name === name) ?? accounts[0];
    return { ...account, name, archived: false, trashed: false, deleted_at: null } as T;
  }
  if (command === "permanently_delete_account") {
    const name = String(args?.name ?? accounts[0].name);
    mockPermanentlyDeletedAccounts.add(name);
    return undefined as T;
  }
  if (command === "set_group") {
    const name = String(args?.name ?? accounts[0].name);
    const group = (args?.value as string | null | undefined) ?? null;
    mockGroupOverrides.set(name, group);
    const account = accounts.find((item) => item.name === name) ?? accounts[0];
    return { ...account, name, group } as T;
  }
  if (command === "set_note") {
    const name = String(args?.name ?? accounts[0].name);
    const note = (args?.value as string | null | undefined) ?? null;
    mockNoteOverrides.set(name, note);
    const account = accounts.find((item) => item.name === name) ?? accounts[0];
    return { ...account, name, note } as T;
  }
  if (command === "set_mark") {
    const name = String(args?.name ?? accounts[0].name);
    const marked = Boolean(args?.marked);
    const note = (args?.note as string | null | undefined) ?? null;
    const color = marked ? parseMarkColor(args?.color) ?? "red" : null;
    mockMarkOverrides.set(name, { marked, note, color });
    const account = accounts.find((item) => item.name === name) ?? accounts[0];
    return { ...account, name, marked, mark_note: marked ? note : null, mark_color: color } as T;
  }
  if (command === "set_proxy" || command === "set_region" || command === "toggle_locale") return accounts[0] as T;
  return undefined as T;
}

function mockAccounts(): Account[] {
  const accounts: Account[] = [
    {
      name: "demo-alpha@example.com",
      profile_path: "/tmp/notrace-example/Library/Application Support/NoTrace Browser/Accounts/demo-alpha@example.com",
      profile_id: "ntp_demo_alpha",
      serial: 1,
      created_at: 1_700_000_001_000_000,
      deleted_at: null,
      archived: false,
      trashed: false,
      seed: "48366",
      group: "codex",
      marked: true,
      mark_note: null,
      mark_color: null,
      note: "主账号；客户偏好日语。",
      region: null,
      locale_enabled: false,
      proxy_display: "关",
      has_proxy: false,
    },
    {
      name: "demo-beta",
      profile_path: "/tmp/notrace-example/Library/Application Support/NoTrace Browser/Accounts/demo-beta",
      profile_id: "ntp_demo_beta",
      serial: 2,
      created_at: 1_700_000_002_000_000,
      deleted_at: null,
      archived: false,
      trashed: false,
      seed: "77296",
      group: "codex",
      marked: false,
      mark_note: null,
      mark_color: null,
      note: null,
      region: "JP",
      locale_enabled: true,
      proxy_display: "关",
      has_proxy: false,
    },
    {
      name: "demo-gamma",
      profile_path: "/tmp/notrace-example/Library/Application Support/NoTrace Browser/Accounts/demo-gamma",
      profile_id: "ntp_demo_gamma",
      serial: 3,
      created_at: 1_700_000_003_000_000,
      deleted_at: 1_700_100_000_000_000,
      archived: true,
      trashed: true,
      seed: "68098",
      group: "codex",
      marked: true,
      mark_note: "待检查",
      mark_color: "green",
      note: null,
      region: "US",
      locale_enabled: false,
      proxy_display: "socks5://proxy.example.net:1080（经本机 SOCKS5 中继）",
      has_proxy: true,
    },
    {
      name: "demo-gamma-copy",
      profile_path: "/tmp/notrace-example/Library/Application Support/NoTrace Browser/Accounts/demo-gamma-copy",
      profile_id: "ntp_demo_gamma_copy",
      serial: 4,
      created_at: 1_700_000_003_500_000,
      deleted_at: null,
      archived: false,
      trashed: false,
      seed: "40127",
      group: "antigravity",
      marked: false,
      mark_note: null,
      mark_color: null,
      note: null,
      region: null,
      locale_enabled: false,
      proxy_display: "关",
      has_proxy: false,
    },
    {
      name: "old-lab",
      profile_path: "/tmp/notrace-example/Library/Application Support/NoTrace Browser/Accounts/old-lab",
      profile_id: "ntp_old_lab",
      serial: 5,
      created_at: 1_700_000_004_000_000,
      deleted_at: 1_700_200_000_000_000,
      archived: false,
      trashed: true,
      seed: "51024",
      group: null,
      marked: false,
      mark_note: null,
      mark_color: null,
      note: null,
      region: "NL",
      locale_enabled: false,
      proxy_display: "关",
      has_proxy: false,
    },
  ];
  accounts.push(...mockCreatedAccounts.values());
  return accounts.map((rawAccount) => {
    const renamedName = mockRenamedAccounts.get(rawAccount.name);
    const account = renamedName && renamedName !== rawAccount.name
      ? {
          ...rawAccount,
          name: renamedName,
          authorized_name: null,
          profile_path: `/tmp/notrace-example/Library/Application Support/NoTrace Browser/Accounts/${renamedName}`,
        }
      : rawAccount;
    const authorizedName = mockAuthorizedNames.get(account.name);
    const withAuthorizedName = authorizedName && authorizedName !== account.name
      ? { ...account, authorized_name: authorizedName }
      : account;
    const group = mockGroupOverrides.has(account.name)
      ? mockGroupOverrides.get(account.name) ?? null
      : withAuthorizedName.group;
    const mark = mockMarkOverrides.get(account.name);
    const trashOverride = mockTrashedOverrides.get(account.name);
    const withTrash = trashOverride === undefined
      ? withAuthorizedName
      : {
          ...withAuthorizedName,
          archived: false,
          trashed: trashOverride,
          deleted_at: trashOverride ? account.deleted_at ?? Date.now() * 1000 : null,
        };
    const withGroup = group === withTrash.group ? withTrash : { ...withTrash, group };
    const withNote = mockNoteOverrides.has(account.name)
      ? { ...withGroup, note: mockNoteOverrides.get(account.name) ?? null }
      : withGroup;
    return mark
      ? {
          ...withNote,
          marked: mark.marked,
          mark_note: mark.marked ? mark.note : null,
          mark_color: mark.marked ? mark.color : null,
        }
      : withNote;
  }).filter((account) => !mockPermanentlyDeletedAccounts.has(account.name));
}

function mockLaunchPlan(account: Account, full: boolean): LaunchPlan {
  const mockRuntimeMessage = "开发预览模拟数据：上游源缓存（SHA-256 仅用于界面演示；不代表真实出口或本机 TCC）";
  return {
    account: account.name,
    seed: account.seed,
    profile_path: account.profile_path,
    extension_runtime_path: `${account.profile_path}/.cloak-companion`,
    load_extension_paths: [
      `${account.profile_path}/.cloak-companion`,
      "/tmp/notrace-example/Library/Application Support/NoTrace Browser/Default Extensions/Chromium Web Store 插件",
      "/tmp/notrace-example/Library/Application Support/NoTrace Browser/Default Extensions/get-cookies.txt-locally_v0.7.2_chrome",
      `${account.profile_path}/.cloak-extra-extensions/Cookies.crx`,
    ],
    extra_extension_paths: [
      "/tmp/notrace-example/Library/Application Support/NoTrace Browser/Default Extensions/Chromium Web Store 插件",
      "/tmp/notrace-example/Library/Application Support/NoTrace Browser/Default Extensions/get-cookies.txt-locally_v0.7.2_chrome",
      `${account.profile_path}/.cloak-extra-extensions/Cookies.crx`,
    ],
    selftest_extension_paths: [
      "/tmp/notrace-example/Library/Application Support/NoTrace Browser/Default Extensions/get-cookies.txt-locally_v0.7.2_chrome",
      `${account.profile_path}/.cloak-extra-extensions/Cookies.crx`,
    ],
    browser_binary: "/tmp/notrace-example/.cloakbrowser/current/Chromium.app/Contents/MacOS/Chromium",
    runtime: {
      kind: "source-cache",
      selection: "current",
      provenance: "verified",
      blocks_launch: false,
      message: mockRuntimeMessage,
    },
    engine_major: "145",
    engine_version: "145.0.7632.109",
    proxy: {
      mode: account.has_proxy ? "relay" : "none",
      display: account.proxy_display,
      browser_arg: account.has_proxy ? "socks5://127.0.0.1:<relay-port>" : null,
      relay_needed: account.has_proxy,
    },
    geo: full
      ? {
          // TEST-NET-3 documentation address. This must never be replaced
          // with the user's real VPS address during an IP migration.
          exit_ip: "203.0.113.42",
          country: account.region,
          timezone: account.region === "JP" ? "Asia/Tokyo" : "America/Los_Angeles",
          asn: "AS64501",
          consensus: "agreement",
          observations: [],
        }
      : {
          exit_ip: null,
          country: null,
          timezone: null,
          asn: null,
          consensus: "unavailable",
          observations: [],
        },
    geo_cache_hit: false,
    locale: account.locale_enabled ? "ja-JP,ja;q=0.9,en-US;q=0.8,en;q=0.7" : null,
    identity: {
      identity_schema_version: 1,
      template: "stable-multi-account",
      hardware_profile_id: "mac-apple-silicon-base-v1",
      gpu_bucket: "bucket-m3",
      render_identity_version: 1,
      kernel_version: "25.5.0",
      engine_version: "145.0.7632.109.2",
    },
    argv: [
      `--user-data-dir=${account.profile_path}`,
      `--fingerprint=${account.seed}`,
      "--fingerprint-platform=macos",
      `--load-extension=${account.profile_path}/.cloak-companion`,
      "--no-first-run",
      "--no-default-browser-check",
      "--new-window",
      "https://chatgpt.com/",
    ],
    privacy_failures: [],
  };
}

function middleTruncate(value: string, max: number) {
  if (value.length <= max) return value;
  const keep = Math.max(4, Math.floor((max - 1) / 2));
  return `${value.slice(0, keep)}…${value.slice(-keep)}`;
}

function moveRovingTabFocus<T extends string>(
  event: KeyboardEvent<HTMLButtonElement>,
  values: readonly T[],
  current: T,
  onSelect: (value: T) => void,
) {
  const currentIndex = values.indexOf(current);
  let nextIndex: number | null = null;
  if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % values.length;
  if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + values.length) % values.length;
  if (event.key === "Home") nextIndex = 0;
  if (event.key === "End") nextIndex = values.length - 1;
  if (nextIndex === null) return;

  event.preventDefault();
  const next = values[nextIndex];
  const tabs = event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  tabs?.[nextIndex]?.focus();
  onSelect(next);
}

function unicodeScalarCount(value: string) {
  return Array.from(value).length;
}

async function copyTextToClipboard(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    let timeout: number | undefined;
    try {
      await Promise.race([
        navigator.clipboard.writeText(value),
        new Promise<never>((_, reject) => {
          timeout = window.setTimeout(() => reject(new Error("系统剪贴板响应超时")), 750);
        }),
      ]);
      return;
    } catch {
      // Some native WebViews expose Clipboard API but never settle its promise.
      // Fall through to the synchronous DOM path so copying remains recoverable.
    } finally {
      if (timeout !== undefined) window.clearTimeout(timeout);
    }
  }

  if ("__TAURI_INTERNALS__" in window) {
    let nativeTimeout: number | undefined;
    try {
      await Promise.race([
        invoke("copy_to_clipboard", { value }),
        new Promise<never>((_, reject) => {
          nativeTimeout = window.setTimeout(() => reject(new Error("原生剪贴板响应超时")), 1500);
        }),
      ]);
      return;
    } catch {
      // Keep the DOM fallback for older builds or unusual host permissions.
    } finally {
      if (nativeTimeout !== undefined) window.clearTimeout(nativeTimeout);
    }
  }

  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.readOnly = true;
  textarea.tabIndex = -1;
  textarea.setAttribute("aria-hidden", "true");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.append(textarea);
  textarea.select();
  const copied = document.execCommand("copy");
  textarea.remove();
  previousFocus?.focus({ preventScroll: true });
  if (!copied) throw new Error("系统剪贴板不可用");
}

function formatCreatedAt(createdAtMicros: number) {
  if (!Number.isFinite(createdAtMicros) || createdAtMicros <= 0) return "未知";
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(Math.floor(createdAtMicros / 1000)));
}

function formatByteCount(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  return `${value >= 10 || exponent === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[exponent]}`;
}

function geoConsensusLabel(consensus: LaunchPlan["geo"]["consensus"]) {
  if (consensus === "agreement") return "一致（2/3 或 3/3）";
  if (consensus === "single-source") return "单源（不用于身份匹配）";
  if (consensus === "conflict") return "冲突（已阻止自动匹配）";
  return "未取得";
}

function identityTemplateLabel(identity: LaunchPlan["identity"]) {
  return identity.template === "host-native" ? "本机原生" : "稳定多账号";
}

function capabilityLabel(capability: string) {
  const labels: Record<string, string> = {
    "isolated-profile-storage": "独立账号数据",
    "stable-seed-fingerprint": "稳定账号指纹",
    "ua-client-hints-consistency": "浏览器版本一致",
    "webrtc-exit-ip-binding": "WebRTC 跟随出口",
    "authenticated-proxy-relay-tcp": "认证代理中继",
    "window-geometry-restore": "窗口位置恢复",
    "https-only-profile": "HTTPS 优先",
    "challenge-signal-reporting": "挑战兼容诊断",
    "engine-pin-rollback": "引擎固定与回滚",
    "native-coherent-engine-identity": "原生一致身份",
    "legacy-engine-identity-overrides": "旧版兼容身份",
    "local-tcc-runtime": "本机权限运行副本",
  };
  return labels[capability] ?? "运行能力";
}

function formatLaunchClock(launchedAtMicros: number) {
  if (!Number.isFinite(launchedAtMicros) || launchedAtMicros <= 0) return "未知时间";
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(Math.floor(launchedAtMicros / 1000)));
}

function formatCreatedDate(createdAtMicros: number) {
  if (!Number.isFinite(createdAtMicros) || createdAtMicros <= 0) return "未知";
  const date = new Date(Math.floor(createdAtMicros / 1000));
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function extensionSummary(paths: string[]) {
  if (paths.length === 0) return "无";
  return paths.map(pathBaseName).join(" / ");
}

function pathBaseName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function sanitizeLaunchArg(arg: string) {
  if (arg.startsWith("--proxy-server=")) {
    return arg.replace(/(:\/\/)[^/@]+@/g, "$1•••@");
  }
  return arg;
}

function isLaunchCancelledError(message: string) {
  return message.toLocaleLowerCase().includes("launch cancelled")
    || message.includes("启动已取消");
}

export function errorMessage(caught: unknown) {
  const raw = caught instanceof Error ? caught.message : String(caught);
  const alreadyExistsPrefix = "account already exists: ";
  const doesNotExistPrefix = "account does not exist: ";
  const runningPrefix = "account is running: ";
  const trashedPrefix = "account is in trash: ";
  const notTrashedPrefix = "account is not in trash: ";
  if (raw.startsWith(alreadyExistsPrefix)) {
    return `账号已存在：${raw.slice(alreadyExistsPrefix.length)}`;
  }
  if (raw.startsWith(doesNotExistPrefix)) {
    return `账号不存在：${raw.slice(doesNotExistPrefix.length)}`;
  }
  if (raw.startsWith(runningPrefix)) {
    return `账号正在运行：${raw.slice(runningPrefix.length)}。请先关闭这个浏览器窗口，再重命名、删除、恢复或彻底删除。`;
  }
  if (raw.startsWith(trashedPrefix)) {
    return `账号已在回收站：${raw.slice(trashedPrefix.length)}。请先恢复再启动。`;
  }
  if (raw.startsWith(notTrashedPrefix)) {
    return `账号不在回收站：${raw.slice(notTrashedPrefix.length)}。请先删除到回收站，再彻底删除。`;
  }
  if (raw.includes("account name is invalid")) {
    return "名字无效：可用字母、数字、.、@、+、-、_；不能叫 main，不能以 . 开头/结尾，不能含 /、\\ 或连续 ..。";
  }
  if (raw.includes("unsupported proxy URL")) {
    return "代理须以 socks5://、http:// 或 https:// 开头。";
  }
  if (raw.includes("account mark color is invalid")) {
    return "标记颜色无效：请从绿、蓝、红中选择。";
  }
  if (raw.includes("account mark is invalid")) {
    return "标记内容无效：请使用不超过 24 个字符的单行文字。";
  }
  if (raw.includes("account note is invalid")) {
    return "备注内容无效：最多 1000 个字符，请移除不可见控制字符。";
  }
  if (raw.includes("exit code 76") || raw.includes("session limit reached for the current plan")) {
    return "CloakBrowser 拒绝启动：当前许可的并发席位已满。可点顶部“强制关闭所有窗口”清理本机实例并刷新席位；如果本机已无进程，硬退出留下的服务端租约通常约 15 分钟内自动释放。";
  }
  if (raw.includes("exit code 77") || raw.includes("license key is invalid, expired, or missing")) {
    return "CloakBrowser license key 无效、已过期或未找到，请检查 ~/.cloakbrowser/license.key。";
  }
  if (raw.includes("exit code 78") || raw.includes("license verification could not reach the license server")) {
    return "无法连接 CloakBrowser license 服务，请检查网络后重试。";
  }
  if (raw.includes("exit code 79") || raw.includes("local CloakBrowser license configuration is not writable")) {
    return "CloakBrowser license 配置目录不可写，请检查 ~/.cloakbrowser 权限。";
  }
  if (raw.includes("CloakBrowser license session limit reached while another local browser is running")) {
    return "已有其他 CloakBrowser 实例占用席位（关闭窗口后也可能仍在后台运行）。请点顶部“强制关闭所有窗口”后重试；若本机已无进程，服务端租约通常约 15 分钟内自动释放。";
  }
  if (raw.includes("CloakBrowser license session is still held by the server")) {
    return "本机已无 CloakBrowser 实例，但上游仍报告席位占满。选择器会自动复查；若其他设备正在使用同一许可，请先关闭，硬退出留下的旧租约通常约 15 分钟内自动回收。";
  }
  if (raw.startsWith("browser exited during startup:")) {
    return "浏览器在启动阶段退出，未能保持稳定进程；请稍后重试。";
  }
  if (raw.toLocaleLowerCase().includes("launch cancelled")) {
    return "启动已取消";
  }
  return raw;
}

function handleWorkspaceOperationError(
  caught: unknown,
  setError: (value: string) => void,
  setNotice: (value: string) => void,
) {
  const message = errorMessage(caught);
  if (message.toLowerCase().includes("workspace operation cancelled")) {
    setError("");
    setNotice("操作已取消，临时文件已清理，本机工作区未被部分改写。");
    return;
  }
  setNotice("");
  setError(message);
}
