import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emit: vi.fn(() => Promise.resolve()) }));
const openFileEntry = vi.fn();
vi.mock("../../lib/files/openFileEntry", () => ({ openFileEntry: (...args: unknown[]) => openFileEntry(...args) }));

import { TerminalReaderView } from "../../components/terminal/TerminalReaderView";
import { TerminalPromptStrip } from "../../components/terminal/TerminalPromptStrip";
import { useAgentReaderStore } from "../../stores/agents/agentReader";
import { useAgentClearUndoStore } from "../../stores/agents/agentClearUndo";
import { useReaderChatsStore } from "../../lib/agents/agentChats";
import { useDiffNotesStore } from "../../stores/agents/diffNotes";
import { useTabsStore, type TabEntry } from "../../stores/tabs";

const tab: TabEntry = { key: "agent-1", label: "Claude", cmd: "claude", cwd: "/p", kind: "agent", sessionId: "launch-1", launchedAt: 1000 };
const changes = {
  available: true,
  version: "c1",
  truncated: false,
  changes: [
    { path: "/p/src/a.rs", kind: "edit", diff: "@@ -9,2 +9,3 @@\n keep\n-old line\n+new line\n+more\n", added: 2, removed: 1, at: "2026-10-02T10:00:00Z" },
    { path: "/p/docs/b.md", kind: "add", diff: "@@ -0,0 +1,1 @@\n+# B\n", added: 1, removed: 0, at: "2026-10-02T10:01:00Z" },
    { path: "/p/src/a.rs", kind: "edit", diff: "@@ -1,1 +1,1 @@\n-x\n+y\n", added: 1, removed: 1, at: "2026-10-02T10:02:00Z" },
  ],
};

function reader(host: HTMLElement, changesOpen = false, onShowChat?: () => void) {
  return render(
    <TerminalReaderView host={host} ptyId="p:agent-1" scope="p" tabKey="agent-1" cwd="/p" visible focused changesOpen={changesOpen} onShowChat={onShowChat} />,
  );
}

