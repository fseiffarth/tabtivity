import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emit: vi.fn(() => Promise.resolve()) }));
const sendSteeringPrompt = vi.fn();
const clearAgentTab = vi.fn();
vi.mock("../../lib/shortcuts/steeringAgent", () => ({
  sendSteeringPrompt: (...args: unknown[]) => sendSteeringPrompt(...args),
  clearAgentTab: (...args: unknown[]) => clearAgentTab(...args),
}));
const submitCommand = vi.fn((..._args: unknown[]) => Promise.resolve("p:agent-1"));
vi.mock("../../lib/agents/scheduledAgentInput", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/agents/scheduledAgentInput")>()),
  submitScheduledAgentCommand: (...args: unknown[]) => submitCommand(...args),
}));
const written: string[] = [];
/** Lets a fake pane answer what is typed into it. */
const onWritten = new Set<(text: string) => void>();
vi.mock("../../lib/terminal/terminalInput", async () => (await import("../helpers/terminalInputMock")).withAppInput({
  writePtyInput: (_id: string, bytes: Uint8Array) => {
    const text = new TextDecoder().decode(bytes);
    written.push(text);
    for (const hear of onWritten) hear(text);
    return Promise.resolve();
  },
}));

import { TerminalReaderView } from "../../components/terminal/TerminalReaderView";
import { TerminalPromptStrip } from "../../components/terminal/TerminalPromptStrip";
import { changesOffered, composerHistory, mergeTranscript, readerOffered, readerRequest, rememberReader, rememberedReader, shortPath } from "../../lib/agents/agentReader";
import { worktreeOfPath } from "../../lib/agents/agentWorktrees";
import { useAgentReaderStore, useReaderOpen } from "../../stores/agents/agentReader";
import { useAgentClearUndoStore } from "../../stores/agents/agentClearUndo";
import { useKeyboardSteeringStore } from "../../stores/keyboardSteering";
import { useActivityStore } from "../../stores/activity";
import { openReaderComposer } from "../../lib/agents/readerSteering";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { registerTerminal, unregisterTerminal } from "../../lib/terminal/terminalRegistry";
import { clearSentPrompts, noteSentPrompt } from "../../lib/agents/sentPrompts";
import { setReaderDraft } from "../../lib/agents/readerDrafts";
import type { Terminal } from "@xterm/xterm";
import { NAMES, envName, storageKey } from "../../lib/brand";

/** A Chat send hands over the words it gives back if they never land (`submitLanding`). */
const SENT_WITH_LOST = expect.objectContaining({ onLost: expect.any(Function) });

/** A pane's xterm as far as the Reader reads it: its active buffer, and the
 * write event it reads on — a splice into `rows` is this fake's write, as a
 * real write changes the buffer and then fires `onWriteParsed`. */
function fakeTerminal(rows: string[], paintedEcho?: string): Terminal {
  const listeners = new Set<() => void>();
  const splice = rows.splice.bind(rows);
  rows.splice = ((...args: [number, number, ...string[]]) => {
    const out = splice(...args);
    for (const cb of [...listeners]) cb();
    return out;
  }) as typeof rows.splice;
  return {
    buffer: { active: { get length() { return rows.length; }, getLine: (row: number) => {
      const text = rows[row];
      if (text === undefined) return undefined;
      const line = { translateToString: () => text };
      if (!paintedEcho || !text.startsWith(paintedEcho)) return line;
      const off = () => 0;
      return { ...line, getCell: (column: number) => ({
        getChars: () => text[column], getWidth: () => 1, isBgDefault: () => false,
        isBgPalette: () => true, getBgColor: () => 4, isFgDefault: () => true,
        isInvisible: off, isInverse: off, isBold: off, isItalic: off, isDim: off, isUnderline: off, isStrikethrough: off,
      }) };
    } } },
    onWriteParsed: (cb: () => void) => {
      listeners.add(cb);
      return { dispose() { listeners.delete(cb); } };
    },
  } as unknown as Terminal;
}

const tab: TabEntry = { key: "agent-1", label: "Claude", cmd: "claude", cwd: "/p", kind: "agent", sessionId: "launch-1", launchedAt: 1000 };
const transcript = {
  available: true,
  version: "v1",
  truncated: true,
  entries: [
    { kind: "prompt", text: "fix the parser", at: "2026-09-30T08:00:00Z" },
    { kind: "answer", text: "Done — **two** changes.", at: "2026-09-30T08:01:00Z" },
    { kind: "prompt", text: "/model opus", at: "2026-09-30T08:02:00Z" },
  ],
};

function reader(host: HTMLElement, cwd = "/p") {
  return render(
    <TerminalReaderView host={host} ptyId="p:agent-1" scope="p" tabKey="agent-1" cwd={cwd} visible focused />,
  );
}

// A sent prompt is kept outside the Reader until one lets it go.
beforeEach(() => clearSentPrompts());

