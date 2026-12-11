import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emit: vi.fn(() => Promise.resolve()) }));
const submitCommand = vi.fn((..._args: unknown[]) => Promise.resolve("p:agent-1"));
vi.mock("../../lib/agents/scheduledAgentInput", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/agents/scheduledAgentInput")>()),
  submitScheduledAgentCommand: (...args: unknown[]) => submitCommand(...args),
}));

import { TerminalReaderChats, chatWhen } from "../../components/terminal/TerminalReaderChats";
import { TerminalReaderView } from "../../components/terminal/TerminalReaderView";
import { chatPosition, chatsOffered, stepChat, useReaderChatsStore, withResumeRow, type StoredChat } from "../../lib/agents/agentChats";
import { idShaped, matchChats, resumeCommandOf } from "../../../shared/resumeCommand";
import { useAgentReaderStore } from "../../stores/agents/agentReader";
import { useActivityStore } from "../../stores/activity";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore, type TabEntry } from "../../stores/tabs";

const DAY = 86_400_000;
const tab: TabEntry = {
  key: "agent-1", label: "Claude", cmd: "claude", cwd: "/p", kind: "agent",
  sessionId: "launch-1", launchedAt: 1000, scheduleTargetId: "st-1",
};
const now = Date.now();
const rows: StoredChat[] = [
  { id: "c-now", title: "the work at hand", updated: now, current: true },
  { id: "c-1", title: "fix the parser", last: "and add a test", updated: now - 3 * DAY, current: false },
  { id: "c-2", title: "write the docs", updated: now - 5 * DAY, current: false },
];
const transcript = {
  available: true,
  version: "v1",
  truncated: false,
  entries: [
    { kind: "prompt", text: "fix the parser", at: "2026-09-30T08:00:00Z" },
    { kind: "answer", text: "Done.", at: "2026-09-30T08:01:00Z" },
  ],
};

function answer(command: string, args?: Record<string, unknown>): unknown {
  if (command === "agent_tab_chats") {
    return args?.offset === 0
      ? { supported: true, chats: rows, next: 12 }
      : { supported: true, chats: [{ id: "c-3", title: "an old idea", updated: now - 40 * DAY, current: false }] };
  }
  if (command === "agent_tab_resume_chat") return { kind: "type", command: `/resume ${String(args?.chat)}` };
  if (command === "agent_tab_transcript") return transcript;
  return [];
}

