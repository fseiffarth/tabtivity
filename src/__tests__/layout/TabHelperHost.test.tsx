/**
 * The helper host (plan section 7, step 7b): a live helper gets a hidden
 * terminal built from the backend's launch and is never a tab; the host types
 * only the fixed notice, through the idle gate, into the helper's own pane or
 * its asker's tab; the pane goes with the helper's record.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emit: vi.fn() }));
import { useEffect } from "react";
const seen: Array<Record<string, unknown>> = [];
const mounts = { up: 0, down: 0 };
vi.mock("../../components/terminal/TerminalView", () => ({
  TerminalView: (props: Record<string, unknown>) => {
    seen.push(props);
    useEffect(() => {
      mounts.up += 1;
      return () => { mounts.down += 1; };
    }, []);
    return <div data-testid="pane" data-id={String(props.id)} />;
  },
}));
vi.mock("../../stores/agents/agentPrompts", () => ({ queuePromptForTab: vi.fn(() => Promise.resolve({ pruned: 0, id: "q" })) }));
vi.mock("../../lib/agents/scheduledAgentInput", () => ({
  scheduledAgentInput: vi.fn(() => ({ ptyId: "p1:h_aaaaaaaaaaaaaaaa" })),
  submitScheduledAgentMessage: vi.fn(() => Promise.resolve("p1:h_aaaaaaaaaaaaaaaa")),
}));
vi.mock("../../lib/agents/idleDelivery", () => ({
  idleForDelivery: vi.fn(() => true),
  settleBetweenSubmissions: vi.fn(() => Promise.resolve()),
  sleep: (ms: number) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
}));

vi.mock("../../lib/transport/linkState", async (original) => ({ ...(await original<object>()), isServerClient: vi.fn(() => false) }));

import { invoke } from "@tauri-apps/api/core";
import { isServerClient } from "../../lib/transport/linkState";
import { TabHelperHost } from "../../components/layout/TabHelperHost";
import type { TabHelper } from "../../lib/window/tabHelpers";
import { submitScheduledAgentMessage } from "../../lib/agents/scheduledAgentInput";
import { queuePromptForTab } from "../../stores/agents/agentPrompts";
import { useTabHelpersStore } from "../../stores/tabHelpers";
import { useTabsStore } from "../../stores/tabs";

const NOTICE = "Messages are waiting for you in this project.";
const helper = (over: Partial<TabHelper> = {}): TabHelper => ({
  id: "h_aaaaaaaaaaaaaaaa", token: "0123456789abcdef", scope: "p1", parentTab: "tab-a", cli: "codex", model: "gpt-sol", label: "tests",
  task: "write the tests", requestedAt: 1_000, state: "live", ...over,
});
let rows: TabHelper[] = [];
let deliveries: Array<{ targetId: string; helper: boolean }> = [];
const flush = () => act(async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
});

beforeEach(() => {
  seen.length = 0;
  vi.mocked(isServerClient).mockReturnValue(false);
  mounts.up = 0;
  mounts.down = 0;
  rows = [helper(), helper({ id: "h_bbbbbbbbbbbbbbbb", state: "pending" }), helper({ id: "h_cccccccccccccccc", state: "ended" })];
  deliveries = [];
  vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
    if (cmd === "tabs_mcp_helper_requests") return rows;
    if (cmd === "tabs_mcp_helper_launch") {
      const id = (args as { id: string }).id;
      return { ptyId: `p1:${id}`, cmd: "codex", args: ["--model", "gpt-sol"], env: { TAB_UID: "00000000-0000-4000-8000-0000000000aa" }, cwd: "/proj", targetId: id };
    }
    if (cmd === "tabs_mcp_helper_tick") return { notice: NOTICE, deliveries };
    return null;
  });
  vi.mocked(queuePromptForTab).mockClear();
  vi.mocked(submitScheduledAgentMessage).mockClear();
  useTabHelpersStore.setState({ helpers: [], later: [] });
  useTabsStore.setState({ tabsByScope: { p1: [] }, tabs: [] } as never);
});
afterEach(() => cleanup());

describe("TabHelperHost", () => {
  it("mounts a hidden pane for a live helper from the backend's launch, and for no other record", async () => {
    const { getAllByTestId, queryAllByTestId } = render(<TabHelperHost />);
    await flush();
    expect(getAllByTestId("pane").map((p) => p.getAttribute("data-id"))).toEqual(["p1:h_aaaaaaaaaaaaaaaa"]);
    const props = seen[seen.length - 1];
    expect(props).toMatchObject({ cmd: "codex", args: ["--model", "gpt-sol"], cwd: "/proj", projectId: "p1", kind: "agent", visible: false, focused: false, scheduleTargetId: "h_aaaaaaaaaaaaaaaa" });
    expect(props.env).toEqual({ TAB_UID: "00000000-0000-4000-8000-0000000000aa" });
    // It is never a tab: nothing was added to the tabs store.
    expect(useTabsStore.getState().tabsByScope.p1).toEqual([]);
    // When the record ends the pane goes (its unmount kills the session).
    rows = rows.map((h) => (h.state === "live" ? { ...h, state: "ended" as const } : h));
    await act(async () => { await useTabHelpersStore.getState().refresh(); });
    await flush();
    expect(queryAllByTestId("pane")).toHaveLength(0);
  });

  it("shows a helper's raw terminal in a window without remounting its session, and puts it back on close", async () => {
    const { getByTestId, getByRole, queryByRole } = render(<TabHelperHost />);
    await flush();
    const pane = getByTestId("pane");
    expect(pane.closest(".tab-helper-holder")).not.toBeNull();
    act(() => useTabHelpersStore.getState().view("h_aaaaaaaaaaaaaaaa"));
    await flush();
    expect(getByRole("dialog").contains(getByTestId("pane"))).toBe(true);
    expect(seen[seen.length - 1]).toMatchObject({ visible: true, focused: true });
    act(() => useTabHelpersStore.getState().view(null));
    await flush();
    expect(queryByRole("dialog")).toBeNull();
    expect(getByTestId("pane").closest(".tab-helper-holder")).not.toBeNull();
    // The one session was never torn down by showing or hiding it.
    expect(mounts).toEqual({ up: 1, down: 0 });
  });

  it("types only the fixed notice, into the helper's pane or the asker's tab", async () => {
    deliveries = [{ targetId: "h_aaaaaaaaaaaaaaaa", helper: true }, { targetId: "sched-a", helper: false }];
    render(<TabHelperHost />);
    await flush();
    await flush();
    expect(submitScheduledAgentMessage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(submitScheduledAgentMessage).mock.calls[0].slice(0, 2)).toEqual(["h_aaaaaaaaaaaaaaaa", NOTICE]);
    expect(queuePromptForTab).toHaveBeenCalledWith("p1", "sched-a", NOTICE);
    for (const call of [...vi.mocked(submitScheduledAgentMessage).mock.calls, ...vi.mocked(queuePromptForTab).mock.calls]) {
      expect(JSON.stringify(call)).not.toContain("write the tests");
    }
  });

  it("does nothing while no helper lives", async () => {
    rows = [helper({ state: "ended" })];
    render(<TabHelperHost />);
    await flush();
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "tabs_mcp_helper_tick" || cmd === "tabs_mcp_helper_launch")).toBe(false);
  });

  it("on a server joins the daemon's helper only while its screen is open, and never ends it", async () => {
    const launched = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
      const out = await launched(cmd, args as never);
      return cmd === "tabs_mcp_helper_launch" ? { ...(out as object), attach: true } : out;
    });
    const { queryAllByTestId } = render(<TabHelperHost />);
    await flush();
    expect(queryAllByTestId("pane")).toHaveLength(0);
    act(() => useTabHelpersStore.getState().view("h_aaaaaaaaaaaaaaaa"));
    await flush();
    // The ordinary spawn, which the backend turns into a join of the running session.
    expect(seen[seen.length - 1]).toMatchObject({ id: "p1:h_aaaaaaaaaaaaaaaa", scheduleTargetId: undefined });
    expect(seen[seen.length - 1].attachOnly).toBeFalsy();
    rows = rows.map((h) => (h.state === "live" ? { ...h, state: "ended" as const } : h));
    await act(async () => { await useTabHelpersStore.getState().refresh(); });
    await flush();
    expect(queryAllByTestId("pane")).toHaveLength(0);
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "pty_kill")).toBe(false);
  });

  it("on a server never ends a helper because this page could not reach it", async () => {
    vi.mocked(isServerClient).mockReturnValue(true);
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "tabs_mcp_helper_requests") return rows;
      if (cmd === "tabs_mcp_helper_launch") throw new Error("disconnected");
      return null;
    });
    render(<TabHelperHost />);
    await flush();
    const called = vi.mocked(invoke).mock.calls.map(([cmd]) => cmd);
    expect(called).toContain("tabs_mcp_helper_launch");
    expect(called).not.toContain("tabs_mcp_helper_end");
    // The daemon runs the pass, not the page.
    expect(called).not.toContain("tabs_mcp_helper_tick");
  });

  it("ends a helper whose launch the backend refuses", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "tabs_mcp_helper_requests") return rows;
      if (cmd === "tabs_mcp_helper_launch") throw new Error("not_found");
      return null;
    });
    render(<TabHelperHost />);
    await flush();
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "tabs_mcp_helper_end")).toBe(true);
  });
});
