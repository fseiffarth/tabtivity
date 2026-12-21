/**
 * Agent tabs on the model server of the machine they run on (remote runtime
 * chat, part 2 step 2c), and the decisions U19, U20 and U26 around them: the
 * "<agent> on <machine>" rows of the + menu and "Open with", the tab they add
 * (`hostModel`, `host_runtime` at spawn, `hostModel: true` to the readers),
 * Connect… by ids, the group title, agents not installed, and a click on a
 * stopped tab. The backend is mocked at `invoke`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, fireEvent, screen, act } from "@testing-library/react";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}));

import { NewTabMenu } from "../../components/tabs/NewTabMenu";
import { RuntimeDialogsHost } from "../../components/models/RuntimeDialogsHost";
import { RuntimeModelsBlock } from "../../components/models/RuntimeModelRows";
import { RuntimePanel } from "../../components/models/RuntimePanel";
import { hostRowOf } from "../../components/models/RuntimeHostStatus";
import { TabBar } from "../../components/tabs/TabBar";
import { runtimeModelMenuGroups } from "../../components/tabs/runtimeModelGroups";
import { readerRequest } from "../../lib/agents/agentReader";
import { hostModelTabSpec } from "../../lib/agents/localTabSpec";
import { resetTunnelConfirmations } from "../../lib/agents/runtimeTunnelConfirm";
import type { LocalDriverInfo } from "../../lib/agents/localDrivers";
import { translate } from "../../lib/i18n";
import { tabTerminalSpawn, terminalSpawnKey } from "../../lib/terminal/terminalSpawn";
import { __resetLocalRuntimesForTests, useLocalRuntimesStore } from "../../stores/localRuntimes";
import { useSettingsStore } from "../../stores/settings";
import { useModelsOverlayStore } from "../../stores/modelsOverlay";
import { useProjectsStore } from "../../stores/projects";
import { useConnectDialogStore } from "../../stores/remote/connectDialog";
import { useRuntimeDialogsStore } from "../../stores/runtimeDialogs";
import { allGroups, toSavedTabEntry, useTabsStore, type TabEntry } from "../../stores/tabs";
import { restoreSavedTab, savedHostModel } from "../../stores/tabs/tabEntries";
import { _resetAgentTabStopForTest, wakeAgentTab } from "../../stores/agents/agentTabStop";
import { useAgentModelsStore } from "../../stores/agents/agentModels";
import type { LocalRuntimeInfo, ProjectEntry, RuntimeHostInfo } from "../../types";

/** The app's sources outside the tests, for the wake callers' scan. */
const SOURCES = import.meta.glob(["../../components/**/*.{ts,tsx}", "../../lib/**/*.{ts,tsx}", "../../stores/**/*.{ts,tsx}", "../../hooks/**/*.{ts,tsx}"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const en = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate("en", key, vars);

const RT = "rt-host01";
const LISTED = { models: [{ id: "qwen-big" }], at: 1 };

const hostInfo = (over: Partial<RuntimeHostInfo> = {}): RuntimeHostInfo => ({
  label: "Lab box",
  remotePort: 8000,
  state: "tunnel_down",
  hasKey: false,
  source: { kind: "project_host", projectId: "p1", hostId: "primary" },
  lastListing: LISTED,
  ...over,
});

const hostRuntime = (over: Partial<RuntimeHostInfo> = {}): LocalRuntimeInfo => ({
  id: RT,
  kind: "openai_compat",
  label: "vLLM",
  baseUrl: null,
  listenerUid: null,
  remote: true,
  status: "ok",
  problem: null,
  host: hostInfo(over),
});

const driver = (id: string, label: string, over: Partial<LocalDriverInfo> = {}): LocalDriverInfo => ({
  id,
  label,
  available: true,
  needs_tools_unsupported: false,
  heavy_harness: false,
  ...over,
});

/** As `list_local_drivers` answers for a host-bound runtime with its tunnel
 *  down: OpenCode installed here, Claude Code not, Codex blocked for its API,
 *  Pi (not a host driver) installed. */
const DRIVERS = [
  driver("opencode", "OpenCode", { available: false, reason: "local_runtime_tunnel_down" }),
  driver("claude", "Claude Code", { available: false, reason: "not_installed" }),
  driver("codex", "Codex", { available: false, reason: "needs_responses_api" }),
  driver("pi", "Pi", { available: false, reason: "local_runtime_tunnel_down" }),
];

type Handler = (args: Record<string, unknown>) => unknown;
function backend(over: Record<string, Handler> = {}) {
  mockInvoke.mockImplementation((cmd: string, args: Record<string, unknown> = {}) => {
    const own = over[cmd];
    if (own) return Promise.resolve().then(() => own(args));
    switch (cmd) {
      case "list_local_runtimes":
        return Promise.resolve([hostRuntime()]);
      case "runtime_hosts_for_project":
        return Promise.resolve([{ runtimeId: RT, hostId: "primary" }]);
      case "list_local_drivers":
        return Promise.resolve(DRIVERS);
      case "remote_runtime_hosts":
      case "machine_connections":
      case "port_forward_list":
        return Promise.resolve([]);
      default:
        return Promise.resolve(null);
    }
  });
}

const calls = (cmd: string) => mockInvoke.mock.calls.filter(([c]) => c === cmd);

const proj = (extra: Partial<ProjectEntry> = {}): ProjectEntry =>
  ({
    id: "p1",
    name: "P",
    status: "active",
    position: 1,
    local_file: "/w/p1/project.json",
    directory: "/w/p1",
    remote: { host: "lab.example", user: "u", port: 22, remote_path: "/srv/p1" },
    ...extra,
  }) as ProjectEntry;

function openMenu(props: { hostPinned?: boolean } = {}) {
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

/** The labels of the open model fly-out, in order. */
async function flyout(): Promise<string[]> {
  fireEvent.click(await screen.findByRole("button", { name: /qwen-big/ }));
  await screen.findByRole("button", { name: new RegExp(en("localRuntime.onHost.here", { agent: "OpenCode" })) });
  return screen
    .getAllByRole("button")
    .map((b) => b.textContent ?? "")
    .filter((text) => / on /.test(text));
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  mockInvoke.mockReset();
  __resetLocalRuntimesForTests();
  resetTunnelConfirmations();
  useSettingsStore.setState({ settings: { other_runtimes: true }, loaded: true } as never);
  useRuntimeDialogsStore.setState({ find: null });
  useModelsOverlayStore.setState({ addRuntime: null });
  useProjectsStore.setState({ projects: [proj()] });
});
afterEach(cleanup);

// ── The + menu ───────────────────────────────────────────────────────────────

describe("the + menu in a remote project on the runtime's machine", () => {
  it("offers '<agent> on <machine>' first, for the host drivers, then the start from here", async () => {
    backend();
    openMenu();
    const rows = await flyout();
    expect(rows).toEqual([
      expect.stringContaining(en("localRuntime.onHost.row", { agent: "OpenCode", machine: "Lab box" })),
      expect.stringContaining(en("localRuntime.onHost.row", { agent: "Claude Code", machine: "Lab box" })),
      expect.stringContaining(en("localRuntime.onHost.row", { agent: "Codex", machine: "Lab box" })),
      expect.stringContaining(en("localRuntime.onHost.here", { agent: "OpenCode" })),
      expect.stringContaining(en("localRuntime.onHost.here", { agent: "Codex" })),
      expect.stringContaining(en("localRuntime.onHost.here", { agent: "Pi" })),
    ]);
    // Not installed here is no concern on the host; the missing API still is.
    const onHost = (agent: string) =>
      screen.getByRole("button", { name: new RegExp(`^${en("localRuntime.onHost.row", { agent, machine: "Lab box" })}`) }) as HTMLButtonElement;
    expect(onHost("Claude Code").disabled).toBe(false);
    expect(onHost("Codex").disabled).toBe(true);
    expect(calls("runtime_hosts_for_project")).toEqual([["runtime_hosts_for_project", { projectId: "p1" }]]);
  });

  it("shows no host row when the project's host is not the runtime's machine", async () => {
    backend({ runtime_hosts_for_project: () => [] });
    openMenu();
    fireEvent.click(await screen.findByRole("button", { name: /qwen-big/ }));
    expect(await screen.findByRole("button", { name: "OpenCode" })).toBeTruthy();
    expect(screen.queryByText(new RegExp(en("localRuntime.onHost.row", { agent: "OpenCode", machine: "Lab box" })))).toBeNull();
  });

  it("does not ask a local project", async () => {
    backend();
    useProjectsStore.setState({ projects: [proj({ remote: undefined })] });
    openMenu();
    fireEvent.click(await screen.findByRole("button", { name: /qwen-big/ }));
    await screen.findByRole("button", { name: "OpenCode" });
    expect(calls("runtime_hosts_for_project")).toEqual([]);
  });

  it("a host pick adds the host tab at once: no tunnel, no forward question", async () => {
    backend();
    const { onPick, onClose } = openMenu();
    await flyout();
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${en("localRuntime.onHost.row", { agent: "Claude Code", machine: "Lab box" })}`) }));
    expect(onClose).toHaveBeenCalled();
    expect(onPick).toHaveBeenCalledTimes(1);
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
    for (const cmd of ["open_runtime_tunnel", "prepare_local_launch", "list_runtime_models"]) expect(calls(cmd), cmd).toEqual([]);
    const spec = onPick.mock.calls[0][0] as TabEntry;
    expect(spec).toMatchObject({
      kind: "agent",
      cmd: "claude",
      location: "remote",
      label: "qwen-big · Claude Code",
      hostModel: { driver: "claude", model: "qwen-big", runtimeId: RT },
    });
    expect(spec.localRuntime).toBeUndefined();
    expect(spec.hostBoundUid).toBeUndefined();
    expect(spec.sessionId).toBeTruthy();
    expect(spec.args).toContain(spec.sessionId);
  });

  it("a project that lives only on its host shows only the host rows", async () => {
    backend();
    openMenu({ hostPinned: true });
    fireEvent.click(await screen.findByRole("button", { name: /qwen-big/ }));
    await screen.findByRole("button", { name: new RegExp(en("localRuntime.onHost.row", { agent: "OpenCode", machine: "Lab box" })) });
    expect(screen.queryByRole("button", { name: new RegExp(en("localRuntime.onHost.here", { agent: "OpenCode" })) })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pi" })).toBeNull();
  });
});

// ── U19 and U20 ──────────────────────────────────────────────────────────────

describe("the runtime group (U19) and agents not installed (U20)", () => {
  const source = { id: "lm", name: "LM Studio", listing: { state: "up" as const, models: [{ id: "m1", size: null, contextLength: null }], resident: null, load: null } };
  const build = (agents: LocalDriverInfo[], extra: Partial<Parameters<typeof runtimeModelMenuGroups>[0]> = {}) =>
    runtimeModelMenuGroups({ runtimes: [source], agentsFor: () => agents, onOpenModel: vi.fn(), onPick: vi.fn(), onManage: vi.fn(), t: en, ...extra });

  it("titles the group '<name> models', with the machine for one elsewhere", () => {
    expect(build([])[0].label).toBe("LM Studio models");
    const [where] = runtimeModelMenuGroups({ runtimes: [{ ...source, where: "Lab box" }], agentsFor: () => [], onOpenModel: vi.fn(), onPick: vi.fn(), t: en });
    expect(where.label).toBe("LM Studio models · Lab box");
  });

  it("hides an agent not installed and keeps one blocked for another reason, greyed with it", () => {
    const [group] = build([
      driver("opencode", "OpenCode"),
      driver("claude", "Claude Code", { available: false, reason: "not_installed" }),
      driver("codex", "Codex", { available: false, reason: "needs_responses_api" }),
    ]);
    const rows = group.entries[0].moreEntries!;
    expect(rows.map((r) => r.label)).toEqual(["OpenCode", "Codex"]);
    expect(rows[1].disabled).toBe(true);
    expect(rows[1].note).toBe(en("localRuntime.open.why.needs_responses_api", { agent: "Codex", model: "m1" }));
  });

  it("with nothing left, one row says so and opens the runtime's tab in the Models view", () => {
    const onManage = vi.fn();
    const [group] = build([driver("claude", "Claude Code", { available: false, reason: "not_installed" })], { onManage });
    const rows = group.entries[0].moreEntries!;
    expect(rows.map((r) => r.label)).toEqual([en("localRuntime.newTab.noAgents", { runtime: "LM Studio" })]);
    rows[0].onPick();
    expect(onManage).toHaveBeenCalledWith("lm");
  });

  it("the Models view's Open with still shows every agent, host rows first", async () => {
    backend({
      list_runtime_models: () => ({
        models: { state: "known", value: [{ id: "qwen-big", size: null, contextLength: null }] },
        resident: { state: "unsupported", value: "no_residency_api" },
        load: { state: "unsupported", value: "no_load_api" },
        removable: { state: "unsupported", value: "no_delete_api" },
      }),
      probe_local_runtime: () => null,
    });
    const rt = hostRuntime({ state: "ok" });
    useLocalRuntimesStore.setState({ runtimes: [rt], loaded: true });
    useTabsStore.setState({ scope: "p1" });
    render(<RuntimePanel runtime={rt} active onRemoved={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: en("localRuntime.openWith") }));
    await screen.findByRole("menuitem", { name: new RegExp(en("localRuntime.onHost.row", { agent: "OpenCode", machine: "Lab box" })) });
    const items = screen.getAllByRole("menuitem").map((b) => b.textContent ?? "");
    expect(items.slice(0, 3).every((text) => text.includes(" on Lab box"))).toBe(true);
    // Claude Code, not installed here, still shows (greyed) in the start from here.
    expect(items).toContain(en("localRuntime.onHost.here", { agent: "Claude Code" }));
    expect(items).toHaveLength(3 + DRIVERS.length);
  });
});

// ── The tab ──────────────────────────────────────────────────────────────────

describe("the host tab", () => {
  const spec = (hostId = "primary") =>
    hostModelTabSpec({ hostId, driver: "opencode", driverLabel: "OpenCode", model: "qwen-big", runtimeId: RT, cwd: "/w/p1" });

  it("runs on the project's host, or a worker", () => {
    expect(spec().location).toBe("remote");
    expect(spec("w1").location).toBe("host:w1");
  });

  it("spawns with host_runtime and no local runtime, and a change of it respawns", () => {
    const tab: TabEntry = { ...spec(), key: "t1" };
    const spawn = tabTerminalSpawn(tab, "p1", { terminalCwd: "/w/p1" });
    expect(spawn.hostRuntime).toEqual({ runtimeId: RT, driver: "opencode", model: "qwen-big" });
    expect(spawn.localRuntime).toBeNull();
    expect(spawn.localOnly).toBe(false);
    expect(spawn.remoteHostId).toBe("primary");
    expect(spawn.userStarted).toBe(false);
    const other = tabTerminalSpawn({ ...tab, hostModel: { ...tab.hostModel!, model: "other" } }, "p1", { terminalCwd: "/w/p1" });
    expect(terminalSpawnKey(other)).not.toBe(terminalSpawnKey(spawn));
    // A tab moved to this computer is not one on the host's server.
    expect(tabTerminalSpawn({ ...tab, location: "local" }, "p1", { terminalCwd: "/w/p1" }).hostRuntime).toBeNull();
  });

  it("is saved with hostModel and restores with it only on a valid shape", () => {
    const tab: TabEntry = { ...spec(), key: "t1" };
    const saved = toSavedTabEntry(tab);
    expect(saved.hostModel).toEqual({ driver: "opencode", model: "qwen-big", runtimeId: RT });
    const ctx = { scope: "p1", defaultCwd: "/w/p1", agentRoots: [] };
    expect(restoreSavedTab(saved, ctx).hostModel).toEqual(saved.hostModel);
    expect(savedHostModel("agent", "claude", saved.hostModel)).toBeUndefined();
    expect(savedHostModel("local_agent", "opencode", saved.hostModel)).toBeUndefined();
    expect(savedHostModel("agent", "opencode", { ...saved.hostModel, runtimeId: "../x" })).toBeUndefined();
    expect(savedHostModel("agent", "opencode", { ...saved.hostModel, model: "a b" })).toBeUndefined();
    expect(savedHostModel("agent", "pi", { ...saved.hostModel, driver: "pi" })).toBeUndefined();
  });

  it("the readers get hostModel: true", () => {
    const tab: TabEntry = { ...spec(), key: "t1" };
    expect(readerRequest("p1", tab, "/w/p1", undefined, 0)?.hostModel).toBe(true);
    expect(readerRequest("p1", { ...tab, hostModel: undefined }, "/w/p1", undefined, 0)?.hostModel).toBeNull();
  });

  it("the model chip's and prompt readers ask with hostModel: true", async () => {
    backend();
    const tab: TabEntry = { ...spec(), key: "t1" };
    await useAgentModelsStore.getState().refresh("p1", tab, true);
    for (const cmd of ["agent_tab_model", "agent_tab_recent_prompts"]) {
      expect(calls(cmd)[0]?.[1], cmd).toMatchObject({ hostModel: true, remoteHost: "primary" });
    }
  });
});

// ── Connect… and the header block ────────────────────────────────────────────

describe("a runtime on a project host", () => {
  it("Connect… finds its machine by the ids HostInfo carries", () => {
    const host = hostInfo({ state: "host_disconnected", source: { kind: "project_host", projectId: "p2", hostId: "w1" } });
    const rows = [
      { source: "project" as const, projectId: "p2", hostId: "primary", label: "Lab box", connected: false, hasRuntime: true },
      { source: "project" as const, projectId: "p2", hostId: "w1", label: "Worker", connected: false, hasRuntime: true },
    ];
    expect(hostRowOf(host, rows)).toBe(rows[1]);
    // No row by those ids (a label match is not looked for): built from the ids.
    expect(hostRowOf({ ...host, label: "Worker" }, [rows[0]])).toMatchObject({ projectId: "p2", hostId: "w1" });
  });

  it("the Connect… button opens the project's connect dialog for that host", async () => {
    backend();
    useConnectDialogStore.setState({ projectId: null, hostId: null });
    const rt = hostRuntime({ state: "host_disconnected", source: { kind: "project_host", projectId: "p1", hostId: "w1" } });
    useLocalRuntimesStore.setState({ runtimes: [rt], loaded: true, hosts: [] });
    render(<RuntimePanel runtime={rt} active onRemoved={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: en("localRuntime.host.connect") }));
    expect(useConnectDialogStore.getState()).toMatchObject({ projectId: "p1", hostId: "w1" });
  });

  it("the header dropdown's block reads Not connected without a tunnel, and dials nothing", async () => {
    backend();
    render(<RuntimeModelsBlock runtime={hostRuntime()} active onManage={vi.fn()} />);
    const line = await screen.findByText(en("localRuntime.hostBlock.notConnected"));
    expect(line.closest("[data-host-block]")?.getAttribute("data-host-block")).toBe("tunnel_down");
    expect(calls("open_runtime_tunnel")).toEqual([]);
    expect(calls("list_runtime_models")).toEqual([]);
  });
});

// ── U26: a click on a stopped tab ────────────────────────────────────────────

describe("waking a stopped tab (U26)", () => {
  const stoppedAgent = (): TabEntry => ({
    key: "a1",
    label: "qwen-big · OpenCode",
    cmd: "opencode",
    cwd: "/w/p1",
    kind: "agent",
    sessionId: "00000000-0000-4000-8000-0000000000aa",
    stopped: true,
  });
  const seed = (tabs: TabEntry[]) =>
    useTabsStore.setState({
      scope: "p1",
      tabsByScope: { p1: tabs },
      layoutByScope: { p1: { type: "group", id: "g1", tabKeys: tabs.map((t) => t.key), activeKey: tabs[0].key } },
      focusedGroupByScope: {},
      tabs,
      layout: { type: "group", id: "g1", tabKeys: tabs.map((t) => t.key), activeKey: tabs[0].key },
      focusedGroupId: "g1",
      activeKey: tabs[0].key,
    });
  const tabNow = (key: string) => useTabsStore.getState().tabsByScope.p1?.find((t) => t.key === key);

  beforeEach(() => {
    backend();
    _resetAgentTabStopForTest();
  });

  it("an automatic wake does not mark the tab started by the user, and clears an earlier mark", () => {
    seed([{ ...stoppedAgent(), userStarted: true }]);
    expect(wakeAgentTab("p1", "a1")).toBe(true);
    expect(tabNow("a1")?.stopped).toBeUndefined();
    expect(tabNow("a1")?.userStarted).toBeUndefined();
    expect(tabTerminalSpawn(tabNow("a1")!, "p1", { terminalCwd: "/w/p1" }).userStarted).toBe(false);
  });

  it("a relaunch that does not name the mark drops it: no automatic respawn rides on the first start", () => {
    seed([{ ...stoppedAgent(), stopped: undefined, userStarted: true }]);
    useTabsStore.getState().relaunchTabInScope("p1", "a1", []);
    expect(tabNow("a1")?.userStarted).toBeUndefined();
    expect(tabTerminalSpawn(tabNow("a1")!, "p1", { terminalCwd: "/w/p1" }).userStarted).toBe(false);
    useTabsStore.getState().relaunchTabInScope("p1", "a1", [], { userStarted: true });
    expect(tabNow("a1")?.userStarted).toBe(true);
  });

  it("a wake by the user marks it", () => {
    seed([stoppedAgent()]);
    expect(wakeAgentTab("p1", "a1", { byUser: true })).toBe(true);
    expect(tabTerminalSpawn(tabNow("a1")!, "p1", { terminalCwd: "/w/p1" }).userStarted).toBe(true);
  });

  it("a click on the stopped tab in the tab bar wakes it as the user's start", () => {
    seed([{ key: "s1", label: "shell", cmd: "bash", cwd: "/w/p1", kind: "shell" }, stoppedAgent()]);
    const groupId = allGroups(useTabsStore.getState().layout)[0].id;
    const { container } = render(<TabBar groupId={groupId} projectCwd="/w/p1" showGroupClose={false} />);
    const tab = Array.from(container.querySelectorAll<HTMLElement>(".tab")).find((el) => el.textContent?.includes("qwen-big"))!;
    fireEvent.pointerDown(tab, { button: 0, pointerId: 1, clientX: 5, clientY: 5 });
    fireEvent.pointerUp(window, { button: 0, pointerId: 1, clientX: 5, clientY: 5 });
    expect(tabNow("a1")?.stopped).toBeUndefined();
    expect(tabNow("a1")?.userStarted).toBe(true);
  });

  it("only the tab bar's click passes byUser: every other wake is automatic", () => {
    const callers: string[] = [];
    const byUser: string[] = [];
    for (const [path, text] of Object.entries(SOURCES)) {
      for (const line of text.split("\n")) {
        if (!/\bwakeAgentTab\(/.test(line) || /function wakeAgentTab\(/.test(line)) continue;
        callers.push(path);
        if (/byUser/.test(line)) byUser.push(path);
      }
    }
    // The automatic ones: the launch restore, auto-continue, a schedule, the
    // pane shown, steering and the phone.
    expect(new Set(callers).size).toBeGreaterThan(4);
    expect(byUser).toEqual(["../../components/tabs/TabBar.tsx"]);
  });
});