describe("the Resume menu", () => {
  beforeEach(() => {
    localStorage.clear();
    invoke.mockReset();
    submitCommand.mockClear();
    invoke.mockImplementation((command: string, args?: Record<string, unknown>) => Promise.resolve(answer(command, args)));
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [tab] } }));
    useAgentReaderStore.setState({ byAgent: {} });
    useReaderChatsStore.setState({ byPty: {} });
    useActivityStore.setState((state) => ({ ...state, busyByTab: {} }));
  });

  /** The strip's Resume ▾ button (each row has a Resume of its own). */
  const toggle = () => document.querySelector<HTMLButtonElement>(".reader-chats > button")!;

  function menu() {
    return render(<TerminalReaderChats ptyId="p:agent-1" scope="p" tab={tab} cwd="/p" onReturnFocus={() => {}} />);
  }

  it("lists the folder's earlier chats, newest first, the tab's own marked", async () => {
    menu();
    fireEvent.click(toggle());
    await screen.findByText("fix the parser");
    expect(invoke).toHaveBeenCalledWith("agent_tab_chats", {
      agent: "claude", projectId: "p", tabDir: "/p", sessionId: "launch-1", offset: 0,
    });
    const options = screen.getAllByRole("option");
    expect(options.map((option) => option.querySelector(".reader-chats-row-title")?.textContent))
      .toEqual(["the work at hand", "fix the parser", "write the docs"]);
    expect(options[0].textContent).toContain("This chat");
    expect(options[1].textContent).toContain("and add a test");
    // The tab's own chat is not one to resume.
    expect(options[0].querySelector(".reader-chats-resume")).toBeNull();
  });

  it("narrows the rows with the filter and reads older chats a page at a time", async () => {
    menu();
    fireEvent.click(toggle());
    await screen.findByText("fix the parser");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "DOCS" } });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Show older chats" }));
    await screen.findByText("an old idea");
    expect(invoke).toHaveBeenCalledWith("agent_tab_chats", expect.objectContaining({ offset: 12 }));
    expect(screen.getAllByRole("option")).toHaveLength(4);
    expect(screen.queryByRole("button", { name: "Show older chats" })).toBeNull();
  });

  it("opens a chat in the chat view, and the tab's own goes back to it", async () => {
    menu();
    fireEvent.click(toggle());
    fireEvent.click(await screen.findByText("fix the parser"));
    expect(useReaderChatsStore.getState().byPty["p:agent-1"]?.chat.id).toBe("c-1");
    expect(useAgentReaderStore.getState().byAgent.claude).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(toggle());
    fireEvent.click(await screen.findByText("the work at hand"));
    expect(useReaderChatsStore.getState().byPty["p:agent-1"]).toBeUndefined();
  });

  it("walks the rows with the keys; Ctrl+Enter resumes the one chosen", async () => {
    menu();
    fireEvent.click(toggle());
    await screen.findByText("fix the parser");
    const filter = screen.getByRole("searchbox");
    fireEvent.keyDown(filter, { key: "ArrowDown" });
    fireEvent.keyDown(filter, { key: "ArrowDown" });
    expect(screen.getAllByRole("option")[2].getAttribute("aria-selected")).toBe("true");
    await act(async () => { fireEvent.keyDown(filter, { key: "Enter", ctrlKey: true }); });
    expect(invoke).toHaveBeenCalledWith("agent_tab_resume_chat", expect.objectContaining({ chat: "c-2", sessionId: "launch-1" }));
    await waitFor(() => expect(submitCommand).toHaveBeenCalledWith("st-1", "/resume c-2"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("relaunches an OpenCode tab onto the chat its record now names", async () => {
    const opencode: TabEntry = { ...tab, cmd: "opencode", label: "OpenCode" };
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [opencode] } }));
    invoke.mockImplementation((command: string, args?: Record<string, unknown>) =>
      Promise.resolve(command === "agent_tab_resume_chat" ? { kind: "relaunch" } : answer(command, args)));
    render(<TerminalReaderChats ptyId="p:agent-1" scope="p" tab={opencode} cwd="/p" onReturnFocus={() => {}} />);
    fireEvent.click(toggle());
    await screen.findByText("fix the parser");
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Resume" })[0]); });
    expect(invoke).toHaveBeenCalledWith("agent_tab_resume_chat", expect.objectContaining({ agent: "opencode", chat: "c-1" }));
    await waitFor(() => expect(useTabsStore.getState().tabsByScope.p?.[0]?.relaunchSeq).toBe(1));
    // The spawn turns the resume flag into `--session <id>` from the record.
    expect(useTabsStore.getState().tabsByScope.p?.[0]?.args).toEqual(["--continue"]);
    expect(submitCommand).not.toHaveBeenCalled();
  });

  it("resumes nothing while the agent works", async () => {
    useActivityStore.setState((state) => ({ ...state, busyByTab: { "p:agent-1": true } }));
    menu();
    fireEvent.click(toggle());
    await screen.findByText("fix the parser");
    const resume = screen.getAllByRole("button", { name: "Resume" })[0] as HTMLButtonElement;
    expect(resume.disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter", ctrlKey: true });
    expect(invoke).not.toHaveBeenCalledWith("agent_tab_resume_chat", expect.anything());
  });

  it("says why a chat could not be resumed", async () => {
    invoke.mockImplementation((command: string, args?: Record<string, unknown>) =>
      Promise.resolve(command === "agent_tab_resume_chat" ? null : answer(command, args)));
    menu();
    fireEvent.click(toggle());
    await screen.findByText("fix the parser");
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Resume" })[0]); });
    await waitFor(() => expect(useProjectsStore.getState().switchToast).toBe("That chat is no longer stored, so it cannot be resumed."));
    expect(submitCommand).not.toHaveBeenCalled();
  });
});

describe("an earlier chat in the Reader", () => {
  let host: HTMLElement;
  beforeEach(() => {
    localStorage.clear();
    invoke.mockReset();
    submitCommand.mockClear();
    invoke.mockImplementation((command: string, args?: Record<string, unknown>) => Promise.resolve(answer(command, args)));
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [tab] } }));
    useReaderChatsStore.setState({ byPty: {} });
    host = document.createElement("div");
    document.body.appendChild(host);
  });
  afterEach(() => host.remove());

  it("is read in place of the session's, read-only, and goes back on Esc", async () => {
    useReaderChatsStore.getState().browse("p:agent-1", rows[1], rows);
    render(<TerminalReaderView host={host} ptyId="p:agent-1" scope="p" tabKey="agent-1" cwd="/p" visible focused />);
    await screen.findByText("Done.");
    expect(invoke).toHaveBeenCalledWith("agent_tab_transcript", expect.objectContaining({ chat: "c-1", sessionId: "launch-1" }));
    const bar = screen.getByRole("navigation", { name: "Earlier chat" });
    expect(bar.textContent).toContain("fix the parser");
    expect(bar.textContent).toContain("1 of 2");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Resume this chat" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("region"), { key: "Escape" });
    expect(useReaderChatsStore.getState().byPty["p:agent-1"]).toBeUndefined();
    await waitFor(() => expect(invoke).toHaveBeenLastCalledWith("agent_tab_transcript", expect.objectContaining({ chat: null })));
    expect(screen.getByRole("textbox")).toBeTruthy();
  });

  it("steps to the chat beside it and resumes it from the footer", async () => {
    useReaderChatsStore.getState().browse("p:agent-1", rows[1], rows);
    render(<TerminalReaderView host={host} ptyId="p:agent-1" scope="p" tabKey="agent-1" cwd="/p" visible focused />);
    await screen.findByText("Done.");
    fireEvent.click(screen.getByRole("button", { name: "Older chat" }));
    expect(useReaderChatsStore.getState().byPty["p:agent-1"]?.chat.id).toBe("c-2");
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("agent_tab_transcript", expect.objectContaining({ chat: "c-2" })));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Resume this chat" })); });
    await waitFor(() => expect(submitCommand).toHaveBeenCalledWith("st-1", "/resume c-2"));
    await waitFor(() => expect(useReaderChatsStore.getState().byPty["p:agent-1"]).toBeUndefined());
  });
});

