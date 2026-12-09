/**
 * The tab a model of a saved runtime other than Ollama opens, per driver
 * (`docs/local_runtimes_plan.md`, step C3): the spec the one local-model builder
 * makes with a runtime, what the tab saves and restores (the persisted block
 * with and without the runtime, old layouts untouched), the resume line of a
 * Claude Code tab on a runtime, the spawn identity, and the pane that holds
 * when the runtime was removed. The backend is mocked at `invoke`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { localLaunchTabSpec, vibeLocalTabSpec, type RuntimeTarget } from "../../lib/agents/localTabSpec";
import { listLocalDrivers } from "../../lib/agents/localDrivers";
import { MOBILE_ACCESS_KEY, envName } from "../../lib/brand";
import { readerAgent, readerOffered } from "../../lib/agents/agentReader";
import { isRestorableTab, localDriverKeyed, resumeArgsOf } from "../../stores/tabs/tabKinds";
import { isSavedTabEntry, restorableSavedTabs } from "../../stores/tabs/savedLayout";
import { restoreSavedTab, duplicateSpec } from "../../stores/tabs/tabEntries";
import { toSavedTabEntry, type TabEntry } from "../../stores/tabs";
import { tabTerminalSpawn, terminalSpawnKey } from "../../lib/terminal/terminalSpawn";
import { useProjectsStore } from "../../stores/projects";

const UUID = "11111111-2222-4333-8444-555555555555";
const rt = (over: Partial<RuntimeTarget> = {}): RuntimeTarget => ({ id: "rt-aaaa11", label: "LM Studio", resident: true, load: null, ...over });
const ctx = { defaultCwd: "/w", scope: "p1", agentRoots: [] } as Parameters<typeof restoreSavedTab>[1];

/** What the backend answers for a launch on a runtime. */
function backend(answer: { cmd: string; args: string[] }, extra: Record<string, () => unknown> = {}) {
  invoke.mockImplementation(async (name: string) => {
    if (name in extra) return extra[name]();
    if (name === "prepare_local_launch") return answer;
    if (name === "prepare_local_agent") return { vibe_home: "/state/vibe_local/rt-aaaa11.m", alias: "m" };
    return undefined;
  });
}
const called = (name: string) => invoke.mock.calls.filter(([c]) => c === name);
const asEntry = (spec: Omit<TabEntry, "key">): TabEntry => ({ ...spec, key: "local_agent-1" }) as TabEntry;

beforeEach(() => {
  invoke.mockReset();
  vi.spyOn(crypto, "randomUUID").mockReturnValue(UUID as `${string}-${string}-${string}-${string}-${string}`);
  useProjectsStore.setState({ projects: [] } as never);
});

