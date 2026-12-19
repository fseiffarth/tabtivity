/**
 * A helper (`tabs_helper`) that sits on a permission prompt or a question
 * marks its asking tab as needing the user: the tab bar's lamp, the cockpit's
 * rows and header badge, and the store's reading (`waiting`, refreshed when the
 * helper's own pane reports a turn state). A helper with no reading marks
 * nothing: an absent state is neither "fine" nor "waiting".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react";

const { mockInvoke, listeners } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, handler: (event: { payload: unknown }) => void) => {
    listeners.set(name, handler);
    return Promise.resolve(() => listeners.delete(name));
  }),
  emit: vi.fn(() => Promise.resolve()),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    scaleFactor: () => Promise.resolve(1),
    innerPosition: () => Promise.resolve({ toLogical: () => ({ x: 0, y: 0 }) }),
    onMoved: () => Promise.resolve(() => {}),
    onResized: () => Promise.resolve(() => {}),
  }),
  cursorPosition: () => Promise.resolve({ x: 0, y: 0 }),
}));

import { TabBar } from "../../components/tabs/TabBar";
import { useRosterInputs } from "../../components/cockpit/useCockpitData";
import { cockpitBadge } from "../../lib/cockpit/decisions";
import { helperWaitsFor, type TabHelper } from "../../lib/window/tabHelpers";
import { useTabHelpersStore } from "../../stores/tabHelpers";
import { useActivityStore } from "../../stores/activity";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import type { ProjectEntry } from "../../types";

const proj: ProjectEntry = { id: "p1", name: "p1", status: "active", position: 10, local_file: "/p/p1/project.json" };
const helper = (over: Partial<TabHelper> = {}): TabHelper => ({
  id: "h_aaaaaaaaaaaaaaaa", token: "0123456789abcdef", scope: "p1", parentTab: "tab-a", cli: "codex", label: "tests",
  task: "write the tests", requestedAt: 1, state: "live", ...over,
});
const agent = (over: Partial<TabEntry> = {}): TabEntry => ({ key: "agent-1", id: "tab-a", label: "Claude", cmd: "claude", cwd: "/p/p1", kind: "agent", ...over });

beforeEach(() => {
  vi.clearAllMocks();
  listeners.clear();
  mockInvoke.mockImplementation(() => Promise.resolve(null));
  useProjectsStore.setState({ projects: [proj], activeId: "p1", loaded: true });
  useTabHelpersStore.setState({ helpers: [], later: [], viewing: null });
  useActivityStore.setState({ attentionByTab: {}, busyByTab: {}, busyKindByTab: {} });
});
afterEach(() => cleanup());

describe("what makes a tab wait on its helper", () => {
  it("is a live helper of that very tab whose own hook said so, and nothing else", () => {
    const waiting = helper({ waiting: true });
    expect(helperWaitsFor([waiting], "p1", "tab-a")).toBe(true);
    expect(helperWaitsFor([helper()], "p1", "tab-a")).toBe(false);
    expect(helperWaitsFor([helper({ waiting: false })], "p1", "tab-a")).toBe(false);
    expect(helperWaitsFor([{ ...waiting, state: "ended" }], "p1", "tab-a")).toBe(false);
    expect(helperWaitsFor([waiting], "p2", "tab-a")).toBe(false);
    expect(helperWaitsFor([waiting], "p1", "tab-b")).toBe(false);
    expect(helperWaitsFor([waiting], "p1", undefined)).toBe(false);
  });
});

describe("the tab bar", () => {
  const renderBar = async () => {
    useTabsStore.getState().setScope("p1");
    useTabsStore.getState().addTab({ label: "Claude", cmd: "claude", args: [], env: {}, cwd: "/p/p1", kind: "agent" });
    const key = useTabsStore.getState().tabs[0].key;
    useTabsStore.setState((s) => ({ ...s, tabs: s.tabs.map((t) => ({ ...t, id: "tab-a" })), tabsByScope: { p1: s.tabs.map((t) => ({ ...t, id: "tab-a" })) } }));
    const groupId = useTabsStore.getState().focusedGroupId!;
    let container!: HTMLElement;
    await act(async () => {
      ({ container } = render(<TabBar groupId={groupId} projectCwd="/p/p1" showGroupClose={false} />));
    });
    return { container, key };
  };

  beforeEach(() => {
    useTabsStore.setState({ scope: "p1", tabsByScope: {}, layoutByScope: {}, focusedGroupByScope: {}, tabs: [], layout: null, focusedGroupId: null, activeKey: null });
  });

  it("shows the asking tab's lamp as a decision marked as its helper's, even on the viewed tab", async () => {
    const { container } = await renderBar();
    const tab = () => container.querySelector<HTMLElement>(".tab")!;
    expect(tab().className).not.toContain("needs-decision");
    act(() => useTabHelpersStore.setState({ helpers: [helper({ waiting: true })] }));
    expect(tab().className).toContain("needs-decision");
    expect(container.querySelector(".tab-status-mark.decision")?.getAttribute("title")).toBe("A helper of this tab waits for your answer");
    // Answered: the helper's next hook clears the reading and the mark goes.
    act(() => useTabHelpersStore.setState({ helpers: [helper()] }));
    expect(tab().className).not.toContain("needs-decision");
    expect(container.querySelector(".tab-status-mark.decision")).toBeNull();
  });

  it("keeps a decision of the tab's own as the tab's own", async () => {
    const { container, key } = await renderBar();
    act(() => {
      useActivityStore.setState({ attentionByTab: { [`p1:${key}`]: "decision" } });
      useTabHelpersStore.setState({ helpers: [helper({ waiting: true })] });
    });
    expect(container.querySelector(".tab-status-mark.decision")?.getAttribute("title")).toBe("Waiting for your answer");
  });

  it("marks nothing for another tab's helper", async () => {
    const { container } = await renderBar();
    act(() => useTabHelpersStore.setState({ helpers: [helper({ waiting: true, parentTab: "tab-b" })] }));
    expect(container.querySelector(".tab-status-mark.decision")).toBeNull();
  });
});

describe("the cockpit", () => {
  const scopes = (tab: TabEntry) => [{ scope: { id: "p1", name: "p1", kind: "project" as const, boxIds: [] }, tabs: [tab] }];

  it("counts the asking tab in the header badge, over its own work, and once", () => {
    const tab = agent();
    const count = (helpers: TabHelper[], busy = false, attention: Record<string, "decision"> = {}) =>
      cockpitBadge({ tabsByScope: { p1: [tab] }, busyByTab: { "p1:agent-1": busy }, attentionByTab: attention, schedulesByTarget: {}, approvals: 0, helpers }).asking;
    expect(count([helper({ waiting: true })])).toBe(1);
    expect(count([helper({ waiting: true })], true)).toBe(1);
    expect(count([helper({ waiting: true })], false, { "p1:agent-1": "decision" })).toBe(1);
    expect(count([helper()])).toBe(0);
    expect(count([])).toBe(0);
  });

  it("lists the tab as asking, marked as its helper's, and no other", () => {
    const tab = agent();
    const { result } = renderHook(() => useRosterInputs(scopes(tab), 1_000, { refresh: false }));
    expect(result.current[0].facts.state).toBe("idle");
    expect(result.current[0].facts.helperWaits).toBeUndefined();
    act(() => useTabHelpersStore.setState({ helpers: [helper({ waiting: true })] }));
    expect(result.current[0].facts.state).toBe("question");
    expect(result.current[0].facts.helperWaits).toBe(true);
    act(() => useTabHelpersStore.setState({ helpers: [helper({ waiting: true, parentTab: "tab-b" })] }));
    expect(result.current[0].facts.state).toBe("idle");
  });
});

describe("the helpers store", () => {
  it("reads the helpers again when a live helper's own pane reports a turn state, and for no other pane", async () => {
    let rows: TabHelper[] = [helper()];
    mockInvoke.mockImplementation((command: string) => Promise.resolve(command === "tabs_mcp_helper_requests" ? rows : null));
    const stop = useTabHelpersStore.getState().start();
    await waitFor(() => expect(useTabHelpersStore.getState().helpers).toHaveLength(1));
    const asked = () => mockInvoke.mock.calls.filter(([command]) => command === "tabs_mcp_helper_requests").length;
    const before = asked();
    // Another pane's turn: nothing to read.
    act(() => listeners.get("agent-turn")?.({ payload: { id: "p1:agent-1", state: "decision" } }));
    expect(asked()).toBe(before);
    rows = [helper({ waiting: true })];
    await act(async () => listeners.get("agent-turn")?.({ payload: { id: "p1:h_aaaaaaaaaaaaaaaa", state: "decision" } }));
    await waitFor(() => expect(useTabHelpersStore.getState().helpers[0].waiting).toBe(true));
    expect(asked()).toBe(before + 1);
    stop();
  });
});
