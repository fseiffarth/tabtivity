/**
 * An answer from the phone's Inbox through the window's bridge: the switches
 * are asked again after the reads, right before the keys, so access ended
 * while the answer was on its way types nothing.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(), emit: vi.fn() }));

import { MobileBridgeHost } from "../../components/mobile/MobileBridgeHost";
import { _clearMobileAnswersForTest } from "../../lib/mobileAnswer";
import { useActivityStore } from "../../stores/activity";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore } from "../../stores/tabs";
import type { ProjectEntry, Settings } from "../../types";
import { BRAND, MOBILE_ACCESS_KEY, MOBILE_DEVICES_KEY, MOBILE_HOST_KEY, NAMES } from "../../lib/brand";

const RULE = "─".repeat(80);
const DASH = "╌".repeat(80);
const DIALOG = [
  RULE, " Bash command", " probe", DASH, " touch a.txt", DASH, " Do you want to proceed?",
  " ❯ 1. Yes", "   2. No", "", " Esc to cancel · Tab to amend",
].join("\n");
const tmux = `${BRAND.slug}-on--agent-123456789`;

const project = (over: Partial<ProjectEntry> = {}): ProjectEntry => ({
  id: "on", name: "on", status: "active", position: 1, local_file: "/state/projects/on/project.json",
  directory: "/state/projects/on", [MOBILE_ACCESS_KEY]: true, ...over,
});
const settings = (over: Record<string, unknown> = {}) =>
  ({ [MOBILE_HOST_KEY]: { enabled: true }, ...over }) as unknown as Settings;

/** Runs as the window reads the pane: the answer is in flight. */
let meanwhile: (() => void) | undefined;
let paired = [{ id: "d1" }];

const written = () => vi.mocked(invoke).mock.calls.filter(([command]) => command === "pty_write");

async function ask(request: Record<string, unknown>) {
  const listener = vi.mocked(listen).mock.calls.find(([name]) => name === NAMES.mobileDesktopEvent);
  const id = `r${Math.random()}`;
  (listener![1] as (event: { payload: unknown }) => void)({ payload: { request_id: id, ...request } });
  const find = () => vi.mocked(invoke).mock.calls.find(([command, args]) =>
    command === "mobile_desktop_respond" && (args as { requestId: string }).requestId === id);
  await vi.waitFor(() => expect(find()).toBeTruthy(), { timeout: 5_000 });
  return (find()![1] as { response: Record<string, unknown> }).response;
}

async function offered() {
  const response = await ask({ type: "activity" });
  return (response.questions as { signature: string }[])[0];
}
const answer = (signature: string) => ask({ type: "answer_tab", project_id: "on", tmux_session: tmux, signature, option: 0, device_id: "d1" });

describe("Mobile bridge — answering a question", () => {
  beforeEach(async () => {
    _clearMobileAnswersForTest();
    meanwhile = undefined;
    paired = [{ id: "d1" }];
    vi.mocked(invoke).mockImplementation((command: string) => {
      if (command === "local_tmux_screen") {
        meanwhile?.();
        return Promise.resolve(DIALOG);
      }
      if (command === "agent_tab_transcript") {
        return Promise.resolve({ available: true, truncated: false, entries: [], shells: [{ command: "touch a.txt", at: "2026-11-18T09:00:00.000Z" }] });
      }
      if (command === "mobile_paired_devices") return Promise.resolve(paired);
      return Promise.resolve(undefined);
    });
    vi.mocked(listen).mockResolvedValue(() => {});
    useProjectsStore.setState({ projects: [project()], activeId: "on", loaded: true, rootDir: "/state/root" });
    useSettingsStore.setState({ settings: settings(), loaded: true });
    useTabsStore.setState({
      scope: "on",
      tabsByScope: { on: [{ key: "a1", label: "Claude", kind: "agent", cmd: "claude", cwd: "/x", tmuxSession: tmux, sessionId: "s-1" }] },
      layoutByScope: {},
      detachedGroupsByScope: {},
    });
    useActivityStore.setState({ attentionByTab: { "on:a1": "decision" }, busyByTab: {} });
    render(<MobileBridgeHost />);
    await vi.waitFor(() => expect(vi.mocked(listen).mock.calls.length).toBeGreaterThan(0));
  });

  afterEach(() => {
    cleanup();
    vi.mocked(invoke).mockReset();
    vi.mocked(listen).mockReset();
  });

  it("types the picked option of the question the row carried", async () => {
    const question = await offered();
    expect(question).toMatchObject({ command: "touch a.txt", options: ["Yes", "No"], tmux_session: tmux });
    expect(await answer(question.signature)).toMatchObject({ status: "answered" });
    expect(written()).toHaveLength(1);
  });

  it.each([
    ["the project's switch goes off", "project_ineligible", () => useProjectsStore.setState({ projects: [project({ [MOBILE_ACCESS_KEY]: false })] })],
    ["the phone is taken off the project's list", "project_ineligible", () => useProjectsStore.setState({ projects: [project({ [MOBILE_DEVICES_KEY]: ["d2"] })] })],
    ["the Mobile host is switched off", "project_ineligible", () => useSettingsStore.setState({ settings: settings({ [MOBILE_HOST_KEY]: { enabled: false } }) })],
    ["AI is switched off", "ai_off", () => useSettingsStore.setState({ settings: settings({ ai_off: true }) })],
    ["the phone is unpaired", "authentication_required", () => { paired = []; }],
    ["the tab is closed", "tab_not_found", () => useTabsStore.setState({ tabsByScope: { on: [] } })],
  ])("types nothing when %s while the answer is in flight", async (_what, code, change) => {
    const question = await offered();
    meanwhile = change;
    expect(await answer(question.signature)).toMatchObject({ status: "error", code });
    expect(written()).toEqual([]);
  });
});
