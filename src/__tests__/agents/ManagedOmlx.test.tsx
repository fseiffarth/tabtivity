// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ManagedOmlx } from "../../components/models/ManagedOmlx";
import { ModelsView } from "../../components/models/ModelsView";
import { useSettingsStore } from "../../stores/settings";

const confirmAction = vi.hoisted(() => vi.fn());
const host = vi.hoisted(() => ({ mac: true, server: false }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
vi.mock("../../lib/platform", async (original) => ({
  ...(await original<typeof import("../../lib/platform")>()),
  get IS_HOST_MAC() { return host.mac; },
}));
vi.mock("../../lib/transport/linkState", async (original) => ({
  ...(await original<typeof import("../../lib/transport/linkState")>()),
  isServerClient: () => host.server,
}));
vi.mock("../../components/settings/OllamaPanel", () => ({ OllamaPanel: () => null }));
vi.mock("../../components/common/PromptDialogs", () => ({ useDialogs: () => ({ confirmAction }) }));

const model = { id: "small", repository: "mlx/test", license: "Apache-2.0", bytes: 33554432, installed: false, damaged: false };
const idle = { installed: "1.0", target: "1.0", downloadBytes: 400000000, installSpace: 2800000000, fence: true, running: false, models: [model], progress: null };
function respond(snapshot: unknown) {
  vi.mocked(invoke).mockImplementation(async (command) => command === "managed_omlx_status" ? snapshot : null);
}
const actions = () => vi.mocked(invoke).mock.calls.filter(([name]) => name === "manage_omlx").map(([, args]) => args);
const button = (name: string) => screen.findByRole("button", { name });

describe("Managed oMLX setup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(host, { mac: true, server: false });
    respond(idle);
  });

  it("only requests status while visible and hides the card on unsupported hardware", async () => {
    respond(null);
    const view = render(<ManagedOmlx active={false} />);
    expect(invoke).not.toHaveBeenCalled();
    view.rerender(<ManagedOmlx active />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("managed_omlx_status"));
    expect(view.container.childElementCount).toBe(0);
    expect(actions()).toEqual([]);
  });

  it("requires the fence and installs without an address, user path or key", async () => {
    respond({ ...idle, installed: null, fence: false });
    render(<ManagedOmlx active />);
    expect((await button("Install oMLX")).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByText("Download")).toBeNull();
    respond({ ...idle, installed: null });
    fireEvent.click(await button("Refresh"));
    await waitFor(() => expect(screen.getByText("Install oMLX").hasAttribute("disabled")).toBe(false));
    fireEvent.click(await button("Install oMLX"));
    await waitFor(() => expect(actions()).toEqual([{ action: { kind: "install" } }]));
  });

  it("blocks updates and downloads until the user stops the owned server", async () => {
    respond({ ...idle, running: true, target: "2.0" });
    render(<ManagedOmlx active />);
    expect((await button("Update to 2.0")).hasAttribute("disabled")).toBe(true);
    expect((await button("Download")).hasAttribute("disabled")).toBe(true);
    fireEvent.click(await button("Stop"));
    await waitFor(() => expect(actions()).toEqual([{ action: { kind: "stop" } }]));
  });

  it("names the space an install needs, not just the download", async () => {
    respond({ ...idle, installed: null });
    render(<ManagedOmlx active />);
    expect(await screen.findByText("381 MB download. Installing needs about 2.6 GB of free disk space.")).toBeTruthy();
  });

  it("says so when another window holds the managed copy", async () => {
    render(<ManagedOmlx active />);
    const start = await button("Start");
    vi.mocked(invoke).mockRejectedValueOnce("local_runtime_busy: another window uses the managed oMLX");
    fireEvent.click(start);
    expect((await screen.findByRole("alert")).textContent).toContain("perhaps by another window");
    await waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));
  });

  it("resumes progress on show and cancels just that job", async () => {
    respond({ ...idle, progress: { token: 7, phase: "download", completed: 25, total: 100 } });
    render(<ManagedOmlx active />);
    expect((await screen.findByRole("progressbar")).getAttribute("aria-valuenow")).toBe("25");
    fireEvent.click(await button("Cancel"));
    await waitFor(() => expect(actions()).toEqual([{ action: { kind: "cancel", token: 7 } }]));
  });

  it("allows retry after failure without displaying raw installer output", async () => {
    render(<ManagedOmlx active />);
    const download = await button("Download");
    vi.mocked(invoke).mockRejectedValueOnce("private/path");
    fireEvent.click(download);
    expect((await screen.findByRole("alert")).textContent).not.toContain("private/path");
    fireEvent.click(download);
    await waitFor(() => expect(actions()).toHaveLength(2));
    expect(actions()[1]).toEqual({ action: { kind: "download", model: "small" } });
  });

  it("only removes a catalog model after confirmation", async () => {
    respond({ ...idle, models: [{ ...model, installed: true }] });
    confirmAction.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<ManagedOmlx active />);
    fireEvent.click(await button("Delete"));
    await waitFor(() => expect(confirmAction).toHaveBeenCalledOnce());
    expect(actions()).toEqual([]);
    fireEvent.click(await button("Delete"));
    await waitFor(() => expect(actions()).toEqual([{ action: { kind: "remove", model: "small", confirmed: true } }]));
  });

  it("asks nothing in a browser client or on another system", async () => {
    host.server = true;
    render(<ManagedOmlx active />);
    Object.assign(host, { mac: false, server: false });
    render(<ManagedOmlx active />);
    await act(async () => {});
    expect(invoke).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
  });

  it("is only there with Other local runtimes on", async () => {
    const statusReads = () => vi.mocked(invoke).mock.calls.filter(([name]) => name === "managed_omlx_status");
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "managed_omlx_status" ? idle : command === "machine_load_snapshot" ? { supported: false } : []);
    useSettingsStore.setState({ settings: {} } as never);
    render(<ModelsView />);
    await act(async () => {});
    expect(screen.queryByText("Managed oMLX")).toBeNull();
    expect(statusReads()).toEqual([]);
    act(() => useSettingsStore.setState({ settings: { other_runtimes: true } } as never));
    expect(await screen.findByText("Managed oMLX")).toBeTruthy();
    act(() => useSettingsStore.setState({ settings: {} } as never));
    expect(screen.queryByText("Managed oMLX")).toBeNull();
    // Switching it off hides the card. It stops nothing by itself.
    expect(actions()).toEqual([]);
  });

  it("follows another window's job on one subscription and is usable again when it ends", async () => {
    let emit!: (payload: unknown) => void;
    vi.mocked(listen).mockImplementation(async (_event, handler) => {
      emit = (payload) => handler({ payload } as never);
      return () => {};
    });
    render(<ManagedOmlx active />);
    const start = await button("Start");
    act(() => emit({ token: 3, phase: "download", completed: 50, total: 100 }));
    expect(start.hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("50");
    act(() => emit({ token: 3, phase: "check", completed: 0, total: 0 }));
    expect(screen.getByRole("status").textContent).toBe("Checking that oMLX starts…");
    expect(screen.getByRole("progressbar").hasAttribute("aria-valuenow")).toBe(false);
    respond({ ...idle, models: [{ ...model, installed: true }] });
    act(() => emit(null));
    expect(await button("Delete")).toBeTruthy();
    expect(start.hasAttribute("disabled")).toBe(false);
    // Reading the status again must not drop the listener: events in between would be lost.
    expect(listen).toHaveBeenCalledOnce();
  });

  it("drops a failed status read at the next good one, but keeps what an action answered", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("local_runtime_invalid");
    const view = render(<ManagedOmlx active />);
    expect((await screen.findByRole("alert")).textContent).toContain("cannot be read");
    view.rerender(<ManagedOmlx active={false} />);
    view.rerender(<ManagedOmlx active />);
    const download = await button("Download");
    expect(screen.queryByRole("alert")).toBeNull();

    vi.mocked(invoke).mockRejectedValueOnce("stop_first");
    fireEvent.click(download);
    expect((await screen.findByRole("alert")).textContent).toContain("first");
    view.rerender(<ManagedOmlx active={false} />);
    view.rerender(<ManagedOmlx active />);
    await act(async () => {});
    expect(screen.getByRole("alert").textContent).toContain("first");
  });

  it("offers to delete a damaged model instead of downloading over it", async () => {
    respond({ ...idle, fence: false, models: [{ ...model, damaged: true }] });
    confirmAction.mockResolvedValueOnce(true);
    render(<ManagedOmlx active />);
    fireEvent.click(await button("Delete"));
    expect(screen.getByText(/files of the test model are damaged/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
    await waitFor(() => expect(actions()).toEqual([{ action: { kind: "remove", model: "small", confirmed: true } }]));
  });

  // Every code `managed::execute` can answer with. A code without words would
  // read "The runtime could not be read." after any click.
  it.each([
    "cancelled", "insufficient_disk", "stop_first", "fence_unavailable", "install_unmeasured", "not_installed", "not_removable",
    "managed_model_damaged", "local_runtime_invalid", "local_runtime_install_failed", "local_runtime_pull_failed",
    "local_runtime_start_failed", "local_runtime_stop_failed", "local_runtime_busy: another start, stop or download",
  ])("has words for %s", async (code) => {
    render(<ManagedOmlx active />);
    const download = await button("Download");
    vi.mocked(invoke).mockRejectedValueOnce(code);
    fireEvent.click(download);
    const shown = (await screen.findByRole("alert")).textContent;
    expect(shown).not.toBe("The runtime could not be read.");
    expect(shown).not.toContain(code);
  });

  it.each([
    ["not installed", { installed: null }, { "Install oMLX": true }],
    ["current", {}, { Start: true, Download: true }],
    ["current without the sandbox", { fence: false }, { Start: false, Download: false }],
    ["running", { running: true }, { Stop: true, Download: false }],
    ["running without the sandbox", { running: true, fence: false }, { Stop: true, Download: false }],
    ["outdated", { target: "2.0" }, { "Update to 2.0": true, Download: true }],
    ["outdated and running", { running: true, target: "2.0" }, { "Update to 2.0": false, Stop: true, Download: false }],
    ["running with an unreadable install record", { installed: null, running: true }, { "Install oMLX": false, Stop: true }],
  ])("%s: exactly the buttons that can work", async (_name, over, expected) => {
    respond({ ...idle, ...over });
    render(<ManagedOmlx active />);
    await button("Refresh");
    await screen.findByText(/^oMLX /);
    const shown = screen.getAllByRole("button").filter((b) => b.textContent !== "Refresh");
    expect(Object.fromEntries(shown.map((b) => [b.textContent, !b.hasAttribute("disabled")]))).toEqual(expected);
  });
});
