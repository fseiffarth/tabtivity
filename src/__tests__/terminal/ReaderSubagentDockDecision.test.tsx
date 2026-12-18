/**
 * The Subagents list row of a helper waiting on the user's decision carries the
 * decision mark and wording beside the running dots of the others.
 */
import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(null) }));

import { ReaderSubagentDock } from "../../components/terminal/ReaderSubagentDock";
import type { DockAgent } from "../../lib/agents/subagentDock";

const agent = (key: string, over: Partial<DockAgent> = {}): DockAgent => ({ key, token: key, task: `task ${key}`, role: "codex", atWork: true, helper: true, ...over });

function dock(agents: DockAgent[]) {
  return render(<ReaderSubagentDock agents={agents} earlier={0} active listOpen onListOpen={() => {}} listId="list" onPick={() => {}} onEarlier={() => {}} />);
}

describe("the Subagents list", () => {
  it("marks the row of a helper waiting on the user, and no other", () => {
    const { container } = dock([agent("a", { waiting: true }), agent("b"), agent("c", { atWork: false })]);
    const rows = [...container.querySelectorAll<HTMLElement>(".terminal-reader-subagent-list button")];
    const row = (task: string) => rows.find((r) => r.textContent?.includes(task))!;
    expect(row("task a").classList.contains("asking")).toBe(true);
    expect(row("task a").querySelector(".tab-status-mark.decision")).toBeTruthy();
    expect(row("task a").querySelector(".terminal-reader-working-dots")).toBeNull();
    expect(row("task a").getAttribute("title")).toContain("This helper waits for your answer");
    expect(row("task b").classList.contains("asking")).toBe(false);
    expect(row("task b").querySelector(".terminal-reader-working-dots")).toBeTruthy();
    expect(row("task c").classList.contains("asking")).toBe(false);
  });
});
