/**
 * The window-side reach gate on the scheduled messages, the prompt collection
 * and the Diverged list. The sidecar's catalog is the perimeter; the bridge is
 * reachable without it (a snapshot up to 3 s old, a request still queued when
 * the switch goes off), so each handler repeats `mobileScope` before it reads
 * or writes anything. `MobileTabReach.test.ts` holds every handler to the same
 * rule by reading the source.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(), emit: vi.fn() }));

import { MobileBridgeHost } from "../../components/mobile/MobileBridgeHost";
import { resetMobileSyncProbes } from "../../lib/mobileDiverged";
import { useBoxesStore } from "../../stores/boxes";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { useSyncStore } from "../../stores/remote/sync";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import type { ProjectEntry, Settings } from "../../types";
import { BRAND, MOBILE_ACCESS_KEY, MOBILE_HOST_KEY, NAMES } from "../../lib/brand";

const remote = { host: "h.invalid", user: "u", remote_path: "/srv" } as ProjectEntry["remote"];
const project = (id: string, on: boolean, over: Partial<ProjectEntry> = {}): ProjectEntry => ({
  id,
  name: id,
  status: "active",
  position: 1,
  local_file: `/state/projects/${id}/project.json`,
  directory: `/state/projects/${id}`,
  [MOBILE_ACCESS_KEY]: on,
  ...over,
});
const box = (id: string, on: boolean) => ({ id, name: id, position: 1, folder: `/boxes/${id}`, project_ids: [], [MOBILE_ACCESS_KEY]: on });

/** The scopes the phone may not reach, each with a live agent tab in the window. */
const CLOSED = ["off", "box:b-off", "root", "assistant", "nowhere"];
const tmux = (scope: string) => `${BRAND.slug}-${scope.replace(":", "-")}--agent-123456789`;
const rule = { type: "daily" as const, time: "09:00" };
const stored = { id: "s1", enabled: true, message: "Review the work", rule };
const prompt = { id: "c1", message: "Collected words", created_at: "t", updated_at: "t" };

/** The commands that only find out what the gate itself asks. */
const HARMLESS = new Set(["mobile_desktop_respond", "root_mcp_status"]);
const touched = () => vi.mocked(invoke).mock.calls.map(([command]) => command as string).filter((command) => !HARMLESS.has(command));

function send(request: Record<string, unknown>) {
  const listener = vi.mocked(listen).mock.calls.find(([name]) => name === NAMES.mobileDesktopEvent);
  (listener![1] as (event: { payload: unknown }) => void)({ payload: request });
}

async function answerTo(requestId: string) {
  const find = () => vi.mocked(invoke).mock.calls.find(([command, args]) =>
    command === "mobile_desktop_respond" && (args as { requestId: string }).requestId === requestId);
  await vi.waitFor(() => expect(find()).toBeTruthy());
  return (find()![1] as { response: Record<string, unknown> }).response;
}

async function ask(request: Record<string, unknown>) {
  vi.mocked(invoke).mockClear();
  send({ request_id: "r1", ...request });
  return answerTo("r1");
}

const schedules = (scope: string) => ({ type: "schedules", project_id: scope, tmux_session: tmux(scope) });
const scheduleMutate = (scope: string, action: Record<string, unknown>) => ({ type: "schedule_mutate", project_id: scope, tmux_session: tmux(scope), action });
const prompts = (scope: string) => ({ type: "prompts", project_id: scope });
const promptMutate = (scope: string, action: Record<string, unknown>) => ({ type: "prompt_mutate", project_id: scope, action });

const REFUSED = { status: "error", code: "project_ineligible" };

