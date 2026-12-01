/**
 * A project box reaches the phone (#31aa).
 *
 * A box's `box:<id>` scope has its own tabs, its own session file and its own
 * tmux names, so the sidecar lists it as a scope of its own once its Mobile
 * switch is on. On the desktop side that switch is a row of Mobile settings'
 * access list, and the bridge resolves the scope id the sidecar hands it the
 * way it resolves a project id — through the box's own switch, never a
 * member's.
 */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(), emit: vi.fn() }));

import { MobileBridgeHost } from "../../components/mobile/MobileBridgeHost";
import { MobileSettings } from "../../components/mobile/MobileSettings";
import { useActivityStore } from "../../stores/activity";
import { useBoxesStore } from "../../stores/boxes";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore } from "../../stores/tabs";
import type { TabEntry } from "../../stores/tabs";
import type { ProjectBox, ProjectEntry, Settings } from "../../types";
import { boxMembersOfScope } from "../../stores/boxes";
import fixture from "./boxPlaces.fixture.json";
import { BRAND, MOBILE_ACCESS_KEY, MOBILE_DEVICES_KEY, MOBILE_HOST_KEY, NAMES } from "../../lib/brand";

/** The member keeps its own switch OFF: the box's switch is the consent. */
const member: ProjectEntry = {
  id: "p-lib",
  name: "Lib",
  status: "inactive",
  position: 1,
  local_file: "/projects/lib/project.json",
};

const paper: ProjectBox = {
  id: "b1",
  name: "Paper",
  member_ids: [member.id],
  position: 10,
  folder: "/boxes/paper",
  [MOBILE_ACCESS_KEY]: true,
};
const privateBox: ProjectBox = {
  id: "b2",
  name: "Private",
  member_ids: [member.id],
  position: 20,
  folder: "/boxes/private",
};

const TMUX = `${BRAND.slug}-box_b1--agent-123456789`;

async function ask(request: Record<string, unknown>) {
  const listener = vi.mocked(listen).mock.calls.find(([name]) => name === NAMES.mobileDesktopEvent);
  const deliver = listener![1] as (event: { payload: unknown }) => void;
  const invokeMock = vi.mocked(invoke);
  invokeMock.mockClear();
  deliver({ payload: request });
  await vi.waitFor(() => expect(invokeMock.mock.calls.some(
    ([command]) => command === "mobile_desktop_respond",
  )).toBe(true));
  const call = invokeMock.mock.calls.find(([command]) => command === "mobile_desktop_respond");
  return (call?.[1] as { response: Record<string, unknown> }).response;
}

describe("Mobile bridge — a box scope", () => {
  beforeEach(async () => {
    vi.mocked(invoke).mockImplementation((command: string) => {
      if (command === "list_agents") return Promise.resolve([]);
      if (command === "agent_schedules_list") return Promise.resolve([]);
      if (command === "ensure_box_folder") return Promise.resolve(paper.folder);
      return Promise.resolve(undefined);
    });
    vi.mocked(listen).mockResolvedValue(() => {});
    useProjectsStore.setState({ projects: [member], activeId: null, loaded: true });
    useBoxesStore.setState({ boxes: [paper, privateBox], loaded: true });
    // Tabby (on by default) adds a row of its own; these tests are about boxes.
    useSettingsStore.setState({ settings: { assistant: false } as Settings, loaded: true });
    useTabsStore.setState({
      scope: "root",
      tabsByScope: {
        "box:b1": [
          { key: "agent-1", label: "Claude", kind: "agent", cmd: "claude", cwd: "/projects/lib", tmuxSession: TMUX },
        ] satisfies TabEntry[],
        "box:b2": [
          { key: "agent-2", label: "Claude", kind: "agent", cmd: "claude", cwd: "/boxes/private", tmuxSession: `${BRAND.slug}-box_b2--agent-223456789` },
        ] satisfies TabEntry[],
      },
    });
    useActivityStore.setState({ busyByTab: { "box:b1:agent-1": true, "box:b2:agent-2": true } });
    render(<MobileBridgeHost />);
    await vi.waitFor(() => expect(vi.mocked(listen).mock.calls.length).toBeGreaterThan(0));
  });

  afterEach(() => {
    cleanup();
    vi.mocked(invoke).mockReset();
    vi.mocked(listen).mockReset();
    useActivityStore.setState({ busyByTab: {}, attentionByTab: {}, attentionByScope: {} });
    useBoxesStore.setState({ boxes: [], loaded: false });
  });

  it("answers the box's own catalog with its agent tab's state", async () => {
    const response = await ask({ type: "catalog", request_id: "r1", project_id: "box:b1" });
    expect(response.status).toBe("catalog");
    expect(response.statuses).toMatchObject([{ tmux_session: TMUX, status: "working" }]);
  });

  it("lists the box's tabs in the activity feed, and not those of a box with Mobile off", async () => {
    const response = await ask({ type: "activity", request_id: "r2" });
    expect(response.statuses).toMatchObject([{ tmux_session: TMUX, status: "working" }]);
    expect((response.statuses as { tmux_session: string }[]).map((row) => row.tmux_session)).toEqual([TMUX]);
  });

  it("refuses a box whose switch is off, whatever its members say", async () => {
    const response = await ask({ type: "catalog", request_id: "r3", project_id: "box:b2" });
    expect(response.statuses).toEqual([]);
    const seen = await ask({ type: "tab_seen", request_id: "r4", project_id: "box:b2", tmux_session: `${BRAND.slug}-box_b2--agent-223456789` });
    expect(seen).toMatchObject({ status: "error", code: "project_ineligible" });
  });

  it("activating a box opens it the way the switcher's pill does", async () => {
    const response = await ask({ type: "activate", request_id: "r5", project_id: "box:b1" });
    expect(response.status).toBe("activated");
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("ensure_box_folder", { boxId: "b1" });
    expect(useTabsStore.getState().scope).toBe("box:b1");
  });
});

