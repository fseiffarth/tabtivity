/**
 * The saved local-model runtimes besides Ollama (`docs/local_runtimes_plan.md`,
 * step A2): a tab per runtime in the Models view, the "Add runtime…" flow, a
 * runtime's panel in each of its states, and the sibling blocks in the header
 * dropdown's Local Models section. The backend is mocked at `invoke`; what is
 * locked in here is the UI's contract with the A1 commands:
 *
 *  - a runtime tab id that no longer exists falls back to Ollama's tab;
 *  - Probe asks about the typed address without saving; Add saves it and opens
 *    its tab; the user's typed address wins over the kind's suggested one;
 *  - a runtime that is down, refused, or of an unknown kind is shown (never
 *    hidden), and an unknown kind is never dialled;
 *  - the dropdown reads a runtime only while it is open, and its block carries
 *    a door into the runtime's tab.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, act, waitFor, within } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../components/settings/AgentsPanel", () => ({ AgentsPanel: () => <div /> }));
vi.mock("../../components/settings/OllamaPanel", () => ({
  OllamaPanel: () => <div data-testid="ollama-panel" />,
}));
vi.mock("../../components/skills/SkillsLibraryView", () => ({ SkillsLibraryView: () => <div /> }));
vi.mock("../../components/agents/CliOverviewView", () => ({ CliOverviewBody: () => <div /> }));
vi.mock("../../components/tabs/TabPane", () => ({ TabPane: () => null }));

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { RuntimePanel } from "../../components/models/RuntimePanel";
import { PaneVisibleContext } from "../../lib/files/fileAccess";
import { RootOverlayHost } from "../../components/layout/RootOverlay";
import { LocalModelMenu } from "../../components/layout/LocalModelMenu";
import { resolveModelsSection, useModelsOverlayStore } from "../../stores/modelsOverlay";
import { __resetLocalRuntimesForTests } from "../../stores/localRuntimes";
import { useRootOverlayStore } from "../../stores/rootOverlay";
import { useSettingsStore } from "../../stores/settings";
import { useHeaderHoverMenuStore } from "../../stores/headerHoverMenu";
import { resetOllamaStatusPoller } from "../../lib/ollamaStatus";
import { resetOllamaAutoload } from "../../stores/agents/ollamaAutoload";
import { __resetOllamaActivityForTests } from "../../stores/agents/ollamaActivity";
import { resetAgentVersionNotice } from "../../stores/agents/agentVersionNotice";
import type { LocalRuntimeInfo, LocalRuntimeProbe, RuntimeAnswer, RuntimeInstallOffer, RuntimeModelList, RuntimeProcessState, RuntimeUpdateOffer } from "../../types";

const invokeMock = vi.mocked(invoke);
const calls = (cmd: string) => invokeMock.mock.calls.filter(([c]) => c === cmd);

const info = (o: Partial<LocalRuntimeInfo> = {}): LocalRuntimeInfo => ({
  id: "rt-aaaa11",
  kind: "lmstudio",
  label: null,
  baseUrl: "http://127.0.0.1:1234",
  listenerUid: null,
  remote: false,
  status: "ok",
  problem: null,
  ...o,
});

const probeOk = (over: Partial<LocalRuntimeProbe> = {}): LocalRuntimeProbe => ({
  engine: { state: "known", value: { engine: "lmstudio", version: "0.4.1" } },
  endpoints: { state: "known", value: { chat: "present", responses: "present", messages: "present", infill: "absent" } },
  modelCount: { state: "known", value: 2 },
  ...over,
});

const listOk = (
  residentIds: string[] | null = ["qwen3-coder"],
  load: RuntimeModelList["load"] = { state: "known", value: null },
): RuntimeModelList => ({
  models: {
    state: "known",
    value: [
      { id: "qwen3-coder", size: 4_000_000_000, contextLength: 32768 },
      { id: "llama-3.2-3b", size: null, contextLength: null },
    ],
  },
  resident:
    residentIds === null
      ? { state: "unsupported", value: "no_residency_api" }
      : { state: "known", value: residentIds },
  load,
  removable: { state: "unsupported", value: "no_delete_api" },
});

let saved: LocalRuntimeInfo[] = [];
/** Per-id answers of list_runtime_models; a string rejects with it. */
let lists: Record<string, RuntimeModelList | string> = {};
let probes: Record<string, LocalRuntimeProbe | string> = {};
let urlProbe: LocalRuntimeProbe | string = probeOk();
let addAnswer: LocalRuntimeInfo | string = info({ id: "rt-new001" });
/** What load_runtime_model / unload_runtime_model answer; a function lets a test hold the call open. */
let moveAnswer: (cmd: string, args: Record<string, unknown>) => Promise<unknown> = () => Promise.resolve({ state: "known", value: null });
/** Phase 4: what the process, install, start, stop, download and delete commands answer. */
let processState: RuntimeProcessState | string = { start: { state: "known", value: null }, owned: false };
let offerAnswer: RuntimeAnswer<RuntimeInstallOffer> = { state: "unsupported", value: "install_unmeasured" };
let versionAnswer: RuntimeAnswer<string> = { state: "unsupported", value: "not_installed" };
/** What local_runtime_update_offer answers; a string rejects with it. */
let updateOfferAnswer: RuntimeAnswer<RuntimeUpdateOffer> | string = { state: "unsupported", value: "up_to_date" };
let manageAnswer: (cmd: string, args: Record<string, unknown>) => Promise<unknown> = () => Promise.resolve({ state: "known", value: null });

const answer = (v: unknown) => (typeof v === "string" ? Promise.reject(v) : Promise.resolve(v));

