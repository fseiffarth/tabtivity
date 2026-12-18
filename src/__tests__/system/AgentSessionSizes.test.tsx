import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { AgentSessionSizes } from "../../components/monitoring/AgentSessionSizes";
import { useTabsStore, type TabEntry } from "../../stores/tabs";

const invokeMock = vi.mocked(invoke);

const rows = [
  { cli: "claude", bytes: 2_000_000, files: 12 },
  { cli: "codex", bytes: 1_000, files: 1 },
];

function claudeTab(scope: string): TabEntry {
  return { key: `k-${scope}`, scope, label: "Claude", cmd: "claude", kind: "agent", cwd: "/p" } as TabEntry;
}

describe("AgentSessionSizes", () => {
  beforeEach(() => {
    invokeMock.mockImplementation((command: string) =>
      Promise.resolve(command === "disk_usage_agent_sessions" ? rows : 2_000_000),
    );
    useTabsStore.setState({ tabs: [] });
  });

  afterEach(() => {
    cleanup();
    invokeMock.mockReset();
  });

  it("lists each CLI's sessions of the project, largest first", async () => {
    render(<AgentSessionSizes projectId="p1" remoteHost={null} visible />);
    await screen.findByText("Claude");
    expect(invokeMock).toHaveBeenCalledWith("disk_usage_agent_sessions", { projectId: "p1" });
    const names = screen.getAllByText(/^(Claude|Codex)$/).map((el) => el.textContent);
    expect(names).toEqual(["Claude", "Codex"]);
  });

  it("does not measure while hidden", () => {
    render(<AgentSessionSizes projectId="p1" remoteHost={null} visible={false} />);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("waits while a tab of the CLI is open in the project, not in another one", async () => {
    useTabsStore.setState({ tabs: [claudeTab("p1"), { ...claudeTab("p2"), cmd: "codex", label: "Codex" }] });
    render(<AgentSessionSizes projectId="p1" remoteHost={null} visible />);
    await screen.findByText("Claude");
    const [claudeDelete, codexDelete] = screen.getAllByRole("button", { name: /Delete/ });
    expect((claudeDelete as HTMLButtonElement).disabled).toBe(true);
    expect((codexDelete as HTMLButtonElement).disabled).toBe(false);
  });

  it("deletes one CLI's sessions only after the user confirms", async () => {
    render(<AgentSessionSizes projectId="p1" remoteHost={null} visible />);
    await screen.findByText("Claude");
    fireEvent.click(screen.getAllByRole("button", { name: /Delete/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Delete sessions" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("disk_usage_clear_agent_sessions", { projectId: "p1", cli: "claude" }),
    );
    expect(invokeMock).not.toHaveBeenCalledWith("disk_usage_clear_agent_sessions", expect.objectContaining({ cli: "codex" }));
  });
});
