/**
 * A delivery waits for the turn it began before the tab takes the next prompt.
 * On a tab nobody opens, nothing but the scheduler ever ends that wait, so it
 * must not hold for a turn that can no longer come: one whose agent process is
 * gone (the tab was stopped), or one that never began (a slash command of the
 * CLI's own fires no turn hooks).
 */
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve([])) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../lib/terminal/terminalInput", async () => (await import("../helpers/terminalInputMock")).withAppInput({
  writePtyInput: vi.fn(() => Promise.resolve()),
}));

import { AgentScheduleHost } from "../../components/layout/AgentScheduleHost";
import { writePtyInput } from "../../lib/terminal/terminalInput";
import { _clearScheduledAgentInputsForTest, registerScheduledAgentInput } from "../../lib/agents/scheduledAgentInput";
import { _clearPtyActivityForTest, noteAgentTurn, notePtyOutput, notePtySpawn, noteUserInput, useActivityStore } from "../../stores/activity";
import { useAgentPromptsStore } from "../../stores/agents/agentPrompts";
import { useAgentSchedulesStore } from "../../stores/agents/agentSchedules";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { _grantTimerLeaseForTest } from "../../stores/timerLease";
import { _resetAgentTabStopForTest } from "../../stores/agents/agentTabStop";

const invokeMock = vi.mocked(invoke);
const writeMock = vi.mocked(writePtyInput);
const PTY = "p:agent-1";
const agent: TabEntry = {
  key: "agent-1", label: "Claude", cmd: "claude", cwd: "/project", kind: "agent",
  sessionId: "00000000-0000-4000-8000-0000000000cc", scheduleTargetId: "target-1",
};
let schedules: unknown[] = [];
const once = (id: string, message: string, at = "2026-09-01T08:59") =>
  ({ id, enabled: true, message, rule: { type: "once", at } });
const delivered = () => writeMock.mock.calls.map(([, bytes]) => new TextDecoder().decode(bytes)).join("");
const registerInput = () => registerScheduledAgentInput("target-1", {
  ptyId: PTY, ready: () => true, bracketedPaste: () => false, recordAuthorizedInput: () => noteUserInput(PTY),
});
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const queueNext = (row: unknown) => {
  writeMock.mockClear();
  schedules = [row];
  useAgentSchedulesStore.setState({ byTarget: {} });
};
const setTab = (patch: Partial<TabEntry>) =>
  act(() => { useTabsStore.setState({ tabsByScope: { p: [{ ...agent, ...patch }] } }); });

beforeEach(() => {
  _grantTimerLeaseForTest();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-01T09:00:30"));
  invokeMock.mockReset();
  invokeMock.mockImplementation((command) => Promise.resolve(
    command === "agent_schedules_list" ? schedules : command === "agent_schedule_claim" ? true : [],
  ));
  writeMock.mockReset();
  writeMock.mockResolvedValue(undefined);
  _clearScheduledAgentInputsForTest();
  _clearPtyActivityForTest();
  _resetAgentTabStopForTest();
  useAgentSchedulesStore.setState({ byTarget: {}, loading: {} });
  useAgentPromptsStore.setState({ byProject: {}, historyByProject: {}, loading: {} });
  useActivityStore.setState({ busyByTab: {}, attentionByTab: {} });
  useTabsStore.setState({
    scope: "other", tabsByScope: { p: [agent] }, layoutByScope: { p: null }, focusedGroupByScope: { p: null },
    detachedGroupsByScope: {}, hiddenGroupsByScope: {}, pendingRespawnByScope: {},
  });
});
afterEach(() => { vi.useRealTimers(); });

describe("the next prompt for a tab nobody opens", () => {
  it("goes in after a slash command, which begins no turn", async () => {
    noteAgentTurn(PTY, "working");
    noteAgentTurn(PTY, "done");
    await vi.advanceTimersByTimeAsync(5_000);
    schedules = [once("s1", "/compact")];
    registerInput();
    await act(async () => { render(<AgentScheduleHost />); });
    await advance(2_000);
    expect(delivered()).toContain("/compact");
    queueNext(once("s2", "carry on"));
    await advance(3 * 60_000);
    expect(delivered()).toContain("carry on");
  });

  it("still waits for the Stop of a slash command that does begin a turn", async () => {
    noteAgentTurn(PTY, "working");
    noteAgentTurn(PTY, "done");
    await vi.advanceTimersByTimeAsync(5_000);
    schedules = [once("s1", "/review")];
    registerInput();
    await act(async () => { render(<AgentScheduleHost />); });
    await advance(2_000);
    act(() => noteAgentTurn(PTY, "working"));
    queueNext(once("s2", "carry on"));
    await advance(3 * 60_000);
    expect(delivered()).toBe("");
    act(() => noteAgentTurn(PTY, "done"));
    await advance(30_000);
    expect(delivered()).toContain("carry on");
  });

  it("does not take silence for the end of a prompt whose turn was never reported", async () => {
    noteAgentTurn(PTY, "working");
    noteAgentTurn(PTY, "done");
    await vi.advanceTimersByTimeAsync(5_000);
    schedules = [once("s1", "first")];
    registerInput();
    await act(async () => { render(<AgentScheduleHost />); });
    await advance(2_000);
    queueNext(once("s2", "second"));
    await advance(3 * 60_000);
    expect(delivered()).toBe("");
  });

  it("wakes a tab stopped while its last delivery was still waited on", async () => {
    schedules = [once("s1", "first")];
    const unregister = registerInput();
    await act(async () => { render(<AgentScheduleHost />); });
    await advance(2_000);
    expect(delivered()).toContain("first");
    unregister();
    setTab({ stopped: true });
    queueNext(once("s2", "second"));
    await advance(30_000);
    expect(useTabsStore.getState().tabsByScope.p?.[0]?.stopped).toBeUndefined();
    notePtySpawn(PTY);
    notePtyOutput(PTY, "Claude Code");
    registerInput();
    await advance(15_000);
    expect(delivered()).toBe("");
    await advance(45_000);
    expect(delivered()).toContain("second");
  });
});