describe("the Reader's Changes panel", () => {
  let host: HTMLElement;
  beforeEach(() => {
    localStorage.clear();
    invoke.mockReset();
    openFileEntry.mockReset();
    invoke.mockImplementation((command: string) => {
      if (command === "agent_tab_changes") return Promise.resolve(changes);
      if (command === "agent_tab_transcript") return Promise.resolve({ available: true, version: "v1", truncated: false, entries: [] });
      return Promise.resolve([]);
    });
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [tab] } }));
    useAgentReaderStore.setState({ byAgent: {} });
    useAgentClearUndoStore.setState({ cleared: {}, marks: {} });
    useReaderChatsStore.setState({ byPty: {} });
    host = document.createElement("div");
    document.body.appendChild(host);
  });
  afterEach(() => host.remove());

  it("stays closed and reads nothing until it is switched on", async () => {
    reader(host);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("agent_tab_transcript", expect.anything()));
    expect(host.querySelector(".terminal-changes")).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith("agent_tab_changes", expect.anything());
  });

  it("opens a full-width Diffs tab, newest first, with split and unified views", async () => {
    reader(host, true);
    const panel = await waitFor(() => {
      const found = host.querySelector<HTMLElement>(".terminal-changes");
      expect(found?.querySelectorAll(".terminal-changes-card").length).toBe(3);
      return found!;
    });
    expect(invoke).toHaveBeenCalledWith("agent_tab_changes", expect.objectContaining({
      agent: "claude", projectId: "p", sessionId: "launch-1", tabDir: "/p", subagent: null, limit: null,
    }));
    // Chat stays mounted with its draft, while Diffs owns the pane: the panel
    // sits inside the Reader, which hides its chat by class.
    const chat = host.querySelector<HTMLElement>(".terminal-reader");
    expect(chat?.hidden).toBe(false);
    expect(chat?.classList.contains("panel-open")).toBe(true);
    expect(chat?.contains(panel)).toBe(true);
    expect(panel.classList.contains("terminal-changes-tab")).toBe(true);
    expect(panel.querySelector('[role="separator"]')).toBeNull();
    const cards = [...panel.querySelectorAll<HTMLElement>(".terminal-changes-card")];
    // Newest first, paths shown relative to the tab's folder.
    expect(cards.map((card) => card.querySelector(".terminal-changes-path")?.textContent)).toEqual(["src/a.rs", "docs/b.md", "src/a.rs"]);
    expect(cards[1].querySelector(".terminal-changes-kind")?.textContent).toBe("Created");
    // The newest existing change is open; arrivals stay folded.
    expect(panel.querySelectorAll(".terminal-changes-diff").length).toBe(1);
    expect(panel.querySelectorAll(".terminal-changes-split-row").length).toBeGreaterThan(0);
    expect(panel.querySelectorAll(".terminal-changes-new").length).toBe(0);
    fireEvent.click(within(panel).getByRole("button", { name: /^Split view/ }));
    fireEvent.click(within(panel).getByRole("option", { name: "Unified view" }));
    fireEvent.click(within(cards[2]).getByRole("button", { expanded: false }));
    // The diff, with the old/new line numbers its hunk names.
    const rows = [...cards[2].querySelectorAll<HTMLElement>(".diff-line")];
    expect(rows.map((row) => row.querySelector(".diff-text")?.textContent)).toEqual(["@@ -9,2 +9,3 @@", " keep", "-old line", "+new line", "+more"]);
    expect(rows[3].querySelectorAll(".diff-gutter")[1].textContent).toBe("10");
    expect(panel.textContent).toContain("2 files · 3 changes");
  });

  it("narrows to one file, opened, folds a diff, and opens the file", async () => {
    reader(host, true);
    const files = await screen.findByRole("listbox", { name: "Changed files" });
    // The created file's card mounted folded (only the newest opens): picking
    // the file opens it, not an empty head.
    expect(host.querySelectorAll(".terminal-changes-diff").length).toBe(1);
    fireEvent.click(within(files).getByTitle("/p/docs/b.md"));
    const panel = host.querySelector<HTMLElement>(".terminal-changes")!;
    expect(panel.querySelectorAll(".terminal-changes-card").length).toBe(1);
    const card = panel.querySelector<HTMLElement>(".terminal-changes-card")!;
    expect(card.querySelector(".terminal-changes-diff")?.textContent).toContain("# B");
    fireEvent.click(within(card).getByRole("button", { expanded: true }));
    expect(card.querySelector(".terminal-changes-diff")).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Open the file" }));
    expect(openFileEntry).toHaveBeenCalledWith(expect.objectContaining({
      entry: expect.objectContaining({ path: "/p/docs/b.md", name: "b.md", extension: ".md" }),
      projectDir: "/p",
      scope: "p",
    }));
    fireEvent.click(within(files).getByText("All files"));
    expect(panel.querySelectorAll(".terminal-changes-card").length).toBe(3);
  });

  it("groups the files as Chat and Data do, a group folding from its heading", async () => {
    reader(host, true);
    const files = await screen.findByRole("listbox", { name: "Changed files" });
    const rows = (group: string) => within(within(files).getByRole("group", { name: group })).queryAllByRole("option").map((row) => row.getAttribute("title"));
    expect(rows("Created")).toEqual(["/p/docs/b.md"]);
    expect(rows("Changed")).toEqual(["/p/src/a.rs"]);
    expect(within(files).getByTitle("/p/src/a.rs").textContent).toBe("a.rs2+3 −2");
    fireEvent.click(within(files).getByRole("button", { name: /^Created/ }));
    expect(rows("Created")).toEqual([]);
    expect(rows("Changed")).toEqual(["/p/src/a.rs"]);
    // A folded group only hides its rows, never its changes.
    expect(host.querySelectorAll(".terminal-changes-card").length).toBe(3);
  });

  it("marks a change that arrives while it is shown as new, folded, until it is unfolded", async () => {
    let current = changes;
    invoke.mockImplementation((command: string) => {
      if (command === "agent_tab_changes") return Promise.resolve(current);
      if (command === "agent_tab_transcript") return Promise.resolve({ available: true, version: "v1", truncated: false, entries: [] });
      return Promise.resolve([]);
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      reader(host, true);
      await waitFor(() => expect(host.querySelectorAll(".terminal-changes-card").length).toBe(3));
      current = {
        ...changes,
        version: "c2",
        changes: [...changes.changes, { path: "/p/src/c.ts", kind: "edit", diff: "@@ -1,1 +1,1 @@\n-a\n+b\n", added: 1, removed: 1, at: "2026-10-02T10:03:00Z" }],
      };
      await vi.advanceTimersByTimeAsync(2100);
      const newest = await waitFor(() => {
        const cards = host.querySelectorAll<HTMLElement>(".terminal-changes-card");
        expect(cards.length).toBe(4);
        return cards[0];
      });
      expect(newest.classList.contains("fresh")).toBe(true);
      expect(newest.querySelector(".terminal-changes-new")?.textContent).toBe("New");
      expect(newest.querySelector(".terminal-changes-diff")).toBeNull();
      expect(host.querySelectorAll(".terminal-changes-card.fresh").length).toBe(1);
      fireEvent.click(within(newest).getByRole("button", { expanded: false }));
      expect(newest.classList.contains("fresh")).toBe(false);
      expect(newest.querySelector(".terminal-changes-diff")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says so when the conversation changed nothing yet, and closes from its own button", async () => {
    invoke.mockImplementation((command: string) => Promise.resolve(command === "agent_tab_changes"
      ? { available: true, version: "c0", truncated: false, changes: [] }
      : { available: true, version: "v1", truncated: false, entries: [] }));
    const onShowChat = vi.fn();
    reader(host, true, onShowChat);
    await screen.findByText("No file changes in this conversation yet.");
    fireEvent.click(screen.getByRole("button", { name: "Hide the diffs" }));
    expect(onShowChat).toHaveBeenCalledTimes(1);
  });

  it("keeps an earlier chat on Esc in the Diffs panel", async () => {
    const chats = [
      { id: "c-now", title: "the work at hand", updated: Date.now(), current: true },
      { id: "c-1", title: "fix the parser", updated: Date.now() - 86_400_000, current: false },
    ];
    useReaderChatsStore.getState().browse("p:agent-1", chats[1], chats);
    reader(host, true);
    const panel = await waitFor(() => {
      const found = host.querySelector<HTMLElement>(".terminal-changes");
      expect(found?.querySelectorAll(".terminal-changes-card").length).toBe(3);
      return found!;
    });
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(useReaderChatsStore.getState().byPty["p:agent-1"]?.chat.id).toBe("c-1");
    // Over the chat, Esc still goes back.
    fireEvent.keyDown(host.querySelector<HTMLElement>(".terminal-reader")!, { key: "Escape" });
    expect(useReaderChatsStore.getState().byPty["p:agent-1"]).toBeUndefined();
  });

  it("closes a dialog the Diffs panel opened on Esc, keeping an earlier chat", async () => {
    const chats = [
      { id: "c-now", title: "the work at hand", updated: Date.now(), current: true },
      { id: "c-1", title: "fix the parser", updated: Date.now() - 86_400_000, current: false },
    ];
    useReaderChatsStore.getState().browse("p:agent-1", chats[1], chats);
    const note = (id: string) => ({ id, path: "src/a.rs", side: "new" as const, from: 1, to: 1, quote: ["+y"], text: `note ${id}`, at: 1, card: "k", hunk: 0, lines: [0] });
    useDiffNotesStore.setState({ byTab: { "p:agent-1": [note("n1"), note("n2")] } });
    try {
      reader(host, true);
      const clear = await waitFor(() => {
        const found = [...host.querySelectorAll<HTMLButtonElement>(".terminal-changes-notes button")].find((b) => b.textContent === "Clear");
        expect(found).toBeDefined();
        return found!;
      });
      fireEvent.click(clear);
      const dialog = await screen.findByRole("dialog");
      // Portaled out of the panel's DOM, but React bubbles its keys through
      // the panel into the Reader: the dialog's Esc, not the chat's Back.
      fireEvent.keyDown(dialog, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(useReaderChatsStore.getState().byPty["p:agent-1"]?.chat.id).toBe("c-1");
      expect(useDiffNotesStore.getState().byTab["p:agent-1"]).toHaveLength(2);
    } finally {
      useDiffNotesStore.setState({ byTab: {} });
    }
  });

  it("is switched from the prompt strip, chat shown or not", () => {
    const onToggle = vi.fn();
    const strip = (readerOpen: boolean) => (
      <TerminalPromptStrip
        ptyId="p:agent-1"
        scope="p"
        tabKey="agent-1"
        background="#000"
        foreground="#fff"
        onReturnFocus={() => {}}
        reader={{ open: readerOpen, onToggle: () => {}, changes: { open: false, onToggle } }}
      />
    );
    const { rerender } = render(strip(false));
    fireEvent.click(screen.getByRole("button", { name: /Diffs/ }));
    expect(onToggle).toHaveBeenCalledTimes(1);
    rerender(strip(true));
    fireEvent.click(screen.getByRole("button", { name: /Diffs/ }));
    expect(onToggle).toHaveBeenCalledTimes(2);
  });
});
