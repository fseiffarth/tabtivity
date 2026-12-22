/**
 * Manage CLIs when the install sandbox cannot start: the run is refused with
 * the reason (the marker is not shown) and one button, Run in a terminal tab,
 * which asks the backend for the install line (a removal asks for the removal)
 * and types it into a root terminal. An ordinary failure shows as it is.
 */
import { afterEach, describe, it, expect, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
const runInstallInTab = vi.fn();
vi.mock("../../lib/installCommand", async (orig) => ({
  ...(await orig<typeof import("../../lib/installCommand")>()),
  runInstallInTab: (...a: unknown[]) => runInstallInTab(...a),
}));

import { AgentsPanel } from "../../components/settings/AgentsPanel";
import { INSTALL_FENCE_UNAVAILABLE } from "../../lib/agents/agentFence";
import { resetInstallRuns } from "../../stores/installRuns";

const REASON = "Install sandbox: bubblewrap is unavailable, so nothing was installed.";

const agent = {
  id: "gemini",
  label: "Gemini",
  bin: "gemini",
  install_cmd: "npm install -g gemini",
  shell: "bash",
  shell_kind: "bash",
  uninstall_cmd: "npm uninstall -g gemini",
  install_cmd_sudo: "",
  uninstall_cmd_sudo: "",
  docs: "https://example.invalid",
  installed: true,
  warmup: true,
};

function backend(failures: Record<string, string>) {
  vi.mocked(invoke).mockImplementation((cmd: string) => {
    if (cmd === "list_agents") return Promise.resolve([agent]);
    if (cmd === "node_runtime_status") return Promise.resolve({ npm: true, version: "v24.1.0", too_old: false, min_major: 24 });
    if (cmd in failures) return Promise.reject(failures[cmd]);
    if (cmd === "agent_install_terminal_command") return Promise.resolve("env HOME='/r' sh -c 'the line'");
    return Promise.resolve(null);
  });
}

afterEach(() => {
  cleanup();
  runInstallInTab.mockReset();
  resetInstallRuns();
  vi.mocked(invoke).mockReset();
});

describe("Manage CLIs with no install sandbox", () => {
  it("shows the reason and runs the install line in a terminal tab", async () => {
    backend({ install_agent: `${INSTALL_FENCE_UNAVAILABLE} ${REASON}` });
    render(<AgentsPanel onBack={() => {}} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Reinstall$/ }));
    expect(await screen.findByText(REASON)).toBeTruthy();
    expect(screen.queryByText(new RegExp(INSTALL_FENCE_UNAVAILABLE))).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Run in a terminal tab" }));
    await waitFor(() =>
      expect(runInstallInTab).toHaveBeenCalledWith("Install Gemini", "env HOME='/r' sh -c 'the line'", "bash"),
    );
    expect(invoke).toHaveBeenCalledWith("agent_install_terminal_command", { id: "gemini", action: null });
  });

  it("offers no terminal tab for an ordinary failure", async () => {
    backend({ install_agent: "npm error code EACCES" });
    render(<AgentsPanel onBack={() => {}} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Reinstall$/ }));
    expect(await screen.findByText("npm error code EACCES")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Run in a terminal tab" })).toBeNull();
  });
});

describe("Manage CLIs on a CLI with no one-line installer here", () => {
  it("offers no reinstall, which would only remove it", async () => {
    vi.mocked(invoke).mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "list_agents" ? [{ ...agent, install_cmd: "", uninstall_cmd: "" }] : null),
    );
    render(<AgentsPanel onBack={() => {}} onClose={() => {}} />);
    expect(await screen.findByRole("button", { name: /^Remove$/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Reinstall$/ })).toBeNull();
  });
});
