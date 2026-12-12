/**
 * Auto-continue: the loop that keeps an agent tab going across its own CLI's
 * rate-limit windows. It reads the usage panel, places the soonest rollover in
 * time, waits out the settling minute, submits one `continue` at a safe idle
 * point, and then reads the panel again for the next window.
 *
 * The cases worth pinning are the ones that fire (or refuse to) unattended: a
 * switch that is off must read nothing at all, an agent with no usage panel
 * must say so rather than sit silent, a due continue must respect the same
 * idle/decision gate a scheduled prompt does, and the send must leave a record.
 */
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}));

/** What the tab's screen shows, as `readableScreen` rows; null = no terminal mounted. */
const screen = vi.hoisted(() => ({ lines: null as string[] | null }));
vi.mock("../../lib/terminal/terminalRegistry", async (original) => ({
  ...(await original<typeof import("../../lib/terminal/terminalRegistry")>()),
  terminalFor: () => (screen.lines ? { buffer: { active: {} } } : undefined),
}));
vi.mock("../../../mobile-web/src/terminal/readableScreen", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/terminal/readableScreen")>()),
  readableScreen: () => ({ lines: (screen.lines ?? []).map((text, i) => ({ key: String(i), text, spans: [] })), clipped: false }),
}));

/** Waking a stopped tab respawns it; here it only notes the call. */
const woken = vi.hoisted(() => ({ calls: [] as [string, string][] }));
vi.mock("../../stores/agents/agentTabStop", async (original) => ({
  ...(await original<typeof import("../../stores/agents/agentTabStop")>()),
  wakeAgentTab: (scope: string, key: string) => {
    woken.calls.push([scope, key]);
    return true;
  },
}));

import { AgentContinueHost, NOTICE_RETRY_MS, RESEND_AFTER_MS, TRANSCRIPT_HEAD_START_MS } from "../../components/layout/AgentContinueHost";
import {
  _clearScheduledAgentInputsForTest,
  registerScheduledAgentInput,
} from "../../lib/agents/scheduledAgentInput";
import { useActivityStore } from "../../stores/activity";
import { _resetAgentContinueForTest, continueKey, useAgentContinueStore } from "../../stores/agents/agentContinue";
import { useAgentPromptsStore } from "../../stores/agents/agentPrompts";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { _grantTimerLeaseForTest } from "../../stores/timerLease";

const invokeMock = vi.mocked(invoke);

/** A Tuesday at 14:00 local, matching the reset-parser fixtures. */
const NOW = new Date(2026, 8, 1, 14, 0, 0, 0);
const KEY = continueKey("p", "target-1");

const PANEL = [
  "Current session: 100% used · resets 6:20pm",
  "Current week (all models): 38% used · resets Mon 9am",
].join("\n");

function tab(overrides: Partial<TabEntry> = {}): TabEntry {
  return {
    key: "agent-1",
    label: "Claude",
    cmd: "claude",
    cwd: "/project",
    kind: "agent",
    sessionId: "session-1",
    scheduleTargetId: "target-1",
    autoContinue: true,
    ...overrides,
  };
}

function seedTabs(entry: TabEntry): void {
  useTabsStore.setState({
    scope: "p",
    tabsByScope: { p: [entry] },
    layoutByScope: { p: null },
    focusedGroupByScope: { p: null },
    detachedGroupsByScope: {},
    hiddenGroupsByScope: {},
    pendingRespawnByScope: {},
  });
}

/** A terminal that is mounted, quiet and taking input. */
function seedReadyTerminal(): { writes: string[] } {
  const writes: string[] = [];
  registerScheduledAgentInput("target-1", {
    ptyId: "p:agent-1",
    ready: () => true,
    bracketedPaste: () => false,
    recordAuthorizedInput: () => {},
  });
  invokeMock.mockImplementation((command, args) => {
    if (command === "agent_usage") return Promise.resolve(usageAnswer);
    // `undefined`: a backend that predates the transcript read (the panel arms).
    if (command === "agent_tab_limit") return limitAnswer === undefined ? Promise.reject(new Error("unknown command")) : Promise.resolve(limitAnswer);
    if (command === "pty_write") {
      writes.push(new TextDecoder().decode(Uint8Array.from((args as { data: number[] }).data)));
      return Promise.resolve(null);
    }
    return Promise.resolve(null);
  });
  return { writes };
}

