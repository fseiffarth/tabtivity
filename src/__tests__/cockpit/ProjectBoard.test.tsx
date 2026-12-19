/**
 * The project Board (`docs/tab_coordination_plan.md`, step 6): claims with a
 * warning where two tabs claim or changed the same path, ONE timeline of
 * every kind of message with sender, recipient and read state (agent text as
 * plain text, the user's own posts marked), the composer (To: all tabs or one
 * tab) that queues only the host's fixed notice, and nothing read while the
 * pane is hidden.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emit: vi.fn() }));
vi.mock("../../stores/agents/agentPrompts", () => ({
  queuePromptForTab: vi.fn(() => Promise.resolve({ pruned: 0, id: "q" })),
}));

import { invoke } from "@tauri-apps/api/core";
import { ProjectBoard } from "../../components/cockpit/ProjectBoard";
import { PaneVisibleContext } from "../../lib/files/fileAccess";
import type { TabMessage, TabMessagesBoard, TabMessagesChanged } from "../../lib/window/tabsMcp";
import { queuePromptForTab } from "../../stores/agents/agentPrompts";
import { useTabMessagesStore } from "../../stores/tabMessages";
import { useTabHelpersStore } from "../../stores/tabHelpers";
import { useTabsStore, type TabEntry } from "../../stores/tabs";

const NOTICE = "Other agent tabs of this project left you messages.";
const tabA: TabEntry = { key: "ka", id: "tab-a", label: "Writer", cmd: "claude", cwd: "/p", kind: "agent", scheduleTargetId: "sched-a" };
const tabB: TabEntry = { key: "kb", id: "tab-b", label: "Reviewer", cmd: "codex", cwd: "/p", kind: "agent", scheduleTargetId: "sched-b" };
const shell: TabEntry = { key: "ks", id: "tab-s", label: "Plain shell", cmd: "bash", cwd: "/p", kind: "shell" };

const MARKUP = "<b>bold</b> [link](https://example.com) **not bold**";
let traffic: TabMessage[] = [];
let board: TabMessagesBoard = { available: true, held: false, round: 0, maxRounds: 6, claims: [] };
let changed: TabMessagesChanged = { tabs: [], partial: false };

const msg = (m: Partial<TabMessage> & { id: string; sentAtMs: number }): TabMessage => ({
  fromTab: "",
  toTab: "",
  sentAt: new Date(m.sentAtMs).toISOString(),
  text: "",
  read: false,
  ...m,
});

function mockBackend(overrides: Record<string, (args: Record<string, unknown>) => unknown> = {}) {
  vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
    const a = (args ?? {}) as Record<string, unknown>;
    if (overrides[cmd]) return overrides[cmd](a);
    if (cmd === "tabs_mcp_traffic") return traffic;
    if (cmd === "tabs_mcp_board") return board;
    if (cmd === "tabs_mcp_changed") return changed;
    if (cmd === "tabs_mcp_post") return { notice: NOTICE, scheduleTargetIds: ["sched-a", "sched-b"] };
    if (cmd === "tabs_mcp_clear") return 0;
    return null;
  });
}

const flush = () => act(async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
});

beforeEach(() => {
  traffic = [
    msg({ id: "m_4", kind: "host", event: { event: "claim_conflict", tab: "tab-b", paths: ["src/a.ts"] }, toTab: "tab-a", sentAtMs: 4_000 }),
    msg({ id: "m_1", kind: "tab", fromTab: "tab-a", toTab: "tab-b", text: MARKUP, sentAtMs: 1_000, read: true }),
    msg({ id: "m_3", kind: "user", text: "stop editing, I am rebasing", board: true, sentAtMs: 3_000, readBy: [] }),
    msg({ id: "m_2", kind: "tab", fromTab: "tab-b", text: "committed, pull first", board: true, sentAtMs: 2_000, readBy: ["tab-a"], read: true }),
  ];
  board = {
    available: true,
    held: false,
    round: 0,
    maxRounds: 6,
    claims: [
      { tab: "tab-a", class: "cloud", paths: ["src/"], note: "refactor", atMs: 5_000 },
      { tab: "tab-b", class: "cloud", paths: ["src/a.ts"], atMs: 5_500 },
    ],
  };
  changed = { partial: false, tabs: [{ tab: "tab-a", files: ["lib/x.rs"] }, { tab: "tab-b", files: ["lib/x.rs"] }] };
  mockBackend();
  useTabMessagesStore.setState({ byScope: {}, boardByScope: {}, changedByScope: {} });
  useTabsStore.setState({ tabsByScope: { p1: [tabA, tabB, shell] } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const rowsText = (container: HTMLElement) => [...container.querySelectorAll(".cockpit-board-row")].map((r) => r.textContent ?? "");

describe("the Board", () => {
  it("lists what each tab claims and warns where two claim or changed the same path", async () => {
    const { container } = render(<ProjectBoard scope="p1" projectName="P1" />);
    await flush();
    const claims = [...container.querySelectorAll(".cockpit-board-claim")];
    expect(claims).toHaveLength(2);
    expect(claims[0].textContent).toContain("Writer");
    expect(claims[0].textContent).toContain("src/ · refactor");
    expect(claims[1].textContent).toContain("Reviewer");
    const warnings = [...container.querySelectorAll(".cockpit-board-warn")].map((w) => w.textContent);
    expect(warnings.some((w) => w?.includes("Writer, Reviewer both claim src/a.ts."))).toBe(true);
    expect(warnings.some((w) => w?.includes("Writer, Reviewer both changed lib/x.rs."))).toBe(true);
    expect(invoke).toHaveBeenCalledWith("tabs_mcp_changed", { scope: "p1" });
  });

  it("shows one timeline in time order with sender, recipient and read state, the user's post marked", async () => {
    const { container } = render(<ProjectBoard scope="p1" projectName="P1" />);
    await flush();
    const rows = rowsText(container);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toContain("Writer → Reviewer");
    expect(rows[0]).toContain("read");
    expect(rows[1]).toContain("Reviewer → all tabs");
    expect(rows[1]).toContain("read by Writer");
    expect(rows[2]).toContain("You → all tabs");
    expect(rows[2]).toContain("unread");
    expect(rows[3]).toContain("App → Writer");
    expect(rows[3]).toContain("Reviewer claimed overlapping paths: src/a.ts");
    const you = container.querySelectorAll(".cockpit-note-tag.is-you");
    expect(you).toHaveLength(1);
    expect(you[0].textContent).toContain("You →");
    expect(container.textContent).toContain("written by agent tabs, not by you");
  });

  it("names a helper by its label in the timeline, never its id, and never offers it as a recipient", async () => {
    useTabHelpersStore.setState({ helpers: [{ id: "h_aaaaaaaaaaaaaaaa", token: "0123456789abcdef", scope: "p1", parentTab: "tab-a", cli: "codex", label: "Tests helper", task: "t", requestedAt: 1, state: "live" }] });
    traffic = [
      msg({ id: "m_1", kind: "tab", fromTab: "tab-a", toTab: "h_aaaaaaaaaaaaaaaa", text: "write the tests", sentAtMs: 1_000 }),
      msg({ id: "m_2", kind: "tab", fromTab: "h_aaaaaaaaaaaaaaaa", toTab: "tab-a", text: "done", sentAtMs: 2_000 }),
    ];
    const { container } = render(<ProjectBoard scope="p1" projectName="P1" />);
    await flush();
    const rows = rowsText(container);
    expect(rows[0]).toContain("Writer → Tests helper");
    expect(rows[1]).toContain("Tests helper → Writer");
    expect(container.textContent).not.toContain("h_aaaaaaaaaaaaaaaa");
    const options = [...container.querySelectorAll(".cockpit-board-composer select option")].map((o) => o.textContent);
    expect(options.join("|")).not.toContain("Tests helper");
    useTabHelpersStore.setState({ helpers: [] });
  });

  it("renders agent text literally, never as markup or a link", async () => {
    const { container } = render(<ProjectBoard scope="p1" projectName="P1" />);
    await flush();
    expect(screen.getByText(MARKUP)).toBeTruthy();
    expect(container.querySelector("b, a")).toBeNull();
  });

  it("posts to all tabs and queues only the host's notice for each target", async () => {
    render(<ProjectBoard scope="p1" projectName="P1" />);
    await flush();
    const select = screen.getByRole("combobox") as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(["All tabs", "Writer", "Reviewer"]);
    const text = "gates are running <b>x</b>";
    fireEvent.change(screen.getByRole("textbox", { name: "Message to post" }), { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    await flush();
    expect(invoke).toHaveBeenCalledWith("tabs_mcp_post", { scope: "p1", toTabId: null, text });
    expect(queuePromptForTab).toHaveBeenCalledTimes(2);
    expect(queuePromptForTab).toHaveBeenCalledWith("p1", "sched-a", NOTICE);
    expect(queuePromptForTab).toHaveBeenCalledWith("p1", "sched-b", NOTICE);
    for (const call of vi.mocked(queuePromptForTab).mock.calls) expect(call[2]).not.toContain("gates");
    expect((screen.getByRole("textbox", { name: "Message to post" }) as HTMLTextAreaElement).value).toBe("");
  });

  it("posts to one tab by its saved tab id", async () => {
    render(<ProjectBoard scope="p1" projectName="P1" />);
    await flush();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "tab-b" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Message to post" }), { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    await flush();
    expect(invoke).toHaveBeenCalledWith("tabs_mcp_post", { scope: "p1", toTabId: "tab-b", text: "hello" });
  });

  it("does not post an empty message, and says a refusal in words", async () => {
    render(<ProjectBoard scope="p1" projectName="P1" />);
    await flush();
    const post = screen.getByRole("button", { name: "Post" }) as HTMLButtonElement;
    expect(post.disabled).toBe(true);
    mockBackend({ tabs_mcp_post: () => Promise.reject("not_found") });
    fireEvent.change(screen.getByRole("textbox", { name: "Message to post" }), { target: { value: "hi" } });
    fireEvent.click(post);
    await flush();
    expect(screen.getByText("This tab is no longer open.")).toBeTruthy();
    expect(queuePromptForTab).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox", { name: "Message to post" }) as HTMLTextAreaElement).value).toBe("hi");
  });

  it("reads nothing while the pane is hidden, and catches up on show", async () => {
    const { rerender } = render(
      <PaneVisibleContext.Provider value={false}>
        <ProjectBoard scope="p1" projectName="P1" />
      </PaneVisibleContext.Provider>,
    );
    await flush();
    for (const cmd of ["tabs_mcp_traffic", "tabs_mcp_board", "tabs_mcp_changed"]) {
      expect(invoke).not.toHaveBeenCalledWith(cmd, expect.anything());
    }
    rerender(
      <PaneVisibleContext.Provider value={true}>
        <ProjectBoard scope="p1" projectName="P1" />
      </PaneVisibleContext.Provider>,
    );
    await flush();
    for (const cmd of ["tabs_mcp_traffic", "tabs_mcp_board", "tabs_mcp_changed"]) {
      expect(invoke).toHaveBeenCalledWith(cmd, expect.anything());
    }
  });

  it("offers Clear, and nothing else, when the mailbox cannot be read", async () => {
    board = { ...board, available: false, claims: [] };
    render(<ProjectBoard scope="p1" projectName="P1" />);
    await flush();
    expect(screen.getByText("This project's messages cannot be read right now.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Post" })).toBeNull();
    expect(within(document.body).getByRole("button", { name: "Clear" })).toBeTruthy();
  });
});
