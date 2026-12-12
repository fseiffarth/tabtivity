import { describe, it, expect } from "vitest";
import {
  dueAgentCronRuns,
  participatingAgentCmds,
  quietEndsAt,
  withCronMode,
  withQuiet,
  type AgentCron,
} from "../../lib/agents/agentCron";
import {
  IDLE_RECHECK_MS,
  MIN_SEND_GAP_MS,
  RESET_SETTLE_MS,
  VERIFY_AFTER_SEND_MS,
  openSessionReset,
  agentHasStoredLogin,
  type LoginBaseline,
  resetChainStep,
  resetDueCmds,
  signedOutToClear,
  usageNotCapable,
  warmupEndsChaining,
  warmupSignedOutVerdict,
} from "../../lib/agents/agentCronReset";
import { SESSION_WINDOW_MS } from "../../lib/agents/agentUsageResets";
import { parseUsageReport } from "../../../shared/usageReport";
import { warmupItems } from "../../lib/cockpit/tonight";
import { resetChainedCmds } from "../../stores/agentCronReset";

const at = (h: number, m = 0) => new Date(2026, 11, 7, h, m, 0, 0);

const open = (resets: string) =>
  parseUsageReport(`Current session: 12% used · resets ${resets}\nCurrent week (all models): 30% used · resets Dec 10, 9am`);
const idle = parseUsageReport("Current session: 0% used\nCurrent week (all models): 30% used · resets Dec 10, 9am");

describe("openSessionReset", () => {
  it("takes a session reset within one window", () => {
    expect(openSessionReset(open("3pm"), at(13))?.getTime()).toBe(at(15).getTime());
  });

  it("treats a stale time-only reset (rolled to tomorrow) as no window", () => {
    // At 15:05 "3pm" resolves to tomorrow 15:00: not a live window.
    expect(openSessionReset(open("3pm"), at(15, 5))).toBeNull();
  });

  it("ignores the weekly meter", () => {
    expect(openSessionReset(idle, at(13))).toBeNull();
  });
});

describe("resetChainStep", () => {
  it("waits for an open window's reset and remembers it saw one", () => {
    const step = resetChainStep({ report: open("3pm"), now: at(13), memory: {}, quietEndsAt: null });
    expect(step.send).toBe(false);
    expect(step.resetAt).toBe(at(15).getTime());
    expect(step.nextCheckAt).toBe(at(15).getTime() + RESET_SETTLE_MS);
    expect(step.memory.sawWindow).toBe(true);
  });

  it("sends when idle and verifies shortly after", () => {
    const step = resetChainStep({ report: idle, now: at(15, 2), memory: { lastSentAt: at(10).getTime(), sawWindow: true }, quietEndsAt: null });
    expect(step.send).toBe(true);
    expect(step.nextCheckAt).toBe(at(15, 2).getTime() + VERIFY_AFTER_SEND_MS);
    expect(step.memory).toEqual({ lastSentAt: at(15, 2).getTime(), sawWindow: false });
  });

  it("sends on the first read when idle (launch)", () => {
    expect(resetChainStep({ report: idle, now: at(8), memory: {}, quietEndsAt: null }).send).toBe(true);
  });

  it("never sends on a failed or unparsed read", () => {
    for (const report of [null, parseUsageReport("something else entirely")]) {
      const step = resetChainStep({ report, now: at(8), memory: {}, quietEndsAt: null });
      expect(step.send).toBe(false);
      expect(step.nextCheckAt).toBe(at(8).getTime() + IDLE_RECHECK_MS);
    }
  });

  it("holds during quiet hours until they end", () => {
    const end = at(6);
    const step = resetChainStep({ report: idle, now: at(2), memory: {}, quietEndsAt: end });
    expect(step.send).toBe(false);
    expect(step.nextCheckAt).toBe(end.getTime());
  });

  it("keeps the minimum gap after a send once windows are seen", () => {
    const sent = at(15).getTime();
    const step = resetChainStep({ report: idle, now: at(15, 10), memory: { lastSentAt: sent, sawWindow: true }, quietEndsAt: null });
    expect(step.send).toBe(false);
    expect(step.nextCheckAt).toBe(sent + MIN_SEND_GAP_MS);
  });

  it("falls back to one send per window when the readout never shows a window", () => {
    const sent = at(8).getTime();
    const later = resetChainStep({ report: idle, now: at(10), memory: { lastSentAt: sent, sawWindow: false }, quietEndsAt: null });
    expect(later.send).toBe(false);
    expect(later.nextCheckAt).toBe(at(10).getTime() + IDLE_RECHECK_MS);
    const due = resetChainStep({ report: idle, now: new Date(sent + SESSION_WINDOW_MS), memory: { lastSentAt: sent, sawWindow: false }, quietEndsAt: null });
    expect(due.send).toBe(true);
  });
});

