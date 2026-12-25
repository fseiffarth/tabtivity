/**
 * The chat assistant reaches the phone as a scope of its own
 * (`docs/done/assistant_plan.md`, decision 12).
 *
 * The sidecar's `discovery::assistant_open` is the perimeter; the desktop
 * bridge repeats the same rule (the experimental flag, and `assistant_access`
 * not switched off) because it is reachable without that route. Pinned here:
 * the gate, the create arm (an opaque launch id resolved against the desktop's
 * own options, idempotent, alone), and that the scope is never activated,
 * given launch options of a project, or given a prompt history.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(), emit: vi.fn() }));

import { MobileBridgeHost } from "../../components/mobile/MobileBridgeHost";
import { useActivityStore } from "../../stores/activity";
import { useBoxesStore } from "../../stores/boxes";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { useOverlayAgentStore } from "../../stores/overlayAgent";
import { useTabsStore } from "../../stores/tabs";
import type { TabEntry } from "../../stores/tabs";
import type { Settings } from "../../types";
import { ASSISTANT_SCOPE } from "../../lib/assistant";
import { BRAND, MOBILE_HOST_KEY, NAMES } from "../../lib/brand";

const UID = "0b9d8f3e-2c1a-4e7b-9a55-3f6d1c2b7a10";
const TMUX = `${BRAND.slug}-assistant--agent-123456789`;
const CHAT: TabEntry = {
  key: "chat-1",
  id: "t1",
  assistant: { cli: "claude" },
  label: "Claude",
  kind: "agent",
  cmd: "claude",
  cwd: `/state/assistant/work/${UID}`,
  sessionId: UID,
  tmuxSession: TMUX,
};

const options = {
  clis: [
    { id: "claude", label: "Claude", local: false, installed: true, signedIn: true, ready: true },
    { id: "opencode_local", label: "OpenCode", local: true, installed: true, signedIn: null, ready: true },
  ],
  localModels: ["qwen3:8b"],
  ollamaReachable: true,
  defaultCli: null,
  defaultModel: null,
  search: { kind: null, searxngUrl: null, ollamaKeyStored: null, keyring: "unlocked", configured: false },
};

async function ask(request: Record<string, unknown>, timeout = 1000) {
  const listener = vi.mocked(listen).mock.calls.find(([name]) => name === NAMES.mobileDesktopEvent);
  const deliver = listener![1] as (event: { payload: unknown }) => void;
  const invokeMock = vi.mocked(invoke);
  invokeMock.mockClear();
  deliver({ payload: request });
  await vi.waitFor(() => expect(invokeMock.mock.calls.some(
    ([command]) => command === "mobile_desktop_respond",
  )).toBe(true), { timeout });
  const call = invokeMock.mock.calls.find(([command]) => command === "mobile_desktop_respond");
  return (call?.[1] as { response: Record<string, unknown> }).response;
}

const activate = vi.fn(() => Promise.resolve());
/** The chats whose CLI the assistant layer has been asked to start. */
const started = () => [...useOverlayAgentStore.getState().assistantStartedKeys];
/** The `assistant_new_chat` calls so far (`ask` clears the invoke mock). */
const made: unknown[] = [];
/** A request key no earlier test used: the bridge remembers keys it answered. */
let keys = 0;
const freshKey = () => `k${String(++keys).padStart(15, "0")}`;

async function mount(settings: Settings, tabs: TabEntry[] = [CHAT]) {
  vi.mocked(invoke).mockImplementation((command: string, args?: unknown) => {
    switch (command) {
      case "list_agents": return Promise.resolve([]);
      case "agent_schedules_list": return Promise.resolve([]);
      case "assistant_options": return Promise.resolve(options);
      case "mobile_opaque_id": {
        const { domain, value } = args as { domain: string; value: string };
        return Promise.resolve(`${domain}-${value}`);
      }
      case "assistant_new_chat":
        made.push(args);
        useTabsStore.setState((state) => ({ tabsByScope: { ...state.tabsByScope, [ASSISTANT_SCOPE]: [CHAT] } }));
        return Promise.resolve({ tabId: "t1", uid: UID, scope: ASSISTANT_SCOPE, version: 2 });
      default: return Promise.resolve(undefined);
    }
  });
  vi.mocked(listen).mockResolvedValue(() => {});
  activate.mockClear();
  made.length = 0;
  useProjectsStore.setState({ projects: [], activeId: "p-other", loaded: true, activateProject: activate } as never);
  useBoxesStore.setState({ boxes: [], loaded: true });
  useSettingsStore.setState({ settings, loaded: true });
  useTabsStore.setState({ scope: "p-other", tabsByScope: { [ASSISTANT_SCOPE]: tabs } });
  useActivityStore.setState({ busyByTab: { [`${ASSISTANT_SCOPE}:chat-1`]: true } });
  useOverlayAgentStore.setState({ assistantStartedKeys: new Set() });
  render(<MobileBridgeHost />);
  await vi.waitFor(() => expect(vi.mocked(listen).mock.calls.length).toBeGreaterThan(0));
}

