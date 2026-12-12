/**
 * @vitest-environment jsdom
 *
 * oMLX, the runtime kind of a Mac (`docs/context/local_runtimes.md`): offered by
 * Add runtime… there, connect-only, with the key its app asks for when it is
 * set up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/platform")>()),
  IS_HOST_MAC: true,
}));

import { invoke } from "@tauri-apps/api/core";
import { AddRuntimeDialog } from "../../components/models/AddRuntimeDialog";
import { RuntimePanel } from "../../components/models/RuntimePanel";
import { useLocalRuntimesStore } from "../../stores/localRuntimes";
import type { LocalRuntimeInfo, RuntimeModelList } from "../../types";

const invokeMock = vi.mocked(invoke);
const calls = (cmd: string) => invokeMock.mock.calls.filter(([c]) => c === cmd);

const info = (hasKey: boolean): LocalRuntimeInfo => ({
  id: "rt-omlx01",
  kind: "omlx",
  label: null,
  baseUrl: "http://127.0.0.1:8000",
  listenerUid: null,
  remote: false,
  status: "ok",
  problem: null,
  hasKey,
});

const list: RuntimeModelList = {
  models: { state: "known", value: [{ id: "Qwen3-8B-4bit", size: 4_300_000_000, contextLength: 40960 }] },
  resident: { state: "known", value: [] },
  load: { state: "known", value: null },
  removable: { state: "unsupported", value: "no_delete_api" },
};

/** The backend's saved runtime: it lists its models only once a key is saved. */
let keyed = false;
/** What the listing fails with instead, when set. */
let failure: string | null = null;

function Panel() {
  const runtime = useLocalRuntimesStore((s) => s.runtimes[0]);
  return <RuntimePanel runtime={runtime} active onRemoved={() => {}} />;
}

beforeEach(() => {
  invokeMock.mockReset();
  keyed = false;
  failure = null;
  invokeMock.mockImplementation(((cmd: string) => {
    switch (cmd) {
      case "list_local_runtimes":
        return Promise.resolve([info(keyed)]);
      case "list_runtime_models":
        if (failure) return Promise.reject(failure);
        return keyed ? Promise.resolve(list) : Promise.reject("local_runtime_needs_key");
      case "probe_local_runtime":
        return Promise.reject("local_runtime_needs_key");
      case "local_runtime_process":
        return Promise.resolve({ start: { state: "unsupported", value: "no_start" }, owned: false });
      case "set_runtime_key":
        keyed = true;
        return Promise.resolve({ runtime: info(true) });
      case "clear_runtime_key":
        keyed = false;
        return Promise.resolve(null);
      default:
        return Promise.resolve(null);
    }
  }) as never);
  useLocalRuntimesStore.setState({ runtimes: [info(false)], loaded: true });
});

describe("oMLX", () => {
  it("is offered on a Mac with its usual address, and is not installed from here", async () => {
    render(<AddRuntimeDialog onClose={() => {}} onAdded={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Kind" }));
    fireEvent.click(await screen.findByRole("option", { name: "oMLX" }));
    expect((screen.getByRole("textbox", { name: /Address/ }) as HTMLInputElement).value).toBe("http://127.0.0.1:8000");
    expect(screen.getByText(/add it first, then save the key in its tab/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Install & add" })).toBeNull();
  });

  it("asks for a key, lists its models once one is saved, and drops the key again", async () => {
    const { container } = render(<Panel />);
    expect((await screen.findAllByText("The server asks for an API key.")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Remove key" })).toBeNull();

    const field = container.querySelector<HTMLInputElement>('input[type="password"]')!;
    fireEvent.change(field, { target: { value: " sk-omlx-test " } });
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(await screen.findByText("Qwen3-8B-4bit")).toBeTruthy();
    expect(calls("set_runtime_key")).toEqual([["set_runtime_key", { id: "rt-omlx01", key: "sk-omlx-test" }]]);
    expect(field.value).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "Remove key" }));
    await waitFor(() => expect(screen.queryByText("Qwen3-8B-4bit")).toBeNull());
    expect(calls("clear_runtime_key")).toEqual([["clear_runtime_key", { id: "rt-omlx01" }]]);
  });

  it("offers no Start or Install while it is not running", async () => {
    failure = "not_running";
    const { container } = render(<Panel />);
    await waitFor(() => expect(within(container).getByRole("status").textContent).toMatch(/Not running/));
    await waitFor(() => expect(calls("local_runtime_process").length).toBeGreaterThan(0));
    for (const name of [/^Start/, /^Install/]) {
      expect(within(container).queryByRole("button", { name })).toBeNull();
    }
  });

  it("says when the saved key is refused, and when another program has the port", async () => {
    useLocalRuntimesStore.setState({ runtimes: [info(true)], loaded: true });
    failure = "local_runtime_key_rejected";
    const first = render(<Panel />);
    expect((await screen.findAllByText("The server does not accept the saved API key.")).length).toBeGreaterThan(0);
    first.unmount();
    failure = "local_runtime_not_omlx: the saved key was not sent";
    render(<Panel />);
    expect((await screen.findAllByText(/Another program answers at this address, not oMLX/)).length).toBeGreaterThan(0);
  });

  it("at another machine's address has no key field and says where to add it", async () => {
    useLocalRuntimesStore.setState({ runtimes: [{ ...info(false), hasKey: undefined, remote: true }], loaded: true });
    const { container } = render(<Panel />);
    expect(await screen.findByText(/Add it as a runtime on a connected machine instead/)).toBeTruthy();
    expect(container.querySelector('input[type="password"]')).toBeNull();
  });

  it("has no Start, Install, Download or Delete", async () => {
    keyed = true;
    useLocalRuntimesStore.setState({ runtimes: [info(true)], loaded: true });
    const { container } = render(<Panel />);
    await screen.findByText("Qwen3-8B-4bit");
    const panel = within(container);
    for (const name of ["Start", "Stop", "Install oMLX", "Download", "Delete"]) {
      expect(panel.queryByRole("button", { name })).toBeNull();
    }
    expect(panel.getByRole("button", { name: /Load/ })).toBeTruthy();
    expect(calls("local_runtime_install_offer")).toHaveLength(0);
  });
});