describe("the Chat composer's /resume", () => {
  let host: HTMLElement;
  beforeEach(() => {
    localStorage.clear();
    invoke.mockReset();
    submitCommand.mockClear();
    invoke.mockImplementation((command: string, args?: Record<string, unknown>) => Promise.resolve(answer(command, args)));
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [tab] } }));
    useReaderChatsStore.setState({ byPty: {}, resumedByPty: {}, menuHosts: {}, menuAsks: {} });
    useActivityStore.setState((state) => ({ ...state, busyByTab: {} }));
    host = document.createElement("div");
    document.body.appendChild(host);
  });
  afterEach(() => host.remove());

  /** The Reader's composer, with the strip's Resume menu beside it when `strip`. */
  async function chat(strip = true, of: TabEntry = tab): Promise<HTMLTextAreaElement> {
    render(<>
      {strip && <TerminalReaderChats ptyId="p:agent-1" scope="p" tab={of} cwd="/p" onReturnFocus={() => {}} />}
      <TerminalReaderView host={host} ptyId="p:agent-1" scope="p" tabKey="agent-1" cwd="/p" visible focused />
    </>);
    await screen.findByText("Done.");
    return screen.getByRole("textbox") as HTMLTextAreaElement;
  }
  const send = async (box: HTMLTextAreaElement, text: string) => {
    fireEvent.change(box, { target: { value: text } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
  };

  it("opens the Resume menu on a bare /resume and sends nothing", async () => {
    const box = await chat();
    await send(box, "/resume");
    expect(await screen.findByRole("dialog", { name: "Earlier chats" })).toBeTruthy();
    expect(submitCommand).not.toHaveBeenCalled();
    expect(box.value).toBe("");
  });

  it("resumes the one chat the words name, and the chat reads afresh", async () => {
    const box = await chat(false);
    const reads = () => invoke.mock.calls.filter(([command]) => command === "agent_tab_transcript").length;
    const before = reads();
    await send(box, "/resume parser");
    expect(invoke).toHaveBeenCalledWith("agent_tab_resume_chat", expect.objectContaining({ chat: "c-1" }));
    await waitFor(() => expect(submitCommand).toHaveBeenCalledWith("st-1", "/resume c-1"));
    expect(useReaderChatsStore.getState().resumedByPty["p:agent-1"]).toBe(1);
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    expect(box.value).toBe("");
  });

  it("opens the menu filtered when several chats match", async () => {
    const box = await chat();
    await send(box, "/resume the");
    const filter = await screen.findByRole("searchbox");
    expect((filter as HTMLInputElement).value).toBe("the");
    expect(invoke).not.toHaveBeenCalledWith("agent_tab_resume_chat", expect.anything());
  });

  it("says so under the box for no match, the tab's own chat, or a working agent", async () => {
    const box = await chat(false);
    await send(box, "/resume nothing like it");
    expect(await screen.findByText("No earlier chat of this folder matches “nothing like it”. Nothing was sent.")).toBeTruthy();
    expect(box.value).toBe("/resume nothing like it");
    await send(box, "/resume at hand");
    expect(await screen.findByText("That is the chat this tab is in already.")).toBeTruthy();
    useActivityStore.setState((state) => ({ ...state, busyByTab: { "p:agent-1": true } }));
    await send(box, "/resume docs");
    expect(await screen.findByText("The agent is working — stop its turn first to resume another chat")).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith("agent_tab_resume_chat", expect.anything());
    expect(submitCommand).not.toHaveBeenCalled();
  });

  it("offers /resume in the / menu for a CLI whose catalog has none", async () => {
    const opencode: TabEntry = { ...tab, cmd: "opencode", label: "OpenCode" };
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [opencode] } }));
    const box = await chat(false, opencode);
    fireEvent.change(box, { target: { value: "/res" } });
    expect(screen.getByText("/resume")).toBeTruthy();
    expect(screen.getByText("Pick an earlier chat of this folder")).toBeTruthy();
  });
});

