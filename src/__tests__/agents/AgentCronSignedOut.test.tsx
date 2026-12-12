import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve({})) }));
vi.mock("@tauri-apps/api/event", () => ({ emit: vi.fn(() => Promise.resolve()), listen: vi.fn(() => Promise.resolve(() => {})) }));
const openAgentSignInTab = vi.fn();
vi.mock("../../lib/agents/signInTab", () => ({ openAgentSignInTab: (...a: unknown[]) => openAgentSignInTab(...a) }));

import { AgentCronSection } from "../../components/settings/AgentCronSection";
import { useAgentCronResetStore } from "../../stores/agentCronReset";
import { useSettingsStore } from "../../stores/settings";
import type { AgentInfo } from "../../components/settings/agentTypes";
import type { Settings } from "../../types";

const codex: AgentInfo = {
  id: "codex", bin: "codex", label: "Codex", installed: true, warmup: true,
  install_cmd: "", shell: "bash", shell_kind: "bash", uninstall_cmd: "",
  install_cmd_sudo: "", uninstall_cmd_sudo: "", docs: "",
};

function arm(mode: "times" | "reset") {
  useSettingsStore.setState({
    settings: { agent_cron: { enabled: true, mode, times: ["06:00"], agents: { codex: { enabled: true } } } } as unknown as Settings,
  });
}

afterEach(() => {
  cleanup();
  openAgentSignInTab.mockReset();
  useSettingsStore.setState({ settings: null });
  useAgentCronResetStore.setState({ agents: {}, signedOut: {} });
});

describe("the scheduled warm-up row of a signed-out agent", () => {
  it("says nothing while the CLI is signed in", () => {
    arm("times");
    render(<AgentCronSection agents={[codex]} />);
    expect(screen.queryByText("Not signed in")).toBeNull();
  });

  for (const mode of ["times", "reset"] as const) {
    it(`says Not signed in with a Sign in button that opens the CLI's sign-in tab (${mode} mode)`, () => {
      arm(mode);
      useAgentCronResetStore.getState().setSignedOut("codex", true);
      render(<AgentCronSection agents={[codex]} />);
      expect(screen.getByText("Not signed in")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
      expect(openAgentSignInTab).toHaveBeenCalledTimes(1);
      expect(openAgentSignInTab.mock.calls[0].slice(0, 3)).toMatchObject(["codex", "Codex", { args: ["login", "--device-auth"] }]);
    });
  }

  it("goes away when a later warm-up starts or a login is stored", () => {
    arm("times");
    useAgentCronResetStore.getState().setSignedOut("codex", true);
    render(<AgentCronSection agents={[codex]} />);
    expect(screen.getByText("Not signed in")).toBeTruthy();
    act(() => useAgentCronResetStore.getState().setSignedOut("codex", false));
    expect(screen.queryByText("Not signed in")).toBeNull();
  });

  it("is not wiped when reset mode is left (the CLI is still signed out)", () => {
    useAgentCronResetStore.getState().setSignedOut("codex", true);
    useAgentCronResetStore.getState().patch("codex", { capable: true });
    useAgentCronResetStore.getState().clear();
    expect(useAgentCronResetStore.getState().signedOut).toEqual({ codex: true });
  });
});
