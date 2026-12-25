/**
 * A phone request that waits before it acts (a keychain, a list read, a
 * worktree listing): the switch turned off during that wait stops the act.
 * Each case holds one backend answer, turns the switch off, releases it, and
 * looks for the command or the tab the request was after. The same request
 * with the switch left on goes through, so the held command is the real wait.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(), emit: vi.fn() }));

import { MobileBridgeHost } from "../../components/mobile/MobileBridgeHost";
import { registerScheduledAgentInput } from "../../lib/agents/scheduledAgentInput";
import { useProjectsStore } from "../../stores/projects";
import { useVpnStatusStore } from "../../stores/remote/vpn/vpnStatus";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import type { ProjectEntry, Settings } from "../../types";
import { BRAND, MOBILE_ACCESS_KEY, MOBILE_HOST_KEY, NAMES } from "../../lib/brand";

const WORK = "/state/openvpn/configs/a__work.ovpn";
const REFUSED = { status: "error", code: "project_ineligible" };

let answers: Record<string, unknown>;
const made = vi.fn();
const called = (command: string) => vi.mocked(invoke).mock.calls.filter(([name]) => name === command);

function send(request: Record<string, unknown>) {
  const listener = vi.mocked(listen).mock.calls.find(([name]) => name === NAMES.mobileDesktopEvent);
  (listener![1] as (event: { payload: unknown }) => void)({ payload: { request_id: "slow", ...request } });
}

/** The answer to `request`, with `meanwhile` done while its `command` waits. */
async function during(command: string, request: Record<string, unknown>, meanwhile: () => void) {
  const answer = answers[command];
  let release: (value: unknown) => void = () => {};
  answers[command] = new Promise((done) => { release = done; });
  vi.mocked(invoke).mockClear();
  send(request);
  await vi.waitFor(() => expect(called(command).length).toBeGreaterThan(0));
  answers[command] = answer;
  meanwhile();
  release(answer);
  await vi.waitFor(() => expect(called("mobile_desktop_respond")).toHaveLength(1));
  return (called("mobile_desktop_respond")[0][1] as { response: Record<string, unknown> }).response;
}

const hostSettings = (over: Record<string, unknown> = {}) =>
  useSettingsStore.setState({ settings: { root_mcp: false, [MOBILE_HOST_KEY]: { enabled: true, root_access: true, shell_tabs: true, ...over } } as unknown as Settings });
const rootOff = () => hostSettings({ root_access: false });
const shellsOff = () => hostSettings({ shell_tabs: false });
const nothing = () => {};

beforeEach(async () => {
  answers = {
    agent_schedules_list: [],
    list_agents: [{ id: "claude", bin: "claude", installed: true }],
    openvpn_active: [],
    openvpn_unattended_way: "terminal",
    openvpn_list_configs: [{ path: WORK, name: "work.ovpn" }],
    openvpn_link_connected: true,
    openvpn_phone_connect_command: "/bin/sh /run/connect.sh",
    vpn_can_connect_silently: true,
  };
  vi.mocked(invoke).mockImplementation((command: string, args?: unknown) => {
    if (command === "mobile_opaque_id") {
      const { domain, value } = args as { domain: string; value: string };
      return Promise.resolve(`${domain}-${value}`);
    }
    return Promise.resolve(answers[command]);
  });
  vi.mocked(listen).mockResolvedValue(() => {});
  made.mockReset();
  hostSettings();
  useVpnStatusStore.setState({ byConfig: {}, ended: {}, holders: {}, reconciled: false });
  useProjectsStore.setState({
    projects: [], activeId: null, loaded: true, rootDir: "/state/root", activateProject: vi.fn(() => Promise.resolve()),
  } as never);
  useTabsStore.setState({
    scope: "root",
    tabsByScope: { root: [] },
    revealTabInScope: vi.fn(),
    hydrateThenCreateInScope: (options: { spec: Omit<TabEntry, "key"> }) => {
      made(options);
      return Promise.resolve({ ...options.spec, key: "new", tmuxSession: `${BRAND.slug}-new-123456789` } as TabEntry);
    },
  } as never);
  render(<MobileBridgeHost />);
  await vi.waitFor(() => expect(vi.mocked(listen).mock.calls.length).toBeGreaterThan(0));
});

