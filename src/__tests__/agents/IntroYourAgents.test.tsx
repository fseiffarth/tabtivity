/**
 * The intro's Your agents page: toggle cards for the known CLIs, the rest
 * behind More agents, and logins found on this computer ticked exactly once.
 * The Agent CLIs page then shows the owned ones first.
 */
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));

import { AgentsPage } from "../../components/layout/intro/AgentsPage";
import { YourAgentsPage } from "../../components/layout/intro/YourAgentsPage";
import { AGENT_CLI_ROWS } from "../../lib/agents/agentClis";
import { useSettingsStore } from "../../stores/settings";
import type { Settings } from "../../types";

const invokeMock = vi.mocked(invoke);
const updateSettings = vi.fn(async (patch: Partial<Settings>) => {
  useSettingsStore.setState((s) => ({ settings: { ...s.settings, ...patch } as Settings }));
});

/** The page with its picks held outside, as `HowToStart` does. */
function Host({ detected, shown = true, start = [] }: { detected: string[]; shown?: boolean; start?: string[] }) {
  const [owned, setOwned] = useState<string[]>(start);
  return (
    <>
      <output>{owned.join(",")}</output>
      {shown && <YourAgentsPage owned={owned} onOwned={setOwned} detected={detected} />}
    </>
  );
}

/** Lets the queued saves land. */
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));
const owned = () => screen.getByRole("status").textContent;
const card = (name: RegExp) => screen.getByRole("button", { name });
const pressed = (name: RegExp) => card(name).getAttribute("aria-pressed");

function useSettings(settings: Partial<Settings>) {
  useSettingsStore.setState({ settings: settings as Settings, updateSettings } as never);
}

beforeEach(() => {
  localStorage.clear();
  useSettings({});
});
afterEach(async () => {
  await settle();
  cleanup();
  invokeMock.mockReset();
  updateSettings.mockClear();
});

describe("intro Your agents page", () => {
  it("offers every registry CLI once and saves a tick", async () => {
    render(<Host detected={[]} />);
    expect(screen.getAllByRole("button", { hidden: true })).toHaveLength(AGENT_CLI_ROWS.length);
    expect(updateSettings).not.toHaveBeenCalled();

    fireEvent.click(card(/^Google Antigravity/));
    expect(pressed(/^Google Antigravity/)).toBe("true");
    expect(owned()).toBe("antigravity");
    await waitFor(() =>
      expect(updateSettings).toHaveBeenCalledWith({ compact_tab_agents: ["antigravity"], default_agent_cmd: "antigravity" }),
    );
    await screen.findByText(/Google Antigravity is your default agent/);
  });

  it("ticks a found login once, also when the offer arrives late, and never again", async () => {
    const { rerender } = render(<Host detected={[]} />);
    rerender(<Host detected={["codex", "antigravity"]} />);
    expect(owned()).toBe("codex,antigravity");
    expect(card(/^Codex/).textContent).toContain("found on this computer");

    fireEvent.click(card(/^Codex/));
    fireEvent.click(card(/^Google Antigravity/));
    expect(owned()).toBe("");
    // Away and back: the unticked ones stay unticked.
    rerender(<Host detected={["codex", "antigravity"]} shown={false} />);
    rerender(<Host detected={["codex", "antigravity"]} />);
    expect(owned()).toBe("");
    await settle();
    expect(updateSettings).toHaveBeenCalledTimes(3);
    expect(useSettingsStore.getState().settings).toEqual({ compact_tab_agents: undefined, default_agent_cmd: undefined });
  });

  it("leaves a choice made before the offer arrived alone", () => {
    const { rerender } = render(<Host detected={[]} />);
    fireEvent.click(card(/^Claude/));
    rerender(<Host detected={["codex"]} />);
    expect(owned()).toBe("claude");
    fireEvent.click(card(/^Claude/));
    expect(owned()).toBe("");
  });

  it("opens More agents when a found or owned CLI is in there", () => {
    const { container } = render(<Host detected={["grok"]} />);
    expect(container.querySelector("details")?.open).toBe(true);
    expect(within(container.querySelector("details")!).getByRole("button", { name: /^Grok/ }).getAttribute("aria-pressed")).toBe("true");
  });

  it("shows a save that failed", async () => {
    updateSettings.mockRejectedValueOnce("disk full");
    render(<Host detected={[]} />);
    fireEvent.click(card(/^Codex/));
    await screen.findByText(/disk full/);
  });
});

describe("intro Agent CLIs page with owned agents", () => {
  const agent = (id: string, label: string, bin = id) => ({
    id, label, bin, install_cmd: `install ${id}`, shell_kind: "bash", docs: "", installed: true,
  });

  beforeEach(() => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "list_agents")
        return [agent("claude", "Claude"), agent("codex", "Codex"), agent("kiro", "Kiro", "kiro-cli"), agent("cursor-agent", "Cursor")];
      if (cmd === "agent_logins") return [{ id: "kiro", shared: false }, { id: "cursor-agent", shared: true, signed_in: false }];
      return null;
    });
  });

  const chips = async () => within(await screen.findByRole("group", { name: "Choose an agent" })).getAllByRole("button");

  it("lists the owned ones first and opens on the first when no default is set", async () => {
    render(<AgentsPage onClose={() => {}} owned={["kiro", "codex"]} />);
    const row = await chips();
    expect(row.map((c) => c.textContent)).toEqual(["Kiro", "Codex", "Claude"]);
    expect(row[0].getAttribute("aria-pressed")).toBe("true");
    // No login command of its own, and a login that holds per project.
    await screen.findByText(/Sign in now starts Kiro itself/);
    await screen.findByText(/Kiro keeps its sign-in per project/);
    screen.getByRole("button", { name: "Sign in now (kiro-cli)" });
  });

  it("opens on the default when it is a chip and names a CLI's own login command", async () => {
    useSettings({ default_agent_cmd: "cursor-agent" });
    render(<AgentsPage onClose={() => {}} owned={["codex", "cursor-agent"]} />);
    expect((await chips())[1].getAttribute("aria-pressed")).toBe("true");
    await screen.findByText(/Sign in now runs Cursor's own login command/);
    screen.getByRole("button", { name: "Sign in now (cursor-agent login)" });
    expect(screen.queryByText(/keeps its sign-in per project/)).toBeNull();
  });
});