let usageAnswer: unknown = { agent: "claude", label: "Claude Code", supported: true, raw: PANEL, cached: false };
/** What `agent_tab_limit` answers: a limit, `null` for none, `undefined` to reject. */
let limitAnswer: unknown = undefined;

beforeEach(() => {
  _grantTimerLeaseForTest();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  invokeMock.mockReset();
  invokeMock.mockImplementation(() => Promise.resolve(null));
  usageAnswer = { agent: "claude", label: "Claude Code", supported: true, raw: PANEL, cached: false };
  _clearScheduledAgentInputsForTest();
  _resetAgentContinueForTest();
  useActivityStore.setState({ busyByTab: {}, attentionByTab: {} });
  useAgentPromptsStore.setState({ byProject: {}, historyByProject: {}, loading: {} });
  seedTabs(tab());
  screen.lines = null;
  limitAnswer = undefined;
  woken.calls = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe("auto-continue", () => {
  it("reads nothing at all while the switch is off", async () => {
    seedTabs(tab({ autoContinue: undefined }));
    invokeMock.mockImplementation(() => Promise.resolve(usageAnswer));

    await act(async () => {
      render(<AgentContinueHost />);
    });

    expect(invokeMock.mock.calls.some(([name]) => name === "agent_usage")).toBe(false);
    expect(useAgentContinueStore.getState().byTarget[KEY]).toBeUndefined();
  });

  it("arms the soonest rollover, plus the settling minute", async () => {
    invokeMock.mockImplementation(() => Promise.resolve(usageAnswer));

    await act(async () => {
      render(<AgentContinueHost />);
    });

    const status = useAgentContinueStore.getState().byTarget[KEY];
    expect(status?.phase).toBe("armed");
    expect(status?.window).toBe("Current session");
    // 18:20 plus one minute.
    expect(status?.armedAt).toBe(new Date(2026, 8, 1, 18, 21).getTime());
  });

  it("says so when the agent's CLI publishes no usage panel", async () => {
    usageAnswer = {
      agent: "gemini",
      label: "Gemini",
      supported: false,
      error: "Gemini has no usage readout that can be read without a tab",
      cached: false,
    };
    invokeMock.mockImplementation(() => Promise.resolve(usageAnswer));

    await act(async () => {
      render(<AgentContinueHost />);
    });

    const status = useAgentContinueStore.getState().byTarget[KEY];
    expect(status?.phase).toBe("unsupported");
    expect(status?.armedAt).toBeUndefined();
  });

  describe("a CLI with no usage panel, by the limit notice on its screen", () => {
    const GEMINI = { agent: "gemini", label: "Gemini", supported: false, error: "no usage readout", cached: false };
    const COMPOSER = ["", "╭──────────────╮", "│ >            │", "╰──────────────╯", "  ? for shortcuts"];

    beforeEach(() => {
      seedTabs(tab({ cmd: "gemini", label: "Gemini" }));
      usageAnswer = GEMINI;
    });

    it("arms a minute after the time the notice names", async () => {
      screen.lines = ["working…", "■ You've hit your usage limit. Try again at 4:30 PM.", ...COMPOSER];
      const { writes } = seedReadyTerminal();

      await act(async () => {
        render(<AgentContinueHost />);
      });

      const status = useAgentContinueStore.getState().byTarget[KEY];
      expect(status?.phase).toBe("armed");
      expect(status?.source).toBe("screen");
      expect(status?.resets).toBe("4:30 PM");
      expect(status?.armedAt).toBe(new Date(2026, 8, 1, 16, 31).getTime());

      vi.setSystemTime(new Date(2026, 8, 1, 16, 32));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(writes.join("")).toContain("continue");
      expect(useAgentContinueStore.getState().byTarget[KEY]?.sent).toBe(1);
    });

    it("retries on its own cadence when the notice names no time", async () => {
      screen.lines = ["Usage limit reached.", ...COMPOSER];
      invokeMock.mockImplementation(() => Promise.resolve(usageAnswer));

      await act(async () => {
        render(<AgentContinueHost />);
      });

      const status = useAgentContinueStore.getState().byTarget[KEY];
      expect(status?.phase).toBe("armed");
      expect(status?.resets).toBeUndefined();
      expect(status?.armedAt).toBe(NOW.getTime() + NOTICE_RETRY_MS);
    });

    it("stands down when the notice leaves the screen before it is due", async () => {
      screen.lines = ["Rate limit exceeded. Retry in 20 minutes.", ...COMPOSER];
      const { writes } = seedReadyTerminal();
      await act(async () => {
        render(<AgentContinueHost />);
      });
      expect(useAgentContinueStore.getState().byTarget[KEY]?.armedAt).toBe(NOW.getTime() + 21 * 60_000);

      screen.lines = ["Rate limit exceeded. Retry in 20 minutes.", "> keep going", "Sure — picking up where I left off.", "a", "b", "c", "d", "e", ...COMPOSER];
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(useAgentContinueStore.getState().byTarget[KEY]?.armedAt).toBeUndefined();

      vi.setSystemTime(new Date(NOW.getTime() + 25 * 60_000));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(writes.join("")).not.toContain("continue");
    });

    it("stays unsupported while the screen shows no limit notice", async () => {
      screen.lines = ["All done.", ...COMPOSER];
      invokeMock.mockImplementation(() => Promise.resolve(usageAnswer));
      await act(async () => {
        render(<AgentContinueHost />);
      });
      expect(useAgentContinueStore.getState().byTarget[KEY]?.phase).toBe("unsupported");
    });

    it("leaves a readable panel in charge even with a notice on screen", async () => {
      seedTabs(tab());
      usageAnswer = { agent: "claude", label: "Claude Code", supported: true, raw: PANEL, cached: false };
      screen.lines = ["Usage limit reached. Try again at 4:30 PM.", ...COMPOSER];
      invokeMock.mockImplementation(() => Promise.resolve(usageAnswer));
      await act(async () => {
        render(<AgentContinueHost />);
      });
      const status = useAgentContinueStore.getState().byTarget[KEY];
      expect(status?.source).toBe("panel");
      expect(status?.armedAt).toBe(new Date(2026, 8, 1, 18, 21).getTime());
    });
  });

  describe("an Antigravity tab, whose panel only lists every bucket's reset", () => {
    const COMPOSER = ["", "> ", "  ? for shortcuts"];
    const usageReads = () => invokeMock.mock.calls.filter(([command]) => command === "agent_usage");

    beforeEach(() => {
      seedTabs(tab({ cmd: "agy", label: "Antigravity" }));
      usageAnswer = {
        agent: "antigravity",
        label: "Google Antigravity",
        supported: true,
        raw: "Gemini / Weekly Limit: 3% used · resets 6:20pm\nGemini / Five Hour Limit: 10% used · resets 4pm",
        cached: false,
      };
    });

    it("is not armed off a bucket's reset, and nothing is typed when that passes", async () => {
      screen.lines = ["All done.", ...COMPOSER];
      const { writes } = seedReadyTerminal();
      await act(async () => {
        render(<AgentContinueHost />);
      });
      expect(useAgentContinueStore.getState().byTarget[KEY]?.phase).toBe("unsupported");
      expect(useAgentContinueStore.getState().byTarget[KEY]?.armedAt).toBeUndefined();
      expect(usageReads()).toHaveLength(0);

      vi.setSystemTime(new Date(2026, 8, 1, 16, 5));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(writes.join("")).not.toContain("continue");
    });

    it("still arms off the limit notice on its own screen", async () => {
      screen.lines = ["Rate limit exceeded. Retry in 20 minutes.", ...COMPOSER];
      seedReadyTerminal();
      await act(async () => {
        render(<AgentContinueHost />);
      });
      const status = useAgentContinueStore.getState().byTarget[KEY];
      expect(status?.source).toBe("screen");
      expect(status?.armedAt).toBe(NOW.getTime() + 21 * 60_000);
    });
  });

  it("reports a panel that named no time it could place", async () => {
    usageAnswer = { agent: "claude", label: "Claude Code", supported: true, raw: "Current session: 71% used", cached: false };
    invokeMock.mockImplementation(() => Promise.resolve(usageAnswer));

    await act(async () => {
      render(<AgentContinueHost />);
    });

    expect(useAgentContinueStore.getState().byTarget[KEY]?.phase).toBe("unreadable");
  });

  it("submits one continue once the rollover has passed, and records it", async () => {
    const { writes } = seedReadyTerminal();

    await act(async () => {
      render(<AgentContinueHost />);
    });
    expect(useAgentContinueStore.getState().byTarget[KEY]?.phase).toBe("armed");

    // Past the rollover and its settling minute, with the PTY long quiet.
    vi.setSystemTime(new Date(2026, 8, 1, 18, 22));
    await act(async () => {
      // The tick that fires the send, then the composer's own inter-write gaps
      // (`lib/agents/scheduledAgentInput`), which are scheduled during that tick.
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(writes.join("")).toContain("continue");
    const status = useAgentContinueStore.getState().byTarget[KEY];
    expect(status?.sent).toBe(1);
    expect(status?.armedAt).toBeUndefined();
    const record = invokeMock.mock.calls.find(([name]) => name === "agent_prompt_record");
    expect(record).toBeTruthy();
    expect((record![1] as { entry: { message: string } }).entry.message).toBe("continue");
  });

  it("waits rather than typing into a tab that is mid-turn", async () => {
    const { writes } = seedReadyTerminal();
    useActivityStore.setState({ busyByTab: { "p:agent-1": true }, attentionByTab: {} });

    await act(async () => {
      render(<AgentContinueHost />);
    });
    vi.setSystemTime(new Date(2026, 8, 1, 18, 22));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(writes.join("")).not.toContain("continue");
    // Still armed: the occurrence is kept for the next tick, not abandoned.
    expect(useAgentContinueStore.getState().byTarget[KEY]?.armedAt).toBeDefined();
  });

  it("waits rather than answering an approval prompt with a continue", async () => {
    const { writes } = seedReadyTerminal();
    useActivityStore.setState({ busyByTab: {}, attentionByTab: { "p:agent-1": "decision" } });

    await act(async () => {
      render(<AgentContinueHost />);
    });
    vi.setSystemTime(new Date(2026, 8, 1, 18, 22));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(writes.join("")).not.toContain("continue");
  });

  it("says what holds a due continue, and that it was missed once given up", async () => {
    const { writes } = seedReadyTerminal();
    useActivityStore.setState({ busyByTab: { "p:agent-1": true }, attentionByTab: {} });

    await act(async () => {
      render(<AgentContinueHost />);
    });
    vi.setSystemTime(new Date(2026, 8, 1, 18, 22));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(useAgentContinueStore.getState().byTarget[KEY]?.holding).toBe("busy");

    // Past the catch-up hour: given up, and the reason kept beside the next arm.
    vi.setSystemTime(new Date(2026, 8, 1, 19, 30));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(writes.join("")).not.toContain("continue");
    const status = useAgentContinueStore.getState().byTarget[KEY];
    expect(status?.missed).toBe("busy");
    expect(status?.holding).toBeUndefined();
  });

  describe("a Codex tab whose turn ended on its usage limit", () => {
    // What `services::agent_usage::codex_panel` prints, and the notice Codex
    // 0.172 leaves when the turn fails on the limit (no `Stop` hook fires).
    const CODEX_PANEL = "Current session: 100% used · resets Sep 1, 2026, 4:20pm (UTC)\nCurrent week: 85% used · resets Sep 5, 2026, 9:00am (UTC)";
    const NOTICE = [
      "■ You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit",
      "https://chatgpt.com/settings/usage to purchase more credits or try again at 6:20 PM.",
      "",
      "› Ask Codex to do anything",
      "  ? for shortcuts                                   85% context left",
    ];

    beforeEach(() => {
      seedTabs(tab({ cmd: "codex", label: "Codex" }));
      usageAnswer = { agent: "codex", label: "Codex", supported: true, raw: CODEX_PANEL, cached: false };
    });

    it("sends past the 'working' verdict the limit left standing", async () => {
      const { writes } = seedReadyTerminal();
      screen.lines = NOTICE;
      useActivityStore.setState({ busyByTab: { "p:agent-1": true }, attentionByTab: {} });

      await act(async () => {
        render(<AgentContinueHost />);
      });
      const armed = useAgentContinueStore.getState().byTarget[KEY];
      expect(armed?.source).toBe("panel");
      expect(armed?.armedAt).toBe(Date.UTC(2026, 8, 1, 16, 21));

      vi.setSystemTime(Date.UTC(2026, 8, 1, 16, 22));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(writes.join("")).toContain("continue");
      expect(useAgentContinueStore.getState().byTarget[KEY]?.sent).toBe(1);
    });

    it("still never answers a question with it", async () => {
      const { writes } = seedReadyTerminal();
      screen.lines = NOTICE;
      useActivityStore.setState({ busyByTab: {}, attentionByTab: { "p:agent-1": "decision" } });

      await act(async () => {
        render(<AgentContinueHost />);
      });
      vi.setSystemTime(Date.UTC(2026, 8, 1, 16, 22));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(writes.join("")).not.toContain("continue");
      expect(useAgentContinueStore.getState().byTarget[KEY]?.holding).toBe("decision");
    });
  });

  describe("a Claude tab, by the limit its transcript ends on", () => {
    /** What `agent_tab_limit` reads off a turn that ended on the 5-hour limit. */
    const LIMIT = {
      text: "You've hit your 5-hour limit · resets 4:30pm (Europe/Berlin)",
      resetsAt: new Date(2026, 8, 1, 16, 30).getTime(),
      at: new Date(2026, 8, 1, 13, 0).getTime(),
    };
    const DUE = new Date(2026, 8, 1, 16, 30).getTime() + TRANSCRIPT_HEAD_START_MS;

    const tickAt = async (at: number) => {
      vi.setSystemTime(at);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
        await vi.advanceTimersByTimeAsync(1_000);
      });
    };

    it("sends nothing to a tab that hit no limit, at any rollover", async () => {
      limitAnswer = null;
      const { writes } = seedReadyTerminal();
      await act(async () => {
        render(<AgentContinueHost />);
      });
      expect(useAgentContinueStore.getState().byTarget[KEY]?.phase).toBe("watching");
      // Past the panel's rollover: the panel is not what arms a Claude tab.
      await tickAt(new Date(2026, 8, 1, 18, 22).getTime());
      expect(writes.join("")).not.toContain("continue");
      expect(invokeMock.mock.calls.some(([name]) => name === "agent_usage")).toBe(false);
    });

    it("arms at the reset the limit names, after Claude's own resume, and sends while it stands", async () => {
      limitAnswer = LIMIT;
      const { writes } = seedReadyTerminal();
      await act(async () => {
        render(<AgentContinueHost />);
      });
      const armed = useAgentContinueStore.getState().byTarget[KEY];
      expect(armed?.phase).toBe("armed");
      expect(armed?.source).toBe("transcript");
      expect(armed?.armedAt).toBe(DUE);
      expect(armed?.resetAt).toBe(LIMIT.resetsAt);

      await tickAt(DUE - 60_000);
      expect(writes.join("")).not.toContain("continue");
      await tickAt(DUE + 1_000);
      expect(writes.join("")).toContain("continue");
      const sent = useAgentContinueStore.getState().byTarget[KEY];
      expect(sent?.sent).toBe(1);
      expect(sent?.sentFor).toBe(armed?.limitKey);
    });

    it("stands down when Claude's own resume, or the user, went in first", async () => {
      limitAnswer = LIMIT;
      const { writes } = seedReadyTerminal();
      await act(async () => {
        render(<AgentContinueHost />);
      });
      limitAnswer = null;
      await tickAt(DUE + 1_000);
      expect(writes.join("")).not.toContain("continue");
      expect(useAgentContinueStore.getState().byTarget[KEY]?.phase).toBe("watching");
    });

    it("re-arms off a newer limit the resume ran into", async () => {
      limitAnswer = LIMIT;
      const { writes } = seedReadyTerminal();
      await act(async () => {
        render(<AgentContinueHost />);
      });
      const later = { text: "You've hit your weekly limit · resets 9pm (Europe/Berlin)", resetsAt: new Date(2026, 8, 1, 21, 0).getTime(), at: DUE - 30_000 };
      limitAnswer = later;
      await tickAt(DUE + 1_000);
      expect(writes.join("")).not.toContain("continue");
      expect(useAgentContinueStore.getState().byTarget[KEY]?.armedAt).toBe(later.resetsAt + TRANSCRIPT_HEAD_START_MS);
    });

    it("does not answer the same limit twice unless the first continue did not land", async () => {
      limitAnswer = LIMIT;
      const { writes } = seedReadyTerminal();
      await act(async () => {
        render(<AgentContinueHost />);
      });
      await tickAt(DUE + 1_000);
      expect(writes.join("").match(/continue/g)?.length).toBe(1);
      // Read again after the send, the transcript still ends on that limit.
      await tickAt(DUE + 3 * 60_000);
      expect(useAgentContinueStore.getState().byTarget[KEY]?.phase).toBe("watching");
      expect(writes.join("").match(/continue/g)?.length).toBe(1);
      await tickAt(DUE + RESEND_AFTER_MS + 2 * 60_000);
      await tickAt(DUE + RESEND_AFTER_MS + 3 * 60_000);
      expect(writes.join("").match(/continue/g)?.length).toBe(2);
    });

    it("sends at once for a reset that passed while nobody was watching", async () => {
      limitAnswer = { ...LIMIT, resetsAt: NOW.getTime() - 3 * 60 * 60_000 };
      const { writes } = seedReadyTerminal();
      await act(async () => {
        render(<AgentContinueHost />);
      });
      expect(useAgentContinueStore.getState().byTarget[KEY]?.armedAt).toBe(NOW.getTime());
      await tickAt(NOW.getTime() + 30_000);
      expect(writes.join("")).toContain("continue");
    });

    it("falls back to the panel on a backend without the read", async () => {
      limitAnswer = undefined;
      seedReadyTerminal();
      await act(async () => {
        render(<AgentContinueHost />);
      });
      expect(useAgentContinueStore.getState().byTarget[KEY]?.source).toBe("panel");
    });
  });

  it("wakes a stopped tab for its due continue, and sends once it is up", async () => {
    seedTabs(tab({ stopped: true }));
    limitAnswer = { text: "You've hit your 5-hour limit · resets 4:30pm", resetsAt: new Date(2026, 8, 1, 16, 30).getTime(), at: NOW.getTime() };
    invokeMock.mockImplementation((command) => command === "agent_tab_limit" ? Promise.resolve(limitAnswer) : Promise.resolve(null));
    await act(async () => {
      render(<AgentContinueHost />);
    });
    expect(woken.calls).toEqual([]);

    vi.setSystemTime(new Date(2026, 8, 1, 16, 33));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(woken.calls).toEqual([["p", "agent-1"]]);
    expect(useAgentContinueStore.getState().byTarget[KEY]?.holding).toBe("waking");

    // Up again: the wake cleared `stopped` and the pane registered its input.
    seedTabs(tab());
    const { writes } = seedReadyTerminal();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(writes.join("")).toContain("continue");
  });

  it("forgets a target whose switch went off", async () => {
    invokeMock.mockImplementation(() => Promise.resolve(usageAnswer));
    await act(async () => {
      render(<AgentContinueHost />);
    });
    expect(useAgentContinueStore.getState().byTarget[KEY]).toBeDefined();

    await act(async () => {
      useTabsStore.getState().setAutoContinueInScope("p", "agent-1", false);
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(useAgentContinueStore.getState().byTarget[KEY]).toBeUndefined();
  });
});