describe("Mobile settings — box access rows", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockImplementation((command: string) => {
      if (command === "mobile_host_status") return Promise.resolve({ configured: false, running: false, update_available: false });
      if (command === "mobile_tailscale_serve_status") return Promise.resolve({ installed: false });
      if (command === "mobile_admin") return Promise.resolve({ status: "devices", devices: [] });
      if (command === "set_box_mobile_access") return Promise.resolve({ ...paper, folder: "/boxes/paper" });
      return Promise.resolve(undefined);
    });
    vi.mocked(listen).mockResolvedValue(() => {});
    useProjectsStore.setState({ projects: [member], activeId: null, loaded: true });
    useBoxesStore.setState({ boxes: [{ ...paper, folder: undefined, [MOBILE_ACCESS_KEY]: undefined }], loaded: true });
    // Tabby (on by default) adds a row of its own; these tests are about boxes.
    useSettingsStore.setState({ settings: { assistant: false } as Settings, loaded: true });
  });

  afterEach(() => {
    cleanup();
    vi.mocked(invoke).mockReset();
    useBoxesStore.setState({ boxes: [], loaded: false });
    useSettingsStore.setState({ settings: null, loaded: false });
  });

  it("offers one switch per box beside the project switches and writes it through the backend", async () => {
    const user = userEvent.setup();
    render(<MobileSettings />);
    // Unshared rows stay out of the list until the search names them.
    // The off member project and the off box: one hint under each list.
    expect(await screen.findAllByText("1 more not shared with the phone — search to find one.")).toHaveLength(2);
    expect(screen.queryByRole("checkbox", { name: "Paper" })).toBeNull();
    await user.type(screen.getByRole("textbox", { name: "Search projects with Mobile access" }), "pap");
    const toggle = await screen.findByRole("checkbox", { name: "Paper" });
    expect((toggle as HTMLInputElement).checked).toBe(false);
    await user.click(toggle);
    await waitFor(() => {
      // One click on is every phone; the list is the ▾ picker's job.
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("set_box_mobile_access", { boxId: "b1", enabled: true, devices: null });
    });
    // The backend answers with the record it wrote — the switch on and the
    // folder it resolved — and the store takes that record as it is.
    await waitFor(() => expect(useBoxesStore.getState().boxes[0]).toMatchObject({ [MOBILE_ACCESS_KEY]: true, folder: "/boxes/paper" }));
    expect((screen.getByRole("checkbox", { name: "Paper" }) as HTMLInputElement).checked).toBe(true);
    // The row grew its "All phones ▾" button without remounting the switch,
    // so keyboard focus stays on the switch that was just toggled.
    await screen.findByRole("button", { name: "All phones ▾" });
    expect(screen.getByRole("checkbox", { name: "Paper" })).toBe(toggle);
    expect(document.activeElement).toBe(toggle);
  });
});

