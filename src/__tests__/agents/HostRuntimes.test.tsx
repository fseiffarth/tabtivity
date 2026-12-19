/**
 * Runtimes on a connected machine, the frontend half (plan step 1h): the Add
 * dialog's machine mode, the status line of a runtime's tab, the + menu's host
 * groups and "Find models on <machine>" rows, the Find dialog, the
 * first-forward question, `user_started`, the unattended machine connection
 * and the Ports list. The backend is mocked at `invoke`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, fireEvent, screen, waitFor, act, within } from "@testing-library/react";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}));

import { AddRuntimeDialog } from "../../components/models/AddRuntimeDialog";
import { RuntimePanel } from "../../components/models/RuntimePanel";
import { RuntimeDialogsHost } from "../../components/models/RuntimeDialogsHost";
import { NewTabMenu } from "../../components/tabs/NewTabMenu";
import { FIND_ROW_CAP, findMachineGroup } from "../../components/tabs/runtimeModelGroups";
import { PortForwardList } from "../../components/projects/PortForwardList";
import { translate } from "../../lib/i18n";
import {
  confirmRuntimeTunnel,
  registerTunnelAsker,
  resetTunnelConfirmations,
} from "../../lib/agents/runtimeTunnelConfirm";
import {
  __resetHostRuntimesForTests,
  retryMachineConnectionsOnce,
  sweepMachineConnections,
} from "../../lib/agents/hostRuntimeRefresh";
import { projectForwardRows, type PortForwardRow } from "../../lib/remote/portForward";
import { tabTerminalSpawn } from "../../lib/terminal/terminalSpawn";
import { __resetLocalRuntimesForTests, useLocalRuntimesStore } from "../../stores/localRuntimes";
import { useRuntimeDialogsStore } from "../../stores/runtimeDialogs";
import { useModelsOverlayStore } from "../../stores/modelsOverlay";
import { useProjectsStore } from "../../stores/projects";
import { useGlobalMachinesStore } from "../../stores/remote/globalMachines";
import { useMachineConnectionsStore } from "../../stores/remote/machineConnections";
import { useSettingsStore } from "../../stores/settings";
import { toSavedTabEntry, type TabEntry } from "../../stores/tabs";
import { restoreSavedTab } from "../../stores/tabs/tabEntries";
import type {
  LocalRuntimeInfo,
  ProjectEntry,
  RemoteRuntimeHost,
  RuntimeHostInfo,
  RuntimeHostState,
  RuntimeModelList,
} from "../../types";

const en = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate("en", key, vars);

const MACHINE: RemoteRuntimeHost = { source: "machine", machineId: "m1", label: "Lab box", connected: true, hasRuntime: false };

const hostInfo = (over: Partial<RuntimeHostInfo> = {}): RuntimeHostInfo => ({
  label: "Lab box",
  remotePort: 8000,
  state: "ok",
  hasKey: false,
  source: { kind: "global_machine", id: "m1" },
  ...over,
});

const hostRuntime = (over: Partial<RuntimeHostInfo> = {}, id = "rt-host01"): LocalRuntimeInfo => ({
  id,
  kind: "openai_compat",
  label: "vLLM on Lab box",
  baseUrl: null,
  listenerUid: null,
  remote: true,
  status: "ok",
  problem: null,
  host: hostInfo(over),
});

const listing = (models: string[]): RuntimeModelList => ({
  models: { state: "known", value: models.map((id) => ({ id, size: null, contextLength: null })) },
  resident: { state: "unsupported", value: "no_residency_api" },
  load: { state: "unsupported", value: "no_load_api" },
  removable: { state: "unsupported", value: "no_delete_api" },
});

type Handler = (args: Record<string, unknown>) => unknown;
function backend(over: Record<string, Handler> = {}) {
  mockInvoke.mockImplementation((cmd: string, args: Record<string, unknown> = {}) => {
    const own = over[cmd];
    if (own) return Promise.resolve().then(() => own(args));
    switch (cmd) {
      case "list_local_runtimes":
        return Promise.resolve([]);
      case "remote_runtime_hosts":
        return Promise.resolve([MACHINE]);
      case "machine_connections":
        return Promise.resolve([]);
      case "port_forward_list":
      case "list_local_drivers":
        return Promise.resolve([]);
      case "list_runtime_models":
        return Promise.resolve(listing([]));
      default:
        return Promise.resolve(null);
    }
  });
}

const calls = (cmd: string) => mockInvoke.mock.calls.filter(([c]) => c === cmd);

/** Answer the first-forward question with Connect. */
async function sayConnect() {
  const dialog = await screen.findByRole("dialog", { name: en("localRuntime.forward.title") });
  fireEvent.click(within(dialog).getByRole("button", { name: en("localRuntime.forward.yes") }));
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  mockInvoke.mockReset();
  __resetLocalRuntimesForTests();
  __resetHostRuntimesForTests();
  resetTunnelConfirmations();
  useSettingsStore.setState({ settings: { other_runtimes: true }, loaded: true } as never);
  useRuntimeDialogsStore.setState({ find: null });
  useModelsOverlayStore.setState({ addRuntime: null });
  useMachineConnectionsStore.setState({ ids: [], busy: {} });
});
afterEach(cleanup);

