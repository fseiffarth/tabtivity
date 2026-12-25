/**
 * The Your agents answer as a settings patch: owned CLIs become quick picks
 * and the first one the default, while a list or default the user set
 * elsewhere only ever gains or loses the ticked id, or stays.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));

import { applyAgentPicks, planAgentPicks, readAgentPickMarks, type AgentPickMarks } from "../../components/layout/intro/agentPicks";
import { useSettingsStore } from "../../stores/settings";
import type { Settings } from "../../types";

type Picks = Pick<Settings, "compact_tab_agents" | "default_agent_cmd">;

/** Runs the answers in order, each on what the one before left behind. */
function run(start: Picks, answers: string[][], marks: AgentPickMarks = {}, before: string[] = []): Picks {
  let settings = start;
  for (const owned of answers) {
    const plan = planAgentPicks(settings, marks, before, owned);
    settings = { ...settings, ...plan.patch };
    marks = plan.marks;
    before = owned;
  }
  return settings;
}

describe("planAgentPicks quick picks", () => {
  it("replaces a never-customised list with the owned agents", () => {
    expect(run({}, [["codex"], ["codex", "opencode"]]).compact_tab_agents).toEqual(["codex", "opencode"]);
  });

  it("goes back to the default when everything is unticked again", () => {
    const end = run({}, [["codex"], ["codex", "vibe"], ["vibe"], []]);
    expect(end.compact_tab_agents).toBeUndefined();
    expect(end.default_agent_cmd).toBeUndefined();
    // Cleared by key, so the store sends the reset.
    const plan = planAgentPicks({ compact_tab_agents: ["codex"] }, { quickPicks: ["codex"] }, ["codex"], []);
    expect("compact_tab_agents" in plan.patch).toBe(true);
  });

  it("only adds to and removes from a customised list", () => {
    expect(run({ compact_tab_agents: ["gemini", "aider"] }, [["codex"]]).compact_tab_agents).toEqual(["gemini", "aider", "codex"]);
    expect(run({ compact_tab_agents: ["gemini", "aider"] }, [["codex"], []]).compact_tab_agents).toEqual(["gemini", "aider"]);
    expect(run({ compact_tab_agents: [] }, [["codex"], []]).compact_tab_agents).toEqual([]);
  });

  it("treats a list changed elsewhere since as customised", () => {
    const marks = { quickPicks: ["codex"] };
    expect(run({ compact_tab_agents: ["codex", "opencode"] }, [["codex", "vibe"]], marks, ["codex"]).compact_tab_agents)
      .toEqual(["codex", "opencode", "vibe"]);
  });

  it("knows an entry saved by its binary", () => {
    expect(planAgentPicks({ compact_tab_agents: ["agy"] }, {}, [], ["antigravity"]).patch).not.toHaveProperty("compact_tab_agents");
    expect(run({ compact_tab_agents: ["agy", "codex"] }, [[]], {}, ["antigravity"]).compact_tab_agents).toEqual(["codex"]);
  });
});

describe("planAgentPicks default agent", () => {
  it("sets an unset default to the first pick and keeps it while it is owned", () => {
    expect(run({}, [["antigravity"]]).default_agent_cmd).toBe("antigravity");
    expect(run({}, [["codex"], ["codex", "claude"]]).default_agent_cmd).toBe("codex");
  });

  it("moves its own default on when that agent is unticked", () => {
    expect(run({}, [["codex"], ["codex", "vibe"], ["vibe"]]).default_agent_cmd).toBe("vibe");
  });

  it("never touches a default the user set", () => {
    expect(run({ default_agent_cmd: "gemini" }, [["codex"], []]).default_agent_cmd).toBe("gemini");
    expect(run({ default_agent_cmd: "codex" }, [["codex"], []]).default_agent_cmd).toBe("codex");
    // Set by this page once, picked anew elsewhere since.
    expect(run({ default_agent_cmd: "gemini" }, [[]], { defaultAgent: "codex" }, ["codex"]).default_agent_cmd).toBe("gemini");
  });
});

describe("applyAgentPicks", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => useSettingsStore.setState({ settings: null } as never));

  it("runs quick clicks one after the other on the live settings", async () => {
    // A store whose write only lands a moment later.
    const updateSettings = vi.fn(async (patch: Partial<Settings>) => {
      await new Promise((r) => setTimeout(r, 1));
      useSettingsStore.setState((s) => ({ settings: { ...s.settings, ...patch } as Settings }));
    });
    useSettingsStore.setState({ settings: { compact_tab_agents: ["aider"] } as Settings, updateSettings } as never);
    await Promise.all([applyAgentPicks([], ["codex"]), applyAgentPicks(["codex"], ["codex", "vibe"])]);
    expect(useSettingsStore.getState().settings?.compact_tab_agents).toEqual(["aider", "codex", "vibe"]);
    expect(readAgentPickMarks()).toEqual({ asked: true, defaultAgent: "codex" });
  });

  it("rejects a failed write, claims nothing and goes on with the next", async () => {
    const updateSettings = vi.fn(async () => {}).mockRejectedValueOnce("disk full");
    useSettingsStore.setState({ settings: {} as Settings, updateSettings } as never);
    await expect(applyAgentPicks([], ["codex"])).rejects.toBe("disk full");
    expect(readAgentPickMarks()).toEqual({});
    await applyAgentPicks(["codex"], ["codex", "vibe"]);
    expect(updateSettings).toHaveBeenLastCalledWith({ compact_tab_agents: ["codex", "vibe"], default_agent_cmd: "codex" });
  });
});