afterEach(() => {
  cleanup();
  vi.mocked(invoke).mockReset();
  vi.mocked(listen).mockReset();
});

describe("Mobile bridge — a VPN request whose checks are still running", () => {
  const vpn = (action: string) => ({ type: "vpn_mutate", action, config: WORK, idempotency_key: "0123456789abcdef" });

  it("prepares no connect once the root console, or its shells, are off", async () => {
    expect(await during("openvpn_list_configs", vpn("connect"), rootOff)).toMatchObject(REFUSED);
    hostSettings();
    expect(await during("openvpn_list_configs", vpn("connect"), shellsOff)).toMatchObject({ status: "error", code: "shells_off" });
    // Preparing it claims the tunnel and writes the saved login to a file.
    expect(called("openvpn_phone_connect_command")).toHaveLength(0);
    expect(made).not.toHaveBeenCalled();
  });

  /** The prepared connects taken back: their script, login file and claim. */
  const discarded = () => called("openvpn_phone_connect_command").filter(([, args]) => (args as { unused?: boolean }).unused);

  it("opens no terminal once either goes off while the keychain is read, and takes the prepared connect back", async () => {
    expect(await during("openvpn_phone_connect_command", vpn("connect"), rootOff)).toMatchObject(REFUSED);
    expect(discarded()).toEqual([["openvpn_phone_connect_command", { config: WORK, unused: true }]]);
    hostSettings();
    expect(await during("openvpn_phone_connect_command", vpn("connect"), shellsOff)).toMatchObject({ status: "error", code: "shells_off" });
    expect(discarded()).toHaveLength(1);
    expect(made).not.toHaveBeenCalled();
    expect(useVpnStatusStore.getState().byConfig).toEqual({});
  });

  it("takes the prepared connect back, tab first, when the tab could not be saved", async () => {
    const order: string[] = [];
    const answer = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation((command: string, args?: unknown) => {
      if ((args as { unused?: boolean } | undefined)?.unused) order.push("discard");
      return answer(command, args as never);
    });
    useTabsStore.setState({
      hydrateThenCreateInScope: (options: { requestHash: string; spec: Omit<TabEntry, "key"> }) => {
        // As the store does it: the tab is there when its save fails.
        useTabsStore.setState({ tabsByScope: { root: [{ ...options.spec, key: "new", mobileRequestHash: options.requestHash } as TabEntry] } });
        return Promise.reject(new Error("disk full"));
      },
      removeTabInScope: (scope: string, key: string) => { order.push(`close ${scope}:${key}`); },
    } as never);
    expect(await during("openvpn_phone_connect_command", vpn("connect"), nothing)).toMatchObject({ status: "error", code: "persist_failed" });
    expect(order).toEqual(["close root:new", "discard"]);
    expect(useVpnStatusStore.getState().byConfig).toEqual({});
  });

  it("starts no direct connect", async () => {
    answers.openvpn_unattended_way = "direct";
    expect(await during("vpn_can_connect_silently", vpn("connect"), rootOff)).toMatchObject(REFUSED);
    expect(called("openvpn_connect")).toHaveLength(0);
    expect(useVpnStatusStore.getState().byConfig).toEqual({});
  });

  it("restarts no tunnel, over the socket or by stopping it", async () => {
    answers.openvpn_active = [WORK];
    expect(await during("openvpn_unattended_way", vpn("restart"), rootOff)).toMatchObject(REFUSED);
    hostSettings();
    answers.openvpn_unattended_way = "direct";
    expect(await during("vpn_can_connect_silently", vpn("restart"), rootOff)).toMatchObject(REFUSED);
    for (const command of ["openvpn_restart", "openvpn_disconnect", "openvpn_connect"]) expect(called(command)).toHaveLength(0);
  });

  it("goes through with the switches left on, a direct one without shells", async () => {
    expect(await during("openvpn_phone_connect_command", vpn("connect"), nothing)).toMatchObject({ status: "created" });
    expect(discarded()).toHaveLength(0);
    expect(made).toHaveBeenCalledTimes(1);
    useVpnStatusStore.setState({ byConfig: {} });
    answers.openvpn_unattended_way = "direct";
    expect(await during("vpn_can_connect_silently", vpn("connect"), shellsOff)).toMatchObject({ status: "vpn" });
    expect(called("openvpn_connect")).toHaveLength(1);
    answers.openvpn_active = [WORK];
    answers.openvpn_unattended_way = "terminal";
    expect(await during("openvpn_unattended_way", vpn("restart"), shellsOff)).toMatchObject({ status: "vpn" });
    expect(called("openvpn_restart")).toHaveLength(1);
  });
});