// ── The Add dialog on a connected machine ───────────────────────────────────

describe("Add runtime… on a connected machine", () => {
  const openDialog = () => {
    const onAdded = vi.fn();
    render(
      <>
        <AddRuntimeDialog onClose={vi.fn()} onAdded={onAdded} machine={{ source: "machine", machineId: "m1" }} />
        <RuntimeDialogsHost />
      </>,
    );
    return { onAdded };
  };

  it("sends ids and numbers, never a URL or a host name, then the typed key", async () => {
    backend({
      add_remote_runtime: () => ({ runtime: hostRuntime({ state: "needs_key" }) }),
      set_runtime_key: () => ({ runtime: hostRuntime() }),
    });
    const { onAdded } = openDialog();
    await screen.findByText(en("localRuntime.host.loopbackOnly", { machine: "Lab box" }));
    fireEvent.change(screen.getByLabelText(en("localRuntime.host.key")), { target: { value: "test-key-xyz" } });
    fireEvent.click(screen.getByRole("button", { name: en("common.add") }));
    // The first forward asks, naming both ends.
    await screen.findByText(en("localRuntime.forward.confirm", { machine: "Lab box", port: 8000 }));
    await sayConnect();
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    const [[, args]] = calls("add_remote_runtime");
    expect(args).toEqual({
      kind: "openai_compat",
      machine: { source: "machine", machineId: "m1" },
      remotePort: 8000,
      remotePrefix: null,
      label: "vLLM on Lab box",
      remoteListenerUid: null,
    });
    expect(JSON.stringify(args)).not.toMatch(/:\/\/|127\.0\.0\.1|localhost/);
    expect(calls("set_runtime_key")).toEqual([["set_runtime_key", { id: "rt-host01", key: "test-key-xyz" }]]);
    expect(onAdded.mock.calls[0][0].host.state).toBe("ok");
  });

  it("pre-fills the port per server while the user has not typed one", async () => {
    backend();
    openDialog();
    const port = (await screen.findByLabelText(en("localRuntime.host.port"))) as HTMLInputElement;
    expect(port.value).toBe("8000");
    fireEvent.click(screen.getByRole("button", { name: en("localRuntime.server.other") }));
    expect(port.value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: en("localRuntime.server.vllm") }));
    expect(port.value).toBe("8000");
    fireEvent.change(port, { target: { value: "9001" } });
    fireEvent.click(screen.getByRole("button", { name: en("localRuntime.server.other") }));
    expect(port.value).toBe("9001");
  });

  it("offers Connect for a machine that is not connected, and holds Add", async () => {
    backend({ remote_runtime_hosts: () => [{ ...MACHINE, connected: false }] });
    openDialog();
    const connect = await screen.findByRole("button", { name: en("localRuntime.host.connect") });
    expect(screen.getByText(en("localRuntime.host.connectFirst", { machine: "Lab box" }))).toBeTruthy();
    expect((screen.getByRole("button", { name: en("common.add") }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(connect);
    await waitFor(() =>
      expect(calls("machine_connection_open")).toEqual([
        ["machine_connection_open", { machineId: "m1", password: null, background: false }],
      ]),
    );
    expect(calls("add_remote_runtime")).toHaveLength(0);
  });
});

// ── The runtime's tab ────────────────────────────────────────────────────────

describe("the tab of a runtime on a connected machine", () => {
  const panel = (rt: LocalRuntimeInfo) => {
    useLocalRuntimesStore.setState({ runtimes: [rt], loaded: true });
    render(
      <>
        <RuntimePanel runtime={rt} active onRemoved={vi.fn()} />
        <RuntimeDialogsHost />
      </>,
    );
  };

  const CASES: [RuntimeHostState, string, string | null][] = [
    ["unsupported_os", en("localRuntime.status.unsupportedOs"), null],
    ["host_disconnected", en("localRuntime.status.hostDisconnected", { machine: "Lab box" }), en("localRuntime.host.connect")],
    ["tunnel_down", en("localRuntime.status.tunnelDown", { machine: "Lab box" }), en("localRuntime.connectTunnel")],
    [
      "listener_refused",
      en("localRuntime.status.listenerRefused", { account: "alice", port: 8000, machine: "Lab box" }),
      en("localRuntime.useAccount"),
    ],
    ["owner_unknown", en("localRuntime.status.ownerUnknown", { port: 8000, machine: "Lab box" }), en("ollama.refresh")],
    ["not_answering", en("localRuntime.status.notAnswering", { port: 8000, machine: "Lab box" }), en("ollama.refresh")],
    ["needs_key", en("localRuntime.status.needsKey"), en("localRuntime.host.keySave")],
    ["ok", en("localRuntime.status.onHost", { machine: "Lab box", port: 8000 }), en("localRuntime.disconnect")],
  ];

  it.each(CASES)("%s: one line, with its action", async (state, line, action) => {
    backend({ list_runtime_models: () => listing(["m-a"]), probe_local_runtime: () => null });
    panel(hostRuntime({ state, note: state === "listener_refused" ? { uid: 1001, account: "alice" } : undefined }));
    const status = await screen.findByText(line);
    expect(status.getAttribute("data-host-state")).toBe(state);
    if (action) expect(await screen.findByRole("button", { name: action })).toBeTruthy();
    for (const other of [en("localRuntime.connectTunnel"), en("localRuntime.useAccount"), en("localRuntime.disconnect")]) {
      if (other !== action) expect(screen.queryByRole("button", { name: other })).toBeNull();
    }
  });

  it("is never dialled while its tunnel is down, and Connect tunnel asks first", async () => {
    backend({ open_runtime_tunnel: () => ({ runtime: hostRuntime() }), list_runtime_models: () => listing(["m-a"]) });
    panel(hostRuntime({ state: "tunnel_down" }));
    fireEvent.click(await screen.findByRole("button", { name: en("localRuntime.connectTunnel") }));
    await sayConnect();
    await waitFor(() => expect(calls("open_runtime_tunnel")).toEqual([["open_runtime_tunnel", { id: "rt-host01" }]]));
    // Listed only once the tunnel is up.
    await waitFor(() => expect(calls("list_runtime_models").length).toBeGreaterThan(0));
  });

  it("Use this account's server stores the uid and opens again", async () => {
    backend({ open_runtime_tunnel: () => ({ runtime: hostRuntime() }) });
    panel(hostRuntime({ state: "listener_refused", note: { uid: 1001, account: "alice" } }));
    fireEvent.click(await screen.findByRole("button", { name: en("localRuntime.useAccount") }));
    await sayConnect();
    await waitFor(() => expect(calls("open_runtime_tunnel")).toHaveLength(1));
    expect(calls("set_runtime_listener_uid")).toEqual([["set_runtime_listener_uid", { id: "rt-host01", uid: 1001 }]]);
  });

  it("offers no start, stop, install, update, download or delete", async () => {
    backend({
      list_runtime_models: () => ({ ...listing(["m-a"]), removable: { state: "known", value: ["m-a"] } }),
      probe_local_runtime: () => null,
    });
    panel(hostRuntime());
    await screen.findByText("m-a");
    for (const name of [/^Start/, /^Stop/, /^Install/, /^Update/, /^Download$/, /^Delete$/]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(mockInvoke.mock.calls.filter(([c]) => /process|install|update|pull/.test(c as string))).toEqual([]);
  });

  it("the key field never shows a stored key, only that one is saved", async () => {
    backend({ list_runtime_models: () => listing(["m-a"]), probe_local_runtime: () => null });
    panel(hostRuntime({ hasKey: true }));
    const field = (await screen.findByLabelText(new RegExp(en("localRuntime.host.key").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))) as HTMLInputElement;
    expect(field.type).toBe("password");
    expect(field.value).toBe("");
    expect(field.placeholder).toBe(en("localRuntime.host.keySaved"));
    expect(screen.getByRole("button", { name: en("localRuntime.host.keyRemove") })).toBeTruthy();
  });
});

// ── The + menu ───────────────────────────────────────────────────────────────

const proj = (extra: Partial<ProjectEntry> = {}): ProjectEntry =>
  ({ id: "p1", name: "P", status: "active", position: 1, local_file: "/w/p1/project.json", directory: "/w/p1", ...extra }) as ProjectEntry;

function openMenu(props: { localModelsOnly?: boolean } = {}) {
  const onPick = vi.fn();
  const onClose = vi.fn();
  render(
    <>
      <NewTabMenu
        scope="p1"
        projectCwd="/w/p1"
        anchor={{ x: 0, y: 0 }}
        onPick={onPick}
        onClose={onClose}
        onManageAgents={vi.fn()}
        {...props}
      />
      <RuntimeDialogsHost />
    </>,
  );
  return { onPick, onClose };
}

const GROUP = en("localRuntime.newTab.groupModelsWhere", { runtime: "vLLM on Lab box", where: "Lab box" });
const LISTED = { models: [{ id: "qwen-big" }], at: 1 };

describe("the + menu and a runtime on a connected machine", () => {
  beforeEach(() => useProjectsStore.setState({ projects: [proj()] }));

  it("shows a host group only after a first listing, and opening the menu dials nothing for it", async () => {
    backend({ list_local_runtimes: () => [hostRuntime({ state: "tunnel_down" })] });
    openMenu();
    await waitFor(() => expect(calls("list_local_runtimes").length).toBeGreaterThan(0));
    await waitFor(() => expect(useLocalRuntimesStore.getState().runtimes).toHaveLength(1));
    expect(screen.queryByText(GROUP)).toBeNull();
    cleanup();

    backend({ list_local_runtimes: () => [hostRuntime({ state: "tunnel_down", lastListing: LISTED })] });
    openMenu();
    expect(await screen.findByText(GROUP)).toBeTruthy();
    expect(screen.getByRole("button", { name: /qwen-big/ })).toBeTruthy();
    for (const cmd of ["list_runtime_models", "open_runtime_tunnel", "find_remote_runtime", "machine_connection_open"]) {
      expect(calls(cmd), cmd).toEqual([]);
    }
  });

  it("is not offered in a Local models only project", async () => {
    backend({ list_local_runtimes: () => [hostRuntime({ lastListing: LISTED })] });
    useLocalRuntimesStore.setState({ runtimes: [hostRuntime({ lastListing: LISTED })], loaded: true });
    openMenu({ localModelsOnly: true });
    await screen.findAllByText(en("newTabMenu.groupShell"));
    expect(screen.queryByText(GROUP)).toBeNull();
    expect(screen.queryByText(en("localRuntime.findOnMachine.row", { machine: "Lab box" }))).toBeNull();
  });

  it("a pick asks, opens the tunnel, checks the model and starts the tab with user_started", async () => {
    let opened = false;
    backend({
      list_local_runtimes: () => [hostRuntime({ state: opened ? "ok" : "tunnel_down", lastListing: LISTED })],
      list_local_drivers: () => [
        // Before the tunnel the backend can only say it is down: still a pick.
        { id: "opencode", label: "OpenCode", available: false, needs_tools_unsupported: false, heavy_harness: false, reason: "local_runtime_tunnel_down" },
      ],
      open_runtime_tunnel: () => {
        opened = true;
        return { runtime: hostRuntime({ lastListing: LISTED }) };
      },
      prepare_local_launch: () => ({ cmd: "opencode", args: ["--model", "rt-host01/qwen-big"] }),
    });
    const { onPick, onClose } = openMenu();
    fireEvent.click(await screen.findByRole("button", { name: /qwen-big/ }));
    const agent = (await screen.findByRole("button", { name: "OpenCode" })) as HTMLButtonElement;
    expect(agent.disabled).toBe(false);
    fireEvent.click(agent);
    expect(onClose).toHaveBeenCalled();
    await sayConnect();
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1));
    expect(calls("open_runtime_tunnel")).toEqual([["open_runtime_tunnel", { id: "rt-host01" }]]);
    const spec = onPick.mock.calls[0][0] as TabEntry;
    expect(spec.userStarted).toBe(true);
    expect(spec.localRuntime).toBe("rt-host01");
    expect(tabTerminalSpawn({ ...spec, key: "t1" }, "p1", { terminalCwd: "/w/p1" }).userStarted).toBe(true);
  });

  it("a pick whose model is gone after the tunnel opened starts nothing and says why", async () => {
    backend({
      list_local_runtimes: () => [hostRuntime({ state: "tunnel_down", lastListing: LISTED })],
      list_local_drivers: () => [
        { id: "opencode", label: "OpenCode", available: true, needs_tools_unsupported: false, heavy_harness: false },
      ],
      open_runtime_tunnel: () => ({ runtime: hostRuntime({ lastListing: { models: [{ id: "other" }], at: 2 } }) }),
    });
    const { onPick } = openMenu();
    fireEvent.click(await screen.findByRole("button", { name: /qwen-big/ }));
    fireEvent.click(await screen.findByRole("button", { name: "OpenCode" }));
    await sayConnect();
    await screen.findByText(en("localRuntime.err.local_runtime_model_not_listed"));
    expect(onPick).not.toHaveBeenCalled();
    expect(calls("prepare_local_launch")).toEqual([]);
  });

  it("shows a Find row only for a connected machine without a runtime, and a click opens the dialog", async () => {
    backend({
      remote_runtime_hosts: () => [
        MACHINE,
        { source: "machine", machineId: "m2", label: "Off box", connected: false, hasRuntime: false },
        { source: "project", projectId: "p9", hostId: "primary", label: "Has one", connected: true, hasRuntime: true },
      ],
    });
    const { onClose } = openMenu();
    const row = await screen.findByRole("button", { name: new RegExp(en("localRuntime.findOnMachine.row", { machine: "Lab box" })) });
    expect(screen.queryByText(en("localRuntime.findOnMachine.row", { machine: "Off box" }))).toBeNull();
    expect(screen.queryByText(en("localRuntime.findOnMachine.row", { machine: "Has one" }))).toBeNull();
    expect(calls("find_remote_runtime")).toEqual([]);
    fireEvent.click(row);
    expect(onClose).toHaveBeenCalled();
    expect(useRuntimeDialogsStore.getState().find).toMatchObject({ machine: { source: "machine", machineId: "m1" }, label: "Lab box", scope: "p1" });
  });

  it("more than three machines collapse into one row that opens the Add dialog", () => {
    const hosts = Array.from({ length: FIND_ROW_CAP + 1 }, (_, i) => ({ ...MACHINE, machineId: `m${i}`, label: `Box ${i}` }));
    const onFind = vi.fn();
    const onAddDialog = vi.fn();
    const group = findMachineGroup({ hosts, onFind, onAddDialog, t: en })!;
    expect(group.entries.map((e) => e.label)).toEqual([en("localRuntime.findOnMachine.many")]);
    group.entries[0].onPick();
    expect(onAddDialog).toHaveBeenCalled();
    expect(findMachineGroup({ hosts: hosts.slice(0, FIND_ROW_CAP), onFind, onAddDialog, t: en })!.entries).toHaveLength(FIND_ROW_CAP);
    expect(findMachineGroup({ hosts: [], onFind, onAddDialog, t: en })).toBeNull();
  });
});

