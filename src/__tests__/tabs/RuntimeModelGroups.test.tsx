/**
 * The + menu's saved-runtime groups (`components/tabs/runtimeModelGroups`):
 * one group per runtime, model first then agent, a pick through the one funnel
 * "Open with" uses, a runtime that does not answer as one row, and no group
 * where a runtime tab may not start.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, fireEvent, screen, waitFor, act } from "@testing-library/react";

const { mockInvoke, openMock } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  openMock: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../lib/agents/runtimeOpen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/agents/runtimeOpen")>()),
  openModelOnRuntime: openMock,
}));

import { NewTabMenu } from "../../components/tabs/NewTabMenu";
import { RUNTIME_MODEL_CAP, runtimeModelMenuGroups, type RuntimeGroupSource } from "../../components/tabs/runtimeModelGroups";
import type { LocalDriverInfo } from "../../lib/agents/localDrivers";
import { translate } from "../../lib/i18n";
import { __resetLocalRuntimesForTests, useLocalRuntimesStore } from "../../stores/localRuntimes";
import { useModelsOverlayStore } from "../../stores/modelsOverlay";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import type { LocalRuntimeInfo, ProjectEntry, RuntimeModelList } from "../../types";

const en = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate("en", key, vars);

const runtime = (id: string, label: string, kind = "lmstudio"): LocalRuntimeInfo => ({
  id,
  kind,
  label,
  baseUrl: "http://127.0.0.1:1234",
  listenerUid: null,
  remote: false,
  status: "ok",
  problem: null,
});

const listing = (models: string[], resident: string[] = []): RuntimeModelList => ({
  models: { state: "known", value: models.map((id) => ({ id, size: null, contextLength: null })) },
  resident: { state: "known", value: resident },
  load: { state: "known", value: null },
  removable: { state: "unsupported", value: "no_delete_api" },
});

const driver = (id: string, label: string, extra: Partial<LocalDriverInfo> = {}): LocalDriverInfo => ({
  id,
  label,
  available: true,
  needs_tools_unsupported: false,
  heavy_harness: false,
  ...extra,
});

const DRIVERS = [
  driver("opencode", "OpenCode"),
  driver("codex", "Codex", { available: false, reason: "needs_responses_api" }),
];

/** A backend with two saved runtimes: `lm` answers with two models, `ll` is down. */
function backend(over: Partial<Record<string, (args: Record<string, unknown>) => unknown>> = {}) {
  mockInvoke.mockImplementation((cmd: string, args: Record<string, unknown> = {}) => {
    const own = over[cmd];
    if (own) return own(args);
    switch (cmd) {
      case "list_local_runtimes":
        return Promise.resolve([runtime("lm", "My LM"), runtime("ll", "My llama", "llama_server")]);
      case "list_runtime_models":
        return args.id === "lm" ? Promise.resolve(listing(["qwen-coder", "gemma"], ["gemma"])) : Promise.reject("not_running");
      case "list_local_drivers":
        return Promise.resolve(args.runtimeId ? DRIVERS : []);
      default:
        return Promise.resolve(null);
    }
  });
}

const proj = (extra: Partial<ProjectEntry> = {}): ProjectEntry =>
  ({ id: "p1", name: "P", status: "active", position: 1, local_file: "/w/p1/project.json", directory: "/w/p1", ...extra }) as ProjectEntry;

function open(props: { hostPinned?: boolean; localModelsOnly?: boolean } = {}) {
  const onPick = vi.fn();
  const onClose = vi.fn();
  render(
    <NewTabMenu
      scope="p1"
      projectCwd="/w/p1"
      anchor={{ x: 0, y: 0 }}
      onPick={onPick}
      onClose={onClose}
      onManageAgents={vi.fn()}
      {...props}
    />,
  );
  return { onPick, onClose };
}

const listCalls = (cmd: string) => mockInvoke.mock.calls.filter(([c]) => c === cmd);

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  mockInvoke.mockReset();
  openMock.mockReset();
  openMock.mockResolvedValue(null);
  __resetLocalRuntimesForTests();
  useProjectsStore.setState({ projects: [proj()] });
  useSettingsStore.setState({ settings: { other_runtimes: true }, loaded: true } as never);
});
afterEach(cleanup);

