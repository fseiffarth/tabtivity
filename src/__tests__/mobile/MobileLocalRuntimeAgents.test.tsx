/**
 * The phone's ＋ on a saved local runtime besides Ollama (local runtimes plan,
 * Phase 5): one group per runtime that is up, its agents under opaque ids with
 * a code for why one cannot start, and a start that builds the tab the desktop's
 * "Open with …" builds (`localLaunchTabSpec` / `vibeLocalTabSpec` with the
 * runtime). Nothing about the runtime but its id, name, kind and model crosses.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke, type InvokeArgs } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(), emit: vi.fn() }));

import { MobileBridgeHost } from "../../components/mobile/MobileBridgeHost";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import type { ProjectEntry, Settings } from "../../types";
import { BRAND, MOBILE_ACCESS_KEY, NAMES } from "../../lib/brand";

const paper: ProjectEntry = {
  id: "p-paper",
  name: "Paper",
  status: "active",
  position: 1,
  local_file: "/projects/paper/project.json",
  directory: "/projects/paper",
  [MOBILE_ACCESS_KEY]: true,
};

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

const options = () => ask({ type: "launch_options", request_id: "l1", project_id: paper.id });
const create = (request: Record<string, unknown>) => ask({
  type: "create",
  request_id: "c1",
  request: { project_id: paper.id, kind: "agent", idempotency_key: "0123456789abcdef", ...request },
});

const known = <T,>(value: T) => ({ state: "known", value });

describe("Mobile bridge — agents on a saved local runtime", () => {
  const made = vi.fn();
  let runtimes: Record<string, unknown>[];
  let resident: string[];
  let loadKnown: boolean;
  let drivers: Record<string, unknown>[];
  let runtimeDown: boolean;
  const calls: [string, unknown][] = [];

  beforeEach(async () => {
    calls.length = 0;
    runtimeDown = false;
    loadKnown = true;
    resident = ["qwen3-4b"];
    runtimes = [{
      id: "rt-abcd1234", kind: "lmstudio", label: "Studio", baseUrl: "http://127.0.0.1:1234", listenerUid: 4242,
      remote: false, status: "ok", problem: null,
    }];
    drivers = [
      { id: "opencode", label: "OpenCode", available: true, needs_tools_unsupported: false, heavy_harness: false },
      { id: "vibe", label: "Mistral Vibe", available: true, needs_tools_unsupported: false, heavy_harness: false },
      { id: "claude", label: "Claude Code", available: true, needs_tools_unsupported: false, heavy_harness: true },
      { id: "codex", label: "Codex", available: false, reason: "needs_responses_api", needs_tools_unsupported: false, heavy_harness: true },
      { id: "droid", label: "Droid", available: false, reason: "not_offered_on_runtime", needs_tools_unsupported: false, heavy_harness: true },
      { id: "pi", label: "Pi", available: false, reason: "HTTP 500 at http://127.0.0.1:1234: SECRET-DETAIL", needs_tools_unsupported: false, heavy_harness: false },
    ];
    vi.mocked(invoke).mockImplementation((command: string, args?: unknown) => {
      calls.push([command, args]);
      switch (command) {
        case "list_agents":
          return Promise.resolve([{ id: "claude", bin: "claude", installed: true }, { id: "vibe", bin: "vibe", installed: true }]);
        case "list_local_runtimes":
          return Promise.resolve(runtimes);
        case "list_runtime_models":
          return runtimeDown ? Promise.reject("not_running") : Promise.resolve({
            models: known([{ id: "qwen3-4b", size: 1, contextLength: 8192 }, { id: "zeta", size: null, contextLength: null }]),
            resident: known(resident),
            load: loadKnown ? known(null) : { state: "unsupported", value: "no_load_api" },
            removable: known([]),
          });
        case "list_local_drivers":
          return Promise.resolve(drivers);
        case "prepare_local_launch":
          return Promise.resolve({ cmd: "opencode", args: ["--model", "lmstudio/qwen3-4b"] });
        case "prepare_local_agent":
          return Promise.resolve({ vibe_home: "/state/vibe_local/rt", alias: "qwen3_4b" });
        case "load_runtime_model":
          return Promise.resolve(known(null));
        case "mobile_opaque_id": {
          const { domain, value } = args as { domain: string; value: string };
          return Promise.resolve(`${domain}-${value}`);
        }
        default:
          return Promise.resolve(undefined);
      }
    });
    vi.mocked(listen).mockResolvedValue(() => {});
    useProjectsStore.setState({ projects: [paper], activeId: paper.id, loaded: true, activateProject: vi.fn(() => Promise.resolve()) } as never);
    useSettingsStore.setState({ settings: { other_runtimes: true } as Settings, loaded: true });
    made.mockReset();
    useTabsStore.setState({
      tabsByScope: { [paper.id]: [] },
      hydrateThenCreateInScope: (opts: { spec: Omit<TabEntry, "key"> }) => {
        made(opts.spec);
        return Promise.resolve({ ...opts.spec, key: "new", tmuxSession: `${BRAND.slug}-new` } as TabEntry);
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

  it("offers a group per runtime that is up: the model in memory and its agents, with the reason for each that cannot start", async () => {
    const response = await options();
    expect(response.local_runtimes).toEqual([{
      id: "rt-abcd1234", label: "Studio", kind: "lmstudio", model: "qwen3-4b", ready: true,
      agents: [
        { id: "agent-local:rt-abcd1234:opencode", label: "OpenCode", caution: false },
        { id: "agent-local:rt-abcd1234:vibe", label: "Mistral", caution: false },
        { id: "agent-local:rt-abcd1234:claude", label: "Claude Code", caution: true },
        { id: "agent-local:rt-abcd1234:codex", label: "Codex", caution: true, why: "needs_responses_api" },
        // An agent's own words never cross: an unknown reason is "unavailable".
        { id: "agent-local:rt-abcd1234:pi", label: "Pi", caution: false, why: "unavailable" },
      ],
    }]);
    // `not_offered_on_runtime` is a standing fact, not a state: not listed.
    expect(JSON.stringify(response)).not.toContain("droid");
    const text = JSON.stringify(response);
    for (const leak of ["127.0.0.1", ":1234", "4242", "SECRET-DETAIL", "baseUrl"]) expect(text).not.toContain(leak);
  });

  it("leaves a runtime that is down out of the group list, and the list without the key when none is up", async () => {
    runtimeDown = true;
    expect(await options()).not.toHaveProperty("local_runtimes");
    runtimes = [];
    expect(await options()).not.toHaveProperty("local_runtimes");
  });

  it("offers and starts nothing while the other runtimes are switched off on the desktop", async () => {
    useSettingsStore.setState({ settings: {} as Settings, loaded: true });
    expect(await options()).not.toHaveProperty("local_runtimes");
    expect(await create({ local: "agent-local:rt-abcd1234:opencode", local_runtime: "rt-abcd1234" })).toMatchObject({ code: "runtime_not_found" });
    expect(made).not.toHaveBeenCalled();
  });

  it("falls back to the first listed model when none is in memory, and says it is not ready", async () => {
    resident = [];
    expect((await options()).local_runtimes).toMatchObject([{ model: "qwen3-4b", ready: false }]);
  });

  it("starts a driver on the runtime with the desktop's tab: its id, its label and its launch line", async () => {
    const response = await create({ local: "agent-local:rt-abcd1234:opencode", local_runtime: "rt-abcd1234" });
    expect(response).toMatchObject({ status: "created", tmux_session: `${BRAND.slug}-new` });
    const spec = made.mock.lastCall?.[0] as Omit<TabEntry, "key">;
    expect(spec).toMatchObject({ kind: "local_agent", cmd: "opencode", localRuntime: "rt-abcd1234", label: "qwen3-4b · OpenCode · Studio" });
    expect(calls).toContainEqual(["prepare_local_launch", { agent: "opencode", model: "qwen3-4b", runtimeId: "rt-abcd1234" }]);
    // Never Ollama's: no ensure_ollama_running, and a model in memory loads nothing.
    expect(calls.map(([c]) => c)).not.toContain("ensure_ollama_running");
    expect(calls.map(([c]) => c)).not.toContain("load_runtime_model");
  });

  it("starts Mistral through the vibe builder, on the runtime", async () => {
    await create({ local: "agent-local:rt-abcd1234:vibe", local_runtime: "rt-abcd1234" });
    const spec = made.mock.lastCall?.[0] as Omit<TabEntry, "key">;
    expect(spec).toMatchObject({ cmd: "vibe", kind: "local_agent", localRuntime: "rt-abcd1234" });
    expect(calls).toContainEqual(["prepare_local_agent", { model: "qwen3-4b", runtimeId: "rt-abcd1234" }]);
  });

  it("loads the model first when it is known not to be in memory and the runtime can", async () => {
    resident = [];
    await create({ local: "agent-local:rt-abcd1234:opencode", local_runtime: "rt-abcd1234" });
    expect(calls).toContainEqual(["load_runtime_model", { id: "rt-abcd1234", model: "qwen3-4b" }]);
    loadKnown = false;
    calls.length = 0;
    await create({ local: "agent-local:rt-abcd1234:opencode", local_runtime: "rt-abcd1234" });
    expect(calls.map(([c]) => c)).not.toContain("load_runtime_model");
    expect(made).toHaveBeenCalledTimes(2);
  });

  it("refuses a runtime that is no longer saved, an agent that cannot start, and an id that is not one", async () => {
    runtimes = [];
    expect(await create({ local: "agent-local:rt-abcd1234:opencode", local_runtime: "rt-abcd1234" })).toMatchObject({ status: "error", code: "runtime_not_found" });
    runtimes = [{ id: "rt-abcd1234", kind: "lmstudio", label: "Studio", baseUrl: "http://127.0.0.1:1234", listenerUid: null, remote: false, status: "ok", problem: null }];
    expect(await create({ local: "agent-local:rt-abcd1234:codex", local_runtime: "rt-abcd1234" })).toMatchObject({ status: "error", code: "unknown_agent" });
    expect(await create({ local: "agent-local:rt-abcd1234:opencode", local_runtime: "rt-gone0001" })).toMatchObject({ status: "error", code: "runtime_not_found" });
    expect(await create({ local: "x", local_runtime: "http://127.0.0.1:1234" })).toMatchObject({ status: "error" });
    expect(made).not.toHaveBeenCalled();
  });

  it("says a runtime is not offered in a Local models only project, and starts nothing there", async () => {
    useProjectsStore.setState({ projects: [{ ...paper, agent_privacy: { local_models_only: true } }] } as never);
    const response = await options();
    expect(response.local_runtimes).toEqual([{ id: "rt-abcd1234", label: "Studio", kind: "lmstudio", blocked: "locked", model: "", ready: true, agents: [] }]);
    // Locked means never dialled.
    expect(calls.map(([c]) => c)).not.toContain("list_runtime_models");
    expect(await create({ local: "agent-local:rt-abcd1234:opencode", local_runtime: "rt-abcd1234" })).toMatchObject({ status: "error", code: "runtime_locked" });
    expect(made).not.toHaveBeenCalled();
  });

  it("reports a backend refusal of the launch as a fixed code, never its text", async () => {
    const base = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation((command: string, args?: InvokeArgs) =>
      command === "prepare_local_launch" ? Promise.reject("local_runtime_listener_refused: uid 1000 SECRET-DETAIL") : base(command, args));
    const response = await create({ local: "agent-local:rt-abcd1234:opencode", local_runtime: "rt-abcd1234" });
    expect(response).toMatchObject({ status: "error", code: "launch_failed" });
    expect(JSON.stringify(response)).not.toContain("SECRET-DETAIL");
  });
});
