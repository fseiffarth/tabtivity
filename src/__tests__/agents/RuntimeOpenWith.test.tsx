/**
 * "Open with …" on a runtime model row (`docs/local_runtimes_plan.md`, U4, step
 * C3): the fly-out of the agents that can drive a model on a saved runtime
 * other than Ollama, in the header dropdown's runtime block and in the
 * runtime's Models-view tab. The backend is mocked at `invoke`.
 *
 *  - the list is the runtime's own `list_local_drivers` answer, read when the
 *    fly-out opens and not before;
 *  - an agent that cannot run there is shown disabled beside its reason;
 *  - a pick opens the tab in the window's current scope with `runtimeId` on the
 *    `prepare_*` call, `localRuntime` on the tab and the model loaded first when
 *    it was not resident and the runtime can;
 *  - a Local models only project and a model switched off in the root console
 *    disable the button, with the reason as its title;
 *  - a runtime that is down has no rows, so no fly-out, and nothing is started.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, act, waitFor, within } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../components/settings/AgentsPanel", () => ({ AgentsPanel: () => <div /> }));
vi.mock("../../components/settings/OllamaPanel", () => ({ OllamaPanel: () => <div /> }));
vi.mock("../../components/skills/SkillsLibraryView", () => ({ SkillsLibraryView: () => <div /> }));
vi.mock("../../components/agents/CliOverviewView", () => ({ CliOverviewBody: () => <div /> }));
vi.mock("../../components/tabs/TabPane", () => ({ TabPane: () => null }));

import { invoke } from "@tauri-apps/api/core";
import { RootOverlayHost } from "../../components/layout/RootOverlay";
import { LocalModelMenu } from "../../components/layout/LocalModelMenu";
import { useModelsOverlayStore } from "../../stores/modelsOverlay";
import { __resetLocalRuntimesForTests } from "../../stores/localRuntimes";
import { useRootOverlayStore } from "../../stores/rootOverlay";
import { useSettingsStore } from "../../stores/settings";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore } from "../../stores/tabs";
import { useHeaderHoverMenuStore } from "../../stores/headerHoverMenu";
import { resetOllamaStatusPoller } from "../../lib/ollamaStatus";
import { resetOllamaAutoload } from "../../stores/agents/ollamaAutoload";
import { __resetOllamaActivityForTests } from "../../stores/agents/ollamaActivity";
import { resetAgentVersionNotice } from "../../stores/agents/agentVersionNotice";
import { envName } from "../../lib/brand";
import type { LocalRuntimeInfo, LocalRuntimeProbe, RuntimeModelList } from "../../types";
import type { LocalDriverInfo } from "../../lib/agents/localDrivers";

const invokeMock = vi.mocked(invoke);
const calls = (cmd: string) => invokeMock.mock.calls.filter(([c]) => c === cmd);

const UUID = "11111111-2222-4333-8444-555555555555";

const runtime: LocalRuntimeInfo = {
  id: "rt-aaaa11",
  kind: "lmstudio",
  label: null,
  baseUrl: "http://127.0.0.1:1234",
  listenerUid: null,
  remote: false,
  status: "ok",
  problem: null,
};

const probeOk: LocalRuntimeProbe = {
  engine: { state: "known", value: { engine: "lmstudio", version: "0.4.1" } },
  endpoints: { state: "known", value: { chat: "present", responses: "present", messages: "present", infill: "absent" } },
  modelCount: { state: "known", value: 2 },
};

const modelList = (load: RuntimeModelList["load"] = { state: "known", value: null }): RuntimeModelList => ({
  models: {
    state: "known",
    value: [
      { id: "qwen3-coder", size: 4_000_000_000, contextLength: 32768 },
      { id: "llama-3.2-3b", size: null, contextLength: null },
    ],
  },
  resident: { state: "known", value: ["qwen3-coder"] },
  load,
  removable: { state: "unsupported", value: "no_delete_api" },
});

const driver = (id: string, label: string, over: Partial<LocalDriverInfo> = {}): LocalDriverInfo => ({
  id,
  label,
  available: true,
  needs_tools_unsupported: false,
  heavy_harness: false,
  ...over,
});

const driverRows = (): LocalDriverInfo[] => [
  driver("opencode", "OpenCode"),
  driver("pi", "Pi", { available: false, reason: "not_offered_on_runtime" }),
  driver("claude", "Claude Code", { heavy_harness: true }),
  driver("codex", "Codex", { available: false, reason: "needs_responses_api", heavy_harness: true }),
  driver("droid", "Droid", { available: false, reason: "not_offered_on_runtime" }),
  driver("openclaw", "OpenClaw", { available: false, reason: "not_offered_on_runtime" }),
  driver("cline", "Cline", { available: false, reason: "not_installed" }),
  driver("vibe", "Mistral (vibe)"),
];

let saved: LocalRuntimeInfo[] = [];
let list: RuntimeModelList | string = modelList();
let drivers: LocalDriverInfo[] | string = driverRows();
const defaultLaunch = (args: Record<string, unknown>): unknown => {
  const model = args.model as string;
  switch (args.agent) {
    case "opencode":
      return { cmd: "opencode", args: ["--model", `${args.runtimeId}/${model}`] };
    case "claude":
      return { cmd: "claude", args: ["--model", model] };
    default:
      return { cmd: "codex", args: ["-c", `model_provider="${args.runtimeId}"`, "--model", model] };
  }
};
let launchAnswer = defaultLaunch;
let loadAnswer: () => Promise<unknown> = () => Promise.resolve({ state: "known", value: null });

const answer = (v: unknown) => (typeof v === "string" ? Promise.reject(v) : Promise.resolve(v));

function backend() {
  invokeMock.mockImplementation(((cmd: string, args?: Record<string, unknown>) => {
    switch (cmd) {
      case "list_local_runtimes":
        return Promise.resolve(saved);
      case "list_runtime_models":
        return answer(list);
      case "probe_local_runtime":
        return Promise.resolve(probeOk);
      case "list_local_drivers":
        return answer(drivers);
      case "prepare_local_launch":
        return Promise.resolve(launchAnswer(args ?? {}));
      case "prepare_local_agent":
        return Promise.resolve({ vibe_home: "/state/vibe_local/rt-aaaa11.qwen3-coder", alias: "qwen3-coder" });
      case "load_runtime_model":
        return loadAnswer();
      case "register_host_bound_tab":
        return Promise.resolve(null);
      case "ollama_is_installed":
        return Promise.resolve(true);
      case "ollama_status":
        return Promise.resolve("idle");
      case "list_ollama_models_detailed":
        return Promise.resolve([
          { name: "qwen:7b", parameter_size: "7B", quantization: "Q4", running: false, size_vram: 0, size: 1, capabilities: ["tools"] },
        ]);
      case "list_agents":
        return Promise.resolve([{ id: "claude", label: "Claude Code", bin: "claude", installed: true }]);
      case "agent_versions":
        return Promise.resolve([]);
      case "root_mcp_status":
        return Promise.resolve({ wired_clis: [] });
      case "machine_load_snapshot":
        return Promise.resolve({ supported: false });
      case "gpu_memory_snapshot":
        return Promise.resolve([]);
      default:
        return Promise.resolve(null);
    }
  }) as never);
}

beforeEach(() => {
  localStorage.clear();
  saved = [runtime];
  list = modelList();
  drivers = driverRows();
  loadAnswer = () => Promise.resolve({ state: "known", value: null });
  launchAnswer = defaultLaunch;
  invokeMock.mockReset();
  backend();
  vi.spyOn(crypto, "randomUUID").mockReturnValue(UUID as `${string}-${string}-${string}-${string}-${string}`);
  __resetLocalRuntimesForTests();
  __resetOllamaActivityForTests();
  resetOllamaStatusPoller();
  resetOllamaAutoload();
  resetAgentVersionNotice();
  useModelsOverlayStore.setState({ agentsSection: "agents", modelsSection: "models" });
  useRootOverlayStore.setState({ open: false, view: "root" });
  useHeaderHoverMenuStore.setState({ openId: null });
  useSettingsStore.setState({ settings: { ollama_model: "qwen:7b", other_runtimes: true } } as never);
  useProjectsStore.setState({ projects: [], rootDir: "/home/u/root" } as never);
  useTabsStore.setState({ tabsByScope: {}, layoutByScope: {}, focusedGroupByScope: {}, scope: "p1" } as never);
});

afterEach(() => {
  cleanup();
  resetOllamaStatusPoller();
  vi.restoreAllMocks();
});

const project = (id: string, extra: Record<string, unknown> = {}) =>
  ({ id, name: id, status: "active", position: 1, local_file: `/w/${id}/project.json`, directory: `/w/${id}`, ...extra }) as never;

async function panel() {
  render(<RootOverlayHost />);
  act(() => useModelsOverlayStore.getState().openOverlay("runtime:rt-aaaa11"));
  const tab = await screen.findByRole("tabpanel", { name: "LM Studio" });
  await within(tab).findByText("qwen3-coder");
  return tab;
}
const rowOf = (root: HTMLElement, id: string) => within(root).getByText(id).closest(".runtime-model-row") as HTMLElement;
const openWith = (row: HTMLElement) => within(row).getByRole("button", { name: "Open with …" });
const tabsOf = (scope: string) => useTabsStore.getState().tabsByScope[scope] ?? [];

describe("the fly-out of a runtime row", () => {
  beforeEach(() => {
    useProjectsStore.setState({ projects: [project("p1")] } as never);
  });

  it("reads the agents when it opens, not before, and shows the unavailable ones with their reason", async () => {
    const tab = await panel();
    expect(calls("list_local_drivers")).toHaveLength(0);
    fireEvent.click(openWith(rowOf(tab, "qwen3-coder")));
    await screen.findByRole("menuitem", { name: "OpenCode" });
    expect(calls("list_local_drivers")).toHaveLength(1);
    expect(calls("list_local_drivers")[0][1]).toEqual({ model: "qwen3-coder", runtimeId: "rt-aaaa11" });
    const menu = document.querySelector(".runtime-open-menu") as HTMLElement;
    const items = within(menu).getAllByRole("menuitem") as HTMLButtonElement[];
    expect(items.map((el) => el.textContent)).toEqual([
      "OpenCode",
      "Pi",
      "Claude Code",
      "Codex",
      "Droid",
      "OpenClaw",
      "Cline",
      "Mistral (vibe)",
    ]);
    const byName = (n: string) => items.find((el) => el.textContent === n)!;
    expect(byName("OpenCode").disabled).toBe(false);
    expect(byName("Claude Code").disabled).toBe(false);
    expect(byName("Mistral (vibe)").disabled).toBe(false);
    for (const n of ["Pi", "Droid", "OpenClaw"]) {
      expect(byName(n).disabled).toBe(true);
      expect(byName(n).title).toBe(`${n} runs on Ollama only for now: it needs its own provider file, which is not written for other runtimes.`);
    }
    expect(byName("Codex").disabled).toBe(true);
    expect(byName("Codex").title).toBe("This runtime does not serve the Responses API Codex needs.");
    expect(byName("Cline").title).toBe("Cline is not installed.");
    // A heavy harness is cautioned, never withheld.
    expect(within(menu).getAllByText(/hosted frontier model/i).length).toBeGreaterThan(0);
    // Reading again on each opening.
    fireEvent.pointerDown(document.querySelector(".context-menu-catcher")!);
    await waitFor(() => expect(document.querySelector(".runtime-open-menu")).toBeNull());
    fireEvent.click(openWith(rowOf(tab, "qwen3-coder")));
    await screen.findByRole("menuitem", { name: "OpenCode" });
    expect(calls("list_local_drivers")).toHaveLength(2);
  });

  it("a list that cannot be read says so", async () => {
    drivers = "boom";
    const tab = await panel();
    fireEvent.click(openWith(rowOf(tab, "qwen3-coder")));
    expect(await screen.findByText("The list of agents could not be read.")).toBeTruthy();
  });

  it("a runtime-side reason code is worded too (not running)", async () => {
    drivers = driverRows().map((d) => ({ ...d, available: false, reason: "not_running" }));
    const tab = await panel();
    fireEvent.click(openWith(rowOf(tab, "qwen3-coder")));
    const item = await screen.findByRole("menuitem", { name: "OpenCode" });
    expect((item as HTMLButtonElement).disabled).toBe(true);
    expect(item.title).toBe("Not running");
  });

  it("a pick opens the tab in the current project, with the runtime on the line and on the tab", async () => {
    const tab = await panel();
    fireEvent.click(openWith(rowOf(tab, "qwen3-coder")));
    fireEvent.click(await screen.findByRole("menuitem", { name: "OpenCode" }));
    await waitFor(() => expect(tabsOf("p1")).toHaveLength(1));
    const opened = tabsOf("p1")[0];
    expect(calls("prepare_local_launch")[0][1]).toEqual({ agent: "opencode", model: "qwen3-coder", runtimeId: "rt-aaaa11" });
    // Nothing starts Ollama.
    expect(calls("ensure_ollama_running")).toHaveLength(0);
    expect(opened).toMatchObject({
      cmd: "opencode",
      args: ["--model", "rt-aaaa11/qwen3-coder"],
      kind: "local_agent",
      cwd: "/w/p1",
      localRuntime: "rt-aaaa11",
      localDriver: "opencode",
      sessionId: UUID,
      localLaunch: { driver: "opencode", model: "qwen3-coder", args: ["--model", "rt-aaaa11/qwen3-coder"], runtimeId: "rt-aaaa11" },
    });
    expect(opened.env?.[envName("LOCAL_MODEL")]).toBe("qwen3-coder");
    // The Models view gives way to the tab.
    await waitFor(() => expect(useRootOverlayStore.getState().open).toBe(false));
  });

  it("Mistral opens through prepare_local_agent with the runtime, and the tab carries the runtime", async () => {
    const tab = await panel();
    fireEvent.click(openWith(rowOf(tab, "qwen3-coder")));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Mistral (vibe)" }));
    await waitFor(() => expect(tabsOf("p1")).toHaveLength(1));
    expect(calls("prepare_local_agent")[0][1]).toEqual({ model: "qwen3-coder", runtimeId: "rt-aaaa11" });
    expect(calls("ensure_ollama_running")).toHaveLength(0);
    expect(tabsOf("p1")[0]).toMatchObject({ cmd: "vibe", args: [], localRuntime: "rt-aaaa11", sessionId: UUID });
  });

  it("loads a model that is not in memory first, when the runtime can, and waits for it", async () => {
    let release: () => void = () => {};
    loadAnswer = () => new Promise((resolve) => (release = () => resolve({ state: "known", value: null })));
    const tab = await panel();
    fireEvent.click(openWith(rowOf(tab, "llama-3.2-3b")));
    fireEvent.click(await screen.findByRole("menuitem", { name: "OpenCode" }));
    await waitFor(() => expect(calls("load_runtime_model")).toHaveLength(1));
    expect(calls("load_runtime_model")[0][1]).toEqual({ id: "rt-aaaa11", model: "llama-3.2-3b" });
    expect(tabsOf("p1")).toHaveLength(0);
    // The row's own button shows the wait.
    expect(within(rowOf(tab, "llama-3.2-3b")).getByRole("button", { name: "Opening…" })).toBeTruthy();
    await act(async () => release());
    await waitFor(() => expect(tabsOf("p1")).toHaveLength(1));
  });

  it("does not load a model that is already in memory, nor on a runtime that cannot", async () => {
    let tab = await panel();
    fireEvent.click(openWith(rowOf(tab, "qwen3-coder")));
    fireEvent.click(await screen.findByRole("menuitem", { name: "OpenCode" }));
    await waitFor(() => expect(tabsOf("p1")).toHaveLength(1));
    expect(calls("load_runtime_model")).toHaveLength(0);
    cleanup();
    list = modelList({ state: "unsupported", value: "no_load_api" });
    tab = await panel();
    fireEvent.click(openWith(rowOf(tab, "llama-3.2-3b")));
    fireEvent.click(await screen.findByRole("menuitem", { name: "OpenCode" }));
    await waitFor(() => expect(tabsOf("p1")).toHaveLength(2));
    expect(calls("load_runtime_model")).toHaveLength(0);
  });

  it("opens anyway when the load fails", async () => {
    loadAnswer = () => Promise.reject("local_runtime_load_failed");
    const tab = await panel();
    fireEvent.click(openWith(rowOf(tab, "llama-3.2-3b")));
    fireEvent.click(await screen.findByRole("menuitem", { name: "OpenCode" }));
    await waitFor(() => expect(tabsOf("p1")).toHaveLength(1));
  });

  it("a refusal opens no tab and is worded on the row", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "prepare_local_launch") return Promise.reject("local_runtime_api_missing: the runtime could not say which APIs it serves");
      if (cmd === "list_local_drivers") return Promise.resolve(driverRows());
      if (cmd === "list_local_runtimes") return Promise.resolve(saved);
      if (cmd === "list_runtime_models") return Promise.resolve(list);
      if (cmd === "probe_local_runtime") return Promise.resolve(probeOk);
      return Promise.resolve(null);
    }) as never);
    const tab = await panel();
    fireEvent.click(openWith(rowOf(tab, "qwen3-coder")));
    fireEvent.click(await screen.findByRole("menuitem", { name: "OpenCode" }));
    const row = rowOf(tab, "qwen3-coder");
    expect(await within(row).findByRole("alert")).toHaveProperty("textContent", "The runtime does not serve the API that agent needs.");
    expect(tabsOf("p1")).toHaveLength(0);
    expect(useRootOverlayStore.getState().open).toBe(true);
  });

  it("is on the dropdown's runtime block too, and opens in the box scope's folder", async () => {
    useTabsStore.setState({ scope: "box:b1" } as never);
    const { useBoxesStore } = await import("../../stores/boxes");
    useBoxesStore.setState({ boxes: [{ id: "b1", name: "B", folder: "/boxes/b1", member_ids: [] }] } as never);
    const view = render(
      <>
        <LocalModelMenu />
        <RootOverlayHost />
      </>,
    );
    const wrap = view.container.querySelector(".global-apps-menu") as HTMLElement;
    await waitFor(() => expect(screen.getByRole("button", { name: "Models & agents" }).getAttribute("title")).not.toMatch(/install/i));
    fireEvent.mouseEnter(wrap);
    const block = await waitFor(() => {
      const b = document.querySelector<HTMLElement>(".local-model-provider[data-runtime]");
      expect(b).toBeTruthy();
      return b!;
    });
    await within(block).findByText("llama-3.2-3b");
    fireEvent.click(openWith(rowOf(block, "qwen3-coder")));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Claude Code" }));
    await waitFor(() => expect(tabsOf("box:b1")).toHaveLength(1));
    expect(tabsOf("box:b1")[0]).toMatchObject({ cmd: "claude", cwd: "/boxes/b1", localRuntime: "rt-aaaa11" });
  });
});

describe("where the fly-out is withheld", () => {
  it("a Local models only project: disabled with the reason, no agent list read", async () => {
    useProjectsStore.setState({ projects: [project("p1", { agent_privacy: { local_models_only: true } })] } as never);
    const tab = await panel();
    const button = openWith(rowOf(tab, "qwen3-coder")) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toMatch(/Local models only/);
    fireEvent.click(button);
    expect(document.querySelector(".runtime-open-menu")).toBeNull();
    expect(calls("list_local_drivers")).toHaveLength(0);
  });

  it("the root console: a model switched off there (entry <runtimeId>/<model>) is disabled, others are not", async () => {
    useTabsStore.setState({ scope: "root" } as never);
    useSettingsStore.setState({ settings: { ollama_model: "qwen:7b", other_runtimes: true, root_excluded_models: ["rt-aaaa11/llama-3.2-3b", "qwen3-coder"] } } as never);
    const tab = await panel();
    const off = openWith(rowOf(tab, "llama-3.2-3b")) as HTMLButtonElement;
    expect(off.disabled).toBe(true);
    expect(off.title).toBe("llama-3.2-3b is switched off for the root console.");
    // An Ollama entry of the same bare name does not switch the runtime's model off.
    expect((openWith(rowOf(tab, "qwen3-coder")) as HTMLButtonElement).disabled).toBe(false);
    // In a project the entry means nothing.
    cleanup();
    useTabsStore.setState({ scope: "p1" } as never);
    const again = await panel();
    expect((openWith(rowOf(again, "llama-3.2-3b")) as HTMLButtonElement).disabled).toBe(false);
  });

  it("the root console opens a tab in its own folder", async () => {
    useTabsStore.setState({ scope: "root" } as never);
    const tab = await panel();
    fireEvent.click(openWith(rowOf(tab, "qwen3-coder")));
    fireEvent.click(await screen.findByRole("menuitem", { name: "OpenCode" }));
    await waitFor(() => expect(tabsOf("root")).toHaveLength(1));
    expect(tabsOf("root")[0].cwd).toBe("/home/u/root");
  });

  it("a runtime that is down shows Not running, no rows and no fly-out, and nothing is started", async () => {
    list = "not_running";
    render(<RootOverlayHost />);
    act(() => useModelsOverlayStore.getState().openOverlay("runtime:rt-aaaa11"));
    const tab = await screen.findByRole("tabpanel", { name: "LM Studio" });
    await waitFor(() => expect(within(tab).getByRole("status").textContent).toBe("Not running"));
    expect(within(tab).queryByRole("button", { name: "Open with …" })).toBeNull();
    expect(calls("list_local_drivers")).toHaveLength(0);
    expect(calls("ensure_ollama_running")).toHaveLength(0);
  });
});

describe("the Root switch on the panel's rows", () => {
  it("adds and drops the runtime-scoped entry and leaves Ollama's entries alone", async () => {
    useProjectsStore.setState({ projects: [project("p1")] } as never);
    const updated: Array<Record<string, unknown>> = [];
    useSettingsStore.setState({
      settings: { ollama_model: "qwen:7b", other_runtimes: true, root_excluded_models: ["qwen:7b"] },
      updateSettings: (patch: Record<string, unknown>) => {
        updated.push(patch);
        useSettingsStore.setState({ settings: { ...useSettingsStore.getState().settings, ...patch } } as never);
        return Promise.resolve();
      },
    } as never);
    const tab = await panel();
    const chip = () => within(rowOf(tab, "llama-3.2-3b")).getByRole("button", { name: "Root" });
    expect(chip().getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(chip());
    expect(updated[0]).toEqual({ root_excluded_models: ["qwen:7b", "rt-aaaa11/llama-3.2-3b"] });
    await waitFor(() => expect(chip().getAttribute("aria-pressed")).toBe("false"));
    fireEvent.click(chip());
    expect(updated[1]).toEqual({ root_excluded_models: ["qwen:7b"] });
  });
});
