import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrokerPanel, type BrokerMetadata, type BrokerOverview, type CodexQuotaSnapshot } from "../src/BrokerPanel";
import type { AuthCall } from "../src/AuthPanel";

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean; }
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;
const local = { account: "demo@example.com", state: "connected", email: "demo@example.com", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, auto_refresh: true, next_retry_at: null, authority: "no_trace", message: null } as const;

function overview(remote: BrokerOverview["accounts"][number]["remote"] = null): BrokerOverview {
  return { configured: true, endpoint: "http://127.0.0.1:18555", connected: true, message: null, unmatched: [], accounts: [{ name: "demo@example.com", profile_id: "profile-1", trashed: false, local, remote }] };
}
async function settle() { await act(async () => { await new Promise(resolve => window.setTimeout(resolve, 0)); }); }
afterEach(() => { act(() => root?.unmount()); root = null; container?.remove(); container = null; vi.restoreAllMocks(); });

describe("统一授权续期窗口", () => {
  it("shows an unmanaged account and does not claim it is already synchronized", async () => {
    const calls: string[] = [];
    const call: AuthCall = async function call<T>(command: string): Promise<T> { calls.push(command); return overview() as T; };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    expect(document.body.textContent).toContain("统一授权续期");
    expect(document.body.textContent).toContain("本机授权尚未纳管");
    expect(document.body.textContent).toContain("交给 Broker");
    expect(calls).toContain("broker_overview");
  });

  it("shows recorded renewal counts independently of generation and consumer sync", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-08T10:33:44Z"));
    const remote = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", subscription_active_start: "2026-10-09T10:33:44Z", subscription_active_until: "2026-11-09T10:33:44Z", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 9, refresh_count: 3, automatic_refresh_count: 2, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: true, cpa_synced_generation: 9, cpa_sync_error: null, cockpit_synced_generation: null };
    const call: AuthCall = async function call<T>(command: string): Promise<T> { if (command === "broker_overview") return overview(remote) as T; return overview(remote) as T; };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" })));
    await settle();
    expect(document.body.textContent).toContain("已授权 · NoTrace Broker 自动续期");
    expect(document.body.textContent).toContain("已同步");
    expect(document.body.textContent).toContain("成功续期3 次");
    expect(document.body.textContent).toContain("自动 2 次 · 手动 1 次");
    expect(document.body.textContent).toContain("启用统计后累计");
    expect(document.body.textContent).not.toContain("9 次");
    expect(document.body.textContent).toContain("按需导入 · 不自动续期");
    expect(document.body.textContent).not.toContain("最近账单日");
    const billingBadges = Array.from(document.querySelectorAll(".brokerPlanLine > .brokerBillingDate"));
    expect(billingBadges.map(badge => badge.textContent)).toEqual([
      "下个账单日 2026/11/09", "剩余 1 天",
    ]);
    expect(billingBadges[0].classList.contains("brokerBillingDate-next")).toBe(true);
    expect(billingBadges[1].classList.contains("brokerBillingDate-countdown")).toBe(true);
    expect(document.body.textContent).not.toContain("refresh_token");
  });

  it("keeps the next billing date and countdown when the start is absent", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-08T10:33:44Z"));
    const remote = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", subscription_active_until: "2026-11-09T10:33:44Z", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 9, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const call: AuthCall = async function call<T>(command: string): Promise<T> { if (command === "broker_overview") return overview(remote) as T; return overview(remote) as T; };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" })));
    await settle();
    expect(document.body.textContent).not.toContain("最近账单日");
    expect(document.querySelector(".brokerBillingDate-next")?.textContent).toBe("下个账单日 2026/11/09");
    expect(document.querySelector(".brokerBillingDate-countdown")?.textContent).toBe("剩余 1 天");
  });

  it.each([
    ["2026-12-10T00:30:00+08:00", "剩余 30 天"],
    ["2026-11-10T12:30:00+08:00", "剩余 1 天"],
    ["2026-11-10T00:30:00.001+08:00", "剩余 1 天"],
    ["2026-11-10T00:30:00+08:00", "已到账单日"],
    ["2026-11-09T23:30:00+08:00", "已过账单日（不足 1 天）"],
    ["2026-11-07T14:30:00+08:00", "已过账单日 2 天"],
    [null, null], [undefined, null], ["", null], ["not-a-date", null],
    ["1970-01-01T00:00:00Z", null],
  ])("shows an independent billing reference for %s", async (until, expected) => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-10T00:30:00+08:00"));
    const remote: BrokerMetadata = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", subscription_active_start: "2026-10-09T10:33:44Z", subscription_active_until: until, expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 9, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const call: AuthCall = async function call<T>(): Promise<T> { return overview(remote) as T; };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" })));
    await settle();
    expect(document.body.textContent).not.toContain("最近账单日");
    const reference = document.querySelector(".brokerBillingDate-countdown");
    const nextDate = document.querySelector(".brokerBillingDate-next");
    if (expected) {
      expect(reference?.textContent).toBe(expected);
      expect(nextDate?.textContent).toContain("下个账单日");
      expect(reference?.textContent).not.toContain("今日");
    } else {
      expect(reference).toBeNull();
      expect(nextDate).toBeNull();
    }
    expect(document.body.textContent).toContain("套餐：Plus");
    expect(document.body.textContent).toContain("已授权 · NoTrace Broker 自动续期");
  });

  it.each([
    ["same account and cycle", "demo@example.com", "2026-10-09T10:33:44Z", true],
    ["a different authorized account", "other@example.com", "2026-10-09T10:33:44Z", false],
    ["an older subscription cycle", "demo@example.com", "2026-07-09T10:33:44Z", false],
  ] as const)("checks local countdown fallback for %s", async (_label, email, start, expected) => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-08T10:33:44Z"));
    const remote: BrokerMetadata = { key: "profile-1", email, account_id: "acct-1", plan_type: "plus", subscription_active_start: "2026-10-09T10:33:44Z", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 9, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const data = overview(remote);
    data.accounts[0].local = { ...local, subscription_active_start: start, subscription_active_until: "2026-11-09T10:33:44Z" };
    const call: AuthCall = async function call<T>(): Promise<T> { return data as T; };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" })));
    await settle();
    const reference = document.querySelector(".brokerBillingDate-countdown");
    if (expected) expect(reference?.textContent).toContain("剩余 1 天");
    else expect(reference).toBeNull();
  });

  it("reads five-hour and weekly quota without exposing refresh credentials", async () => {
    const remote = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 9, refresh_count: 3, automatic_refresh_count: 2, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const calls: string[] = [];
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      calls.push(command);
      if (command === "broker_quota_snapshot") return {
        account_id: "acct-1", email: "demo@example.com", fetched_at: 1_899_000_000, generation: 9,
        windows: [
          { name: "5 小时", used_percent: 25, remaining_percent: 75, reset_at: 1_899_100_000, window_minutes: 300 },
          { name: "周", used_percent: 60, remaining_percent: 40, reset_at: 1_899_200_000, window_minutes: 10080 },
        ], reset_count: null, reset_count_available: false,
      } as T;
      return overview(remote) as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    const button = [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.includes("读取额度"));
    expect(button).toBeTruthy();
    await act(async () => button?.click());
    await settle();
    expect(document.body.textContent).toContain("5 小时");
    expect(document.body.textContent).toContain("75%");
    expect(document.body.textContent).toContain("周");
    expect(document.body.textContent).toContain("40%");
    expect(document.body.textContent).toContain("上游未提供");
    expect(document.querySelectorAll(".brokerQuotaWindowReset")).toHaveLength(2);
    expect(document.body.textContent).toContain("重置时间");
    expect(document.body.textContent).toContain("主动重置剩余");
    expect(Array.from(document.querySelectorAll('[role="progressbar"]'), bar => bar.getAttribute("aria-valuenow"))).toEqual(["75", "40"]);
    expect(document.querySelector(".brokerQuota")!.compareDocumentPosition(document.querySelector(".brokerStatus")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(calls).toContain("broker_quota_snapshot");
    expect(calls).not.toContain("broker_refresh_account");
    expect(calls).not.toContain("login_account_auth");
    expect(calls).not.toContain("broker_set_cpa");
  });

  it.each([
    ["pro", "Pro"], ["max_pro", "Max Pro"], ["plus", "Plus"], ["future-plan", "future-plan"], [null, "套餐未知"],
  ])("renders the returned weekly window without guessing five-hour limits for %s", async (plan, label) => {
    const remote = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: plan, expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 9, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      if (command === "broker_quota_snapshot") return {
        account_id: "acct-1", email: "demo@example.com", fetched_at: 1_899_000_000, generation: 9,
        // Older Brokers label primary_window "5 小时" even when its real duration is a week.
        windows: [{ name: "5 小时", used_percent: 16, remaining_percent: 84, reset_at: 1_899_200_000, window_minutes: 10080 }],
        reset_count: 1, reset_count_available: true,
      } as T;
      return overview(remote) as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" })));
    await settle();
    expect(document.querySelectorAll(".brokerQuotaWindow")).toHaveLength(1);
    expect(document.querySelector(".brokerRow")?.textContent).toContain(`套餐：${label}`);
    expect(document.querySelector(".brokerRow")?.textContent?.match(/套餐：/g)).toHaveLength(1);
    expect(document.querySelector(".brokerQuota")?.textContent).toContain("周");
    expect(document.querySelector(".brokerQuota")?.textContent).not.toContain("5 小时");
    expect(document.querySelector('[role="progressbar"][aria-label="周额度剩余"]')?.getAttribute("aria-valuenow")).toBe("84");
    expect(document.querySelector(".brokerQuota")?.textContent).toContain("主动重置剩余1 次");
    expect(document.querySelector(".brokerQuotaResetCredits-available")).not.toBeNull();
  });

  it.each([
    [0, "empty", "0 次"], [3, "available", "3 次"], [null, "unavailable", "上游未提供"],
  ])("makes reset-credit state explicit for %s", async (count, tone, label) => {
    const remote: BrokerMetadata = { key: "profile-1", email: local.email, account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 9, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      if (command === "broker_overview") return overview(remote) as T;
      if (command === "broker_quota_snapshot") return { account_id: remote.account_id, email: remote.email, fetched_at: 1_899_000_000, generation: 9,
        windows: [{ name: "5 小时", used_percent: 20, remaining_percent: 80, reset_at: 1_899_100_000, window_minutes: 300 }], reset_count: count, reset_count_available: count !== null } as T;
      return null as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" })));
    await settle();
    const credits = document.querySelector(".brokerQuotaResetCredits")!;
    expect(credits.classList.contains(`brokerQuotaResetCredits-${tone}`)).toBe(true);
    expect(credits.textContent).toContain("主动重置剩余");
    expect(credits.textContent).toContain(label);
    expect(credits.getAttribute("aria-label")).toBe("主动重置剩余次数");
  });

  it.each([
    [101, "unavailable"], [100, "normal"], [30, "normal"], [29, "warning"], [15, "warning"], [14, "danger"], [0, "danger"], [-1, "unavailable"],
    [null, "unavailable"], [Number.NaN, "unavailable"], [Number.POSITIVE_INFINITY, "unavailable"],
  ])("distinguishes real remaining quota %s from unavailable data", async (percent, tone) => {
    const remote: BrokerMetadata = { key: "profile-1", email: local.email, account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 9, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      if (command === "broker_overview") return overview(remote) as T;
      if (command === "broker_quota_snapshot") return { account_id: remote.account_id, email: remote.email, fetched_at: 1_899_000_000, generation: 9,
        windows: [{ name: "5 小时", used_percent: null, remaining_percent: percent, reset_at: null, window_minutes: 300 }], reset_count: null, reset_count_available: false } as T;
      return null as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" })));
    await settle();
    const card = document.querySelector(".brokerQuotaWindow")!;
    expect(card.classList.contains(`brokerQuotaWindow-${tone}`)).toBe(true);
    const bar = card.querySelector('[role="progressbar"]');
    if (tone === "unavailable") {
      expect(bar).toBeNull();
      expect(card.textContent).toContain("未提供");
      expect(card.textContent).not.toContain("0%");
    } else {
      expect(bar?.getAttribute("aria-valuenow")).toBe(String(percent));
      expect(bar?.querySelector<HTMLElement>("span")?.style.width).toBe(`${percent}%`);
    }
  });

  it("does not turn an empty quota response into zero or unlimited usage", async () => {
    const remote: BrokerMetadata = { key: "profile-1", email: local.email, account_id: "acct-1", plan_type: "pro", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 9, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      if (command === "broker_overview") return overview(remote) as T;
      if (command === "broker_quota_snapshot") return { account_id: remote.account_id, email: remote.email, fetched_at: 1_899_000_000, generation: 9, windows: [], reset_count: null, reset_count_available: false } as T;
      return null as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" })));
    await settle();
    const quota = document.querySelector(".brokerQuota")!;
    expect(quota.textContent).toContain("上游未返回额度窗口");
    expect(quota.querySelector('[role="progressbar"]')).toBeNull();
    expect(quota.textContent).not.toMatch(/0%|无限|不适用/);
  });

  it("shows one authorization failure instead of repeating the action error and stale quota warning", async () => {
    let remote: BrokerMetadata = { key: "profile-1", email: local.email, account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 9, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const calls: string[] = [];
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      calls.push(command);
      if (command === "broker_overview") return overview(remote) as T;
      if (command === "broker_quota_snapshot") throw Error("ChatGPT 授权: 上游额度暂时无法读取，请稍后重试");
      if (command === "broker_refresh_account") {
        remote = { ...remote, error: "reauth_required" };
        throw Error("ChatGPT 授权: 授权已失效，需要重新授权");
      }
      return null as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" })));
    await settle();
    expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(document.querySelector('[role="alert"]')?.textContent).not.toContain("ChatGPT 授权:");
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === "立即刷新")?.click());
    await settle();
    const row = document.querySelector(".brokerRow")!;
    expect(row.textContent?.match(/授权已失效/g)).toHaveLength(1);
    expect(row.querySelectorAll(".brokerAuthorizationReason")).toHaveLength(1);
    expect(row.querySelector('.brokerRowFeedback[role="alert"]')).toBeNull();
    expect(row.querySelector('[role="progressbar"]')).toBeNull();
    expect([...row.querySelectorAll("button")].map(button => button.textContent)).toEqual(["重新授权", "", "导出 JSON"]);
    expect(calls.filter(command => command === "broker_quota_snapshot")).toHaveLength(1);
    expect(calls).not.toContain("login_account_auth");
    expect(calls).not.toContain("broker_set_cpa");
  });

  it("finishes asynchronous workbench quota once and keeps late results on their account", async () => {
    const remote: BrokerMetadata = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 9, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const data = overview(remote);
    data.accounts.push({ ...data.accounts[0], name: "other@example.com", profile_id: "profile-2", remote: { ...remote, key: "profile-2", email: "other@example.com", account_id: "acct-2" } });
    const pending = new Map<string, (value: CodexQuotaSnapshot) => void>();
    const requests: string[] = [];
    const call: AuthCall = async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
      if (command === "broker_overview") return data as T;
      if (command === "broker_quota_snapshot") {
        const profileId = String(args.profileId);
        requests.push(profileId);
        return new Promise<CodexQuotaSnapshot>(resolve => pending.set(profileId, resolve)) as Promise<T>;
      }
      return null as T;
    };
    const snapshot = (accountId: string, email: string, percent: number): CodexQuotaSnapshot => ({
      account_id: accountId, email, fetched_at: 1_899_000_000, generation: 9,
      windows: [{ name: "5 小时", used_percent: 100 - percent, remaining_percent: percent, reset_at: null, window_minutes: 300 }],
      reset_count: 0, reset_count_available: true,
    });
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" })));
    await settle();
    expect(requests).toEqual(["profile-1"]);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-2" })));
    await act(async () => pending.get("profile-1")?.(snapshot("acct-1", remote.email, 75)));
    await settle();
    expect(document.body.textContent).not.toContain("75%");
    expect(requests).toEqual(["profile-1", "profile-2"]);
    await act(async () => pending.get("profile-2")?.(snapshot("acct-2", "other@example.com", 42)));
    await settle();
    expect(document.querySelector('[aria-label="账号额度"]')?.textContent).toContain("42%");
    expect([...document.querySelectorAll("button")].find(button => button.textContent === "读取额度")?.disabled).toBe(false);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" })));
    await settle();
    expect(document.querySelector('[aria-label="账号额度"]')?.textContent).toContain("75%");
    expect(requests).toEqual(["profile-1", "profile-2"]);
  });

  it("offers reauthorization when the Broker grant needs a new OAuth chain", async () => {
    const remote = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, refresh_count: 0, next_refresh_at: 1_899_900_000, next_retry_at: null, error: "reauth_required", cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const calls: string[] = [];
    const call: AuthCall = async function call<T>(command: string): Promise<T> { calls.push(command); return overview(remote) as T; };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    expect(document.body.textContent).toContain("重新授权");
    const button = [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.trim() === "重新授权");
    await act(async () => button?.click());
    await settle();
    expect(calls).toContain("login_account_auth");
    expect(calls).toContain("broker_push_account");
  });

  it("shows account switching before an OAuth mismatch is reported", async () => {
    const remote: BrokerMetadata = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, refresh_count: 0, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const calls: string[] = [];
    const call: AuthCall = async function call<T>(command: string): Promise<T> { calls.push(command); return overview(remote) as T; };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" })));
    await settle();
    expect([...document.querySelectorAll("button")].some(button => button.textContent?.trim() === "切换授权账号")).toBe(false);
    expect(calls).not.toContain("broker_reset_identity");
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="更多授权操作"]')?.click());
    expect(document.body.textContent).toContain("切换授权账号");
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent?.trim() === "切换授权账号")?.click());
    expect(document.body.textContent).toContain("当前授权：demo@example.com");
    expect(document.body.textContent).toContain("确认清理并重新授权");
  });

  it("offers a guarded identity reset when OAuth identity no longer matches", async () => {
    let remote: BrokerMetadata = { key: "profile-1", email: "old@example.com", account_id: "acct-old", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: true, cpa_synced_generation: 3, cpa_sync_error: null, cockpit_synced_generation: null };
    const data = overview(remote);
    data.accounts[0].name = "old@example.com";
    data.accounts[0].local = { ...local, message: "授权账号与所选账号不匹配，原有凭证保持不变", state: "reauth_required" };
    const calls: string[] = [];
    const synced = vi.fn();
    const call: AuthCall = async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
      calls.push(command);
      if (command === "broker_overview") return { ...data, accounts: [{ ...data.accounts[0], remote }] } as T;
      if (command === "broker_reset_identity") {
        expect(args).toEqual({ name: "old@example.com", profileId: "profile-1" });
        return { key: "profile-1", old_email: "old@example.com", archived: true, cpa_archived_files: 1 } as T;
      }
      if (command === "broker_push_account") {
        remote = { ...remote, email: "new@example.com", account_id: "acct-new", generation: 1, cpa_enabled: false, cpa_synced_generation: null };
        return remote as T;
      }
      if (command === "login_account_auth") return { ...local, email: "new@example.com", authorization_name_update: { kind: "updated", profile_id: "profile-1", authorized_name: "new@example.com" } } as T;
      if (command === "active_account_auth") return null as T;
      return null as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1", onAuthorizationNameSynced: synced })));
    await settle();
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="更多授权操作"]')?.click());
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent?.trim() === "切换授权账号")?.click());
    expect(document.body.textContent).toContain("环境名称统一更新为新授权邮箱");
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent?.trim() === "确认清理并重新授权")?.click());
    await settle();
    expect(calls).toContain("broker_reset_identity");
    expect(calls).toContain("login_account_auth");
    expect(calls).toContain("broker_push_account");
    expect(calls).not.toContain("sync_authorization_name");
    expect(synced).toHaveBeenCalledWith({ profile_id: "profile-1", name: "old@example.com", authorized_name: "new@example.com" });
  });

  it("updates a custom environment name when switching its OAuth identity", async () => {
    let remote: BrokerMetadata = { key: "profile-1", email: "old@example.com", account_id: "acct-old", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const data = overview(remote);
    data.accounts[0].name = "工作号";
    data.accounts[0].local = { ...local, email: "old@example.com", state: "connected" };
    const synced = vi.fn();
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      if (command === "broker_overview") return { ...data, accounts: [{ ...data.accounts[0], remote }] } as T;
      if (command === "broker_reset_identity") return { key: "profile-1", old_email: "old@example.com", archived: true, cpa_archived_files: 0 } as T;
      if (command === "broker_push_account") return { ...remote, email: "new@example.com", account_id: "acct-new" } as T;
      if (command === "login_account_auth") return { ...local, account: "工作号", email: "new@example.com", authorization_name_update: { kind: "updated", profile_id: "profile-1", authorized_name: "new@example.com" } } as T;
      if (command === "active_account_auth") return null as T;
      return null as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1", onAuthorizationNameSynced: synced })));
    await settle();
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="更多授权操作"]')?.click());
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent?.trim() === "切换授权账号")?.click());
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent?.trim() === "确认清理并重新授权")?.click());
    await settle();
    expect(synced).toHaveBeenCalledExactlyOnceWith({ profile_id: "profile-1", name: "工作号", authorized_name: "new@example.com" });
  });

  it("switches in the existing browser without a close or a second confirmation", async () => {
    const remote: BrokerMetadata = { key: "profile-1", email: "old@example.com", account_id: "acct-old", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: true, cpa_synced_generation: 3, cpa_sync_error: null, cockpit_synced_generation: null };
    const data = overview(remote);
    data.accounts[0].local = { ...local, message: "授权账号与所选账号不匹配，原有凭证保持不变", state: "reauth_required" };
    const calls: string[] = [];
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      calls.push(command);
      if (command === "broker_overview") return data as T;
      if (command === "account_is_running") return true as T;
      if (command === "broker_quota_snapshot") return { email: remote.email, account_id: remote.account_id, generation: remote.generation, windows: [] } as T;
      if (command === "broker_reset_identity") return { key: "profile-1", old_email: "old@example.com", archived: true, cpa_archived_files: 1 } as T;
      if (command === "login_account_auth") return { ...local, email: "new@example.com" } as T;
      if (command === "active_account_auth") return null as T;
      return null as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" })));
    await settle();
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="更多授权操作"]')?.click());
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent?.trim() === "切换授权账号")?.click());
    expect(document.body.textContent).toContain("无需关闭浏览器，不清除 Cookies");
    expect(calls).not.toContain("broker_reset_identity");
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent?.trim() === "确认清理并重新授权")?.click());
    await settle();
    expect(calls.filter(command => ["broker_reset_identity", "login_account_auth", "broker_push_account"].includes(command)))
      .toEqual(["broker_reset_identity", "login_account_auth", "broker_push_account"]);
    expect(calls).not.toContain("account_is_running");
    expect(calls).not.toContain("force_close_all_browsers");
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("returns a reauthorized account to explicit CPA synchronization", async () => {
    let remote: BrokerMetadata = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 1, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: true, cpa_synced_generation: 1, cpa_sync_error: null, cockpit_synced_generation: null };
    const cpaCalls: Array<Record<string, unknown> | undefined> = [];
    const call: AuthCall = async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
      if (command === "broker_push_account") remote = { ...remote, generation: 2, cpa_enabled: false };
      if (command === "broker_set_cpa") {
        cpaCalls.push(args);
        remote = { ...remote, cpa_enabled: true, cpa_synced_generation: remote.generation };
        return remote as T;
      }
      return overview(remote) as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    const button = (label: string) => [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.trim() === label);
    expect(button("暂停 CPA 同步")).toBeTruthy();
    await act(async () => button("重新授权")?.click());
    await settle();
    expect(document.body.textContent).toContain("待同步新凭据");
    expect(button("同步到 CPA")).toBeTruthy();
    expect(button("暂停 CPA 同步")).toBeUndefined();
    expect(cpaCalls).toHaveLength(0);
    await act(async () => button("同步到 CPA")?.click());
    await settle();
    expect(cpaCalls).toEqual([{ profileId: "profile-1", enabled: true }]);
    expect(button("暂停 CPA 同步")).toBeTruthy();
    expect(document.body.textContent).toContain("已同步");
  });

  it.each([true, undefined])("reports only what the Broker confirms after a CPA pause (removal receipt: %s)", async removed => {
    let remote: BrokerMetadata = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 1, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: true, cpa_synced_generation: 1, cpa_sync_error: null, cockpit_synced_generation: null };
    const cpaCalls: Array<Record<string, unknown> | undefined> = [];
    const call: AuthCall = async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
      if (command === "broker_set_cpa") {
        cpaCalls.push(args);
        remote = { ...remote, cpa_enabled: args?.enabled === true, cpa_sync_error: null, cpa_projection_removed: removed };
        return remote as T;
      }
      return overview(remote) as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    const button = (label: string) => [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.trim() === label);
    expect(button("暂停 CPA 同步")).toBeTruthy();
    await act(async () => button("暂停 CPA 同步")?.click());
    await settle();
    expect(cpaCalls).toEqual([{ profileId: "profile-1", enabled: false }]);
    expect(button("同步到 CPA")).toBeTruthy();
    expect(button("暂停 CPA 同步")).toBeUndefined();
    expect(document.body.textContent).toContain(removed ? "托管对象已移除" : "服务端未确认从 CPA 移除");
    expect(document.body.textContent?.includes("已暂停并移出 CPA")).toBe(Boolean(removed));
  });

  it("retries failed synchronization and only offers pause after success", async () => {
    let remote: BrokerMetadata = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 2, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: true, cpa_synced_generation: 1, cpa_sync_error: null, cockpit_synced_generation: null };
    const cpaCalls: Array<Record<string, unknown> | undefined> = [];
    let completeRetry: ((result: BrokerMetadata) => void) | undefined;
    const call: AuthCall = async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
      if (command === "broker_set_cpa") {
        cpaCalls.push(args);
        if (cpaCalls.length === 1) {
          remote = { ...remote, cpa_sync_error: "storage" };
          return remote as T;
        }
        return new Promise<BrokerMetadata>(resolve => { completeRetry = resolve; }) as Promise<T>;
      }
      return overview(remote) as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    const button = (label: string) => [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.trim() === label);
    expect(button("同步到 CPA")).toBeTruthy();
    await act(async () => button("同步到 CPA")?.click());
    await settle();
    expect(document.querySelector('.brokerRowFeedback[role="alert"]')?.textContent).toContain("服务器文件读写失败");
    expect(button("重试同步")).toBeTruthy();
    expect(button("暂停 CPA 同步")).toBeUndefined();
    await act(async () => button("重试同步")?.click());
    await settle();
    expect(button("同步中…")).toHaveProperty("disabled", true);
    await act(async () => {
      remote = { ...remote, cpa_sync_error: null, cpa_synced_generation: 2 };
      completeRetry?.(remote);
    });
    await settle();
    expect(cpaCalls).toEqual([{ profileId: "profile-1", enabled: true }, { profileId: "profile-1", enabled: true }]);
    expect(button("暂停 CPA 同步")).toBeTruthy();
    expect(document.querySelector('.brokerRowFeedback[role="alert"]')).toBeNull();
  });

  it("reports a CPA storage error separately from the reauthorization action", async () => {
    const remote = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, refresh_count: 0, automatic_refresh_count: 0, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: true, cpa_synced_generation: null, cpa_sync_error: "storage", cockpit_synced_generation: null };
    const calls: string[] = [];
    const call: AuthCall = async function call<T>(command: string): Promise<T> { calls.push(command); return overview(remote) as T; };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    expect(document.body.textContent).toContain("服务器文件读写失败，请检查同步服务");
    const reauthorize = [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.trim() === "重新授权");
    expect(reauthorize).toBeTruthy();
    expect(document.body.textContent).not.toContain("覆盖 CPA");
    await act(async () => reauthorize?.click());
    await settle();
    expect(calls).toContain("login_account_auth");
    expect(calls).toContain("broker_push_account");
    expect(calls).not.toContain("broker_set_cpa");
  });

  it("keeps authorization progress and errors visible when changing the selected view", async () => {
    let failLogin: ((reason: Error) => void) | undefined;
    const data = overview(null);
    data.accounts[0].local = { ...data.accounts[0].local, state: "missing" };
    const other = { ...data.accounts[0], name: "other@example.com", profile_id: "profile-2" };
    data.accounts.push(other);
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      if (command === "broker_overview") return data as T;
      if (command === "login_account_auth") return await new Promise<T>((_, reject) => { failLogin = reject; });
      return null as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1", accountVisible: true })));
    await settle();
    const authorize = [...document.querySelectorAll("button")].find(button => button.textContent === "授权并纳管");
    await act(async () => authorize?.click());
    await settle();
    expect(document.querySelector('.brokerRowFeedback[role="status"]')?.textContent).toContain("demo@example.com");
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-2", accountVisible: false, children: createElement("p", null, "账号资料") })));
    expect(document.querySelector('.brokerRowFeedback[role="status"]')?.textContent).toContain("demo@example.com");
    expect(document.body.textContent).toContain("账号资料");
    await act(async () => failLogin?.(new Error("上游席位已占满")));
    await settle();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("demo@example.com");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("上游席位已占满");
    expect(document.querySelector('.brokerRowFeedback[role="status"]')).toBeNull();
  });

  it("retains last known Broker metadata during a temporary service outage", async () => {
    const remote = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    let data = overview(remote);
    const changes: BrokerOverview[] = [];
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      if (command === "broker_overview") return data as T;
      if (command === "broker_quota_snapshot") return {
        account_id: remote.account_id,
        email: remote.email,
        fetched_at: 1_899_000_000,
        generation: remote.generation,
        windows: [],
        reset_count: null,
        reset_count_available: false,
      } as T;
      return null as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1", onOverviewChange: data => changes.push(data) })));
    await settle();
    data = { ...data, connected: false, accounts: data.accounts.map(row => ({ ...row, local: { ...row.local, authority: "broker" }, remote: null })) };
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="读取授权状态"]')?.click());
    await settle();
    expect(changes.at(-1)?.accounts[0].remote?.generation).toBe(3);
    expect(document.body.textContent).toContain("已保存的连接配置会继续使用");
    expect(document.querySelector('.brokerAuthStatus-authorized')).not.toBeNull();
    expect([...document.querySelectorAll<HTMLButtonElement>('.brokerRow button')].every(button => button.disabled)).toBe(true);
  });

  it("offers JSON export with token clearing unchecked for a Broker-owned grant", async () => {
    const remote = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, refresh_count: 0, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: true, cpa_synced_generation: 3, cpa_sync_error: null, cockpit_synced_generation: null };
    const call: AuthCall = async function call<T>(command: string): Promise<T> { if (command === "broker_overview") return overview(remote) as T; return overview(remote) as T; };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    const button = [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.includes("导出 JSON"));
    expect(button).toBeTruthy();
    await act(async () => button?.click());
    await settle();
    expect(document.querySelector('[aria-label="导出 JSON"]')?.classList.contains("brokerJsonCard")).toBe(true);
    expect(document.body.textContent).toContain("清空 refresh_token（推荐）");
    expect(document.querySelector('input[type="checkbox"]')).toHaveProperty("checked", false);
    expect(document.body.textContent).toContain("未勾选清空：真实 refresh_token 会写入导出文件");
    expect(document.body.textContent).toContain("Cockpit Tools");
    expect(document.body.textContent).toContain("Sub2API");
  });

  it("closes the export card as soon as saving starts", async () => {
    const remote = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: true, cpa_synced_generation: 3, cpa_sync_error: null, cockpit_synced_generation: null };
    let finishExport!: (value: { path: string; format: string; account_count: number; refresh_token_exported: boolean }) => void;
    const exportPending = new Promise<{ path: string; format: string; account_count: number; refresh_token_exported: boolean }>((resolve) => { finishExport = resolve; });
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      if (command === "broker_overview") return overview(remote) as T;
      if (command === "broker_export_json") return exportPending as T;
      return overview(remote) as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === "导出 JSON")?.click());
    await settle();
    const save = [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.includes("保存 JSON"));
    expect(save).toBeTruthy();
    await act(async () => save?.click());
    await settle();
    expect(document.querySelector('[aria-label="导出 JSON"]')).toBeNull();
    finishExport({ path: "/tmp/demo.json", format: "官方 auth.json", account_count: 1, refresh_token_exported: true });
    await settle();
    expect(document.body.textContent).toContain("demo@example.com 的 官方 auth.json 已保存");
  });

  it.each([true, false])("reports delivery without claiming final Cockpit save (background requested: %s)", async (backgroundRequested) => {
    const remote = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, refresh_count: 0, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const calls: Array<{ command: string; args?: unknown }> = [];
    const call: AuthCall = async function call<T>(command: string, args?: unknown): Promise<T> {
      calls.push({ command, args });
      if (command === "broker_overview") return overview(remote) as T;
      if (command === "broker_import_cockpit_access") return { email: remote.email, account_id: remote.account_id, generation: 3, expires_at: remote.expires_at, handed_off: true, background_requested: backgroundRequested, background_note: backgroundRequested ? null : "macOS 未接受 Cockpit 隐藏请求；已尝试恢复原前台" } as T;
      return overview(remote) as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    const button = [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.includes("导入 Cockpit"));
    expect(button).toBeTruthy();
    await act(async () => button?.click());
    await settle();
    expect(calls.map(item => item.command)).toContain("broker_import_cockpit_access");
    expect(calls.find(item => item.command === "broker_import_cockpit_access")?.args).toEqual({ profileId: "profile-1" });
    expect(document.body.textContent).toContain("Cockpit 已接收凭据");
    expect(document.body.textContent).toContain("保存并读取一次额度");
    expect(document.body.textContent).toContain("官方未回传最终结果");
    expect(document.body.textContent).toContain("已接收 · 保存待确认");
    expect(document.body.textContent?.includes("macOS 未接受 Cockpit 隐藏请求")).toBe(!backgroundRequested);
    expect(document.body.textContent).not.toContain("导入成功");
    expect(document.body.textContent).not.toContain("已确认");
    expect(document.body.textContent).not.toContain("已刷新一次");
    expect(calls.some(item => ["broker_refresh_account", "broker_export_json", "broker_set_cpa"].includes(item.command))).toBe(false);
    remote.generation = 4;
    await act(async () => (document.querySelector('[aria-label="读取授权状态"]') as HTMLButtonElement).click());
    await settle();
    expect(document.body.textContent).not.toContain("已接收 · 保存待确认");
    expect(document.body.textContent).toContain("按需导入 · 不自动续期");
  });

  it("orders refresh, quota, CPA, Cockpit import, and export actions", async () => {
    const remote = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, refresh_count: 0, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const call: AuthCall = async function call<T>(command: string): Promise<T> { return (command === "broker_overview" ? overview(remote) : null) as T; };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1", workbenchHeader: () => null })));
    await settle();
    const actionLabels = [...document.querySelectorAll(".brokerRowActions button")].map(button => button.textContent?.trim());
    expect(actionLabels).toEqual(["立即刷新", "读取额度", "同步到 CPA", "导入 Cockpit", "导出 JSON"]);
  });

  it("blocks repeated Cockpit clicks and recovers after handoff failure without claiming import", async () => {
    const remote: BrokerMetadata = { key: "profile-1", email: local.email, account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    let rejectImport: ((error: Error) => void) | undefined;
    const commands: string[] = [];
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      commands.push(command);
      if (command === "broker_overview") return overview(remote) as T;
      if (command === "broker_import_cockpit_access") return new Promise((_resolve, reject) => { rejectImport = reject; });
      return null as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    const findButton = () => [...document.querySelectorAll("button")].find(button => /(导入 Cockpit|导入中)/.test(button.textContent ?? ""));
    await act(async () => { findButton()?.click(); findButton()?.click(); });
    await settle();
    expect(findButton()?.disabled).toBe(true);
    expect(findButton()?.textContent).toContain("导入中…");
    expect(commands.filter(command => command === "broker_import_cockpit_access")).toHaveLength(1);
    expect(commands.filter(command => command === "broker_overview")).toHaveLength(1);
    await act(async () => rejectImport?.(new Error("Cockpit 未在有效期内读取导入包，未确认导入")));
    await settle();
    expect(findButton()?.disabled).toBe(false);
    expect(commands.filter(command => command === "broker_overview")).toHaveLength(1);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("未确认导入");
    expect(document.body.textContent).not.toContain("Cockpit 已接收凭据");
    expect(document.body.textContent).not.toContain("已接收 · 保存待确认");
  });

  it("does not offer Cockpit import for invalidated grants and disables it offline", async () => {
    const remote: BrokerMetadata = { key: "profile-1", email: local.email, account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, next_refresh_at: 1_899_900_000, next_retry_at: null, error: "reauth_required", cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    let data = overview(remote);
    const call: AuthCall = async function call<T>(command: string): Promise<T> { return (command === "broker_overview" ? data : null) as T; };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    expect([...document.querySelectorAll("button")].some(button => button.textContent === "导入 Cockpit")).toBe(false);
    data = { ...overview({ ...remote, error: null }), connected: false };
    await act(async () => (document.querySelector('[aria-label="读取授权状态"]') as HTMLButtonElement).click());
    await settle();
    expect([...document.querySelectorAll("button")].find(button => button.textContent === "导入 Cockpit")?.disabled).toBe(true);
  });

  it.each(["auth_json", "cockpit_tools", "cpa", "sub2api"])("preserves refresh tokens by default and clears them only when selected for %s export", async (format) => {
    const remote = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, refresh_count: 0, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: true, cpa_synced_generation: 3, cpa_sync_error: null, cockpit_synced_generation: null };
    const calls: Array<{ command: string; args?: unknown }> = [];
    const call: AuthCall = async function call<T>(command: string, args?: unknown): Promise<T> {
      calls.push({ command, args });
      return overview(remote) as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    const openExport = () => [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.trim() === "导出 JSON");
    const selectFormat = async () => {
      const select = document.querySelector<HTMLSelectElement>('[aria-label="导出 JSON"] select')!;
      await act(async () => { select.value = format; select.dispatchEvent(new Event("change", { bubbles: true })); });
    };
    await act(async () => openExport()?.click());
    await settle();
    const checkbox = document.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    await selectFormat();
    const save = [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.includes("保存 JSON"));
    await act(async () => save?.click());
    await settle();
    expect(calls.find(item => item.command === "broker_export_json")?.args).toEqual({ profileId: "profile-1", accountName: "demo@example.com", format, includeRefreshToken: true });
    await act(async () => openExport()?.click());
    await settle();
    const secondCheckbox = document.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(secondCheckbox.checked).toBe(false);
    await selectFormat();
    await act(async () => secondCheckbox.click());
    expect(secondCheckbox.checked).toBe(true);
    expect(document.body.textContent).toContain("已勾选清空：只导出 access token / id token");
    const secondSave = [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.includes("保存 JSON"));
    await act(async () => secondSave?.click());
    await settle();
    expect(calls.filter(item => item.command === "broker_export_json").at(-1)?.args).toEqual({ profileId: "profile-1", accountName: "demo@example.com", format, includeRefreshToken: false });
    await act(async () => openExport()?.click());
    await settle();
    expect(document.querySelector('input[type="checkbox"]')).toHaveProperty("checked", false);
    expect(document.body.textContent).toContain("未勾选清空：真实 refresh_token 会写入导出文件");
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="关闭导出 JSON"]')?.click());
    await act(async () => openExport()?.click());
    await settle();
    expect(document.querySelector('input[type="checkbox"]')).toHaveProperty("checked", false);
    expect(calls.filter(item => item.command === "broker_export_json")).toHaveLength(2);
  });

  it("filters the account list into all, authorized, and unauthorized views", async () => {
    const remote = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, refresh_count: 0, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: true, cpa_synced_generation: 3, cpa_sync_error: null, cockpit_synced_generation: null };
    const base = overview(remote);
    const unauthorized = { ...base.accounts[0], name: "unmanaged@example.com", profile_id: "profile-2", local: { ...local, account: "unmanaged@example.com", email: "unmanaged@example.com", state: "missing" as const }, remote: null };
    const data = { ...base, accounts: [base.accounts[0], unauthorized] };
    const call: AuthCall = async function call<T>(command: string): Promise<T> { if (command === "broker_overview") return data as T; return data as T; };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    expect(document.body.textContent).toContain("全部 2");
    expect(document.body.textContent).toContain("已授权 1");
    expect(document.body.textContent).toContain("未授权 1");
    const unauthorizedTab = [...document.querySelectorAll('[role="tab"]')].find(candidate => candidate.textContent?.includes("未授权"));
    await act(async () => (unauthorizedTab as HTMLElement | undefined)?.click());
    await settle();
    expect(document.body.textContent).toContain("显示 1 / 2 个账号");
    expect(document.body.textContent).toContain("unmanaged@example.com");
    expect(document.body.textContent).not.toContain("demo@example.com");
  });

  it("moves an invalidated Broker grant to unauthorized with a historical red state", async () => {
    const valid = { key: "profile-1", email: "valid@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, refresh_count: 1, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const invalid = { ...valid, key: "profile-2", email: "invalid@example.com", account_id: "acct-2", error: "reauth_required" as const };
    const base = overview(valid);
    const data = { ...base, accounts: [{ ...base.accounts[0], name: valid.email, profile_id: valid.key, local: { ...local, account: valid.email, email: valid.email }, remote: valid }, { ...base.accounts[0], name: invalid.email, profile_id: invalid.key, local: { ...local, account: invalid.email, email: invalid.email }, remote: invalid }] };
    const call: AuthCall = async function call<T>(command: string): Promise<T> { return command === "broker_overview" ? data as T : data as T; };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    expect(document.body.textContent).toContain("全部 2");
    expect(document.body.textContent).toContain("已授权 1");
    expect(document.body.textContent).toContain("未授权 1");
    expect(document.body.textContent).toContain("曾授权失效 1");
    const invalidRow = [...document.querySelectorAll<HTMLElement>(".brokerRow")].find(row => row.textContent?.includes("invalid@example.com"));
    expect(invalidRow?.textContent).toContain("未授权 · 授权已失效");
    expect(invalidRow?.querySelector(".brokerAuthStatus-reauth_required")).toBeTruthy();
    expect(invalidRow?.textContent).toContain("续期凭据失效，已停止自动续期。");
    expect(invalidRow?.textContent).not.toContain("曾授权 · 授权已失效");
    expect(invalidRow?.querySelector('button')?.textContent).toContain("重新授权");
    const authorizedTab = [...document.querySelectorAll('[role="tab"]')].find(candidate => candidate.textContent?.includes("已授权"));
    await act(async () => (authorizedTab as HTMLButtonElement | undefined)?.click());
    await settle();
    expect(document.body.textContent).not.toContain("invalid@example.com");
    expect(document.body.textContent).toContain("valid@example.com");
  });

  it("provides a clickable historical-invalidated shortcut with the exact accounts", async () => {
    const valid = { key: "profile-1", email: "valid@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, refresh_count: 1, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const invalid = { ...valid, key: "profile-2", email: "invalid@example.com", account_id: "acct-2", error: "reauth_required" as const };
    const otherInvalid = { ...valid, key: "profile-3", email: "other-invalid@example.com", account_id: "acct-3", error: "recovery_required" as const };
    const base = overview(valid);
    const rows = [valid, invalid, otherInvalid].map((remote) => ({ ...base.accounts[0], name: remote.email, profile_id: remote.key, local: { ...local, account: remote.email, email: remote.email }, remote }));
    const call: AuthCall = async function call<T>(): Promise<T> { return { ...base, accounts: rows } as T; };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, focusedAccount: "valid@example.com" })));
    await settle();
    const shortcut = document.querySelector<HTMLButtonElement>(".brokerIssueFilter");
    expect(shortcut?.textContent).toContain("曾授权失效 2");
    await act(async () => shortcut?.click());
    await settle();
    expect(document.body.textContent).toContain("显示 2 / 3 个账号 · 仅显示曾授权失效账号");
    expect(Array.from(document.querySelectorAll(".brokerRowMain strong"), (element) => element.textContent)).toEqual(["invalid@example.com", "other-invalid@example.com"]);
    expect(document.querySelector<HTMLInputElement>('input[aria-label="搜索授权账号"]')?.value).toBe("");
    expect(shortcut?.getAttribute("aria-pressed")).toBe("true");
    await act(async () => shortcut?.click());
    await settle();
    expect(document.body.textContent).toContain("显示 3 / 3 个账号");
  });

  it("keeps temporary Broker failures authorized and explains the warning", async () => {
    const remote = { key: "profile-1", email: "temporary@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, refresh_count: 0, next_refresh_at: 1_899_900_000, next_retry_at: 1_899_900_000, error: "service_unavailable" as const, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const data = { ...overview(remote), accounts: [{ ...overview(remote).accounts[0], name: remote.email, profile_id: remote.key, local: { ...local, account: remote.email, email: remote.email }, remote }] };
    const call: AuthCall = async function call<T>(): Promise<T> { return data as T; };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    expect(document.body.textContent).toContain("已授权 1");
    expect(document.body.textContent).toContain("授权服务暂不可用，按计划重试");
    expect(document.querySelector(".brokerAuthStatus-authorized")).toBeTruthy();
    expect(document.querySelector(".brokerAuthStatus-reauth_required")).toBeNull();
  });

  it("searches an account in the renewal pane and exposes direct authorization", async () => {
    const base = overview();
    const unauthorized = {
      ...base.accounts[0],
      name: "target@example.com",
      profile_id: "profile-target",
      local: { ...local, account: "target@example.com", state: "missing" as const },
      remote: null,
    };
    const data = { ...base, accounts: [base.accounts[0], unauthorized] };
    const calls: string[] = [];
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      calls.push(command);
      return data as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, embedded: true })));
    await settle();
    const search = document.querySelector('input[aria-label="搜索授权账号"]') as HTMLInputElement;
    expect(search).toBeTruthy();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(search, "target@example.com");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
    expect(document.body.textContent).toContain("target@example.com");
    expect(document.body.textContent).not.toContain("demo@example.com");
    const authorize = [...document.querySelectorAll("button")].find((candidate) => candidate.textContent?.includes("授权并纳管"));
    expect(authorize).toBeTruthy();
    expect((authorize as HTMLButtonElement).disabled).toBe(false);
    await act(async () => authorize?.click());
    await settle();
    expect(calls).toContain("login_account_auth");
    expect(calls).toContain("broker_push_account");
  });

  it("allows a missing grant to start browser authorization after an old external authority record", async () => {
    const data = {
      ...overview(),
      accounts: [{
        ...overview().accounts[0],
        local: { ...local, state: "missing" as const, authority: "cpa" as const },
      }],
    };
    const calls: string[] = [];
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      calls.push(command);
      return data as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    const button = [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.includes("授权并纳管"));
    expect(button).toBeTruthy();
    expect((button as HTMLButtonElement).disabled).toBe(false);
    await act(async () => button?.click());
    await settle();
    expect(calls).toContain("login_account_auth");
    expect(calls).toContain("broker_push_account");
  });

  it("allows a new browser grant when a live credential belongs to another tool", async () => {
    const data = overview();
    data.accounts[0].local = { ...local, authority: "cockpit" };
    const calls: string[] = [];
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      calls.push(command);
      return command === "active_account_auth" ? null as T : data as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" })));
    await settle();
    const authorize = [...document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "重新授权并纳管")!;
    expect(authorize.disabled).toBe(false);
    expect(document.body.textContent).toContain("当前凭据由 Cockpit Tools 管理");
    await act(async () => authorize.click());
    await settle();
    expect(calls.indexOf("login_account_auth")).toBeLessThan(calls.indexOf("broker_push_account"));
    expect(calls).toContain("login_account_auth");
    expect(calls).toContain("broker_push_account");
    expect(calls).not.toContain("refresh_account_auth");
    expect(calls).not.toContain("broker_set_cpa");
  });

  it("preserves an imported refresh token by default and clears it only when selected", async () => {
    const calls: Array<{ command: string; args?: unknown }> = [];
    const preview = { path: "/tmp/input.json", detected_format: "官方 auth.json", account_count: 1, accounts: [{ email: "demo@example.com", account_id: "acct-1", has_access_token: true, has_id_token: true, has_refresh_token: true }], contains_refresh_token: true, message: "检测到 refresh_token" };
    const call: AuthCall = async function call<T>(command: string, args?: unknown): Promise<T> {
      calls.push({ command, args });
      if (command === "choose_broker_json_import_path") return "/tmp/input.json" as T;
      if (command === "broker_preview_json") return preview as T;
      return overview() as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    const importButton = [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.includes("导入/转换 JSON"));
    await act(async () => importButton?.click());
    await settle();
    await act(async () => [...document.querySelectorAll("button")].find(candidate => candidate.textContent === "仅转换文件")?.click());
    await settle();
    expect(document.body.textContent).toContain("默认保留输入文件中的真实 refresh_token");
    const checkbox = document.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    const convert = [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.includes("转换并保存"));
    await act(async () => convert?.click());
    await settle();
    expect(calls.find(item => item.command === "broker_convert_json")?.args).toEqual({ path: "/tmp/input.json", format: "auth_json", includeRefreshToken: true });
    await act(async () => importButton?.click());
    await settle();
    await act(async () => [...document.querySelectorAll("button")].find(candidate => candidate.textContent === "仅转换文件")?.click());
    await settle();
    await act(async () => (document.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
    await act(async () => [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.includes("转换并保存"))?.click());
    await settle();
    expect(calls.filter(item => item.command === "broker_convert_json").at(-1)?.args).toEqual({ path: "/tmp/input.json", format: "auth_json", includeRefreshToken: false });
    expect(calls.some(item => item.command === "broker_import_json")).toBe(false);
  });

  it("imports a complete file into Broker and immediately reveals the managed account without a browser login or CPA sync", async () => {
    const selectedProfiles: string[] = [];
    const calls: Array<{ command: string; args?: unknown }> = [];
    const preview = { path: "/tmp/input.json", detected_format: "官方 auth.json", account_count: 1, accounts: [{ email: "demo@example.com", account_id: "acct-1", has_access_token: true, has_id_token: true, has_refresh_token: true }], contains_refresh_token: true, message: "检测到 refresh_token" };
    let remote: BrokerMetadata | null = null;
    const call: AuthCall = async function call<T>(command: string, args?: unknown): Promise<T> {
      calls.push({ command, args });
      if (command === "active_account_auth") return null as T;
      if (command === "choose_broker_json_import_path") return preview.path as T;
      if (command === "broker_preview_json") return preview as T;
      if (command === "broker_import_json") {
        remote = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 1, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
        return { email: remote.email, account_id: remote.account_id, profile_id: remote.key, generation: remote.generation } as T;
      }
      return { ...overview(remote), accounts: [{ ...overview(remote).accounts[0], local: { ...local, state: "missing" } }] } as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, focusedAccount: "other@example.com", onImportedAccount: profile => selectedProfiles.push(profile) })));
    await settle();
    await act(async () => [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.includes("导入/转换 JSON"))?.click());
    await settle();
    expect(document.querySelector('[aria-label="JSON 处理方式"] [aria-pressed="true"]')?.textContent).toBe("导入并纳管");
    expect(document.querySelector('input[type="checkbox"]')).toBeNull();
    const importButton = [...document.querySelectorAll("button")].find(candidate => candidate.textContent === "确认导入并纳管")!;
    expect(importButton.disabled).toBe(false);
    await act(async () => importButton.click());
    await settle();
    expect(calls.find(item => item.command === "broker_import_json")?.args).toEqual({ path: preview.path, email: "demo@example.com", accountId: "acct-1" });
    expect(calls.some(item => ["broker_convert_json", "login_account_auth", "broker_set_cpa"].includes(item.command))).toBe(false);
    expect(selectedProfiles).toEqual(["profile-1"]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector<HTMLInputElement>('[aria-label="搜索授权账号"]')?.value).toBe("demo@example.com");
    expect(document.body.textContent).toContain("已导入并纳管");
    expect(document.body.textContent).toContain("已授权 · NoTrace Broker 自动续期");
    expect(document.body.textContent).toContain("同步到 CPA");
  });

  it("keeps import errors visible inside the dialog and allows retrying the same file", async () => {
    const preview = { path: "/tmp/input.json", detected_format: "官方 auth.json", account_count: 1, accounts: [{ email: "demo@example.com", account_id: "acct-1", has_access_token: true, has_id_token: true, has_refresh_token: true }], contains_refresh_token: true, message: "检测到 refresh_token" };
    let attempts = 0;
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      if (command === "choose_broker_json_import_path") return preview.path as T;
      if (command === "broker_preview_json") return preview as T;
      if (command === "broker_import_json") { attempts++; throw new Error("无法连接 Broker，请稍后重试"); }
      return overview() as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    await act(async () => [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.includes("导入/转换 JSON"))?.click());
    await settle();
    const confirm = () => [...document.querySelectorAll("button")].find(candidate => candidate.textContent === "确认导入并纳管")!;
    await act(async () => confirm().click());
    await settle();
    expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain("无法连接 Broker");
    expect(confirm().disabled).toBe(false);
    await act(async () => confirm().click());
    await settle();
    expect(attempts).toBe(2);
    expect(document.body.textContent).not.toContain("已导入并纳管");
  });

  it("explains why an access-only file cannot be managed and still offers file conversion", async () => {
    const preview = { path: "/tmp/input.json", detected_format: "官方 auth.json", account_count: 1, accounts: [{ email: "demo@example.com", account_id: "acct-1", has_access_token: true, has_id_token: true, has_refresh_token: false }], contains_refresh_token: false, message: "access-only" };
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      if (command === "choose_broker_json_import_path") return preview.path as T;
      if (command === "broker_preview_json") return preview as T;
      return overview() as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    await act(async () => [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.includes("导入/转换 JSON"))?.click());
    await settle();
    expect([...document.querySelectorAll("button")].find(candidate => candidate.textContent === "确认导入并纳管")?.disabled).toBe(true);
    expect(document.body.textContent).toContain("此账号缺少 refresh_token，不能纳管");
    await act(async () => [...document.querySelectorAll("button")].find(candidate => candidate.textContent === "仅转换文件")?.click());
    await settle();
    expect([...document.querySelectorAll("button")].find(candidate => candidate.textContent?.includes("转换并保存"))?.disabled).toBe(false);
  });
  it("shows progress and cancellation while login is pending and does not hand off after cancellation", async () => {
    const data = overview();
    data.accounts[0].local = { ...local, state: "missing" };
    const commands: string[] = [];
    let rejectLogin: (error: Error) => void = () => {};
    const call: AuthCall = async function<T>(command: string): Promise<T> {
      commands.push(command);
      if (command === "broker_overview") return data as T;
      if (command === "active_account_auth") return null as T;
      if (command === "login_account_auth") return new Promise<T>((_resolve, reject) => { rejectLogin = reject; });
      if (command === "cancel_account_auth") { rejectLogin(new Error("授权已取消")); return true as T; }
      return undefined as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    const authorize = [...document.querySelectorAll("button")].find(button => button.textContent === "授权并纳管")!;
    await act(async () => authorize.click());
    expect(authorize.disabled).toBe(true);
    expect(document.body.textContent).toContain("正在准备官方授权");
    const cancel = [...document.querySelectorAll("button")].find(button => button.textContent === "取消授权")!;
    await act(async () => cancel.click());
    await settle();
    expect(document.querySelector('.brokerRow [role="alert"]')?.textContent).toContain("授权已取消");
    expect(authorize.disabled).toBe(false);
    expect(commands.filter(command => command === "login_account_auth")).toHaveLength(1);
    expect(commands).not.toContain("broker_push_account");
  });

  it("shows and cancels an authorization started before this panel was opened", async () => {
    let active: unknown = { account: "previous@example.com", phase: "waiting_browser", started_at: 1, cancelling: false };
    const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
    const call: AuthCall = async function<T>(command: string, args: Record<string, unknown>): Promise<T> {
      calls.push({ command, args });
      if (command === "active_account_auth") return active as T;
      if (command === "cancel_account_auth") { active = null; return true as T; }
      return overview() as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    expect(document.body.textContent).toContain("previous@example.com");
    expect(document.body.textContent).toContain("授权页已打开");
    const cancel = [...document.querySelectorAll("button")].find(button => button.textContent === "取消授权")!;
    await act(async () => cancel.click());
    expect(calls.find(call => call.command === "cancel_account_auth")?.args).toEqual({ name: "previous@example.com" });
  });

  it("hands off a successful login when a late cancellation was not accepted by the native worker", async () => {
    const data = overview();
    data.accounts[0].local = { ...local, state: "missing" };
    const commands: string[] = [];
    let finishLogin: (value: unknown) => void = () => {};
    const call: AuthCall = async function<T>(command: string): Promise<T> {
      commands.push(command);
      if (command === "broker_overview") return data as T;
      if (command === "active_account_auth") return null as T;
      if (command === "login_account_auth") return new Promise<T>(resolve => { finishLogin = value => resolve(value as T); });
      if (command === "cancel_account_auth") return false as T;
      return null as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    const findButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === label)!;
    await act(async () => findButton("授权并纳管").click());
    await act(async () => findButton("取消授权").click());
    await act(async () => finishLogin(local));
    await settle();
    expect(commands).toContain("broker_push_account");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.textContent).toContain("授权已交给 Broker");
  });

  it("keeps search available when status cannot be loaded", async () => {
    const call: AuthCall = async function<T>(command: string): Promise<T> {
      if (command === "active_account_auth") return null as T;
      throw new Error("offline");
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call })));
    await settle();
    expect(document.querySelector('input[aria-label="搜索授权账号"]')).not.toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("无法读取统一授权状态");
  });

  it.each([0, null, 2])("gates reset-card use by official availability (%s)", async (count) => {
    const remote: BrokerMetadata = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 9, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const calls: string[] = [];
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      calls.push(command);
      if (command === "broker_overview") return overview(remote) as T;
      if (command === "broker_quota_snapshot") return { account_id: remote.account_id, email: remote.email, fetched_at: 1_899_000_000, generation: 9, windows: [], reset_count: count, reset_count_available: count !== null } as T;
      return null as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" })));
    await settle();
    const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.trim() === "使用重置卡")!;
    expect(button.disabled).toBe(count === null || count === 0);
    expect(calls).not.toContain("broker_consume_quota_reset");
  });

  it.each([
    ["reset", "已使用 1 张重置卡"],
    ["already_redeemed", "此次重置已完成，未重复消耗重置卡"],
    ["nothing_to_reset", "当前额度无需重置，未消耗重置卡"],
    ["no_credit", "没有可用重置卡"],
  ])("confirms a single reset and rereads official usage after %s", async (outcome, message) => {
    const remote: BrokerMetadata = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 9, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
    let reads = 0;
    let resolveReset: ((value: { outcome: string }) => void) | undefined;
    const call: AuthCall = async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
      calls.push({ command, args });
      if (command === "broker_overview") return overview(remote) as T;
      if (command === "broker_quota_snapshot") {
        reads++;
        return { account_id: remote.account_id, email: remote.email, fetched_at: 1_899_000_000, generation: 9, windows: [], reset_count: reads === 1 ? 2 : 1, reset_count_available: true } as T;
      }
      if (command === "broker_consume_quota_reset") return await new Promise<{ outcome: string }>(resolve => { resolveReset = resolve; }) as T;
      return null as T;
    };
    const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.trim() === name)!;
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" })));
    await settle();
    await act(async () => button("使用重置卡").click());
    expect(document.querySelector('[aria-label="确认使用重置卡"]')?.textContent).toContain("demo@example.com");
    expect(calls.filter(c => c.command === "broker_consume_quota_reset")).toHaveLength(0);
    await act(async () => button("取消").click());
    expect(document.querySelector('[aria-label="确认使用重置卡"]')).toBeNull();
    await act(async () => button("使用重置卡").click());
    const confirm = button("确认使用");
    await act(async () => { confirm.click(); confirm.click(); });
    expect(calls.filter(c => c.command === "broker_consume_quota_reset")).toHaveLength(1);
    expect(button("正在重置…").disabled).toBe(true);
    await act(async () => resolveReset?.({ outcome })); await settle();
    expect(reads).toBe(2);
    expect(document.body.textContent).toContain(message);
    expect(document.querySelector(".brokerQuotaResetCredits")?.textContent).toContain("1 次");
    const resetArgs = calls.find(c => c.command === "broker_consume_quota_reset")!.args;
    expect(resetArgs).toMatchObject({ profileId: "profile-1", accountId: "acct-1" });
    expect(resetArgs.requestId).toEqual(expect.any(String));
    expect(calls.some(c => ["broker_refresh_account", "broker_set_cpa", "login_account_auth"].includes(c.command))).toBe(false);
  });

  it("retries an uncertain reset with the same request ID", async () => {
    const remote: BrokerMetadata = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 9, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const ids: string[] = [];
    const call: AuthCall = async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
      if (command === "broker_overview") return overview(remote) as T;
      if (command === "broker_quota_snapshot") return { account_id: remote.account_id, email: remote.email, fetched_at: 1_899_000_000, generation: 9, windows: [], reset_count: 2, reset_count_available: true } as T;
      if (command === "broker_consume_quota_reset") {
        ids.push(String(args.requestId));
        if (ids.length === 1) throw Error("连接中断");
        return { outcome: "already_redeemed" } as T;
      }
      return null as T;
    };
    const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.trim() === name)!;
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" })));
    await settle();
    await act(async () => button("使用重置卡").click());
    await act(async () => button("确认使用").click()); await settle();
    expect(document.body.textContent).toContain("重试会继续确认同一次重置");
    await act(async () => button("重试此次重置").click());
    await act(async () => button("确认使用").click()); await settle();
    expect(ids).toHaveLength(2); expect(ids[0]).toBe(ids[1]);
    expect(document.body.textContent).toContain("未重复消耗重置卡");
  });

  it("keeps a completed request retryable when the follow-up usage read fails", async () => {
    const remote: BrokerMetadata = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 9, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: null, cpa_sync_error: null, cockpit_synced_generation: null };
    const ids: string[] = []; let reads = 0;
    const call: AuthCall = async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
      if (command === "broker_overview") return overview(remote) as T;
      if (command === "broker_quota_snapshot") {
        if (++reads === 2) throw Error("额度读取暂不可用");
        return { account_id: remote.account_id, email: remote.email, fetched_at: 1_899_000_000, generation: 9, windows: [], reset_count: reads > 2 ? 1 : 2, reset_count_available: true } as T;
      }
      if (command === "broker_consume_quota_reset") { ids.push(String(args.requestId)); return { outcome: ids.length === 1 ? "reset" : "already_redeemed" } as T; }
      return null as T;
    };
    const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.trim() === name)!;
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" }))); await settle();
    await act(async () => button("使用重置卡").click()); await act(async () => button("确认使用").click()); await settle();
    expect(document.body.textContent).toContain("已使用 1 张重置卡");
    expect(document.body.textContent).toContain("额度读取暂不可用");
    await act(async () => button("重试此次重置").click()); await act(async () => button("确认使用").click()); await settle();
    expect(ids).toHaveLength(2); expect(ids[0]).toBe(ids[1]);
    expect(document.body.textContent).toContain("未重复消耗重置卡");
  });

  it("closes JSON dialogs with Escape and returns focus to the invoking control", async () => {
    const remote = { key: "profile-1", email: "demo@example.com", account_id: "acct-1", plan_type: "plus", expires_at: 1_900_000_000, last_refresh_at: 1_899_000_000, generation: 3, next_refresh_at: 1_899_900_000, next_retry_at: null, error: null, cpa_enabled: false, cpa_synced_generation: 3, cpa_sync_error: null, cockpit_synced_generation: null };
    const call: AuthCall = async function call<T>(command: string): Promise<T> {
      if (command === "broker_overview") return overview(remote) as T;
      return null as T;
    };
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root?.render(createElement(BrokerPanel, { call, selectedProfileId: "profile-1" })));
    await settle();
    const findExportButton = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === "导出 JSON");
    const exportButton = findExportButton()!;
    exportButton.focus();
    await act(async () => exportButton.click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.activeElement).toBe(document.querySelector('[role="dialog"] button'));
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await act(async () => { await new Promise(resolve => window.requestAnimationFrame(resolve)); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(findExportButton());
  });

});
