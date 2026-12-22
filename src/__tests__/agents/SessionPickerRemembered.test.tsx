/**
 * The desktop model list before the session has drawn its picker: the rows
 * this CLI build's own `/model` picker drew last time (`remembered_model_rows`)
 * are listed at once, a row tapped among them is held and answered in the live
 * picker by its label once it is drawn — never a row the live picker lacks —
 * and the live list is kept for the next opening once it has settled, when it
 * differs and nothing was answered in it first.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";

const mocks = vi.hoisted(() => ({
  submit: vi.fn(async () => {}),
  rows: [] as string[],
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../lib/agents/scheduledAgentInput", () => ({ submitScheduledAgentCommand: mocks.submit, holdSessionPicker: () => () => {} }));
vi.mock("../../lib/terminal/terminalRegistry", () => ({
  terminalFor: () => ({
    rows: 40,
    buffer: {
      active: {
        get length() { return mocks.rows.length; },
        getLine: (row: number) => (mocks.rows[row] == null ? undefined : { isWrapped: false, translateToString: () => mocks.rows[row] }),
      },
    },
  }),
}));

import { modelPickOffered, useSessionPicker } from "../../hooks/useSessionPicker";
import type { TabEntry } from "../../stores/tabs";

const ESC = String.fromCharCode(27);
const UP = `${ESC}[A`;
const TAB = { key: "t1", label: "Claude", cmd: "claude", cwd: "/home/u/p", kind: "agent", scheduleTargetId: "s1" } as TabEntry;

/** Claude Code's `/model` picker, its highlight on the current model. */
const PICKER = [
  "   Select model",
  "   Switch between Claude models. Your pick becomes the default for new sessions.",
  "",
  "     1.  Default (recommended)  Sonnet 5.5 · Efficient for routine tasks",
  "     2.  Fable 5.1              For your toughest challenges",
  "     3.  Opus 5.5               For complex work and everyday tasks",
  "   ❯ 4.  Sonnet 5.5 ✔           Most efficient for simpler tasks",
  "",
  "   Enter to set as default · s to use this session only · Esc to cancel",
];

/** What an earlier opening of the same build kept: Opus listed before Fable. */
const REMEMBERED = {
  title: "Select model",
  rows: [
    { label: "Default (recommended)", description: "Sonnet 5.5 · Efficient for routine tasks", number: 1 },
    { label: "Opus 5.5", description: "For complex work and everyday tasks", number: 2 },
    { label: "Opus 4.1", description: "Legacy", number: 3 },
    { label: "Sonnet 5.5", description: "Most efficient for simpler tasks", number: 4 },
  ],
};

function mount(remembered: unknown = REMEMBERED, ptyId = "p1:t1") {
  vi.mocked(invoke).mockImplementation(async (command: string) => (command === "remembered_model_rows" ? remembered : undefined));
  const typeKeys = vi.fn(async (_keys: string[]) => {});
  const hook = renderHook(() => useSessionPicker({ tab: TAB, ptyId, agentLabel: "Claude", typeKeys }));
  return { typeKeys, ...hook };
}

const keeps = () => vi.mocked(invoke).mock.calls.filter(([command]) => command === "remember_model_rows");

