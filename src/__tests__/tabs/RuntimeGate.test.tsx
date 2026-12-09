/**
 * The "runtime removed" state of a restored runtime tab (`RuntimeGate`, step C3):
 * the pane mounts its terminal only once the tab's runtime is found in the saved
 * list, says so and starts nothing when it is gone, reads the list when no one
 * has, and never takes a live terminal away because the runtime was removed
 * while it ran. A tab with no runtime is not gated at all (`TabPane`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve([])) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emit: vi.fn(() => Promise.resolve()) }));
vi.mock("../../components/terminal/TerminalView", () => ({
  TerminalView: (p: { id: string; localRuntime?: string | null }) => <div data-testid="terminal" data-runtime={p.localRuntime ?? ""} />,
}));

import { invoke } from "@tauri-apps/api/core";
import { RuntimeGate } from "../../components/tabs/RuntimeGate";
import { TabPane } from "../../components/tabs/TabPane";
import { __resetLocalRuntimesForTests, useLocalRuntimesStore } from "../../stores/localRuntimes";
import type { LocalRuntimeInfo } from "../../types";
import type { TabEntry } from "../../stores/tabs";

const invokeMock = vi.mocked(invoke);
const info = (id: string): LocalRuntimeInfo => ({
  id,
  kind: "lmstudio",
  label: null,
  baseUrl: "http://127.0.0.1:1234",
  listenerUid: null,
  remote: false,
  status: "ok",
  problem: null,
});

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation((() => Promise.resolve([])) as never);
  __resetLocalRuntimesForTests();
});
afterEach(cleanup);

describe("RuntimeGate", () => {
  it("shows the terminal when the runtime is saved", () => {
    useLocalRuntimesStore.setState({ runtimes: [info("rt-a")], loaded: true });
    render(<RuntimeGate runtimeId="rt-a"><div data-testid="inner" /></RuntimeGate>);
    expect(screen.getByTestId("inner")).toBeTruthy();
  });

  it("reads the list once when nobody has, holding until it answers, then lets the tab through", async () => {
    invokeMock.mockImplementation(((cmd: string) => Promise.resolve(cmd === "list_local_runtimes" ? [info("rt-a")] : null)) as never);
    render(<RuntimeGate runtimeId="rt-a"><div data-testid="inner" /></RuntimeGate>);
    expect(screen.queryByTestId("inner")).toBeNull();
    expect(screen.getByText("Checking the saved runtimes…")).toBeTruthy();
    expect(await screen.findByTestId("inner")).toBeTruthy();
  });

  it("a removed runtime: says so, names it and starts nothing", async () => {
    invokeMock.mockImplementation(((cmd: string) => Promise.resolve(cmd === "list_local_runtimes" ? [info("rt-other")] : null)) as never);
    render(<RuntimeGate runtimeId="rt-gone"><div data-testid="inner" /></RuntimeGate>);
    expect(await screen.findByText("The runtime was removed")).toBeTruthy();
    expect(screen.getByText(/rt-gone, which is no longer saved/)).toBeTruthy();
    expect(screen.queryByTestId("inner")).toBeNull();
  });

  it("a runtime removed while its tab runs does not take the terminal away", () => {
    useLocalRuntimesStore.setState({ runtimes: [info("rt-a")], loaded: true });
    render(<RuntimeGate runtimeId="rt-a"><div data-testid="inner" /></RuntimeGate>);
    act(() => useLocalRuntimesStore.setState({ runtimes: [] }));
    expect(screen.getByTestId("inner")).toBeTruthy();
  });
});

describe("the pane", () => {
  const tab = (over: Partial<TabEntry> = {}) =>
    ({ key: "local_agent-1", label: "m · Mistral", cmd: "vibe", args: [], env: {}, cwd: "/w", kind: "local_agent", sessionId: "s", ...over }) as TabEntry;
  const pane = (t: TabEntry, attachOnly = false) =>
    render(<TabPane tab={t} scope="p1" visible focused terminalCwd="/w" attachOnly={attachOnly} filesProjectDir="/w" />);

  it("holds a restored tab whose runtime is gone and spawns one whose runtime is saved, with the runtime in its spawn", async () => {
    useLocalRuntimesStore.setState({ runtimes: [info("rt-a")], loaded: true });
    pane(tab({ localRuntime: "rt-a" }));
    expect((await screen.findByTestId("terminal")).getAttribute("data-runtime")).toBe("rt-a");
    cleanup();
    __resetLocalRuntimesForTests();
    useLocalRuntimesStore.setState({ runtimes: [], loaded: true });
    pane(tab({ localRuntime: "rt-gone" }));
    expect(await screen.findByText("The runtime was removed")).toBeTruthy();
    expect(screen.queryByTestId("terminal")).toBeNull();
  });

  it("does not gate a tab with no runtime, nor a popout's attach-only view", async () => {
    useLocalRuntimesStore.setState({ runtimes: [], loaded: true });
    pane(tab());
    await waitFor(() => expect(screen.getByTestId("terminal")).toBeTruthy());
    cleanup();
    pane(tab({ localRuntime: "rt-gone" }), true);
    await waitFor(() => expect(screen.getByTestId("terminal")).toBeTruthy());
  });
});