const host = (assistantAccess?: boolean) => ({ enabled: true, assistant_access: assistantAccess });
const open = { assistant: true, [MOBILE_HOST_KEY]: host() } as Settings;
const seen = () => ask({ type: "tab_seen", request_id: "r", project_id: ASSISTANT_SCOPE, tmux_session: TMUX });
const create = (extra: Record<string, unknown> = {}, key = freshKey()) =>
  ask({
    type: "create",
    request_id: "c1",
    request: { project_id: ASSISTANT_SCOPE, kind: "agent", assistant: "assistant-claude", idempotency_key: key, ...extra },
  });

describe("Mobile bridge — the chat assistant", () => {
  afterEach(() => {
    cleanup();
    vi.mocked(invoke).mockReset();
    vi.mocked(listen).mockReset();
    useActivityStore.setState({ busyByTab: {}, attentionByTab: {}, attentionByScope: {} });
  });

  it("is refused unless the flag is on and the Mobile switch is not off", async () => {
    // The flag is on by default, so only an explicit `false` (or the Mobile
    // switch off) refuses.
    for (const settings of [
      { assistant: false, [MOBILE_HOST_KEY]: host() },
      { assistant: false, debug: true, [MOBILE_HOST_KEY]: host() },
      { assistant: true, [MOBILE_HOST_KEY]: host(false) },
      { [MOBILE_HOST_KEY]: host(false) },
    ] as Settings[]) {
      await mount(settings);
      expect(await seen(), JSON.stringify(settings)).toMatchObject({ status: "error", code: "project_ineligible" });
      cleanup();
      vi.mocked(listen).mockReset();
    }
  });

  it("is open on the flag alone, and on an unmarked profile in Debug mode, like the typed rule", async () => {
    await mount(open);
    expect((await seen()).status).toBe("seen");
    cleanup();
    vi.mocked(listen).mockReset();
    await mount({ debug: true, [MOBILE_HOST_KEY]: host(true) } as Settings);
    expect((await seen()).status).toBe("seen");
  });

  it("answers with its chat's state, in the activity feed too", async () => {
    await mount(open);
    const response = await ask({ type: "catalog", request_id: "r1", project_id: ASSISTANT_SCOPE });
    expect(response.statuses).toMatchObject([{ tmux_session: TMUX, status: "working" }]);
    const feed = await ask({ type: "activity", request_id: "r2" });
    expect((feed.statuses as { tmux_session: string }[]).map((row) => row.tmux_session)).toEqual([TMUX]);
  });

  it("is never switched to: activating it leaves the open project alone", async () => {
    await mount(open);
    expect((await ask({ type: "activate", request_id: "r3", project_id: ASSISTANT_SCOPE })).status).toBe("activated");
    expect(activate).not.toHaveBeenCalled();
    expect(useTabsStore.getState().scope).toBe("p-other");
    expect(useProjectsStore.getState().activeId).toBe("p-other");
    // Naming no chat starts none: a restored chat has no process until asked for.
    expect(started()).toEqual([]);
  });

  it("starts the one restored chat the phone names, and no other", async () => {
    const other: TabEntry = { ...CHAT, key: "chat-2", id: "t2", tmuxSession: `${TMUX}-2` };
    await mount(open, [CHAT, other]);
    expect(await ask({ type: "activate", request_id: "a1", project_id: ASSISTANT_SCOPE, tmux_session: `${TMUX}-2` })).toEqual({ status: "activated" });
    expect(started()).toEqual(["chat-2"]);
    expect(activate).not.toHaveBeenCalled();
    // A chat the scope does not hold is refused and starts nothing.
    expect(await ask({ type: "activate", request_id: "a2", project_id: ASSISTANT_SCOPE, tmux_session: "nope" }))
      .toMatchObject({ status: "error", code: "tab_not_found" });
    expect(started()).toEqual(["chat-2"]);
  });

  it("offers no worktree, cloud session, sign-in or local agent (the sidecar lists its launches)", async () => {
    await mount(open);
    expect(await ask({ type: "launch_options", request_id: "l1", project_id: ASSISTANT_SCOPE })).toEqual({
      status: "launch_options", worktrees: [], cloud: [], sign_in: [],
    });
  });

  it("starts a chat from an opaque launch through the desktop command, once per request", async () => {
    await mount(open, []);
    const key = freshKey();
    expect(await create({}, key)).toEqual({ status: "created", tmux_session: TMUX });
    expect(made).toEqual([{ cli: "claude", model: null }]);
    // The new chat is mounted through the assistant layer's door and started
    // (the scope spawns lazily): its pane is what creates the tmux session.
    expect(started()).toEqual(["chat-1"]);
    expect(useTabsStore.getState().tabsByScope[ASSISTANT_SCOPE]?.[0]).toMatchObject({ assistant: { cli: "claude" }, sessionId: UID });
    // The phone retries a create until it sees the tab: the same key opens nothing twice.
    expect(await create({}, key)).toEqual({ status: "created", tmux_session: TMUX });
    expect(made).toHaveLength(1);
    // A local launch carries its model.
    await create({ assistant: "assistant-opencode_local:qwen3:8b" });
    expect(made[made.length - 1]).toEqual({ cli: "opencode_local", model: "qwen3:8b" });
    expect(made).toHaveLength(2);
    // Tabby is one chat per device: the phone the sidecar named owns the chat.
    await create({ assistant_device: "phoneAAAAAAAAAAAAAAAAAAAAAA" });
    expect(made[made.length - 1]).toEqual({ cli: "claude", model: null, device: "phoneAAAAAAAAAAAAAAAAAAAAAA" });
  });

  it("starts no chat once Tabby is switched off for the phone while its launches are read", async () => {
    await mount(open, []);
    const answers = vi.mocked(invoke).getMockImplementation()!;
    let release: () => void = () => {};
    vi.mocked(invoke).mockImplementation((command: string, args?: unknown) =>
      command === "assistant_options" ? new Promise((done) => { release = () => done(options); }) : answers(command, args as never));
    const created = create();
    await vi.waitFor(() => expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "assistant_options")).toBe(true));
    useSettingsStore.setState({ settings: { assistant: true, [MOBILE_HOST_KEY]: host(false) } as Settings });
    release();
    expect(await created).toMatchObject({ status: "error", code: "project_ineligible" });
    expect(made).toEqual([]);
    expect(started()).toEqual([]);
  });

  it("refuses a launch id it did not derive, and a create that names anything else", async () => {
    await mount(open, []);
    for (const handle of ["claude", "assistant-claude_local:qwen3:8b", "assistant-opencode_local:other", "../../x"]) {
      expect(await create({ assistant: handle }), handle).toMatchObject({ status: "error", code: "unknown_agent" });
    }
    for (const extra of [{ agent_id: "a" }, { mode: "plan" }, { worktree: "w" }, { cloud: "new" }, { sign_in: "default" }, { local: "l" }, { assistant_device: 7 }]) {
      expect(await create(extra), JSON.stringify(extra)).toMatchObject({ status: "error", code: "invalid_request" });
    }
    expect(await create({ assistant: undefined })).toMatchObject({ status: "error", code: "invalid_request" });
    expect(await create({ kind: "shell" })).toMatchObject({ status: "error", code: "invalid_request" });
    expect(made).toHaveLength(0);
  });

  it("surfaces the command's own refusal code", async () => {
    await mount(open, []);
    vi.mocked(invoke).mockImplementation((command: string, args?: unknown) => {
      if (command === "assistant_options") return Promise.resolve(options);
      if (command === "mobile_opaque_id") return Promise.resolve(`${(args as { domain: string }).domain}-${(args as { value: string }).value}`);
      if (command === "assistant_new_chat") return Promise.reject("assistant_off");
      return Promise.resolve(undefined);
    });
    expect(await create()).toMatchObject({ status: "error", code: "assistant_off" });
  });

  it("records no prompt history for a chat", async () => {
    await mount(open);
    expect(await ask({ type: "tab_prompt", request_id: "p", project_id: ASSISTANT_SCOPE, tmux_session: TMUX, message: "hello" })).toEqual({ status: "seen" });
    expect(vi.mocked(invoke).mock.calls.map(([command]) => command).filter((command) => /record/.test(command))).toEqual([]);
  });

  describe("the model chip", () => {
    const target = { project_id: ASSISTANT_SCOPE, tmux_session: TMUX };
    const pick = (model: string) => ask({ type: "switch_assistant_model", request_id: "m", ...target, model }, 6000);

    it("lists the models the desktop's own chip lists and the one the chat runs", async () => {
      await mount(open, [{ ...CHAT, assistant: { cli: "claude", model: "opus" } }]);
      const listed = await ask({ type: "assistant_models", request_id: "l", ...target });
      expect(listed).toMatchObject({ status: "assistant_models", current: "opus" });
      expect((listed as { models: string[] }).models).toEqual(expect.arrayContaining(["opus", "sonnet"]));
      cleanup();
      vi.mocked(listen).mockReset();
      await mount(open, [{ ...CHAT, assistant: { cli: "opencode_local", model: "qwen3:8b" } }]);
      expect(await ask({ type: "assistant_models", request_id: "l2", ...target })).toEqual({
        status: "assistant_models", models: ["qwen3:8b"], rows: [{ id: "qwen3:8b", label: "qwen3:8b" }], current: "qwen3:8b",
      });
    });

    it("sends Claude's own picker rows, the default ticked for a chat with no model", async () => {
      await mount(open, [{ ...CHAT, assistant: { cli: "claude" } }]);
      const fallback = vi.mocked(invoke).getMockImplementation();
      vi.mocked(invoke).mockImplementation((command, args) => command === "assistant_claude_models"
        ? Promise.resolve([[
          "   Select model",
          "",
          "     1.  Default (recommended)  Sonnet 5.5 \u00b7 Efficient for routine tasks",
          "   \u276f 2.  Opus 5.5 \u2714             For complex work and everyday tasks",
        ]])
        : fallback!(command, args));
      expect(await ask({ type: "assistant_models", request_id: "l", ...target })).toEqual({
        status: "assistant_models",
        models: ["default", "claude-opus-5-5"],
        rows: [
          { id: "default", label: "Default (recommended)", description: "Sonnet 5.5 \u00b7 Efficient for routine tasks" },
          { id: "claude-opus-5-5", label: "Opus 5.5", description: "For complex work and everyday tasks" },
        ],
        current: "default",
      });
    });

    it("refuses a tab that is not a Tabby chat", async () => {
      await mount(open, [{ ...CHAT, assistant: undefined }]);
      expect(await ask({ type: "assistant_models", request_id: "l", ...target })).toMatchObject({ status: "error", code: "not_assistant_chat" });
      expect(await pick("opus")).toMatchObject({ status: "error", code: "not_assistant_chat" });
    });

    it("switches an idle chat in place, and not one at work or to a model nobody listed", async () => {
      await mount(open);
      // The chat works (`mount` marks it busy): its restart would end the turn.
      expect(await pick("opus")).toMatchObject({ status: "error", code: "tab_busy" });
      expect(await pick("--evil")).toMatchObject({ status: "error", code: "model_not_found" });
      useActivityStore.setState({ busyByTab: {} });
      expect(await pick("opus")).toEqual({ status: "seen" });
      expect(useTabsStore.getState().tabsByScope[ASSISTANT_SCOPE]?.[0]).toMatchObject({ assistant: { cli: "claude", model: "opus" } });
      // The same model again changes nothing.
      expect(await pick("opus")).toEqual({ status: "seen" });
    });

    it("leaves the chat running once Tabby is switched off for the phone while the models are read", async () => {
      await mount(open);
      useActivityStore.setState({ busyByTab: {} });
      const answers = vi.mocked(invoke).getMockImplementation()!;
      let release: (screens: unknown) => void = () => {};
      vi.mocked(invoke).mockImplementation((command: string, args?: unknown) =>
        command === "assistant_claude_models" ? new Promise((done) => { release = done; }) : answers(command, args as never));
      const picked = pick("opus");
      await vi.waitFor(() => expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "assistant_claude_models")).toBe(true));
      useSettingsStore.setState({ settings: { assistant: true, [MOBILE_HOST_KEY]: host(false) } as Settings });
      release([]);
      expect(await picked).toMatchObject({ status: "error", code: "project_ineligible" });
      expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "local_tmux_kill")).toBe(false);
      expect(useTabsStore.getState().tabsByScope[ASSISTANT_SCOPE]).toEqual([CHAT]);
    });
  });

  it("closes the chat from the phone like any tab", async () => {
    await mount(open);
    expect((await ask({ type: "close_tab", request_id: "x", project_id: ASSISTANT_SCOPE, tmux_session: TMUX })).status).toBe("closed");
    expect(useTabsStore.getState().tabsByScope[ASSISTANT_SCOPE] ?? []).toEqual([]);
  });
});
