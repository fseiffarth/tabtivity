import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RewindResult, RewindTarget } from "../../../mobile-web/src/terminal/rewind";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emit: vi.fn(() => Promise.resolve()) }));

const { walk, sent } = vi.hoisted(() => ({
  walk: vi.fn<(driver: unknown, target: RewindTarget) => Promise<RewindResult>>(),
  sent: vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
}));
vi.mock("../../../mobile-web/src/terminal/rewind/index", () => ({ rewindWalk: () => walk }));
vi.mock("../../lib/shortcuts/steeringAgent", async (original) => ({
  ...(await original<typeof import("../../lib/shortcuts/steeringAgent")>()),
  sendSteeringPrompt: (...args: unknown[]) => sent(...args),
}));
vi.mock("../../../mobile-web/src/terminal/subagentInput", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/terminal/subagentInput")>()),
  viewSession: () => Promise.resolve(true),
}));

import { TerminalReaderView } from "../../components/terminal/TerminalReaderView";
import { clearPathLinkCache } from "../../lib/terminal/pathLinks";
import { useAgentClearUndoStore } from "../../stores/agents/agentClearUndo";
import { useActivityStore } from "../../stores/activity";
import { useAgentPromptsStore } from "../../stores/agents/agentPrompts";
import { useAgentReaderStore } from "../../stores/agents/agentReader";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import type { ProjectEntry } from "../../types";

const tab: TabEntry = { key: "agent-1", label: "Claude", cmd: "claude", cwd: "/p", kind: "agent", sessionId: "s-1", scheduleTargetId: "t-1", launchedAt: 1000 };
const entries = [
  { kind: "prompt", text: "first ask", at: "2026-12-04T08:00:00Z" },
  { kind: "answer", text: "One.", at: "2026-12-04T08:00:05Z" },
  { kind: "prompt", text: "/model opus", at: "2026-12-04T08:00:30Z" },
  { kind: "answer", text: "Untimed." },
  { kind: "prompt", text: "second ask", at: "2026-12-04T08:01:00Z" },
  { kind: "answer", text: "Two.", at: "2026-12-04T08:01:05Z" },
];
const NAME = "Edit and send again from here";

describe("Editing an earlier message", () => {
  let host: HTMLElement;
  const draw = async (project: object = {}) => {
    useProjectsStore.setState({ projects: [{ id: "p", name: "P", directory: "/p", local_file: "/p/project.json", ...project } as unknown as ProjectEntry] });
    useTabsStore.setState((state) => ({ ...state, scope: "p", tabsByScope: { p: [tab] } }));
    render(<TerminalReaderView host={host} ptyId="p:agent-1" scope="p" tabKey="agent-1" cwd="/p" visible focused />);
    await screen.findByText("Two.");
  };
  beforeEach(() => {
    localStorage.clear();
    clearPathLinkCache();
    invoke.mockReset();
    sent.mockClear();
    walk.mockReset();
    walk.mockResolvedValue({ ok: true });
    invoke.mockImplementation((command: string) => {
      if (command === "agent_tab_transcript") return Promise.resolve({ available: true, version: "v1", truncated: false, entries });
      if (command === "list_agents") return Promise.resolve([{ bin: "claude", label: "Claude Code", installed: true }]);
      if (command === "agent_cli_handoff_prepare") return Promise.resolve({ preview: { entries: 2, total: 2, truncated: false, firstRequest: true, changedFiles: 0, notes: false, later: 4 }, file: null });
      return Promise.resolve([]);
    });
    useAgentReaderStore.setState({ byAgent: {} });
    useAgentClearUndoStore.setState({ cleared: {}, marks: {} });
    useAgentPromptsStore.setState({ byProject: {}, historyByProject: {}, linksByProject: {}, loading: {} });
    host = document.createElement("div");
    document.body.appendChild(host);
  });
  afterEach(() => {
    cleanup();
    host.remove();
    useProjectsStore.setState({ projects: [] });
  });

  const box = () => document.querySelector<HTMLTextAreaElement>(".terminal-reader-composer textarea")!;
  const editFirst = async (words: string) => {
    await draw();
    fireEvent.change(box(), { target: { value: "half a thought" } });
    fireEvent.click(screen.getAllByRole("button", { name: NAME })[0]);
    await waitFor(() => expect(box().value).toBe("first ask"));
    fireEvent.change(box(), { target: { value: words } });
  };

  it("is on the prompts only, slash commands left out", async () => {
    await draw();
    expect(screen.getAllByRole("button", { name: NAME })).toHaveLength(2);
  });

  it("goes back before the prompt, sends the edited words and drops the later turns", async () => {
    await editFirst("first ask, better");
    expect(walk).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent).toHaveBeenCalled());
    expect(walk.mock.calls[0][1]).toEqual({ text: "first ask", later: ["/model opus", "second ask"] });
    expect(sent.mock.calls[0][1]).toBe("first ask, better");
    await waitFor(() => expect(screen.queryByText("Two.")).toBeNull());
    await waitFor(() => expect(box().value).toBe("half a thought"));
  });

  it("sends nothing when the CLI did not go back", async () => {
    walk.mockResolvedValue({ ok: false, reason: "stuck" });
    await editFirst("first ask, better");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(/Could not tell where/);
    expect(sent).not.toHaveBeenCalled();
    expect(box().value).toBe("first ask, better");
    expect(screen.getByText("Two.")).toBeTruthy();
  });

  it("does not walk while the agent works", async () => {
    await editFirst("first ask, better");
    act(() => useActivityStore.setState((state) => ({ busyByTab: { ...state.busyByTab, "p:agent-1": true } })));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(/at work or asks something/);
    expect(walk).not.toHaveBeenCalled();
    act(() => useActivityStore.setState({ busyByTab: {} }));
  });

  it("Cancel brings the draft back", async () => {
    await editFirst("other words");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(box().value).toBe("half a thought"));
    expect(walk).not.toHaveBeenCalled();
  });
});
