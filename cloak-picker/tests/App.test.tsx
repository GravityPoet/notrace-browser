import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BrokerMetadata } from "../src/BrokerPanel";

import App, {
  cancelNextMockChallengeAuditForTest,
  clearMockRunningAccountsForTest,
  emitMockStartupErrorForTest,
  errorMessage,
  failNextMockCommandForTest,
  failNextMockCommandForAccountForTest,
  mockCommandCountForTest,
  readMockAccountsForTest,
  resetMockCommandsForTest,
  setMockRunningAccountForTest,
  setMockWindowlessCleanupForTest,
  setMockAuthorizedNameForTest,
  setMockCloseSeatsForTest,
  setMockBrokerAccountsForTest,
  setMockMarkForTest,
} from "../src/App";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;
const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");

function installMemoryStorage() {
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return values.size;
    },
    clear() {
      values.clear();
    },
    getItem(key) {
      return values.get(key) ?? null;
    },
    key(index) {
      return Array.from(values.keys())[index] ?? null;
    },
    removeItem(key) {
      values.delete(key);
    },
    setItem(key, value) {
      values.set(key, String(value));
    },
  };
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
}

function buttonWithText(text: string, scope: ParentNode = document): HTMLButtonElement {
  const button = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(
    (candidate) => {
      const label = candidate.cloneNode(true) as HTMLElement;
      label.querySelectorAll("small, .bulkActionDescription").forEach(count => count.remove());
      return label.textContent?.trim() === text;
    },
  );
  if (!button) throw new Error(`button not found: ${text}`);
  return button;
}

async function settle(milliseconds = 120) {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, milliseconds));
  });
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

async function inputText(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const valueSetter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    valueSetter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function selectValue(element: HTMLSelectElement, value: string) {
  await act(async () => {
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    valueSetter?.call(element, value);
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function openContextMenu(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 }));
  });
}

async function dispatchPointer(
  element: HTMLElement,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  clientX: number,
  clientY: number,
) {
  await act(async () => {
    const event = new MouseEvent(type, {
      bubbles: true,
      button: 0,
      buttons: type === "pointerup" || type === "pointercancel" ? 0 : 1,
      cancelable: true,
      clientX,
      clientY,
    });
    Object.defineProperties(event, {
      isPrimary: { value: true },
      pointerId: { value: 1 },
    });
    element.dispatchEvent(event);
  });
}

async function pressKey(key: string, shiftKey = false) {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key, shiftKey }));
  });
}

async function pressKeyOn(element: HTMLElement, key: string, shiftKey = false, altKey = false) {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", {
      altKey,
      bubbles: true,
      cancelable: true,
      key,
      shiftKey,
    }));
  });
}

beforeEach(async () => {
  installMemoryStorage();
  window.localStorage.clear();
  resetMockCommandsForTest();
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function getClientRects(
    this: HTMLElement,
  ) {
    return (this.isConnected ? [new DOMRect(0, 0, 1, 1)] : []) as unknown as DOMRectList;
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperties(HTMLElement.prototype, {
    hasPointerCapture: { configurable: true, value: vi.fn(() => true) },
    releasePointerCapture: { configurable: true, value: vi.fn() },
    setPointerCapture: { configurable: true, value: vi.fn() },
  });
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: vi.fn(() => null),
  });

  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(createElement(App));
  });
  await settle(240);
  const firstAccountRow = document.querySelector<HTMLButtonElement>(".accountRow");
  if (!firstAccountRow) throw new Error("account row not found after initial load");
  await click(firstAccountRow);
  await click(document.querySelector<HTMLButtonElement>("#workbench-account-tab")!);
  await settle(60);
  expect(buttonWithText("代理")).toBeTruthy();
  resetMockCommandsForTest();
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
  }
  container?.remove();
  root = null;
  container = null;
  if (originalClipboardDescriptor) {
    Object.defineProperty(navigator, "clipboard", originalClipboardDescriptor);
  } else {
    Reflect.deleteProperty(navigator, "clipboard");
  }
  vi.restoreAllMocks();
});