describe("the agent pane's Reader", () => {
  let host: HTMLElement;
  beforeEach(() => {
    localStorage.clear();
    invoke.mockReset();
    sendSteeringPrompt.mockReset();
    invoke.mockImplementation((command: string) =>
      Promise.resolve(command === "agent_tab_transcript" ? transcript : []));
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [tab] } }));
    useAgentReaderStore.setState({ byAgent: {} });
    useAgentClearUndoStore.setState({ cleared: {}, marks: {} });
    setReaderDraft("p", "agent-1", "");
    host = document.createElement("div");
    document.body.appendChild(host);
  });
  afterEach(() => host.remove());

  it("draws the stored conversation: prompts, formatted answers, commands as rules", async () => {
    reader(host);
    await screen.findByText("fix the parser");
    expect(host.querySelector(".terminal-reader-turn.user")?.textContent).toContain("fix the parser");
    expect(host.querySelector(".terminal-reader-turn.agent strong")?.textContent).toBe("two");
    expect(host.querySelector(".terminal-reader-command-text")?.textContent).toBe("Model: opus");
    expect(screen.getByRole("button", { name: "Show earlier turns" })).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith("agent_tab_transcript", expect.objectContaining({
      agent: "claude", projectId: "p", sessionId: "launch-1", tabDir: "/p", since: 1000, version: null,
    }));
    // A long session that never spawned a subagent has no "Subagents (0)".
    expect(screen.queryByRole("navigation", { name: "Subagents in this conversation" })).toBeNull();
  });

  it("says under an answer who wrote it and copies it as written", async () => {
    reader(host);
    await screen.findByText("fix the parser");
    const byline = host.querySelector<HTMLElement>(".terminal-reader-byline")!;
    expect(byline.querySelector("strong")?.textContent).toBe("Claude");
    expect(byline.querySelector(".terminal-reader-time")?.textContent).toMatch(/\d/);
    fireEvent.click(within(byline).getByRole("button", { name: "Copy answer" }));
    expect(await within(byline).findByRole("button", { name: "Copied" })).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ text: "Done — **two** changes." }));
  });

  it("recovers the completed reply when Claude cannot save it and drops the copy once recorded", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const echo = "❯ what is a probe?";
    const reply = "A probe uses a frozen backbone.";
    const left = [echo, "", "● Bash(check-results)", "  ⎿ command output", "", `● ${reply}`, "", "✻ Baked for 7s · done 10:25 AM", ""];
    const divider = "─".repeat(96);
    const warning = "  ⚠ Transcript writes are failing (disk quota exceeded — EDQUOT) · recent messages may not be saved for resume";
    const withDiff = left.map((line) => `${line.padEnd(56)}│ diff pane`);
    const rows = [...withDiff, divider, "❯ ", divider, "  ⏵⏵ auto mode on (shift+tab to cycle)"];
    const term = fakeTerminal(rows, echo);
    const prompt = { kind: "prompt", text: "what is a probe?" };
    let current = { ...transcript, entries: [...transcript.entries, prompt] };
    invoke.mockImplementation((command: string) => Promise.resolve(command === "agent_tab_transcript" ? current : []));
    registerTerminal("p:agent-1", term);
    try {
      reader(host);
      await screen.findByText(prompt.text);
      expect(screen.queryByText(reply)).toBeNull();
      await act(async () => {
        rows.splice(rows.length - 1, 0, warning);
        await vi.advanceTimersByTimeAsync(200);
      });
      await screen.findByText(reply);
      expect(screen.getByText("Recovered from Terminal")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Go to terminal" })).toBeTruthy();
      expect(screen.queryByText("command output")).toBeNull();
      expect(screen.queryByText(/Baked for/)).toBeNull();
      expect(screen.queryByText(/diff pane/)).toBeNull();

      current = { ...current, version: "v2", entries: [...current.entries, { kind: "answer", text: reply }] };
      await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
      expect(screen.queryByText("Recovered from Terminal")).toBeNull();
      expect(screen.getAllByText(reply)).toHaveLength(1);
    } finally {
      unregisterTerminal("p:agent-1", term);
      vi.useRealTimers();
    }
  });

  it("shows the final model and effort as readable settings without command syntax", async () => {
    invoke.mockImplementation((command: string) => Promise.resolve(command === "agent_tab_transcript" ? {
      ...transcript,
      entries: [
        { kind: "prompt", text: "/model", setting: "Fable 5.2", at: "2026-09-30T08:00:00Z" },
        { kind: "prompt", text: "/model", setting: "Opus 5.5", at: "2026-09-30T08:01:00Z" },
        { kind: "prompt", text: "/model", setting: "Fable 5.2", at: "2026-09-30T08:02:00Z" },
        { kind: "prompt", text: "/effort high", setting: "high", at: "2026-09-30T08:03:00Z" },
      ],
    } : []));
    reader(host);
    await screen.findByText("Model: Fable 5.2 · Effort: high");
    const rows = host.querySelectorAll(".terminal-reader-command");
    expect(rows).toHaveLength(1);
    expect(rows[0].getAttribute("data-prompt")).toBe("/effort high");
  });

  it("separates lasting settings from each individual action", async () => {
    invoke.mockImplementation((command: string) => Promise.resolve(command === "agent_tab_transcript" ? {
      ...transcript,
      entries: [
        { kind: "prompt", text: "/model", setting: "Fable 5.2", at: "2026-09-30T08:00:00Z" },
        { kind: "prompt", text: "/compact", at: "2026-09-30T08:01:00Z" },
        { kind: "prompt", text: "/compact", at: "2026-09-30T08:02:00Z" },
        { kind: "prompt", text: "/effort high", at: "2026-09-30T08:03:00Z" },
      ],
    } : []));
    reader(host);
    await screen.findAllByText("compact");
    const rows = host.querySelectorAll(".terminal-reader-command");
    expect(rows).toHaveLength(4);
    expect(rows[0].classList.contains("session-setting")).toBe(true);
    expect(rows[0].querySelector(".terminal-reader-command-kind")?.textContent).toBe("Session");
    expect(rows[1].classList.contains("single-action")).toBe(true);
    expect(rows[1].querySelector(".terminal-reader-command-kind")?.textContent).toBe("Once");
    expect(rows[1].querySelector(".terminal-reader-time")).not.toBeNull();
    expect(rows[2].classList.contains("single-action")).toBe(true);
    expect(rows[3].classList.contains("session-setting")).toBe(true);
  });

  it("keeps an unrecognized terminal screen folded and removes it once input returns", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rows = ["• Ran a build", "  + 224 lines (ctrl+t to expand)"];
    const term = fakeTerminal(rows);
    registerTerminal("p:agent-1", term);
    try {
      reader(host);
      await screen.findByText("fix the parser");
      await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
      const disclosure = host.querySelector<HTMLDetailsElement>(".terminal-reader-stray-output");
      expect(disclosure).not.toBeNull();
      expect(disclosure!.open).toBe(false);
      expect(disclosure!.querySelector("summary")?.textContent).toBe("Terminal output");
      expect(disclosure!.querySelector("pre")?.textContent).toContain("224 lines");
      expect(screen.getByRole("button", { name: "Go to terminal" })).toBeTruthy();
      fireEvent.click(disclosure!.querySelector("summary")!);
      expect(disclosure!.open).toBe(true);
      await act(async () => {
        rows.splice(0, rows.length, "• Done.", "", "› ", "? for shortcuts");
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(host.querySelector(".terminal-reader-stray-output")).toBeNull();
      expect(screen.queryByRole("button", { name: "Go to terminal" })).toBeNull();
    } finally {
      unregisterTerminal("p:agent-1", term);
      vi.useRealTimers();
    }
  });

  it("draws a turn the user cut off as an Interrupted rule, not an answer", async () => {
    invoke.mockImplementation((command: string) =>
      Promise.resolve(command === "agent_tab_transcript"
        ? { ...transcript, entries: [transcript.entries[0], { kind: "interrupted", text: "[Request interrupted by user]", at: "2026-09-30T08:00:30Z" }] }
        : []));
    reader(host);
    await screen.findByText("fix the parser");
    const rule = host.querySelector(".terminal-reader-command.interrupted");
    expect(rule?.getAttribute("role")).toBe("separator");
    expect(rule?.textContent).toContain("■ Interrupted");
    expect(host.querySelector(".terminal-reader-turn.agent")).toBeNull();
    expect(host.textContent).not.toContain("[Request interrupted");
  });

  it("offers a jump to the latest messages while reading older ones", async () => {
    reader(host);
    await screen.findByText("fix the parser");
    const list = host.querySelector<HTMLElement>(".terminal-reader-list")!;
    Object.defineProperties(list, { clientHeight: { value: 400 }, scrollHeight: { value: 1000 } });
    const jump = () => screen.queryByRole("button", { name: /^Jump to latest/ });

    list.scrollTop = 600;
    fireEvent.scroll(list);
    expect(jump()).toBeNull();

    list.scrollTop = 100;
    fireEvent.scroll(list);
    const button = screen.getByRole("button", { name: /^Jump to latest/ });
    button.focus();
    fireEvent.click(button);
    expect(list.scrollTop).toBe(1000);
    expect(jump()).toBeNull();
    expect(document.activeElement).toBe(list);
  });

  it("pins the prompt a long turn left behind Show earlier turns", async () => {
    invoke.mockImplementation((command: string) =>
      Promise.resolve(command === "agent_tab_transcript"
        ? { ...transcript, entries: transcript.entries.slice(1, 2), cutPrompt: { kind: "prompt", text: "plan the release", at: "2026-09-30T07:59:00Z" } }
        : []));
    reader(host);
    const earlier = await screen.findByRole("button", { name: "Show earlier turns" });
    expect(earlier.dataset.prompt).toBe("plan the release");
    expect(earlier.dataset.promptTime).toBeTruthy();
    // Scrolled past the button: the turn on screen reads against its prompt.
    const list = host.querySelector<HTMLElement>(".terminal-reader-list")!;
    const box = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    list.getBoundingClientRect = () => box(100, 400);
    earlier.getBoundingClientRect = () => box(20, 30);
    fireEvent.scroll(list);
    expect(host.querySelector(".terminal-reader-pinned-prompt-text")?.textContent).toBe("plan the release");
  });

  it("lists the finished subagents of turns not read in under the done pill", async () => {
    const agentsBefore = ["Map it", "Test it"].map((text, index) => ({ kind: "agent", text, subagent: `00000000000000f${index}`, finished: true }));
    invoke.mockImplementation((command: string) =>
      Promise.resolve(command === "agent_tab_transcript" ? { ...transcript, truncated: true, agentsBefore } : []));
    reader(host);
    const done = await screen.findByRole("button", { name: /2 done/ });
    fireEvent.click(done);
    const list = within(document.getElementById(done.getAttribute("aria-controls")!)!);
    expect(list.getByRole("button", { name: /Map it/ })).toBeTruthy();
    expect(list.getByRole("button", { name: /Test it/ })).toBeTruthy();
  });

  it("keeps a pill for a subagent still at work that only turns not read in sent off", async () => {
    invoke.mockImplementation((command: string) =>
      Promise.resolve(command === "agent_tab_transcript"
        ? { ...transcript, truncated: true, agentsBefore: [{ kind: "agent", text: "Long review", role: "Explore", subagent: "00000000000000e5", running: true, background: true }] }
        : []));
    reader(host);
    const dock = await waitFor(() => {
      const found = host.querySelector<HTMLElement>(".terminal-reader-agent-dock-slot");
      expect(found?.textContent).toContain("Long review");
      return found!;
    });
    expect(within(dock).queryByRole("button", { name: /done/ })).toBeNull();
    // The dock only: the chat has no turn of it.
    expect([...host.querySelectorAll(".terminal-reader-turn")].some((turn) => turn.textContent?.includes("Long review"))).toBe(false);
  });

  it("sends a prompt through the prompt box's path and shows it as sending", async () => {
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, scheduleTargetId: "st-1" }] } }));
    sendSteeringPrompt.mockImplementation((_tab: TabEntry, text: string) => { noteSentPrompt("st-1", text); return Promise.resolve(); });
    reader(host);
    await screen.findByText("fix the parser");
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "and add a test" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    expect(sendSteeringPrompt).toHaveBeenCalledWith(expect.objectContaining({ key: "agent-1" }), "and add a test", SENT_WITH_LOST);
    expect(host.querySelector(".terminal-reader-turn.pending")?.textContent).toContain("and add a test");
    expect((box as HTMLTextAreaElement).value).toBe("");
  });

  it("shows a prompt steering's box sent at once, and keeps it while the agent works", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rows = ["> fix it", "", "✻ Thinking… (9s · ↓ 1.2k tokens · esc to interrupt)", "> ", "  ? for shortcuts"];
    const term = fakeTerminal(rows);
    // A working agent repaints its busy row every second; the Reader reads on
    // those writes (no clock), and that is what keeps the sent prompt waiting.
    const repaint = setInterval(() => rows.splice(2, 1, rows[2]), 1000);
    try {
      useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, scheduleTargetId: "st-1" }] } }));
      registerTerminal("p:agent-1", term);
      reader(host);
      await screen.findByText("fix the parser");
      act(() => noteSentPrompt("st-1", "queued while busy"));
      expect(host.querySelector(".terminal-reader-turn.pending")?.textContent).toContain("queued while busy");
      noteSentPrompt("st-2", "another tab's prompt");
      await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
      expect(host.querySelector(".terminal-reader-turn.pending")?.textContent).toContain("queued while busy");
      expect(host.textContent).not.toContain("another tab's prompt");
    } finally {
      clearInterval(repaint);
      unregisterTerminal("p:agent-1", term);
      vi.useRealTimers();
    }
  });

  it("still shows a queued prompt after the pane went to its terminal and back", async () => {
    const rows = ["> fix it", "", "✻ Thinking… (9s · ↓ 1.2k tokens · esc to interrupt)", "> ", "  ? for shortcuts"];
    const term = fakeTerminal(rows);
    try {
      useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, scheduleTargetId: "st-1" }] } }));
      registerTerminal("p:agent-1", term);
      const first = reader(host);
      await screen.findByText("fix the parser");
      act(() => noteSentPrompt("st-1", "queued before the switch"));
      first.unmount();
      // Sent from steering's box while the terminal shows: no Reader mounted.
      noteSentPrompt("st-1", "queued while on the terminal");
      reader(host);
      await screen.findByText("fix the parser");
      const shown = [...host.querySelectorAll(".terminal-reader-turn.pending")].map((turn) => turn.textContent);
      expect(shown[0]).toContain("queued before the switch");
      expect(shown[1]).toContain("queued while on the terminal");
    } finally {
      unregisterTerminal("p:agent-1", term);
    }
  });

  it("says the turn is only in the terminal when the stored conversation never records a sent prompt", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, scheduleTargetId: "st-1" }] } }));
      reader(host);
      await screen.findByText("fix the parser");
      act(() => noteSentPrompt("st-1", "a turn the store never shows"));
      expect(host.querySelector(".terminal-reader-turn.pending")).toBeTruthy();
      expect(host.textContent).not.toContain("the chat can't find that turn");
      await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
      expect(host.querySelector(".terminal-reader-turn.pending")).toBeNull();
      expect(host.querySelector(".terminal-reader-stray")?.textContent).toContain("the chat can't find that turn");
      fireEvent.click(screen.getByRole("button", { name: "Go to terminal" }));
      expect(useAgentReaderStore.getState().byAgent.claude).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets no sent prompt go while its pane is hidden", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rows = ["> fix it", "", "✻ Thinking… (9s · ↓ 1.2k tokens · esc to interrupt)", "> ", "  ? for shortcuts"];
    const term = fakeTerminal(rows);
    try {
      useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, scheduleTargetId: "st-1" }] } }));
      registerTerminal("p:agent-1", term);
      const view = reader(host);
      await screen.findByText("fix the parser");
      act(() => noteSentPrompt("st-1", "queued behind a long turn"));
      view.rerender(<TerminalReaderView host={host} ptyId="p:agent-1" scope="p" tabKey="agent-1" cwd="/p" visible={false} focused={false} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
      view.rerender(<TerminalReaderView host={host} ptyId="p:agent-1" scope="p" tabKey="agent-1" cwd="/p" visible focused />);
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(host.querySelector(".terminal-reader-turn.pending")?.textContent).toContain("queued behind a long turn");
    } finally {
      unregisterTerminal("p:agent-1", term);
      vi.useRealTimers();
    }
  });

  it("takes a queued prompt back out of Claude's queue on ↑ and drops its bubble", async () => {
    const rule = "─".repeat(40);
    const queue: string[] = [];
    let box = "";
    const rows = ["> fix it", "", "✻ Thinking… (9s · ↓ 1.2k tokens · esc to interrupt)", rule, "❯ ", rule, "  ? for shortcuts"];
    const term = fakeTerminal(rows);
    const draw = () => {
      const lines = box ? box.split("\n") : [queue.length ? "Press up to edit queued messages" : ""];
      rows.splice(4, rows.length - 6, ...lines.map((line, index) => `${index ? "  " : "❯\u00a0"}${line}`));
    };
    // Claude 2.1.303 as probed (2.1.310 draws the ❯'s space as a no-break one): ↑ moves the queue into the box, Ctrl+U
    // deletes back to the line's start, or the break before it.
    const hear = (text: string) => {
      if (text === "\u001b[A" && !box) box = queue.splice(0).join("\n");
      else if (text === "\u0015") {
        const start = box.lastIndexOf("\n") + 1;
        box = start === box.length && start > 0 ? box.slice(0, -1) : box.slice(0, start);
      } else return;
      draw();
    };
    onWritten.add(hear);
    try {
      useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, scheduleTargetId: "st-1" }] } }));
      registerTerminal("p:agent-1", term);
      reader(host);
      await screen.findByText("fix the parser");
      act(() => {
        noteSentPrompt("st-1", "also rename it");
        queue.push("also rename it");
        draw();
      });
      expect(host.querySelector(".terminal-reader-turn.pending")?.textContent).toContain("also rename it");
      const composer = screen.getByRole("textbox") as HTMLTextAreaElement;
      await act(async () => { fireEvent.keyDown(composer, { key: "ArrowUp" }); });
      await waitFor(() => expect(composer.value).toBe("also rename it"));
      expect(host.querySelector(".terminal-reader-turn.pending")).toBeNull();
      expect(queue).toEqual([]);
      expect(box).toBe("");
    } finally {
      onWritten.delete(hear);
      unregisterTerminal("p:agent-1", term);
    }
  });

  it.each(["Send now", "Cancel and edit"])("%s reaches Codex's queue above the last 40 rows", async (action) => {
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, cmd: "codex", label: "Codex", scheduleTargetId: "st-1" }] } }));
    const queue = ["queued follow-up"];
    let box = "";
    const rows: string[] = [];
    const draw = () => rows.splice(0, rows.length,
      "• Working (5s • esc to interrupt)", "",
      ...(queue.length ? ["• Queued follow-up inputs", "  ↳ queued follow-up", "    shift+← edit last queued message"] : []),
      ...Array<string>(50).fill(""),
      `› ${box || "Ask Codex to do anything"}`, "", "  GPT default · ~/work", "  ? for shortcuts",
    );
    draw();
    const term = fakeTerminal(rows);
    Object.defineProperty(term, "rows", { get: () => rows.length });
    const hear = (key: string) => {
      if (key === "\u001b[1;2D") box = queue.pop() ?? "";
      else if (key === "\u0015") box = "";
      else if (key === "\u001b") box = queue.splice(0).join("\n");
      else if (key === "\r") box = "";
      draw();
    };
    registerTerminal("p:agent-1", term);
    onWritten.add(hear);
    try {
      reader(host);
      await waitFor(() => expect(host.querySelector(".terminal-reader-working")).not.toBeNull());
      act(() => noteSentPrompt("st-1", "queued follow-up"));
      await act(async () => fireEvent.click(within(host).getByRole("button", { name: action })));
      await waitFor(() => expect(queue).toEqual([]));
      if (action === "Send now") {
        // Typed into the running turn: an Esc would kill its command.
        await waitFor(() => expect(written).toContain("\r"));
        expect(written).toContain("queued follow-up");
        expect(written).not.toContain("\u001b");
      }
      else await waitFor(() => expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("queued follow-up"));
      expect(box).toBe("");
    } finally {
      onWritten.delete(hear);
      unregisterTerminal("p:agent-1", term);
    }
  });

  it("never shows Codex's /permissions as queued mid-turn and says when the choice holds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rows = ["• Working (5s • esc to interrupt)", "", "› Ask Codex to do anything", "", "  GPT default · ~/work", "  ? for shortcuts"];
    const term = fakeTerminal(rows);
    const note = /applies a permission change from its next turn/;
    try {
      useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, cmd: "codex", label: "Codex", scheduleTargetId: "st-1" }] } }));
      registerTerminal("p:agent-1", term);
      reader(host);
      await waitFor(() => expect(host.querySelector(".terminal-reader-working")).not.toBeNull());
      act(() => {
        noteSentPrompt("st-1", "/permissions");
        noteSentPrompt("st-1", "then run the tests");
      });
      // Only the prompt waits in Codex's queue.
      expect(host.querySelectorAll(".terminal-reader-turn.pending")).toHaveLength(2);
      expect(within(host).getAllByRole("button", { name: "Send now" })).toHaveLength(1);
      expect(within(host).getByText(note)).toBeTruthy();
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect([...host.querySelectorAll(".terminal-reader-turn.pending")].map((turn) => turn.getAttribute("data-prompt"))).toEqual(["then run the tests"]);
      expect(within(host).queryByText(/can't find that turn/)).toBeNull();
      expect(within(host).getByText(note)).toBeTruthy();
      rows.splice(0, 2);
      await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
      expect(within(host).queryByText(note)).toBeNull();
    } finally {
      unregisterTerminal("p:agent-1", term);
      vi.useRealTimers();
    }
  });

  it("starts a new conversation the way the Clear key does, not as a prompt", async () => {
    clearAgentTab.mockReset();
    clearAgentTab.mockResolvedValue(true);
    reader(host);
    await screen.findByText("fix the parser");
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "/clear" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    expect(clearAgentTab).toHaveBeenCalledWith("p", expect.objectContaining({ key: "agent-1" }));
    expect(sendSteeringPrompt).not.toHaveBeenCalled();
    expect((box as HTMLTextAreaElement).value).toBe("");
    // A prefix the CLI's popup completes to `/clear` is that clear too.
    clearAgentTab.mockClear();
    fireEvent.change(box, { target: { value: "/clea" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    expect(clearAgentTab).toHaveBeenCalledTimes(1);
    expect(sendSteeringPrompt).not.toHaveBeenCalled();
    // Refused (Codex mid-turn, a pane not ready): the text stays, with why.
    clearAgentTab.mockResolvedValue(false);
    fireEvent.change(box, { target: { value: "/new" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    expect(screen.getByRole("alert").textContent).toMatch(/Not sent/);
    expect((box as HTMLTextAreaElement).value).toBe("/new");
  });

  it("lets a sent command prefix go once the command it completed to is recorded", async () => {
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, scheduleTargetId: "st-1" }] } }));
    sendSteeringPrompt.mockImplementation((_tab: TabEntry, text: string) => { noteSentPrompt("st-1", text); return Promise.resolve(); });
    reader(host);
    await screen.findByText("fix the parser");
    // `/com` continues `/compact` and `/context`: it goes as typed.
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "/com" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    expect(sendSteeringPrompt).toHaveBeenCalledWith(expect.anything(), "/com", SENT_WITH_LOST);
    expect(host.querySelector(".terminal-reader-turn.pending")?.textContent).toContain("/com");
    const compacted = {
      ...transcript,
      version: "v2",
      entries: [...transcript.entries, { kind: "prompt", text: "/compact", at: new Date(Date.now() + 1000).toISOString() }],
    };
    invoke.mockImplementation((command: string) =>
      Promise.resolve(command === "agent_tab_transcript" ? compacted : []));
    await waitFor(() => expect(host.querySelector(".terminal-reader-turn.pending")).toBeNull(), { timeout: 5000 });
  });

  it("lets a long prompt go once its record arrives cut at the bound", async () => {
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, scheduleTargetId: "st-1" }] } }));
    reader(host);
    await screen.findByText("fix the parser");
    const long = `${"a long prompt ".repeat(500)}and its end`;
    act(() => noteSentPrompt("st-1", long));
    expect(host.querySelector(".terminal-reader-turn.pending")).not.toBeNull();
    const recorded = {
      ...transcript,
      version: "v2",
      entries: [...transcript.entries, { kind: "prompt", text: long.slice(0, 6000).trim(), cut: true, at: new Date(Date.now() + 1000).toISOString() }],
    };
    invoke.mockImplementation((command: string) =>
      Promise.resolve(command === "agent_tab_transcript" ? recorded : []));
    await waitFor(() => expect(host.querySelector(".terminal-reader-turn.pending")).toBeNull(), { timeout: 5000 });
  });

  it("lets two prompts queued behind a turn go once Claude records both", async () => {
    const rows = ["> fix it", "", "✻ Thinking… (9s · ↓ 1.2k tokens · esc to interrupt)", "> ", "  ? for shortcuts"];
    const term = fakeTerminal(rows);
    try {
      useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, scheduleTargetId: "st-1" }] } }));
      registerTerminal("p:agent-1", term);
      reader(host);
      await screen.findByText("fix the parser");
      act(() => noteSentPrompt("st-1", "first queued prompt alpha"));
      act(() => noteSentPrompt("st-1", "second queued prompt beta"));
      expect(host.querySelectorAll(".terminal-reader-turn.pending")).toHaveLength(2);
      // 2.1.310 records them as two `user` messages once the turn ends.
      const at = new Date(Date.now() + 1000).toISOString();
      const recorded = {
        ...transcript,
        version: "v2",
        entries: [...transcript.entries, { kind: "prompt", text: "first queued prompt alpha", at }, { kind: "prompt", text: "second queued prompt beta", at }],
      };
      invoke.mockImplementation((command: string) =>
        Promise.resolve(command === "agent_tab_transcript" ? recorded : []));
      act(() => { rows.splice(2, 1, "✻ Crunched for 18s · done 12:11"); });
      await waitFor(() => expect(host.querySelector(".terminal-reader-turn.pending")).toBeNull(), { timeout: 5000 });
    } finally {
      unregisterTerminal("p:agent-1", term);
    }
  });

  it("keeps the text and says why when the prompt did not go in", async () => {
    sendSteeringPrompt.mockRejectedValue(new Error("agent terminal is not ready"));
    reader(host);
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "hello" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    expect(screen.getByRole("alert").textContent).toMatch(/Not sent/);
    expect((box as HTMLTextAreaElement).value).toBe("hello");
  });

  it("keeps an unsent draft per tab when the Reader goes away and comes back", async () => {
    const first = reader(host);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "not sent yet" } });
    first.unmount();
    const other = render(
      <TerminalReaderView host={host} ptyId="p:agent-2" scope="p" tabKey="agent-2" cwd="/p" visible focused />,
    );
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
    other.unmount();
    reader(host);
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(box.value).toBe("not sent yet");
    sendSteeringPrompt.mockResolvedValue(undefined);
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    expect(box.value).toBe("");
  });

  it("types Esc into the session on Esc, staying in the chat with the draft kept", async () => {
    written.length = 0;
    reader(host);
    await screen.findByText("fix the parser");
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "half typed" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Escape" }); });
    expect(written).toEqual(["\u001b"]);
    expect(screen.getByRole("textbox")).toBe(box);
    expect(box.value).toBe("half typed");
  });

  it("walks the session's prompts with ↑ and ↓, as the CLI's box, and gives the draft back", async () => {
    reader(host);
    await screen.findByText("fix the parser");
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "half typed" } });
    box.setSelectionRange(0, 0);
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(box.value).toBe("/model opus");
    box.setSelectionRange(0, 0);
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(box.value).toBe("fix the parser");
    box.setSelectionRange(0, 0);
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(box.value).toBe("fix the parser");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(box.value).toBe("/model opus");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(box.value).toBe("half typed");
  });

  it("leaves ↑ to the text while the caret is below the first line", async () => {
    reader(host);
    await screen.findByText("fix the parser");
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "one\ntwo" } });
    box.setSelectionRange(6, 6);
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(box.value).toBe("one\ntwo");
  });

  it("hides the composer while steering holds the keyboard, and takes it back after", async () => {
    act(() => useKeyboardSteeringStore.getState().enter());
    try {
      reader(host);
      await screen.findByText("fix the parser");
      expect(screen.queryByRole("textbox")).toBeNull();
      act(() => useKeyboardSteeringStore.getState().handOff("prompt"));
      expect(screen.queryByRole("textbox")).toBeNull();
      act(() => useKeyboardSteeringStore.getState().exit());
      expect(document.activeElement).toBe(screen.getByRole("textbox"));
    } finally {
      act(() => useKeyboardSteeringStore.getState().exit());
    }
  });

  it("shows the composer for steering's Prompt key, and hides it again on Esc", async () => {
    act(() => useKeyboardSteeringStore.getState().enter("scroll"));
    try {
      reader(host);
      await screen.findByText("fix the parser");
      expect(screen.queryByRole("textbox")).toBeNull();
      let opened = false;
      act(() => {
        opened = openReaderComposer("p:agent-1", "scroll");
        if (opened) useKeyboardSteeringStore.getState().handOff("prompt");
      });
      expect(opened).toBe(true);
      const box = screen.getByRole("textbox");
      written.length = 0;
      expect(document.activeElement).toBe(box);
      fireEvent.keyDown(box, { key: "Escape" });
      expect(screen.queryByRole("textbox")).toBeNull();
      const steering = useKeyboardSteeringStore.getState();
      expect(steering.active).toBe(true);
      expect(steering.level).toBe("scroll");
      // Nothing went to the agent's own Esc.
      expect(written).not.toContain("\x1b");
    } finally {
      act(() => useKeyboardSteeringStore.getState().exit());
    }
  });

  it("opens the field docked under Diffs for steering's Prompt key, and gives the keys back on Esc", async () => {
    invoke.mockImplementation((command: string) => Promise.resolve(command === "agent_tab_transcript" ? transcript
      : command === "agent_tab_changes" ? { available: true, version: "c0", truncated: false, changes: [] } : []));
    act(() => useKeyboardSteeringStore.getState().enter("scroll"));
    try {
      render(<TerminalReaderView host={host} ptyId="p:agent-1" scope="p" tabKey="agent-1" cwd="/p" visible focused={false} changesOpen />);
      await screen.findByText("No file changes in this conversation yet.");
      expect(screen.queryByRole("textbox")).toBeNull();
      let opened = false;
      act(() => {
        opened = openReaderComposer("p:agent-1", "scroll");
        if (opened) useKeyboardSteeringStore.getState().handOff("prompt");
      });
      expect(opened).toBe(true);
      const box = screen.getByRole("textbox");
      expect(document.activeElement).toBe(box);
      const root = host.querySelector(".terminal-reader")!;
      expect(root.classList.contains("dock-open")).toBe(true);
      expect(root.querySelector(".terminal-changes")).not.toBeNull();
      fireEvent.keyDown(box, { key: "Escape" });
      expect(screen.queryByRole("textbox")).toBeNull();
      const steering = useKeyboardSteeringStore.getState();
      expect(steering.active).toBe(true);
      expect(steering.level).toBe("scroll");
    } finally {
      act(() => useKeyboardSteeringStore.getState().exit());
    }
  });

  it("answers steering's Prompt key while a new chat's CLI is starting, keeping the text until it is up", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // No input box yet: the CLI is still starting.
    const rows = ["", "Starting…"];
    const term = fakeTerminal(rows);
    registerTerminal("p:agent-1", term);
    act(() => useKeyboardSteeringStore.getState().enter("tabs"));
    try {
      sendSteeringPrompt.mockResolvedValue(undefined);
      reader(host);
      await screen.findByText("fix the parser");
      let opened = false;
      act(() => {
        opened = openReaderComposer("p:agent-1", "tabs");
        if (opened) useKeyboardSteeringStore.getState().handOff("prompt");
      });
      // The Chat's composer, not the prompt box over the window.
      expect(opened).toBe(true);
      const box = screen.getByRole("textbox") as HTMLTextAreaElement;
      expect(box.disabled).toBe(false);
      expect(document.activeElement).toBe(box);
      fireEvent.change(box, { target: { value: "first prompt" } });
      await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
      expect(sendSteeringPrompt).not.toHaveBeenCalled();
      expect(box.value).toBe("first prompt");
      expect(screen.getByRole("alert").textContent).toContain("the agent is still starting");
      // Up: nothing goes by itself; Enter sends it.
      await act(async () => {
        rows.splice(0, rows.length, "> ", "  ? for shortcuts");
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(sendSteeringPrompt).not.toHaveBeenCalled();
      await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
      expect(sendSteeringPrompt).toHaveBeenCalledWith(expect.objectContaining({ key: "agent-1" }), "first prompt", SENT_WITH_LOST);
      const steering = useKeyboardSteeringStore.getState();
      expect(steering.active).toBe(true);
      expect(steering.level).toBe("tabs");
    } finally {
      act(() => useKeyboardSteeringStore.getState().exit());
      unregisterTerminal("p:agent-1", term);
      vi.useRealTimers();
    }
  });

  it("can send after steering hands off a Codex prompt with a clipped terminal footer", async () => {
    useTabsStore.setState({ tabsByScope: { p: [{ ...tab, cmd: "codex", label: "Codex" }] } });
    const term = fakeTerminal(["• Done.", "", "", "", "", "  ← for agents · ? for"]);
    Object.assign(term.buffer.active, { baseY: 0, cursorX: 2, cursorY: 2 });
    registerTerminal("p:agent-1", term);
    try {
      sendSteeringPrompt.mockResolvedValue(undefined);
      reader(host);
      await screen.findByText("fix the parser");
      expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(true);
      act(() => {
        const steering = useKeyboardSteeringStore.getState();
        steering.enter();
        if (openReaderComposer("p:agent-1", "tabs")) steering.handOff("prompt");
      });
      const box = screen.getByRole("textbox");
      fireEvent.change(box, { target: { value: "steered prompt" } });
      await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
      expect(sendSteeringPrompt).toHaveBeenCalledWith(expect.objectContaining({ cmd: "codex" }), "steered prompt", SENT_WITH_LOST);
    } finally {
      act(() => useKeyboardSteeringStore.getState().exit());
      unregisterTerminal("p:agent-1", term);
    }
  });

  it("empties the chat on a clear while the cleared session is still what is read", async () => {
    reader(host);
    await screen.findByText("fix the parser");
    act(() => useAgentClearUndoStore.getState().noteRoll("p:agent-1", "clear"));
    await waitFor(() => expect(host.textContent).not.toContain("fix the parser"));
    expect(useAgentClearUndoStore.getState().marks["p:agent-1"]).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show earlier turns" })).toBeNull();
    // Taken back: the whole conversation again.
    act(() => useAgentClearUndoStore.getState().noteRoll("p:agent-1", "resume"));
    await screen.findByText("fix the parser");
  });

  it("says why when there is no session to read", async () => {
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, sessionId: undefined }] } }));
    reader(host);
    await waitFor(() => expect(host.textContent).toMatch(/no session id yet/));
    expect(invoke).not.toHaveBeenCalledWith("agent_tab_transcript", expect.anything());
  });
});