describe("a tab on a runtime, per driver", () => {
  it("OpenCode: keyed, its line and the runtime on the tab and in the saved block, no Ollama", async () => {
    const args = ["--model", "rt-aaaa11/m"];
    backend({ cmd: "opencode", args });
    const tab = await localLaunchTabSpec("p1", "opencode", "OpenCode", "m", "/w", rt());
    expect(called("ensure_ollama_running")).toHaveLength(0);
    expect(called("prepare_local_launch")[0][1]).toEqual({ agent: "opencode", model: "m", runtimeId: "rt-aaaa11" });
    expect(tab).toMatchObject({
      label: "m · OpenCode · LM Studio",
      cmd: "opencode",
      args,
      kind: "local_agent",
      sessionId: UUID,
      localRuntime: "rt-aaaa11",
      localDriver: "opencode",
      localLaunch: { driver: "opencode", model: "m", args, runtimeId: "rt-aaaa11" },
    });
    expect(tab.env).toEqual({ [envName("LOCAL_MODEL")]: "m", [envName("TAB_UID")]: UUID });
  });

  it("Claude Code: claude itself with a plain --session-id after its line; the saved line stays plain", async () => {
    const args = ["--model", "m"];
    backend({ cmd: "claude", args });
    const tab = await localLaunchTabSpec("p1", "claude", "Claude Code", "m", "/w", rt());
    expect(tab.cmd).toBe("claude");
    expect(tab.args).toEqual([...args, "--session-id", UUID]);
    expect(tab.localLaunch).toEqual({ driver: "claude", model: "m", args, runtimeId: "rt-aaaa11" });
    expect(tab.localRuntime).toBe("rt-aaaa11");
    expect(tab.env?.[envName("TAB_UID")]).toBe(UUID);
  });

  it("Codex: no key, its line as the backend gave it, the runtime on the tab; saved only in a Mobile-access scope", async () => {
    const args = ["-c", 'model_provider="rt-aaaa11"', "--model", "m"];
    backend({ cmd: "codex", args });
    const plain = await localLaunchTabSpec("p1", "codex", "Codex", "m", "/w", rt());
    expect(plain.sessionId).toBeUndefined();
    expect(plain.args).toEqual(args);
    expect(plain.localLaunch).toBeUndefined();
    expect(plain.localRuntime).toBe("rt-aaaa11");
    useProjectsStore.setState({ projects: [{ id: "pm", [MOBILE_ACCESS_KEY]: true }] } as never);
    const mobile = await localLaunchTabSpec("pm", "codex", "Codex", "m", "/w", rt());
    expect(mobile.localLaunch).toEqual({ driver: "codex", model: "m", args, runtimeId: "rt-aaaa11" });
    expect(mobile.sessionId).toBeUndefined();
  });

  it("Mistral: no line and nothing started; the home and alias from prepare_local_agent, the runtime on the tab", async () => {
    backend({ cmd: "", args: [] });
    const tab = await vibeLocalTabSpec("p1", "m", "/w", rt());
    expect(called("ensure_ollama_running")).toHaveLength(0);
    expect(called("prepare_local_agent")[0][1]).toEqual({ model: "m", runtimeId: "rt-aaaa11" });
    expect(tab).toMatchObject({ label: "m · LM Studio", cmd: "vibe", args: [], kind: "local_agent", sessionId: UUID, localRuntime: "rt-aaaa11" });
    expect(tab.env).toMatchObject({
      VIBE_HOME: "/state/vibe_local/rt-aaaa11.m",
      VIBE_ACTIVE_MODEL: "m",
      [envName("LOCAL_MODEL")]: "m",
      [envName("TAB_UID")]: UUID,
    });
    expect(tab.localLaunch).toBeUndefined();
  });

  it("without a runtime nothing changes: Ollama is started and the call carries no runtimeId", async () => {
    backend({ cmd: "opencode", args: ["--model", "ollama/m"] });
    const tab = await localLaunchTabSpec("p1", "opencode", "OpenCode", "m", "/w");
    expect(called("ensure_ollama_running")).toHaveLength(1);
    expect(called("prepare_local_launch")[0][1]).toEqual({ agent: "opencode", model: "m" });
    expect(tab.localRuntime).toBeUndefined();
    expect(tab.label).toBe("m · OpenCode");
    expect(tab.localLaunch).not.toHaveProperty("runtimeId");
    const vibe = await vibeLocalTabSpec("p1", "m", "/w");
    expect(called("prepare_local_agent")[0][1]).toEqual({ model: "m" });
    expect(vibe.localRuntime).toBeUndefined();
  });
});

describe("loading before the launch", () => {
  const known = { state: "known", value: null } as const;

  it("loads a model known not to be in memory, after the line is prepared, and waits", async () => {
    let done = false;
    backend({ cmd: "opencode", args: ["--model", "rt-aaaa11/m"] }, {
      load_runtime_model: () => new Promise((r) => setTimeout(() => ((done = true), r(known)), 5)),
    });
    await localLaunchTabSpec("p1", "opencode", "OpenCode", "m", "/w", rt({ resident: false, load: known }));
    expect(done).toBe(true);
    expect(called("load_runtime_model")[0][1]).toEqual({ id: "rt-aaaa11", model: "m" });
    const order = invoke.mock.calls.map(([c]) => c);
    expect(order.indexOf("prepare_local_launch")).toBeLessThan(order.indexOf("load_runtime_model"));
  });

  it("does not load a resident model, one whose residency is unknown, or on a runtime that cannot", async () => {
    backend({ cmd: "opencode", args: ["--model", "rt-aaaa11/m"] });
    await localLaunchTabSpec("p1", "opencode", "OpenCode", "m", "/w", rt({ resident: true, load: known }));
    await localLaunchTabSpec("p1", "opencode", "OpenCode", "m", "/w", rt({ resident: null, load: known }));
    await localLaunchTabSpec("p1", "opencode", "OpenCode", "m", "/w", rt({ resident: false, load: { state: "unsupported", value: "no_load_api" } }));
    await localLaunchTabSpec("p1", "opencode", "OpenCode", "m", "/w", rt({ resident: false, load: null }));
    expect(called("load_runtime_model")).toHaveLength(0);
  });

  it("opens anyway when the load fails; a refused launch loads nothing", async () => {
    backend({ cmd: "claude", args: ["--model", "m"] }, { load_runtime_model: () => Promise.reject("local_runtime_load_failed") });
    const tab = await localLaunchTabSpec("p1", "claude", "Claude Code", "m", "/w", rt({ resident: false, load: known }));
    expect(tab.cmd).toBe("claude");
    invoke.mockReset();
    invoke.mockImplementation(async (name: string) => {
      if (name === "prepare_local_launch") throw "local_runtime_model_lacks_tools: no";
      return undefined;
    });
    await expect(localLaunchTabSpec("p1", "claude", "Claude Code", "m", "/w", rt({ resident: false, load: known }))).rejects.toMatch(/lacks_tools/);
    expect(called("load_runtime_model")).toHaveLength(0);
  });

  it("Mistral loads first too", async () => {
    backend({ cmd: "", args: [] });
    await vibeLocalTabSpec("p1", "m", "/w", rt({ resident: false, load: known }));
    expect(called("load_runtime_model")).toHaveLength(1);
  });
});