describe("quiet hours", () => {
  const base: AgentCron = { enabled: true, mode: "reset" };

  it("are off unless enabled", () => {
    expect(quietEndsAt(base, at(2))).toBeNull();
  });

  it("wrap over midnight", () => {
    const cron = withQuiet(base, { enabled: true, from: "22:00", to: "06:00" });
    expect(quietEndsAt(cron, at(23))?.getTime()).toBe(new Date(2026, 11, 8, 6, 0).getTime());
    expect(quietEndsAt(cron, at(2))?.getTime()).toBe(at(6).getTime());
    expect(quietEndsAt(cron, at(6))).toBeNull();
    expect(quietEndsAt(cron, at(12))).toBeNull();
  });

  it("default to 00:00–06:00 once switched on", () => {
    const cron = withQuiet(base, { enabled: true });
    expect(quietEndsAt(cron, at(3))?.getTime()).toBe(at(6).getTime());
  });

  it("drop a malformed end and keep the default", () => {
    const cron = withQuiet(base, { enabled: true, to: "25:00" });
    expect(cron.quiet?.to).toBeUndefined();
  });
});

describe("reset mode and the times", () => {
  const cron: AgentCron = withCronMode(
    { enabled: true, times: ["09:00"], agents: { claude: { enabled: true }, gemini: { enabled: true }, codex: { enabled: false } } },
    "reset",
  );

  it("participating agents need no times", () => {
    expect(participatingAgentCmds({ ...cron, times: [] })).toEqual(["claude", "gemini"]);
  });

  it("chained agents skip the times, the rest keep them", () => {
    const chained = resetChainedCmds(participatingAgentCmds(cron), { gemini: { capable: false } });
    expect([...chained]).toEqual(["claude"]);
    const due = dueAgentCronRuns(cron, at(9, 1), new Set(), chained);
    expect(due.map((r) => r.cmd)).toEqual(["gemini"]);
  });

  it("Tonight shows a chained agent at its reset, not at the times", () => {
    const items = warmupItems(cron, at(8).getTime(), { claude: { capable: true, resetAt: at(11).getTime() }, gemini: { capable: false } });
    expect(items.map((i) => [i.title, i.at])).toEqual([
      ["claude", at(11).getTime() + RESET_SETTLE_MS],
      ["gemini", at(9).getTime()],
    ]);
  });
});

describe("usageNotCapable", () => {
  it("is true only for the codes that mean the CLI can never say", () => {
    expect(usageNotCapable("no_usage_readout")).toBe(true);
    expect(usageNotCapable("cli_timeout")).toBe(false);
    expect(usageNotCapable(undefined)).toBe(false);
  });
});

describe("warmupEndsChaining", () => {
  it("stops chaining a CLI that reads its quota but has no warm-up recipe", () => {
    expect(warmupEndsChaining("unsupported")).toBe(true);
    expect(warmupEndsChaining("started")).toBe(false);
    expect(warmupEndsChaining("failed")).toBe(false);
    expect(warmupEndsChaining("not_installed")).toBe(false);
  });
});