// ── The Find dialog ──────────────────────────────────────────────────────────

describe("Find models on <machine>", () => {
  const find = async (answers: Handler) => {
    backend({ find_remote_runtime: answers });
    render(<RuntimeDialogsHost />);
    act(() => useRuntimeDialogsStore.getState().openFind({ machine: { source: "machine", machineId: "m1" }, label: "Lab box", scope: "p1" }));
    await sayConnect();
  };

  it("added: the models, and a model's agents to start from", async () => {
    await find(() => ({ found: "added", runtime: hostRuntime({ lastListing: LISTED }) }));
    fireEvent.click(await screen.findByRole("button", { name: "qwen-big" }));
    await waitFor(() => expect(calls("list_local_drivers")).toEqual([["list_local_drivers", { model: "qwen-big", runtimeId: "rt-host01" }]]));
    expect(calls("find_remote_runtime")).toEqual([["find_remote_runtime", { machine: { source: "machine", machineId: "m1" }, remoteListenerUid: null }]]);
  });

  it("added but the server wants a key: the key field", async () => {
    await find(() => ({ found: "added", runtime: hostRuntime({ state: "needs_key" }), problem: "local_runtime_needs_key" }));
    expect(await screen.findByLabelText(new RegExp(en("localRuntime.host.key").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))).toBeTruthy();
  });

  it("other_account: whose server, and asking again with its uid", async () => {
    let n = 0;
    await find(() => (n++ === 0 ? { found: "other_account", uid: 1001, account: "alice" } : { found: "nobody" }));
    await screen.findByText(en("localRuntime.find.otherAccount", { account: "alice", machine: "Lab box", port: 8000 }));
    fireEvent.click(screen.getByRole("button", { name: en("localRuntime.useAccount") }));
    await screen.findByText(en("localRuntime.find.nobody", { machine: "Lab box", port: 8000 }));
    expect(calls("find_remote_runtime")[1][1]).toEqual({ machine: { source: "machine", machineId: "m1" }, remoteListenerUid: 1001 });
  });

  it.each([
    ["nobody", "localRuntime.find.nobody"],
    ["owner_unknown", "localRuntime.find.ownerUnknown"],
  ] as const)("%s: the sentence and a door to the Add dialog", async (found, key) => {
    await find(() => ({ found }));
    await screen.findByText(en(key, { machine: "Lab box", port: 8000 }));
    fireEvent.click(screen.getByRole("button", { name: en("localRuntime.find.addOther") }));
    expect(useModelsOverlayStore.getState().addRuntime).toEqual({ machine: { source: "machine", machineId: "m1" } });
    expect(useRuntimeDialogsStore.getState().find).toBeNull();
  });

  it("a refused find says why", async () => {
    await find(() => {
      throw "local_runtime_host_disconnected";
    });
    expect((await screen.findByRole("alert")).textContent).toBe(en("localRuntime.err.local_runtime_host_disconnected"));
  });
});