// `PICKER_POLL_MS` (150) and `KEEP_SETTLE_MS` (500) in src/hooks/useSessionPicker.ts
// are not exported, so these are their values. A "nothing was kept" check runs on
// a fake clock and lets the poll plus the settle window pass several times over.
const POLL_MS = 150;
const PAST_KEEP_SETTLE_MS = 4 * (POLL_MS + 500);
const elapse = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("the model list remembered for the CLI's build", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    mocks.submit.mockClear();
    mocks.rows = [];
  });

  it("lists the remembered rows at once and answers a tapped one in the live picker by its label", async () => {
    vi.useFakeTimers();
    try {
      const { result, typeKeys } = mount();
      act(() => result.current.open());
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("remembered_model_rows", { agent: "claude", scope: "p1" });
      await elapse(0);
      expect(result.current.shownStep?.options.map((option) => option.label))
        .toEqual(["Default (recommended)", "Opus 5.5", "Opus 4.1", "Sonnet 5.5"]);
      expect(result.current.remembered).toBe(true);
      expect(result.current.busy).toBe(false);

      act(() => result.current.choose(1));
      expect(result.current.busy).toBe(true);
      expect(typeKeys).not.toHaveBeenCalled();

      // The live picker lists Opus third: the walk goes to it, not to row 2.
      mocks.rows = PICKER;
      await elapse(POLL_MS * 2);
      expect(typeKeys).toHaveBeenCalledWith([UP, "\r"]);
      expect(typeKeys).toHaveBeenCalledTimes(1);
      expect(result.current.remembered).toBe(false);
      // Answered as soon as it was drawn: a list that never settled is not kept.
      await elapse(PAST_KEEP_SETTLE_MS);
      expect(keeps()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lists the list the CLI printed on its own where this scope kept none, and answers a row of it by its words", async () => {
    vi.useFakeTimers();
    try {
      const catalog = { fetched: 1, title: "Select model", rows: [{ label: "opus-5.5", description: "anthropic" }, { label: "sonnet-5.5" }] };
      vi.mocked(invoke).mockImplementation(async (command: string) => (command === "model_catalog" ? catalog : null));
      const typeKeys = vi.fn(async (_keys: string[]) => {});
      const { result } = renderHook(() => useSessionPicker({ tab: TAB, ptyId: "p1:t1", agentLabel: "Claude", typeKeys }));
      act(() => result.current.open());
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("model_catalog", { agent: "claude" });
      await elapse(0);
      expect(result.current.shownStep?.options.map((option) => option.label)).toEqual(["opus-5.5", "sonnet-5.5"]);
      expect(result.current.remembered).toBe(true);

      act(() => result.current.choose(0));
      mocks.rows = PICKER;
      await elapse(POLL_MS * 2);
      // `opus-5.5` is the live picker's third row, `Opus 5.5`.
      expect(typeKeys).toHaveBeenCalledWith([UP, "\r"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("prefers the rows this scope's picker drew over the CLI's own list", async () => {
    const catalog = { fetched: 1, rows: [{ label: "opus-5.5" }] };
    vi.mocked(invoke).mockImplementation(async (command: string) => (command === "model_catalog" ? catalog : command === "remembered_model_rows" ? REMEMBERED : undefined));
    const { result } = renderHook(() => useSessionPicker({ tab: TAB, ptyId: "p1:t1", agentLabel: "Claude", typeKeys: vi.fn(async () => {}) }));
    act(() => result.current.open());
    await waitFor(() => expect(result.current.remembered).toBe(true));
    expect(result.current.shownStep?.options.map((option) => option.label)).toEqual(["Default (recommended)", "Opus 5.5", "Opus 4.1", "Sonnet 5.5"]);
  });

  it("asks for and keeps the rows under the tab's own scope, a box's included (gap 95)", async () => {
    const { result } = mount(REMEMBERED, "box:b7:t1");
    act(() => result.current.open());
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("remembered_model_rows", { agent: "claude", scope: "box:b7" });
    await waitFor(() => expect(result.current.remembered).toBe(true));
    mocks.rows = PICKER;
    await waitFor(() => expect(keeps()).toHaveLength(1));
    expect(keeps()[0][1]).toMatchObject({ agent: "claude", scope: "box:b7" });
  });

  it("keeps a live list that differs from the remembered one once it has settled", async () => {
    const { result } = mount();
    act(() => result.current.open());
    await waitFor(() => expect(result.current.remembered).toBe(true));
    mocks.rows = PICKER;
    await waitFor(() => expect(result.current.remembered).toBe(false));
    expect(keeps()).toHaveLength(0);
    await waitFor(() => expect(keeps()).toHaveLength(1));
    expect(keeps()[0][1]).toMatchObject({
      agent: "claude",
      scope: "p1",
      rows: { rows: [
        { label: "Default (recommended)", number: 1 },
        { label: "Fable 5.1", number: 2 },
        { label: "Opus 5.5", number: 3 },
        { label: "Sonnet 5.5", number: 4 },
      ] },
    });
  });

  it("never answers a remembered row the live picker no longer has", async () => {
    const { result, typeKeys } = mount();
    act(() => result.current.open());
    await waitFor(() => expect(result.current.remembered).toBe(true));
    act(() => result.current.choose(2));
    mocks.rows = PICKER;
    await waitFor(() => expect(result.current.shownStep?.options).toHaveLength(4));
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(typeKeys).not.toHaveBeenCalled();
    expect(result.current.shownStep?.options.map((option) => option.label)).toContain("Fable 5.1");
  });

  it("keeps nothing new when the live list is the one remembered", async () => {
    const same = {
      title: "Select model",
      rows: [
        { label: "Default (recommended)", description: "Sonnet 5.5 · Efficient for routine tasks", number: 1 },
        { label: "Fable 5.1", description: "For your toughest challenges", number: 2 },
        { label: "Opus 5.5", description: "For complex work and everyday tasks", number: 3 },
        { label: "Sonnet 5.5", description: "Most efficient for simpler tasks", number: 4 },
      ],
    };
    vi.useFakeTimers();
    try {
      const { result } = mount(same);
      act(() => result.current.open());
      await elapse(0);
      expect(result.current.remembered).toBe(true);
      mocks.rows = PICKER;
      await elapse(POLL_MS * 2);
      expect(result.current.remembered).toBe(false);
      await elapse(PAST_KEEP_SETTLE_MS);
      expect(keeps()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for the live picker as before when nothing is remembered", async () => {
    const { result } = mount(null);
    act(() => result.current.open());
    await act(async () => {});
    expect(result.current.shownStep).toBeNull();
    expect(result.current.busy).toBe(true);
    mocks.rows = PICKER;
    await waitFor(() => expect(result.current.step?.options).toHaveLength(4));
    await waitFor(() => expect(keeps()).toHaveLength(1));
  });
});


describe("model picker capabilities", () => {
  it("offers only CLIs with a supported live picker", () => {
    for (const cmd of ["claude", "codex", "opencode", "agy", "copilot"]) {
      expect(modelPickOffered({ kind: "agent", cmd })).toBe(true);
    }
    for (const cmd of ["muse", "aider", "custom"]) {
      expect(modelPickOffered({ kind: "agent", cmd })).toBe(false);
    }
    expect(modelPickOffered({ kind: "local_agent", cmd: "opencode" })).toBe(false);
  });

  it("sends no Esc behind a row already picked, whose Enter closes the picker", async () => {
    vi.useFakeTimers();
    try {
      const { result, typeKeys } = mount(null);
      act(() => result.current.open());
      mocks.rows = PICKER;
      await elapse(POLL_MS * 2);
      act(() => result.current.choose(2));
      expect(typeKeys).toHaveBeenLastCalledWith([UP, "\r"]);
      act(() => result.current.close());
      await elapse(POLL_MS * 4);
      mocks.rows = ["❯ "];
      await elapse(8_000);
      // Claude would take it for the running turn's, and drop its prompt.
      expect(typeKeys).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes a picker still waiting for an answer with one Esc", async () => {
    vi.useFakeTimers();
    try {
      const { result, typeKeys } = mount(null);
      act(() => result.current.open());
      mocks.rows = PICKER;
      await elapse(POLL_MS * 2);
      act(() => result.current.close());
      await elapse(8_000);
      expect(typeKeys.mock.calls.map(([keys]) => keys)).toEqual([[ESC]]);
    } finally {
      vi.useRealTimers();
    }
  });
});