function backend() {
  invokeMock.mockImplementation(((cmd: string, args?: Record<string, unknown>) => {
    switch (cmd) {
      case "list_local_runtimes":
        return Promise.resolve(saved);
      case "list_runtime_models":
        return answer(lists[args?.id as string] ?? listOk());
      case "probe_local_runtime":
        return answer(probes[args?.id as string] ?? probeOk());
      case "probe_local_runtime_url":
        return answer(urlProbe);
      case "add_local_runtime":
        return answer(addAnswer);
      case "remove_local_runtime":
        return Promise.resolve(true);
      case "load_runtime_model":
      case "unload_runtime_model":
        return moveAnswer(cmd, args ?? {});
      case "local_runtime_process":
        return answer(processState);
      case "local_runtime_install_offer":
        return Promise.resolve(offerAnswer);
      case "local_runtime_installed_version":
        return Promise.resolve(versionAnswer);
      case "local_runtime_update_offer":
        return answer(updateOfferAnswer);
      case "install_local_runtime":
      case "update_local_runtime":
      case "start_local_runtime":
      case "stop_local_runtime":
      case "pull_runtime_model":
      case "delete_runtime_model":
      case "set_local_runtime_parallel":
        return manageAnswer(cmd, args ?? {});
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
  saved = [info()];
  lists = {};
  probes = {};
  urlProbe = probeOk();
  addAnswer = info({ id: "rt-new001" });
  moveAnswer = () => Promise.resolve({ state: "known", value: null });
  processState = { start: { state: "known", value: null }, owned: false };
  offerAnswer = { state: "unsupported", value: "install_unmeasured" };
  manageAnswer = () => Promise.resolve({ state: "known", value: null });
  versionAnswer = { state: "unsupported", value: "not_installed" };
  updateOfferAnswer = { state: "unsupported", value: "up_to_date" };
  invokeMock.mockReset();
  backend();
  __resetLocalRuntimesForTests();
  __resetOllamaActivityForTests();
  resetOllamaStatusPoller();
  resetOllamaAutoload();
  resetAgentVersionNotice();
  useModelsOverlayStore.setState({ agentsSection: "agents", modelsSection: "models" });
  useRootOverlayStore.setState({ open: false, view: "root" });
  useHeaderHoverMenuStore.setState({ openId: null });
  useSettingsStore.setState({ settings: { ollama_model: "qwen:7b", other_runtimes: true } } as never);
});

afterEach(() => {
  cleanup();
  resetOllamaStatusPoller();
});

const openModels = (section?: "models" | "ollama" | `runtime:${string}`) =>
  act(() => useModelsOverlayStore.getState().openOverlay(section));
const section = () => useModelsOverlayStore.getState().modelsSection;

describe("resolveModelsSection", () => {
  it("keeps the fixed tabs and a runtime tab that exists", () => {
    expect(resolveModelsSection("models", [], true)).toBe("models");
    expect(resolveModelsSection("ollama", [], false)).toBe("ollama");
    expect(resolveModelsSection("runtime:rt-a", ["rt-a"], true)).toBe("runtime:rt-a");
  });
  it("falls back to Ollama once the list is read and the runtime is gone", () => {
    expect(resolveModelsSection("runtime:rt-gone", ["rt-a"], true)).toBe("ollama");
  });
  it("keeps a deep link until the list has been read", () => {
    expect(resolveModelsSection("runtime:rt-a", [], false)).toBe("runtime:rt-a");
  });
});

describe("the Models view's runtime tabs", () => {
  it("shows a tab per saved runtime after Ollama's, then Add runtime…", async () => {
    saved = [info(), info({ id: "rt-bbbb22", kind: "openai_compat", label: "Lab box", baseUrl: "http://127.0.0.1:8000" })];
    render(<RootOverlayHost />);
    openModels();
    await screen.findByRole("tab", { name: "LM Studio" });
    const strip = screen.getByRole("tablist", { name: "Models sections" });
    const labels = within(strip).getAllByRole("tab").map((el) => el.textContent);
    expect(labels).toEqual(["Local models", "Ollama", "LM Studio", "Lab box"]);
    const add = within(strip).getByRole("button", { name: /Add runtime…/ });
    expect(strip.lastElementChild).toBe(add);
  });

  it("shows Ollama alone while the other runtimes are switched off, and keeps the saved ones", async () => {
    saved = [info()];
    useSettingsStore.setState({ settings: { ollama_model: "qwen:7b" } } as never);
    render(<RootOverlayHost />);
    openModels("runtime:rt-aaaa11");
    await waitFor(() => expect(section()).toBe("ollama"));
    const strip = screen.getByRole("tablist", { name: "Models sections" });
    expect(within(strip).getAllByRole("tab").map((el) => el.textContent)).toEqual(["Local models", "Ollama"]);
    expect(screen.queryByRole("button", { name: /Add runtime…/ })).toBeNull();
    expect(calls("list_runtime_models")).toEqual([]);
    expect(calls("remove_local_runtime")).toEqual([]);
    // Switched on again, the saved runtime is back.
    act(() => useSettingsStore.setState({ settings: { ollama_model: "qwen:7b", other_runtimes: true } } as never));
    expect(await screen.findByRole("tab", { name: "LM Studio" })).toBeTruthy();
  });

  it("falls back to the Ollama tab for a runtime id that no longer exists", async () => {
    render(<RootOverlayHost />);
    openModels("runtime:rt-gone");
    expect(await screen.findByTestId("ollama-panel")).toBeTruthy();
    await waitFor(() => expect(section()).toBe("ollama"));
    expect(screen.getByRole("tab", { name: "Ollama" }).getAttribute("aria-selected")).toBe("true");
  });

  it("deep-links to a runtime that exists and reads it on arrival", async () => {
    render(<RootOverlayHost />);
    openModels("runtime:rt-aaaa11");
    expect(await screen.findByText("qwen3-coder")).toBeTruthy();
    expect(section()).toBe("runtime:rt-aaaa11");
    expect(screen.getByRole("tab", { name: "LM Studio" }).getAttribute("aria-selected")).toBe("true");
    expect(calls("list_runtime_models")[0][1]).toEqual({ id: "rt-aaaa11" });
    expect(calls("probe_local_runtime")[0][1]).toEqual({ id: "rt-aaaa11" });
  });
});

describe("a runtime's panel", () => {
  const open = async () => {
    render(<RootOverlayHost />);
    openModels("runtime:rt-aaaa11");
    return screen.findByRole("tabpanel", { name: "LM Studio" });
  };

  it("answering: address, engine and version, model count, then the rows with residency", async () => {
    const panel = await open();
    await within(panel).findByText("qwen3-coder");
    expect(within(panel).getByText("http://127.0.0.1:1234")).toBeTruthy();
    expect(within(panel).getByText("Running")).toBeTruthy();
    expect(within(panel).getByText(/lmstudio 0\.4\.1/)).toBeTruthy();
    expect(within(panel).getByText(/2 models listed/)).toBeTruthy();
    // The runtime reports residency: Running / On disk sub-lists.
    expect(within(panel).getByText("Running models")).toBeTruthy();
    expect(within(panel).getByText("Models on disk")).toBeTruthy();
    expect(within(panel).getByText("32768 ctx")).toBeTruthy();
  });

  it("with no residency API it is one list, and says why", async () => {
    lists["rt-aaaa11"] = listOk(null);
    const panel = await open();
    await within(panel).findByText("qwen3-coder");
    expect(within(panel).queryByText("Running models")).toBeNull();
    expect(within(panel).getByText("llama-3.2-3b")).toBeTruthy();
    expect(within(panel).getByText("This runtime does not report which models are loaded.")).toBeTruthy();
  });

  it("an answer that does not say what it is still counts as running", async () => {
    probes["rt-aaaa11"] = probeOk({ engine: { state: "unsupported", value: "engine_unidentified" } });
    const panel = await open();
    await within(panel).findByText("qwen3-coder");
    expect(within(panel).getByText(/The server answered but does not say what it is\./)).toBeTruthy();
  });

  it("down: the tab stays and the status says Not running", async () => {
    lists["rt-aaaa11"] = "not_running";
    probes["rt-aaaa11"] = "not_running";
    const panel = await open();
    await waitFor(() => expect(within(panel).getByRole("status").textContent).toBe("Not running"));
    expect(within(panel).queryByText("qwen3-coder")).toBeNull();
    expect(screen.getByRole("tab", { name: "LM Studio" })).toBeTruthy();
  });

  it("refused by the owner gate: says so, in words", async () => {
    lists["rt-aaaa11"] = "local_runtime_listener_refused: listener owned by uid 0";
    const panel = await open();
    await waitFor(() => expect(within(panel).getByRole("status").textContent).toMatch(/^Refused/));
    expect(within(panel).getByRole("status").getAttribute("title")).toBe("listener owned by uid 0");
  });

  it("an unsupported kind is shown, never dialled, and can be removed", async () => {
    saved = [info({ id: "rt-future1", kind: "futureserver", baseUrl: null, status: "unsupported_kind", problem: "local_runtime_unsupported_kind" })];
    render(<RootOverlayHost />);
    openModels("runtime:rt-future1");
    const panel = await screen.findByRole("tabpanel", { name: "Unsupported runtime" });
    expect(within(panel).getByRole("status").textContent).toMatch(/Unsupported kind \(futureserver\)/);
    expect(within(panel).queryByRole("button", { name: "Refresh" })).toBeNull();
    expect(within(panel).getByRole("button", { name: "Remove" })).toBeTruthy();
    expect(calls("list_runtime_models")).toHaveLength(0);
    expect(calls("probe_local_runtime")).toHaveLength(0);
  });

  it("the generic kind wears 'not verified local'", async () => {
    saved = [info({ kind: "openai_compat", label: "Box", baseUrl: "http://127.0.0.1:8000" })];
    render(<RootOverlayHost />);
    openModels("runtime:rt-aaaa11");
    const panel = await screen.findByRole("tabpanel", { name: "Box" });
    expect(within(panel).getByText("not verified local")).toBeTruthy();
  });

  it("Remove asks first, then drops the runtime and leaves for the Ollama tab", async () => {
    const panel = await open();
    await within(panel).findByText("qwen3-coder");
    fireEvent.click(within(panel).getByRole("button", { name: "Remove" }));
    // Cancel: nothing removed.
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(calls("remove_local_runtime")).toHaveLength(0);
    fireEvent.click(within(panel).getByRole("button", { name: "Remove" }));
    const confirm = (await screen.findAllByRole("button", { name: "Remove" })).find((b) => !panel.contains(b))!;
    fireEvent.click(confirm);
    await waitFor(() => expect(calls("remove_local_runtime")).toHaveLength(1));
    expect(calls("remove_local_runtime")[0][1]).toEqual({ id: "rt-aaaa11" });
    await waitFor(() => expect(section()).toBe("ollama"));
    expect(screen.queryByRole("tab", { name: "LM Studio" })).toBeNull();
  });
});

describe("Add runtime…", () => {
  const openDialog = async () => {
    saved = [];
    render(<RootOverlayHost />);
    openModels();
    fireEvent.click(await screen.findByRole("button", { name: /Add runtime…/ }));
    return screen.findByRole("dialog", { name: /Add a local-model runtime/ });
  };
  const addressInput = (dialog: HTMLElement) => within(dialog).getByRole("textbox", { name: /Address/ }) as HTMLInputElement;

  it("suggests the kind's usual address until the user types one", async () => {
    const dialog = await openDialog();
    expect(addressInput(dialog).value).toBe("http://127.0.0.1:1234");
    fireEvent.click(within(dialog).getByRole("button", { name: "Kind" }));
    fireEvent.click(await screen.findByRole("option", { name: "Lemonade" }));
    expect(addressInput(dialog).value).toBe("http://127.0.0.1:13305");
    // llama.cpp has no fixed port: nothing is suggested.
    fireEvent.click(within(dialog).getByRole("button", { name: "Kind" }));
    fireEvent.click(await screen.findByRole("option", { name: "llama.cpp server" }));
    expect(addressInput(dialog).value).toBe("");
  });

  it("offers oMLX on a Mac only", async () => {
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Kind" }));
    await screen.findByRole("option", { name: "Lemonade" });
    expect(screen.queryByRole("option", { name: "oMLX" })).toBeNull();
  });

  it("keeps what the user typed when the kind changes", async () => {
    const dialog = await openDialog();
    fireEvent.change(addressInput(dialog), { target: { value: "http://127.0.0.1:9999" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Kind" }));
    fireEvent.click(await screen.findByRole("option", { name: "Lemonade" }));
    expect(addressInput(dialog).value).toBe("http://127.0.0.1:9999");
  });

  it("Probe asks about the typed address without saving it, and shows engine, version and count", async () => {
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Probe" }));
    expect(await within(dialog).findByText("lmstudio 0.4.1 · 2 models listed")).toBeTruthy();
    expect(calls("probe_local_runtime_url")[0][1]).toEqual({
      kind: "lmstudio",
      baseUrl: "http://127.0.0.1:1234",
      listenerUid: null,
    });
    expect(calls("add_local_runtime")).toHaveLength(0);
  });

  it("Probe shows why it failed", async () => {
    urlProbe = "not_running";
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Probe" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe("Not running");
  });

  it("Add saves it, closes the dialog and opens the new tab", async () => {
    const dialog = await openDialog();
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Name/ }), { target: { value: "Desk" } });
    // The saved list the view re-reads now holds the new runtime.
    addAnswer = info({ id: "rt-new001", label: "Desk" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(section()).toBe("runtime:rt-new001"));
    expect(calls("add_local_runtime")[0][1]).toEqual({
      kind: "lmstudio",
      baseUrl: "http://127.0.0.1:1234",
      label: "Desk",
      listenerUid: null,
    });
    expect(screen.queryByRole("dialog", { name: /Add a local-model runtime/ })).toBeNull();
    expect(await screen.findByRole("tab", { name: "Desk" })).toBeTruthy();
  });

  it("a refused Add keeps the dialog open and words the code", async () => {
    addAnswer = "local_runtime_duplicate";
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Add" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "A runtime of that kind at that address is already saved.",
    );
    expect(screen.getByRole("dialog", { name: /Add a local-model runtime/ })).toBeTruthy();
  });

  it("Add needs an address", async () => {
    const dialog = await openDialog();
    fireEvent.change(addressInput(dialog), { target: { value: "" } });
    expect((within(dialog).getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(dialog).getByRole("button", { name: "Probe" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("the header dropdown's runtime blocks", () => {
  async function hover() {
    const view = render(
      <>
        <LocalModelMenu />
        <RootOverlayHost />
      </>,
    );
    const wrap = view.container.querySelector(".global-apps-menu") as HTMLElement;
    const btn = screen.getByRole("button", { name: "Models & agents" });
    await waitFor(() => expect(btn.getAttribute("title")).not.toMatch(/install/i));
    return wrap;
  }
  const blocks = () => [...document.querySelectorAll<HTMLElement>(".local-model-provider")];

  it("shows an Ollama label and a sibling block per runtime, read only once the menu opens", async () => {
    saved = [info(), info({ id: "rt-bbbb22", kind: "lemonade", label: "Strix", baseUrl: "http://127.0.0.1:13305" })];
    const wrap = await hover();
    expect(calls("list_runtime_models")).toHaveLength(0);
    fireEvent.mouseEnter(wrap);
    await screen.findByText("qwen:7b");
    await waitFor(() => expect(blocks()).toHaveLength(2));
    const labels = [...document.querySelectorAll(".local-model-provider-label")].map((el) => el.textContent);
    expect(labels).toEqual(["Ollama", "LM Studio", "Strix"]);
    // Ollama's own block sits first, the runtime blocks after it.
    const menu = document.querySelector(".local-model-menu")!;
    const order = [...menu.querySelectorAll(".local-model-provider-label, .local-model-loaded-name")].map((el) => el.textContent);
    expect(order.indexOf("Ollama")).toBeLessThan(order.indexOf("qwen:7b"));
    expect(order.indexOf("qwen:7b")).toBeLessThan(order.indexOf("LM Studio"));
    expect(await within(blocks()[0]).findByText("qwen3-coder")).toBeTruthy();
    expect(within(blocks()[0]).getByText("Running models")).toBeTruthy();
    expect(calls("list_runtime_models").map(([, a]) => (a as { id: string }).id).sort()).toEqual(["rt-aaaa11", "rt-bbbb22"]);
    // The dropdown reads models, not the probe.
    expect(calls("probe_local_runtime")).toHaveLength(0);
  });

  it("a runtime that is down keeps its block with a Not running line and its door", async () => {
    lists["rt-aaaa11"] = "not_running";
    const wrap = await hover();
    fireEvent.mouseEnter(wrap);
    await waitFor(() => expect(blocks()).toHaveLength(1));
    const block = blocks()[0];
    await within(block).findByText("Not running");
    expect(within(block).getByRole("button", { name: /Manage LM Studio…/ })).toBeTruthy();
    expect(block.querySelector(".local-model-lamp.is-down")).toBeTruthy();
  });

  it("with no residency API the block is one list", async () => {
    lists["rt-aaaa11"] = listOk(null);
    const wrap = await hover();
    fireEvent.mouseEnter(wrap);
    const block = await waitFor(() => {
      const b = blocks()[0];
      expect(b).toBeTruthy();
      return b;
    });
    await within(block).findByText("llama-3.2-3b");
    expect(within(block).queryByText("Running models")).toBeNull();
  });

  it("an unsupported kind shows its block and is never dialled", async () => {
    saved = [info({ id: "rt-future1", kind: "futureserver", baseUrl: null, status: "unsupported_kind", problem: "local_runtime_unsupported_kind" })];
    const wrap = await hover();
    fireEvent.mouseEnter(wrap);
    await waitFor(() => expect(blocks()).toHaveLength(1));
    expect(within(blocks()[0]).getByText(/Unsupported kind \(futureserver\)/)).toBeTruthy();
    expect(calls("list_runtime_models")).toHaveLength(0);
  });

  it("the generic kind is marked 'not verified local'", async () => {
    saved = [info({ kind: "openai_compat", label: "Box", baseUrl: "http://127.0.0.1:8000" })];
    const wrap = await hover();
    fireEvent.mouseEnter(wrap);
    await waitFor(() => expect(blocks()).toHaveLength(1));
    expect(within(blocks()[0]).getByText("not verified local")).toBeTruthy();
  });

  it("the door opens that runtime's tab of the Models view", async () => {
    const wrap = await hover();
    fireEvent.mouseEnter(wrap);
    await waitFor(() => expect(blocks()).toHaveLength(1));
    fireEvent.click(within(blocks()[0]).getByRole("button", { name: /Manage LM Studio…/ }));
    expect(section()).toBe("runtime:rt-aaaa11");
    expect(useRootOverlayStore.getState()).toMatchObject({ open: true, view: "models" });
    expect(await screen.findByRole("tabpanel", { name: "LM Studio" })).toBeTruthy();
  });

  it("a runtime's block has Load and Unload on its rows, the same controls as its tab", async () => {
    const wrap = await hover();
    fireEvent.mouseEnter(wrap);
    const block = await waitFor(() => {
      const b = blocks()[0];
      expect(b).toBeTruthy();
      return b;
    });
    await within(block).findByText("llama-3.2-3b");
    expect(within(block).getByRole("button", { name: "Unload" })).toBeTruthy();
    fireEvent.click(within(block).getByRole("button", { name: "Load" }));
    await waitFor(() => expect(calls("load_runtime_model")[0][1]).toEqual({ id: "rt-aaaa11", model: "llama-3.2-3b" }));
  });

  it("without runtimes the dropdown is what it always was: no provider labels", async () => {
    saved = [];
    const wrap = await hover();
    fireEvent.mouseEnter(wrap);
    await screen.findByText("qwen:7b");
    expect(document.querySelector(".local-model-provider-label")).toBeNull();
    expect(blocks()).toHaveLength(0);
  });
});

describe("Load and Unload on a runtime's rows", () => {
  const panel = async () => {
    render(<RootOverlayHost />);
    openModels("runtime:rt-aaaa11");
    const tab = await screen.findByRole("tabpanel", { name: "LM Studio" });
    await within(tab).findByText("qwen3-coder");
    return tab;
  };
  const rowOf = (tab: HTMLElement, id: string) => within(tab).getByText(id).closest(".runtime-model-row") as HTMLElement;

  it("a loaded model offers Unload, an unloaded one Load, each on its own row", async () => {
    const tab = await panel();
    expect(within(rowOf(tab, "qwen3-coder")).getByRole("button", { name: "Unload" })).toBeTruthy();
    expect(within(rowOf(tab, "llama-3.2-3b")).getByRole("button", { name: "Load" })).toBeTruthy();
  });

  it("an awaited Load: its own busy state, then the lists are read again", async () => {
    let finish: (v: unknown) => void = () => {};
    moveAnswer = () => new Promise((resolve) => (finish = resolve));
    const tab = await panel();
    const readsBefore = calls("list_runtime_models").length;
    fireEvent.click(within(rowOf(tab, "llama-3.2-3b")).getByRole("button", { name: "Load" }));
    const busy = await within(rowOf(tab, "llama-3.2-3b")).findByRole("button", { name: "Loading…" });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    expect(calls("load_runtime_model")[0][1]).toEqual({ id: "rt-aaaa11", model: "llama-3.2-3b" });
    // The other row is not held by it.
    expect((within(rowOf(tab, "qwen3-coder")).getByRole("button", { name: "Unload" }) as HTMLButtonElement).disabled).toBe(false);
    expect(calls("list_runtime_models")).toHaveLength(readsBefore);
    // The runtime now says it is loaded: the next read is what the rows follow.
    lists["rt-aaaa11"] = listOk(["qwen3-coder", "llama-3.2-3b"]);
    await act(async () => finish({ state: "known", value: null }));
    await waitFor(() => expect(calls("list_runtime_models").length).toBeGreaterThan(readsBefore));
    await waitFor(() => expect(within(rowOf(tab, "llama-3.2-3b")).getByRole("button", { name: "Unload" })).toBeTruthy());
  });

  it("Unload names the model and reads the list again", async () => {
    const tab = await panel();
    const readsBefore = calls("list_runtime_models").length;
    fireEvent.click(within(rowOf(tab, "qwen3-coder")).getByRole("button", { name: "Unload" }));
    await waitFor(() => expect(calls("unload_runtime_model")).toHaveLength(1));
    expect(calls("unload_runtime_model")[0][1]).toEqual({ id: "rt-aaaa11", model: "qwen3-coder" });
    await waitFor(() => expect(calls("list_runtime_models").length).toBeGreaterThan(readsBefore));
  });

  it("a request the runtime took but did not finish says so and still reads the list", async () => {
    moveAnswer = () => Promise.reject("local_runtime_not_settled: the model did not reach the asked state yet");
    const tab = await panel();
    const readsBefore = calls("list_runtime_models").length;
    fireEvent.click(within(rowOf(tab, "llama-3.2-3b")).getByRole("button", { name: "Load" }));
    const alert = await within(tab).findByRole("alert");
    expect(alert.textContent).toMatch(/has not reached that state yet/);
    await waitFor(() => expect(calls("list_runtime_models").length).toBeGreaterThan(readsBefore));
    // The next attempt clears it.
    moveAnswer = () => Promise.resolve({ state: "known", value: null });
    fireEvent.click(within(rowOf(tab, "llama-3.2-3b")).getByRole("button", { name: "Load" }));
    await waitFor(() => expect(within(tab).queryByRole("alert")).toBeNull());
  });

  it("where the runtime cannot, the control is disabled and the title says why", async () => {
    lists["rt-aaaa11"] = listOk(null, { state: "unsupported", value: "not_router" });
    const tab = await panel();
    const load = within(rowOf(tab, "llama-3.2-3b")).getByRole("button", { name: "Load" }) as HTMLButtonElement;
    expect(load.disabled).toBe(true);
    expect(load.title).toMatch(/router mode/);
    fireEvent.click(load);
    expect(calls("load_runtime_model")).toHaveLength(0);
  });

  it("an unsupported answer to a request is shown as the reason", async () => {
    moveAnswer = () => Promise.resolve({ state: "unsupported", value: "not_router" });
    const tab = await panel();
    fireEvent.click(within(rowOf(tab, "llama-3.2-3b")).getByRole("button", { name: "Load" }));
    expect((await within(tab).findByRole("alert")).textContent).toMatch(/router mode/);
  });
});

describe("Start, install, download and delete on a runtime's tab", () => {
  const down = () => {
    lists["rt-aaaa11"] = "not_running";
    probes["rt-aaaa11"] = "not_running";
  };
  const tabOf = async (name = "LM Studio") => {
    render(<RootOverlayHost />);
    openModels("runtime:rt-aaaa11");
    return screen.findByRole("tabpanel", { name });
  };
  const rowOf = (tab: HTMLElement, id: string) => within(tab).getByText(id).closest(".runtime-model-row") as HTMLElement;

  it("a runtime that is down and can be started offers Start; it runs the command, then reads everything again", async () => {
    down();
    const tab = await tabOf();
    fireEvent.click(await within(tab).findByRole("button", { name: "Start" }));
    await waitFor(() => expect(calls("start_local_runtime")).toHaveLength(1));
    expect(calls("start_local_runtime")[0][1]).toEqual({ id: "rt-aaaa11" });
    // After it: the process state and the models are read again.
    const processReads = calls("local_runtime_process").length;
    expect(processReads).toBeGreaterThanOrEqual(2);
    await waitFor(() => expect(calls("list_runtime_models").length).toBeGreaterThanOrEqual(2));
  });

  it("a start the runtime refuses shows the reason in words, and an error shows its own", async () => {
    down();
    manageAnswer = () => Promise.resolve({ state: "unsupported", value: "already_running" });
    const tab = await tabOf();
    fireEvent.click(await within(tab).findByRole("button", { name: "Start" }));
    expect(await within(tab).findByText(/already answers at this address/)).toBeTruthy();
    manageAnswer = () => Promise.reject("local_runtime_start_timeout: it did not answer within 30 s");
    fireEvent.click(within(tab).getByRole("button", { name: "Start" }));
    expect((await within(tab).findByRole("alert")).textContent).toMatch(/did not answer in time/);
  });

  it("a runtime this app started offers Stop; one running some other way is only described", async () => {
    processState = { start: { state: "known", value: null }, owned: true };
    const tab = await tabOf();
    await within(tab).findByText("qwen3-coder");
    expect(within(tab).getByText(/Started by this app/)).toBeTruthy();
    fireEvent.click(within(tab).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(calls("stop_local_runtime")).toHaveLength(1));
    expect(calls("stop_local_runtime")[0][1]).toEqual({ id: "rt-aaaa11" });
    cleanup();
    processState = { start: { state: "known", value: null }, owned: false };
    const other = await tabOf();
    await within(other).findByText("qwen3-coder");
    expect(within(other).getByText(/not started by this app/)).toBeTruthy();
    expect(within(other).queryByRole("button", { name: "Stop" })).toBeNull();
    expect(within(other).queryByRole("button", { name: "Start" })).toBeNull();
  });

  it("parallel requests: the saved number is shown, a pick is saved and the list read again", async () => {
    saved = [info({ parallel: 1 })];
    const tab = await tabOf();
    const pick = await within(tab).findByRole("button", { name: "Parallel requests" });
    expect(pick.textContent).toMatch(/1/);
    expect(within(tab).getByText(/next time a model is loaded/)).toBeTruthy();
    saved = [info({ parallel: 4 })];
    fireEvent.click(pick);
    fireEvent.click(await within(tab).findByRole("option", { name: "4" }));
    await waitFor(() => expect(calls("set_local_runtime_parallel")).toEqual([["set_local_runtime_parallel", { id: "rt-aaaa11", parallel: 4 }]]));
    await waitFor(() => expect(within(tab).getByRole("button", { name: "Parallel requests" }).textContent).toMatch(/4/));
  });

  it("parallel requests: a refusal is shown, and a server the app cannot start has no row", async () => {
    saved = [info({ parallel: 2 })];
    manageAnswer = () => Promise.reject("local_runtime_unknown");
    const tab = await tabOf();
    fireEvent.click(await within(tab).findByRole("button", { name: "Parallel requests" }));
    fireEvent.click(await within(tab).findByRole("option", { name: "3" }));
    expect((await within(tab).findByRole("alert")).textContent).toMatch(/not saved any more/);
    cleanup();
    processState = { start: { state: "unsupported", value: "not_installed" }, owned: false };
    saved = [info({ kind: "llama_server", label: "Mine", parallel: 1 })];
    const own = await tabOf("Mine");
    await within(own).findByText("qwen3-coder");
    await waitFor(() => expect(calls("local_runtime_process").length).toBeGreaterThan(1));
    expect(within(own).queryByText("Parallel requests")).toBeNull();
    cleanup();
    processState = { start: { state: "known", value: null }, owned: true };
    const started = await tabOf("Mine");
    expect(await within(started).findByText(/next time this app starts the server/)).toBeTruthy();
  });

  it("a generic server has no process row at all", async () => {
    saved = [info({ kind: "openai_compat", label: "Box", baseUrl: "http://127.0.0.1:8000" })];
    const tab = await tabOf("Box");
    await within(tab).findByText("qwen3-coder");
    expect(within(tab).queryByText("Process")).toBeNull();
    expect(calls("local_runtime_process")).toHaveLength(0);
    expect(within(tab).queryByRole("textbox", { name: "Model to download" })).toBeNull();
  });

  describe("install", () => {
    const events: Record<string, (payload: unknown) => void> = {};
    beforeEach(() => {
      vi.mocked(listen).mockImplementation(((event: string, cb: (e: { payload: unknown }) => void) => {
        events[event] = (payload) => cb({ payload });
        return Promise.resolve(() => {});
      }) as never);
    });
    const missing = () => {
      down();
      processState = { start: { state: "unsupported", value: "not_installed" }, owned: false };
    };

    it("a program this app did not install is not started: it offers the app's own install, which the backend runs and follows", async () => {
      missing();
      offerAnswer = { state: "known", value: { version: "2026.1" } };
      let finish: (v: unknown) => void = () => {};
      manageAnswer = (cmd) => (cmd === "install_local_runtime" ? new Promise((resolve) => (finish = resolve)) : Promise.resolve({ state: "known", value: null }));
      const tab = await tabOf();
      expect(await within(tab).findByText(/No copy installed by this app/)).toBeTruthy();
      expect(within(tab).getByText(/only connected to, never started or stopped/)).toBeTruthy();
      expect(within(tab).queryByRole("button", { name: "Start" })).toBeNull();
      const install = within(tab).getByRole("button", { name: "Install LM Studio" }) as HTMLButtonElement;
      expect(install.title).toMatch(/2026\.1/);
      expect(install.title).toMatch(/install sandbox/);
      expect(calls("local_runtime_install_offer")[0][1]).toEqual({ kind: "lmstudio" });
      fireEvent.click(install);
      // The backend gets the saved id only: no command, no address.
      await waitFor(() => expect(calls("install_local_runtime")).toHaveLength(1));
      expect(calls("install_local_runtime")[0][1]).toEqual({ id: "rt-aaaa11" });
      const busy = await within(tab).findByRole("button", { name: "Installing LM Studio…" });
      expect((busy as HTMLButtonElement).disabled).toBe(true);
      act(() => events["local-runtime-install-progress"]({ id: "rt-other1", line: "someone else's line" }));
      act(() => events["local-runtime-install-progress"]({ id: "rt-aaaa11", line: "Installed in <root>" }));
      expect(await within(tab).findByText("Installed in <root>")).toBeTruthy();
      expect(within(tab).queryByText("someone else's line")).toBeNull();
      // Done: the state is read again and, now that a copy is there, Start is offered.
      processState = { start: { state: "known", value: null }, owned: false };
      versionAnswer = { state: "known", value: "lms 0.3.1" };
      await act(async () => finish({ state: "known", value: null }));
      await within(tab).findByRole("button", { name: "Start" });
      expect(within(tab).queryByRole("button", { name: "Install LM Studio" })).toBeNull();
      expect(await within(tab).findByText("Installed by this app: lms 0.3.1")).toBeTruthy();
    });

    it("a failed install says so and keeps the offer", async () => {
      missing();
      offerAnswer = { state: "known", value: { version: null } };
      manageAnswer = () => Promise.reject("local_runtime_install_failed: sha256sum: FAILED");
      const tab = await tabOf();
      fireEvent.click(await within(tab).findByRole("button", { name: "Install LM Studio" }));
      const alert = await within(tab).findByRole("alert");
      expect(alert.textContent).toMatch(/The install failed/);
      expect(alert.getAttribute("title")).toMatch(/sha256sum: FAILED/);
      expect(within(tab).getByRole("button", { name: "Install LM Studio" })).toBeTruthy();
    });

    it("an unpinned install (the vendor's own script) says whose installer runs", async () => {
      missing();
      offerAnswer = { state: "known", value: { version: null } };
      const tab = await tabOf();
      const install = await within(tab).findByRole("button", { name: "Install LM Studio" });
      expect(install.getAttribute("title")).toMatch(/own installer in the install sandbox/);
    });

    it("without the install sandbox there is no offer, only the reason", async () => {
      missing();
      offerAnswer = { state: "unsupported", value: "fence_unavailable" };
      const tab = await tabOf();
      expect(await within(tab).findByText(/install sandbox .* is not available here, so nothing is installed/)).toBeTruthy();
      expect(within(tab).queryByRole("button", { name: "Install LM Studio" })).toBeNull();
      expect(calls("install_local_runtime")).toHaveLength(0);
    });

    it("where no install was measured it says so, offers none and the user's own copy stays connect-only", async () => {
      missing();
      const tab = await tabOf();
      expect(await within(tab).findByText(/No one-click install for this system yet/)).toBeTruthy();
      expect(within(tab).getByText(/this app never starts it/)).toBeTruthy();
      expect(within(tab).queryByRole("button", { name: "Install LM Studio" })).toBeNull();
      expect(within(tab).queryByRole("button", { name: "Start" })).toBeNull();
    });
  });

  describe("update", () => {
    const events: Record<string, (payload: unknown) => void> = {};
    beforeEach(() => {
      vi.mocked(listen).mockImplementation(((event: string, cb: (e: { payload: unknown }) => void) => {
        events[event] = (payload) => cb({ payload });
        return Promise.resolve(() => {});
      }) as never);
      versionAnswer = { state: "known", value: "llama-server b12900" };
    });
    const pinned = (): RuntimeAnswer<RuntimeUpdateOffer> => ({ state: "known", value: { installed: "b12900", target: "b12952" } });
    const llamaTab = async () => {
      saved = [info({ kind: "llama_server", baseUrl: "http://127.0.0.1:8080" })];
      return tabOf("llama.cpp server");
    };

    it("a pinned kind with an older copy says what is available and offers the update, which the backend runs and follows", async () => {
      down();
      updateOfferAnswer = pinned();
      let finish: (v: unknown) => void = () => {};
      manageAnswer = (cmd) => (cmd === "update_local_runtime" ? new Promise((resolve) => (finish = resolve)) : Promise.resolve({ state: "known", value: null }));
      const tab = await llamaTab();
      expect(await within(tab).findByText("llama.cpp server b12952 is available — installed is b12900")).toBeTruthy();
      expect(calls("local_runtime_update_offer")[0][1]).toEqual({ id: "rt-aaaa11" });
      const button = within(tab).getByRole("button", { name: "Update to b12952" }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
      fireEvent.click(button);
      await waitFor(() => expect(calls("update_local_runtime")).toHaveLength(1));
      expect(calls("update_local_runtime")[0][1]).toEqual({ id: "rt-aaaa11" });
      const busy = (await within(tab).findByRole("button", { name: "Updating llama.cpp server…" })) as HTMLButtonElement;
      expect(busy.disabled).toBe(true);
      expect((within(tab).getByRole("button", { name: "Start" }) as HTMLButtonElement).disabled).toBe(true);
      act(() => events["local-runtime-install-progress"]({ id: "rt-other1", line: "someone else's line" }));
      act(() => events["local-runtime-install-progress"]({ id: "rt-aaaa11", line: "Unpacked b12952" }));
      expect(await within(tab).findByText("Unpacked b12952")).toBeTruthy();
      expect(within(tab).queryByText("someone else's line")).toBeNull();
      // Done: process state, version and offer are read again; the offer is gone now.
      const reads = { process: calls("local_runtime_process").length, version: calls("local_runtime_installed_version").length, offer: calls("local_runtime_update_offer").length };
      updateOfferAnswer = { state: "unsupported", value: "up_to_date" };
      versionAnswer = { state: "known", value: "llama-server b12952" };
      await act(async () => finish({ state: "known", value: null }));
      expect(await within(tab).findByText("Installed by this app: llama-server b12952")).toBeTruthy();
      expect(calls("local_runtime_process").length).toBeGreaterThan(reads.process);
      expect(calls("local_runtime_installed_version").length).toBeGreaterThan(reads.version);
      expect(calls("local_runtime_update_offer").length).toBeGreaterThan(reads.offer);
      await waitFor(() => expect(within(tab).queryByRole("button", { name: /Update/ })).toBeNull());
      expect(within(tab).queryByText(/is available/)).toBeNull();
      expect(within(tab).queryByText("Unpacked b12952")).toBeNull();
    });

    it("LM Studio has no pin: a plain Update that says it reruns the vendor's installer", async () => {
      down();
      updateOfferAnswer = { state: "known", value: { installed: null, target: null } };
      const tab = await tabOf();
      const button = await within(tab).findByRole("button", { name: "Update" });
      expect(within(tab).getByText(/reruns LM Studio's installer, which fetches the current version/)).toBeTruthy();
      expect(button.getAttribute("title")).toMatch(/own installer in the install sandbox/);
      expect(within(tab).queryByText(/is available/)).toBeNull();
      fireEvent.click(button);
      await waitFor(() => expect(calls("update_local_runtime")).toHaveLength(1));
    });

    it("an up-to-date copy and the other reasons show nothing", async () => {
      for (const why of ["up_to_date", "not_installed", "no_install", "install_unmeasured", "fence_unavailable"]) {
        cleanup();
        down();
        updateOfferAnswer = { state: "unsupported", value: why };
        const tab = await llamaTab();
        await within(tab).findByRole("button", { name: "Start" });
        await waitFor(() => expect(calls("local_runtime_update_offer").length).toBeGreaterThan(0));
        expect(within(tab).queryByRole("button", { name: /Update/ }), why).toBeNull();
        expect(tab.textContent, why).not.toMatch(/up to date|available/i);
        invokeMock.mockClear();
      }
    });

    it("a failed offer read shows nothing", async () => {
      down();
      updateOfferAnswer = "local_runtime_unknown";
      const tab = await llamaTab();
      await within(tab).findByRole("button", { name: "Start" });
      expect(within(tab).queryByRole("button", { name: /Update/ })).toBeNull();
      expect(within(tab).queryByRole("alert")).toBeNull();
    });

    it("while this app runs the runtime the button is disabled with the reason, and no update is started", async () => {
      processState = { start: { state: "known", value: null }, owned: true };
      updateOfferAnswer = pinned();
      const tab = await llamaTab();
      const button = (await within(tab).findByRole("button", { name: "Update to b12952" })) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.title).toMatch(/Stop the runtime this app started first/);
      expect(within(tab).getAllByText(/Stop the runtime this app started first/).length).toBeGreaterThan(0);
      fireEvent.click(button);
      expect(calls("update_local_runtime")).toHaveLength(0);
    });

    it("a stop_first the backend answers anyway is shown", async () => {
      down();
      updateOfferAnswer = pinned();
      manageAnswer = () => Promise.resolve({ state: "unsupported", value: "stop_first" });
      const tab = await llamaTab();
      fireEvent.click(await within(tab).findByRole("button", { name: "Update to b12952" }));
      expect(await within(tab).findByText(/Stop the runtime this app started first/)).toBeTruthy();
      expect(within(tab).getByRole("button", { name: "Update to b12952" })).toBeTruthy();
    });

    it("a failed update says so as an install does, and keeps the offer", async () => {
      down();
      updateOfferAnswer = pinned();
      manageAnswer = () => Promise.reject("local_runtime_install_failed: sha256sum: FAILED");
      const tab = await llamaTab();
      fireEvent.click(await within(tab).findByRole("button", { name: "Update to b12952" }));
      const alert = await within(tab).findByRole("alert");
      expect(alert.textContent).toMatch(/The install failed/);
      expect(alert.getAttribute("title")).toMatch(/sha256sum: FAILED/);
      expect(within(tab).getByRole("button", { name: "Update to b12952" })).toBeTruthy();
    });

    it("a busy runtime says so in words", async () => {
      down();
      updateOfferAnswer = pinned();
      manageAnswer = () => Promise.reject("local_runtime_busy");
      const tab = await llamaTab();
      fireEvent.click(await within(tab).findByRole("button", { name: "Update to b12952" }));
      expect((await within(tab).findByRole("alert")).textContent).toMatch(/already going on/);
    });

    it("the offer is not read when the app has no copy, nor while the tab is hidden", async () => {
      down();
      updateOfferAnswer = pinned();
      processState = { start: { state: "unsupported", value: "not_installed" }, owned: false };
      const tab = await llamaTab();
      await within(tab).findByText(/No copy installed by this app/);
      expect(calls("local_runtime_update_offer")).toHaveLength(0);
      cleanup();
      invokeMock.mockClear();
      processState = { start: { state: "known", value: null }, owned: false };
      render(
        <PaneVisibleContext.Provider value={false}>
          <RuntimePanel runtime={info({ kind: "llama_server", baseUrl: "http://127.0.0.1:8080" })} active onRemoved={() => {}} />
        </PaneVisibleContext.Provider>,
      );
      render(<RuntimePanel runtime={info({ id: "rt-bbbb22", kind: "llama_server", baseUrl: "http://127.0.0.1:8081" })} active={false} onRemoved={() => {}} />);
      await act(async () => {});
      expect(calls("local_runtime_process")).toHaveLength(0);
      expect(calls("local_runtime_update_offer")).toHaveLength(0);
    });
  });

  it("an address that cannot be started from here is explained, not offered", async () => {
    down();
    processState = { start: { state: "unsupported", value: "not_local_address" }, owned: false };
    const tab = await tabOf();
    expect(await within(tab).findByText(/Only a server saved at 127\.0\.0\.1/)).toBeTruthy();
    expect(within(tab).queryByRole("button", { name: "Start" })).toBeNull();
  });

  describe("download", () => {
    let emit: (payload: unknown) => void = () => {};
    beforeEach(() => {
      vi.mocked(listen).mockImplementation(((event: string, cb: (e: { payload: unknown }) => void) => {
        if (event === "local-runtime-pull-progress") emit = (payload) => cb({ payload });
        return Promise.resolve(() => {});
      }) as never);
    });

    it("sends the typed name, shows the runtime's progress and reads the models when it ends", async () => {
      let finish: (v: unknown) => void = () => {};
      manageAnswer = () => new Promise((resolve) => (finish = resolve));
      const tab = await tabOf();
      await within(tab).findByText("qwen3-coder");
      const field = within(tab).getByRole("textbox", { name: "Model to download" }) as HTMLInputElement;
      expect(field.placeholder).toMatch(/user\/repo/);
      expect((within(tab).getByRole("button", { name: "Download" }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.change(field, { target: { value: " unsloth/Qwen3-0.6B-GGUF:Q8_0 " } });
      const readsBefore = calls("list_runtime_models").length;
      fireEvent.click(within(tab).getByRole("button", { name: "Download" }));
      await waitFor(() => expect(calls("pull_runtime_model")).toHaveLength(1));
      expect(calls("pull_runtime_model")[0][1]).toEqual({ id: "rt-aaaa11", model: "unsloth/Qwen3-0.6B-GGUF:Q8_0" });
      expect(await within(tab).findByText(/Starting the download of unsloth\/Qwen3-0.6B-GGUF:Q8_0/)).toBeTruthy();
      expect(field.disabled).toBe(true);
      // Another runtime's progress is not ours.
      act(() => emit({ id: "rt-other1", model: "unsloth/Qwen3-0.6B-GGUF:Q8_0", status: "downloading", completed: 90, total: 100 }));
      expect(within(tab).queryByText(/90%/)).toBeNull();
      act(() => emit({ id: "rt-aaaa11", model: "unsloth/Qwen3-0.6B-GGUF:Q8_0", status: "downloading", completed: 25, total: 100 }));
      expect(await within(tab).findByText(/\(25%\)/)).toBeTruthy();
      await act(async () => finish({ state: "known", value: null }));
      expect(await within(tab).findByText("Downloaded unsloth/Qwen3-0.6B-GGUF:Q8_0.")).toBeTruthy();
      await waitFor(() => expect(calls("list_runtime_models").length).toBeGreaterThan(readsBefore));
      expect(field.disabled).toBe(false);
      expect(field.value).toBe("");
    });

    it("a failed download is told in words and the models are read again anyway", async () => {
      manageAnswer = () => Promise.reject("local_runtime_pull_failed: the router reported the download failed");
      const tab = await tabOf();
      await within(tab).findByText("qwen3-coder");
      const readsBefore = calls("list_runtime_models").length;
      fireEvent.change(within(tab).getByRole("textbox", { name: "Model to download" }), { target: { value: "u/r" } });
      fireEvent.click(within(tab).getByRole("button", { name: "Download" }));
      expect((await within(tab).findByRole("alert")).textContent).toMatch(/download failed/);
      await waitFor(() => expect(calls("list_runtime_models").length).toBeGreaterThan(readsBefore));
    });

    it("Lemonade takes a catalog name, not a Hub path", async () => {
      saved = [info({ kind: "lemonade", baseUrl: "http://127.0.0.1:13305" })];
      const tab = await tabOf("Lemonade");
      await within(tab).findByText("qwen3-coder");
      expect((within(tab).getByRole("textbox", { name: "Model to download" }) as HTMLInputElement).placeholder).toMatch(/catalog/);
    });
  });

  describe("delete", () => {
    const removable = (ids: string[]): RuntimeModelList => ({ ...listOk(), removable: { state: "known", value: ids } });

    it("is offered per row where the runtime removes it, asks first and then reads the list again", async () => {
      lists["rt-aaaa11"] = removable(["llama-3.2-3b"]);
      const tab = await tabOf();
      await within(tab).findByText("qwen3-coder");
      const mine = within(rowOf(tab, "llama-3.2-3b")).getByRole("button", { name: "Delete" }) as HTMLButtonElement;
      expect(mine.disabled).toBe(false);
      // A model it will not remove: present, disabled, with its reason.
      const theirs = within(rowOf(tab, "qwen3-coder")).getByRole("button", { name: "Delete" }) as HTMLButtonElement;
      expect(theirs.disabled).toBe(true);
      expect(theirs.title).toMatch(/will not delete this model/);
      // Cancel: nothing deleted.
      fireEvent.click(mine);
      fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
      expect(calls("delete_runtime_model")).toHaveLength(0);
      const readsBefore = calls("list_runtime_models").length;
      fireEvent.click(mine);
      const confirm = (await screen.findAllByRole("button", { name: "Delete" })).find((b) => !tab.contains(b))!;
      fireEvent.click(confirm);
      await waitFor(() => expect(calls("delete_runtime_model")).toHaveLength(1));
      expect(calls("delete_runtime_model")[0][1]).toEqual({ id: "rt-aaaa11", model: "llama-3.2-3b" });
      await waitFor(() => expect(calls("list_runtime_models").length).toBeGreaterThan(readsBefore));
    });

    it("a runtime with no delete shows no Delete buttons and says so once", async () => {
      const tab = await tabOf();
      await within(tab).findByText("qwen3-coder");
      expect(within(tab).queryByRole("button", { name: "Delete" })).toBeNull();
      expect(within(tab).getByText("This runtime cannot delete models from here.")).toBeTruthy();
    });
  });
});

describe("installing another runtime from the Local models page and the Add dialog", () => {
  const freshAndMissing = (id: string) => {
    lists[id] = "not_running";
    probes[id] = "not_running";
    processState = { start: { state: "unsupported", value: "not_installed" }, owned: false };
  };
  const cardOf = async (name: string) => (await screen.findByRole("heading", { name })).closest("article") as HTMLElement;

  it("Install saves the kind at its usual address, opens its tab and runs the sandboxed install there", async () => {
    saved = [];
    offerAnswer = { state: "known", value: { version: "b1234" } };
    addAnswer = info({ id: "rt-new001", kind: "llama_server", baseUrl: "http://127.0.0.1:8080" });
    freshAndMissing("rt-new001");
    render(<RootOverlayHost />);
    openModels();
    expect(await screen.findByRole("heading", { name: "Other runtimes" })).toBeTruthy();
    const card = await cardOf("llama.cpp server");
    const install = await within(card).findByRole("button", { name: "Install" });
    await waitFor(() => expect((install as HTMLButtonElement).disabled).toBe(false));
    expect(within(card).getByText(/Version b1234/)).toBeTruthy();
    fireEvent.click(install);
    await waitFor(() => expect(section()).toBe("runtime:rt-new001"));
    expect(calls("add_local_runtime")[0][1]).toEqual({
      kind: "llama_server",
      baseUrl: "http://127.0.0.1:8080",
      label: null,
      listenerUid: null,
    });
    await waitFor(() => expect(calls("install_local_runtime")).toHaveLength(1));
    expect(calls("install_local_runtime")[0][1]).toEqual({ id: "rt-new001" });
  });

  it("a kind already added shows Open, which opens its tab; nothing is installed", async () => {
    offerAnswer = { state: "known", value: { version: null } };
    render(<RootOverlayHost />);
    openModels();
    const card = await cardOf("LM Studio");
    expect(within(card).getByText(/Added · http:\/\/127\.0\.0\.1:1234/)).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Open" }));
    await waitFor(() => expect(section()).toBe("runtime:rt-aaaa11"));
    expect(calls("add_local_runtime")).toHaveLength(0);
    expect(calls("install_local_runtime")).toHaveLength(0);
  });

  it("where no install is offered the card says why and Install stays disabled", async () => {
    saved = [];
    offerAnswer = { state: "unsupported", value: "fence_unavailable" };
    render(<RootOverlayHost />);
    openModels();
    const card = await cardOf("Lemonade");
    expect(await within(card).findByText(/install sandbox .* is not available here/)).toBeTruthy();
    expect((within(card).getByRole("button", { name: "Install" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("the row is gone once every installable kind is added", async () => {
    saved = [
      info(),
      info({ id: "rt-bbbb22", kind: "llama_server", baseUrl: "http://127.0.0.1:8080" }),
      info({ id: "rt-cccc33", kind: "lemonade", baseUrl: "http://127.0.0.1:13305" }),
    ];
    render(<RootOverlayHost />);
    openModels();
    await screen.findByRole("tab", { name: "Lemonade" });
    expect(screen.queryByRole("heading", { name: "Other runtimes" })).toBeNull();
  });

  it("Install & add in the dialog saves the typed address and runs the install in the new tab", async () => {
    saved = [];
    offerAnswer = { state: "known", value: { version: null } };
    freshAndMissing("rt-new001");
    render(<RootOverlayHost />);
    openModels();
    fireEvent.click(await screen.findByRole("button", { name: /Add runtime…/ }));
    const dialog = await screen.findByRole("dialog", { name: /Add a local-model runtime/ });
    const both = within(dialog).getByRole("button", { name: "Install & add" }) as HTMLButtonElement;
    await waitFor(() => expect(both.disabled).toBe(false));
    expect(both.title).toMatch(/installer in the install sandbox/);
    fireEvent.click(both);
    await waitFor(() => expect(section()).toBe("runtime:rt-new001"));
    expect(calls("add_local_runtime")[0][1]).toEqual({
      kind: "lmstudio",
      baseUrl: "http://127.0.0.1:1234",
      label: null,
      listenerUid: null,
    });
    await waitFor(() => expect(calls("install_local_runtime")).toHaveLength(1));
    expect(calls("install_local_runtime")[0][1]).toEqual({ id: "rt-new001" });
  });

  it("an install request is used up when the app already has a copy: Start is offered, nothing installs", async () => {
    saved = [];
    offerAnswer = { state: "known", value: { version: "b1234" } };
    addAnswer = info({ id: "rt-new001", kind: "llama_server", baseUrl: "http://127.0.0.1:8080" });
    lists["rt-new001"] = "not_running";
    probes["rt-new001"] = "not_running";
    render(<RootOverlayHost />);
    openModels();
    const card = await cardOf("llama.cpp server");
    const install = await within(card).findByRole("button", { name: "Install" });
    await waitFor(() => expect((install as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(install);
    expect(await screen.findByRole("button", { name: "Start" })).toBeTruthy();
    expect(calls("install_local_runtime")).toHaveLength(0);
  });
});