describe("Mobile bridge — a scope the phone may not reach", () => {
  beforeEach(async () => {
    vi.mocked(invoke).mockImplementation((command: string) => {
      if (command === "list_agents") return Promise.resolve([]);
      if (command === "agent_schedules_list" || command === "agent_schedule_upsert" || command === "agent_schedule_delete") return Promise.resolve([stored]);
      if (command.startsWith("agent_prompt")) return Promise.resolve([prompt]);
      if (command === "sync_status") return Promise.resolve([{ rel_path: "a.txt", is_dir: false, selected: true, state: "amber", auto_sync: false, excluded: false, host_mtime: 20, local_mtime: 10, host_diverged: true, local_diverged: false, host_checked: true }]);
      if (command === "sync_diff") return Promise.resolve("- secret line");
      return Promise.resolve(undefined);
    });
    vi.mocked(listen).mockResolvedValue(() => {});
    resetMobileSyncProbes();
    useSyncStore.setState({ byProject: {} });
    // The desktop shows a project of its own, not the one the request names.
    useProjectsStore.setState({
      projects: [project("shown", true), project("on", true), project("off", false), project("rem-on", true, { remote }), project("rem-off", false, { remote })],
      activeId: "shown",
      loaded: true,
      rootDir: "/state/root",
    });
    useBoxesStore.setState({ boxes: [box("b-on", true), box("b-off", false)] as never, loaded: true });
    // Neither the root console nor the assistant is the phone's; resolving
    // diverged files is allowed, so only the project's own switch refuses it.
    useSettingsStore.setState({
      settings: { [MOBILE_HOST_KEY]: { enabled: true, project_files: true, project_sync: true, assistant_access: false } } as Settings,
      loaded: true,
    });
    const tab = (scope: string): TabEntry => ({
      key: "a1", label: "Claude", kind: "agent", cmd: "claude", cwd: "/x", tmuxSession: tmux(scope), scheduleTargetId: `target-${scope}`,
    });
    useTabsStore.setState({
      scope: "shown",
      tabsByScope: Object.fromEntries(["shown", "on", "box:b-on", ...CLOSED].map((scope) => [scope, [tab(scope)]])),
      layoutByScope: {},
      detachedGroupsByScope: {},
    });
    render(<MobileBridgeHost />);
    await vi.waitFor(() => expect(vi.mocked(listen).mock.calls.length).toBeGreaterThan(0));
  });

  afterEach(() => {
    cleanup();
    vi.mocked(invoke).mockReset();
    vi.mocked(listen).mockReset();
  });

  describe.each(CLOSED)("%s", (scope) => {
    it("does not list a tab's schedules", async () => {
      expect(await ask(schedules(scope))).toMatchObject(REFUSED);
      expect(touched()).toEqual([]);
    });

    it.each([
      { type: "create", schedule: { enabled: true, message: "x", rule } },
      { type: "update", schedule_id: stored.id, schedule: { enabled: false, message: "x", rule } },
      { type: "delete", schedule_id: stored.id },
    ])("takes no schedule $type", async (action) => {
      expect(await ask(scheduleMutate(scope, action))).toMatchObject(REFUSED);
      expect(touched()).toEqual([]);
    });

    it("does not list the collected prompts", async () => {
      expect(await ask(prompts(scope))).toMatchObject(REFUSED);
      expect(touched()).toEqual([]);
    });

    it.each([
      { type: "create", prompt: { message: "x" } },
      { type: "update", prompt_id: prompt.id, prompt: { message: "x" } },
      { type: "delete", prompt_id: prompt.id },
      { type: "send", prompt_id: prompt.id, tmux_session: tmux(scope) },
    ])("takes no collected prompt $type", async (action) => {
      expect(await ask(promptMutate(scope, action))).toMatchObject(REFUSED);
      expect(touched()).toEqual([]);
    });
  });

  it("refuses a write still queued when the switch goes off", async () => {
    let release: (value: unknown) => void = () => {};
    const answers = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation((command: string, args?: unknown) =>
      command === "agent_prompt_delete" ? new Promise((resolve) => { release = resolve; }) : answers(command, args as never));
    vi.mocked(invoke).mockClear();
    send({ request_id: "first", ...promptMutate("shown", { type: "delete", prompt_id: prompt.id }) });
    send({ request_id: "second", ...scheduleMutate("on", { type: "delete", schedule_id: stored.id }) });
    await vi.waitFor(() => expect(touched()).toContain("agent_prompt_delete"));
    useProjectsStore.setState((state) => ({ projects: state.projects.map((entry) => (entry.id === "on" ? { ...entry, [MOBILE_ACCESS_KEY]: false } : entry)) }));
    release([]);
    expect(await answerTo("second")).toMatchObject(REFUSED);
    expect(touched()).not.toContain("agent_schedule_delete");
  });

  it("serves a project and a box that are on, whatever the desktop shows", async () => {
    for (const scope of ["on", "box:b-on"]) {
      expect(await ask(schedules(scope))).toMatchObject({ status: "schedules", schedules: [stored] });
      expect(await ask(scheduleMutate(scope, { type: "delete", schedule_id: stored.id }))).toMatchObject({ status: "schedules" });
      expect(vi.mocked(invoke).mock.calls.find(([command]) => command === "agent_schedule_delete")?.[1])
        .toEqual({ projectId: scope, scheduleTargetId: `target-${scope}`, scheduleId: stored.id });
      expect(await ask(prompts(scope))).toMatchObject({ status: "prompts", prompts: [prompt] });
      expect(await ask(promptMutate(scope, { type: "create", prompt: { message: "x" } }))).toMatchObject({ status: "prompts" });
      expect(touched()).toContain("agent_prompt_upsert");
    }
  });

  it("aims a collected prompt at a tab of its own project only", async () => {
    expect(await ask(promptMutate("on", { type: "send", prompt_id: prompt.id, tmux_session: tmux("off") })))
      .toMatchObject({ status: "error", code: "tab_not_found" });
    expect(touched()).not.toContain("agent_schedule_upsert");
  });

  // The Diverged list: the host's files and the acts on them.
  const diverged = [
    { type: "sync_diverged" },
    { type: "sync_preview", op: "delete_host", paths: ["a.txt"] },
    { type: "sync_resolve", op: "forget", paths: ["a.txt"] },
    { type: "sync_diff", path: "a.txt" },
  ];

  it.each(diverged)("refuses $type of a remote project whose switch is off", async (request) => {
    expect(await ask({ ...request, project_id: "rem-off" })).toMatchObject(REFUSED);
    expect(touched()).toEqual([]);
  });

  it("still answers the Diverged requests of one that is on", async () => {
    expect(await ask({ ...diverged[0], project_id: "rem-on" })).toMatchObject({ status: "diverged", files: [{ rel: "a.txt" }] });
    expect(await ask({ ...diverged[2], project_id: "rem-on" })).toMatchObject({ status: "sync_resolved" });
    expect(await ask({ ...diverged[3], project_id: "rem-on" })).toMatchObject({ status: "sync_diff", diff: "- secret line" });
  });

  it("neither counts nor probes the diverged files of a project whose switch is off", async () => {
    useSyncStore.setState({ byProject: { "rem-off": { "a.txt": { state: "amber" } } } as never });
    const off = await ask({ type: "catalog", project_id: "rem-off" });
    expect(off.status).toBe("catalog");
    expect(off.diverged).toBeUndefined();
    expect(touched()).not.toContain("sync_status");
    await ask({ type: "catalog", project_id: "rem-on" });
    expect(touched()).toContain("sync_status");
  });
});
