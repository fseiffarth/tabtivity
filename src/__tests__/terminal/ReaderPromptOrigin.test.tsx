import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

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
import type { ProjectEntry } from "../../types";

const tab: TabEntry = { key: "agent-1", label: "Claude", cmd: "claude", cwd: "/p", kind: "agent", sessionId: "s-1", scheduleTargetId: "t-1", launchedAt: 1000 };
const sent = (message: string, sent_at: string, extra: object = {}) =>
  ({ id: sent_at, message, created_at: sent_at, sent_at, tab_label: "Claude", tab_id: "s-1", ...extra });

describe("the Chat's prompt origin marks", () => {
  let host: HTMLElement;
  beforeEach(() => {
    localStorage.clear();
    clearPathLinkCache();
    invoke.mockReset();
    invoke.mockImplementation((command: string) => {
      if (command === "agent_tab_transcript") {
        return Promise.resolve({
          available: true, version: "v1", truncated: false,
          entries: [
            { kind: "prompt", text: "from the desk", at: "2026-12-04T08:00:00Z" },
            { kind: "answer", text: "One.", at: "2026-12-04T08:00:05Z" },
            { kind: "prompt", text: "from the phone", at: "2026-12-04T08:01:00Z" },
            { kind: "answer", text: "Two.", at: "2026-12-04T08:01:05Z" },
            { kind: "prompt", text: "from nowhere known", at: "2026-12-04T08:02:00Z" },
            { kind: "answer", text: "Three.", at: "2026-12-04T08:02:05Z" },
          ],
        });
      }
      if (command === "agent_prompt_history_list") {
        return Promise.resolve([
          sent("from the desk", "2026-12-04T08:00:00Z"),
          sent("from the phone", "2026-12-04T08:01:00Z", { phone_device: "phone-a", phone_name: "Pixel 9" }),
        ]);
      }
      return Promise.resolve([]);
    });
    useProjectsStore.setState({ projects: [{ id: "p", name: "P", directory: "/p", local_file: "/p/project.json" } as unknown as ProjectEntry] });
    useAgentReaderStore.setState({ byAgent: {} });
    useAgentClearUndoStore.setState({ cleared: {}, marks: {} });
    useAgentPromptsStore.setState({ byProject: {}, historyByProject: {}, linksByProject: {}, loading: {} });
    host = document.createElement("div");
    document.body.appendChild(host);
  });
  afterEach(() => {
    host.remove();
    useProjectsStore.setState({ projects: [] });
  });

  it("marks a desktop prompt, names the phone of a phone prompt, and leaves an unknown one bare", async () => {
    useTabsStore.setState((state) => ({ ...state, scope: "p", tabsByScope: { p: [tab] } }));
    render(<TerminalReaderView host={host} ptyId="p:agent-1" scope="p" tabKey="agent-1" cwd="/p" visible focused />);
    await screen.findByText("Three.");
    const markOf = (text: string) => screen.getByText(text).closest(".terminal-reader-turn")?.querySelector(".terminal-reader-origin");
    await waitFor(() => expect(markOf("from the phone")?.getAttribute("title")).toBe("Sent from Pixel 9"));
    expect(markOf("from the desk")?.getAttribute("title")).toBe("Sent from the desktop");
    expect(markOf("from nowhere known")).toBeFalsy();
  });
});