describe("Mobile settings — which phones a row reaches", () => {
  const PIXEL = "pixelpixelpixelpixelpixel01";
  const IPAD = "ipadipadipadipadipadipad_02";
  const REVOKED = "revokedrevokedrevokedrevo03";
  const shared: ProjectEntry = { ...member, id: "p-shared", name: "Shared", [MOBILE_ACCESS_KEY]: true };

  beforeEach(() => {
    vi.mocked(invoke).mockImplementation((command: string, args?: unknown) => {
      if (command === "mobile_host_status") return Promise.resolve({ configured: true, running: true, update_available: false });
      if (command === "mobile_tailscale_serve_status") return Promise.resolve({ installed: false });
      if (command === "mobile_admin") {
        return Promise.resolve({
          status: "devices",
          devices: [
            { id: PIXEL, name: "Pixel", created_at: 1_790_000_000, online: true },
            { id: IPAD, name: "iPad", created_at: 1_790_000_000, online: false },
          ],
        });
      }
      if (command === "mobile_paired_devices") {
        return Promise.resolve([
          { id: PIXEL, name: "Pixel", created_at: 1_790_000_000 },
          { id: IPAD, name: "iPad", created_at: 1_790_000_000 },
        ]);
      }
      if (command === "set_box_mobile_access") {
        const { boxId, enabled, devices } = args as { boxId: string; enabled: boolean; devices: string[] | null };
        const box = useBoxesStore.getState().boxes.find((b) => b.id === boxId)!;
        return Promise.resolve({ ...box, [MOBILE_ACCESS_KEY]: enabled, [MOBILE_DEVICES_KEY]: devices ?? undefined });
      }
      if (command === "set_project_mobile_access") {
        const { enabled, devices } = args as { enabled: boolean; devices: string[] | null };
        return Promise.resolve({ enabled, devices });
      }
      return Promise.resolve(undefined);
    });
    vi.mocked(listen).mockResolvedValue(() => {});
    useProjectsStore.setState({ projects: [member, shared], activeId: null, loaded: true });
    useBoxesStore.setState({
      boxes: [
        { ...paper, [MOBILE_DEVICES_KEY]: [PIXEL, REVOKED] },
        { ...privateBox, [MOBILE_ACCESS_KEY]: true, [MOBILE_DEVICES_KEY]: [REVOKED] },
      ],
      loaded: true,
    });
    // Tabby (on by default) adds a row of its own; these tests are about boxes.
    useSettingsStore.setState({ settings: { assistant: false } as Settings, loaded: true });
  });

  afterEach(() => {
    cleanup();
    vi.mocked(invoke).mockReset();
    useBoxesStore.setState({ boxes: [], loaded: false });
    useSettingsStore.setState({ settings: null, loaded: false });
  });

  it("labels each enabled row with its reach, counting only phones still paired", async () => {
    render(<MobileSettings />);
    // A project with no list reaches every phone.
    expect(await screen.findByRole("button", { name: "All phones ▾" })).toBeTruthy();
    // Paper names one paired phone and one revoked: one phone.
    expect(await screen.findByRole("button", { name: "1 phone ▾" })).toBeTruthy();
    // Private names only a revoked phone: on, but reaching none — warned.
    const none = await screen.findByRole("button", { name: "No phones ▾" });
    expect(none.className).toContain("warning");
    // The switch keeps its own name beside the button.
    expect((screen.getByRole("checkbox", { name: "Paper" }) as HTMLInputElement).checked).toBe(true);
  });

  it("opens the same picker for a box and writes the ticked phones with the current list", async () => {
    const user = userEvent.setup();
    render(<MobileSettings />);
    // Counted against the paired phones once they are read (until then a
    // list counts as stored).
    await screen.findByRole("button", { name: "No phones ▾" });
    await user.click(screen.getByRole("button", { name: "1 phone ▾" }));

    expect(screen.getByText(/The box's own list decides/)).toBeTruthy();
    expect(screen.getByText(/counts as a new phone/)).toBeTruthy();
    const ipad = await screen.findByRole("menuitemcheckbox", { name: "iPad" });
    expect(screen.getByRole("menuitemcheckbox", { name: "Pixel" }).getAttribute("aria-checked")).toBe("true");
    await user.click(ipad);

    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("set_box_mobile_access", { boxId: "b1", enabled: true, devices: [PIXEL, IPAD] });
    });
    await waitFor(() => expect(screen.getAllByRole("button", { name: "2 phones ▾" }).length).toBe(1));
  });

  it("widens a project to every phone only when All phones is picked", async () => {
    const user = userEvent.setup();
    useProjectsStore.setState({ projects: [member, { ...shared, [MOBILE_DEVICES_KEY]: [IPAD] }] });
    render(<MobileSettings />);
    await screen.findByRole("button", { name: "No phones ▾" });
    const row = screen.getByRole("checkbox", { name: "Shared" }).closest(".settings-card-row") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "1 phone ▾" }));
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith("set_project_mobile_access", expect.anything());

    await user.click(screen.getByRole("menuitemradio", { name: "All phones" }));
    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("set_project_mobile_access", { projectId: "p-shared", enabled: true, devices: null });
    });
    await waitFor(() => expect(useProjectsStore.getState().projects[1][MOBILE_DEVICES_KEY]).toBeUndefined());
  });
});