describe("agent cron — a signed-out agent", () => {
  it("is not the same as an unsupported one: chaining continues, only the sends wait", () => {
    expect(warmupEndsChaining("signed_out")).toBe(false);
    expect(warmupEndsChaining("unsupported")).toBe(true);
    expect(warmupSignedOutVerdict("signed_out")).toBe(true);
    expect(warmupSignedOutVerdict("started")).toBe(false);
    for (const outcome of ["unsupported", "not_installed", "failed"] as const) {
      expect(warmupSignedOutVerdict(outcome)).toBeNull();
    }
  });

  const base = {
    cmds: ["claude", "codex"],
    capable: () => true,
    nextCheckAt: () => undefined,
    now: 1_000,
  };

  it("is left out of reset mode's reads until it is cleared", () => {
    expect(resetDueCmds({ ...base, signedOut: new Set() })).toEqual(["claude", "codex"]);
    expect(resetDueCmds({ ...base, signedOut: new Set(["codex"]) })).toEqual(["claude"]);
    // The usual gates still apply to the others.
    expect(resetDueCmds({ ...base, signedOut: new Set(), capable: (c) => c !== "claude" })).toEqual(["codex"]);
    expect(resetDueCmds({ ...base, signedOut: new Set(), nextCheckAt: (c) => (c === "claude" ? 5_000 : 900) })).toEqual(["codex"]);
  });

  const login = (over: Record<string, unknown> = {}) => ({ id: "codex", shared: true, signed_in: false, ...over });

  it("reads a stored login as Manage CLIs does", () => {
    expect(agentHasStoredLogin([], "codex")).toBe(false);
    expect(agentHasStoredLogin([login()], "codex")).toBe(false);
    expect(agentHasStoredLogin([login({ signed_in: true })], "codex")).toBe(true);
    expect(agentHasStoredLogin([login({ api_key: true })], "codex")).toBe(true);
    expect(agentHasStoredLogin([login({ uses_admin_key: true, admin_key_offered: true })], "codex")).toBe(true);
    expect(agentHasStoredLogin([login({ uses_admin_key: true })], "codex")).toBe(false);
    // A CLI whose login Tabtivity does not track says nothing.
    expect(agentHasStoredLogin([login({ shared: false, signed_in: true })], "codex")).toBe(false);
    // The binary name finds the registry id's row.
    expect(agentHasStoredLogin([{ id: "antigravity", shared: true, signed_in: true }], "agy")).toBe(true);
  });

  it("is cleared by a login that appears, not by one it was already marked with", () => {
    const baseline: LoginBaseline = new Map();
    // First look: no login. Nothing cleared.
    expect(signedOutToClear(["codex"], [login()], baseline)).toEqual([]);
    expect(signedOutToClear(["codex"], [login()], baseline)).toEqual([]);
    // The user signs in.
    expect(signedOutToClear(["codex"], [login({ signed_in: true })], baseline)).toEqual(["codex"]);
    expect(baseline.size).toBe(0);

    // Marked while a login was stored (the CLI refused it): looking again does
    // not retry every minute.
    const stale: LoginBaseline = new Map();
    expect(signedOutToClear(["codex"], [login({ signed_in: true })], stale)).toEqual([]);
    expect(signedOutToClear(["codex"], [login({ signed_in: true })], stale)).toEqual([]);
    // An agent that is no longer marked is forgotten.
    expect(signedOutToClear([], [], stale)).toEqual([]);
    expect(stale.size).toBe(0);
  });

  it("is cleared by signing in again over a login the CLI refused", () => {
    const refused = login({ signed_in: true, login_changed_at: 1_000 });
    const baseline: LoginBaseline = new Map();
    expect(signedOutToClear(["codex"], [refused], baseline)).toEqual([]);
    expect(signedOutToClear(["codex"], [refused], baseline)).toEqual([]);
    // A row with no stamp (an older backend) is no change.
    expect(signedOutToClear(["codex"], [login({ signed_in: true })], baseline)).toEqual([]);
    // The sign-in tab wrote a new login.
    expect(signedOutToClear(["codex"], [login({ signed_in: true, login_changed_at: 2_000 })], baseline)).toEqual(["codex"]);
    expect(baseline.size).toBe(0);
    // A sign-out (the file goes) is not a new login.
    const gone: LoginBaseline = new Map();
    expect(signedOutToClear(["codex"], [refused], gone)).toEqual([]);
    expect(signedOutToClear(["codex"], [login()], gone)).toEqual([]);
  });
});