describe("the resume command", () => {
  it("is each CLI's resume, bare or with words", () => {
    expect(resumeCommandOf("claude", " /resume ")).toBe("");
    expect(resumeCommandOf("claude", "/RESUME  fix   parser")).toBe("fix parser");
    expect(resumeCommandOf("opencode", "/sessions")).toBe("");
    expect(resumeCommandOf("claude", "/sessions")).toBeNull();
    expect(resumeCommandOf("claude", "/resumed")).toBeNull();
    expect(resumeCommandOf("gemini", "/resume")).toBeNull();
    expect(resumeCommandOf("codex", "/resume a\nb")).toBeNull();
    expect(resumeCommandOf("codex", "please /resume")).toBeNull();
  });

  it("names a chat by id, by an id's start, or by the words of its prompts", () => {
    const chats = [
      { id: "0193aa11-2222-7333-8444-555566667777", title: "fix the parser", last: "and the tests" },
      { id: "0193aa11-9999-7333-8444-555566667777", title: "write the docs" },
    ];
    expect(matchChats(chats, "0193AA11-2222-7333-8444-555566667777")).toEqual([chats[0]]);
    expect(matchChats(chats, "0193aa11-99")).toEqual([chats[1]]);
    // A short start is no id: read as words.
    expect(matchChats(chats, "0193aa11")).toEqual([]);
    expect(matchChats(chats, "TESTS parser")).toEqual([chats[0]]);
    expect(matchChats(chats, "the")).toHaveLength(2);
    expect(matchChats(chats, "  ")).toEqual([]);
    expect(idShaped("0193aa11-2222-7333-8444-555566667777")).toBe(true);
    expect(idShaped("ses_abc123")).toBe(true);
    expect(idShaped("fix the parser")).toBe(false);
  });

  it("puts the Resume menu's row in the / menu", () => {
    const row = (line: string, description = "theirs") => ({ line, description, used: false, args: false });
    expect(withResumeRow([row("/resume"), row("/review")], "/re", "ours")).toEqual([
      { line: "/resume", description: "ours", used: false, args: true },
      row("/review"),
    ]);
    expect(withResumeRow([], "/res", "ours")).toEqual([{ line: "/resume", description: "ours", used: false, args: true }]);
    expect(withResumeRow([], "/sum", "ours")).toHaveLength(1);
    expect(withResumeRow([], "/resume", "ours")).toEqual([]);
    expect(withResumeRow([], "/resume x", "ours")).toEqual([]);
    expect(withResumeRow([], "/mo", "ours")).toEqual([]);
    const full = Array.from({ length: 8 }, (_, index) => row(`/r${index}`));
    expect(withResumeRow(full, "/r", "ours").map((suggestion) => suggestion.line).slice(-2)).toEqual(["/r6", "/resume"]);
  });
});

describe("the chats model", () => {
  it("steps past the tab's own chat and counts only the others", () => {
    const browsed = { chat: rows[1], list: rows };
    expect(stepChat(browsed, 1)?.id).toBe("c-2");
    expect(stepChat(browsed, -1)).toBeUndefined();
    expect(chatPosition(browsed)).toEqual({ index: 0, count: 2 });
  });

  it("is offered for Claude, Codex, OpenCode and Antigravity tabs with a launch id only", () => {
    expect(chatsOffered("p", tab)).toBe(true);
    expect(chatsOffered("p", { ...tab, cmd: "codex" })).toBe(true);
    expect(chatsOffered("p", { ...tab, cmd: "opencode" })).toBe(true);
    expect(chatsOffered("p", { ...tab, cmd: "agy" })).toBe(true);
    expect(chatsOffered("p", { ...tab, cmd: "gemini" })).toBe(false);
    expect(chatsOffered("p", { ...tab, kind: "local_agent", cmd: "ollama" })).toBe(false);
    expect(chatsOffered("p", { ...tab, sessionId: undefined })).toBe(false);
    expect(chatsOffered("p", { ...tab, kind: "shell" })).toBe(false);
  });

  it("says when a chat was written the way the chat's day chips do", () => {
    const today = new Date(2026, 9, 20, 15, 30);
    expect(chatWhen(new Date(2026, 9, 20, 9, 5).getTime(), true, "Yesterday", today)).toBe("09:05");
    expect(chatWhen(new Date(2026, 9, 19, 9, 5).getTime(), true, "Yesterday", today)).toBe("Yesterday 09:05");
    expect(chatWhen(new Date(2026, 8, 2).getTime(), true, "Yesterday", today)).not.toContain("2026");
    expect(chatWhen(new Date(2025, 8, 2).getTime(), true, "Yesterday", today)).toContain("2025");
  });
});