/**
 * A box the desktop has not entered since it started: its tabs live only in
 * the saved session file. A request that names the box reads that file the way
 * the box's own restore does (member roots kept, remote moves applied); nothing
 * reads it in the background, because hydrating a scope spawns its saved tabs.
 */
describe("Mobile bridge — a box the desktop has not entered", () => {
  const SAVED_TMUX = `${BRAND.slug}-box_b1--agent-saved1234`;
  const memberDir = "/projects/lib";
  const unhydrated = { ...member, directory: memberDir };
  const savedLayout = {
    tabLayout: [
      {
        key: "a1", label: "Claude — Lib", cmd: "claude", cwd: memberDir, kind: "agent",
        sessionId: "11111111-1111-1111-1111-111111111111", tmuxSession: SAVED_TMUX,
      },
    ],
  };
  let readFails = false;
  let snapshotReads = 0;

  beforeEach(async () => {
    readFails = false;
    snapshotReads = 0;
    vi.mocked(invoke).mockImplementation((command: string, args?: unknown) => {
      if (command === "list_agents") return Promise.resolve([]);
      if (command === "agent_schedules_list") return Promise.resolve([]);
      if (command === "ensure_box_folder") return Promise.resolve(paper.folder);
      if (command === "mobile_opaque_id") return Promise.resolve("hash-1");
      if (command === "workspace_snapshot") {
        // Only the box's own file; a member's scope is read by `openBox` too.
        if ((args as { projectId: string }).projectId !== "box:b1") return Promise.resolve({});
        snapshotReads += 1;
        return readFails ? Promise.reject(new Error("disk unavailable")) : Promise.resolve(savedLayout);
      }
      return Promise.resolve(undefined);
    });
    vi.mocked(listen).mockResolvedValue(() => {});
    useProjectsStore.setState({ projects: [unhydrated], activeId: null, loaded: true });
    useBoxesStore.setState({ boxes: [paper, privateBox], loaded: true });
    useSettingsStore.setState({
      settings: { assistant: false, [MOBILE_HOST_KEY]: { shell_tabs: true } } as unknown as Settings,
      loaded: true,
    });
    useTabsStore.setState({
      scope: "root", tabsByScope: {}, layoutByScope: {}, focusedGroupByScope: {}, tabs: [], layout: null,
      focusedGroupId: null, activeKey: null,
    });
    render(<MobileBridgeHost />);
    await vi.waitFor(() => expect(vi.mocked(listen).mock.calls.length).toBeGreaterThan(0));
  });

  afterEach(() => {
    cleanup();
    vi.mocked(invoke).mockReset();
    vi.mocked(listen).mockReset();
    useBoxesStore.setState({ boxes: [], loaded: false });
    useTabsStore.setState({ scope: "root", tabsByScope: {}, layoutByScope: {} });
  });

  /** What was written to the box's own session file, per sync. */
  const syncedTabs = () => vi.mocked(invoke).mock.calls
    .filter(([command, args]) => command === "workspace_sync" && (args as { projectId: string }).projectId === "box:b1")
    .map(([, args]) => (args as { tabs: { cwd?: string; label?: string }[] }).tabs);

  it("reads nothing until a request names the box", async () => {
    await ask({ type: "catalog", request_id: "r0", project_id: "box:b1" });
    await ask({ type: "activity", request_id: "r0b" });
    expect(snapshotReads).toBe(0);
    expect("box:b1" in useTabsStore.getState().tabsByScope).toBe(false);
  });

  it("keeps a saved member-rooted agent tab where it was when a create reaches the box first", async () => {
    const response = await ask({
      type: "create", request_id: "r1",
      request: { project_id: "box:b1", kind: "shell", idempotency_key: "k1" },
    });
    expect(response.status).toBe("created");
    const tabs = useTabsStore.getState().tabsByScope["box:b1"];
    expect(tabs.find((tab) => tab.tmuxSession === SAVED_TMUX)?.cwd).toBe(memberDir);
    // The layout written back holds the member-rooted tab, not a box-folder one.
    const written = syncedTabs().slice(-1)[0];
    expect(written.some((tab) => tab.cwd === memberDir)).toBe(true);
  });

  it("never writes over the saved session when its read fails", async () => {
    readFails = true;
    const response = await ask({
      type: "create", request_id: "r2",
      request: { project_id: "box:b1", kind: "shell", idempotency_key: "k2" },
    });
    expect(response).toMatchObject({ status: "error", code: "persist_failed" });
    expect(syncedTabs()).toEqual([]);
    expect("box:b1" in useTabsStore.getState().tabsByScope).toBe(false);
  });

  it("finds a saved tab of an unentered box for close and colour", async () => {
    const colour = await ask({
      type: "color_tab", request_id: "r3", project_id: "box:b1", tmux_session: SAVED_TMUX, color: "blue",
    });
    expect(colour).toMatchObject({ status: "colored", color: "blue" });
    expect(syncedTabs().slice(-1)[0].some((tab) => tab.cwd === memberDir)).toBe(true);
    const closed = await ask({ type: "close_tab", request_id: "r4", project_id: "box:b1", tmux_session: SAVED_TMUX });
    expect(closed).toMatchObject({ status: "closed" });
    expect(syncedTabs().slice(-1)[0]).toEqual([]);
  });
});