describe("Mobile bridge — a project request that is still reading", () => {
  const at = (key: string) => ({ project_id: "p", tmux_session: `${BRAND.slug}-${key}-123456789` });
  const tab = (key: string, cmd: string): TabEntry => ({
    key, label: key, kind: "agent", cmd, cwd: "/work/p", tmuxSession: at(key).tmux_session, scheduleTargetId: `target-${key}`, sessionId: `launch-${key}`,
  } as TabEntry);
  const project = (on: boolean, over: Partial<ProjectEntry> = {}) => useProjectsStore.setState({ projects: [{
    id: "p", name: "p", status: "active", position: 1, local_file: "/state/projects/p/project.json", directory: "/work/p", [MOBILE_ACCESS_KEY]: on, ...over,
  } as ProjectEntry] });
  const off = () => project(false);
  const remote = { remote: { host: "h.invalid", user: "u", remote_path: "/srv" }, mirror: "/mirrors/p" } as Partial<ProjectEntry>;

  beforeEach(() => {
    project(true);
    useTabsStore.setState({ tabsByScope: { p: [tab("claude", "claude"), tab("codex", "codex")] }, relaunchTabInScope: made } as never);
  });

  describe("an agent on the project's host", () => {
    const create = { type: "create", request: { project_id: "p", kind: "agent", agent_id: "agent-claude", host: "remote", idempotency_key: "0123456789abcdef" } };

    it("is not started once the project is off", async () => {
      project(true, remote);
      expect(await during("list_agents", create, () => project(false, remote))).toMatchObject(REFUSED);
      expect(made).not.toHaveBeenCalled();
    });

    it("is started with the project left on", async () => {
      project(true, remote);
      expect(await during("list_agents", create, nothing)).toMatchObject({ status: "created" });
      expect(made).toHaveBeenCalledTimes(1);
    });
  });

  describe("a tab's earlier chats", () => {
    const resume = { type: "resume_chat", ...at("claude"), query: "flaky" };
    beforeEach(() => {
      answers.agent_tab_chats = { supported: true, chats: [{ id: "c-tests", title: "fix the flaky tests", updated: 1, current: false }] };
      answers.agent_tab_resume_chat = { kind: "relaunch" };
    });

    it("resumes none once the project is off", async () => {
      expect(await during("agent_tab_chats", resume, off)).toMatchObject(REFUSED);
      expect(called("agent_tab_resume_chat")).toHaveLength(0);
    });

    it("resumes one with the project left on", async () => {
      expect(await during("agent_tab_chats", resume, nothing)).toEqual({ status: "seen" });
      expect(called("agent_tab_resume_chat")).toHaveLength(1);
    });
  });

  describe("a move to another worktree", () => {
    const linked = `/work/p/${NAMES.worktreesDir}/feature`;
    const move = { type: "move_worktree", ...at("claude"), worktree: `worktree-${linked}` };
    beforeEach(() => {
      answers.git_worktree_list = [
        { path: "/work/p", branch: "main", is_main: true, is_bare: false },
        { path: linked, branch: "feature", is_main: false, is_bare: false },
      ];
      // The CLI cannot be stopped here: the move ends at its first act.
      answers.local_tmux_kill = Promise.reject(new Error("refused"));
      (answers.local_tmux_kill as Promise<unknown>).catch(nothing);
    });

    it("stops no agent once the project is off", async () => {
      expect(await during("git_worktree_list", move, off)).toMatchObject(REFUSED);
      expect(called("local_tmux_kill")).toHaveLength(0);
    });

    it("stops the agent with the project left on", async () => {
      expect(await during("git_worktree_list", move, nothing)).toMatchObject({ status: "error", code: "move_failed" });
      expect(called("local_tmux_kill")).toHaveLength(1);
    });
  });

  describe("the undo of a clear", () => {
    const typed: string[] = [];
    let unregister = nothing;
    const undo = (key: string) => ({ type: "undo_clear", ...at(key) });
    beforeEach(() => {
      typed.length = 0;
      answers.agent_tab_undo_clear = { kind: "type", command: "/resume c-old" };
      const write = vi.mocked(invoke).getMockImplementation()!;
      vi.mocked(invoke).mockImplementation((command: string, args?: unknown) => {
        if (command === "pty_write") typed.push(new TextDecoder().decode((args as { data: Uint8Array }).data));
        return write(command, args as never);
      });
      unregister = registerScheduledAgentInput("target-claude", {
        ptyId: "p:claude", ready: () => true, bracketedPaste: () => false, agent: "claude", recordAuthorizedInput: vi.fn(), noteInput: vi.fn(),
      });
    });
    afterEach(() => unregister());

    it("types nothing once the project is off", async () => {
      expect(await during("agent_tab_undo_clear", undo("claude"), off)).toMatchObject(REFUSED);
      expect(typed).toEqual([]);
    });

    it("types the resume with the project left on", async () => {
      expect(await during("agent_tab_undo_clear", undo("claude"), nothing)).toEqual({ status: "seen" });
      expect(typed.join("")).toContain("/resume c-old");
    });

    it("finishes for Codex, whose saved record the plan has already moved", async () => {
      answers.agent_tab_undo_clear = { kind: "relaunch" };
      expect(await during("agent_tab_undo_clear", undo("codex"), off)).toEqual({ status: "seen" });
      expect(made).toHaveBeenCalledTimes(1);
    });
  });

  describe("an answer to an agent's markup question", () => {
    const answer = { type: "markup_answer", ...at("claude"), ask_id: "ask-1", answers: [{ options: [0] }] };
    const dismiss = { type: "markup_dismiss", ...at("claude"), ask_id: "ask-1" };
    beforeEach(() => {
      answers.markups_list = [];
      answers.markup_mcp_answer = { prompt: "My answers", scheduleTargetId: "target-claude", receipt: "r1" };
    });

    it("is not taken, nor the question closed, once the project is off", async () => {
      expect(await during("markups_list", answer, off)).toMatchObject(REFUSED);
      expect(called("markup_mcp_answer")).toHaveLength(0);
      project(true);
      expect(await during("markups_list", dismiss, off)).toMatchObject(REFUSED);
      expect(called("markup_mcp_dismiss")).toHaveLength(0);
    });

    it("is taken, and the question closed, with the project left on", async () => {
      expect(await during("markups_list", answer, nothing)).toEqual({ status: "seen" });
      expect(called("markup_mcp_answer")).toHaveLength(1);
      expect(await during("markups_list", dismiss, nothing)).toEqual({ status: "seen" });
      expect(called("markup_mcp_dismiss")).toHaveLength(1);
    });
  });
});
