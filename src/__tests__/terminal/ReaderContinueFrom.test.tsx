import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emit: vi.fn(() => Promise.resolve()) }));

import { TerminalReaderView } from "../../components/terminal/TerminalReaderView";
import { clearPathLinkCache } from "../../lib/terminal/pathLinks";
import { useAgentClearUndoStore } from "../../stores/agents/agentClearUndo";
import { useAgentPromptsStore } from "../../stores/agents/agentPrompts";
import { useAgentReaderStore } from "../../stores/agents/agentReader";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { continuableTurn } from "../../lib/agents/cliHandoff";
import { transcriptTurns } from "../../../mobile-web/src/terminal/transcriptTurns";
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
const NAME = "Continue in a new chat from here";

describe("Continue in a new chat from a message", () => {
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

  it("is on every timed prompt and answer and opens the dialog at that message", async () => {
    await draw();
    expect(screen.getAllByRole("button", { name: NAME })).toHaveLength(4);
    const bubble = screen.getByText("One.").closest(".terminal-reader-turn") as HTMLElement;
    fireEvent.click(within(bubble).getByRole("button", { name: NAME }));
    expect((await screen.findByTestId("handoff-from")).textContent).toContain("One.");
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("agent_cli_handoff_prepare", expect.objectContaining({ until: "answer:2026-12-04T08:00:05Z", previewOnly: true })));
  });

  it("is not offered in a remote project", async () => {
    await draw({ remote: { host: "box" } });
    expect(screen.queryAllByRole("button", { name: NAME })).toHaveLength(0);
  });

  it("leaves out commands, untimed records and prompts still sending", () => {
    expect(transcriptTurns(entries as never).filter(continuableTurn).map((turn) => turn.text)).toEqual(["first ask", "One.", "second ask", "Two."]);
    const [sending] = transcriptTurns([{ kind: "prompt", text: "x", pending: 1, sentAt: "2026-12-04T08:02:00Z" }] as never);
    expect(continuableTurn(sending)).toBe(false);
  });
});
