/**
 * The desktop model list of a Copilot tab, against Copilot 1.0.125's real
 * `/model` frames: the picker opens on its first row, its walk lists all 43
 * rows, and a tap walks the highlight to the model and presses Enter only once
 * the screen shows it there — never on a row the plan does not include.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import screens from "../fixtures/copilot125Picker.json";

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

import { useSessionPicker } from "../../hooks/useSessionPicker";
import type { TabEntry } from "../../stores/tabs";

const ESC = String.fromCharCode(27);
const DOWN = `${ESC}[B`;
const UP = `${ESC}[A`;
const TAB = { key: "t1", label: "Copilot", cmd: "copilot", cwd: "/home/u/p", kind: "agent", scheduleTargetId: "s1" } as TabEntry;
const ROWS = screens.walk.length;
/** The highlighted row of each frame: the list in Copilot's own order. */
const LABELS = screens.walk.map((frame) => frame.find((line) => line.startsWith(" ❯ ") && !line.includes("Search models"))!.slice(3).split(/\s{2,}/u)[0]);

/** Copilot's picker: ↓/↑ move the highlight one row and wrap, Enter picks. */
function mount() {
  vi.mocked(invoke).mockImplementation(async () => null);
  let at = 0;
  const entered: string[] = [];
  mocks.rows = [];
  const typeKeys = vi.fn(async (keys: string[], canWrite?: (key: string) => boolean) => {
    for (const key of keys) {
      if (canWrite && !canWrite(key)) return;
      if (key === DOWN) at = (at + 1) % ROWS;
      else if (key === UP) at = (at + ROWS - 1) % ROWS;
      else if (key === "\r") entered.push(LABELS[at]);
      mocks.rows = screens.walk[at];
    }
  });
  const hook = renderHook(() => useSessionPicker({ tab: TAB, ptyId: "p1:t1", agentLabel: "Copilot", typeKeys }));
  const draw = () => { mocks.rows = screens.walk[at]; };
  return { ...hook, typeKeys, entered, draw, at: () => at };
}

const elapse = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("a Copilot tab's model list", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    mocks.submit.mockClear();
  });

  it("lists every row, then answers a tap by walking the highlight there and pressing Enter", async () => {
    vi.useFakeTimers();
    try {
      const { result, entered, draw, at } = mount();
      act(() => result.current.open());
      expect(mocks.submit).toHaveBeenCalledWith("s1", "/model");
      draw();
      await elapse(200);
      for (let turn = 0; turn < 60 && result.current.listing !== false; turn += 1) await elapse(200);
      await elapse(2_000);
      expect(result.current.listing).toBe(false);
      expect(result.current.shownStep?.options.map((option) => option.label)).toEqual(LABELS);

      const target = LABELS.indexOf("Claude Sonnet 5");
      act(() => result.current.choose(target));
      await elapse(1_000);
      expect(at()).toBe(target);
      expect(entered).toEqual(["Claude Sonnet 5"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds a tap made while the list is still being read, and answers it once it is all there", async () => {
    vi.useFakeTimers();
    try {
      const { result, entered, draw } = mount();
      act(() => result.current.open());
      draw();
      await elapse(200);
      expect(result.current.listing).toBe(true);
      const fusion = result.current.shownStep!.options.findIndex((option) => option.label === "Copilot Fusion");
      expect(fusion).toBe(0);
      // The walk has moved the highlight off it: held, not answered mid-walk.
      act(() => result.current.choose(fusion));
      expect(entered).toEqual([]);
      for (let turn = 0; turn < 80 && entered.length === 0; turn += 1) await elapse(200);
      expect(entered).toEqual(["Copilot Fusion"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends no key for a model the plan does not include", async () => {
    vi.useFakeTimers();
    try {
      const { result, entered, draw, at } = mount();
      act(() => result.current.open());
      draw();
      await elapse(200);
      for (let turn = 0; turn < 60 && result.current.listing !== false; turn += 1) await elapse(200);
      await elapse(2_000);
      const target = LABELS.indexOf("claude-opus-5.5");
      expect(result.current.shownStep?.options[target].unavailable).toBe(true);
      const before = at();
      act(() => result.current.choose(target));
      await elapse(1_000);
      expect(at()).toBe(before);
      expect(entered).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
