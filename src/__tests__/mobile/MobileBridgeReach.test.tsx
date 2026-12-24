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
import { emit, listen } from "@tauri-apps/api/event";
// @ts-expect-error node:fs has no type declarations in this project (no @types/node)
import { readFileSync } from "node:fs";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(), emit: vi.fn() }));

import { MobileBridgeHost } from "../../components/mobile/MobileBridgeHost";
import { previewFingerprint, resetMobileSyncProbes } from "../../lib/mobileDiverged";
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
/** The box that is on holds the project that is off and the other way round:
 * neither switch speaks for the other. */
const box = (id: string, on: boolean) => ({ id, name: id, position: 1, folder: `/boxes/${id}`, project_ids: [on ? "off" : "on"], [MOBILE_ACCESS_KEY]: on });

/** The scopes the phone may not reach, each with a live agent tab in the window. */
const CLOSED = ["off", "box:b-off", "root", "assistant", "nowhere"];
/** Ids of an open scope, in the shape of another kind of scope. */
const MISSHAPEN = ["box:on", "b-on"];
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

/** One request of every kind that names a scope, less its `project_id` and
 * `tmux_session` (`TAB`: it names one). A new kind needs its row here
 * (`has a row for every kind that names a scope`). */
const TAB = { tmux_session: "" };
const KINDS: Record<string, Record<string, unknown>> = {
  catalog: {}, launch_options: {}, desktop_images: {}, prompts: {}, present_state: {}, sync_diverged: {},
  activate: TAB,
  create: { request: { kind: "agent", agent_id: "agent-1", idempotency_key: "k1" } },
  schedules: TAB,
  schedule_mutate: { ...TAB, action: { type: "delete", schedule_id: stored.id } },
  rename_tab: { ...TAB, label: "New" },
  color_tab: { ...TAB, color: "red" },
  reorder_tab: { ...TAB, anchor_tmux_session: "", place: "before" },
  close_tab: TAB,
  reopen_tab: {},
  archive_tab: TAB,
  restore_archived_tab: { archive_id: "x1" },
  prompt_mutate: { action: { type: "delete", prompt_id: prompt.id } },
  agent_status: { ...TAB, refresh: false },
  agent_transcript: TAB,
  agent_next_prompt: { ...TAB, phase: "final" },
  tab_seen: TAB,
  tab_input: TAB,
  tab_prompt: { ...TAB, message: "x" },
  hold_prompt: { ...TAB, message: "x" },
  edit_held_prompt: { ...TAB, held_id: stored.id, message: "x" },
  undo_clear: TAB,
  tab_worktrees: TAB,
  move_worktree: { ...TAB, worktree: "w1" },
  tab_chats: TAB,
  resume_chat: { ...TAB, query: "x" },
  move_location: { ...TAB, location: "remote" },
  assistant_models: TAB,
  switch_assistant_model: { ...TAB, model: "opus" },
  attach_desktop_image: { image_id: "i1" },
  answer_tab: { ...TAB, signature: "0123456789abcdef0123456789abcdef", option: 0, device_id: "d1" },
  markup_questions: TAB,
  markup_answer: { ...TAB, ask_id: "ask-1", answers: [] },
  markup_dismiss: { ...TAB, ask_id: "ask-1" },
  present_step: { talk: "talk-1", action: "next" },
  sync_preview: { op: "delete_host", paths: ["a.txt"] },
  sync_resolve: { op: "forget", paths: ["a.txt"] },
  sync_diff: { path: "a.txt" },
};
/** `kind` as the sidecar would send it for `scope`, naming a tab of `tabOf`. */
const request = (kind: string, scope: string, tabOf = scope): Record<string, unknown> => {
  const fields = { ...KINDS[kind] };
  for (const key of ["tmux_session", "anchor_tmux_session"]) if (key in fields) fields[key] = tmux(tabOf);
  return kind === "create"
    ? { type: kind, request: { ...(fields.request as object), project_id: scope } }
    : { type: kind, project_id: scope, ...fields };
};
/** What a closed scope reads as where the answer is not the refusal. */
const EMPTY: Record<string, Record<string, unknown>> = {
  catalog: { status: "catalog", statuses: [], schedules: [], prompts: [], timings: [], closed: [], git: undefined, diverged: undefined },
  present_state: { status: "present_state", talks: [] },
  present_step: { status: "error", code: "not_presenting" },
};

