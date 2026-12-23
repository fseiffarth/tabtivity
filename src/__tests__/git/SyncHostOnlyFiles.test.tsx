/**
 * The diverged view's remote-only section: nothing touches the host until the
 * scan button, a pulled file leaves the list once the status knows it, and a
 * host delete asks first and drops only the files that actually went. After the
 * yes the host is scanned again, and only files found as they were listed are
 * deleted or downloaded.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { SyncHostOnlyFiles } from "../../components/files/SyncHostOnlyFiles";
import { useSyncConfirmStore } from "../../stores/remote/syncConfirm";
import { useHpcGuardStore } from "../../stores/remote/hpc/hpcGuardPrompt";
import { HPC_GUARD } from "../../lib/remote/hpc/hpcGuard";
import type { HostNewScan, SyncEntryStatus } from "../../stores/remote/sync";

const SCAN = {
  files: [
    { relPath: "logs/a.log", size: 1, mtime: 1 },
    { relPath: "logs/b.log", size: 1, mtime: 1 },
  ],
  truncated: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  useSyncConfirmStore.setState({ pending: null });
  mockInvoke.mockImplementation((cmd: string, args: Record<string, unknown> = {}) => {
    if (cmd === "sync_scan_host_new") return Promise.resolve(SCAN);
    if (cmd === "sync_apply_delete")
      return args.relPath === "logs/b.log" ? Promise.reject(new Error("refused")) : Promise.resolve();
    return Promise.resolve([]);
  });
});

const view = (syncMap?: Record<string, SyncEntryStatus>) => (
  <SyncHostOnlyFiles projectId="p" label="Project" remoteBlocked={false} syncMap={syncMap} />
);

describe("SyncHostOnlyFiles", () => {
  it("scans only on the button and lists what the status does not know", async () => {
    const { rerender } = render(view());
    expect(mockInvoke).not.toHaveBeenCalledWith("sync_scan_host_new", expect.anything());
    await userEvent.click(screen.getByRole("button", { name: "Find remote-only files" }));
    expect(mockInvoke).toHaveBeenCalledWith("sync_scan_host_new", { projectId: "p", confirmed: false });
    expect(await screen.findByText("logs/a.log")).toBeTruthy();
    expect(screen.getByText("logs/b.log")).toBeTruthy();

    // Pulled: the status now carries it, so the snapshot row goes.
    rerender(view({ "logs/a.log": { state: "green" } as SyncEntryStatus }));
    expect(screen.queryByText("logs/a.log")).toBeNull();
    expect(screen.getByText("logs/b.log")).toBeTruthy();
  });

  it("deletes on the host after the confirmation and keeps the files that failed", async () => {
    render(view());
    await userEvent.click(screen.getByRole("button", { name: "Find remote-only files" }));
    await screen.findByText("logs/a.log");
    await userEvent.click(screen.getByRole("button", { name: "Delete all on the host" }));
    await waitFor(() => {
      const pending = useSyncConfirmStore.getState().pending;
      expect(pending && "hostOnly" in pending && pending.hostOnly).toBe(true);
    });
    expect(mockInvoke).not.toHaveBeenCalledWith("sync_apply_delete", expect.anything());
    useSyncConfirmStore.getState().proceed();
    await waitFor(() => expect(screen.queryByText("logs/a.log")).toBeNull());
    expect(mockInvoke).toHaveBeenCalledWith("sync_apply_delete", { projectId: "p", relPath: "logs/a.log", side: "host" });
    expect(screen.getByText("logs/b.log")).toBeTruthy();
  });
});

describe("SyncHostOnlyFiles, files that changed after the scan", () => {
  const file = (relPath: string, size = 1, mtime = 1) => ({ relPath, size, mtime });
  const CHANGED = (n: number) => `${n} skipped (changed since this list was read)`;
  const UNREACHED = (n: number) => `${n} file(s) did not transfer: the host could not be checked`;
  const BIN = "Delete all on the host";
  const DOWNLOAD = "Download all";
  /** What a scan answers now. */
  let scan: (confirmed: boolean) => Promise<HostNewScan>;
  const found = (...files: HostNewScan["files"]): typeof scan => () => Promise.resolve({ files, truncated: false });
  const moves = () => mockInvoke.mock.calls
    .filter(([cmd]) => cmd === "sync_apply_delete" || cmd === "sync_pull")
    .map(([cmd, args]) => [cmd, args.relPaths ?? args.relPath]);
  const scans = () => mockInvoke.mock.calls.filter(([cmd]) => cmd === "sync_scan_host_new").length;
  const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
  const inRow = (rel: string, name: string) =>
    within(screen.getByText(rel).closest(".sp-row") as HTMLElement).getByRole("button", { name });
  const alertText = async () => (await screen.findByRole("alert")).textContent;

  beforeEach(() => {
    cleanup();
    scan = found(file("a.log"), file("b.log"), file("c.log"));
    mockInvoke.mockImplementation((cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "sync_scan_host_new") return scan(args.confirmed === true);
      if (cmd === "sync_apply_delete") return Promise.resolve();
      if (cmd === "sync_pull") return Promise.resolve({ pulled: 1, failed: 0, firstError: null });
      return Promise.resolve([]);
    });
  });

  async function list() {
    const shown = render(view());
    await userEvent.click(button("Find remote-only files"));
    await screen.findByText("b.log");
    return shown;
  }

  /** Click an action, let `meanwhile` happen with its confirmation open, say yes. */
  async function confirm(target: HTMLElement, meanwhile: () => void = () => {}) {
    await userEvent.click(target);
    await waitFor(() => expect(useSyncConfirmStore.getState().pending).not.toBeNull());
    meanwhile();
    await act(async () => useSyncConfirmStore.getState().proceed());
  }

  it("deletes no only copy that was edited, replaced or is gone, and lists the host as it is now", async () => {
    await list();
    await confirm(button(BIN), () => { scan = found(file("a.log", 9), file("b.log"), file("c.log", 1, 2), file("new.log")); });
    expect(await alertText()).toBe(CHANGED(2));
    expect(moves()).toEqual([["sync_apply_delete", "b.log"]]);
    expect(screen.queryByText("b.log")).toBeNull();
    // The list now shows what the second scan saw, so a second yes is about that.
    expect(screen.getByText("new.log")).toBeTruthy();
    await confirm(inRow("a.log", "Delete on the host"));
    expect(moves()).toEqual([["sync_apply_delete", "b.log"], ["sync_apply_delete", "a.log"]]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("deletes nothing by one row's bin when its file changed", async () => {
    await list();
    await confirm(inRow("a.log", "Delete on the host"), () => { scan = found(file("a.log", 1, 2), file("b.log")); });
    expect(await alertText()).toBe(CHANGED(1));
    expect(moves()).toEqual([]);
  });

  it("downloads over no local copy that appeared meanwhile", async () => {
    await list();
    // A file the mirror holds by now is no longer the host's alone.
    await confirm(button(DOWNLOAD), () => { scan = found(file("b.log"), file("c.log")); });
    expect(await alertText()).toBe(CHANGED(1));
    expect(moves()).toEqual([["sync_pull", ["b.log", "c.log"]]]);
  });

  it("downloads a log that is still being written, but does not delete it", async () => {
    await list();
    const grown = () => { scan = found(file("a.log", 9, 9), file("b.log"), file("c.log")); };
    await confirm(inRow("a.log", "Download"), grown);
    await waitFor(() => expect(moves()).toEqual([["sync_pull", ["a.log"]]]));
    expect(screen.queryByRole("alert")).toBeNull();
    await confirm(inRow("a.log", "Delete on the host"), () => { scan = found(file("a.log", 12, 12)); });
    expect(await alertText()).toBe(CHANGED(1));
    expect(moves()).toHaveLength(1);
  });

  it.each([BIN, DOWNLOAD])("touches nothing when the second scan fails: %s", async (name) => {
    await list();
    await confirm(button(name), () => { scan = () => Promise.reject("the session dropped"); });
    expect(await alertText()).toBe("3 file(s) did not transfer: the session dropped");
    expect(moves()).toEqual([]);
    expect(screen.getByText("a.log")).toBeTruthy();
    expect(button(name).disabled).toBe(false);
  });

  it("leaves alone a file the second scan stopped short of", async () => {
    await list();
    await confirm(button(BIN), () => { scan = () => Promise.resolve({ files: [file("a.log")], truncated: true }); });
    expect(await alertText()).toBe(UNREACHED(2));
    expect(moves()).toEqual([["sync_apply_delete", "a.log"]]);
  });

  it("shows that it is scanning, starts nothing before the answer and gives up on none", async () => {
    await list();
    let answer!: () => void;
    await userEvent.click(button(BIN));
    await waitFor(() => expect(useSyncConfirmStore.getState().pending).not.toBeNull());
    scan = () => new Promise((resolve) => { answer = () => resolve({ files: [file("a.log"), file("b.log"), file("c.log")], truncated: false }); });
    vi.useFakeTimers();
    try {
      await act(async () => useSyncConfirmStore.getState().proceed());
      expect(screen.getByText("Scanning the host…")).toBeTruthy();
      expect(button(BIN).disabled).toBe(true);
      expect((inRow("a.log", "Delete on the host") as HTMLButtonElement).disabled).toBe(true);
      expect(moves()).toEqual([]);
      await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
    } finally {
      vi.useRealTimers();
    }
    expect(await alertText()).toBe(UNREACHED(3));
    expect(button(BIN).disabled).toBe(false);
    await act(async () => answer());
    expect(moves()).toEqual([]);
  });

  it("asks again before it scans an HPC host, and deletes nothing when that is declined", async () => {
    const closed = useHpcGuardStore.getState().registerHost();
    await list();
    await confirm(button(BIN), () => {
      scan = (confirmed) => confirmed ? found(file("a.log"))(true) : Promise.reject(`${HPC_GUARD} host-scan me@gpu.example.org:22`);
    });
    await waitFor(() => expect(useHpcGuardStore.getState().pending).not.toBeNull());
    await act(async () => useHpcGuardStore.getState().cancel());
    closed();
    expect(await alertText()).toBe(UNREACHED(3));
    expect(moves()).toEqual([]);
  });

  it("keeps to its own project when another one is shown meanwhile", async () => {
    const shown = await list();
    let answer!: () => void;
    await confirm(button(BIN), () => {
      scan = () => new Promise((resolve) => { answer = () => resolve({ files: [file("a.log", 9), file("b.log")], truncated: false }); });
    });
    const at = (projectId: string) => <SyncHostOnlyFiles projectId={projectId} label={projectId} remoteBlocked={false} syncMap={undefined} />;
    shown.rerender(at("q"));
    expect(screen.queryByText("Scanning the host…")).toBeNull();
    await act(async () => answer());
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("sync_apply_delete", { projectId: "p", relPath: "b.log", side: "host" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("a.log")).toBeNull();
    shown.rerender(at("p"));
    expect(await alertText()).toBe(CHANGED(2));
  });

  it("keeps two projects' work apart while both are out", async () => {
    const shown = await list();
    let answerP!: () => void;
    await confirm(button(BIN), () => {
      scan = () => new Promise((resolve) => { answerP = () => resolve({ files: [file("a.log")], truncated: false }); });
    });
    const at = (projectId: string) => <SyncHostOnlyFiles projectId={projectId} label={projectId} remoteBlocked={false} syncMap={undefined} />;
    shown.rerender(at("q"));
    let failQ!: () => void;
    scan = () => new Promise((_, reject) => { failQ = () => reject("q is out"); });
    await userEvent.click(button("Find remote-only files"));
    // Back on the first one: still at work, its buttons still off.
    shown.rerender(at("p"));
    expect(button("Find remote-only files").disabled).toBe(true);
    await act(async () => failQ());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button("Find remote-only files").disabled).toBe(true);
    await act(async () => answerP());
    expect(await alertText()).toBe(CHANGED(2));
    expect(button("Find remote-only files").disabled).toBe(false);
    shown.rerender(at("q"));
    expect(await alertText()).toBe("q is out");
    expect(button("Find remote-only files").disabled).toBe(false);
  });

  it("scans once more for a yes, and not for a no", async () => {
    await list();
    await userEvent.click(button(BIN));
    await waitFor(() => expect(useSyncConfirmStore.getState().pending).not.toBeNull());
    await act(async () => useSyncConfirmStore.getState().cancel());
    expect(scans()).toBe(1);
    await confirm(button(BIN));
    await waitFor(() => expect(moves()).toHaveLength(3));
    expect(scans()).toBe(2);
  });
});