describe("listing the drivers of a runtime", () => {
  it("names the runtime only when asked", async () => {
    invoke.mockResolvedValue([]);
    await listLocalDrivers("m");
    await listLocalDrivers("m", "rt-aaaa11");
    expect(invoke.mock.calls).toEqual([
      ["list_local_drivers", { model: "m" }],
      ["list_local_drivers", { model: "m", runtimeId: "rt-aaaa11" }],
    ]);
  });
});

describe("resume and keyed", () => {
  it("Claude Code on a runtime is keyed, resumes on its own line and reads as Claude in the Reader", async () => {
    const args = ["--model", "m"];
    backend({ cmd: "claude", args });
    expect(localDriverKeyed("claude")).toBe(true);
    expect(localDriverKeyed("codex")).toBe(false);
    const tab = asEntry(await localLaunchTabSpec("p1", "claude", "Claude Code", "m", "/w", rt()));
    expect(resumeArgsOf(tab)).toEqual([...args, "--resume", UUID]);
    expect(isRestorableTab(tab)).toBe(true);
    expect(readerAgent(tab)).toBe("claude");
    expect(readerOffered(tab)).toBe(true);
    expect(readerOffered({ ...tab, sessionId: undefined })).toBe(false);
  });

  it("Codex on a runtime resumes nothing: the saved line, as is", async () => {
    const args = ["-c", 'model_provider="rt-aaaa11"', "--model", "m"];
    backend({ cmd: "codex", args });
    useProjectsStore.setState({ projects: [{ id: "pm", [MOBILE_ACCESS_KEY]: true }] } as never);
    const tab = asEntry(await localLaunchTabSpec("pm", "codex", "Codex", "m", "/w", rt()));
    expect(resumeArgsOf(tab)).toEqual(args);
    expect(readerOffered(tab)).toBe(false);
  });

  it("OpenCode and Mistral resume as they do on Ollama", async () => {
    backend({ cmd: "opencode", args: ["--model", "rt-aaaa11/m"] });
    const oc = asEntry(await localLaunchTabSpec("p1", "opencode", "OpenCode", "m", "/w", rt()));
    expect(resumeArgsOf(oc)).toEqual(["--model", "rt-aaaa11/m", ...resumeArgsOf({ ...oc, localLaunch: undefined })]);
    const vibe = asEntry(await vibeLocalTabSpec("p1", "m", "/w", rt()));
    expect(resumeArgsOf(vibe)).toEqual(["--continue"]);
    expect(isRestorableTab(vibe)).toBe(true);
  });
});