describe("the Reader's subagents", () => {
  let host: HTMLElement;
  const session = {
    available: true,
    version: "s1",
    truncated: false,
    entries: [
      { kind: "prompt", text: "survey the repo", at: "2026-09-30T08:00:00Z" },
      { kind: "agent", text: "Find the parser", role: "Explore", subagent: "sa-1", at: "2026-09-30T08:00:10Z", finished: true },
      { kind: "agent", text: "Find the tests", role: "Explore", subagent: "sa-2", at: "2026-09-30T08:00:11Z" },
      { kind: "agent", text: "Not recorded yet", at: "2026-09-30T08:00:12Z" },
      { kind: "answer", text: "Both found.", at: "2026-09-30T08:02:00Z" },
    ],
  };
  const conversations: Record<string, unknown> = {
    "sa-1": { available: true, version: "a1", truncated: false, entries: [
      { kind: "prompt", text: "Find the parser" },
      { kind: "answer", text: "It lives in parse.ts." },
      { kind: "agent", text: "Read parse.ts", role: "general-purpose", subagent: "sa-1-1" },
    ] },
    "sa-2": { available: true, version: "a2", truncated: false, entries: [{ kind: "answer", text: "Tests sit beside the sources." }] },
    "sa-1-1": { available: false, reason: "no_transcript", entries: [], truncated: false },
  };
  beforeEach(() => {
    localStorage.clear();
    invoke.mockReset();
    sendSteeringPrompt.mockReset();
    invoke.mockImplementation((command: string, args?: { subagent?: string | null }) => {
      if (command !== "agent_tab_transcript") return Promise.resolve([]);
      return Promise.resolve(args?.subagent ? conversations[args.subagent] : session);
    });
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, scheduleTargetId: "st-1" }] } }));
    host = document.createElement("div");
    document.body.appendChild(host);
  });
  afterEach(() => {
    host.remove();
    if (term) unregisterTerminal("p:agent-1", term);
    term = undefined;
  });
  let term: Terminal | undefined;

  /** The dock pinned under the chat. */
  const dock = () => host.querySelector<HTMLElement>(".terminal-reader-agent-dock");
  /** Opens the dock's Subagents list from its done pill. */
  async function openDone() {
    const toggle = await screen.findByRole("button", { name: /\d+ done/ });
    expect(toggle.closest(".terminal-reader-agent-dock")).not.toBeNull();
    if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
    return document.getElementById(toggle.getAttribute("aria-controls")!)!;
  }
  /** Opens the subagent named `task` from the dock's list. */
  async function openListed(task: string) {
    fireEvent.click(within(await openDone()).getByText(task).closest("button")!);
  }

  it("shows the session's subagents in its chat with their state, and a ✓ on the finished one", async () => {
    reader(host);
    await screen.findByText("Both found.");
    const cards = [...host.querySelectorAll<HTMLElement>(".terminal-reader-subagent")];
    expect(cards.map((card) => card.querySelector(".terminal-reader-subagent-task")?.textContent)).toEqual([
      "Find the parser", "Find the tests", "Not recorded yet",
    ]);
    // Done and when it started; when it started; not openable yet.
    expect(cards.map((card) => card.querySelector(".terminal-reader-subagent-state")?.textContent)).toEqual([
      expect.stringMatching(/^done · \d/), expect.stringMatching(/^\d/), "starting…",
    ]);
    expect(cards.map((card) => card.classList.contains("finished"))).toEqual([true, false, false]);
    expect(cards.map((card) => !!card.querySelector(".terminal-reader-subagent-tile .tab-status-mark.done"))).toEqual([true, false, false]);
    // None at work: the dock holds only the done pill.
    expect(dock()?.querySelectorAll(".terminal-reader-agent-pill")).toHaveLength(1);
    expect(dock()?.querySelector(".terminal-reader-agent-pill.done")?.textContent).toContain("3 done");
  });

  it("opens the subagent Claude's terminal is viewing, and stays on the session otherwise", async () => {
    const rule = "─".repeat(40);
    const rows = [
      `${"─".repeat(30)} Find the tests ─`,
      "❯ Message @Explore…",
      rule,
      "  ◯ main",
      "  ◯ Explore  Find the parser     3s · ↓ 1k tokens",
      "  ● Explore  Reading the test folder     3s · ↓ 1k tokens",
    ];
    term = fakeTerminal(rows);
    registerTerminal("p:agent-1", term);
    const view = reader(host);
    await screen.findByText("Tests sit beside the sources.");
    expect(invoke).toHaveBeenCalledWith("agent_tab_transcript", expect.objectContaining({ subagent: "sa-2" }));
    view.unmount();
    // Back on the session in the terminal: the chat shows the session.
    rows.splice(0, rows.length, rule, "❯ ", rule, "  ● main", "  ◯ Explore  Find the tests     3s · ↓ 1k tokens");
    reader(host);
    await screen.findByText("Both found.");
    expect(screen.queryByText("Tests sit beside the sources.")).toBeNull();
  });

  it("opens a subagent's own conversation and goes back up", async () => {
    reader(host);
    await openListed("Find the parser");
    await screen.findByText("It lives in parse.ts.");
    expect(invoke).toHaveBeenCalledWith("agent_tab_transcript", expect.objectContaining({ sessionId: "launch-1", subagent: "sa-1" }));
    const bar = screen.getByRole("navigation", { name: "Subagent" });
    expect(bar.textContent).toContain("Find the parser");
    expect(screen.queryByText("Both found.")).toBeNull();
    // The bar names the way up, its kind and its task; no ‹ n of m ›.
    expect(bar.querySelector(".terminal-reader-subagent-path")?.textContent).toBe("Main/Explore");
    expect(screen.queryByText("1 of 2")).toBeNull();
    fireEvent.click(within(bar).getByRole("button", { name: "Back to the main conversation" }));
    await screen.findByText("Both found.");
    expect(screen.queryByRole("navigation", { name: "Subagent" })).toBeNull();
  });

  it("goes back up from the dock's Main pill, which shows only while a subagent is open", async () => {
    reader(host);
    await screen.findByText("Both found.");
    expect(dock()?.querySelector(".terminal-reader-agent-pill.main")).toBeNull();
    await openListed("Find the parser");
    await screen.findByText("It lives in parse.ts.");
    const main = dock()!.querySelector<HTMLButtonElement>(".terminal-reader-agent-pill.main")!;
    expect(main.textContent).toContain("Main");
    expect(main.getAttribute("aria-label")).toBe("Back to the main conversation");
    // The open one keeps its pill, marked, though it has finished.
    const open = dock()!.querySelector<HTMLElement>(".terminal-reader-agent-pill.selected")!;
    expect(open.textContent).toContain("Find the parser");
    expect(open.getAttribute("aria-current")).toBe("true");
    expect(open.classList.contains("finished")).toBe(true);
    fireEvent.click(main);
    await screen.findByText("Both found.");
    expect(dock()?.querySelector(".terminal-reader-agent-pill.main")).toBeNull();
  });

  it("cannot open a subagent whose CLI has not said where it lives", async () => {
    reader(host);
    const list = await openDone();
    expect(within(list).getByText("Not recorded yet").closest("button")?.disabled).toBe(true);
    expect(host.querySelectorAll<HTMLButtonElement>(".terminal-reader-subagent")[2].disabled).toBe(true);
  });

  it("steps between siblings from the dock's list and opens nested subagents from cards; Esc goes up one level", async () => {
    reader(host);
    await openListed("Find the parser");
    await screen.findByText("It lives in parse.ts.");
    // With a subagent open the list holds its siblings.
    await openListed("Find the tests");
    await screen.findByText("Tests sit beside the sources.");
    expect(dock()!.querySelector(".terminal-reader-agent-pill.selected")?.textContent).toContain("Find the tests");
    await openListed("Find the parser");
    fireEvent.click((await screen.findByText("Read parse.ts")).closest("button")!);
    await waitFor(() => expect(host.textContent).toContain("This subagent’s conversation can’t be read"));
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    await screen.findByText("It lives in parse.ts.");
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    await screen.findByText("Both found.");
  });

  it("lists every subagent of the session from the done pill and opens one from the list", async () => {
    reader(host);
    const list = await openDone();
    expect(within(screen.getByRole("region", { name: "Finished (3)" })).getAllByRole("button")).toHaveLength(3);
    fireEvent.click(within(list).getByText("Find the tests").closest("button")!);
    await screen.findByText("Tests sit beside the sources.");
    // A click elsewhere closes it.
    fireEvent.pointerDown(document.body);
    expect(document.getElementById(list.id)).toBeNull();
  });

  it("goes back to the session when a prompt is sent from a subagent on another CLI", async () => {
    // A Claude tab writes to the subagent instead (`subagentInput`, MobileSubagentInput.test).
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, label: "Codex", cmd: "codex", scheduleTargetId: "st-1" }] } }));
    sendSteeringPrompt.mockImplementation((_tab: TabEntry, text: string) => { noteSentPrompt("st-1", text); return Promise.resolve(); });
    reader(host);
    await openListed("Find the parser");
    await screen.findByText("It lives in parse.ts.");
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "now fix it" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    expect(sendSteeringPrompt).toHaveBeenCalledWith(expect.objectContaining({ key: "agent-1" }), "now fix it", SENT_WITH_LOST);
    await screen.findByText("Both found.");
    expect(host.querySelector(".terminal-reader-turn.pending")?.textContent).toContain("now fix it");
  });

  it("names the open subagent's own model while it is still at work", async () => {
    const running = { ...session, version: "s2", entries: session.entries.map((entry) => (entry.subagent === "sa-1" ? { ...entry, running: true } : entry)) };
    const sub = { ...(conversations["sa-1"] as object), model: "claude-haiku-4-5-20251001", tokens: 12_345 };
    invoke.mockImplementation((command: string, args?: { subagent?: string | null }) => {
      if (command !== "agent_tab_transcript") return Promise.resolve([]);
      return Promise.resolve(args?.subagent === "sa-1" ? sub : args?.subagent ? conversations[args.subagent] : running);
    });
    term = fakeTerminal(["> survey", "", "✻ Thinking… (9s · esc to interrupt)", ">", "~/p (develop) · Opus 4.1 · 85% context left"]);
    registerTerminal("p:agent-1", term);
    reader(host);
    // The session's working row sits in the dock, the chat's sticky last row.
    const sessionRow = (await screen.findByText("Opus is working…")).closest(".terminal-reader-working")!;
    expect(sessionRow.closest(".terminal-reader-agent-dock")).not.toBeNull();
    expect(sessionRow.classList.contains("terminal-reader-agent-dock-working")).toBe(true);
    const slot = sessionRow.closest(".terminal-reader-agent-dock-slot")!;
    expect(slot).not.toBeNull();
    expect(slot.parentElement?.lastElementChild).toBe(slot);
    expect(slot.parentElement?.classList.contains("terminal-reader-turns")).toBe(true);
    // A pill for the one at work, with its dots; the two others fold into done.
    const pills = [...dock()!.querySelectorAll<HTMLButtonElement>(".terminal-reader-agent-pill:not(.done):not(.main)")];
    expect(pills.map((pill) => pill.querySelector(".terminal-reader-agent-pill-task")?.textContent)).toEqual(["Find the parser"]);
    expect(within(pills[0]).getByRole("img", { name: "Agent is working…" })).toBeTruthy();
    expect(dock()!.querySelector(".terminal-reader-agent-pill.done")?.textContent).toContain("2 done");
    // Its card in the chat wears the working dots too.
    expect(host.querySelector(".terminal-reader-subagent.running .terminal-reader-subagent-tile .terminal-reader-working-dots")).not.toBeNull();
    fireEvent.click(pills[0]);
    const row = (await screen.findByText("Haiku is working…")).closest(".terminal-reader-working")!;
    expect(row.closest(".terminal-reader-agent-dock")).not.toBeNull();
    expect(screen.queryByText("Opus is working…")).toBeNull();
    expect(dock()!.querySelector(".terminal-reader-agent-pill.selected")?.getAttribute("aria-current")).toBe("true");
    // Its own figures, as the phone's row shows them, and in its bar.
    expect(row.querySelector("small")?.textContent).toMatch(/12\.3k tokens/);
    const facts = screen.getByRole("navigation", { name: "Subagent" }).querySelector(".terminal-reader-subagent-facts")?.textContent;
    expect(facts).toMatch(/^Haiku · working .+ · 12\.3k tokens$/);
    // A sibling that has reported back shows no working row.
    await openListed("Find the tests");
    await screen.findByText("Tests sit beside the sources.");
    expect(screen.queryByText(/is working…/)).toBeNull();
  });

  it("keeps a background subagent at work after the session's turn ends", async () => {
    const running = { ...session, version: "s2", entries: session.entries.map((entry) => (entry.subagent === "sa-1" ? { ...entry, running: true, background: true } : entry)) };
    const sub = { ...(conversations["sa-1"] as object), model: "claude-haiku-4-5-20251001" };
    invoke.mockImplementation((command: string, args?: { subagent?: string | null }) => {
      if (command !== "agent_tab_transcript") return Promise.resolve([]);
      return Promise.resolve(args?.subagent === "sa-1" ? sub : args?.subagent ? conversations[args.subagent] : running);
    });
    reader(host);
    // The session's turn is over: the dock stays up for the subagent's pill,
    // with no working row of the session's.
    await screen.findByText("Both found.");
    await waitFor(() => expect(dock()?.querySelector(".terminal-reader-agent-pill:not(.done)")?.textContent).toContain("Find the parser"));
    expect(dock()!.querySelector(".terminal-reader-working")).toBeNull();
    expect(dock()!.querySelector(".terminal-reader-agent-dock-sep")).toBeNull();
    // Its time counts from its own start stamp.
    expect(dock()!.querySelector(".terminal-reader-agent-pill-time")?.textContent).toMatch(/\d+h \d+m/);
    await openDone();
    // It sits under Running, the other two under Finished.
    within(screen.getByRole("region", { name: "Running (1)" })).getByRole("button", { name: /Find the parser/ });
    expect(within(screen.getByRole("region", { name: "Finished (2)" })).getAllByRole("button")).toHaveLength(2);
    await openListed("Find the parser");
    expect(await screen.findByText("Haiku is working…")).toBeTruthy();
    // The session is idle: Esc would stop nothing.
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });

  it("crowds by count: more than 3 pills turn compact, more than 6 fold into +N, which opens the list", async () => {
    const agents = Array.from({ length: 7 }, (_, index) => ({
      kind: "agent", text: `Task ${index + 1}`, role: "Explore", subagent: `bg-${index + 1}`, at: "2026-09-30T08:00:10Z", running: true, background: true,
    }));
    invoke.mockImplementation((command: string) => Promise.resolve(command === "agent_tab_transcript" ? { ...session, entries: [session.entries[0], ...agents] } : []));
    reader(host);
    await waitFor(() => expect(dock()?.querySelector(".terminal-reader-agent-pill.more")).not.toBeNull());
    const pills = [...dock()!.querySelectorAll<HTMLElement>(".terminal-reader-agent-pill:not(.more)")];
    expect(pills.map((pill) => pill.querySelector(".terminal-reader-agent-pill-task")?.textContent)).toEqual(["Task 1", "Task 2", "Task 3", "Task 4", "Task 5"]);
    expect(pills.every((pill) => pill.classList.contains("compact"))).toBe(true);
    // None finished: no done pill; +2 opens the list of all seven.
    expect(dock()!.querySelector(".terminal-reader-agent-pill.done")).toBeNull();
    const more = dock()!.querySelector<HTMLButtonElement>(".terminal-reader-agent-pill.more")!;
    expect(more.textContent).toBe("+2");
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(within(document.getElementById(more.getAttribute("aria-controls")!)!).getAllByRole("button")).toHaveLength(7);
  });

  it("turns four pills compact without folding any", async () => {
    const agents = Array.from({ length: 4 }, (_, index) => ({
      kind: "agent", text: `Task ${index + 1}`, role: "Explore", subagent: `bg-${index + 1}`, running: true, background: true,
    }));
    invoke.mockImplementation((command: string) => Promise.resolve(command === "agent_tab_transcript" ? { ...session, entries: [session.entries[0], ...agents] } : []));
    reader(host);
    await waitFor(() => expect(dock()?.querySelectorAll(".terminal-reader-agent-pill.compact")).toHaveLength(4));
    expect(dock()!.querySelector(".terminal-reader-agent-pill.more")).toBeNull();
    // No start stamp: no time, never 0s.
    expect(dock()!.querySelector(".terminal-reader-agent-pill-time")).toBeNull();
  });
});

