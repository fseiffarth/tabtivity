/**
 * A helper (`tabs_helper`) in the asking tab's Reader: the same dock and list
 * as the CLI's own subagents, its own conversation through the handle, words
 * into the helper's own session (never the parent's, never Claude's agent
 * list), Stop, Terminal and End.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emit: vi.fn(() => Promise.resolve()) }));
const sendSteeringPrompt = vi.fn();
vi.mock("../../lib/shortcuts/steeringAgent", () => ({
  sendSteeringPrompt: (...args: unknown[]) => sendSteeringPrompt(...args),
  clearAgentTab: vi.fn(),
}));
const submitMessage = vi.fn((..._args: unknown[]) => Promise.resolve("p:h_aaaaaaaaaaaaaaaa"));
vi.mock("../../lib/agents/scheduledAgentInput", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/agents/scheduledAgentInput")>()),
  submitScheduledAgentMessage: (...args: unknown[]) => submitMessage(...args),
}));
const written: Array<{ id: string; text: string }> = [];
vi.mock("../../lib/terminal/terminalInput", async () => (await import("../helpers/terminalInputMock")).withAppInput({
  writePtyInput: (id: string, bytes: Uint8Array) => {
    written.push({ id, text: new TextDecoder().decode(bytes) });
    return Promise.resolve();
  },
}));

import { TerminalReaderView } from "../../components/terminal/TerminalReaderView";
import { useAgentReaderStore } from "../../stores/agents/agentReader";
import { useTabHelpersStore } from "../../stores/tabHelpers";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { setReaderDraft } from "../../lib/agents/readerDrafts";
import { clearSentPrompts } from "../../lib/agents/sentPrompts";
import { setTabMessagesWakeActive } from "../../lib/window/tabsMcp";

const TOKEN = "0123456789abcdef";
const tab: TabEntry = { key: "agent-1", id: "tab-a", label: "Claude", cmd: "claude", cwd: "/p", kind: "agent", sessionId: "launch-1", launchedAt: 1000, scheduleTargetId: "st-1" };
const session = {
  available: true, version: "s1", truncated: false, runningAgents: 1,
  entries: [
    { kind: "prompt", text: "survey the repo", at: "2026-09-30T08:00:00Z" },
    { kind: "agent", text: "write the tests", role: "codex · gpt-sol", subagent: TOKEN, at: "2026-09-30T08:00:10Z", running: true, background: true, helper: true },
    { kind: "answer", text: "Asked for a helper.", at: "2026-09-30T08:02:00Z" },
  ],
};
const conversation = { available: true, version: "h1", truncated: false, entries: [{ kind: "answer", text: "Tests are written." }] };
const live = { id: "h_aaaaaaaaaaaaaaaa", token: TOKEN, scope: "p", parentTab: "tab-a", cli: "codex", model: "gpt-sol", label: "tests", task: "write the tests", requestedAt: 1, state: "live" as const };

describe("a helper in the asking tab's Reader", () => {
  let host: HTMLElement;
  beforeEach(() => {
    localStorage.clear();
    clearSentPrompts();
    invoke.mockReset();
    submitMessage.mockClear();
    sendSteeringPrompt.mockReset();
    written.length = 0;
    invoke.mockImplementation((command: string, args?: { subagent?: string | null }) => {
      if (command !== "agent_tab_transcript") return Promise.resolve(command === "tabs_mcp_helper_end" ? live : []);
      return Promise.resolve(args?.subagent === TOKEN ? conversation : session);
    });
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [tab] } }));
    useAgentReaderStore.setState({ byAgent: {} });
    useTabHelpersStore.setState({ helpers: [live], later: [], viewing: null });
    setReaderDraft("p", "agent-1", "");
    host = document.createElement("div");
    document.body.appendChild(host);
  });
  afterEach(() => {
    setTabMessagesWakeActive(false);
    host.remove();
  });

  const open = async () => {
    render(<TerminalReaderView host={host} ptyId="p:agent-1" scope="p" tabKey="agent-1" cwd="/p" visible focused />);
    const pill = await waitFor(() => {
      const found = host.querySelector<HTMLElement>(".terminal-reader-agent-dock .terminal-reader-agent-pill:not(.done)");
      if (!found) throw new Error("no pill");
      return found;
    });
    expect(pill.textContent).toContain("write the tests");
    fireEvent.click(pill.querySelector("button") ?? pill);
    await screen.findByText("Tests are written.");
  };

  it("is a pill in the dock like the CLI's own subagents, and opens its own conversation by the handle", async () => {
    await open();
    expect(invoke).toHaveBeenCalledWith("agent_tab_transcript", expect.objectContaining({ sessionId: "launch-1", subagent: TOKEN }));
  });

  it("sends the composer's words into the helper's own session, never the parent's or Claude's agent list", async () => {
    await open();
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "also cover the edge case" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    expect(submitMessage).toHaveBeenCalledWith("h_aaaaaaaaaaaaaaaa", "also cover the edge case", { whileBusy: true });
    expect(sendSteeringPrompt).not.toHaveBeenCalled();
    expect(written.filter((w) => w.id === "p:agent-1")).toEqual([]);
  });

  it("reports the user's words to the helper as a person's input into the helper, so its rounds start over", async () => {
    setTabMessagesWakeActive(true);
    await open();
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "also cover the edge case" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    await waitFor(() => expect(submitMessage).toHaveBeenCalled());
    // The helper's own PTY, not only its asker's (`noteInputFrom` names the asker's).
    expect(invoke).toHaveBeenCalledWith("tabs_mcp_human_input", { id: "p:h_aaaaaaaaaaaaaaaa" });
  });

  it("stops the helper's turn in its own pane, ends it, and shows its raw terminal", async () => {
    await open();
    const stop = await screen.findByRole("button", { name: "Stop" });
    fireEvent.click(stop);
    await waitFor(() => expect(written).toEqual([{ id: "p:h_aaaaaaaaaaaaaaaa", text: "\u001b" }]));
    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
    expect(useTabHelpersStore.getState().viewing).toBe("h_aaaaaaaaaaaaaaaa");
    fireEvent.click(screen.getByRole("button", { name: "End" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("tabs_mcp_helper_end", { id: "h_aaaaaaaaaaaaaaaa" }));
  });

  it("marks the pill of a helper waiting on a decision, and only that one, with the decision mark and its wording", async () => {
    const asking = { ...session, entries: session.entries.map((entry) => entry.kind === "agent" ? { ...entry, decision: true } : entry) };
    invoke.mockImplementation((command: string) => Promise.resolve(command === "agent_tab_transcript" ? asking : []));
    render(<TerminalReaderView host={host} ptyId="p:agent-1" scope="p" tabKey="agent-1" cwd="/p" visible focused />);
    const pill = await waitFor(() => {
      const found = host.querySelector<HTMLElement>(".terminal-reader-agent-dock .terminal-reader-agent-pill.asking");
      if (!found) throw new Error("no marked pill");
      return found;
    });
    expect(pill.querySelector(".tab-status-mark.decision")).toBeTruthy();
    expect(pill.querySelector(".terminal-reader-working-dots")).toBeNull();
    expect(pill.getAttribute("title")).toContain("This helper waits for your answer");
  });

  it("marks nothing for a helper with no reading: the working dots stay", async () => {
    await (async () => {
      render(<TerminalReaderView host={host} ptyId="p:agent-1" scope="p" tabKey="agent-1" cwd="/p" visible focused />);
      const pill = await waitFor(() => {
        const found = host.querySelector<HTMLElement>(".terminal-reader-agent-dock .terminal-reader-agent-pill:not(.done)");
        if (!found) throw new Error("no pill");
        return found;
      });
      expect(pill.classList.contains("asking")).toBe(false);
      expect(pill.querySelector(".tab-status-mark")).toBeNull();
      expect(pill.querySelector(".terminal-reader-working-dots")).toBeTruthy();
    })();
  });

  it("types nothing once the helper has ended", async () => {
    await open();
    act(() => useTabHelpersStore.setState({ helpers: [{ ...live, state: "ended" }] }));
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "too late" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    expect(await screen.findByText("This helper has ended; it takes no more messages.")).toBeTruthy();
    expect(submitMessage).not.toHaveBeenCalled();
    expect(sendSteeringPrompt).not.toHaveBeenCalled();
    expect(within(host).queryByRole("button", { name: "End" })).toBeNull();
  });
});