// ── The first-forward question ──────────────────────────────────────────────

describe("the first-forward confirmation", () => {
  it("asks once per runtime per session; a no is not remembered", async () => {
    const ask = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    registerTunnelAsker(ask);
    const ends = { host: "Lab box", port: 8000 };
    expect(await confirmRuntimeTunnel("rt-1", ends)).toBe(false);
    expect(await confirmRuntimeTunnel("rt-1", ends)).toBe(true);
    expect(await confirmRuntimeTunnel("rt-1", ends)).toBe(true);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(await confirmRuntimeTunnel("rt-2", ends)).toBe(true);
    expect(ask).toHaveBeenCalledTimes(3);
    expect(ask).toHaveBeenLastCalledWith(ends);
  });

  it("is a no when nothing can ask (a popout)", async () => {
    expect(await confirmRuntimeTunnel("rt-1", { host: "Lab box", port: 8000 })).toBe(false);
  });
});

// ── user_started ─────────────────────────────────────────────────────────────

describe("user_started", () => {
  const tab = { key: "t1", label: "m · OpenCode", cmd: "opencode", args: [], cwd: "/w", kind: "local_agent", localRuntime: "rt-host01" } as unknown as TabEntry;

  it("is set only for a tab started by hand, never by the automatic restore", () => {
    const started = { ...tab, userStarted: true };
    expect(tabTerminalSpawn(started, "p1", { terminalCwd: "/w" }).userStarted).toBe(true);
    // A popout never spawns.
    expect(tabTerminalSpawn(started, "p1", { terminalCwd: "/w", attachOnly: true }).userStarted).toBe(false);
    // Saved, then restored at launch: the flag does not survive.
    const saved = toSavedTabEntry(started);
    expect("userStarted" in saved).toBe(false);
    const restored = restoreSavedTab(saved, { defaultCwd: "/w", scope: "p1", agentRoots: [] } as Parameters<typeof restoreSavedTab>[1]);
    expect(restored).toBeTruthy();
    expect(tabTerminalSpawn(restored as TabEntry, "p1", { terminalCwd: "/w" }).userStarted).toBe(false);
    expect(tabTerminalSpawn(tab, "p1", { terminalCwd: "/w" }).userStarted).toBe(false);
  });
});