describe("the Reader's live rows", () => {
  let host: HTMLElement;
  let term: Terminal | undefined;
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    written.length = 0;
    invoke.mockReset();
    invoke.mockImplementation((command: string) =>
      Promise.resolve(command === "agent_tab_transcript" ? { ...transcript, truncated: false } : []));
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [tab] } }));
    host = document.createElement("div");
    document.body.appendChild(host);
  });
  afterEach(() => {
    if (term) unregisterTerminal("p:agent-1", term);
    host.remove();
    vi.useRealTimers();
  });

  it("answers the question on screen with a click: arrows from the highlight, then Enter", async () => {
    term = fakeTerminal([
      "> fix the strings", "", "Edit file", "  src/lib/i18n.ts", "",
      "Do you want to make this edit to i18n.ts?",
      "❯ 1. Yes", "  2. Yes, allow all edits during this session", "  3. No, and tell Claude what to do differently",
      "", "  esc to cancel",
    ]);
    registerTerminal("p:agent-1", term);
    reader(host);
    const group = await screen.findByRole("group", { name: "Waiting for your answer" });
    expect(group.textContent).toMatch(/Do you want to make this edit/);
    fireEvent.click(screen.getByRole("button", { name: /Yes, allow all edits/ }));
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(written).toEqual(["\u001b[B", "\r"]);
    // Nothing can be clicked twice while the session redraws.
    expect((screen.getByRole("button", { name: /No, and tell Claude/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each(["matching", "older", "closed after moving"])("handles a %s Codex queued question after clicking its transcript card", async (scenario) => {
    useTabsStore.setState({ tabsByScope: { p: [{ ...tab, cmd: "codex", label: "Codex" }] } });
    const question = "Which window shows the bug?";
    const options = [{ label: "Main window" }, { label: "Popped-out window" }, { label: "Phone" }];
    invoke.mockImplementation((command: string) => Promise.resolve(command === "agent_tab_transcript" ? {
      ...transcript,
      entries: [transcript.entries[0], {
        kind: "answer", text: question, asking: true, questions: [{ question, options }],
      }, {
        kind: "answer", text: "An earlier question", questions: [{ question: "An earlier question", options }],
      }],
    } : []));
    const working = ["• Working (8s • esc to interrupt)", "• Queued follow-up inputs"];
    const idlePicker = [...working, "  ? 1 question", "    shift+← to answer", "", "› "];
    const rows = [...idlePicker];
    const opened = (current: number) => [
      ...working, scenario === "older" ? "  Which file?" : `  ${question}`,
      ...[...options.map((option) => option.label), "Other"].map((label, index) =>
        `  ${current === index ? "›" : " "} ${index + 1}. ${label}`),
      "  enter submit   ^] skip   shift+→ main prompt",
    ];
    const onKey = (key: string) => {
      if (key === "\u001b[1;2D") rows.splice(0, rows.length, ...opened(0));
      if (key === "\u001b[B") rows.splice(0, rows.length, ...(scenario === "closed after moving" ? ["› "] : opened(1)));
      if (key === "\r") rows.splice(0, rows.length, "› ");
    };
    onWritten.add(onKey);
    term = fakeTerminal(rows);
    registerTerminal("p:agent-1", term);
    try {
      reader(host);
      const [pending, earlier] = await screen.findAllByRole("group", { name: "Question" });
      expect(within(earlier).queryByRole("button")).toBeNull();
      const option = within(pending).getByRole("button", { name: /Popped-out window/ });
      fireEvent.click(option);
      expect((option as HTMLButtonElement).disabled).toBe(true);
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(written).toEqual(scenario === "matching" ? ["\u001b[1;2D", "\u001b[B", "\r"]
        : scenario === "older" ? ["\u001b[1;2D"] : ["\u001b[1;2D", "\u001b[B"]);
    } finally {
      onWritten.delete(onKey);
    }
  });

  it("walks question buttons while the composer stays disabled", async () => {
    term = fakeTerminal([
      "> fix the strings", "", "Edit file", "  src/lib/i18n.ts", "",
      "Do you want to make this edit to i18n.ts?",
      "❯ 1. Yes", "  2. Yes, allow all edits during this session", "  3. No, and tell Claude what to do differently",
      "", "  esc to cancel",
    ]);
    registerTerminal("p:agent-1", term);
    reader(host);
    await screen.findByRole("group", { name: "Waiting for your answer" });
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(box.disabled).toBe(true);
    const first = screen.getByRole("button", { name: /^1\. ?Yes$|^1Yes$/ });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    const second = screen.getByRole("button", { name: /Yes, allow all edits/ });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /No, and tell Claude/ }));
    // ↑ off the first row hands the keyboard back to the composer.
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(box.disabled).toBe(true);
  });

  it("preserves a draft while a question blocks input and requires an explicit send afterwards", async () => {
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, scheduleTargetId: "st-1" }] } }));
    sendSteeringPrompt.mockResolvedValue(undefined);
    const rows = [
      "> fix the strings", "", "Edit file", "  src/lib/i18n.ts", "",
      "Do you want to make this edit to i18n.ts?",
      "❯ 1. Yes", "  2. Yes, allow all edits during this session", "  3. No, and tell Claude what to do differently",
      "", "  esc to cancel",
    ];
    term = fakeTerminal(rows);
    registerTerminal("p:agent-1", term);
    setReaderDraft("p", "agent-1", "and add a test");
    reader(host);
    await screen.findByRole("group", { name: "Waiting for your answer" });
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(box.disabled).toBe(true);
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    // Typed into the pane, the words would answer (or cancel) the question.
    expect(sendSteeringPrompt).not.toHaveBeenCalled();
    expect(written).toEqual([]);
    expect(box.value).toBe("and add a test");

    // Still asking: nothing goes, however long it waits.
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(sendSteeringPrompt).not.toHaveBeenCalled();
    // Answered: the question goes, and after a moment the prompt goes in.
    await act(async () => { rows.splice(2, rows.length - 2, "⏺ Update(src/lib/i18n.ts)", "> ", "  ? for shortcuts"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(screen.queryByRole("group", { name: "Waiting for your answer" })).toBeNull();
    // Not at once: a question with several steps redraws between them.
    expect(sendSteeringPrompt).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(box.disabled).toBe(false);
    expect(sendSteeringPrompt).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    expect(sendSteeringPrompt).toHaveBeenCalledTimes(1);
    expect(sendSteeringPrompt).toHaveBeenCalledWith(expect.objectContaining({ key: "agent-1" }), "and add a test", SENT_WITH_LOST);
  });

  it("takes the keyboard into a new tab's box once its CLI is up, not from a field the user moved to", async () => {
    // Booting: no status row yet, so the box is disabled and ignores focus().
    const rows: string[] = [];
    term = fakeTerminal(rows);
    registerTerminal("p:agent-1", term);
    const view = reader(host);
    await screen.findByText("fix the parser");
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(box.disabled).toBe(true);
    expect(document.activeElement).not.toBe(box);
    await act(async () => { rows.splice(0, 0, "> ", "  ? for shortcuts"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(box.disabled).toBe(false);
    expect(document.activeElement).toBe(box);

    // A field elsewhere keeps the keyboard when the box unlocks again.
    view.unmount();
    unregisterTerminal("p:agent-1", term);
    const other = document.createElement("input");
    document.body.appendChild(other);
    try {
      rows.splice(0, rows.length);
      registerTerminal("p:agent-1", term);
      reader(host);
      await screen.findByText("fix the parser");
      other.focus();
      await act(async () => { rows.splice(0, 0, "> ", "  ? for shortcuts"); });
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(host.querySelector<HTMLTextAreaElement>(".terminal-reader-composer textarea")?.disabled).toBe(false);
      expect(document.activeElement).toBe(other);
    } finally {
      other.remove();
    }
  });

  it("takes the keyboard from its own xterm under the Reader when a new tab's box unlocks", async () => {
    // The pane's xterm is built on first show and may grab the keyboard
    // while the box is still disabled; that is this pane, not a field elsewhere.
    const rows: string[] = [];
    const xterm = document.createElement("div");
    const xtermInput = document.createElement("textarea");
    xterm.appendChild(xtermInput);
    document.body.appendChild(xterm);
    try {
      term = Object.assign(fakeTerminal(rows), { element: xterm });
      registerTerminal("p:agent-1", term);
      reader(host);
      await screen.findByText("fix the parser");
      const box = host.querySelector<HTMLTextAreaElement>(".terminal-reader-composer textarea")!;
      expect(box.disabled).toBe(true);
      xtermInput.focus();
      await act(async () => { rows.splice(0, 0, "> ", "  ? for shortcuts"); });
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(box.disabled).toBe(false);
      expect(document.activeElement).toBe(box);
    } finally {
      xterm.remove();
    }
  });

  it("sends nothing by itself once a waiting prompt was emptied by hand", async () => {
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, scheduleTargetId: "st-1" }] } }));
    sendSteeringPrompt.mockResolvedValue(undefined);
    const rows = [
      "> fix the strings", "", "Do you want to make this edit to i18n.ts?",
      "❯ 1. Yes", "  2. No, and tell Claude what to do differently", "", "  esc to cancel",
    ];
    term = fakeTerminal(rows);
    registerTerminal("p:agent-1", term);
    reader(host);
    await screen.findByRole("group", { name: "Waiting for your answer" });
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "first" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.change(box, { target: { value: "second thoughts" } });
    await act(async () => { rows.splice(2, rows.length - 2, "> ", "  ? for shortcuts"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(sendSteeringPrompt).not.toHaveBeenCalled();
    expect(box.value).toBe("second thoughts");
  });

  it("answers Claude's \"Type something.\" row with typed words, never with Enter on the empty row", async () => {
    term = fakeTerminal([
      "> ask me", "", "☐ Fruit", "", "Which fruit?", "",
      "❯ 1. Apple", "     A red fruit.",
      "  2. Banana", "     A yellow fruit.",
      "  3. Type something.",
      "──────────────────────────────────────────────────────────────────────",
      "  4. Chat about this", "",
      "Enter to select · ↑/↓ to navigate · Esc to cancel",
    ]);
    registerTerminal("p:agent-1", term);
    reader(host);
    await screen.findByRole("group", { name: "Waiting for your answer" });
    // The click opens a field: the empty row's Enter would decline the question.
    fireEvent.click(screen.getByRole("button", { name: /Type something/ }));
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(written).toEqual([]);
    const field = screen.getByRole("textbox", { name: "Your answer…" });
    fireEvent.change(field, { target: { value: "a pear" } });
    // Enter sends by itself: the form's implicit submit never fired in the window.
    fireEvent.keyDown(field, { key: "Enter" });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(written).toEqual(["\u001b[B", "\u001b[B", "a pear", "\r"]);
  });

  it("takes files pasted into the \"Type something.\" field as inbox @ references at the caret", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "agent_tab_transcript") return Promise.resolve(transcript);
      if (command === "pty_drop_files") return Promise.resolve({ items: ["inbox/a.pdf", "inbox/b.png"], error: null });
      if (command === "pty_paste_clipboard_image") return Promise.resolve("inbox/shot.png");
      return Promise.resolve([]);
    });
    term = fakeTerminal([
      "> ask me", "", "☐ Fruit", "", "Which fruit?", "",
      "❯ 1. Apple", "  2. Type something.",
      "", "Enter to select · ↑/↓ to navigate · Esc to cancel",
    ]);
    registerTerminal("p:agent-1", term);
    reader(host);
    await screen.findByRole("group", { name: "Waiting for your answer" });
    fireEvent.click(screen.getByRole("button", { name: /Type something/ }));
    const field = screen.getByRole("textbox", { name: "Your answer…" }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "see" } });
    field.setSelectionRange(3, 3);
    const clipboard = (data: Record<string, string>) => ({
      getData: (type: string) => data[type] ?? "",
      files: [],
      types: Object.keys(data),
    });
    let pasted = true;
    await act(async () => {
      pasted = fireEvent.paste(field, { clipboardData: clipboard({ "text/uri-list": "file:///home/u/a.pdf\r\nfile:///home/u/b.png" }) });
    });
    expect(pasted).toBe(false);
    expect(field.value).toBe("see @inbox/a.pdf @inbox/b.png ");
    expect(invoke).toHaveBeenCalledWith("pty_drop_files", expect.objectContaining({
      id: "p:agent-1", paths: ["/home/u/a.pdf", "/home/u/b.png"], agent: true,
    }));
    field.setSelectionRange(field.value.length, field.value.length);
    await act(async () => { fireEvent.paste(field, { clipboardData: clipboard({}) }); });
    expect(field.value).toBe("see @inbox/a.pdf @inbox/b.png @inbox/shot.png ");
    expect(fireEvent.paste(field, { clipboardData: clipboard({ "text/plain": "words" }) })).toBe(true);
    invoke.mockClear();
    expect(fireEvent.paste(field, { clipboardData: clipboard({
      "text/plain": "cat file:///tmp/log\nsecond line",
      "text/uri-list": "file:///tmp/log",
      "text/html": '<a href="file:///tmp/log">log</a>',
    }) })).toBe(true);
    expect(invoke).not.toHaveBeenCalledWith("pty_drop_files", expect.anything());
    expect(invoke).not.toHaveBeenCalledWith("pty_paste_clipboard_image", expect.anything());
  });

  it("shows an agent's own question as its header, its question and tagged rows — not the screen", async () => {
    term = fakeTerminal([
      "> push it", "",
      "● My fix is ready, but pushing develop now would also push four",
      "  other commits.", "",
      "☐ Push scope", "",
      "Four other-session commits sit unpushed on develop. How should I land my",
      "Windows/CodeQL fix?", "",
      "❯ 1. Fix only (Recommended)", "     Put my fix directly on the pushed main.",
      "  2. Push everything", "     Push develop with all four commits.",
      "", "Enter to select · ↑/↓ to navigate · Esc to cancel",
    ]);
    registerTerminal("p:agent-1", term);
    reader(host);
    const group = await screen.findByRole("group", { name: "Waiting for your answer" });
    expect(group.querySelector(".terminal-reader-question-tabs")?.textContent).toBe("Push scope");
    expect(group.querySelector(".terminal-reader-question-ask")?.textContent)
      .toBe("Four other-session commits sit unpushed on develop. How should I land my Windows/CodeQL fix?");
    expect(group.querySelector(".terminal-reader-question-context")).toBeNull();
    expect(group.textContent).not.toMatch(/☐|My fix is ready|\(Recommended\)/);
    expect(group.querySelector(".terminal-reader-recommended")?.textContent).toBe("Recommended");
  });

  it("makes a web address in a question a link that opens only through the ask", async () => {
    term = fakeTerminal([
      "> pick a look", "",
      "☐ Thread look", "",
      "Which look? (Canvas: https://example.com/canvas/abc) Today they arc.", "",
      "❯ 1. Under-rail", "     Lanes under the tabs (https://example.com/rail).",
      "  2. Low arc www.example.com/arc", "     Today's curve.",
      "", "Enter to select · ↑/↓ to navigate · Esc to cancel",
    ]);
    registerTerminal("p:agent-1", term);
    const onOpenUrl = vi.fn();
    render(<TerminalReaderView host={host} ptyId="p:agent-1" scope="p" tabKey="agent-1" cwd="/p" visible focused onOpenUrl={onOpenUrl} />);
    const group = await screen.findByRole("group", { name: "Waiting for your answer" });
    const ask = group.querySelector(".terminal-reader-question-ask")!;
    // Plain text as written: the link's own text, the bracket after it outside.
    expect(ask.textContent).toBe("Which look? (Canvas: https://example.com/canvas/abc) Today they arc.");
    const link = within(group).getByRole("link", { name: "https://example.com/canvas/abc" });
    written.length = 0;
    fireEvent.click(link);
    expect(onOpenUrl).toHaveBeenCalledWith("https://example.com/canvas/abc");
    // An address in an option's description is a link too, and its click
    // asks to open it rather than answering with the row.
    fireEvent.click(within(group).getByRole("link", { name: "https://example.com/rail" }));
    expect(onOpenUrl).toHaveBeenLastCalledWith("https://example.com/rail");
    // …and one in an option's label.
    fireEvent.click(within(group).getByRole("link", { name: "www.example.com/arc" }));
    expect(onOpenUrl).toHaveBeenLastCalledWith("https://www.example.com/arc");
    await act(async () => {});
    expect(written).toEqual([]);
  });

  it("keeps every paragraph of an agent's question under its header as the question", async () => {
    // Only the paragraph over the rows was read as the question: the header
    // and the first paragraph landed in the unwrapped context box.
    term = fakeTerminal([
      "> done", "",
      "● Checking how it reaches tmux panes.", "",
      "☐ PATH", "",
      "One more capture: please run this in a shell tab, then pick \"Done\". It writes the PATH tmux gave",
      "tmp/oc-resume/env.txt:", "",
      "for s in $(tmux list-panes -a); do echo \"== $s\"; done > tmp/oc-resume/env.txt 2>&1", "",
      "❯ 1. Done", "     env.txt written.",
      "  2. Error", "     The command failed.",
      "", "Enter to select · ↑/↓ to navigate · Esc to cancel",
    ]);
    registerTerminal("p:agent-1", term);
    reader(host);
    const group = await screen.findByRole("group", { name: "Waiting for your answer" });
    expect(group.querySelector(".terminal-reader-question-tabs")?.textContent).toBe("PATH");
    expect(group.querySelector(".terminal-reader-question-ask")?.textContent).toBe(
      "One more capture: please run this in a shell tab, then pick \"Done\". It writes the PATH tmux gave tmp/oc-resume/env.txt:\n\n"
      + "for s in $(tmux list-panes -a); do echo \"== $s\"; done > tmp/oc-resume/env.txt 2>&1",
    );
    expect(group.querySelector(".terminal-reader-question-context")).toBeNull();
    expect(group.textContent).not.toMatch(/☐|Checking how/);
  });

  describe("through the stored session's record of the call", () => {
    const withSession = (extra: Record<string, unknown>) => invoke.mockImplementation((command: string) =>
      Promise.resolve(command === "agent_tab_transcript" ? { ...transcript, truncated: false, ...extra } : []));
    const lamp = (state: "decision" | undefined) => act(() => { useActivityStore.setState({ attentionByTab: state ? { "p:agent-1": state } : {} }); });
    const asked = {
      kind: "answer", text: "Which colours?", at: "2026-09-30T08:03:00Z", blocking: true,
      questions: [{ header: "Colours", question: "Which colours should the probe use?", multiSelect: true,
        options: [{ label: "Red", description: "warm", preview: "+--+\n|  |\n+--+" }, { label: "Blue" }] }],
    };
    const DIALOG = [
      "> fix the strings", "", "Edit file", "  src/lib/i18n.ts", "",
      "Do you want to make this edit to i18n.ts?",
      "❯ 1. Yes", "  2. Yes, allow all edits during this session", "  3. No, and tell Claude what to do differently",
      "", "  esc to cancel",
    ];
    afterEach(() => lamp(undefined));

    it("names what a permission dialog waits on, only while the lamp says it asks", async () => {
      withSession({ waitingTools: [{ name: "Edit", subject: "/p/src/lib/i18n.ts", at: "2026-09-30T08:03:00Z" }] });
      term = fakeTerminal([...DIALOG]);
      registerTerminal("p:agent-1", term);
      reader(host);
      const group = await screen.findByRole("group", { name: "Waiting for your answer" });
      expect(group.querySelector(".terminal-reader-question-subject")).toBeNull();
      await lamp("decision");
      await waitFor(() => expect(group.querySelector(".terminal-reader-question-subject code")?.textContent).toBe("/p/src/lib/i18n.ts"));
      expect(group.querySelector(".terminal-reader-question-subject small")?.textContent).toMatch(/approval to change/);
      await lamp(undefined);
      await waitFor(() => expect(group.querySelector(".terminal-reader-question-subject")).toBeNull());
    });

    it("names a Bash call's command in full", async () => {
      withSession({ shells: [{ command: "rm -rf build && make all", at: "2026-09-30T08:03:00Z" }], waitingTools: [{ name: "Agent", at: "2026-09-30T08:04:00Z" }] });
      term = fakeTerminal(["> build it", "", "Bash command", "  rm -rf build && make all", "", "Do you want to proceed?", "❯ 1. Yes", "  2. No", "", "  esc to cancel"]);
      registerTerminal("p:agent-1", term);
      await lamp("decision");
      reader(host);
      const group = await screen.findByRole("group", { name: "Waiting for your answer" });
      await waitFor(() => expect(group.querySelector(".terminal-reader-question-subject code")?.textContent).toBe("rm -rf build && make all"));
      expect(group.querySelector(".terminal-reader-question-subject small")?.textContent).toMatch(/approval to run/);
    });

    it("shows a waiting question read-only before the terminal draws it, then clickable on its rows", async () => {
      withSession({ entries: [...transcript.entries, asked] });
      // The record is there, the dialog is not on screen yet.
      const rows = ["> fix the strings", "", "✻ Thinking… (3s · ↓ 120 tokens · esc to interrupt)", "", `${"─".repeat(60)} p ─`, "❯ ", "─".repeat(60), "  ? for shortcuts"];
      term = fakeTerminal(rows);
      registerTerminal("p:agent-1", term);
      reader(host);
      // No lamp: the record alone shows nothing, and not as a chat bubble either.
      await screen.findByText("fix the parser");
      expect(screen.queryByRole("group", { name: "Waiting for your answer" })).toBeNull();
      expect(screen.queryByRole("group", { name: "Question" })).toBeNull();
      await lamp("decision");
      const group = await screen.findByRole("group", { name: "Waiting for your answer" });
      expect(group.textContent).toMatch(/still drawing this question/);
      expect((within(group).getByRole("button", { name: /Red/ }) as HTMLButtonElement).disabled).toBe(true);
      expect(group.querySelector(".terminal-reader-question-ask")?.textContent).toBe("Which colours should the probe use?");
      // The dialog arrives: the same words on the screen's rows, the boxes and the sample.
      act(() => { rows.splice(0, rows.length, "> fix the strings", "", "←  ☐ Colours  →", "Which colours should the probe use?", "❯ 1. [ ] Red", "       warm", "  2. [ ] Blue", "  3. [ ] Type something", "     Submit", "", "  4. Chat about this", "", "Enter to select · Tab/Arrow keys to navigate · Esc to cancel"); });
      await waitFor(() => expect(screen.queryByText(/still drawing this question/)).toBeNull());
      const red = within(screen.getByRole("group", { name: "Waiting for your answer" })).getByRole("button", { name: /Red/ }) as HTMLButtonElement;
      expect(red.disabled).toBe(false);
      expect(red.getAttribute("aria-pressed")).toBe("false");
      expect(red.querySelector(".terminal-reader-option-preview")?.textContent).toBe("+--+\n|  |\n+--+");
      // Its keys are the screen's: Enter on the highlighted row.
      fireEvent.click(red);
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(written).toEqual(["\r"]);
    });

    it("does not bring the read-only card back once the answered dialog is gone, while the lamp and the record still say it asks", async () => {
      withSession({ entries: [...transcript.entries, asked] });
      await lamp("decision");
      const rows = ["> fix the strings", "", "✻ Thinking… (3s · ↓ 120 tokens · esc to interrupt)", "", `${"─".repeat(60)} p ─`, "❯ ", "─".repeat(60), "  ? for shortcuts"];
      term = fakeTerminal(rows);
      registerTerminal("p:agent-1", term);
      reader(host);
      // Before the dialog: the read-only card stands.
      const before = await screen.findByRole("group", { name: "Waiting for your answer" });
      expect(before.textContent).toMatch(/still drawing this question/);
      // The dialog is drawn, then answered (it leaves the screen); the lamp is
      // still "decision" and the stored session still holds the call as waiting.
      act(() => { rows.splice(0, rows.length, "> fix the strings", "", "←  ☐ Colours  →", "Which colours should the probe use?", "❯ 1. [ ] Red", "       warm", "  2. [ ] Blue", "  3. [ ] Type something", "     Submit", "", "  4. Chat about this", "", "Enter to select · Tab/Arrow keys to navigate · Esc to cancel"); });
      await waitFor(() => expect(screen.queryByText(/still drawing this question/)).toBeNull());
      expect(within(screen.getByRole("group", { name: "Waiting for your answer" })).getByRole("button", { name: /Red/ })).toBeTruthy();
      act(() => { rows.splice(0, rows.length, "> fix the strings", "", "✻ Thinking… (4s · ↓ 150 tokens · esc to interrupt)", "", `${"─".repeat(60)} p ─`, "❯ ", "─".repeat(60), "  ? for shortcuts"); });
      await waitFor(() => expect(screen.queryByRole("group", { name: "Waiting for your answer" })).toBeNull());
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      expect(screen.queryByRole("group", { name: "Waiting for your answer" })).toBeNull();
      expect(screen.queryByText(/still drawing this question/)).toBeNull();
    });
  });

  it("walks a several-question dialog's tabs with ←/→, so an answer can be changed before Submit", async () => {
    term = fakeTerminal([
      "> tag it", "",
      "←  ☒ Scope  ☒ Release tag  ✔ Submit  →", "",
      "Review your answers", "",
      "❯ 1. Submit answers", "  2. Cancel",
      "", "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
    ]);
    registerTerminal("p:agent-1", term);
    reader(host);
    const steps = await screen.findByRole("toolbar", { name: "Questions" });
    expect(steps.textContent).toMatch(/✓ Scope.*✓ Release tag.*Submit/);
    // The row does not say which step is on screen here: the arrows still
    // walk, the headers wait until it does.
    expect((screen.getByRole("button", { name: /Scope/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Previous question" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(written).toEqual(["\u001b[D"]);
    expect(screen.queryByText("Answering…")).toBeNull();
  });

  it("shows the agent at work and stops it with Esc", async () => {
    term = fakeTerminal(["> fix it", "", "✻ Thinking… (9s · ↓ 1.2k tokens · esc to interrupt)", "> ", "  ? for shortcuts"]);
    registerTerminal("p:agent-1", term);
    reader(host);
    const status = await screen.findByText("Agent is working…");
    expect(status.parentElement?.textContent).toMatch(/9s · 1.2k tokens/);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop" })); });
    expect(written).toEqual(["\u001b"]);
  });

  it("leaves a shell the agent waits on to the work block, even while it works", async () => {
    invoke.mockImplementation((name: string) => Promise.resolve(name === "agent_tab_transcript"
      ? { ...transcript, shells: [{ command: "sleep 999", description: "Wait for the gates" }] }
      : []));
    term = fakeTerminal(["> fix it", "", "✻ Thinking… (9s · ↓ 1.2k tokens · esc to interrupt)", "> ", "  ? for shortcuts"]);
    registerTerminal("p:agent-1", term);
    reader(host);
    await screen.findByText("Agent is working…");
    expect(screen.queryByText("Shell is running…")).toBeNull();
  });

  it("shows a background shell under the working row, and its whole command on a click", async () => {
    const command = "cargo test -q --manifest-path src-tauri/Cargo.toml \\\n  -- --test-threads=1";
    invoke.mockImplementation((name: string) => Promise.resolve(name === "agent_tab_transcript"
      ? { ...transcript, shells: [{ command, description: "Run the backend tests", at: "2026-09-30T08:03:00Z", background: true }] }
      : []));
    term = fakeTerminal(["> fix it", "", "✻ Thinking… (9s · ↓ 1.2k tokens · esc to interrupt)", "> ", "  ? for shortcuts"]);
    registerTerminal("p:agent-1", term);
    reader(host);
    const line = await screen.findByText("Background shell running…");
    const toggle = line.closest("button")!;
    expect(toggle.textContent).toMatch(/Run the backend tests/);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(/--test-threads=1/)).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)?.textContent).toBe(command);
    fireEvent.click(toggle);
    expect(screen.queryByText(/--test-threads=1/)).toBeNull();
  });

  it("shows no shell line while the agent is not at work", async () => {
    invoke.mockImplementation((name: string) => Promise.resolve(name === "agent_tab_transcript"
      ? { ...transcript, shells: [{ command: "sleep 999" }] }
      : []));
    term = fakeTerminal(["> fix it", "", "Done.", "> ", "  ? for shortcuts"]);
    registerTerminal("p:agent-1", term);
    reader(host);
    await screen.findByText("fix the parser");
    expect(screen.queryByText("Shell is running…")).toBeNull();
  });

  it("shows a background shell while the agent is idle", async () => {
    invoke.mockImplementation((name: string) => Promise.resolve(name === "agent_tab_transcript"
      ? { ...transcript, shells: [{ command: "sleep 999" }, { command: "npm run dev", background: true }] }
      : []));
    term = fakeTerminal(["> fix it", "", "Done.", "> ", "  ? for shortcuts"]);
    registerTerminal("p:agent-1", term);
    reader(host);
    const line = await screen.findByText("Background shell running…");
    expect(line.closest("button")?.textContent).toMatch(/npm run dev/);
    expect(screen.queryByText("Shell is running…")).toBeNull();
  });

  it("names the model at work and shows the status line's facts with the account's limits", async () => {
    invoke.mockImplementation((command: string) => Promise.resolve(
      command === "agent_tab_transcript" ? { ...transcript, truncated: false }
        : command === "agent_usage" ? {
          agent: "claude", label: "Claude", supported: true, cached: false,
          raw: "Current session: 71% used\nCurrent week (all models): 94% used\nCurrent week (Fable): 12% used",
        }
          : []));
    term = fakeTerminal([
      "> fix it", "", "✻ Thinking… (9s · ↓ 1.2k tokens · esc to interrupt)", ">",
      "~/p (develop) · Opus 4.1 · 85% context left",
    ]);
    registerTerminal("p:agent-1", term);
    reader(host);
    expect(await screen.findByText("Opus is working…")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Opus 4.1" })).toBeTruthy();
    const facts = host.querySelector(".terminal-reader-facts")!;
    expect(facts.textContent).toContain("⎇ develop");
    expect(facts.textContent).toContain("85% context");
    await waitFor(() => expect(facts.textContent).toContain("5h 29%"));
    expect(facts.textContent).toContain("week 6%");
    expect(host.querySelector(".terminal-reader-fact.high")?.textContent).toBe("week 6%");

    expect(facts.textContent).toContain("Fable 88%");

    // A click on any limit flips the row to bars of what is left, and back;
    // the context left flips with them.
    fireEvent.click(screen.getByRole("button", { name: "5h 29%" }));
    const bars = [...facts.querySelectorAll<HTMLElement>(".terminal-reader-limit-bar > span")];
    expect(bars.map((bar) => bar.style.width)).toEqual(["85%", "29%", "6%", "88%"]);
    expect(facts.textContent).not.toContain("5h 29%");
    expect(screen.getByRole("button", { name: "week 6%" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "week 6%" }));
    expect(facts.querySelector(".terminal-reader-limit-bar")).toBeNull();
    expect(facts.textContent).toContain("5h 29%");
  });

  it("names the context once: the figure, from the stored record or the screen's line, is the button that opens /context", async () => {
    let usage: object | undefined;
    invoke.mockImplementation((command: string) => Promise.resolve(
      command === "agent_tab_transcript" ? { ...transcript, truncated: false, usage } : []));
    // With no record the screen's line fills the gap.
    term = fakeTerminal(["> fix it", "", "✻ Thinking… (9s · ↓ 1.2k tokens · esc to interrupt)", ">", "~/p (develop) · Opus 4.1 · 85% context left"]);
    registerTerminal("p:agent-1", term);
    const first = reader(host);
    await screen.findByText("Opus is working…");
    const fact = () => host.querySelector<HTMLElement>(".terminal-reader-facts .terminal-reader-context-fact");
    expect(fact()?.textContent).toContain("85% context left");
    expect(fact()?.querySelector(".terminal-reader-limit-bar")).toBeNull();
    expect(fact()?.classList.contains("high")).toBe(false);
    // No second Context button beside it; its click opens and closes the panel.
    expect(host.querySelector(".terminal-reader-facts")!.textContent!.match(/context/giu)).toHaveLength(1);
    await act(async () => { fireEvent.click(fact()!); });
    expect(screen.getByRole("dialog", { name: "Claude context" }).textContent).toContain("15% used");
    expect(screen.getByRole("dialog", { name: "Claude context" }).textContent).not.toContain("context left");
    await act(async () => { fireEvent.click(fact()!); });
    expect(screen.queryByRole("dialog", { name: "Claude context" })).toBeNull();
    first.unmount();
    // Claude's line counts down to its auto-compact window: the record wins.
    usage = { contextLeft: 91 };
    const second = reader(host);
    await waitFor(() => expect(fact()?.textContent).toContain("91% context left"));
    second.unmount();
    // Before any figure is known the button still stands, as a word.
    usage = undefined;
    term = fakeTerminal(["> fix it", "", "Done.", "> ", "  ? for shortcuts"]);
    registerTerminal("p:agent-1", term);
    reader(host);
    expect(fact()?.textContent).toMatch(/^Context/);
  });

  it("names the model under a final answer that ran on another one, and under no other", async () => {
    invoke.mockImplementation((command: string) => Promise.resolve(command === "agent_tab_transcript"
      ? {
        ...transcript,
        truncated: false,
        entries: [
          { kind: "prompt", text: "one", at: "2026-12-12T10:00:00Z" },
          { kind: "answer", text: "First.", at: "2026-12-12T10:00:01Z" },
          { kind: "prompt", text: "two", at: "2026-12-12T10:01:00Z" },
          { kind: "answer", text: "Second.", model: "claude-fable-5", at: "2026-12-12T10:01:01Z" },
        ],
      } : []));
    term = fakeTerminal(["> fix it", "", "Done.", "> ", "  ? for shortcuts"]);
    registerTerminal("p:agent-1", term);
    reader(host);
    await screen.findByText("Second.");
    const chips = [...host.querySelectorAll(".terminal-reader-turn.agent")].map((turn) => turn.querySelector(".terminal-reader-model-chip")?.textContent?.replace(/Untested$/i, "") ?? null);
    expect(chips).toEqual([null, "Fable 5"]);
  });

  it("shows the mode, the effort the busy row named, the folder and its worktree", async () => {
    const worktree = `/home/u/p/${NAMES.worktreesDir}/feat-x`;
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, cwd: worktree }] } }));
    const rows = ["> fix it", "", "✻ Pondering… (9s · ↓ 1.2k tokens · thinking with high effort)", ">", "⏵⏵ accept edits on (shift+tab to cycle)"];
    term = fakeTerminal(rows);
    registerTerminal("p:agent-1", term);
    reader(host, worktree);
    expect(await screen.findByRole("button", { name: "Accept edits" })).toBeTruthy();
    const facts = host.querySelector(".terminal-reader-facts")!;
    expect(facts.textContent).toContain("high effort");
    expect(facts.textContent).toContain("…/worktrees/feat-x");
    expect(facts.textContent).toContain("worktree feat-x");
    // The effort stays once the turn is over.
    rows.splice(0, rows.length, "Done.", ">", "⏵⏵ accept edits on (shift+tab to cycle)");
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(facts.textContent).toContain("high effort");
  });

  it("names the folder the agent runs in, not the stored cwd of a remote project's local tab", async () => {
    // A local tab of a remote project stores the project's state folder as
    // its cwd; it runs in the local copy the pane resolved (`localTabCwd`).
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, cwd: "/state/remote-projects/abc123" }] } }));
    term = fakeTerminal(["Done.", ">"]);
    registerTerminal("p:agent-1", term);
    reader(host, "/home/u/projects-ssh/simple-gnn");
    await waitFor(() => expect(host.querySelector(".terminal-reader-facts")?.textContent).toContain("simple-gnn"));
    expect(host.querySelector(".terminal-reader-facts")!.textContent).not.toContain("remote-projects");
  });

  it("shows the effort Claude's transcript records and changes it with /effort", async () => {
    submitCommand.mockClear();
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, scheduleTargetId: "st-1" }] } }));
    invoke.mockImplementation((command: string) =>
      Promise.resolve(command === "agent_tab_transcript" ? { ...transcript, effort: "medium" } : []));
    term = fakeTerminal([">", "⏵⏵ accept edits on (shift+tab to cycle)"]);
    registerTerminal("p:agent-1", term);
    reader(host);
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    // No busy row has named it: the transcript does.
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: /medium effort/ })); });
    const list = screen.getByRole("dialog", { name: "Reasoning effort" });
    await act(async () => { fireEvent.click(within(list).getByRole("button", { name: /xhigh effort/ })); });
    expect(submitCommand).toHaveBeenCalledWith("st-1", "/effort xhigh");
    expect(screen.queryByRole("dialog", { name: "Reasoning effort" })).toBeNull();
    expect(screen.getByRole("button", { name: /xhigh effort/ })).toBeTruthy();
  });

  it("opens Codex's reasoning levels for the current model from the effort chip", async () => {
    submitCommand.mockClear();
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, cmd: "codex", label: "Codex", scheduleTargetId: "st-1" }] } }));
    const idle = ["›", "gpt-5.6-sol medium · ~/p"];
    const models = (highlightCurrent: boolean) => [
      "  Select Model and Effort", "", "",
      `${highlightCurrent ? " " : "›"} 1. GPT-6-Astra   Frontier intelligence for demanding work`,
      `${highlightCurrent ? "›" : " "} 2. GPT-5.6-Sol (current)   Reliable agentic workhorse`,
      "", "  enter select · esc back",
    ];
    const levels = [
      "  Select Reasoning Level for GPT-5.6-Sol", "", "",
      "  1. Low   Lightweight reasoning", "› 2. Medium (current)   Balanced reasoning", "  3. High   Deeper reasoning",
      "", "  enter default · s session · esc back",
    ];
    const rows = [...idle];
    term = fakeTerminal(rows);
    registerTerminal("p:agent-1", term);
    reader(host);
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: /medium effort/ })); });
    expect(submitCommand).toHaveBeenCalledWith("st-1", "/model");

    const redraw = (key: string) => {
      if (key === "\u001b[B") rows.splice(0, rows.length, ...models(true));
      if (key === "\r") rows.splice(0, rows.length, ...levels);
      if (key === "\u001b") rows.splice(0, rows.length, ...(rows[0] === levels[0] ? models(true) : idle));
    };
    onWritten.add(redraw);
    try {
      rows.splice(0, rows.length, ...models(false));
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(screen.queryByRole("dialog", { name: "Select Model and Effort" })).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      const list = screen.getByRole("dialog", { name: "Select Reasoning Level for GPT-5.6-Sol" });
      expect(within(list).getByRole("button", { name: /High/ })).toBeTruthy();
      expect(written).toEqual(["\u001b[B", "\r"]);

      fireEvent.keyDown(list, { key: "Escape" });
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(written.slice(2)).toEqual(["\u001b", "\u001b"]);
      expect(screen.queryByRole("dialog")).toBeNull();

      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "gpt-5.6-sol" })); });
      rows.splice(0, rows.length, ...models(true));
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(screen.getByRole("dialog", { name: "Select Model and Effort" })).toBeTruthy();
      expect(written).toHaveLength(4);
    } finally {
      onWritten.delete(redraw);
    }
  });

  it("lists Codex's kept reasoning levels at once and answers a tapped one once Codex draws its own", async () => {
    submitCommand.mockClear();
    invoke.mockImplementation((command: string) => Promise.resolve(command === "model_catalog"
      ? { fetched: 1, rows: [{ label: "GPT-5.6-Sol" }], efforts: [{ id: "gpt-5.6-sol", label: "GPT-5.6-Sol", levels: [{ label: "Low" }, { label: "Medium" }, { label: "High" }] }] }
      : command === "agent_tab_transcript" ? transcript : []));
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, cmd: "codex", label: "Codex", scheduleTargetId: "st-1" }] } }));
    const idle = ["›", "gpt-5.6-sol medium · ~/p"];
    const models = (highlightCurrent: boolean) => [
      "  Select Model and Effort", "", "",
      `${highlightCurrent ? " " : "›"} 1. GPT-6-Astra   Frontier intelligence for demanding work`,
      `${highlightCurrent ? "›" : " "} 2. GPT-5.6-Sol (current)   Reliable agentic workhorse`,
      "", "  enter select · esc back",
    ];
    const levels = [
      "  Select Reasoning Level for GPT-5.6-Sol", "", "",
      "  1. Low   Lightweight reasoning", "› 2. Medium (current)   Balanced reasoning", "  3. High   Deeper reasoning",
      "", "  enter default · s session · esc back",
    ];
    const rows = [...idle];
    term = fakeTerminal(rows);
    registerTerminal("p:agent-1", term);
    reader(host);
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: /medium effort/ })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    // Listed before Codex has drawn anything.
    const kept = screen.getByRole("dialog", { name: "Select Reasoning Level for GPT-5.6-Sol" });
    expect(written).toEqual([]);

    let enters = 0;
    const redraw = (key: string) => {
      if (key === "\u001b[B") rows.splice(0, rows.length, ...(rows[0] === levels[0] ? levels : models(true)));
      if (key === "\r") rows.splice(0, rows.length, ...(++enters === 1 ? levels : idle));
    };
    onWritten.add(redraw);
    try {
      await act(async () => { fireEvent.click(within(kept).getByRole("button", { name: /High/ })); });
      expect(written).toEqual([]);
      rows.splice(0, rows.length, ...models(false));
      for (let step = 0; step < 6; step += 1) await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      // Codex's model list went by to its levels, where High was answered.
      expect(written.slice(0, 2)).toEqual(["\u001b[B", "\r"]);
      expect(written[written.length - 1]).toBe("\r");
      expect(enters).toBe(2);
    } finally {
      onWritten.delete(redraw);
    }
  });

  it("switches the mode from its list by walking Shift+Tab until the session shows it", async () => {
    const rows = [">", "⏵⏵ accept edits on (shift+tab to cycle)"];
    term = fakeTerminal(rows);
    registerTerminal("p:agent-1", term);
    reader(host);
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: "Accept edits" })); });
    const list = screen.getByRole("dialog", { name: "Permission mode" });
    await act(async () => { fireEvent.click(within(list).getByRole("button", { name: /Plan/ })); });
    expect(written).toEqual(["\u001b[Z"]);
    rows.splice(0, rows.length, ">", "⏸ plan mode on (shift+tab to cycle)");
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(written).toEqual(["\u001b[Z"]);
    expect(screen.queryByRole("dialog")).toBeNull();
    // The facts row's mode chip, not the composer's Plan chip.
    expect(within(document.querySelector(".terminal-reader-facts") as HTMLElement).getByRole("button", { name: "Plan" })).toBeTruthy();
  });

  it("chooses Codex permissions from its native picker and follows the Full Access confirmation", async () => {
    submitCommand.mockClear();
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, cmd: "codex", label: "Codex", scheduleTargetId: "st-1" }] } }));
    const rows = ["›", "gpt-6 · 85% context left"];
    term = fakeTerminal(rows);
    registerTerminal("p:agent-1", term);
    reader(host);
    const chip = screen.getByTitle("Choose permissions — opens the session's own /permissions picker");
    expect(chip.textContent).toContain("Permissions");
    await act(async () => { fireEvent.click(chip); });
    expect(submitCommand).toHaveBeenCalledWith("st-1", "/permissions");
    expect(written).toEqual([]);
    expect(screen.getByRole("dialog", { name: "Permission mode" }).textContent).toContain("Waiting for the session's permission picker");
    rows.splice(0, rows.length, "Update Model Permissions", "",
      "› 1. Ask for approval (current)   Ask before running commands outside the workspace.",
      "  2. Approve for me   Review risky actions automatically.",
      "  3. Full Access   Allow unrestricted access.",
      "  4. Read Only   Only read files.", "", "Press enter to confirm or esc to go back");
    await act(async () => { await vi.advanceTimersByTimeAsync(1_600); });
    const list = screen.getByRole("dialog", { name: "Update Model Permissions" });
    expect(chip.textContent).toContain("Ask for approval");
    expect(within(list).getByRole("button", { name: /Approve for me/ })).toBeTruthy();
    expect(within(list).queryByRole("button", { name: /Plan/ })).toBeNull();
    expect(screen.queryByRole("group", { name: "Waiting for your answer" })).toBeNull();
    await act(async () => {
      fireEvent.click(within(list).getByRole("button", { name: /Full Access/ }));
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(written).toEqual(["\u001b[B", "\u001b[B", "\r"]);
    rows.splice(0, rows.length, "Enable full access?", "",
      "› 1. Yes, enable full access", "  2. No, go back", "", "Press enter to confirm or esc to go back");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    const confirmation = screen.getByRole("dialog", { name: "Enable full access?" });
    await act(async () => { fireEvent.click(within(confirmation).getByRole("button", { name: /Yes, enable/ })); });
    expect(written[written.length - 1]).toBe("\r");
    rows.splice(0, rows.length, "• Permissions updated to Full Access", "›", "gpt-6 · 85% context left");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(chip.textContent).toContain("Full Access");
  });

  it("reads the marked Codex permission from an empty idle Chat and dismisses the picker", async () => {
    submitCommand.mockClear();
    useActivityStore.setState({ busyByTab: {} });
    setReaderDraft("p", "agent-1", "unsent draft");
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, cmd: "codex", label: "Codex", scheduleTargetId: "st-1" }] } }));
    const footer = "  gpt-6 high · ~/work";
    const rows = ["› Ask Codex to do anything", footer];
    term = fakeTerminal(rows);
    registerTerminal("p:agent-1", term);
    reader(host);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_600); });
    expect(submitCommand).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_600); });
    expect(submitCommand).toHaveBeenCalledExactlyOnceWith("st-1", "/permissions");

    // The highlighted row is where Enter would go. Only the marked row is active.
    rows.splice(0, rows.length, "Update Model Permissions", "",
      "› 1. Ask for approval", "  2. Approve for me (current)", "", "Press enter to confirm or esc to go back");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(written).toEqual(["\u001b"]);
    rows.splice(0, rows.length, "› Ask Codex to do anything", footer);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(screen.getByTitle("Choose permissions — opens the session's own /permissions picker").textContent).toContain("Approve for me");
    expect(submitCommand).toHaveBeenCalledTimes(1);
  });

  it("closes Codex's permission picker with Esc and does not open it during a turn", async () => {
    submitCommand.mockClear();
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, cmd: "codex", label: "Codex", scheduleTargetId: "st-1" }] } }));
    const rows = ["›", "gpt-6 · 85% context left"];
    term = fakeTerminal(rows);
    registerTerminal("p:agent-1", term);
    reader(host);
    const chip = screen.getByTitle("Choose permissions — opens the session's own /permissions picker");
    await act(async () => { fireEvent.click(chip); });
    rows.splice(0, rows.length, "Update Model Permissions", "", "› 1. Ask for approval", "  2. Read Only", "", "Press enter to confirm or esc to go back");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    await act(async () => { fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }); });
    expect(written).toEqual(["\u001b"]);
    expect(screen.queryByRole("dialog")).toBeNull();
    rows.splice(0, rows.length, "› fix it", "Working (9s · esc to interrupt)", "›", "gpt-6 · 85% context left");
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect((chip as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(chip);
    expect(submitCommand).toHaveBeenCalledTimes(1);
  });

  it("shows a local-model tab's model without offering the driver's /model list", async () => {
    submitCommand.mockClear();
    written.length = 0;
    const local: TabEntry = {
      key: "agent-1", label: "qwen3:8b · OpenCode", cmd: "ollama", args: ["launch", "opencode"], cwd: "/p",
      kind: "local_agent", localDriver: "opencode", scheduleTargetId: "st-1", env: { [envName("LOCAL_MODEL")]: "qwen3:8b" },
    };
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [local] } }));
    invoke.mockImplementation((command: string) => Promise.resolve(command === "agent_tab_transcript" ? transcript : []));
    term = fakeTerminal([">"]);
    registerTerminal("p:agent-1", term);
    reader(host);
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    const facts = host.querySelector(".terminal-reader-facts")!;
    expect(within(facts as HTMLElement).getByText("qwen3:8b").tagName).toBe("SPAN");
    expect(within(facts as HTMLElement).queryByRole("button", { name: /qwen3|Model/ })).toBeNull();
    expect(submitCommand).not.toHaveBeenCalled();
    expect(written).toEqual([]);
  });

  it("draws no facts row in a Tabby chat: the view's own model dropdown is the one", async () => {
    const chat: TabEntry = { ...tab, assistant: { cli: "claude_local", model: "qwen3:8b" } };
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { ...state.tabsByScope, assistant: [chat] } }));
    const rows = [">", "~/p · Opus 4.1 · 85% context left"];
    term = fakeTerminal(rows);
    registerTerminal("assistant:agent-1", term);
    render(<TerminalReaderView host={host} ptyId="assistant:agent-1" scope="assistant" tabKey="agent-1" cwd="/p" visible focused />);
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(host.querySelector(".terminal-reader-facts")).toBeNull();
    expect(screen.queryByRole("button", { name: /Opus 4\.1/ })).toBeNull();
    unregisterTerminal("assistant:agent-1", term);
  });

  it("opens the session's own /model picker as a list and answers it there", async () => {
    submitCommand.mockClear();
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, scheduleTargetId: "st-1" }] } }));
    const rows = [">", "~/p (develop) · Opus 4.1 · 85% context left"];
    term = fakeTerminal(rows);
    registerTerminal("p:agent-1", term);
    reader(host);
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: "Opus 4.1" })); });
    expect(submitCommand).toHaveBeenCalledWith("st-1", "/model");
    rows.splice(0, rows.length,
      "> /model", "", "Select model", "Switch between Claude models.", "",
      "  1. Default (recommended)   Opus",
      "❯ 2. Sonnet                  Everyday tasks",
      "  3. Haiku                   Fastest",
      "", "Enter to confirm · Esc to exit");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    const list = screen.getByRole("dialog", { name: "Select model" });
    // The picker is listed once — not also as a question in the chat.
    expect(screen.queryByRole("group", { name: "Waiting for your answer" })).toBeNull();
    fireEvent.click(within(list).getByRole("button", { name: /Haiku/ }));
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(written).toEqual(["\u001b[B", "\r"]);
    rows.splice(0, rows.length, ">", "~/p (develop) · Haiku 4.5 · 85% context left");
    // Gone after the answer: a short wait for a next step (Codex's reasoning
    // level), then the list closes.
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(screen.getByRole("dialog")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Haiku 4.5" })).toBeTruthy();
  });

  it("searches a long model list and picks the first row found with Enter", async () => {
    submitCommand.mockClear();
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, scheduleTargetId: "st-1" }] } }));
    const rows = [">", "~/p (develop) · Opus 4.1 · 85% context left"];
    term = fakeTerminal(rows);
    registerTerminal("p:agent-1", term);
    reader(host);
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: "Opus 4.1" })); });
    const names = ["Default (recommended)", "Sonnet", "Haiku", "Opus 4.1", "Opus 4.5", "Sonnet 4.5", "Haiku 4.5", "Opus Plan", "Sonnet 1M", "Haiku Fast"];
    rows.splice(0, rows.length,
      "> /model", "", "Select model", "Switch between Claude models.", "",
      ...names.map((name, at) => `${at === 0 ? "❯" : " "} ${at + 1}. ${name.padEnd(24)}Note ${at + 1}`),
      "", "Enter to confirm · Esc to exit");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    const list = screen.getByRole("dialog", { name: "Select model" });
    const search = within(list).getByRole("searchbox", { name: "Search models" });
    fireEvent.change(search, { target: { value: "haiku 4" } });
    expect(within(list).getAllByRole("button", { name: /Haiku|Opus|Sonnet|Default/ }).map((b) => b.textContent)).toEqual(["7Haiku 4.5Note 7"]);
    fireEvent.change(search, { target: { value: "gemini" } });
    expect(within(list).getByText("No model matches “gemini”.")).toBeTruthy();
    fireEvent.change(search, { target: { value: "haiku" } });
    fireEvent.keyDown(search, { key: "Enter" });
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    // Haiku is row 3: two steps down from the highlighted first row.
    expect(written).toEqual(["\u001b[B", "\u001b[B", "\r"]);
  });

  it("visualizes Codex /status with remaining meters and the CLI's details", async () => {
    submitCommand.mockClear();
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, cmd: "codex", label: "Codex", scheduleTargetId: "st-1" }] } }));
    const rows = ["›", "gpt-6 · 80% context left"];
    term = fakeTerminal(rows);
    registerTerminal("p:agent-1", term);
    reader(host);
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: /^Status/ })); });
    expect(submitCommand).toHaveBeenCalledWith("st-1", "/status");
    rows.splice(0, rows.length, "/status", ">_ OpenAI Codex (v0.101.0)",
      "Model: gpt-6 (high)", "Directory: /p", "Permissions: Custom (workspace-write)",
      "Context window: 80% left (54K used / 272K)",
      "5h limit: [██████░░░░] 60% left (resets 13:45)",
      "Weekly limit: [░░░░░░░░░░] 5% left", "Session: launch-1", "›");
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    const panel = screen.getByRole("dialog", { name: "Codex status" });
    expect(within(panel).getByRole("meter", { name: "Context window" }).getAttribute("aria-valuenow")).toBe("80");
    expect(within(panel).getByRole("meter", { name: "5-hour limit" }).getAttribute("aria-valuenow")).toBe("60");
    expect(within(panel).getByRole("meter", { name: "Weekly limit" }).getAttribute("aria-valuenow")).toBe("5");
    expect(panel.textContent).toContain("Custom (workspace-write)");
    expect(panel.querySelector(".terminal-reader-status-meter.low")?.textContent).toContain("5% left");
    expect(panel.querySelector("details pre")?.textContent).toContain("Session: launch-1");
    fireEvent.click(within(panel).getByRole("button", { name: "Refresh /status" }));
    expect(submitCommand).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Codex status" })).toBeNull();
  });

  it("draws Claude's /context card as a bar, a legend and folded listings", async () => {
    submitCommand.mockClear();
    sendSteeringPrompt.mockClear();
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, scheduleTargetId: "st-1" }] } }));
    const rows = [">", "~/p (develop) · Opus 5.5 · 85% context left"];
    term = fakeTerminal(rows);
    registerTerminal("p:agent-1", term);
    reader(host);
    const box = await screen.findByRole("textbox");
    fireEvent.change(box, { target: { value: "/context" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    expect(submitCommand).toHaveBeenCalledWith("st-1", "/context");
    expect(sendSteeringPrompt).not.toHaveBeenCalled();
    rows.splice(0, rows.length, "❯ /context", "  ⎿  Context Usage",
      "     ⛁ ⛁ ⛶ ⛶   Opus 5.5", "     ⛶ ⛶ ⛶ ⛶   31.2k/1m tokens (3%)",
      "     ⛁ System tools: 19.2k tokens (1.9%)", "     ⛁ Messages: 10 tokens (0.0%)",
      "     ⛶ Free space: 935.8k (93.6%)", "     ⛝ Autocompact buffer: 33k tokens (3.3%)", "",
      "     Memory files · /memory", "     ├ ~/.claude/CLAUDE.md: 14 tokens", "     └ ~/.claude/RTK.md: 371 tokens", ">");
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    const panel = screen.getByRole("dialog", { name: "Claude context" });
    expect(panel.textContent).toContain("31.2k of 1m tokens");
    expect(panel.textContent).toContain("3% used");
    const bar = panel.querySelector(".terminal-reader-context-bar")!;
    expect(bar.getAttribute("aria-label")).toContain("System tools: 19.2k");
    // Free space is the track, not a segment; the buffer is hatched.
    expect(bar.children).toHaveLength(3);
    expect(bar.querySelector(".reserved")).not.toBeNull();
    expect(panel.querySelector(".terminal-reader-context-legend li.free")?.textContent).toContain("935.8k");
    expect(panel.querySelector(".terminal-reader-context-section summary")?.textContent).toContain("Memory files");
    expect(panel.querySelector(".terminal-reader-context-section")?.textContent).toContain("~/.claude/RTK.md");
    fireEvent.click(within(panel).getByRole("button", { name: "Refresh /context" }));
    expect(submitCommand).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Claude context" })).toBeNull();
  });

  it("shows Claude's account limits from its usage panel on the /status card", async () => {
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, scheduleTargetId: "st-1" }] } }));
    invoke.mockImplementation((command: string) => Promise.resolve(
      command === "agent_tab_transcript" ? { ...transcript, truncated: false }
        : command === "agent_usage" ? {
          agent: "claude", label: "Claude", supported: true, cached: false,
          raw: "Current session: 2% used\nCurrent week (all models): 99% used\nCurrent week (Fable): 12% used",
        }
          : []));
    term = fakeTerminal([">", "~/p (develop) · Opus 5.5 · 85% context left"]);
    registerTerminal("p:agent-1", term);
    reader(host);
    const facts = host.querySelector(".terminal-reader-facts")!;
    await waitFor(() => expect(facts.textContent).toContain("5h 98%"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Status/ })); });
    const panel = screen.getByRole("dialog", { name: "Claude status" });
    expect(within(panel).getByRole("meter", { name: "5-hour limit" }).getAttribute("aria-valuenow")).toBe("98");
    expect(within(panel).getByRole("meter", { name: "Weekly limit" }).getAttribute("aria-valuenow")).toBe("1");
    expect(within(panel).getByRole("meter", { name: "Fable weekly limit" }).getAttribute("aria-valuenow")).toBe("88");
    expect(panel.querySelector(".terminal-reader-status-meter.low")?.textContent).toContain("1% left");
  });

  it("opens /status from Codex's chat composer without sending an agent prompt or replacing busy input", async () => {
    submitCommand.mockClear();
    sendSteeringPrompt.mockClear();
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, cmd: "codex", label: "Codex", scheduleTargetId: "st-1" }] } }));
    invoke.mockImplementation((command: string) => Promise.resolve(command === "agent_tab_transcript"
      ? { ...transcript, usage: { contextLeft: 75, session: { used: 40 } } } : []));
    term = fakeTerminal(["› fix it", "Working (9s · esc to interrupt)", "›", "gpt-6 · 75% context left"]);
    registerTerminal("p:agent-1", term);
    reader(host);
    await screen.findByText(/is working…/);
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "/status" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    const panel = screen.getByRole("dialog", { name: "Codex status" });
    expect(within(panel).getAllByRole("meter")).toHaveLength(2);
    expect(within(panel).queryByRole("meter", { name: "Weekly limit" })).toBeNull();
    expect(submitCommand).not.toHaveBeenCalled();
    expect(sendSteeringPrompt).not.toHaveBeenCalled();
    expect((box as HTMLTextAreaElement).value).toBe("");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Codex status" })).toBeNull();
  });

  it("warns under Codex's chat as its recorded limits run low", async () => {
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [{ ...tab, cmd: "codex", label: "Codex" }] } }));
    invoke.mockImplementation((command: string) => Promise.resolve(command === "agent_tab_transcript"
      ? { ...transcript, usage: { session: { used: 91 }, week: { used: 30 } } } : []));
    term = fakeTerminal(["›", "gpt-6 · 75% context left"]);
    registerTerminal("p:agent-1", term);
    reader(host);
    expect(await screen.findByText("Heads up: less than 10% of your 5h limit left.")).toBeTruthy();
    expect(screen.queryByText(/of your weekly limit left/)).toBeNull();
  });

  it("shows a Claude tab's recorded limits when its usage panel has none, without Codex's warning", async () => {
    invoke.mockImplementation((command: string) => Promise.resolve(
      command === "agent_tab_transcript" ? { ...transcript, usage: { session: { used: 91 }, week: { used: 30 } } }
        : command === "agent_usage" ? { agent: "claude", label: "Claude", supported: true, cached: false, raw: "Estimated cost:        $0.0000" }
          : []));
    term = fakeTerminal([">", "~/p (develop) · Opus 5.5 · 85% context left"]);
    registerTerminal("p:agent-1", term);
    reader(host);
    const facts = host.querySelector(".terminal-reader-facts")!;
    await waitFor(() => expect(facts.textContent).toContain("5h 9%"));
    expect(facts.textContent).toContain("week 70%");
    expect(screen.queryByText(/Heads up: less than/)).toBeNull();
  });
});

