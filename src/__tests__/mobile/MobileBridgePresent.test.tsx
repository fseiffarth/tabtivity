/**
 * The phone clicker's two bridge kinds (`docs/phone_deck_plan.md` Step 3): the
 * sidecar asks `present_state` / `present_step` with the raw project id; the
 * window answers from the registry of running talks behind the project's own
 * Mobile switch. A talk of another project, an ended one or an unknown id is
 * `not_presenting`; nothing project-shaped is in an answer, and the deck's
 * path goes to the sidecar only (which matches the phone's token and drops it).
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(), emit: vi.fn() }));

import { MobileBridgeHost, mutationDomain } from "../../components/mobile/MobileBridgeHost";
import { useDeckRemoteStore } from "../../stores/deckRemote";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { DECK_REMOTE_CMD, DECK_REMOTE_STATE, type RemoteTalkState } from "../../lib/viewers/deck/present";
import type { ProjectEntry, Settings } from "../../types";
import { MOBILE_ACCESS_KEY, MOBILE_HOST_KEY, NAMES } from "../../lib/brand";

const project = (id: string, over: Partial<ProjectEntry> = {}): ProjectEntry => ({
  id, name: id, status: "active", position: 1,
  local_file: `/state/projects/${id}/project.json`, directory: `/state/projects/${id}`,
  [MOBILE_ACCESS_KEY]: true, ...over,
});

const talk = (over: Partial<RemoteTalkState> = {}): RemoteTalkState => ({
  talk: "talk-1", scope: "p1", name: "a.tabdeck.json", slide: 2, total: 5, step: 1, steps: 3, overlay: 2, overlays: 4,
  stop: 7, notes: "Say hello", black: false, elapsedMs: 5000, paused: true, at: Date.now(), ...over,
});

async function ask(request: Record<string, unknown>) {
  const listener = vi.mocked(listen).mock.calls.find(([name]) => name === NAMES.mobileDesktopEvent);
  const deliver = listener![1] as (event: { payload: unknown }) => void;
  const invokeMock = vi.mocked(invoke);
  invokeMock.mockClear();
  deliver({ payload: request });
  await vi.waitFor(() => expect(invokeMock.mock.calls.some(([c]) => c === "mobile_desktop_respond")).toBe(true));
  const call = invokeMock.mock.calls.find(([c]) => c === "mobile_desktop_respond");
  return (call?.[1] as { response: Record<string, unknown> }).response;
}

const state = (projectId: string) => ask({ type: "present_state", request_id: "r1", project_id: projectId });
const step = (projectId: string, id: string, action = "next", from?: number) =>
  ask({ type: "present_step", request_id: "r2", project_id: projectId, talk: id, action, ...(from === undefined ? {} : { from }) });

describe("Mobile bridge — present_state / present_step", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockImplementation((command: string, args?: unknown) => {
      if (command === "mobile_opaque_id") return Promise.resolve(`opaque-${(args as { value: string }).value}`);
      if (command === "list_agents" || command === "agent_schedules_list") return Promise.resolve([]);
      return Promise.resolve(undefined);
    });
    vi.mocked(listen).mockResolvedValue(() => {});
    vi.mocked(emit).mockClear();
    useDeckRemoteStore.getState().clear();
    useProjectsStore.setState({ projects: [project("p1"), project("p2"), project("off", { [MOBILE_ACCESS_KEY]: false })], activeId: null, loaded: true } as never);
    useSettingsStore.setState({ settings: { [MOBILE_HOST_KEY]: { enabled: true } } as unknown as Settings, loaded: true });
    render(<MobileBridgeHost />);
  });
  afterEach(() => cleanup());

  it("lists a project's running talks on the wire shape, with no scope and no path", async () => {
    useDeckRemoteStore.getState().ingest(talk());
    useDeckRemoteStore.getState().ingest(talk({ talk: "talk-2", scope: "p2" }));
    const response = await state("p1");
    expect(response).toEqual({
      status: "present_state",
      talks: [{ id: "talk-1", name: "a.tabdeck.json", slide: 2, total: 5, step: 1, steps: 3, overlay: 2, overlays: 4, stop: 7, notes: "Say hello", black: false, elapsedMs: 5000, paused: true }],
    });
    expect(JSON.stringify(response)).not.toContain("p1");
  });

  it("hands the sidecar the deck's path, for its file match", async () => {
    useDeckRemoteStore.getState().ingest(talk({ path: "/home/me/p1/talks/a.tabdeck.json" }));
    const response = await state("p1");
    expect(response).toMatchObject({ talks: [{ id: "talk-1", path: "/home/me/p1/talks/a.tabdeck.json" }] });
  });

  it("lists nothing for a project the phone may not reach, or after the talk ended", async () => {
    useDeckRemoteStore.getState().ingest(talk({ scope: "off" }));
    expect(await state("off")).toEqual({ status: "present_state", talks: [] });
    expect(await state("nope")).toEqual({ status: "present_state", talks: [] });
    useDeckRemoteStore.getState().ingest({ talk: "talk-1", ended: true });
    expect(await state("p1")).toEqual({ status: "present_state", talks: [] });
  });

  it("relays a press to its talk, naming the stop the phone saw", async () => {
    useDeckRemoteStore.getState().ingest(talk());
    expect(await step("p1", "talk-1", "next", 7)).toEqual({ status: "seen" });
    expect(emit).toHaveBeenCalledWith(DECK_REMOTE_CMD, { talk: "talk-1", action: "next", from: 7 });
    expect(await step("p1", "talk-1", "black")).toEqual({ status: "seen" });
    expect(emit).toHaveBeenLastCalledWith(DECK_REMOTE_CMD, { talk: "talk-1", action: "black" });
  });

  it("answers not_presenting, emitting nothing, for an unknown, ended, other-project's or unreachable talk", async () => {
    useDeckRemoteStore.getState().ingest(talk());
    useDeckRemoteStore.getState().ingest(talk({ talk: "talk-off", scope: "off" }));
    for (const [project, id] of [["p1", "ghost"], ["p2", "talk-1"], ["off", "talk-off"], ["nope", "talk-1"]]) {
      expect(await step(project, id)).toMatchObject({ status: "error", code: "not_presenting" });
    }
    useDeckRemoteStore.getState().ingest({ talk: "talk-1", ended: true });
    expect(await step("p1", "talk-1")).toMatchObject({ status: "error", code: "not_presenting" });
    expect(emit).not.toHaveBeenCalled();
  });

  it("serialises presses (domain present) but not the read", () => {
    expect(mutationDomain("present_step")).toBe("present");
    expect(mutationDomain("present_state")).toBeNull();
  });

  it("follows the presenters' events only while the host is on", async () => {
    expect(vi.mocked(listen).mock.calls.some(([name]) => name === DECK_REMOTE_STATE)).toBe(true);
    cleanup();
    vi.mocked(listen).mockClear();
    useSettingsStore.setState({ settings: { [MOBILE_HOST_KEY]: { enabled: false } } as unknown as Settings, loaded: true });
    render(<MobileBridgeHost />);
    expect(vi.mocked(listen).mock.calls.some(([name]) => name === DECK_REMOTE_STATE)).toBe(false);
  });
});