/**
 * A box tab started in one of the box's members: the sidecar rewrites the
 * phone's opaque place id to the member's project id, and the bridge resolves
 * that against the live stores again (`boxMembersOfScope`) — refusing anything
 * that is not a member of this box, a Local-models-only or host-only member, a
 * container, and any `place` outside a box — and never falls back to the box
 * folder.
 */
describe("Mobile bridge — a box place", () => {
  const STATE = "/state";
  const put = (text: string) => text.replace(/\{state\}/g, STATE);
  const projects = fixture.projects.map((entry) => JSON.parse(put(JSON.stringify(entry))) as ProjectEntry);
  const boxRecord: ProjectBox = {
    ...JSON.parse(put(JSON.stringify(fixture.box))),
    position: 10,
    [MOBILE_ACCESS_KEY]: true,
  };
  const dirOf = (id: string) => put(fixture.members.find((entry) => entry.id === id)!.dir);

  beforeEach(async () => {
    vi.mocked(invoke).mockImplementation((command: string, args?: unknown) => {
      if (command === "list_agents") return Promise.resolve([]);
      if (command === "agent_schedules_list") return Promise.resolve([]);
      if (command === "ensure_box_folder") return Promise.resolve(boxRecord.folder);
      // A request's hash is its own key: a repeat is the same tab, a new key a new one.
      if (command === "mobile_opaque_id") return Promise.resolve(`hash-${(args as { value: string }).value}`);
      return Promise.resolve(undefined);
    });
    vi.mocked(listen).mockResolvedValue(() => {});
    useProjectsStore.setState({ projects, activeId: null, loaded: true });
    useBoxesStore.setState({ boxes: [boxRecord], loaded: true });
    useSettingsStore.setState({
      settings: { assistant: false, [MOBILE_HOST_KEY]: { shell_tabs: true } } as unknown as Settings,
      loaded: true,
    });
    useTabsStore.setState({
      scope: "root", tabsByScope: { "box:b1": [] }, layoutByScope: {}, focusedGroupByScope: {}, tabs: [], layout: null,
      focusedGroupId: null, activeKey: null,
    });
    render(<MobileBridgeHost />);
    await vi.waitFor(() => expect(vi.mocked(listen).mock.calls.length).toBeGreaterThan(0));
  });

  afterEach(() => {
    cleanup();
    vi.mocked(invoke).mockReset();
    vi.mocked(listen).mockReset();
    useBoxesStore.setState({ boxes: [], loaded: false });
    useTabsStore.setState({ scope: "root", tabsByScope: {}, layoutByScope: {} });
  });

  const create = (extra: Record<string, unknown>, key: string) => ask({
    type: "create",
    request_id: key,
    request: { project_id: "box:b1", kind: "shell", idempotency_key: key, ...extra },
  });

  it("lists the same startable members and roots as the sidecar's fixture (parity)", () => {
    const members = boxMembersOfScope("box:b1", [boxRecord], projects);
    // The window offers a container (with its desktop warning); the phone does
    // not, so `startable` is the bridge's own rule on top of this list.
    expect(members.map(({ id, dir }) => ({ id, dir }))).toEqual(fixture.members.map((entry) => ({ id: entry.id, dir: dirOf(entry.id) })));
  });

  it("starts the tab in the member's folder", async () => {
    const response = await create({ place: "p-lib" }, "k1");
    expect(response.status).toBe("created");
    const tab = useTabsStore.getState().tabsByScope["box:b1"].find((entry) => entry.kind === "shell");
    expect(tab?.cwd).toBe(dirOf("p-lib"));
    const copy = await create({ place: "p-copy" }, "k2");
    expect(copy.status).toBe("created");
    expect(useTabsStore.getState().tabsByScope["box:b1"].map((entry) => entry.cwd)).toContain(dirOf("p-copy"));
  });

  it("starts in the box folder only when no place is named", async () => {
    const response = await create({}, "k3");
    expect(response.status).toBe("created");
    expect(useTabsStore.getState().tabsByScope["box:b1"][0].cwd).toBe(boxRecord.folder);
  });

  it("refuses a Local-models-only, host-only, container, unknown and non-member place", async () => {
    for (const place of ["p-locked", "p-pinned", "p-vm", "p-cont", "p-gone", "not-in-this-box"]) {
      const response = await create({ place }, `k-${place}`);
      expect(response, place).toMatchObject({ status: "error", code: "place_not_found" });
    }
    expect(useTabsStore.getState().tabsByScope["box:b1"]).toEqual([]);
  });

  it("refuses a place beside a launch that names another place to run, and outside a box", async () => {
    for (const extra of [{ worktree: "w" }, { cloud: "new" }, { sign_in: "default" }, { host: "remote" }]) {
      const response = await create({ place: "p-lib", ...extra }, `k-${Object.keys(extra)[0]}`);
      expect(response, JSON.stringify(extra)).toMatchObject({ status: "error", code: "invalid_request" });
    }
    useProjectsStore.setState({ projects: [{ ...projects[0], [MOBILE_ACCESS_KEY]: true }, ...projects.slice(1)] });
    const response = await ask({
      type: "create", request_id: "kp",
      request: { project_id: "p-lib", kind: "shell", place: "p-lib", idempotency_key: "kp" },
    });
    expect(response).toMatchObject({ status: "error", code: "invalid_request" });
    expect(useTabsStore.getState().tabsByScope["box:b1"]).toEqual([]);
  });

  it("puts a desktop picture for a member's tab in that member's folder, and refuses a stranger", async () => {
    const attach = (member: string | undefined) => ask({
      type: "attach_desktop_image", request_id: `a-${member}`, project_id: "box:b1", member, image_id: "clipboard",
    });
    vi.mocked(invoke).mockImplementation((command: string, args?: unknown) => {
      if (command === "mobile_attach_desktop_image") return Promise.resolve({ name: "x.png", reference: "r", size: 1, dir: (args as { projectDir: string }).projectDir });
      return Promise.resolve(undefined);
    });
    const member = await attach("p-nest");
    expect(member).toMatchObject({ status: "attached", attachment: { dir: dirOf("p-nest") } });
    const whole = await attach(undefined);
    expect(whole).toMatchObject({ status: "attached", attachment: { dir: boxRecord.folder } });
    expect(await attach("not-in-this-box")).toMatchObject({ status: "error", code: "project_ineligible" });
  });
});