describe("Mobile bridge — a scope the phone may not reach", () => {
  beforeEach(async () => {
    vi.mocked(invoke).mockImplementation((command: string) => {
      if (command === "list_agents") return Promise.resolve([]);
      if (command === "agent_schedules_list" || command === "agent_schedule_upsert" || command === "agent_schedule_delete") return Promise.resolve([stored]);
      if (command.startsWith("agent_prompt")) return Promise.resolve([prompt]);
      if (command === "sync_status") return Promise.resolve([{ rel_path: "a.txt", is_dir: false, selected: true, state: "amber", auto_sync: false, excluded: false, host_mtime: 20, local_mtime: 10, host_diverged: true, local_diverged: false, host_checked: true }]);
      if (command === "sync_diff") return Promise.resolve("- secret line");
      if (command === "markups_list") return Promise.resolve([{ id: "mk-1", file: "a.pdf" }]);
      if (command === "markup_mcp_list") return Promise.resolve([{ id: "ask-1", asker: { scheduleTargetId: "target-on" }, questions: [] }, { id: "ask-2", asker: { scheduleTargetId: "target-other" }, questions: [] }]);
      if (command === "markup_mcp_answer") return Promise.resolve({ prompt: "p", receipt: "r", scheduleTargetId: "target-other" });
      return Promise.resolve(undefined);
    });
    vi.mocked(listen).mockResolvedValue(() => {});
    vi.mocked(emit).mockClear();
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
      tabsByScope: Object.fromEntries(["shown", "on", "box:b-on", ...CLOSED, ...MISSHAPEN].map((scope) => [scope, [tab(scope)]])),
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

  it("has a row for every kind that names a scope", () => {
    const wire = /export type DesktopRequest =([\s\S]*?)export type DesktopResponse/
      .exec(readFileSync("src/components/mobile/bridge/protocol.ts", "utf8") as string)![1];
    const kinds = [...wire.matchAll(/type: "(\w+)"([^}]*)/g)].filter(([, , rest]) => /\bproject_id\??:|: CreateRequest\b/.test(rest));
    // `refresh` is the Mobile host's own poke, never a phone's call.
    expect(kinds.map(([, kind]) => kind).filter((kind) => kind !== "refresh").sort()).toEqual(Object.keys(KINDS).sort());
    for (const [, kind, rest] of kinds) {
      if (kind !== "refresh") expect("tmux_session" in KINDS[kind], kind).toBe(/\btmux_session\??:/.test(rest));
    }
  });

  it.each(Object.keys(KINDS))("%s reaches no closed scope and leaves the window as it was", async (kind) => {
    const stores = () => [useTabsStore.getState(), useProjectsStore.getState(), useBoxesStore.getState(), useSyncStore.getState()];
    for (const scope of [...CLOSED, ...MISSHAPEN]) {
      const before = stores();
      expect(await ask(request(kind, scope)), scope).toMatchObject(EMPTY[kind] ?? REFUSED);
      // The catalog's agent list is this computer's, no scope's.
      expect(touched().filter((command) => command !== "list_agents"), scope).toEqual([]);
      expect(emit, scope).not.toHaveBeenCalled();
      stores().forEach((state, index) => expect(state, scope).toBe(before[index]));
    }
  });

  it("refuses the root console while its switch is on but its review gate is not", async () => {
    // `root_mcp_status` answers nothing here, so no fence is known to hold.
    useSettingsStore.setState({ settings: { [MOBILE_HOST_KEY]: { enabled: true, root_access: true } } as Settings });
    for (const kind of ["schedules", "schedule_mutate", "prompts", "prompt_mutate"]) {
      expect(await ask(request(kind, "root")), kind).toMatchObject(REFUSED);
      expect(touched(), kind).toEqual([]);
    }
    useSettingsStore.setState({ settings: { [MOBILE_HOST_KEY]: { enabled: true, root_access: true }, root_mcp: false } as Settings });
    expect(await ask(request("prompts", "root"))).toMatchObject({ status: "prompts" });
  });

  it.each(Object.keys(KINDS).filter((kind) => "tmux_session" in KINDS[kind] && kind !== "activate"))("%s finds no tab of another project under an open one", async (kind) => {
    const before = useTabsStore.getState().tabsByScope;
    const answer = await ask(request(kind, "on", "shown"));
    // The two reports are answered `seen` whether or not the tab is there.
    expect(answer).toMatchObject(kind === "tab_seen" || kind === "tab_input" ? { status: "seen" } : { status: "error", code: "tab_not_found" });
    // A restore reads the scope's own saved tabs; nothing is written.
    expect(touched().filter((command) => /upsert|delete|answer|dismiss|save|write|archive|kill/.test(command))).toEqual([]);
    expect(useTabsStore.getState().tabsByScope.shown).toBe(before.shown);
  });

  it("answers and dismisses a tab's own markup questions only", async () => {
    // `ask-2` is another tab's: one the phone may not even list (an agent in a
    // container), whose question it reads on the markup all the same.
    for (const kind of ["markup_answer", "markup_dismiss"]) {
      expect(await ask({ ...request(kind, "on"), ask_id: "ask-2" }), kind).toMatchObject({ status: "error", code: "gone" });
      expect(touched().filter((command) => !["markups_list", "markup_mcp_list"].includes(command)), kind).toEqual([]);
    }
    expect(await ask(request("markup_dismiss", "on"))).toMatchObject({ status: "seen" });
    expect(touched()).toContain("markup_mcp_dismiss");
  });

  it.each([
    schedules("assistant"),
    scheduleMutate("assistant", { type: "create", schedule: { enabled: true, message: "x", rule } }),
    prompts("assistant"),
    promptMutate("assistant", { type: "send", prompt_id: prompt.id, tmux_session: tmux("assistant") }),
  ])("takes no $type for an assistant the phone may open", async (sent) => {
    useSettingsStore.setState({ settings: { assistant: true, [MOBILE_HOST_KEY]: { enabled: true, assistant_access: true } } as Settings });
    expect(await ask(request("tab_seen", "assistant"))).toMatchObject({ status: "seen" });
    expect(await ask(sent)).toMatchObject(REFUSED);
    expect(touched()).toEqual([]);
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

  describe.each(["pull", "push", "delete_host", "delete_local", "forget"] as const)("a %s whose status pass is still running", (op) => {
    // The row the op still stands for, so only a switch can stop it.
    const row = {
      rel_path: "a.txt", is_dir: false, selected: true, state: "amber", auto_sync: false, excluded: false,
      host_mtime: op === "delete_local" || op === "forget" ? null : 20,
      local_mtime: op === "delete_host" || op === "forget" ? null : 10,
      host_diverged: true, local_diverged: false, host_checked: true,
    };

    /** The resolve's answer, and the commands it ran, with `meanwhile` done during its status pass. */
    async function resolveWhile(meanwhile: () => void) {
      const answers = vi.mocked(invoke).getMockImplementation()!;
      let held: Promise<unknown> | undefined;
      vi.mocked(invoke).mockImplementation((command: string, args?: unknown) => (command === "sync_status" ? held ?? Promise.resolve([row]) : answers(command, args as never)));
      await useSyncStore.getState().refreshStatus("rem-on");
      const expected = previewFingerprint(op, ["a.txt"], useSyncStore.getState().byProject["rem-on"]);
      let release: (rows: unknown) => void = () => {};
      held = new Promise((done) => { release = done; });
      vi.mocked(invoke).mockClear();
      send({ request_id: "slow", type: "sync_resolve", project_id: "rem-on", op, paths: ["a.txt"], expect: expected });
      await vi.waitFor(() => expect(touched()).toEqual(["sync_status"]));
      held = undefined;
      meanwhile();
      release([row]);
      const answer = await answerTo("slow");
      return { answer, acted: touched().filter((command) => command !== "sync_status") };
    }

    it("moves and deletes nothing once the project's switch is off", async () => {
      const { answer, acted } = await resolveWhile(() => {
        useProjectsStore.setState((state) => ({ projects: state.projects.map((entry) => (entry.id === "rem-on" ? { ...entry, [MOBILE_ACCESS_KEY]: false } : entry)) }));
      });
      expect(acted).toEqual([]);
      expect(answer).toMatchObject(REFUSED);
    });

    it("moves and deletes nothing once resolving from the phone is off", async () => {
      const { answer, acted } = await resolveWhile(() => {
        useSettingsStore.setState({ settings: { [MOBILE_HOST_KEY]: { enabled: true, project_files: true, project_sync: false } } as Settings });
      });
      expect(acted).toEqual([]);
      expect(answer).toMatchObject({ status: "error", code: "sync_off" });
    });

    it("goes through with both left on", async () => {
      const { answer, acted } = await resolveWhile(() => {});
      expect(acted).toHaveLength(1);
      expect(answer).toMatchObject({ status: "sync_resolved", done: 1 });
    });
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