describe("the Chat switch on the prompt strip", () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation(() => Promise.resolve([]));
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [tab] } }));
  });

  it("shows only when offered and flips between Reader and Terminal", async () => {
    const toggle = vi.fn();
    const { rerender } = render(
      <TerminalPromptStrip ptyId="p:agent-1" scope="p" tabKey="agent-1" background="#000" foreground="#fff" onReturnFocus={() => {}} />,
    );
    await act(async () => {});
    expect(screen.queryByRole("button", { pressed: false, name: /Chat/ })).toBeNull();
    rerender(
      <TerminalPromptStrip ptyId="p:agent-1" scope="p" tabKey="agent-1" background="#000" foreground="#fff" onReturnFocus={() => {}} reader={{ open: false, onToggle: toggle }} />,
    );
    fireEvent.click(screen.getByRole("button", { pressed: false, name: /Chat/ }));
    expect(toggle).toHaveBeenCalled();
    rerender(
      <TerminalPromptStrip ptyId="p:agent-1" scope="p" tabKey="agent-1" background="#000" foreground="#fff" onReturnFocus={() => {}} reader={{ open: true, onToggle: toggle }} />,
    );
    expect(screen.getByRole("button", { pressed: true, name: /Terminal/ })).toBeTruthy();
  });
});