describe("the + menu's runtime groups", () => {
  it("gives every saved runtime its own group, titled with its name, its models in memory first", async () => {
    backend();
    open();
    await screen.findByText("My LM models");
    expect(screen.getByText("My llama models")).toBeTruthy();
    const rows = await screen.findAllByRole("button", { name: /(gemma|qwen-coder)$/ });
    expect(rows.map((b) => b.textContent)).toEqual(["●gemma", "◇qwen-coder"]);
  });

  it("lists the agents of a model in its fly-out, and a pick goes through openModelOnRuntime", async () => {
    backend();
    const { onPick, onClose } = open();
    fireEvent.click(await screen.findByRole("button", { name: /qwen-coder$/ }));
    fireEvent.click(await screen.findByRole("button", { name: "OpenCode" }));
    // Read for that model of that runtime, once, when its fly-out opened.
    expect(listCalls("list_local_drivers").filter(([, a]) => a.runtimeId)).toEqual([
      ["list_local_drivers", { model: "qwen-coder", runtimeId: "lm" }],
    ]);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(openMock).toHaveBeenCalledTimes(1);
    const call = openMock.mock.calls[0][0];
    expect(call).toMatchObject({
      scope: "p1",
      runtime: { id: "lm", label: "My LM", resident: false, load: { state: "known", value: null } },
      driver: "opencode",
      driverLabel: "OpenCode",
      model: "qwen-coder",
      cwd: "/w/p1",
    });
    // The tab lands the way this menu lands its others.
    call.add({ label: "x", cmd: "y", cwd: "/w/p1", kind: "agent" });
    expect(onPick).toHaveBeenCalledWith({ label: "x", cmd: "y", cwd: "/w/p1", kind: "agent" });
  });

  it("greys an agent that cannot drive the model, with its reason under it", async () => {
    backend();
    open();
    fireEvent.click(await screen.findByRole("button", { name: /gemma$/ }));
    const codex = (await screen.findByRole("button", { name: "Codex" })) as HTMLButtonElement;
    expect(codex.disabled).toBe(true);
    const why = en("localRuntime.open.why.needs_responses_api", { agent: "Codex", model: "gemma" });
    expect(screen.getByText(why)).toBeTruthy();
    expect((screen.getByRole("button", { name: "OpenCode" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps a refused pick's reason under its row and the menu open", async () => {
    backend();
    openMock.mockRejectedValue("local_runtime_api_missing: no /v1/responses");
    const { onClose } = open();
    fireEvent.click(await screen.findByRole("button", { name: /gemma$/ }));
    fireEvent.click(await screen.findByRole("button", { name: "OpenCode" }));
    await screen.findByText(en("localRuntime.err.local_runtime_api_missing"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows one Not running row for a runtime that does not answer, opening its tab in the Models view", async () => {
    backend();
    const { onClose } = open();
    const row = await screen.findByRole("button", { name: new RegExp(`${en("localRuntime.newTab.notRunning")}$`) });
    fireEvent.click(row);
    expect(onClose).toHaveBeenCalled();
    expect(useModelsOverlayStore.getState().modelsSection).toBe("runtime:ll");
  });

  it("paints before the listing answers, from the session's last listing when there is one", async () => {
    // Nothing ever answers the listing.
    backend({ list_runtime_models: () => new Promise(() => {}) });
    open();
    await screen.findByText("My LM models");
    expect(screen.getAllByText(en("localRuntime.newTab.listing")).length).toBe(2);
    // The rest of the menu is there meanwhile.
    expect(screen.getAllByText(en("newTabMenu.groupShell")).length).toBeGreaterThan(0);
    cleanup();

    useLocalRuntimesStore.setState({
      listings: { lm: { state: "up", models: [{ id: "kept", size: null, contextLength: null }], resident: null, load: null } },
    });
    open();
    expect(await screen.findByRole("button", { name: /kept$/ })).toBeTruthy();
  });

  it("offers no group while the other runtimes are switched off, and lists nothing", async () => {
    backend();
    useSettingsStore.setState({ settings: {}, loaded: true } as never);
    useLocalRuntimesStore.setState({ runtimes: [runtime("lm", "My LM")] });
    open();
    await act(async () => {});
    expect(screen.queryByText("My LM models")).toBeNull();
    expect(listCalls("list_local_runtimes")).toEqual([]);
    expect(listCalls("list_runtime_models")).toEqual([]);
  });

  it.each([
    ["a Local models only project", { localModelsOnly: true }],
    ["a remote-only or VM project with no runtime on its host", { hostPinned: true }],
  ])("offers no group in %s and lists nothing", async (_what, props) => {
    backend();
    useLocalRuntimesStore.setState({ runtimes: [runtime("lm", "My LM")] });
    open(props);
    await act(async () => {});
    expect(screen.queryByText("My LM models")).toBeNull();
    expect(listCalls("list_runtime_models")).toEqual([]);
  });
});

describe("runtimeModelMenuGroups", () => {
  const source = (models: number, extra: Partial<RuntimeGroupSource> = {}): RuntimeGroupSource => ({
    id: "lm",
    name: "My LM",
    listing: {
      state: "up",
      models: Array.from({ length: models }, (_, i) => ({ id: `m${i}`, size: null, contextLength: null })),
      resident: null,
      load: null,
    },
    ...extra,
  });
  const build = (sources: RuntimeGroupSource[], onManage?: (id: string) => void) =>
    runtimeModelMenuGroups({
      runtimes: sources,
      agentsFor: () => null,
      onOpenModel: vi.fn(),
      onPick: vi.fn(),
      onManage,
      t: en as never,
    });

  it("caps a long list with a door to the Models view, while a search still finds every model", () => {
    const onManage = vi.fn();
    const [group] = build([source(RUNTIME_MODEL_CAP + 2)], onManage);
    expect(group.entries).toHaveLength(RUNTIME_MODEL_CAP + 2);
    expect(group.compactEntries).toHaveLength(RUNTIME_MODEL_CAP + 1);
    const door = group.compactEntries![RUNTIME_MODEL_CAP];
    expect(door.label).toBe(en("localRuntime.newTab.allModels", { count: RUNTIME_MODEL_CAP + 2, runtime: "My LM" }));
    door.onPick();
    expect(onManage).toHaveBeenCalledWith("lm");
    expect(build([source(RUNTIME_MODEL_CAP)], onManage)[0].compactEntries).toBeUndefined();
  });

  it("takes a second title part and a listing from outside, and fetches nothing itself", () => {
    const [group] = build([source(1, { where: "gpu-box" })]);
    expect(group.label).toBe("My LM models · gpu-box");
    expect(group.untested).toBe("localRuntime.newTab");
    expect(group.entries.map((e) => e.label)).toEqual(["m0"]);
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("says the agents are being read until they are", () => {
    const [group] = build([source(1)]);
    const agents = group.entries[0].moreEntries!;
    expect(agents.map((e) => [e.label, e.disabled])).toEqual([[en("localRuntime.open.checking"), true]]);
  });
});
