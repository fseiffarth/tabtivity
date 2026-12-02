/**
 * The scheduled-prompt form's default when the tab's CLI has hit its usage
 * limit: reset + 10 min, anchored to that instant until a box is edited.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve([])),
}));
const screenText = vi.hoisted(() => ({ value: "" }));
// The dialog reads the tab's screen through `readTabScreen`, spied below.

import { invoke } from "@tauri-apps/api/core";
import { AgentScheduleDialog } from "../../components/agents/AgentScheduleDialog";
import {
  AFTER_RESET_MINUTES,
  CONTINUE_DELAY_MS,
  afterResetDefault,
  limitResetFor,
  limitResetWithPanel,
} from "../../lib/agents/limitResetDefault";
import { localOccurrenceKey } from "../../lib/agents/agentSchedule";
import { useAgentSchedulesStore } from "../../stores/agents/agentSchedules";
import {
  _resetAgentContinueForTest,
  continueKey,
  useAgentContinueStore,
  type ContinueStatus,
} from "../../stores/agents/agentContinue";
import type { TabEntry } from "../../stores/tabs";
import * as limitResetDefault from "../../lib/agents/limitResetDefault";

const NOW = new Date(2026, 11, 2, 14, 0, 0);
const MIN = 60_000;
const armed = (at: Date, extra: Partial<ContinueStatus> = {}): ContinueStatus => ({
  phase: "armed",
  sent: 0,
  source: "panel",
  armedAt: at.getTime() + CONTINUE_DELAY_MS,
  ...extra,
});

describe("limitResetFor", () => {
  it("reads the time a limit notice names", () => {
    const found = limitResetFor({ screen: "You've hit your usage limit. Try again at 3:45 PM.\n", now: NOW });
    expect(found?.at).toEqual(new Date(2026, 11, 2, 15, 45));
    expect(found?.resets).toBe("3:45 PM");
  });

  it("adds a notice's duration to now", () => {
    const found = limitResetFor({ screen: "You've hit your usage limit. Try again in 2 hours 5 minutes.", now: NOW });
    expect(found?.at.getTime()).toBe(NOW.getTime() + 125 * MIN);
  });

  it("takes the reset an armed auto-continue was placed off", () => {
    const at = new Date(NOW.getTime() + 30 * MIN);
    // Off the panel, beside a notice that named no time.
    const found = limitResetFor({ screen: "Usage limit reached.\n> ", continueStatus: armed(at, { resets: "2:30pm" }), now: NOW });
    expect(found).toEqual({ at, resets: "2:30pm" });
    // Off a notice that placed one, even once the notice has scrolled away.
    const screenArmed = armed(at, { source: "screen", resets: "2:30pm" });
    expect(limitResetFor({ screen: "", continueStatus: screenArmed, now: NOW })).toEqual({ at, resets: "2:30pm" });
  });

  it("does not take a panel-armed rollover as a hit without a notice", () => {
    // Auto-continue arms off the next rollover at any usage (40 % too).
    const at = new Date(NOW.getTime() + 30 * MIN);
    expect(limitResetFor({ screen: "all good\n> ", continueStatus: armed(at, { resets: "2:30pm" }), now: NOW })).toBeNull();
  });

  it("does not take a screen-sourced retry time as a reset", () => {
    const retry = armed(new Date(NOW.getTime() + 30 * MIN), { source: "screen" });
    expect(limitResetFor({ screen: "", continueStatus: retry, now: NOW })).toBeNull();
  });

  it("is null for a reset in the past, an unarmed tab and no notice", () => {
    expect(limitResetFor({ screen: "", continueStatus: armed(new Date(NOW.getTime() - MIN)), now: NOW })).toBeNull();
    expect(limitResetFor({ screen: "", continueStatus: { phase: "reading", sent: 0 }, now: NOW })).toBeNull();
    expect(limitResetFor({ screen: "all good\n> ", now: NOW })).toBeNull();
  });
});

describe("limitResetWithPanel", () => {
  beforeEach(() => vi.mocked(invoke).mockReset());

  const panel = (raw: string) =>
    vi.mocked(invoke).mockResolvedValue({ agent: "claude", label: "Claude", supported: true, raw, cached: false });

  it("asks the usage panel when a notice names no time", async () => {
    panel("Current session: 100% used · resets 6:20pm");
    const found = await limitResetWithPanel({ screen: "You've hit your usage limit.", now: NOW, cmd: "claude" });
    expect(found?.at).toEqual(new Date(2026, 11, 2, 18, 20));
    expect(found?.resets).toBe("6:20pm");
  });

  it("never asks the panel without a notice, or when the notice already has a time", async () => {
    panel("Current session: 100% used · resets 6:20pm");
    expect(await limitResetWithPanel({ screen: "", now: NOW, cmd: "claude" })).toBeNull();
    const timed = await limitResetWithPanel({ screen: "You've hit your usage limit. Try again in 1h.", now: NOW, cmd: "claude" });
    expect(timed?.at.getTime()).toBe(NOW.getTime() + 60 * MIN);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("is null when the panel names no reset", async () => {
    panel("Current session: 12% used");
    expect(await limitResetWithPanel({ screen: "You've hit your usage limit.", now: NOW, cmd: "claude" })).toBeNull();
  });
});

describe("afterResetDefault", () => {
  it("is reset + 10 min as the rounded-up h/min boxes", () => {
    const found = afterResetDefault(new Date(NOW.getTime() + 50 * MIN + 20_000), NOW);
    expect(AFTER_RESET_MINUTES).toBe(10);
    // 50 min 20 s + 10 min = 60 min 20 s from now -> 61 min.
    expect(found).toEqual({ at: new Date(NOW.getTime() + 61 * MIN), hours: "1", minutes: "1" });
  });

  it("is null when it has already passed", () => {
    expect(afterResetDefault(new Date(NOW.getTime() - 11 * MIN), NOW)).toBeNull();
  });
});

describe("AgentScheduleDialog after a usage limit", () => {
  const tab: TabEntry = {
    key: "agent-1",
    label: "Claude",
    cmd: "claude",
    cwd: "/project",
    kind: "agent",
    scheduleTargetId: "schedule-target-1",
  };

  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValue([]);
    useAgentSchedulesStore.setState({ byTarget: {}, loading: {} });
    _resetAgentContinueForTest();
    screenText.value = "";
    vi.spyOn(limitResetDefault, "readTabScreen").mockImplementation(() => screenText.value);
  });
  afterEach(() => vi.restoreAllMocks());

  const open = async () => {
    await act(async () => {
      render(<AgentScheduleDialog scope="project-1" tab={tab} onClose={() => {}} />);
    });
  };
  const arm = (minutesAhead: number) =>
    useAgentContinueStore.getState().patch(continueKey("project-1", "schedule-target-1"), {
      ...armed(new Date(Date.now() + minutesAhead * MIN), { source: "screen", resets: "soon" }),
    });
  const saved = () => {
    const call = vi.mocked(invoke).mock.calls.find(([command]) => command === "agent_schedule_upsert");
    return (call![1] as { schedule: { rule: { type: string; at: string } } }).schedule.rule;
  };
  const type = (text: string) =>
    fireEvent.change(document.querySelector(".agent-schedule-form textarea")!, { target: { value: text } });
  const save = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });

  it("keeps the 1 h default when no limit is hit", async () => {
    await open();
    expect((screen.getByLabelText("Hours from now") as HTMLInputElement).value).toBe("1");
    expect(screen.queryByTestId("agent-schedule-in-after-reset")).toBeNull();
    expect(screen.getByTestId("agent-schedule-in-at")).toBeTruthy();
  });

  it("prefills 10 min after the reset an armed auto-continue knows, and saves that instant", async () => {
    arm(120);
    await open();
    expect((screen.getByLabelText("Hours from now") as HTMLInputElement).value).toBe("2");
    // Rounded up to the minute, so a reset a few seconds into one reads 11.
    expect((screen.getByLabelText("Minutes from now") as HTMLInputElement).value).toMatch(/^1[01]$/);
    expect(screen.getByTestId("agent-schedule-in-after-reset").textContent).toContain("10 min after the usage limit resets (soon)");
    type("Keep going");
    const target = Date.now() + 130 * MIN;
    await save();
    const rule = saved();
    expect(rule.type).toBe("once");
    // The armed reset is 120 min ahead (to the ms the test armed it), so the
    // stored instant is that + 10 min, give or take the minute it was rounded to.
    expect([-1, 0, 1].map((d) => localOccurrenceKey(new Date(target + d * MIN)))).toContain(rule.at);
  });

  it("prefills from a notice on the tab's screen", async () => {
    screenText.value = "You've hit your usage limit. Try again in 1 hour.";
    await open();
    expect(screen.getByTestId("agent-schedule-in-after-reset")).toBeTruthy();
    expect((screen.getByLabelText("Minutes from now") as HTMLInputElement).value).toMatch(/^[0-9]$|^[1-5][0-9]$/);
  });

  it("drops the anchor as soon as a box is edited", async () => {
    arm(120);
    await open();
    fireEvent.change(screen.getByLabelText("Minutes from now"), { target: { value: "30" } });
    expect(screen.queryByTestId("agent-schedule-in-after-reset")).toBeNull();
    expect(screen.getByTestId("agent-schedule-in-at")).toBeTruthy();
    type("Keep going");
    const before = localOccurrenceKey(new Date(Date.now() + 150 * MIN));
    await save();
    expect(saved().at >= before).toBe(true);
  });

  it("does not apply it when a saved rule is edited", async () => {
    arm(120);
    vi.mocked(invoke).mockResolvedValueOnce([
      { id: "a", enabled: true, message: "Continue", rule: { type: "daily", time: "09:00" } },
    ]);
    await open();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Edit" })); });
    expect(screen.queryByTestId("agent-schedule-in-after-reset")).toBeNull();
  });

  it("does not carry the anchor into an edit that then switches to \"In …\"", async () => {
    arm(120);
    vi.mocked(invoke).mockResolvedValueOnce([
      { id: "a", enabled: true, message: "Continue", rule: { type: "daily", time: "09:00" } },
    ]);
    await open();
    expect(screen.getByTestId("agent-schedule-in-after-reset")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Edit" })); });
    fireEvent.change(screen.getByLabelText("Recurrence"), { target: { value: "in" } });
    expect(screen.queryByTestId("agent-schedule-in-after-reset")).toBeNull();
    expect(screen.getByTestId("agent-schedule-in-at")).toBeTruthy();
  });

  it("stops claiming the anchored instant once it has gone by", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    try {
      arm(15);
      await open();
      expect(screen.getByTestId("agent-schedule-in-after-reset")).toBeTruthy();
      await act(async () => { vi.advanceTimersByTime(30 * MIN); });
      expect(screen.queryByTestId("agent-schedule-in-after-reset")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