describe("agentReader helpers", () => {
  beforeEach(() => localStorage.clear());

  it("keeps the session's prompts for ↑, oldest first, a repeat once", () => {
    expect(composerHistory([
      { kind: "prompt", text: "a" }, { kind: "answer", text: "x" }, { kind: "prompt", text: " a " }, { kind: "prompt", text: "b" },
    ], ["b", "c"])).toEqual(["a", "b", "c"]);
  });

  it("names a linked worktree from the path and shortens the path", () => {
    expect(worktreeOfPath(`/p/${NAMES.worktreesDir}/feat`)).toBe("feat");
    expect(worktreeOfPath("/p/.claude/worktrees/x/src")).toBe("x");
    expect(worktreeOfPath(`C:\\p\\${NAMES.projectDir}\\worktrees\\w`)).toBe("w");
    expect(worktreeOfPath("/p/worktrees/feat")).toBeUndefined();
    expect(worktreeOfPath(undefined)).toBeUndefined();
    expect(shortPath("/home/u/p/")).toBe("…/u/p");
    expect(shortPath("~/p")).toBe("~/p");
  });

  it("offers the Reader only for agents whose transcript is read", () => {
    expect(readerOffered(tab)).toBe(true);
    expect(readerOffered({ kind: "agent", cmd: "codex" })).toBe(true);
    expect(readerOffered({ kind: "agent", cmd: "gemini" })).toBe(false);
    expect(readerOffered({ kind: "local_agent", cmd: "ollama" })).toBe(false);
    expect(readerOffered({ kind: "local_agent", cmd: "ollama", localDriver: "claude" })).toBe(false);
    expect(readerOffered({ kind: "local_agent", cmd: "ollama", localDriver: "opencode" })).toBe(true);
    expect(readerOffered({ kind: "local_agent", cmd: "ollama", localLaunch: { driver: "opencode", model: "m", args: [] } })).toBe(true);
    // A resumed local OpenCode tab that kept neither field: its `cmd` names
    // the driver, the only one that runs without `ollama launch`.
    expect(readerOffered({ kind: "local_agent", cmd: "opencode" })).toBe(true);
    expect(readerOffered({ kind: "local_agent", cmd: "codex" })).toBe(false);
    expect(readerOffered({ kind: "agent", cmd: "gemini", localDriver: "opencode" })).toBe(false);
    expect(readerOffered({ kind: "shell", cmd: "bash" })).toBe(false);
    expect(readerOffered(undefined)).toBe(false);
  });

  it("reads an Antigravity tab by its folder, as OpenCode's: no launch id, no Diffs", () => {
    const agy = { ...tab, cmd: "agy", sessionId: undefined };
    expect(readerOffered(agy)).toBe(true);
    expect(readerRequest("p", agy, "/p", undefined, 60)).toMatchObject({ agent: "agy", sessionId: "", localModel: false });
    expect(changesOffered("agy")).toBe(false);
    expect(changesOffered("claude")).toBe(true);
  });

  it("builds the read like the phone bridge: root has no project, --continue has no launch floor", () => {
    expect(readerRequest("p", { ...tab, sessionId: undefined }, "/p", undefined, 60)).toBeNull();
    expect(readerRequest("root", tab, "/r", "v9", 60)).toMatchObject({ projectId: null, version: "v9", limit: 60 });
    expect(readerRequest("p", { ...tab, args: ["--continue"] }, "/p", undefined, 60)).toMatchObject({ since: null });
    expect(readerRequest("p", tab, "/p", undefined, 60)).toMatchObject({ subagent: null });
    expect(readerRequest("p", tab, "/p", undefined, 60, "sa-1")).toMatchObject({ subagent: "sa-1" });
  });

  it("reads a local-model OpenCode tab by folder from the local-model home", () => {
    const local = { kind: "local_agent" as const, cmd: "ollama", args: ["launch", "opencode"], localDriver: "opencode", launchedAt: 5, cwd: "/p" };
    expect(readerRequest("p", local, "/p", undefined, 60)).toMatchObject({
      agent: "opencode", sessionId: "", tabDir: "/p", since: 5, localModel: true,
    });
    expect(readerRequest("p", tab, "/p", undefined, 60)).toMatchObject({ localModel: false });
  });

  it("keeps what is shown when the read answers unchanged", () => {
    const shown = { available: true, entries: [], truncated: false, version: "v1" };
    expect(mergeTranscript(shown, { available: true, unchanged: true, entries: [], truncated: false })).toBe(shown);
  });

  it("remembers one choice per agent CLI; the terminal is the default", () => {
    expect(rememberedReader("claude")).toBe(false);
    rememberReader("claude", true);
    expect(rememberedReader("claude")).toBe(true);
    expect(rememberedReader("codex")).toBe(false);
    rememberReader("claude", false);
    expect(rememberedReader("claude")).toBe(false);
    // The window-wide choice it replaced seeds every CLI without its own.
    localStorage.clear();
    localStorage.setItem(storageKey("agentReader.open"), "1");
    rememberReader("codex", false);
    expect(rememberedReader("claude")).toBe(true);
    expect(rememberedReader("codex")).toBe(false);
  });

  it("picking the Reader in one pane switches every pane of that CLI only", () => {
    const { result: claude } = renderHook(() => useReaderOpen("claude", true));
    const { result: otherClaude } = renderHook(() => useReaderOpen("claude", true));
    const { result: codex } = renderHook(() => useReaderOpen("codex", true));
    const { result: gemini } = renderHook(() => useReaderOpen("gemini", false));
    act(() => useAgentReaderStore.getState().set("claude", true));
    expect(claude.current).toBe(true);
    expect(otherClaude.current).toBe(true);
    expect(codex.current).toBe(false);
    expect(gemini.current).toBe(false);
    expect(rememberedReader("claude")).toBe(true);
    act(() => useAgentReaderStore.getState().set("claude", false));
    expect(claude.current).toBe(false);
    expect(otherClaude.current).toBe(false);
  });
});