// ── The unattended machine connection ───────────────────────────────────────

describe("the unattended machine connection", () => {
  beforeEach(() => {
    useSettingsStore.setState({ settings: { machines_enabled: true, other_runtimes: true }, loaded: true } as never);
    useGlobalMachinesStore.setState({ machines: [{ id: "m1", host: "lab.example", auto_connect: true }], loaded: true } as never);
    useLocalRuntimesStore.setState({ runtimes: [hostRuntime({ state: "host_disconnected" })], loaded: true });
  });

  it("opens an armed entry a runtime names without `background`, once, and shows nothing on a refusal", async () => {
    backend({
      machine_connection_open: () => {
        throw "machine-connection:not-armed";
      },
    });
    render(<RuntimeDialogsHost />);
    await sweepMachineConnections();
    await sweepMachineConnections();
    expect(calls("machine_connection_open")).toEqual([["machine_connection_open", { machineId: "m1", password: null }]]);
    // One retry on a network or VPN change, then none.
    await retryMachineConnectionsOnce();
    await retryMachineConnectionsOnce();
    await sweepMachineConnections();
    expect(calls("machine_connection_open")).toHaveLength(2);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("leaves an entry alone that is not armed or that no runtime names", async () => {
    backend();
    useGlobalMachinesStore.setState({
      machines: [
        { id: "m1", host: "lab.example", auto_connect: false },
        { id: "m3", host: "other.example", auto_connect: true },
      ],
    } as never);
    await sweepMachineConnections();
    expect(calls("machine_connection_open")).toEqual([]);
  });

  it("does nothing while the other runtimes are switched off", async () => {
    backend();
    useSettingsStore.setState({ settings: { machines_enabled: true }, loaded: true } as never);
    await sweepMachineConnections();
    expect(calls("machine_connection_open")).toEqual([]);
  });

  it("does nothing while the Machines feature is off", async () => {
    backend();
    useSettingsStore.setState({ settings: { machines_enabled: false, other_runtimes: true }, loaded: true } as never);
    await sweepMachineConnections();
    expect(calls("machine_connection_open")).toEqual([]);
  });
});

// ── The Ports list ───────────────────────────────────────────────────────────

describe("a runtime's tunnel in the Ports list", () => {
  const row = (over: Partial<PortForwardRow>): PortForwardRow => ({
    id: "f1",
    projectId: "p1",
    hostId: "primary",
    hostLabel: "Lab box",
    remoteHost: "localhost",
    remotePort: 8000,
    localPort: 41234,
    ...over,
  });

  it("is never a project's row or a server chip's forward", async () => {
    const tunnel = row({ id: "f2", runtimeId: "rt-host01", localPort: undefined, remotePort: 8001 });
    expect(projectForwardRows([row({}), tunnel]).map((r) => r.id)).toEqual(["f1"]);
    backend({ port_forward_list: () => [row({}), tunnel] });
    render(<PortForwardList project={proj({ remote: { host: "lab.example" } } as Partial<ProjectEntry>)} hostId="primary" connected />);
    await screen.findByText(/41234/);
    expect(screen.queryByText(/8001/)).toBeNull();
  });
});
