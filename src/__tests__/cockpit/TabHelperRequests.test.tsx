/**
 * Helper requests (`services::tab_helpers`, plan step 7a): the shell's
 * approval card lists each asking tab's waiting requests as plain text, lets
 * the user change CLI and model, approves or rejects each or all of one tab's,
 * and the store tracks only what the backend holds. The per-project "start
 * helpers without a card" switch round-trips, and a live helper makes the
 * window report the user's typing.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emit: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { TabsMcpSettings } from "../../components/agents/TabsMcpSettings";
import { TabHelperRequestsHost } from "../../components/layout/TabHelperRequests";
import { TabMessagesHost } from "../../components/layout/TabMessagesHost";
import { noteTabMessagesHumanInput, setTabMessagesWakeActive } from "../../lib/window/tabsMcp";
import type { TabHelper } from "../../lib/window/tabHelpers";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { anyHelperLive, groupByAsker, shownHelperRequests, useTabHelpersStore } from "../../stores/tabHelpers";
import { useTabsStore, type TabEntry } from "../../stores/tabs";

const tabA: TabEntry = { key: "ka", id: "tab-a", label: "Writer", cmd: "claude", cwd: "/p", kind: "agent" };
const tabB: TabEntry = { key: "kb", id: "tab-b", label: "Reviewer", cmd: "claude", cwd: "/p", kind: "agent" };
const MARKUP = "<b>run</b> [the tests](https://example.com)";

const helper = (over: Partial<TabHelper> & { id: string }): TabHelper => ({
  token: "0123456789abcdef", scope: "p1", parentTab: "tab-a", cli: "codex", model: "gpt-sol", label: "tests", task: "write the tests",
  requestedAt: 1_000, state: "pending", ...over,
});
let rows: TabHelper[] = [];

function mockBackend() {
  vi.mocked(invoke).mockImplementation(async (cmd: string) => {
    if (cmd === "tabs_mcp_helper_requests") return rows;
    if (cmd === "list_agents") return [
      { bin: "claude", label: "Claude", installed: true },
      { bin: "codex", label: "Codex", installed: true },
      { bin: "goose", label: "Goose", installed: false },
    ];
    if (cmd === "tabs_mcp_helper_decide") return rows[0];
    return null;
  });
}
const flush = () => act(async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
});

beforeEach(() => {
  rows = [
    helper({ id: "h_aaaaaaaaaaaaaaaa", task: MARKUP, label: "tests", requestedAt: 1_000 }),
    helper({ id: "h_bbbbbbbbbbbbbbbb", label: "docs", task: "write the docs", cli: "claude", model: undefined, requestedAt: 2_000 }),
    helper({ id: "h_cccccccccccccccc", parentTab: "tab-b", label: "review", task: "review it", requestedAt: 3_000 }),
    helper({ id: "h_dddddddddddddddd", state: "live", label: "running", task: "already going", requestedAt: 500 }),
  ];
  mockBackend();
  useTabHelpersStore.setState({ helpers: [], later: [] });
  useTabsStore.setState({ tabsByScope: { p1: [tabA, tabB] } });
  useProjectsStore.setState({ projects: [{ id: "p1", name: "P1", status: "active", position: 0, local_file: "" }] as never });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setTabMessagesWakeActive(false);
});

describe("the approval card", () => {
  it("lists one section per asking tab with each task as literal text, CLI and model", async () => {
    const { baseElement } = render(<TabHelperRequestsHost />);
    await flush();
    const card = within(baseElement).getByRole("alertdialog", { name: "Helper requests" });
    expect(card.textContent).toContain("Writer in P1 asks for 2 helpers");
    expect(card.textContent).toContain("Reviewer in P1 asks for a helper");
    expect(screen.getByText(MARKUP)).toBeTruthy();
    expect(card.querySelector("b, a")).toBeNull();
    expect(card.textContent).not.toContain("already going");
    expect(card.textContent).toContain("not by you");
    const selects = card.querySelectorAll("select");
    expect(selects).toHaveLength(3);
    expect([...selects[0].options].map((o) => o.value)).toEqual(["claude", "codex"]);
    expect((selects[0] as HTMLSelectElement).value).toBe("codex");
    expect((card.querySelectorAll("input")[0] as HTMLInputElement).value).toBe("gpt-sol");
  });

  it("Approve all sends one plain decision per request of that tab only", async () => {
    render(<TabHelperRequestsHost />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Approve all" }));
    await flush();
    const calls = vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "tabs_mcp_helper_decide").map(([, args]) => args);
    expect(calls).toEqual([
      { id: "h_aaaaaaaaaaaaaaaa", approve: true, cli: null, model: null },
      { id: "h_bbbbbbbbbbbbbbbb", approve: true, cli: null, model: null },
    ]);
  });

  it("sends the CLI and model the user changed, to Approve and to Approve all alike", async () => {
    render(<TabHelperRequestsHost />);
    await flush();
    const card = screen.getByRole("alertdialog");
    fireEvent.change(card.querySelectorAll("select")[0], { target: { value: "claude" } });
    fireEvent.change(card.querySelectorAll("input")[0], { target: { value: "opus" } });
    fireEvent.click(screen.getByRole("button", { name: "Approve all" }));
    await flush();
    expect(invoke).toHaveBeenCalledWith("tabs_mcp_helper_decide", { id: "h_aaaaaaaaaaaaaaaa", approve: true, cli: "claude", model: "opus" });
    expect(invoke).toHaveBeenCalledWith("tabs_mcp_helper_decide", { id: "h_bbbbbbbbbbbbbbbb", approve: true, cli: null, model: null });
  });

  it("Reject sends no edits, and a refusal is said in words", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "tabs_mcp_helper_requests") return rows;
      if (cmd === "list_agents") return [];
      if (cmd === "tabs_mcp_helper_decide") throw "limit";
      return null;
    });
    render(<TabHelperRequestsHost />);
    await flush();
    const card = screen.getByRole("alertdialog");
    fireEvent.click(within(card).getAllByRole("button", { name: "Reject" })[2]);
    await flush();
    expect(invoke).toHaveBeenCalledWith("tabs_mcp_helper_decide", { id: "h_cccccccccccccccc", approve: false, cli: null, model: null });
    expect(screen.getByRole("alert").textContent).toBe("Too many helpers are running for this tab or project.");
  });

  it("Later puts the card off until a new request comes, and a live-only list shows nothing", async () => {
    render(<TabHelperRequestsHost />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    cleanup();
    rows = [helper({ id: "h_dddddddddddddddd", state: "live" })];
    useTabHelpersStore.setState({ helpers: [], later: [] });
    const { baseElement } = render(<TabHelperRequestsHost />);
    await flush();
    expect(within(baseElement).queryByRole("alertdialog")).toBeNull();
  });
});

describe("the helper store", () => {
  it("refetches on tabs-mcp-changed and drops put-off ids that are no longer waiting", async () => {
    const stop = useTabHelpersStore.getState().start();
    await flush();
    expect(useTabHelpersStore.getState().helpers).toHaveLength(4);
    useTabHelpersStore.getState().putOff(["h_aaaaaaaaaaaaaaaa", "h_dddddddddddddddd"]);
    const handler = vi.mocked(listen).mock.calls.find(([event]) => event === "tabs-mcp-changed")?.[1];
    expect(handler).toBeTruthy();
    rows = rows.filter((h) => h.id !== "h_aaaaaaaaaaaaaaaa");
    await act(async () => handler!({ event: "tabs-mcp-changed", id: 1, payload: null }));
    await flush();
    expect(useTabHelpersStore.getState().helpers).toHaveLength(3);
    expect(useTabHelpersStore.getState().later).toEqual([]);
    stop();
  });

  it("groups by asking tab in the order asked, and reports a live helper", () => {
    const groups = groupByAsker(shownHelperRequests({ helpers: rows, later: ["h_bbbbbbbbbbbbbbbb"] }));
    expect(groups.map((g) => [g.parentTab, g.helpers.map((h) => h.label)])).toEqual([["tab-a", ["tests"]], ["tab-b", ["review"]]]);
    expect(anyHelperLive({ helpers: rows })).toBe(true);
    expect(anyHelperLive({ helpers: rows.filter((h) => h.state !== "live") })).toBe(false);
  });
});

describe("the per-project switch and the typing report", () => {
  it("the switch is off when absent and writes set_project_tab_helpers_auto", async () => {
    useSettingsStore.setState({ settings: {} as never, updateSettings: vi.fn() } as never);
    render(<TabsMcpSettings />);
    // The wake switch and this one are both labelled by the project: this one is the second.
    const all = screen.getAllByRole("checkbox", { name: "P1" }) as HTMLInputElement[];
    expect(all).toHaveLength(2);
    expect(all[1].checked).toBe(false);
    fireEvent.click(all[1]);
    await flush();
    expect(invoke).toHaveBeenCalledWith("set_project_tab_helpers_auto", { projectId: "p1", on: true });
    expect(useProjectsStore.getState().projects[0].tab_helpers_auto).toBe(true);
  });

  it("a live helper alone makes the window report the user's typing", async () => {
    useTabHelpersStore.setState({ helpers: [helper({ id: "h_dddddddddddddddd", state: "live" })], later: [] });
    render(<TabMessagesHost />);
    await flush();
    noteTabMessagesHumanInput("p1:ka", 10_000);
    expect(invoke).toHaveBeenCalledWith("tabs_mcp_human_input", { id: "p1:ka" });
  });

  it("with no wake opt-in and no live helper nothing is reported", async () => {
    useTabHelpersStore.setState({ helpers: [helper({ id: "h_aaaaaaaaaaaaaaaa" })], later: [] });
    render(<TabMessagesHost />);
    await flush();
    noteTabMessagesHumanInput("p1:ka", 10_000);
    expect(invoke).not.toHaveBeenCalledWith("tabs_mcp_human_input", expect.anything());
  });
});