describe("Cloak Picker dialog regressions", () => {
  function accountRow(name: string): HTMLButtonElement {
    const row = Array.from(document.querySelectorAll<HTMLButtonElement>(".accountRow")).find(
      (candidate) => candidate.querySelector(".accountTitle strong")?.textContent === name,
    );
    if (!row) throw new Error(`account row not found: ${name}`);
    return row;
  }

  it("explains license denials without calling them a generic browser crash", () => {
    expect(errorMessage(new Error(
      "CloakBrowser license denied (exit code 76): session limit reached for the current plan",
    ))).toContain("强制关闭");
    expect(errorMessage(new Error(
      "CloakBrowser license session limit reached while another local browser is running",
    ))).toContain("已有其他 CloakBrowser 实例");
    expect(errorMessage(new Error(
      "CloakBrowser license session is still held by the server; no local browser process was found",
    ))).toContain("自动回收");
  });

  it("offers a managed-browser force-close action and reports a clean rescan", async () => {
    await settle(180);
    const forceClose = buttonWithText("强制关闭所有窗口");
    expect(forceClose.getAttribute("aria-label")).toContain("强制关闭所有");
    await click(forceClose);
    await settle(120);
    expect(document.body.textContent).toContain("本机已无 CloakBrowser 窗口及后台进程");
    expect(mockCommandCountForTest("force_close_all_browsers")).toBe(1);
  });

  it("keeps workspace tools visible without opening the management menu", () => {
    const toolLabels = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="工作区工具"] button'))
      .map((button) => button.textContent?.trim());
    expect(toolLabels).toEqual(["工作区备份", "管理", "统计"]);
  });

  it("opens a read-only account statistics panel with current counts", async () => {
    await click(buttonWithText("统计", document.querySelector('[aria-label="工作区工具"]')!));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.querySelector("h2")?.textContent).toBe("账号统计");
    expect(dialog?.textContent).toContain("全环境");
    expect(dialog?.textContent).toContain("活跃");
    expect(dialog?.textContent).toContain("回收站");
    expect(dialog?.querySelectorAll(".accountStatCard")).toHaveLength(3);
    expect(dialog?.querySelector(".accountStatCard.total strong")?.textContent).toBe("5");
    expect(dialog?.querySelector(".accountStatCard.active strong")?.textContent).toBe("3");
    expect(dialog?.querySelector(".accountStatCard.trash strong")?.textContent).toBe("2");
    expect(dialog?.textContent).toContain("分组分布");
    expect(dialog?.textContent).toContain("最早创建");
    expect(dialog?.textContent).toContain("demo-alpha@example.com");
    await click(buttonWithText("完成", dialog ?? document));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("only adds the result count when filtering and keeps the sort control available", async () => {
    const summary = document.querySelector('.sidebarHeader [role="status"]')!;
    expect(summary.textContent).toBe("");
    expect(document.querySelector('#cloak-account-active-tab small')?.textContent).toBe("3");
    expect(document.querySelector('.sidebarHeader select[aria-label="账号排序方式"]')).not.toBeNull();
    await click(buttonWithText("antigravity", document.querySelector('.groupFilter')!));
    expect(summary.textContent).toBe("筛出 1 / 3");
    await click(buttonWithText("全部", document.querySelector('.groupFilter')!));
    expect(summary.textContent).toBe("");
  });

  it("keeps frequent profile actions visible and folds other actions again on account switch", async () => {
    const pane = document.querySelector('#workbench-details')!;
    const more = pane.querySelector<HTMLDetailsElement>('details.accountMoreActions')!;
    expect(more.open).toBe(false);
    expect(buttonWithText("备注", pane).closest('details')).toBeNull();
    expect(buttonWithText("重命名", pane).closest('details')).toBe(more);
    await click(more.querySelector('summary')!);
    expect(more.open).toBe(true);
    await click(buttonWithText("重命名", more));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.querySelector('input')?.value).toBe("demo-alpha@example.com");
    await click(buttonWithText("取消", dialog));
    await click(accountRow("demo-beta"));
    expect(pane.querySelector('details')?.open).toBe(false);
    expect(document.querySelector('.workbenchAccountHeader h1')?.textContent).toBe("demo-beta");
  });

  it("keeps one right-side search and symmetric views for the same selected account", async () => {
    const header = document.querySelector('.workbenchAccountHeader');
    const selectedName = header?.querySelector('h1')?.textContent;
    expect(document.querySelectorAll('input[aria-label="搜索账号"]')).toHaveLength(1);
    expect(document.querySelector('.topbar input[type="search"]')).not.toBeNull();
    expect(document.querySelector('.topbar > .topbarLeading')).not.toBeNull();
    expect(document.querySelector('.topbar > .globalSearchDock input[aria-label="搜索账号"]')).not.toBeNull();
    expect(document.querySelector('.topbar > .topActions')).not.toBeNull();
    expect(Array.from(document.querySelector('.topbar')?.children ?? []).map((el) => el.className)).toEqual([
      "topbarLeading",
      "globalSearchDock",
      "topActions",
    ]);
    expect(document.querySelector('.sidebar input[aria-label="搜索账号"]')).toBeNull();
    expect(document.querySelector('.globalSearchDock input[aria-label="搜索账号"]')?.closest('.accountWorkbench')).toBeNull();
    expect(document.querySelector('.accountWorkbench .brokerPanelHeader')).toBeNull();
    expect(document.querySelector('.workbenchTabBar .brokerPanelHeaderActions')).not.toBeNull();
    expect(document.querySelector('.workbenchTabBar button[aria-label="读取授权状态"]')).not.toBeNull();
    expect(buttonWithText("账号资料").getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector('[aria-label="工作区工具"]')?.textContent).not.toContain("账号详情");
    expect(document.querySelector('[aria-label="OAuth 授权"]')).toBeNull();
    await click(buttonWithText("授权与续期"));
    expect(buttonWithText("授权与续期").getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector('.workbenchAccountHeader h1')?.textContent).toBe(selectedName);
    expect(document.querySelector('#workbench-details')).toHaveProperty("hidden", true);
    expect(document.querySelector('#workbench-authorization')).toHaveProperty("hidden", false);
    await click(buttonWithText("账号资料"));
    expect(document.querySelector('.workbenchAccountHeader h1')?.textContent).toBe(selectedName);
    expect(document.querySelector('#workbench-details')).toHaveProperty("hidden", false);
  });

  it("keeps renewal open when selecting a left account and authorizes the searched account", async () => {
    await click(buttonWithText("授权与续期"));
    await settle();
    const left = document.querySelector<HTMLButtonElement>('.accountRow[data-account-name="demo-beta"]')!;
    await click(left);
    const panel = document.querySelector('[aria-label="账号工作区"]')!;
    const search = document.querySelector<HTMLInputElement>('.globalSearchDock input[aria-label="搜索账号"]')!;
    expect(search.value).toBe("");
    expect(panel.querySelectorAll('.brokerRow')).toHaveLength(1);
    await inputText(search, "demo-alpha@example.com");
    await click(buttonWithText("授权", panel.querySelector('.workbenchAccountActions')!));
    await settle(400);
    expect(mockCommandCountForTest("login_account_auth")).toBe(1);
    expect(mockCommandCountForTest("broker_push_account")).toBe(1);
    expect(panel.textContent).toContain("NoTrace Broker 自动续期");
    expect(panel.querySelector('.brokerRows')?.textContent).not.toContain("demo-beta");
  });

  it("launches the selected left account from the visible renewal header", async () => {
    await click(buttonWithText("授权与续期"));
    await click(accountRow("demo-beta"));
    await settle(160);
    const panel = document.querySelector('[aria-label="账号工作区"]')!;
    const header = panel.querySelector('.workbenchAccountHeader')!;
    const launch = buttonWithText("启动", header);
    expect(header.textContent).toContain("demo-beta");
    expect(launch.closest("details")).toBeNull();
    expect(launch.title).toContain("demo-beta");
    await click(launch);
    await settle(300);
    expect(mockCommandCountForTest("launch_account")).toBe(1);
    expect(header.querySelector('.launchStatus')?.textContent).toContain("已启动");
    expect(header.querySelector('.launchStatus')?.textContent).not.toContain("demo-alpha");
    expect(document.querySelector('[aria-label="账号工作区"]')).not.toBeNull();
  });

  it("temporarily launches the selected trash account from the renewal header", async () => {
    await click(buttonWithText("授权与续期"));
    await click(buttonWithText("回收站"));
    await settle(120);
    await click(accountRow("demo-gamma"));
    await settle(160);
    const header = document.querySelector('.workbenchAccountHeader')!;
    const launch = buttonWithText("临时启动", header);
    expect(header.textContent).toContain("demo-gamma");
    expect(launch.closest("details")).toBeNull();
    await click(launch);
    await settle(300);
    expect(mockCommandCountForTest("launch_account")).toBe(1);
    expect(mockCommandCountForTest("restore_account")).toBe(0);
    expect(document.querySelector('#cloak-account-trash-tab[aria-selected="true"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="账号工作区"]')).not.toBeNull();
  });

  it("restores from a visible button after temporary launch in both account views", async () => {
    await click(buttonWithText("回收站"));
    await click(accountRow("demo-gamma"));
    const header = document.querySelector('.workbenchAccountHeader')!;
    for (const view of ["授权与续期", "账号资料"]) {
      await click(buttonWithText(view));
      const actions = header.querySelector('.workbenchAccountActions')!;
      expect(Array.from(actions.querySelectorAll('button'), button => button.textContent?.trim())).toEqual(["授权", "临时启动", "恢复"]);
      expect(buttonWithText("恢复", actions).closest('details')).toBeNull();
    }
    await click(buttonWithText("恢复", header));
    await settle(220);
    expect(mockCommandCountForTest("restore_account")).toBe(1);
    expect(document.querySelector('.workbenchAccountHeader h1')?.textContent).toBe("demo-gamma");
    expect(document.querySelector('#cloak-account-active-tab')?.getAttribute('aria-selected')).toBe("true");
    expect(Array.from(header.querySelectorAll('.workbenchAccountActions button'), button => button.textContent?.trim())).toEqual(["授权", "启动"]);
    expect(buttonWithText("账号资料").getAttribute('aria-selected')).toBe("true");
  });

  it("restores a trash account from the primary context menu without opening account details", async () => {
    await click(buttonWithText("授权与续期"));
    await click(buttonWithText("回收站"));
    await click(accountRow("demo-gamma"));
    const header = document.querySelector('.workbenchAccountHeader')!;
    await openContextMenu(accountRow("demo-gamma"));
    const menu = document.querySelector('.accountContextMenu')!;
    const restore = buttonWithText("恢复", menu);
    expect(restore.closest('.accountGroupSubmenu')).toBeNull();
    expect(buttonWithText("彻底删除", menu)).toBeTruthy();
    expect(buttonWithText("临时启动", header)).toBeTruthy();
    expect(document.querySelector('#workbench-details')).toHaveProperty("hidden", true);
    await click(restore);
    await settle(220);
    expect(mockCommandCountForTest("restore_account")).toBe(1);
    expect(document.querySelector('#cloak-account-active-tab')?.getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector('.workbenchAccountHeader h1')?.textContent).toBe("demo-gamma");
    expect(buttonWithText("启动", header)).toBeTruthy();
    expect(document.querySelector('.accountContextMenu')).toBeNull();
    expect(document.querySelector('.brokerAuthStatus')?.textContent).toContain("浏览器账号");
    expect(buttonWithText("授权与续期").getAttribute("aria-selected")).toBe("true");
  });

  it("filters invalidated grants across all environments and shows their text badges", async () => {
    const remote = (name: string, error: string | null): BrokerMetadata => ({
      key: name, email: name, account_id: name, plan_type: "plus", expires_at: 1_900_000_000,
      last_refresh_at: 1_899_000_000, generation: 3, next_refresh_at: 1_899_900_000,
      next_retry_at: null, error, cpa_enabled: false, cpa_synced_generation: null,
      cpa_sync_error: null, cockpit_synced_generation: null,
    });
    setMockBrokerAccountsForTest([remote("demo-alpha@example.com", null), remote("demo-beta", "reauth_required"), remote("demo-gamma", "recovery_required")]);
    await click(document.querySelector<HTMLButtonElement>('[aria-label="读取授权状态"]')!);
    await settle(240);
    const filters = document.querySelector('[aria-label="授权状态筛选"]')!;
    expect(buttonWithText("已授权", filters).textContent).toContain("1");
    expect(buttonWithText("未授权", filters).textContent).toContain("4");
    await inputText(document.querySelector<HTMLInputElement>('input[aria-label="搜索账号"]')!, "demo-alpha");
    await click(buttonWithText("需重新授权", filters));
    expect(document.querySelector<HTMLInputElement>('input[aria-label="搜索账号"]')?.value).toBe("");
    expect(document.querySelector('#cloak-account-all-tab')?.getAttribute("aria-selected")).toBe("true");
    expect(Array.from(document.querySelectorAll('.accountTitle strong'), element => element.textContent)).toEqual(["demo-gamma", "demo-beta"]);
    expect(Array.from(document.querySelectorAll('.accountAuthorization'), element => element.textContent?.trim())).toEqual(["需重新授权", "需重新授权"]);
    await click(accountRow("demo-beta"));
    await click(buttonWithText("授权与续期"));
    expect(buttonWithText("重新授权").className).toContain("authorizationButton");
    expect(document.querySelector('.workbenchAccountHeader h1')?.textContent).toBe("demo-beta");
    expect(mockCommandCountForTest("login_account_auth")).toBe(0);
    await click(buttonWithText("需重新授权", filters));
    expect(document.querySelectorAll('.accountRow')).toHaveLength(2);
  });

  it("clears old launch state and delayed denials after closing, then launches again", async () => {
    const name = document.querySelector(".detail h1")?.textContent ?? "";
    await click(buttonWithText("启动"));
    await settle(150);
    await click(buttonWithText("强制关闭所有窗口"));
    expect(buttonWithText("启动").disabled).toBe(true);
    await settle(150);
    expect(document.querySelector(".launchStatus")).toBeNull();
    expect(document.body.textContent).toContain("席位已可用");
    await act(async () => emitMockStartupErrorForTest(name, "old denial"));
    expect(document.body.textContent).not.toContain("old denial");
    await click(buttonWithText("启动"));
    await settle(150);
    expect(document.querySelector(".launchStatus")?.textContent).toContain("已启动");
  });

  it("distinguishes a remote occupied seat and a failed close from a clean local result", async () => {
    setMockCloseSeatsForTest({ active: 1, limit: 1 });
    await click(buttonWithText("强制关闭所有窗口"));
    await settle(150);
    expect(document.body.textContent).toContain("上游仍显示席位占用 1/1");
    expect(document.body.textContent).not.toContain("席位已可用");
    failNextMockCommandForTest("force_close_all_browsers");
    await click(buttonWithText("强制关闭所有窗口"));
    await settle(150);
    expect(document.body.textContent).toContain("关闭浏览器失败");
    expect(buttonWithText("强制关闭所有窗口").disabled).toBe(false);
    await click(buttonWithText("新建"));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it("keeps stale seat recovery visible until the upstream count clears", async () => {
    setMockCloseSeatsForTest({ active: 1, limit: 1 });
    await click(buttonWithText("强制关闭所有窗口"));
    await settle(150);
    expect(document.querySelector(".warningToast")?.textContent).toContain("自动复查");
    setMockCloseSeatsForTest({ active: 0, limit: 1 });
    await settle(5300);
    expect(document.body.textContent).toContain("上游席位已释放，可以启动浏览器了");
    expect(document.querySelector(".warningToast")).toBeNull();
  }, 12_000);

  it("checks the upstream seat after a normal browser exit", async () => {
    setMockCloseSeatsForTest({ active: 1, limit: 1 });
    setMockRunningAccountForTest("demo-alpha@example.com");
    await settle(2_300);
    clearMockRunningAccountsForTest();
    await settle(2_300);
    expect(document.body.textContent).toContain("浏览器窗口已退出");
    expect(document.body.textContent).toContain("上游仍占用席位 1/1");
    setMockCloseSeatsForTest({ active: 0, limit: 1 });
    await settle(5_300);
    expect(document.body.textContent).toContain("上游席位已释放，可以启动浏览器了");
  }, 14_000);

  it("reaps a windowless Chromium process before checking the seat", async () => {
    setMockCloseSeatsForTest({ active: 1, limit: 1 });
    setMockRunningAccountForTest("demo-alpha@example.com");
    setMockWindowlessCleanupForTest(1);
    await settle(2_300);
    expect(mockCommandCountForTest("close_browsers_without_windows")).toBeGreaterThan(0);
    expect(document.body.textContent).toContain("浏览器窗口已退出");
    expect(document.body.textContent).toContain("上游仍占用席位 1/1");
    setMockCloseSeatsForTest({ active: 0, limit: 1 });
    await settle(5_300);
    expect(document.body.textContent).toContain("上游席位已释放，可以启动浏览器了");
  }, 14_000);

  it("reports immediate seat release when a windowless Chromium process is reaped cleanly", async () => {
    setMockCloseSeatsForTest({ active: 0, limit: 1 });
    setMockWindowlessCleanupForTest(1);
    await settle(2_300);
    expect(mockCommandCountForTest("close_browsers_without_windows")).toBeGreaterThan(0);
    expect(document.body.textContent).toContain("浏览器窗口已退出，上游席位已释放，可以启动浏览器了");
    expect(document.querySelector(".warningToast")).toBeNull();
  }, 8_000);

  it("does not claim a released seat when the upstream query is unavailable", async () => {
    setMockCloseSeatsForTest(null);
    await click(buttonWithText("强制关闭所有窗口"));
    await settle(150);
    expect(document.body.textContent).toContain("尚未确认释放");
    expect(document.body.textContent).not.toContain("席位已可用");
    expect(document.body.textContent).not.toContain("上游席位已释放");
  });

  function groupFilterLabels(): string[] {
    return Array.from(document.querySelectorAll<HTMLElement>(".groupFilterButton[data-group-label]"))
      .map((group) => group.dataset.groupLabel ?? "")
      .filter(Boolean);
  }

  function groupFilter(label: string): HTMLElement {
    const group = document.querySelector<HTMLElement>(`.groupFilterButton[data-group-label="${label}"]`);
    if (!group) throw new Error(`group filter not found: ${label}`);
    return group;
  }

  function mockGroupFilterGeometry() {
    const filter = document.querySelector<HTMLElement>(".groupFilter");
    if (!filter) throw new Error("group filter not found");
    vi.spyOn(filter, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 340, 50));
    vi.spyOn(groupFilter("codex"), "getBoundingClientRect").mockReturnValue(new DOMRect(10, 10, 100, 30));
    vi.spyOn(groupFilter("antigravity"), "getBoundingClientRect").mockReturnValue(new DOMRect(120, 10, 100, 30));
    vi.spyOn(groupFilter("claude"), "getBoundingClientRect").mockReturnValue(new DOMRect(230, 10, 100, 30));
  }

  function dialogGroupLabels(dialog: ParentNode): string[] {
    return Array.from(dialog.querySelectorAll<HTMLElement>(".groupOption[data-group-label]"))
      .map((option) => option.dataset.groupLabel ?? "")
      .filter(Boolean);
  }

  function dialogGroupOption(dialog: ParentNode, label: string): HTMLButtonElement {
    const option = Array.from(dialog.querySelectorAll<HTMLButtonElement>(".groupOption[data-group-label]"))
      .find((candidate) => candidate.dataset.groupLabel === label);
    if (!option) throw new Error(`dialog group option not found: ${label}`);
    return option;
  }

  function mockDialogGroupGeometry(dialog: ParentNode) {
    vi.spyOn(dialogGroupOption(dialog, "未分组"), "getBoundingClientRect")
      .mockReturnValue(new DOMRect(10, 10, 100, 30));
    vi.spyOn(dialogGroupOption(dialog, "codex"), "getBoundingClientRect")
      .mockReturnValue(new DOMRect(120, 10, 100, 30));
    vi.spyOn(dialogGroupOption(dialog, "antigravity"), "getBoundingClientRect")
      .mockReturnValue(new DOMRect(230, 10, 100, 30));
    vi.spyOn(dialogGroupOption(dialog, "claude"), "getBoundingClientRect")
      .mockReturnValue(new DOMRect(10, 50, 100, 30));
  }

  async function openMarkDialog(name: string) {
    await openContextMenu(accountRow(name));
    const menu = document.querySelector<HTMLElement>('[role="menu"]');
    expect(menu).not.toBeNull();
    const action = Array.from(menu?.querySelectorAll<HTMLButtonElement>("button") ?? []).find((button) =>
      ["标记", "编辑标记"].includes(button.textContent?.trim() ?? ""),
    );
    expect(action).toBeTruthy();
    await click(action as HTMLButtonElement);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    return dialog as HTMLElement;
  }

  async function openManageDialog(section: "管理分组" | "管理标签" = "管理分组") {
    await click(buttonWithText("管理", document.querySelector('[aria-label="工作区工具"]')!));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    if (section === "管理标签") await click(buttonWithText("标签", dialog as HTMLElement));
    return dialog as HTMLElement;
  }

  it("labels the modal, traps focus in both directions, closes on Escape, and restores focus", async () => {
    const trigger = buttonWithText("代理");
    trigger.focus();
    await click(trigger);

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    const titleId = dialog?.getAttribute("aria-labelledby");
    expect(titleId).toBeTruthy();
    expect(document.getElementById(titleId ?? "")?.textContent).toContain("代理");

    const closeButton = dialog?.querySelector<HTMLButtonElement>('button[aria-label="关闭"]');
    const submitButton = buttonWithText("保存", dialog ?? document);
    expect(closeButton).not.toBeNull();

    submitButton.focus();
    await pressKey("Tab");
    expect(document.activeElement).toBe(closeButton);

    closeButton?.focus();
    await pressKey("Tab", true);
    expect(document.activeElement).toBe(submitButton);

    await pressKey("Escape");
    await settle(30);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("returns focus to the account row after a context-menu dialog closes", async () => {
    const accountRows = Array.from(document.querySelectorAll<HTMLButtonElement>(".accountRow"));
    const origin = accountRows[1];
    expect(origin).toBeTruthy();
    origin.focus();

    await openContextMenu(origin);
    const menu = document.querySelector<HTMLElement>('[role="menu"]');
    expect(menu).not.toBeNull();
    await click(buttonWithText("重命名", menu ?? document));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();

    await pressKey("Escape");
    await settle(30);
    expect(document.activeElement).toBe(origin);
  });

  it("keeps account-list refresh beside the account heading and avoids duplicate management menus", async () => {
    const sidebarHeader = document.querySelector<HTMLElement>(".sidebarHeader");
    const refreshButton = document.querySelector<HTMLButtonElement>('button[aria-label="重新读取账号列表"]');
    expect(sidebarHeader).not.toBeNull();
    expect(document.querySelector(".sidebarManageButton")).toBeNull();
    expect(refreshButton?.closest(".sidebarHeader")).toBe(sidebarHeader);
    expect(refreshButton?.title).toBe("重新读取账号列表");
    expect(document.querySelector('.topActions button[aria-label="重新读取账号列表"]')).toBeNull();

    await click(refreshButton as HTMLButtonElement);
    await settle(200);
    expect(mockCommandCountForTest("list_accounts")).toBe(1);
    expect(mockCommandCountForTest("list_trashed_accounts")).toBe(1);

    await click(buttonWithText("管理", document.querySelector('[aria-label="工作区工具"]')!));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.querySelector("h2")?.textContent).toBe("分组与标签");
    expect(buttonWithText("分组", dialog ?? document).getAttribute("aria-selected")).toBe("true");
    expect(buttonWithText("新建分组", dialog ?? document)).toBeTruthy();
    expect(dialog?.querySelector('[aria-label="重命名分组 codex"]')).not.toBeNull();
    expect(dialog?.querySelector('[aria-label="删除分组 codex"]')).not.toBeNull();

    const codexRow = dialog?.querySelector('[aria-label="重命名分组 codex"]')?.closest(".manageRow");
    expect(codexRow?.textContent).toContain("3 个账号");
  });

  it("previews and moves accounts in a created-date range to the recycle bin", async () => {
    await click(buttonWithText("统计", document.querySelector('[aria-label="工作区工具"]')!));
    const manageDialog = document.querySelector<HTMLElement>('[role="dialog"]')!;

    const active = readMockAccountsForTest().filter((account) => !account.trashed);
    const day = (micros: number) => {
      const date = new Date(Math.floor(micros / 1000));
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    };
    const date = day(active[0].created_at);
    const start = manageDialog.querySelector<HTMLInputElement>('input[aria-label="清理开始日期"]');
    const end = manageDialog.querySelector<HTMLInputElement>('input[aria-label="清理结束日期"]');
    await inputText(start as HTMLInputElement, date);
    await inputText(end as HTMLInputElement, date);

    expect(manageDialog.textContent).toContain(`将移入回收站 ${active.length} 个账号`);
    await click(buttonWithText("预览并确认移入回收站", manageDialog));

    let confirmation = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(confirmation?.textContent).toContain(`移入回收站 ${active.length} 个账号`);
    expect(confirmation?.querySelector('[aria-label="日期清理确认账号"]')).not.toBeNull();
    await click(buttonWithText("确认移入回收站", confirmation ?? document));
    await settle(560);

    expect(mockCommandCountForTest("delete_account")).toBe(active.length);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector('#cloak-account-active-tab small')?.textContent).toBe("0");
  });

  it("uses the recycle-bin deletion date for permanent date cleanup", async () => {
    await click(buttonWithText("统计", document.querySelector('[aria-label="工作区工具"]')!));
    const manageDialog = document.querySelector<HTMLElement>('[role="dialog"]')!;

    const trashed = readMockAccountsForTest().filter((account) => account.trashed);
    const target = trashed[0];
    const date = new Date(Math.floor((target.deleted_at ?? 0) / 1000));
    const dateValue = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    await inputText(manageDialog.querySelector<HTMLInputElement>('input[aria-label="清理开始日期"]') as HTMLInputElement, dateValue);
    await inputText(manageDialog.querySelector<HTMLInputElement>('input[aria-label="清理结束日期"]') as HTMLInputElement, dateValue);
    await selectValue(manageDialog.querySelector<HTMLSelectElement>('select[aria-label="清理日期字段"]') as HTMLSelectElement, "deleted_at");
    await selectValue(manageDialog.querySelector<HTMLSelectElement>('select[aria-label="清理账号范围"]') as HTMLSelectElement, "trash");
    await selectValue(manageDialog.querySelector<HTMLSelectElement>('select[aria-label="清理处理方式"]') as HTMLSelectElement, "permanent");

    expect(manageDialog.textContent).toContain("将彻底删除 1 个账号");
    await click(buttonWithText("预览并确认彻底删除", manageDialog));
    const confirmation = document.querySelector<HTMLElement>('[role="alertdialog"]');
    expect(confirmation?.textContent).toContain("彻底删除 1 个账号");
    expect(confirmation?.textContent).toContain(target.name);
    await click(buttonWithText("确认彻底删除", confirmation ?? document));
    await settle(560);

    expect(mockCommandCountForTest("permanently_delete_account")).toBe(1);
    expect(readMockAccountsForTest().some((account) => account.name === target.name)).toBe(false);
  });

  it("exports an encrypted workspace and previews renamed imports before restoring", async () => {
    await click(buttonWithText("工作区备份", document.querySelector('[aria-label="工作区工具"]')!));

    let dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("加密备份与恢复");
    expect(dialog?.textContent).toContain("AES-256-GCM");
    const exportPasswords = dialog?.querySelectorAll<HTMLInputElement>('input[type="password"]');
    expect(exportPasswords).toHaveLength(2);
    await inputText(exportPasswords?.[0] as HTMLInputElement, "correct horse battery staple");
    await inputText(exportPasswords?.[1] as HTMLInputElement, "correct horse battery staple");
    await click(buttonWithText("选择位置并导出", dialog ?? document));
    await settle(420);

    expect(mockCommandCountForTest("choose_workspace_export_path")).toBe(1);
    expect(mockCommandCountForTest("export_workspace")).toBe(1);
    dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("备份已完成");
    expect(dialog?.textContent).toContain("2 个账号");
    expect(dialog?.querySelector('button[aria-label="复制备份路径"]')).not.toBeNull();
    expect(dialog?.querySelector(".workspacePathValue code")?.textContent).toContain("/tmp/notrace-example/Desktop/");

    await click(buttonWithText("导入恢复", dialog ?? document));
    dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const importPassword = dialog?.querySelector<HTMLInputElement>('input[type="password"]');
    await inputText(importPassword as HTMLInputElement, "correct horse battery staple");
    await click(buttonWithText("选择备份并预览", dialog ?? document));
    await settle(420);

    expect(mockCommandCountForTest("choose_workspace_import_path")).toBe(1);
    expect(mockCommandCountForTest("preview_workspace_import")).toBe(1);
    dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("发现 2 个账号");
    expect(dialog?.textContent).toContain("含 Picker 布局");
    expect(dialog?.textContent).toContain("名称冲突，已建议重命名");
    const rename = dialog?.querySelector<HTMLInputElement>('input[aria-label="alpha 导入名称"]');
    expect(rename?.value).toBe("alpha-imported");

    await click(buttonWithText("导入 2 个账号", dialog ?? document));
    await settle(520);
    expect(mockCommandCountForTest("import_workspace")).toBe(1);
    expect(document.querySelector<HTMLElement>('[role="dialog"]')?.textContent).toContain("恢复已完成");
    expect(window.localStorage.getItem("cloak-picker.groupOrder.v1")).toContain("restored-group");
    expect(window.localStorage.getItem("cloak-picker.accountOrder.v1")).toContain("alpha-imported");
    expect(window.localStorage.getItem("cloak-picker.markPresets.v3")).toContain("迁移标签");
  });

  it("gives account and migration tabs roving keyboard focus with linked panels", async () => {
    const activeTab = document.querySelector<HTMLButtonElement>("#cloak-account-active-tab");
    const trashTab = document.querySelector<HTMLButtonElement>("#cloak-account-trash-tab");
    expect(activeTab?.getAttribute("aria-controls")).toBe("cloak-account-active-panel");
    expect(trashTab?.getAttribute("aria-controls")).toBe("cloak-account-trash-panel");
    expect(document.querySelector("#cloak-account-active-panel[role=\"tabpanel\"]")).not.toBeNull();
    expect(activeTab?.tabIndex).toBe(0);
    expect(trashTab?.tabIndex).toBe(-1);

    activeTab?.focus();
    await pressKeyOn(activeTab as HTMLButtonElement, "ArrowRight");
    expect(document.activeElement).toBe(trashTab);
    expect(trashTab?.getAttribute("aria-selected")).toBe("true");
    expect(trashTab?.tabIndex).toBe(0);
    expect(document.querySelector("#cloak-account-trash-panel[role=\"tabpanel\"]")).not.toBeNull();

    await click(buttonWithText("工作区备份", document.querySelector('[aria-label="工作区工具"]')!));
    const exportTab = document.querySelector<HTMLButtonElement>("#cloak-workspace-export-tab");
    const importTab = document.querySelector<HTMLButtonElement>("#cloak-workspace-import-tab");
    expect(exportTab?.getAttribute("aria-controls")).toBe("cloak-workspace-export-panel");
    expect(importTab?.getAttribute("aria-controls")).toBe("cloak-workspace-import-panel");

    exportTab?.focus();
    await pressKeyOn(exportTab as HTMLButtonElement, "End");
    expect(document.activeElement).toBe(importTab);
    expect(importTab?.getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector("#cloak-workspace-import-panel:not([hidden])")).not.toBeNull();
    await pressKeyOn(importTab as HTMLButtonElement, "Home");
    expect(document.activeElement).toBe(exportTab);
    expect(exportTab?.getAttribute("aria-selected")).toBe("true");
  });

  it("counts workspace passphrases like Rust Unicode scalar values", async () => {
    await click(buttonWithText("工作区备份", document.querySelector('[aria-label="工作区工具"]')!));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const passwords = dialog?.querySelectorAll<HTMLInputElement>('input[type="password"]');

    await inputText(passwords?.[0] as HTMLInputElement, "😀".repeat(6));
    await inputText(passwords?.[1] as HTMLInputElement, "😀".repeat(6));
    expect(buttonWithText("选择位置并导出", dialog ?? document).disabled).toBe(true);

    await inputText(passwords?.[0] as HTMLInputElement, "😀".repeat(12));
    await inputText(passwords?.[1] as HTMLInputElement, "😀".repeat(12));
    expect(buttonWithText("选择位置并导出", dialog ?? document).disabled).toBe(false);
  });

  it("cancels a workspace export without reporting a partial backup", async () => {
    await click(buttonWithText("工作区备份", document.querySelector('[aria-label="工作区工具"]')!));

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const passwords = dialog?.querySelectorAll<HTMLInputElement>('input[type="password"]');
    await inputText(passwords?.[0] as HTMLInputElement, "correct horse battery staple");
    await inputText(passwords?.[1] as HTMLInputElement, "correct horse battery staple");
    await click(buttonWithText("选择位置并导出", dialog ?? document));
    await settle(100);
    await click(buttonWithText("取消操作", dialog ?? document));
    await settle(180);

    expect(mockCommandCountForTest("cancel_workspace_operation")).toBe(1);
    expect(dialog?.textContent).toContain("操作已取消");
    expect(dialog?.textContent).not.toContain("备份已完成");
  });

  it("exposes multi-select with a selected count and applies a batch group move", async () => {
    await click(buttonWithText("多选"));

    const bulkBar = document.querySelector<HTMLElement>(".bulkActionBar");
    expect(bulkBar).not.toBeNull();
    expect(bulkBar?.textContent).toContain("已选 0");
    expect(buttonWithText("操作", bulkBar ?? document).disabled).toBe(true);

    const alpha = accountRow("demo-alpha@example.com");
    const beta = accountRow("demo-beta");
    await click(alpha);
    await click(beta);

    expect(alpha.getAttribute("aria-pressed")).toBe("true");
    expect(beta.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".bulkSelectionCount")?.textContent).toBe("已选 2");
    expect(document.querySelectorAll('.bulkActionButton')).toHaveLength(5);
    expect(Array.from(document.querySelectorAll('.bulkSelectedPreview li > span'), element => element.textContent)).toEqual(["demo-alpha@example.com", "demo-beta"]);

    expect(alpha.querySelector(".accountSelectionCheckbox.checked")).not.toBeNull();

    await act(async () => {
      alpha.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await openContextMenu(alpha);
    await settle(100);
    expect(mockCommandCountForTest("launch_account")).toBe(0);
    expect(document.querySelector('[role="menu"][aria-label="demo-alpha@example.com 账号菜单"]')).toBeNull();

    await click(buttonWithText("操作"));
    const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="批量操作选项"]');
    expect(menu).not.toBeNull();
    expect(menu?.textContent).toContain("2 个账号");
    expect(buttonWithText("移动到分组…", menu ?? document)).toBeTruthy();
    expect(buttonWithText("设置标记…", menu ?? document)).toBeTruthy();
    expect(buttonWithText("移入回收站", menu ?? document)).toBeTruthy();
    expect(buttonWithText("彻底删除…", menu ?? document)).toBeTruthy();

    await click(buttonWithText("移动到分组…", menu ?? document));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("移动 2 个账号");
    await click(buttonWithText("antigravity", dialog ?? document));
    await settle(420);

    expect(mockCommandCountForTest("set_group")).toBe(2);
    expect(document.querySelector(".bulkActionBar")).toBeNull();
    expect(document.querySelector(".successToast")?.textContent).toContain("已将 2 个账号移到“antigravity”");
  });

  it("sets and clears a shared mark across selected accounts", async () => {
    await click(buttonWithText("多选"));
    await click(accountRow("demo-beta"));
    await click(accountRow("demo-gamma-copy"));
    await click(buttonWithText("操作"));
    const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="批量操作选项"]');
    await click(buttonWithText("设置标记…", menu ?? document));

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const input = dialog?.querySelector<HTMLInputElement>(".field input");
    await click(buttonWithText("红色", dialog ?? document));
    await inputText(input as HTMLInputElement, "批量待办");
    await click(buttonWithText("应用到所选账号", dialog ?? document));
    await settle(420);

    expect(mockCommandCountForTest("set_mark")).toBe(2);
    expect(accountRow("demo-beta").textContent).toContain("批量待办");
    expect(accountRow("demo-gamma-copy").textContent).toContain("批量待办");

    await click(buttonWithText("多选"));
    await click(accountRow("demo-beta"));
    await click(accountRow("demo-gamma-copy"));
    await click(buttonWithText("操作"));
    const clearMenu = document.querySelector<HTMLElement>('[role="menu"][aria-label="批量操作选项"]');
    await click(buttonWithText("取消已有标记", clearMenu ?? document));
    await settle(420);

    expect(mockCommandCountForTest("set_mark")).toBe(4);
    expect(accountRow("demo-beta").textContent).not.toContain("批量待办");
    expect(accountRow("demo-gamma-copy").textContent).not.toContain("批量待办");
  });

  it("moves selected active accounts to trash and restores them as a batch", async () => {
    await click(buttonWithText("多选"));
    await click(accountRow("demo-beta"));
    await click(accountRow("demo-gamma-copy"));
    const activeDetail = document.querySelector<HTMLElement>(".detail");
    expect(activeDetail?.textContent).toContain("已选择 2 个账号");
    expect(
      Array.from(activeDetail?.querySelectorAll("button") ?? []).some(
        (button) => button.textContent?.trim() === "删除",
      ),
    ).toBe(false);
    await click(buttonWithText("移入回收站", activeDetail ?? document));

    expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();
    await settle(420);

    expect(mockCommandCountForTest("delete_account")).toBe(2);
    await click(buttonWithText("回收站"));
    await settle(160);
    expect(accountRow("demo-beta")).toBeTruthy();
    expect(accountRow("demo-gamma-copy")).toBeTruthy();

    await click(buttonWithText("多选"));
    await click(accountRow("demo-beta"));
    await click(accountRow("demo-gamma-copy"));
    await click(buttonWithText("操作"));
    const trashMenu = document.querySelector<HTMLElement>('[role="menu"][aria-label="批量操作选项"]');
    expect(buttonWithText("恢复账号", trashMenu ?? document)).toBeTruthy();
    await click(buttonWithText("恢复账号", trashMenu ?? document));
    await settle(420);

    expect(mockCommandCountForTest("restore_account")).toBe(2);
    expect(buttonWithText("活跃").getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector(".successToast")?.textContent).toContain("已恢复 2 个账号");
  });

  it("requires an explicit counted confirmation before permanent batch deletion", async () => {
    await click(buttonWithText("回收站"));
    await settle(140);
    await click(buttonWithText("多选"));
    await click(buttonWithText("全选"));
    expect(document.querySelector(".bulkSelectionCount")?.textContent).toBe("已选 2");

    await click(buttonWithText("操作"));
    const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="批量操作选项"]');
    await click(buttonWithText("彻底删除…", menu ?? document));

    const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]');
    expect(dialog?.textContent).toContain("彻底删除 2 个账号");
    expect(dialog?.textContent).toContain("此操作不可恢复");
    expect(mockCommandCountForTest("permanently_delete_account")).toBe(0);

    await click(buttonWithText("彻底删除", dialog ?? document));
    await settle(620);

    expect(mockCommandCountForTest("account_is_running")).toBe(2);
    expect(mockCommandCountForTest("permanently_delete_account")).toBe(2);
    expect(document.querySelector(".bulkActionBar")).toBeNull();
    expect(document.body.textContent).toContain("回收站为空");
  });

  it("moves a single active account to trash immediately from both deletion entry points", async () => {
    await openContextMenu(accountRow("demo-beta"));
    const menu = document.querySelector('.accountContextMenu')!;
    expect(buttonWithText("彻底删除", menu)).toBeTruthy();
    await click(buttonWithText("移入回收站", menu));
    expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();
    await settle(280);
    expect(mockCommandCountForTest("delete_account")).toBe(1);
    expect(document.querySelector('.accountRow[data-account-name="demo-beta"]')).toBeNull();
    await click(document.querySelector<HTMLElement>('.accountMoreActions > summary')!);
    await click(buttonWithText("移入回收站", document.querySelector('.detailInlineActions')!));
    expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();
    await settle(280);
    expect(mockCommandCountForTest("delete_account")).toBe(2);
    expect(mockCommandCountForTest("permanently_delete_account")).toBe(0);
  });

  it("permanently deletes an active account only after confirmation without first trashing it", async () => {
    await openContextMenu(accountRow("demo-beta"));
    await click(buttonWithText("彻底删除", document.querySelector('.accountContextMenu')!));
    const dialog = document.querySelector('[role="alertdialog"]')!;
    expect(dialog.textContent).toContain("demo-beta");
    expect(document.activeElement?.textContent).toBe("取消");
    expect(mockCommandCountForTest("permanently_delete_account")).toBe(0);
    await click(buttonWithText("取消", dialog));
    expect(accountRow("demo-beta")).toBeTruthy();
    await openContextMenu(accountRow("demo-beta"));
    await click(buttonWithText("彻底删除", document.querySelector('.accountContextMenu')!));
    await click(buttonWithText("彻底删除", document.querySelector('[role="alertdialog"]')!));
    await settle(280);
    expect(mockCommandCountForTest("permanently_delete_account")).toBe(1);
    expect(mockCommandCountForTest("delete_account")).toBe(0);
    expect(document.querySelector('.accountRow[data-account-name="demo-beta"]')).toBeNull();
    expect(accountRow("demo-alpha@example.com")).toBeTruthy();
    expect(document.querySelector('#cloak-account-active-tab')?.getAttribute('aria-selected')).toBe('true');
  });

  it.each([
    ["demo-beta", "活跃 · codex"],
    ["demo-gamma", "回收站 · codex"],
  ])("keeps the searched account %s selected through its context menu and cancelled permanent deletion", async (name, location) => {
    const search = document.querySelector<HTMLInputElement>('input[aria-label="搜索账号"]')!;
    await inputText(search, name);
    await settle(30);
    const row = accountRow(name);
    const list = row.closest<HTMLElement>(".accountList")!;
    list.scrollTop = 24;
    const resultCount = document.querySelectorAll(".accountRow").length;
    const matchPosition = document.querySelector(".accountSearchResultStatus")?.textContent;

    await openContextMenu(row);
    expect(search.value).toBe(name);
    expect(accountRow(name)).toBe(row);
    expect(row.classList.contains("selected")).toBe(true);
    expect(row.hidden).toBe(false);
    expect(row.querySelector(".accountLocationTag")?.textContent).toBe(location);
    expect(document.querySelectorAll(".accountRow")).toHaveLength(resultCount);
    expect(document.querySelector(".accountSearchResultStatus")?.textContent).toBe(matchPosition);
    expect(list.scrollTop).toBe(24);
    expect(document.querySelector(".workbenchAccountHeader h1")?.textContent).toBe(name);

    await click(buttonWithText("彻底删除", document.querySelector(".accountContextMenu")!));
    const dialog = document.querySelector('[role="alertdialog"]')!;
    expect(dialog.textContent).toContain(name);
    expect(accountRow(name)).toBe(row);
    expect(row.classList.contains("selected")).toBe(true);
    expect(search.value).toBe(name);
    expect(mockCommandCountForTest("delete_account")).toBe(0);
    expect(mockCommandCountForTest("permanently_delete_account")).toBe(0);

    await click(buttonWithText("取消", dialog));
    await settle(30);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(document.activeElement).toBe(row);
    expect(search.value).toBe(name);
    expect(accountRow(name)).toBe(row);
    expect(row.classList.contains("selected")).toBe(true);
    expect(document.querySelectorAll(".accountRow")).toHaveLength(resultCount);
    expect(list.scrollTop).toBe(24);
    expect(mockCommandCountForTest("delete_account")).toBe(0);
    expect(mockCommandCountForTest("permanently_delete_account")).toBe(0);
  });

  it("offers confirmed permanent batch deletion directly in the active list", async () => {
    await click(buttonWithText("多选"));
    await click(accountRow("demo-beta"));
    await click(accountRow("demo-gamma-copy"));
    await click(buttonWithText("彻底删除", document.querySelector('.bulkWorkspaceActions')!));
    const dialog = document.querySelector('[role="alertdialog"]')!;
    expect(dialog.textContent).toContain("彻底删除 2 个账号");
    expect(mockCommandCountForTest("permanently_delete_account")).toBe(0);
    await click(buttonWithText("彻底删除", dialog));
    await settle(480);
    expect(mockCommandCountForTest("permanently_delete_account")).toBe(2);
    expect(mockCommandCountForTest("delete_account")).toBe(0);
    expect(accountRow("demo-alpha@example.com")).toBeTruthy();
    expect(document.querySelector('#cloak-account-active-tab')?.getAttribute('aria-selected')).toBe('true');
  });

  it("copies the complete selected account name from the detail heading", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const copyButton = document.querySelector<HTMLButtonElement>(".accountNameCopy");
    expect(copyButton).not.toBeNull();

    await click(copyButton as HTMLButtonElement);
    await settle(0);

    expect(writeText).toHaveBeenCalledWith("demo-alpha@example.com");
    expect(copyButton?.title).toBe("已复制");
    expect(document.querySelector(".accountCopyStatus")?.textContent).toBe(
      "已复制账号 demo-alpha@example.com",
    );
  });

  it("uses the authorized email for display and copy while retaining the storage name", async () => {
    setMockAuthorizedNameForTest("demo-alpha@example.com", "replacement@example.com");
    await click(document.querySelector<HTMLButtonElement>('button[aria-label="重新读取账号列表"]')!);
    await settle(240);

    const row = accountRow("replacement@example.com");
    expect(row.dataset.accountName).toBe("demo-alpha@example.com");
    expect(row.textContent).toContain("replacement@example.com");
    expect(row.textContent).not.toContain("环境：demo-alpha@example.com");
    await click(row);
    expect(document.querySelector(".workbenchAccountHeader h1")?.textContent).toBe("replacement@example.com");

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    await click(document.querySelector<HTMLButtonElement>(".accountNameCopy")!);
    expect(writeText).toHaveBeenCalledWith("replacement@example.com");
    await inputText(document.querySelector<HTMLInputElement>('input[aria-label="搜索账号"]')!, "replacement@");
    expect(document.querySelectorAll(".accountRow")).toHaveLength(1);
    expect(accountRow("replacement@example.com").dataset.accountName).toBe("demo-alpha@example.com");
    failNextMockCommandForAccountForTest("launch_account", "demo-alpha@example.com");
    await click(buttonWithText("启动"));
    await settle(180);
    expect(document.body.textContent).toContain("mock launch_account failed for demo-alpha@example.com");
  });

  it("finishes a second authorization switch without taking back the current selection", async () => {
    const [first, second] = readMockAccountsForTest();
    const oldEmail = "previous@example.com";
    setMockAuthorizedNameForTest(first.name, oldEmail);
    setMockBrokerAccountsForTest([{ key: first.profile_id, email: oldEmail, account_id: "previous", plan_type: "plus", generation: 1,
      expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null,
      cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null }]);
    await click(document.querySelector<HTMLButtonElement>('[aria-label="重新读取账号列表"]')!);
    await click(document.querySelector<HTMLButtonElement>('[aria-label="读取授权状态"]')!);
    await settle(220);
    await click(accountRow(oldEmail));
    await click(buttonWithText("授权与续期"));
    await click(document.querySelector<HTMLButtonElement>('[aria-label="更多授权操作"]')!);
    await click(buttonWithText("切换授权账号"));
    await click(buttonWithText("确认清理并重新授权"));
    await click(accountRow(second.name));
    await act(async () => { await vi.waitFor(() => expect(mockCommandCountForTest("broker_push_account")).toBe(1), { timeout: 2000 }); });
    await settle(200);
    expect(accountRow(first.name).dataset.accountName).toBe(first.name);
    expect(document.querySelector(".accountNameHeading")?.textContent).toBe(second.name);
  });

  it("ellipsizes path rows without truncating the copied path", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const pathValue = Array.from(document.querySelectorAll<HTMLElement>(".infoValue")).find(
      (value) => value.textContent?.includes("/NoTrace Browser/Accounts/demo-alpha@example.com"),
    );
    const copyButton = document.querySelector<HTMLButtonElement>('button[aria-label="复制账号目录"]');
    expect(pathValue?.classList.contains("mono")).toBe(true);
    expect(pathValue?.title).toContain("/tmp/notrace-example/Library/Application Support/NoTrace Browser/Accounts/");
    expect(copyButton).not.toBeNull();

    await click(copyButton as HTMLButtonElement);
    expect(writeText).toHaveBeenCalledWith(
      "/tmp/notrace-example/Library/Application Support/NoTrace Browser/Accounts/demo-alpha@example.com",
    );
    expect(copyButton?.title).toBe("已复制");
  });

  it("opens the group flyout on hover and moves only the right-clicked account", async () => {
    await openContextMenu(accountRow("demo-beta"));
    const menu = document.querySelector('.accountContextMenu')!;
    const move = buttonWithText("移动分组", menu);
    expect(move.getAttribute("aria-haspopup")).toBe("menu");
    expect(menu.querySelectorAll('[role="menuitem"]')).toHaveLength(6);
    expect(buttonWithText("彻底删除", menu)).toBeTruthy();
    expect(document.querySelector('.accountGroupSubmenu')).toBeNull();
    await act(async () => move.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    const submenu = document.querySelector('.accountGroupSubmenu')!;
    expect(submenu).not.toBeNull();
    expect(buttonWithText("codex", submenu).getAttribute("aria-pressed")).toBe("true");
    await click(buttonWithText("antigravity", submenu));
    await settle(240);
    expect(mockCommandCountForTest("set_group")).toBe(1);
    expect(document.querySelector('.accountContextMenu')).toBeNull();
    expect(accountRow("demo-beta").closest('.accountGroup')?.getAttribute('data-account-group')).toBe("antigravity");
    expect(accountRow("demo-alpha@example.com").closest('.accountGroup')?.getAttribute('data-account-group')).toBe("codex");
  });

  it("flips the group flyout at the window edge and supports keyboard return", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
      return this.classList.contains("accountContextMenu") ? new DOMRect(850, 650, 184, 218) : new DOMRect(854, 654, 176, 30);
    });
    await openContextMenu(accountRow("demo-beta"));
    const trigger = buttonWithText("移动分组", document.querySelector('.accountContextMenu')!);
    trigger.focus();
    await pressKeyOn(trigger, "ArrowRight");
    await settle(30);
    const submenu = document.querySelector<HTMLElement>('.accountGroupSubmenu')!;
    expect(submenu.dataset.side).toBe("left");
    expect(Number.parseFloat(submenu.style.left)).toBeGreaterThanOrEqual(8);
    expect(Number.parseFloat(submenu.style.top)).toBeLessThanOrEqual(window.innerHeight - 132 - 8);
    expect(submenu.contains(document.activeElement)).toBe(true);
    await pressKeyOn(document.activeElement as HTMLElement, "ArrowLeft");
    expect(document.querySelector('.accountGroupSubmenu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(document.querySelector('.accountContextMenu')).not.toBeNull();
    await click(buttonWithText("彻底删除", document.querySelector('.accountContextMenu')!));
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(mockCommandCountForTest("permanently_delete_account")).toBe(0);
    await pressKey("Escape");
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it("writes, finds, edits, and clears a multiline note from an account context menu", async () => {
    await openContextMenu(accountRow("demo-beta"));
    const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="demo-beta 账号菜单"]');
    expect(menu).not.toBeNull();
    await click(buttonWithText("写备注", menu ?? document));

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const textarea = dialog?.querySelector<HTMLTextAreaElement>("textarea");
    expect(dialog?.textContent).toContain("备注只保存在这个账号的本地目录中");
    expect(textarea).not.toBeNull();
    await inputText(textarea as HTMLTextAreaElement, "客户偏好日语\n下次确认账单");
    expect(dialog?.querySelector(".fieldCounter")?.textContent).toBe("13/1000");
    await click(buttonWithText("保存备注", dialog ?? document));
    await settle(200);

    expect(mockCommandCountForTest("set_note")).toBe(1);
    expect(accountRow("demo-beta").querySelector(".accountNoteIndicator")?.getAttribute("title")).toBe(
      "客户偏好日语\n下次确认账单",
    );
    expect(document.querySelector(".detail")?.textContent).toContain("客户偏好日语");
    expect(document.querySelector(".detail")?.textContent).toContain("下次确认账单");

    const accountSearch = document.querySelector<HTMLInputElement>('input[type="search"]');
    await inputText(accountSearch as HTMLInputElement, "确认账单");
    await settle(30);
    expect(document.querySelector(".accountSearchResultStatus")?.textContent).toBe("1/1");
    await inputText(accountSearch as HTMLInputElement, "");

    await openContextMenu(accountRow("demo-beta"));
    const editMenu = document.querySelector<HTMLElement>('[role="menu"][aria-label="demo-beta 账号菜单"]');
    await click(buttonWithText("编辑备注", editMenu ?? document));
    const editDialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const editTextarea = editDialog?.querySelector<HTMLTextAreaElement>("textarea");
    expect(editTextarea?.value).toBe("客户偏好日语\n下次确认账单");
    await inputText(editTextarea as HTMLTextAreaElement, "");
    await click(buttonWithText("清除备注", editDialog ?? document));
    await settle(200);

    expect(mockCommandCountForTest("set_note")).toBe(2);
    expect(accountRow("demo-beta").querySelector(".accountNoteIndicator")).toBeNull();
    expect(document.querySelector(".detail")?.textContent).toContain("备注未填写");
  });

  it("also exposes group rename directly from the group context menu", async () => {
    await openContextMenu(groupFilter("codex"));
    const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="codex 分组菜单"]');
    expect(menu).not.toBeNull();
    await click(buttonWithText("重命名分组", menu ?? document));

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.querySelector<HTMLInputElement>(".field input")?.value).toBe("codex");
    expect(buttonWithText("保存名称", dialog ?? document)).toBeTruthy();
  });

  it("renames a group in place across active and deleted accounts", async () => {
    const initialOrder = groupFilterLabels();
    expect(initialOrder).toEqual(["codex", "antigravity", "claude"]);
    const manageDialog = await openManageDialog();
    await click(manageDialog.querySelector<HTMLButtonElement>('[aria-label="重命名分组 codex"]') as HTMLButtonElement);

    const renameDialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const input = renameDialog?.querySelector<HTMLInputElement>(".field input");
    expect(input?.value).toBe("codex");
    await inputText(input as HTMLInputElement, "客户邮箱");
    await click(buttonWithText("保存名称", renameDialog ?? document));
    await settle(520);

    expect(mockCommandCountForTest("set_group")).toBe(3);
    expect(groupFilterLabels()).toEqual(["客户邮箱", "antigravity", "claude"]);
    expect(window.localStorage.getItem("cloak-picker.groupOrder.v1")).toBe(
      '["客户邮箱","antigravity","claude"]',
    );
    const returnedManageDialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(returnedManageDialog?.querySelector('[aria-label="重命名分组 客户邮箱"]')).not.toBeNull();
    expect(returnedManageDialog?.querySelectorAll(".manageRow")).toHaveLength(3);
    await click(buttonWithText("完成", returnedManageDialog ?? document));

    await click(buttonWithText("回收站"));
    await settle(120);
    const deletedAccount = Array.from(document.querySelectorAll<HTMLButtonElement>(".accountRow")).find(
      (row) => row.textContent?.includes("demo-gamma"),
    );
    expect(deletedAccount?.querySelector(".accountLocationTag")?.textContent).toBe("回收站 · 客户邮箱");
  });

  it("rejects a duplicate group name before changing any account", async () => {
    const manageDialog = await openManageDialog();
    await click(manageDialog.querySelector<HTMLButtonElement>('[aria-label="重命名分组 codex"]') as HTMLButtonElement);
    const renameDialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const input = renameDialog?.querySelector<HTMLInputElement>(".field input");
    await inputText(input as HTMLInputElement, "antigravity");
    await click(buttonWithText("保存名称", renameDialog ?? document));
    await settle(30);

    expect(renameDialog?.querySelector('[role="alert"]')?.textContent).toContain("已经存在");
    expect(mockCommandCountForTest("set_group")).toBe(0);
    expect(groupFilterLabels()).toEqual(["codex", "antigravity", "claude"]);
  });

  it("adds, renames, and removes custom label shortcuts without editing accounts", async () => {
    const dialog = await openManageDialog("管理标签");
    expect(buttonWithText("标签", dialog).getAttribute("aria-selected")).toBe("true");
    expect(dialog.textContent).toContain("可只删除标签，或彻底删除账号及标签");
    expect(dialog.querySelector('[aria-label="删除标签 Plus"]')).not.toBeNull();

    const newLabelInput = dialog.querySelector<HTMLInputElement>('input[aria-label="新标签名称"]');
    await inputText(newLabelInput as HTMLInputElement, "工作");
    await click(buttonWithText("新增标签", dialog));
    expect(window.localStorage.getItem("cloak-picker.markPresets.v3")).toBe('["工作"]');

    await click(dialog.querySelector<HTMLButtonElement>('[aria-label="重命名标签 工作"]') as HTMLButtonElement);
    const renameInput = dialog.querySelector<HTMLInputElement>('[aria-label="标签 工作 的新名称"]');
    await inputText(renameInput as HTMLInputElement, "待办");
    await click(dialog.querySelector<HTMLButtonElement>('[aria-label="保存标签 工作"]') as HTMLButtonElement);
    expect(window.localStorage.getItem("cloak-picker.markPresets.v3")).toBe('["待办"]');

    await click(dialog.querySelector<HTMLButtonElement>('[aria-label="删除标签 待办"]') as HTMLButtonElement);
    const confirmation = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(confirmation.textContent).toContain("目前没有关联账号");
    await click(buttonWithText("只删除标签", confirmation));
    await settle(240);
    expect(window.localStorage.getItem("cloak-picker.markPresets.v3")).toBe("[]");
    expect(mockCommandCountForTest("set_mark")).toBe(0);
  });

  it("shows all tag members and counts independently of the main search and navigates without launching", async () => {
    const markDialog = await openMarkDialog("demo-beta");
    await inputText(markDialog.querySelector<HTMLInputElement>(".field input")!, "待检查");
    await click(buttonWithText("保存标记", markDialog));
    await settle(180);
    const search = document.querySelector<HTMLInputElement>('input[aria-label="搜索账号"]')!;
    await inputText(search, "missing-account");
    expect(document.querySelectorAll(".accountRow")).toHaveLength(0);

    const dialog = await openManageDialog("管理标签");
    const tagRow = dialog.querySelector<HTMLElement>('[data-tag-label="待检查"]')!;
    expect(tagRow.textContent).toContain("2 个账号 · 活跃 1 · 回收站 1");
    expect(tagRow.querySelector('[aria-label="删除标签 待检查"]')).not.toBeNull();
    const toggle = tagRow.querySelector<HTMLButtonElement>('.manageTagToggle')!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const panel = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(panel.hidden).toBe(true);
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(panel.hidden).toBe(false);
    expect(Array.from(panel.querySelectorAll(".manageTagAccount > span"), (node) => node.textContent).sort()).toEqual([
      "demo-beta", "demo-gamma",
    ]);
    expect(panel.textContent).toContain("活跃 · codex");
    expect(panel.textContent).toContain("回收站 · codex");
    await click(panel.querySelector<HTMLButtonElement>('button[aria-label="查看账号 demo-gamma"]')!);
    await settle(40);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector(".workbenchAccountHeader h1")?.textContent).toBe("demo-gamma");
    expect(document.querySelector('#cloak-account-trash-tab')?.getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector('#workbench-account-tab')?.getAttribute("aria-selected")).toBe("true");
    expect(search.value).toBe("");
    expect(document.activeElement).toBe(accountRow("demo-gamma"));

    const activeDialog = await openManageDialog("管理标签");
    await click(activeDialog.querySelector<HTMLButtonElement>('[aria-label="查看标签 待检查 的账号"]')!);
    await click(activeDialog.querySelector<HTMLButtonElement>('[aria-label="查看账号 demo-beta"]')!);
    await settle(40);
    expect(document.querySelector(".workbenchAccountHeader h1")?.textContent).toBe("demo-beta");
    expect(document.querySelector('#cloak-account-active-tab')?.getAttribute("aria-selected")).toBe("true");
    expect(mockCommandCountForTest("launch_account")).toBe(0);
    expect(mockCommandCountForTest("login_account_auth")).toBe(0);
    expect(mockCommandCountForTest("restore_account")).toBe(0);
    expect(mockCommandCountForTest("set_mark")).toBe(1);
  });

  it("removes a used tag from every account without deleting accounts", async () => {
    const markDialog = await openMarkDialog("demo-beta");
    await inputText(markDialog.querySelector<HTMLInputElement>(".field input")!, "待检查");
    await click(buttonWithText("保存标记", markDialog));
    await settle(180);
    const before = readMockAccountsForTest();
    const dialog = await openManageDialog("管理标签");
    const presetInput = dialog.querySelector<HTMLInputElement>('[aria-label="新标签名称"]')!;
    await inputText(presetInput, "待检查");
    await click(buttonWithText("新增标签", dialog));
    await click(dialog.querySelector<HTMLButtonElement>('[aria-label="查看标签 自用 的账号"]')!);
    const empty = dialog.querySelector<HTMLElement>('[data-tag-label="自用"]')!;
    expect(empty.textContent).toContain("0 个账号 · 活跃 0 · 回收站 0");
    expect(empty.textContent).toContain("尚无账号使用此标签");
    expect(empty.querySelector('.manageTagAccount')).toBeNull();
    await click(dialog.querySelector<HTMLButtonElement>('[aria-label="查看标签 待检查 的账号"]')!);
    expect(empty.querySelector('.manageTagAccounts')).toBeNull();
    await click(dialog.querySelector<HTMLButtonElement>('[aria-label="删除标签 待检查"]')!);
    const confirmation = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(confirmation.textContent).toContain("2 个账号");
    expect(confirmation.textContent).toContain("不会删除账号");
    await click(buttonWithText("取消", confirmation));
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(readMockAccountsForTest()).toEqual(before);
    expect(document.querySelector('[data-tag-label="待检查"]')?.textContent).toContain("2 个账号");
    await click(document.querySelector<HTMLButtonElement>('[aria-label="删除标签 待检查"]')!);
    const secondConfirmation = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    await click(buttonWithText("只删除标签", secondConfirmation));
    await settle(420);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    const remaining = document.querySelector<HTMLElement>('[data-tag-label="待检查"]');
    expect(remaining).toBeNull();
    expect(window.localStorage.getItem("cloak-picker.markPresets.v3")).toBe("[]");
    expect(mockCommandCountForTest("set_mark")).toBe(3);
    expect(mockCommandCountForTest("delete_account")).toBe(0);
    expect(mockCommandCountForTest("permanently_delete_account")).toBe(0);
    expect(mockCommandCountForTest("restore_account")).toBe(0);
    expect(mockCommandCountForTest("launch_account")).toBe(0);
    expect(mockCommandCountForTest("login_account_auth")).toBe(0);
    expect(readMockAccountsForTest()).toEqual(before.map((account) => account.mark_note === "待检查"
      ? { ...account, marked: false, mark_note: null, mark_color: null }
      : account));
    expect(document.querySelector('.accountRow[data-account-name="demo-beta"]')).toBeTruthy();
    await click(buttonWithText("完成", document.querySelector('[role="dialog"]')!));
    await click(buttonWithText("回收站"));
    await settle(80);
    expect(document.querySelector('.accountRow[data-account-name="demo-gamma"]')).toBeTruthy();
  });

  it("offers permanent account-and-tag deletion as a separate second-confirmed action", async () => {
    const markDialog = await openMarkDialog("demo-beta");
    await inputText(markDialog.querySelector<HTMLInputElement>(".field input")!, "待检查");
    await click(buttonWithText("保存标记", markDialog));
    await settle(180);
    const dialog = await openManageDialog("管理标签");
    const tagRow = dialog.querySelector<HTMLElement>('[data-tag-label="待检查"]')!;
    await click(tagRow.querySelector<HTMLButtonElement>('[aria-label="删除标签 待检查"]')!);
    const firstConfirmation = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(firstConfirmation.textContent).toContain("不会删除账号");
    await click(buttonWithText("删除账号及标签…", firstConfirmation));
    const permanentConfirmation = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(permanentConfirmation.textContent).toContain("彻底删除账号及标签");
    expect(permanentConfirmation.textContent).toContain("2 个账号");
    expect(permanentConfirmation.textContent).toContain("此操作不可恢复");
    expect(mockCommandCountForTest("permanently_delete_account")).toBe(0);
    await click(buttonWithText("取消", permanentConfirmation));
    expect(document.querySelector<HTMLElement>('[role="alertdialog"]')?.textContent).toContain("不会删除账号");
    await click(buttonWithText("删除账号及标签…", document.querySelector('[role="alertdialog"]')!));
    const secondPermanentConfirmation = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    await click(buttonWithText("彻底删除账号及标签", secondPermanentConfirmation));
    await settle(520);
    expect(mockCommandCountForTest("account_is_running")).toBe(2);
    expect(mockCommandCountForTest("permanently_delete_account")).toBe(2);
    expect(mockCommandCountForTest("delete_account")).toBe(0);
    expect(document.querySelector('.accountRow[data-account-name="demo-beta"]')).toBeNull();
    await click(buttonWithText("回收站"));
    await settle(100);
    expect(document.querySelector('.accountRow[data-account-name="demo-gamma"]')).toBeNull();
    expect(document.querySelector('[data-tag-label="待检查"]')).toBeNull();
  });

  it("blocks permanent account-and-tag deletion while any tagged account is running", async () => {
    const markDialog = await openMarkDialog("demo-beta");
    await inputText(markDialog.querySelector<HTMLInputElement>(".field input")!, "待检查");
    await click(buttonWithText("保存标记", markDialog));
    await settle(180);
    const dialog = await openManageDialog("管理标签");
    await click(dialog.querySelector<HTMLButtonElement>('[aria-label="删除标签 待检查"]')!);
    const first = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    await click(buttonWithText("删除账号及标签…", first));
    setMockRunningAccountForTest("demo-beta");
    await click(buttonWithText("彻底删除账号及标签", document.querySelector('[role="alertdialog"]')!));
    await settle(300);
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("请先关闭正在运行的账号");
    expect(mockCommandCountForTest("permanently_delete_account")).toBe(0);
    expect(readMockAccountsForTest().some(account => account.name === "demo-beta")).toBe(true);
  });

  it("rolls back every changed account when removing a tag fails", async () => {
    const markDialog = await openMarkDialog("demo-beta");
    await inputText(markDialog.querySelector<HTMLInputElement>(".field input")!, "待检查");
    await click(buttonWithText("保存标记", markDialog));
    await settle(180);
    const before = readMockAccountsForTest();
    const dialog = await openManageDialog("管理标签");
    await inputText(dialog.querySelector<HTMLInputElement>('[aria-label="新标签名称"]')!, "待检查");
    await click(buttonWithText("新增标签", dialog));
    const tagRow = dialog.querySelector<HTMLElement>('[data-tag-label="待检查"]')!;
    await click(tagRow.querySelector<HTMLButtonElement>('[aria-label="删除标签 待检查"]')!);
    failNextMockCommandForAccountForTest("set_mark", "demo-gamma");
    const confirmation = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    await click(buttonWithText("只删除标签", confirmation));
    await settle(600);
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("已恢复本轮账号的原标签与颜色");
    expect(readMockAccountsForTest()).toEqual(before);
    expect(window.localStorage.getItem("cloak-picker.markPresets.v3")).toBe('["待检查"]');
    await click(buttonWithText("取消", document.querySelector('[role="alertdialog"]')!));
    expect(document.querySelector('[data-tag-label="待检查"]')?.textContent).toContain("2 个账号");
    expect(mockCommandCountForTest("delete_account")).toBe(0);
    expect(mockCommandCountForTest("permanently_delete_account")).toBe(0);
  });

  it("deletes account-only and default tags without resurrecting them on reopen", async () => {
    const before = readMockAccountsForTest();
    let dialog = await openManageDialog("管理标签");
    await click(dialog.querySelector<HTMLButtonElement>('[aria-label="删除标签 待检查"]')!);
    await click(buttonWithText("只删除标签", document.querySelector('[role="alertdialog"]')!));
    await settle(340);
    expect(document.querySelector('[data-tag-label="待检查"]')).toBeNull();
    expect(readMockAccountsForTest()).toEqual(before.map(account => account.mark_note === "待检查"
      ? { ...account, marked: false, mark_note: null, mark_color: null } : account));
    await click(document.querySelector<HTMLButtonElement>('[aria-label="删除标签 Plus"]')!);
    await click(buttonWithText("只删除标签", document.querySelector('[role="alertdialog"]')!));
    await settle(240);
    expect(window.localStorage.getItem("cloak-picker.markPresets.hidden.v1")).toBe('["Plus"]');
    await click(buttonWithText("完成", document.querySelector('[role="dialog"]')!));
    dialog = await openManageDialog("管理标签");
    expect(dialog.querySelector('[data-tag-label="Plus"]')).toBeNull();
    expect(dialog.querySelector('[data-tag-label="自用"]')).not.toBeNull();
    await inputText(dialog.querySelector<HTMLInputElement>('[aria-label="新标签名称"]')!, "Plus");
    await click(buttonWithText("新增标签", dialog));
    expect(dialog.querySelector('[data-tag-label="Plus"]')).not.toBeNull();
    expect(window.localStorage.getItem("cloak-picker.markPresets.hidden.v1")).toBe("[]");
    expect(mockCommandCountForTest("delete_account")).toBe(0);
    expect(mockCommandCountForTest("permanently_delete_account")).toBe(0);
  });

  it("updates confirmation without writing when tag members change after opening", async () => {
    const dialog = await openManageDialog("管理标签");
    await click(dialog.querySelector<HTMLButtonElement>('[aria-label="删除标签 待检查"]')!);
    const before = readMockAccountsForTest();
    setMockMarkForTest("demo-beta", "待检查", "blue");
    setMockMarkForTest("demo-gamma", "新标签", "red");
    await click(buttonWithText("只删除标签", document.querySelector('[role="alertdialog"]')!));
    await settle(140);
    expect(document.querySelector('[role="alertdialog"] [role="alert"]')?.textContent).toContain("标签成员已变化");
    expect(mockCommandCountForTest("set_mark")).toBe(0);
    await click(buttonWithText("只删除标签", document.querySelector('[role="alertdialog"]')!));
    await settle(340);
    const after = readMockAccountsForTest();
    expect(after.find(account => account.name === "demo-beta")?.marked).toBe(false);
    expect(after.find(account => account.name === "demo-gamma")).toEqual({
      ...before.find(account => account.name === "demo-gamma"), marked: true, mark_note: "新标签", mark_color: "red",
    });
    expect(mockCommandCountForTest("set_mark")).toBe(1);
  });

  it("keeps the confirmation and all accounts unchanged if member lookup fails", async () => {
    const dialog = await openManageDialog("管理标签");
    await click(dialog.querySelector<HTMLButtonElement>('[aria-label="删除标签 待检查"]')!);
    const before = readMockAccountsForTest();
    failNextMockCommandForTest("list_accounts");
    await click(buttonWithText("只删除标签", document.querySelector('[role="alertdialog"]')!));
    await settle(240);
    expect(document.querySelector('[role="alertdialog"] [role="alert"]')?.textContent).toContain("尚未修改任何账号");
    expect(readMockAccountsForTest()).toEqual(before);
    expect(mockCommandCountForTest("set_mark")).toBe(0);
  });

  it("rolls back account tags if shortcut persistence fails", async () => {
    const dialog = await openManageDialog("管理标签");
    await click(dialog.querySelector<HTMLButtonElement>('[aria-label="删除标签 待检查"]')!);
    const before = readMockAccountsForTest();
    const originalSet = window.localStorage.setItem.bind(window.localStorage);
    vi.spyOn(window.localStorage, "setItem").mockImplementation((key, value) => {
      if (key === "cloak-picker.markPresets.v3") throw new Error("storage unavailable");
      originalSet(key, value);
    });
    await click(buttonWithText("只删除标签", document.querySelector('[role="alertdialog"]')!));
    await settle(440);
    expect(document.querySelector('[role="alertdialog"] [role="alert"]')?.textContent).toContain("无法保存标签列表");
    expect(readMockAccountsForTest()).toEqual(before);
    expect(window.localStorage.getItem("cloak-picker.markPresets.hidden.v1")).toBeNull();
    expect(mockCommandCountForTest("permanently_delete_account")).toBe(0);
  });

  it("shows the full email and leaves empty color-only marks out of named tag membership", async () => {
    const markDialog = await openMarkDialog("demo-alpha@example.com");
    await inputText(markDialog.querySelector<HTMLInputElement>(".field input")!, "自用");
    await click(buttonWithText("保存标记", markDialog));
    await settle(180);
    const dialog = await openManageDialog("管理标签");
    await click(dialog.querySelector<HTMLButtonElement>('[aria-label="查看标签 自用 的账号"]')!);
    const list = dialog.querySelector<HTMLElement>('ul[aria-label="标签 自用 的账号"]')!;
    expect(list.querySelector(".manageTagAccount > span")?.textContent).toBe("demo-alpha@example.com");
    expect(dialog.querySelector('[data-tag-label="自用"]')?.textContent).toContain("1 个账号 · 活跃 1 · 回收站 0");
    expect(dialog.querySelector('[data-tag-label=""]')).toBeNull();
  });

  it("reveals a collapsed group when navigating from tag management", async () => {
    const markDialog = await openMarkDialog("demo-beta");
    await click(buttonWithText("自用", markDialog));
    await settle(180);
    await click(buttonWithText("全部", document.querySelector('.groupFilter')!));
    expect(document.querySelector('[data-account-group="codex"]')?.classList.contains("collapsed")).toBe(true);
    const dialog = await openManageDialog("管理标签");
    await click(dialog.querySelector<HTMLButtonElement>('[aria-label="查看标签 自用 的账号"]')!);
    await click(dialog.querySelector<HTMLButtonElement>('[aria-label="查看账号 demo-beta"]')!);
    await settle(40);
    expect(window.localStorage.getItem("cloak-picker.collapsedGroups.v1")).not.toContain("codex");
    expect(accountRow("demo-beta").hidden).toBe(false);
    expect(document.activeElement).toBe(accountRow("demo-beta"));
  });

  it("creates an account in a newly named group from the create dialog", async () => {
    const initialGroupOrder = groupFilterLabels();
    await click(buttonWithText("新建"));

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const accountNameInput = dialog?.querySelector<HTMLInputElement>(".field input");
    expect(accountNameInput).not.toBeNull();
    await inputText(accountNameInput as HTMLInputElement, "work-client");

    await click(buttonWithText("新建分组", dialog ?? document));
    const groupNameInput = dialog?.querySelector<HTMLInputElement>('input[aria-label="新分组名称"]');
    expect(groupNameInput).not.toBeNull();
    expect(document.activeElement).toBe(groupNameInput);
    await inputText(groupNameInput as HTMLInputElement, "client-a");

    await click(buttonWithText("创建账号", dialog ?? document));
    await settle(220);

    expect(mockCommandCountForTest("create_account")).toBe(1);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(groupFilterLabels()).toEqual([...initialGroupOrder, "client-a"]);
    const createdRow = accountRow("work-client");
    expect(createdRow.classList.contains("selected")).toBe(true);
    expect(document.querySelector(".workbenchAccountHeader h1")?.textContent).toBe("work-client");
    expect(buttonWithText("启动", document.querySelector(".workbenchAccountHeader") as HTMLElement)).toBeTruthy();
  });

  it("defaults new accounts to the codex group", async () => {
    await click(groupFilter("antigravity"));
    await click(buttonWithText("新建"));

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialogGroupOption(dialog as HTMLElement, "codex").getAttribute("aria-pressed")).toBe("true");
    expect(dialogGroupOption(dialog as HTMLElement, "antigravity").getAttribute("aria-pressed")).toBe("false");
  });

  it("keeps the existing group order when creating an account inside a group", async () => {
    const initialGroupOrder = groupFilterLabels();
    await click(buttonWithText("新建"));

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const accountNameInput = dialog?.querySelector<HTMLInputElement>(".field input");
    expect(accountNameInput).not.toBeNull();
    await inputText(accountNameInput as HTMLInputElement, "work-client");
    await click(buttonWithText("antigravity", dialog ?? document));

    await click(buttonWithText("创建账号", dialog ?? document));
    await settle(220);

    expect(mockCommandCountForTest("create_account")).toBe(1);
    expect(groupFilterLabels()).toEqual(initialGroupOrder);
  });

  it("creates a standalone empty group without requiring an account name", async () => {
    await click(buttonWithText("新建"));

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    await click(buttonWithText("新建分组", dialog ?? document));
    const groupNameInput = dialog?.querySelector<HTMLInputElement>('input[aria-label="新分组名称"]');
    expect(groupNameInput).not.toBeNull();
    await inputText(groupNameInput as HTMLInputElement, "注册邮箱");

    await click(buttonWithText("创建分组", dialog ?? document));
    await settle(30);

    expect(mockCommandCountForTest("create_account")).toBe(0);
    expect(buttonWithText("注册邮箱", dialog ?? document).getAttribute("aria-pressed")).toBe("true");
    await click(buttonWithText("取消", dialog ?? document));
    const groupFilter = document.querySelector<HTMLElement>('[data-group-label="注册邮箱"]');
    expect(groupFilter?.querySelector("small")?.textContent).toBe("0");
    expect(groupFilterLabels().at(-1)).toBe("注册邮箱");
  });

  it("reorders wrapped group choices in the create dialog and keeps selection separate", async () => {
    await click(buttonWithText("新建"));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("拖动手柄排序");
    expect(dialogGroupLabels(dialog as HTMLElement)).toEqual(["未分组", "codex", "antigravity", "claude"]);

    const codexOption = dialogGroupOption(dialog as HTMLElement, "codex");
    await click(codexOption);
    expect(codexOption.getAttribute("aria-pressed")).toBe("true");
    const handle = codexOption.querySelector<HTMLElement>(".groupOptionDragHandle");
    const claudeOption = dialogGroupOption(dialog as HTMLElement, "claude");
    expect(handle).not.toBeNull();
    mockDialogGroupGeometry(dialog as HTMLElement);
    vi.mocked(document.elementFromPoint).mockReturnValue(claudeOption);

    await dispatchPointer(handle as HTMLElement, "pointerdown", 130, 25);
    await dispatchPointer(handle as HTMLElement, "pointermove", 100, 65);
    await settle(30);

    expect(document.querySelector(".groupPickerDragPreview")).not.toBeNull();
    expect(codexOption.classList.contains("dragOrigin")).toBe(true);
    expect(claudeOption.dataset.dropEdge).toBe("after");
    expect(dialogGroupLabels(dialog as HTMLElement)).toEqual(["未分组", "antigravity", "claude", "codex"]);
    expect(dialogGroupOption(dialog as HTMLElement, "codex").getAttribute("aria-pressed")).toBe("true");

    await dispatchPointer(handle as HTMLElement, "pointerup", 100, 65);
    await settle(30);

    expect(document.querySelector(".groupPickerDragPreview")).toBeNull();
    expect(dialogGroupLabels(dialog as HTMLElement)).toEqual(["未分组", "antigravity", "claude", "codex"]);
    expect(groupFilterLabels()).toEqual(["未分组", "antigravity", "claude", "codex"]);
    expect(window.localStorage.getItem("cloak-picker.groupOrder.v1")).toBe(
      '["未分组","antigravity","claude","codex"]',
    );
  });

  it("keeps short handle movements harmless and offers keyboard sorting in the create dialog", async () => {
    await click(buttonWithText("新建"));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const codexOption = dialogGroupOption(dialog as HTMLElement, "codex");
    const handle = codexOption.querySelector<HTMLElement>(".groupOptionDragHandle");
    expect(handle).not.toBeNull();
    expect(codexOption.getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowLeft Alt+ArrowRight");
    mockDialogGroupGeometry(dialog as HTMLElement);

    await dispatchPointer(handle as HTMLElement, "pointerdown", 130, 25);
    await dispatchPointer(handle as HTMLElement, "pointermove", 135, 25);
    expect(document.querySelector(".groupPickerDragPreview")).toBeNull();
    await dispatchPointer(handle as HTMLElement, "pointerup", 135, 25);
    expect(dialogGroupLabels(dialog as HTMLElement)).toEqual(["未分组", "codex", "antigravity", "claude"]);

    await pressKeyOn(codexOption, "ArrowRight", false, true);
    await settle(30);
    expect(dialogGroupLabels(dialog as HTMLElement)).toEqual(["未分组", "antigravity", "codex", "claude"]);
    expect(window.localStorage.getItem("cloak-picker.groupOrder.v1")).toBe(
      '["未分组","antigravity","codex","claude"]',
    );
    expect(dialog?.querySelector('[role="status"]')?.textContent).toContain("codex 分组已移至第 3 位");
  });

  it("keeps a manually arranged group order when moving an account into a group", async () => {
    const claudeGroup = groupFilter("claude");
    const codexGroup = groupFilter("codex");
    mockGroupFilterGeometry();
    vi.mocked(document.elementFromPoint).mockReturnValue(codexGroup);
    const handle = claudeGroup.querySelector<HTMLElement>(".groupDragHandle");
    expect(handle).not.toBeNull();
    await dispatchPointer(handle as HTMLElement, "pointerdown", 280, 25);
    await dispatchPointer(handle as HTMLElement, "pointermove", 30, 25);
    await dispatchPointer(handle as HTMLElement, "pointerup", 30, 25);
    await settle(30);

    const initialGroupOrder = groupFilterLabels();
    expect(initialGroupOrder).toEqual(["claude", "codex", "antigravity"]);
    await openContextMenu(accountRow("demo-alpha@example.com"));

    const menu = document.querySelector<HTMLElement>('[role="menu"]');
    expect(menu).not.toBeNull();
    await click(buttonWithText("移动分组", menu ?? document));
    await click(buttonWithText("antigravity", document.querySelector('.accountGroupSubmenu')!));
    await settle(220);

    expect(mockCommandCountForTest("set_group")).toBe(1);
    expect(groupFilterLabels()).toEqual(initialGroupOrder);
  });

  it("starts group dragging only from the handle and only after deliberate movement", async () => {
    const codexGroup = groupFilter("codex");
    const claudeGroup = groupFilter("claude");
    const handle = codexGroup.querySelector<HTMLElement>(".groupDragHandle");
    expect(handle).not.toBeNull();
    mockGroupFilterGeometry();
    vi.mocked(document.elementFromPoint).mockReturnValue(claudeGroup);

    await dispatchPointer(codexGroup, "pointerdown", 20, 25);
    await dispatchPointer(codexGroup, "pointermove", 300, 25);
    await dispatchPointer(codexGroup, "pointerup", 300, 25);
    expect(groupFilterLabels()).toEqual(["codex", "antigravity", "claude"]);

    await dispatchPointer(handle as HTMLElement, "pointerdown", 20, 25);
    expect(codexGroup.classList.contains("pressed")).toBe(true);
    expect(document.querySelector(".groupDragPreview")).toBeNull();
    await dispatchPointer(handle as HTMLElement, "pointermove", 25, 25);
    expect(document.querySelector(".groupDragPreview")).toBeNull();
    expect(groupFilterLabels()).toEqual(["codex", "antigravity", "claude"]);

    await dispatchPointer(handle as HTMLElement, "pointercancel", 25, 25);
  });

  it("lets group chips glide into every insertion slot, including after the last group", async () => {
    const codexGroup = groupFilter("codex");
    const claudeGroup = groupFilter("claude");
    const handle = codexGroup.querySelector<HTMLElement>(".groupDragHandle");
    expect(handle).not.toBeNull();
    mockGroupFilterGeometry();
    vi.mocked(document.elementFromPoint).mockReturnValue(claudeGroup);

    await dispatchPointer(handle as HTMLElement, "pointerdown", 20, 25);
    await dispatchPointer(handle as HTMLElement, "pointermove", 315, 25);
    await settle(30);

    expect(document.querySelector(".groupDragPreview")).not.toBeNull();
    expect(codexGroup.classList.contains("dragOrigin")).toBe(true);
    expect(claudeGroup.dataset.dropEdge).toBe("after");
    expect(groupFilterLabels()).toEqual(["antigravity", "claude", "codex"]);

    // Live reordering moves the hidden source placeholder under the pointer.
    // Releasing without another pointer move must keep the last valid slot,
    // rather than resolving again against the layout caused by that slot.
    vi.mocked(document.elementFromPoint).mockReturnValue(document.querySelector<HTMLElement>(".groupFilter"));
    vi.mocked(codexGroup.getBoundingClientRect).mockReturnValue(new DOMRect(230, 10, 100, 30));
    vi.mocked(groupFilter("antigravity").getBoundingClientRect).mockReturnValue(new DOMRect(230, 50, 100, 30));
    vi.mocked(claudeGroup.getBoundingClientRect).mockReturnValue(new DOMRect(10, 50, 100, 30));
    await dispatchPointer(handle as HTMLElement, "pointerup", 315, 25);
    await settle(30);
    expect(document.querySelector(".groupDragPreview")).toBeNull();
    expect(groupFilterLabels()).toEqual(["antigravity", "claude", "codex"]);
    expect(window.localStorage.getItem("cloak-picker.groupOrder.v1")).toBe(
      '["antigravity","claude","codex"]',
    );
  });

  it("offers a keyboard alternative for arranging groups", async () => {
    const codexButton = groupFilter("codex").querySelector<HTMLButtonElement>(".groupFilterSelect");
    expect(codexButton).not.toBeNull();
    expect(codexButton?.getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowLeft Alt+ArrowRight");

    await pressKeyOn(codexButton as HTMLButtonElement, "ArrowRight", false, true);
    await settle(30);

    expect(groupFilterLabels()).toEqual(["antigravity", "codex", "claude"]);
    expect(document.querySelector('.visuallyHidden[role="status"]')?.textContent).toContain("codex 分组已移至第 2 位");
  });

  it("reorders accounts without the native drag ghost and keeps a keyboard alternative", async () => {
    const alpha = accountRow("demo-alpha@example.com");
    expect(alpha.getAttribute("draggable")).toBeNull();
    expect(alpha.getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowUp Alt+ArrowDown");
    expect(alpha.querySelector(".dragHandle")?.getAttribute("title")).toBe("拖动调整顺序或移动分组");

    await pressKeyOn(alpha, "ArrowDown", false, true);
    await settle(30);

    const codexNames = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-account-group="codex"] > .accountRow'),
    ).map((row) => row.querySelector(".accountTitle strong")?.textContent);
    expect(codexNames).toEqual(["demo-beta", "demo-alpha@example.com"]);
    expect(window.localStorage.getItem("cloak-picker.accountOrder.v1")).toContain(
      '"demo-beta","demo-alpha@example.com"',
    );
    expect(document.querySelector('.visuallyHidden[role="status"]')?.textContent).toContain("已移至第 2 位");
  });

  it("moves the placeholder with the pointer, accepts a row gap, and commits the drop", async () => {
    const alpha = accountRow("demo-alpha@example.com");
    const beta = accountRow("demo-beta");
    const group = beta.closest<HTMLElement>("[data-account-group]");
    const handle = alpha.querySelector<HTMLElement>(".dragHandle");
    expect(handle).not.toBeNull();
    expect(group).not.toBeNull();
    vi.spyOn(alpha, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 10, 280, 50));
    vi.spyOn(beta, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 70, 280, 50));
    vi.mocked(document.elementFromPoint).mockReturnValue(beta);

    await dispatchPointer(handle as HTMLElement, "pointerdown", 22, 25);
    await dispatchPointer(alpha, "pointermove", 22, 108);
    await settle(30);

    expect(document.querySelectorAll(".accountDragPreview")).toHaveLength(1);
    expect(alpha.classList.contains("dragOrigin")).toBe(true);
    expect(alpha.hidden).toBe(true);
    expect(document.querySelectorAll(".accountDropPlaceholder")).toHaveLength(1);

    // Releasing over the space between rows must retain the nearest insertion
    // slot instead of clearing the destination and silently cancelling.
    vi.mocked(document.elementFromPoint).mockReturnValue(group);
    await dispatchPointer(alpha, "pointermove", 22, 128);
    await settle(30);
    expect(document.querySelectorAll(".accountDropPlaceholder")).toHaveLength(1);

    await dispatchPointer(alpha, "pointerup", 22, 128);
    await settle(30);

    expect(document.querySelector(".accountDragPreview")).toBeNull();
    const codexNames = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-account-group="codex"] > .accountRow'),
    ).map((row) => row.querySelector(".accountTitle strong")?.textContent);
    expect(codexNames).toEqual(["demo-beta", "demo-alpha@example.com"]);
  });

  it("explains that the account name is required instead of ignoring create", async () => {
    await click(buttonWithText("新建"));

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    await click(buttonWithText("新建分组", dialog ?? document));
    const groupNameInput = dialog?.querySelector<HTMLInputElement>('input[aria-label="新分组名称"]');
    expect(groupNameInput).not.toBeNull();
    await inputText(groupNameInput as HTMLInputElement, "注册邮箱");

    await click(buttonWithText("创建账号", dialog ?? document));
    await settle(30);

    const accountNameInput = dialog?.querySelector<HTMLInputElement>(".field input");
    expect(dialog?.querySelector('[role="alert"]')?.textContent).toBe("请输入账号名称。");
    expect(accountNameInput?.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(accountNameInput);
    expect(mockCommandCountForTest("create_account")).toBe(0);
  });

  it("applies the built-in Plus mark with one click", async () => {
    const dialog = await openMarkDialog("demo-beta");
    expect(buttonWithText("Plus", dialog)).toBeTruthy();
    expect(buttonWithText("自用", dialog)).toBeTruthy();
    expect(Array.from(dialog.querySelectorAll(".markColorOption")).map((option) => option.textContent?.trim())).toEqual([
      "绿色",
      "蓝色",
      "红色",
    ]);
    expect(dialog.querySelector('button[aria-label="使用绿色"]')?.getAttribute("aria-checked")).toBe("true");
    expect(dialog.querySelector('button[aria-label="使用快捷标记 Plus，采用当前绿色，立即保存"]')).not.toBeNull();

    await click(buttonWithText("Plus", dialog));
    await settle(180);

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(mockCommandCountForTest("set_mark")).toBe(1);
    const mark = accountRow("demo-beta").querySelector<HTMLElement>(".accountMark");
    expect(mark?.getAttribute("aria-label")).toBe("标记：Plus，颜色：绿色");
    expect(mark?.style.getPropertyValue("--mark-solid")).toBe("#1a8f4b");

    const reopened = await openMarkDialog("demo-beta");
    expect(reopened.querySelector<HTMLInputElement>(".field input")?.value).toBe("Plus");
    expect(reopened.querySelector('button[aria-label="使用快捷标记 Plus，采用当前绿色，立即保存"]')).not.toBeNull();
    expect(reopened.querySelector('button[aria-label^="修改 Plus 的颜色"]')).toBeNull();
  });

  it("uses an explicitly selected color when applying a permanently blue quick mark", async () => {
    const dialog = await openMarkDialog("demo-beta");
    const quickMark = buttonWithText("Plus", dialog);
    expect(quickMark.querySelector(".markPresetDot")).not.toBeNull();
    expect(quickMark.closest(".markPresetItem")?.hasAttribute("style")).toBe(false);
    const chooseBlue = dialog.querySelector<HTMLButtonElement>('button[aria-label="使用蓝色"]');
    expect(chooseBlue).not.toBeNull();
    await click(chooseBlue as HTMLButtonElement);
    expect(dialog.querySelector('button[aria-label="使用快捷标记 Plus，采用当前蓝色，立即保存"]')).not.toBeNull();

    await click(buttonWithText("Plus", dialog));
    await settle(180);

    const mark = accountRow("demo-beta").querySelector<HTMLElement>(".accountMark");
    expect(mark?.getAttribute("aria-label")).toBe("标记：Plus，颜色：蓝色");
    expect(mark?.style.getPropertyValue("--mark-solid")).toBe("#0071e3");

    const reopened = await openMarkDialog("demo-beta");
    expect(reopened.querySelector('button[aria-label="使用快捷标记 Plus，采用当前蓝色，立即保存"]')).not.toBeNull();
  });

  it("saves a manually entered mark with the selected color", async () => {
    const dialog = await openMarkDialog("demo-beta");
    const useBlue = dialog.querySelector<HTMLButtonElement>('button[aria-label="使用蓝色"]');
    expect(useBlue).not.toBeNull();
    await click(useBlue as HTMLButtonElement);

    const input = dialog.querySelector<HTMLInputElement>(".field input");
    expect(input).not.toBeNull();
    await inputText(input as HTMLInputElement, "主力");
    await click(buttonWithText("保存标记", dialog));
    await settle(180);

    const mark = accountRow("demo-beta").querySelector<HTMLElement>(".accountMark");
    expect(mark?.getAttribute("aria-label")).toBe("标记：主力，颜色：蓝色");
    expect(mark?.style.getPropertyValue("--mark-solid")).toBe("#0071e3");
  });

  it("persists, applies, and removes a custom quick mark", async () => {
    const dialog = await openMarkDialog("demo-beta");
    const useGreen = dialog.querySelector<HTMLButtonElement>('button[aria-label="使用绿色"]');
    expect(useGreen).not.toBeNull();
    await click(useGreen as HTMLButtonElement);
    await click(buttonWithText("新增快捷项", dialog));
    const presetInput = dialog.querySelector<HTMLInputElement>('input[aria-label="新的快捷标记"]');
    expect(presetInput).not.toBeNull();
    expect(presetInput?.maxLength).toBe(24);
    await inputText(presetInput as HTMLInputElement, "工作");
    await click(buttonWithText("添加", dialog));

    expect(window.localStorage.getItem("cloak-picker.markPresets.v3")).toBe('["工作"]');
    await click(buttonWithText("工作", dialog));
    await settle(180);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(mockCommandCountForTest("set_mark")).toBe(1);

    const reopened = await openMarkDialog("demo-beta");
    expect(reopened.querySelector<HTMLInputElement>(".field input")?.value).toBe("工作");
    expect(reopened.querySelector('button[aria-label="使用快捷标记 工作，采用当前绿色，立即保存"]')).not.toBeNull();
    const removeButton = reopened.querySelector<HTMLButtonElement>('button[aria-label="删除快捷标记 工作"]');
    expect(removeButton).not.toBeNull();
    await click(removeButton as HTMLButtonElement);

    expect(window.localStorage.getItem("cloak-picker.markPresets.v3")).toBe("[]");
    expect(Array.from(reopened.querySelectorAll("button")).some((button) => button.textContent?.trim() === "工作")).toBe(
      false,
    );
  });

  it("ignores invalid or duplicate quick marks from local storage", async () => {
    window.localStorage.setItem(
      "cloak-picker.markPresets.v1",
      JSON.stringify(["Plus", "", "1234567890123456789012345", "两行\n标记", "工作", "工作", 42]),
    );

    const dialog = await openMarkDialog("demo-beta");
    expect(Array.from(dialog.querySelectorAll("button")).filter((button) => button.textContent?.trim() === "Plus")).toHaveLength(
      1,
    );
    expect(Array.from(dialog.querySelectorAll("button")).filter((button) => button.textContent?.trim() === "工作")).toHaveLength(
      1,
    );
    expect(dialog.textContent).not.toContain("1234567890123456789012345");
    expect(dialog.textContent).not.toContain("两行");
  });

  it("migrates quick-mark text from the old color-aware format and ignores its colors", async () => {
    window.localStorage.setItem(
      "cloak-picker.markPresets.v2",
      JSON.stringify([
        { label: "Plus", color: "green" },
        { label: "工作", color: "pink" },
        { label: "复查", color: "purple" },
        { label: "复查", color: "blue" },
      ]),
    );

    const dialog = await openMarkDialog("demo-beta");
    expect(buttonWithText("工作", dialog)).toBeTruthy();
    expect(buttonWithText("复查", dialog)).toBeTruthy();
    expect(Array.from(dialog.querySelectorAll("button")).filter((button) => button.textContent?.trim() === "复查")).toHaveLength(
      1,
    );
    expect(dialog.querySelector('button[aria-label^="修改 Plus 的颜色"]')).toBeNull();
  });

  it("temporarily launches a trashed account without restoring it", async () => {
    const accountSearch = document.querySelector<HTMLInputElement>('input[type="search"]');
    expect(accountSearch?.placeholder).toBe("搜索账号、分组、标签或备注");
    expect(accountSearch?.closest(".accountWorkbench")).toBeNull();
    expect(document.querySelector('.globalSearchDock input[type="search"]')).not.toBeNull();

    await click(buttonWithText("回收站"));
    await settle(120);

    const archivedAccount = Array.from(document.querySelectorAll<HTMLButtonElement>(".accountRow")).find(
      (row) => row.textContent?.includes("demo-gamma"),
    );
    expect(archivedAccount).toBeTruthy();
    await click(archivedAccount as HTMLButtonElement);

    expect(document.querySelector(".detail")?.textContent).toContain("已移入回收站");
    expect(buttonWithText("临时启动")).toBeTruthy();
    await openContextMenu(accountRow("demo-gamma"));
    expect(buttonWithText("恢复", document.querySelector('.accountContextMenu')!)).toBeTruthy();
    await pressKey("Escape");
    expect(buttonWithText("彻底删除")).toBeTruthy();

    await settle(120);
    await click(buttonWithText("临时启动"));
    await settle(260);

    expect(mockCommandCountForTest("launch_account")).toBe(1);
    expect(mockCommandCountForTest("restore_account")).toBe(0);
    expect(document.querySelector(".detail")?.textContent).toContain("已移入回收站");
  });

  it("double-clicks a trashed account to launch without restoring it", async () => {
    await click(buttonWithText("回收站"));
    await settle(120);

    const archivedAccount = accountRow("demo-gamma");
    await act(async () => {
      archivedAccount.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await settle(260);

    expect(mockCommandCountForTest("launch_account")).toBe(1);
    expect(mockCommandCountForTest("restore_account")).toBe(0);
  });

  it("searches by an explicit scope for groups, tags, notes, and account names", async () => {
    const search = document.querySelector<HTMLInputElement>('input[aria-label="搜索账号"]')!;
    const scope = document.querySelector<HTMLSelectElement>('select[aria-label="搜索范围"]')!;
    expect(Array.from(scope.options).map((option) => option.textContent)).toEqual([
      "全部字段",
      "账号",
      "分组",
      "标签",
      "备注",
    ]);

    await selectValue(scope, "group");
    await inputText(search, "codex");
    await settle(30);
    expect(document.querySelectorAll(".accountRow")).toHaveLength(3);
    expect(document.querySelector(".accountSearchResultStatus")?.textContent).toBe("1/3");

    await selectValue(scope, "tag");
    await inputText(search, "待检查");
    await settle(30);
    expect(document.querySelectorAll(".accountRow")).toHaveLength(1);
    expect(document.querySelector(".detail h1")?.textContent).toBe("demo-gamma");

    await selectValue(scope, "note");
    await inputText(search, "客户偏好");
    await settle(30);
    expect(document.querySelectorAll(".accountRow")).toHaveLength(1);
    expect(document.querySelector(".detail h1")?.textContent).toBe("demo-alpha@example.com");

    await selectValue(scope, "account");
    await inputText(search, "demo-beta");
    await settle(30);
    expect(document.querySelectorAll(".accountRow")).toHaveLength(1);
    expect(document.querySelector(".detail h1")?.textContent).toBe("demo-beta");
  });

  it("orders the recycle bin from newest deletion to oldest across original groups", async () => {
    await click(buttonWithText("回收站"));
    await settle(120);

    const rows = Array.from(document.querySelectorAll<HTMLButtonElement>(".accountRow"));
    expect(rows.map((row) => row.querySelector(".accountTitle strong")?.textContent)).toEqual([
      "old-lab",
      "demo-gamma",
    ]);
    expect(document.querySelectorAll(".accountGroup")).toHaveLength(1);
    expect(document.querySelector(".accountGroup.chronological")).not.toBeNull();
    expect(document.querySelector(".accountGroupHeader")).toBeNull();
    expect(rows.map((row) => row.querySelector(".accountLocationTag")?.textContent)).toEqual([
      "回收站 · 未分组",
      "回收站 · codex",
    ]);
    expect(rows.every((row) => row.querySelector("code")?.title === "删除日期")).toBe(true);
    expect(document.querySelector(".detail h1")?.textContent).toBe("old-lab");
    expect(document.querySelector(".detail")?.textContent).toContain("删除时间");
  });

  it("locates a matching account and clears unrelated account actions on no match", async () => {
    const codexGroup = document.querySelector<HTMLButtonElement>('[data-group-label="codex"] .groupFilterSelect');
    expect(codexGroup).not.toBeNull();
    await click(codexGroup as HTMLButtonElement);
    expect(document.querySelectorAll(".accountRow")).toHaveLength(2);

    const accountSearch = document.querySelector<HTMLInputElement>('input[type="search"]');
    expect(accountSearch).not.toBeNull();
    await inputText(accountSearch as HTMLInputElement, "missing-account");
    await settle(30);

    expect(document.querySelectorAll(".accountRow")).toHaveLength(0);
    expect(document.querySelector(".workbenchAccountHeader h1")?.textContent).toBe("没有匹配账号");
    expect(document.querySelector(".launchButton")).toBeNull();
    expect(document.querySelectorAll(".brokerRow")).toHaveLength(0);
    expect(document.querySelector(".accountSearchResultStatus")?.textContent).toBe("无匹配");
    expect(document.querySelector(".accountSearchField")?.classList.contains("notFound")).toBe(true);
    expect(document.querySelector(".searchLocateStatus")).toBeNull();
    expect(document.querySelector<HTMLButtonElement>(".groupFilterSelect[aria-pressed=\"true\"]")?.textContent).toContain(
      "全部",
    );

    await inputText(accountSearch as HTMLInputElement, "demo-gamma-copy");
    await settle(30);

    expect(document.querySelector(".viewSwitch")).not.toBeNull();
    expect(document.querySelector(".groupFilter")).not.toBeNull();
    expect(document.querySelector(".accountGroupHeader")).toBeNull();
    expect(document.querySelector(".searchScopeSummary")).toBeNull();
    expect(document.querySelector<HTMLButtonElement>('.viewSwitch [role="tab"][aria-selected="true"]')?.textContent).toContain(
      "全环境",
    );
    expect(document.querySelector<HTMLButtonElement>(".groupFilterSelect[aria-pressed=\"true\"]")?.textContent).toContain(
      "全部",
    );

    const accountRows = Array.from(document.querySelectorAll<HTMLButtonElement>(".accountRow"));
    expect(accountRows).toHaveLength(1);
    expect(accountRows.map((row) => row.querySelector(".accountTitle strong")?.textContent)).toEqual([
      "demo-gamma-copy",
    ]);
    const selectedRow = accountRows.find((row) => row.classList.contains("selected"));
    expect(selectedRow?.querySelector(".accountTitle strong")?.textContent).toBe("demo-gamma-copy");
    expect(selectedRow?.classList.contains("searchLocated")).toBe(true);
    expect(selectedRow?.querySelector(".searchMatchIcon")).toBeNull();
    expect(selectedRow?.querySelector(".accountLocationTag")?.textContent).toBe("活跃 · antigravity");
    expect(HTMLElement.prototype.scrollIntoView).toHaveBeenLastCalledWith({
      block: "center",
      inline: "nearest",
    });
    expect(document.querySelector(".accountSearchResultStatus")?.textContent).toBe("1/1");

    expect(document.querySelector(".detail h1")?.textContent).toBe("demo-gamma-copy");
  });

  it("ranks an exact account across locations and opens its complete view", async () => {
    const claudeGroup = document.querySelector<HTMLButtonElement>('[data-group-label="claude"] .groupFilterSelect');
    expect(claudeGroup).not.toBeNull();
    await click(claudeGroup as HTMLButtonElement);

    const accountSearch = document.querySelector<HTMLInputElement>('input[type="search"]');
    await inputText(accountSearch as HTMLInputElement, "demo-gamma");
    await settle(30);

    expect(document.querySelector<HTMLButtonElement>('.viewSwitch [role="tab"][aria-selected="true"]')?.textContent).toContain(
      "全环境",
    );
    const accountRows = Array.from(document.querySelectorAll<HTMLButtonElement>(".accountRow"));
    expect(accountRows).toHaveLength(2);
    expect(accountRows.map((row) => row.querySelector(".accountTitle strong")?.textContent)).toEqual([
      "demo-gamma",
      "demo-gamma-copy",
    ]);
    expect(accountRows[0].classList.contains("selected")).toBe(true);
    expect(document.querySelector(".detail h1")?.textContent).toBe("demo-gamma");
    expect(document.querySelector(".detail")?.textContent).toContain("已移入回收站");
    expect(document.querySelector(".accountSearchResultStatus")?.textContent).toBe("1/2");
  });

  it("moves through ranked matches while keeping the header and the filtered list in sync", async () => {
    const accountSearch = document.querySelector<HTMLInputElement>('input[type="search"]');
    await inputText(accountSearch as HTMLInputElement, "demo");
    await settle(30);

    expect(document.querySelector(".accountSearchResultStatus")?.textContent).toBe("1/4");
    expect(document.querySelector(".detail h1")?.textContent).toBe("demo-gamma-copy");
    expect(document.querySelectorAll(".accountRow")).toHaveLength(4);

    const nextResult = document.querySelector<HTMLButtonElement>('button[aria-label="下一个匹配"]');
    expect(nextResult).not.toBeNull();
    await click(nextResult as HTMLButtonElement);
    expect(document.querySelector(".accountSearchResultStatus")?.textContent).toBe("2/4");
    expect(document.querySelector(".detail h1")?.textContent).toBe("demo-gamma");
    expect(document.querySelectorAll(".accountRow")).toHaveLength(4);
    expect(document.querySelector<HTMLButtonElement>('.viewSwitch [role="tab"][aria-selected="true"]')?.textContent).toContain(
      "全环境",
    );

    await click(nextResult as HTMLButtonElement);
    expect(document.querySelector(".accountSearchResultStatus")?.textContent).toBe("3/4");
    expect(document.querySelector(".detail h1")?.textContent).toBe("demo-beta");
    expect(document.querySelectorAll(".accountRow")).toHaveLength(4);
    expect(document.querySelector<HTMLButtonElement>('.viewSwitch [role="tab"][aria-selected="true"]')?.textContent).toContain(
      "全环境",
    );

    await pressKeyOn(accountSearch as HTMLInputElement, "ArrowUp");
    expect(document.querySelector(".accountSearchResultStatus")?.textContent).toBe("2/4");
    await pressKeyOn(accountSearch as HTMLInputElement, "Enter");
    expect(document.querySelector(".accountSearchResultStatus")?.textContent).toBe("3/4");
    expect(mockCommandCountForTest("launch_account")).toBe(0);
  });

  it("clears a stale locator when the user manually leaves its result", async () => {
    const accountSearch = document.querySelector<HTMLInputElement>('input[type="search"]');
    await inputText(accountSearch as HTMLInputElement, "demo-gamma");
    await settle(30);

    expect(accountSearch?.value).toBe("demo-gamma");
    expect(document.querySelector(".accountSearchResultStatus")?.textContent).toBe("1/2");
    expect(document.querySelector<HTMLButtonElement>('.viewSwitch [role="tab"][aria-selected="true"]')?.textContent).toContain(
      "全环境",
    );

    await click(buttonWithText("活跃"));

    expect(accountSearch?.value).toBe("");
    expect(document.querySelector(".accountSearchResultStatus")).toBeNull();
    expect(document.querySelector<HTMLButtonElement>('.viewSwitch [role="tab"][aria-selected="true"]')?.textContent).toContain(
      "活跃",
    );
  });

  it("shows actual launch diagnostics after the single launch request completes", async () => {
    await settle(180);
    const launchButton = buttonWithText("启动");
    expect(launchButton.disabled).toBe(false);
    await click(launchButton);
    expect(buttonWithText("取消")).toBeTruthy();
    expect(document.querySelector(".launchStatus")?.textContent).toContain("正在启动");
    await settle(260);

    const diagnostics = document.querySelector<HTMLElement>(".diagnosticBox");
    expect(diagnostics).not.toBeNull();
    expect(diagnostics?.textContent ?? "").toContain("启动诊断");
    expect(diagnostics?.textContent ?? "").toContain("420 ms");
    expect(diagnostics?.textContent ?? "").toContain("180 ms");
    expect(diagnostics?.textContent ?? "").toContain("独立账号数据");
    expect(diagnostics?.textContent ?? "").not.toContain("isolated-profile-storage");
    expect(document.querySelector(".detail")?.textContent).toContain("Chromium 145.0.7632.109");
    expect(document.querySelector(".detail")?.textContent).toContain("开发预览模拟数据");
    expect(document.querySelector(".detail")?.textContent).toContain("203.0.113.42");
    expect(document.querySelector(".detail")?.textContent).toContain("出口 IP（开发模拟）");
    expect(document.querySelector(".detail")?.textContent).toContain("预期区域（标签）");
    expect(document.querySelector(".detail")?.textContent).toContain("出口国家/地区");
    expect(diagnostics?.textContent).not.toContain("5 分钟");
    expect(document.querySelector(".launchStatus")?.textContent).toContain("已启动");
    expect(mockCommandCountForTest("launch_account")).toBe(1);
    expect(mockCommandCountForTest("launch_preflight")).toBe(0);
  });

  it("turns a delayed official startup denial into a retryable failure", async () => {
    await settle(180);
    const accountName = document.querySelector(".detail h1")?.textContent ?? "demo-alpha@example.com";
    await click(buttonWithText("启动"));
    await settle(260);
    expect(document.querySelector(".launchStatus")?.textContent).toContain("已启动");

    await act(async () => {
      emitMockStartupErrorForTest(accountName, "CloakBrowser license denied (exit code 77): license key is invalid, expired, or missing");
    });
    await settle(20);
    expect(document.querySelector(".launchStatus")?.textContent).toContain("启动失败，可重试");
    expect(document.body.textContent).toContain("license key 无效、已过期或未找到");

    // A callback from the previous launch must not poison a new attempt.
    await click(buttonWithText("启动"));
    await settle(180);
    await act(async () => {
      emitMockStartupErrorForTest(accountName, "old attempt", 0);
    });
    await settle(20);
    expect(document.querySelector(".launchStatus")?.textContent).toContain("已启动");
  });

  it("cancels an in-flight preflight without opening the browser", async () => {
    await settle(180);
    await click(buttonWithText("启动"));
    await click(buttonWithText("取消"));
    await settle(140);

    expect(document.querySelector(".launchStatus")?.textContent).toContain("已取消");
    expect(document.querySelector(".diagnosticBox")).toBeNull();
    expect(mockCommandCountForTest("launch_account")).toBe(1);
    expect(mockCommandCountForTest("cancel_launch")).toBe(1);
  });

  it("keeps a failed launch recoverable and retries with one request", async () => {
    await settle(180);
    failNextMockCommandForTest("launch_account");
    await click(buttonWithText("启动"));
    await settle(140);

    expect(document.querySelector(".launchStatus")?.textContent).toContain("启动失败，可重试");
    expect(buttonWithText("启动")).toBeTruthy();

    await click(buttonWithText("启动"));
    await settle(180);
    expect(document.querySelector(".launchStatus")?.textContent).toContain("已启动");
    expect(mockCommandCountForTest("launch_account")).toBe(2);
    expect(mockCommandCountForTest("launch_preflight")).toBe(0);
  });

  it("surfaces the official Turnstile compatibility result and keeps it retryable", async () => {
    failNextMockCommandForTest("run_challenge_audit");
    await click(buttonWithText("挑战兼容"));
    await settle(140);
    expect(document.querySelector(".challengeAuditBox.failed")?.textContent).toContain("兼容检查失败，可重试");
    expect(buttonWithText("挑战兼容").disabled).toBe(false);

    await click(buttonWithText("挑战兼容"));
    expect(buttonWithText("检查挑战中").disabled).toBe(true);
    await settle(140);

    const audit = document.querySelector<HTMLElement>(".challengeAuditBox");
    expect(audit?.textContent ?? "").toContain("兼容通过");
    expect(audit?.textContent ?? "").toContain("版本一致性：通过");
    expect(audit?.textContent ?? "").toContain("官方 widget：完成");
    expect(audit?.textContent ?? "").toContain("Siteverify：通过");
    expect(audit?.textContent ?? "").toContain("阻断页：未检测到");
    expect(buttonWithText("挑战兼容").disabled).toBe(false);
    expect(mockCommandCountForTest("run_challenge_audit")).toBe(2);
  });

  it("explains when the audit browser is closed and keeps retry available", async () => {
    cancelNextMockChallengeAuditForTest();
    await click(buttonWithText("挑战兼容"));
    await settle(140);

    const audit = document.querySelector<HTMLElement>(".challengeAuditBox.cancelled");
    expect(audit?.textContent ?? "").toContain("浏览器已关闭，检查已结束，可重试");
    expect(audit?.textContent ?? "").toContain("审计浏览器已关闭，检查已结束");
    expect(buttonWithText("挑战兼容").disabled).toBe(false);
  });
});

describe("Cloak Picker cross-account and failure-state regressions", () => {
  function argvPreview(): string {
    return document.querySelector("details.argv code")?.textContent ?? "";
  }

  function accountRow(name: string): HTMLButtonElement {
    const row = Array.from(document.querySelectorAll<HTMLButtonElement>(".accountRow")).find(
      (candidate) => candidate.querySelector(".accountTitle strong")?.textContent === name,
    );
    if (!row) throw new Error(`account row not found: ${name}`);
    return row;
  }

  it("never shows one account's launch plan under another account's name", async () => {
    await click(accountRow("demo-alpha@example.com"));
    await settle(200);
    expect(argvPreview()).toContain("demo-alpha@example.com");

    // Switch, then look before the new dry run can answer. The panel is already
    // titled demo-beta, so any demo-alpha identity still on screen is a lie the
    // user could act on.
    await click(accountRow("demo-beta"));
    expect(argvPreview()).not.toContain("demo-alpha@example.com");

    await settle(200);
    expect(argvPreview()).toContain("demo-beta");
  });

  it("keeps a double-clicked launch to a single request", async () => {
    const row = accountRow("demo-beta");
    await click(row);
    await settle(200);

    await act(async () => {
      row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await settle(300);

    expect(mockCommandCountForTest("launch_account")).toBe(1);
  });

  it("says the list is stale instead of silently showing yesterday's accounts", async () => {
    failNextMockCommandForTest("list_accounts");
    await click(document.querySelector<HTMLButtonElement>('button[aria-label="重新读取账号列表"]')!);
    await settle(300);

    // The rows on screen are the last good ones, which is right — but saying
    // nothing would let the user act on a list that no longer matches disk.
    const toast = document.querySelector('.errorToast[role="alert"]');
    expect(toast?.textContent).toContain("账号列表加载失败");
    expect(buttonWithText("重试", toast ?? document)).toBeTruthy();
  });

  it("distinguishes a failed first load from a genuinely empty account list", async () => {
    await act(async () => {
      root?.unmount();
    });
    failNextMockCommandForTest("list_accounts");
    root = createRoot(container!);
    await act(async () => {
      root?.render(createElement(App));
    });
    await settle(300);

    const empty = document.querySelector(".emptyState");
    expect(empty?.textContent).toContain("账号列表加载失败");
    expect(empty?.textContent).not.toContain("暂无活跃账号");
  });

  it("shows loading instead of an empty state before the first account read completes", async () => {
    await act(async () => {
      root?.unmount();
    });
    root = createRoot(container!);
    await act(async () => {
      root?.render(createElement(App));
    });

    const list = document.querySelector<HTMLElement>(".accountList");
    expect(list?.getAttribute("aria-busy")).toBe("true");
    expect(list?.textContent).toContain("正在读取账号列表");
    expect(list?.textContent).not.toContain("暂无活跃账号");

    await settle(300);
    expect(list?.getAttribute("aria-busy")).toBe("false");
    expect(list?.querySelector(".accountRow")).not.toBeNull();
  });

  it("keeps the normal save action in the rename dialog when the account is not running", async () => {
    const row = accountRow("demo-beta");
    await click(row);
    await settle(200);
    await click(buttonWithText("账号资料"));
    await click(buttonWithText("重命名"));
    await settle(200);

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector(".modalWarning")).toBeNull();
    expect(dialog?.textContent).not.toContain("关闭该窗口并重命名");

    const input = dialog?.querySelector<HTMLInputElement>(".field input");
    expect(input?.value).toBe("demo-beta");
    await inputText(input!, "demo-beta-renamed");
    await click(buttonWithText("保存", dialog!));
    await settle(300);

    expect(mockCommandCountForTest("rename_account")).toBe(1);
    expect(mockCommandCountForTest("close_account_browser_and_rename")).toBe(0);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(accountRow("demo-beta-renamed")).not.toBeNull();
  });

  it("offers an explicit close-and-rename button when the account is running without touching other accounts", async () => {
    setMockRunningAccountForTest("demo-alpha@example.com");
    setMockRunningAccountForTest("demo-beta");

    await click(accountRow("demo-alpha@example.com"));
    await settle(200);
    await click(buttonWithText("账号资料"));
    await click(buttonWithText("重命名"));
    await settle(200);

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector(".modalWarning")?.textContent).toContain("正在运行");
    expect(dialog?.querySelector(".modalWarning")?.textContent).toContain("仅关闭此账号");

    const closeAndRenameButton = buttonWithText("关闭该窗口并重命名", dialog!);
    expect(closeAndRenameButton.disabled).toBe(true);
    expect(Array.from(dialog!.querySelectorAll("button")).some((btn) => btn.textContent?.trim() === "保存")).toBe(false);

    const input = dialog?.querySelector<HTMLInputElement>(".field input");
    await inputText(input!, "demo-alpha-renamed@example.com");
    expect(closeAndRenameButton.disabled).toBe(false);

    // Submitting via Enter must not silently kill the running browser window.
    await act(async () => {
      dialog?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(mockCommandCountForTest("close_account_browser_and_rename")).toBe(0);
    expect(dialog?.querySelector(".modalError")?.textContent).toContain("关闭该窗口并重命名");

    await click(closeAndRenameButton);
    await settle(300);

    expect(mockCommandCountForTest("close_account_browser_and_rename")).toBe(1);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(accountRow("demo-alpha-renamed@example.com")).not.toBeNull();

    // Another running account must still be running.
    await click(accountRow("demo-beta"));
    await settle(200);
    await click(buttonWithText("重命名"));
    await settle(200);
    const betaDialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(betaDialog?.querySelector(".modalWarning")?.textContent).toContain("正在运行");
    expect(buttonWithText("关闭该窗口并重命名", betaDialog!)).toBeTruthy();
  });

  it("keeps a running account open if close-and-rename fails validation on a duplicate name", async () => {
    setMockRunningAccountForTest("demo-alpha@example.com");

    await click(accountRow("demo-alpha@example.com"));
    await settle(200);
    await click(buttonWithText("账号资料"));
    await click(buttonWithText("重命名"));
    await settle(200);

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const input = dialog?.querySelector<HTMLInputElement>(".field input");
    await inputText(input!, "demo-beta");
    await click(buttonWithText("关闭该窗口并重命名", dialog!));
    await settle(250);

    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(dialog?.querySelector(".modalError")?.textContent).toContain("账号已存在：demo-beta");
    expect(dialog?.querySelector(".modalWarning")?.textContent).toContain("正在运行");
  });

  it("reveals close-and-rename when an account starts running after the rename dialog opens", async () => {
    await click(accountRow("demo-alpha@example.com"));
    await settle(200);
    await click(buttonWithText("账号资料"));
    await click(buttonWithText("重命名"));
    await settle(200);

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.querySelector(".modalWarning")).toBeNull();

    setMockRunningAccountForTest("demo-alpha@example.com");
    const input = dialog?.querySelector<HTMLInputElement>(".field input");
    await inputText(input!, "demo-alpha-live@example.com");
    await click(buttonWithText("保存", dialog!));
    await settle(250);

    expect(mockCommandCountForTest("rename_account")).toBe(1);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(dialog?.querySelector(".modalError")).toBeNull();
    expect(dialog?.querySelector(".modalWarning")?.textContent).toContain("正在运行");

    const closeAndRenameButton = buttonWithText("关闭该窗口并重命名", dialog!);
    expect(closeAndRenameButton.disabled).toBe(false);
    await click(closeAndRenameButton);
    await settle(300);

    expect(mockCommandCountForTest("close_account_browser_and_rename")).toBe(1);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(accountRow("demo-alpha-live@example.com")).not.toBeNull();
  });
});