describe("the Reader's transcript watch", () => {
  let host: HTMLElement;
  beforeEach(() => {
    localStorage.clear();
    invoke.mockReset();
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [tab] } }));
    useAgentReaderStore.setState({ byAgent: {} });
    host = document.createElement("div");
    document.body.appendChild(host);
  });
  afterEach(() => {
    host.remove();
    vi.useRealTimers();
  });

  it("reads on the watch's change instead of every 2 s, and disarms it when hidden", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { _notifyTranscriptChangedForTest } = await import("../../lib/agents/transcriptWatch");
    invoke.mockImplementation((command: string) =>
      Promise.resolve(command === "agent_tab_transcript" ? { ...transcript, watched: true } : []));
    const reads = () => invoke.mock.calls.filter((call) => call[0] === "agent_tab_transcript");
    const view = render(<TerminalReaderView host={host} ptyId="p:agent-1" scope="p" tabKey="agent-1" cwd="/p" visible focused />);
    await screen.findByText("fix the parser");
    const watch = (reads()[0][1] as { watch?: string }).watch;
    expect(watch).toMatch(/^rw-/);
    const before = reads().length;
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
    expect(reads().length).toBe(before);
    await act(async () => {
      _notifyTranscriptChangedForTest(watch!);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(reads().length).toBe(before + 1);
    expect(reads()[before][1]).toEqual(expect.objectContaining({ watch, version: "v1" }));
    view.rerender(<TerminalReaderView host={host} ptyId="p:agent-1" scope="p" tabKey="agent-1" cwd="/p" visible={false} focused />);
    expect(invoke).toHaveBeenCalledWith("agent_transcript_unwatch", { watchId: watch });
  });
});
