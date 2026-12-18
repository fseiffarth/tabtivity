import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emit: vi.fn(() => Promise.resolve()) }));

import { TerminalReaderView } from "../../components/terminal/TerminalReaderView";
import { clearPathLinkCache } from "../../lib/terminal/pathLinks";
import { useAgentClearUndoStore } from "../../stores/agents/agentClearUndo";
import { useAgentReaderStore } from "../../stores/agents/agentReader";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import type { ProjectEntry } from "../../types";

const localTab: TabEntry = { key: "agent-1", label: "qwen3", cmd: "opencode", cwd: "/p", kind: "local_agent", localDriver: "opencode", launchedAt: 1000 };
const cloudTab: TabEntry = { key: "agent-1", label: "Claude", cmd: "claude", cwd: "/p", kind: "agent", sessionId: "s-1", launchedAt: 1000 };

describe("the Chat's thinking of a local model", () => {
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
            { kind: "prompt", text: "why?", at: "2026-11-24T08:00:00Z" },
            { kind: "thinking", text: "The user asks why.", at: "2026-11-24T08:00:01Z" },
            { kind: "step", role: "read", text: "slides/a.tex", at: "2026-11-24T08:00:02Z" },
            { kind: "step", role: "edit", text: "comments.txt", at: "2026-11-24T08:00:03Z", error: true },
            { kind: "answer", text: "Because.", at: "2026-11-24T08:00:05Z" },
          ],
        });
      }
      return Promise.resolve([]);
    });
    useProjectsStore.setState({ projects: [{ id: "p", name: "P", directory: "/p", local_file: "/p/project.json" } as unknown as ProjectEntry] });
    useAgentReaderStore.setState({ byAgent: {} });
    useAgentClearUndoStore.setState({ cleared: {}, marks: {} });
    host = document.createElement("div");
    document.body.appendChild(host);
  });
  afterEach(() => {
    host.remove();
    useProjectsStore.setState({ projects: [] });
  });

  const mount = (tab: TabEntry) => {
    useTabsStore.setState((state) => ({ ...state, scope: "p", tabsByScope: { p: [tab] } }));
    return render(<TerminalReaderView host={host} ptyId="p:agent-1" scope="p" tabKey="agent-1" cwd="/p" visible focused />);
  };

  it("asks for a local-model tab's thinking and keeps it in the turn's work block, above the answer", async () => {
    mount(localTab);
    await screen.findByText("Because.");
    expect(invoke).toHaveBeenCalledWith("agent_tab_transcript", expect.objectContaining({ localModel: true, thinking: true }));
    const block = document.querySelector("section.work-block");
    expect(block).not.toBeNull();
    // Done: folded to its header.
    expect(block?.classList.contains("open")).toBe(false);
    fireEvent.click(within(block as HTMLElement).getByRole("button", { name: /Worked/u }));
    // The reasoning rides on the call it led to, folded until that row opens.
    const thought = within(block as HTMLElement).getByLabelText("Thought").closest("li");
    expect(thought?.textContent).toContain("slides/a.tex");
    expect(thought?.textContent).not.toContain("The user asks why.");
    fireEvent.click(within(thought as HTMLElement).getByRole("button", { name: "Show detail" }));
    expect(thought?.textContent).toContain("The user asks why.");
    // In its place in the turn: after the prompt, before the answer, which
    // stays a bubble of its own.
    const answer = screen.getByText("Because.").closest(".terminal-reader-turn");
    expect(answer && block && (block.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    expect(block?.closest(".terminal-reader-turn")).toBeNull();
  });

  it("asks for it in Tabby's OpenCode chat, a plain agent tab on a local model", async () => {
    mount({ ...localTab, kind: "agent", localDriver: undefined, sessionId: "s-1", assistant: { cli: "opencode_local", model: "qwen3:8b" } });
    await screen.findByText("Because.");
    expect(invoke).toHaveBeenCalledWith("agent_tab_transcript", expect.objectContaining({ agent: "opencode", localModel: true, thinking: true }));
    expect(document.querySelector("section.work-block")).not.toBeNull();
  });

  it("sums the turn's tool calls up in the block's header and lists them when opened", async () => {
    mount(localTab);
    await screen.findByText("Because.");
    const blocks = document.querySelectorAll("section.work-block");
    expect(blocks).toHaveLength(1);
    const block = blocks[0] as HTMLElement;
    const head = block.querySelector(".work-block-head")?.textContent ?? "";
    expect(head).toContain("Worked 2s");
    expect(head).toContain("2 tool calls");
    expect(head).toContain("1 failed");
    fireEvent.click(within(block).getByRole("button", { name: /Worked/u }));
    const rows = [...block.querySelectorAll(".work-block-item:not(.thinking) .work-block-row")].map((row) => row.textContent);
    // The read carries the reasoning, so it opens (▸).
    expect(rows).toEqual(["Readslides/a.tex▸", "Editedcomments.txtfailed"]);
    expect(block.querySelector(".work-block-item.error")).not.toBeNull();
    // Expand all opens the reasoning too; Collapse all folds it again.
    fireEvent.click(within(block).getByRole("button", { name: "Expand all" }));
    expect(block.textContent).toContain("The user asks why.");
    fireEvent.click(within(block).getByRole("button", { name: "Collapse all" }));
    expect(block.textContent).not.toContain("The user asks why.");
  });

  it("asks a cloud tab's read for its steps too", async () => {
    mount(cloudTab);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("agent_tab_transcript", expect.objectContaining({ localModel: false, thinking: true })));
  });
});