describe("persistence", () => {
  /** What the layout file holds: JSON, so undefined fields are gone. */
  const throughDisk = (tab: TabEntry) => JSON.parse(JSON.stringify(toSavedTabEntry(tab)));

  it("a runtime tab round-trips: the runtime, the line with its runtimeId, the same resume args", async () => {
    backend({ cmd: "claude", args: ["--model", "m"] });
    const tab = asEntry(await localLaunchTabSpec("p1", "claude", "Claude Code", "m", "/w", rt()));
    const saved = throughDisk(tab);
    expect(saved.localRuntime).toBe("rt-aaaa11");
    expect(saved.localLaunch).toEqual({ driver: "claude", model: "m", args: ["--model", "m"], runtimeId: "rt-aaaa11" });
    expect(isSavedTabEntry(saved)).toBe(true);
    expect(restorableSavedTabs([saved])).toHaveLength(1);
    const back = restoreSavedTab(saved, ctx);
    expect(back.localRuntime).toBe("rt-aaaa11");
    expect(back.localLaunch).toEqual(saved.localLaunch);
    expect(back.args).toEqual(["--model", "m", "--resume", UUID]);
    expect(back.sessionId).toBe(UUID);
  });

  it("Mistral carries its runtime in the top-level field, since it has no line", async () => {
    backend({ cmd: "", args: [] });
    const tab = asEntry(await vibeLocalTabSpec("p1", "m", "/w", rt()));
    const saved = throughDisk(tab);
    expect(saved.localLaunch).toBeUndefined();
    expect(saved.localRuntime).toBe("rt-aaaa11");
    expect(restorableSavedTabs([saved])).toHaveLength(1);
    const back = restoreSavedTab(saved, ctx);
    expect(back.localRuntime).toBe("rt-aaaa11");
    expect(back.args).toEqual(["--continue"]);
  });

  it("the backend dropping a removed runtime's line leaves the tab still saying where it ran", async () => {
    backend({ cmd: "claude", args: ["--model", "m"] });
    const saved = throughDisk(asEntry(await localLaunchTabSpec("p1", "claude", "Claude Code", "m", "/w", rt())));
    delete saved.localLaunch;
    const back = restoreSavedTab(saved, ctx);
    expect(back.localRuntime).toBe("rt-aaaa11");
    expect(back.localLaunch).toBeUndefined();
  });

  it("an Ollama tab and a layout from before carry no runtime and restore as they did", async () => {
    backend({ cmd: "opencode", args: ["--model", "ollama/m"] });
    const tab = asEntry(await localLaunchTabSpec("p1", "opencode", "OpenCode", "m", "/w"));
    const saved = throughDisk(tab);
    expect(saved).not.toHaveProperty("localRuntime");
    expect(saved.localLaunch).not.toHaveProperty("runtimeId");
    const back = restoreSavedTab(saved, ctx);
    expect(back.localRuntime).toBeUndefined();
    expect(back.localLaunch).toEqual({ driver: "opencode", model: "m", args: ["--model", "ollama/m"] });
    const old = restoreSavedTab({ key: "x", label: "Old", cmd: "claude", cwd: "/w", kind: "agent", sessionId: UUID }, ctx);
    expect(old.localRuntime).toBeUndefined();
  });

  it("takes the runtime from a file only as a short string, and only for a local-model tab", () => {
    const base = { key: "k", label: "L", cwd: "/w", sessionId: UUID };
    expect(isSavedTabEntry({ ...base, cmd: "vibe", kind: "local_agent", localRuntime: 7 })).toBe(false);
    expect(restoreSavedTab({ ...base, cmd: "vibe", kind: "local_agent", localRuntime: "x".repeat(200) }, ctx).localRuntime).toBeUndefined();
    expect(restoreSavedTab({ ...base, cmd: "vibe", kind: "local_agent", localRuntime: "" }, ctx).localRuntime).toBeUndefined();
    expect(restoreSavedTab({ ...base, cmd: "claude", kind: "agent", localRuntime: "rt-aaaa11" }, ctx).localRuntime).toBeUndefined();
    expect(restoreSavedTab({ ...base, cmd: "vibe", kind: "local_agent", localRuntime: "rt-aaaa11" }, ctx).localRuntime).toBe("rt-aaaa11");
  });

  it("a duplicate keeps the runtime and takes a key of its own", async () => {
    backend({ cmd: "claude", args: ["--model", "m"] });
    const tab = asEntry(await localLaunchTabSpec("p1", "claude", "Claude Code", "m", "/w", rt()));
    vi.mocked(crypto.randomUUID).mockReturnValue("99999999-2222-4333-8444-555555555555");
    const copy = duplicateSpec(tab);
    expect(copy.localRuntime).toBe("rt-aaaa11");
    expect(copy.args).toEqual(["--model", "m", "--session-id", "99999999-2222-4333-8444-555555555555"]);
  });
});

describe("the spawn", () => {
  const derived = { terminalCwd: "/w" };

  it("sends the runtime of a local-model tab and tells it apart from the same tab on Ollama", async () => {
    backend({ cmd: "opencode", args: ["--model", "rt-aaaa11/m"] });
    const tab = asEntry(await localLaunchTabSpec("p1", "opencode", "OpenCode", "m", "/w", rt()));
    const spawn = tabTerminalSpawn(tab, "p1", derived);
    expect(spawn.localRuntime).toBe("rt-aaaa11");
    const ollama = tabTerminalSpawn({ ...tab, localRuntime: undefined }, "p1", derived);
    expect(ollama.localRuntime).toBeNull();
    expect(terminalSpawnKey(spawn)).not.toBe(terminalSpawnKey(ollama));
    expect(terminalSpawnKey(spawn)).toBe(terminalSpawnKey(tabTerminalSpawn(tab, "p1", derived)));
  });

  it("sends none for a tab that is not a local-model tab", () => {
    const shell = { key: "s", label: "sh", cmd: "", args: [], cwd: "/w", kind: "shell", localRuntime: "rt-aaaa11" } as unknown as TabEntry;
    expect(tabTerminalSpawn(shell, "p1", derived).localRuntime).toBeNull();
  });
});
