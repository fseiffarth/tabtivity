/**
 * The Diverged view says when an action on a file did not go: a refused
 * deletion or Forget and a failed upload of a new local file land in the view's
 * error line, as the take-a-side buttons beside them do. And a bulk action runs with
 * what its confirmation was asked with: only the deliberate overwrites force.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { ProjectFilesView } from "../../components/files/ProjectFilesView";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore } from "../../stores/tabs";
import { useRemoteStatusStore } from "../../stores/remote/remoteStatus";
import { useSyncConfirmStore } from "../../stores/remote/syncConfirm";
import { useSyncStore, type SyncEntryStatus, type SyncPushResult } from "../../stores/remote/sync";
import { clearFileViewSnapshots } from "../../lib/projects/fileViewSnapshots";

const project = {
  id: "p", name: "Project", status: "active", position: 10, local_file: "/p/project.json",
  remote: { host: "gpu.example", remote_path: "/home/me/proj" },
};

const entry = (over: Partial<SyncEntryStatus>): SyncEntryStatus => ({
  state: "amber", selected: true, isDir: false, auto: false, excluded: false,
  hostMtime: 200, localMtime: 100, hostDiverged: false, localDiverged: false, hostChecked: true, ...over,
});

const pushed = (over: Partial<SyncPushResult>): SyncPushResult => ({
  pushed: 0, conflicts: [], failed_total: 0, failed: [], first_error: null,
  skipped_excluded: 0, skipped_tracked: 0, ...over,
});

const rows = {
  // Deleted here, still on the host: the 🗑 deletes the host copy.
  "gone-here.txt": entry({ localMtime: null }),
  "new-a.txt": entry({ state: "localnew", hostMtime: null }),
  "new-b.txt": entry({ state: "localnew", hostMtime: null }),
};

/** `sync_status` answering with the rows the store holds: nothing moved. */
const nothingMoved = () =>
  Promise.resolve(Object.entries(useSyncStore.getState().byProject.p).map(([rel_path, e]) => ({
    rel_path, is_dir: e.isDir, selected: e.selected, state: e.state, auto_sync: e.auto, excluded: e.excluded,
    host_mtime: e.hostMtime, local_mtime: e.localMtime, host_diverged: e.hostDiverged,
    local_diverged: e.localDiverged, host_checked: e.hostChecked,
  })));

/** What each command answers; everything else is an empty list. */
let answers: Record<string, () => Promise<unknown>>;

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  clearFileViewSnapshots();
  answers = {};
  mockInvoke.mockImplementation((cmd: string) => {
    if (answers[cmd]) return answers[cmd]();
    // The refresh after a transfer: keep the rows the test set.
    if (cmd === "sync_status") return Promise.reject(new Error("not read here"));
    return Promise.resolve([]);
  });
  useProjectsStore.setState({ projects: [project] as never, activeId: "p", loaded: true });
  useTabsStore.setState({ scope: "p", tabsByScope: {} });
  useSyncConfirmStore.setState({ pending: null });
  useRemoteStatusStore.setState({ byProject: { p: { ssh: "connected", vpn: "off" } } });
  useSyncStore.setState({ byProject: { p: rows } });
});

const orangeView = (of: typeof project) => (
  <ProjectFilesView scope={of.id} projectId={of.id} project={of as never} projectDir={`/${of.id}`}
    folder="" onFolderChange={() => {}} source="local" setSource={() => {}}
    active mountTree={false} containerClassName="test-view" view="orange" />
);

async function mountOrange() {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(orangeView(project));
  });
  return view;
}

/** Click a control and answer its confirmation with yes. */
async function clickAndConfirm(button: HTMLElement) {
  await userEvent.click(button);
  await waitFor(() => expect(useSyncConfirmStore.getState().pending).not.toBeNull());
  await act(async () => useSyncConfirmStore.getState().proceed());
}

const row = (name: string) => within(screen.getByText(name).closest(".sp-row") as HTMLElement);

describe("Diverged view, a row's deletion", () => {
  beforeEach(() => { answers.sync_status = nothingMoved; });

  it("says why the backend refused it", async () => {
    answers.sync_apply_delete = () => Promise.reject("the host copy changed");
    await mountOrange();
    await clickAndConfirm(row("gone-here.txt").getByRole("button", { name: "Delete the remote copy too" }));
    expect((await screen.findByRole("alert")).textContent).toContain("the host copy changed");
  });

  it("clears an older failure once a later deletion goes through", async () => {
    answers.sync_apply_delete = () => Promise.reject("the host copy changed");
    await mountOrange();
    await clickAndConfirm(row("gone-here.txt").getByRole("button", { name: "Delete the remote copy too" }));
    await screen.findByRole("alert");
    answers.sync_apply_delete = () => Promise.resolve();
    await clickAndConfirm(row("gone-here.txt").getByRole("button", { name: "Delete the remote copy too" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});

describe("Diverged view, forgetting a file deleted on both sides", () => {
  beforeEach(() => {
    useSyncStore.setState({ byProject: { p: { "gone.txt": entry({ hostMtime: null, localMtime: null }) } } });
  });
  const forget = () => userEvent.click(row("gone.txt").getByRole("button", { name: "Forget" }));

  it("says why the backend refused it", async () => {
    answers.sync_mark_selected = () => Promise.reject("could not save the sync record");
    await mountOrange();
    await forget();
    expect((await screen.findByRole("alert")).textContent).toContain("could not save the sync record");
  });

  it("clears an older failure once a later one goes through", async () => {
    answers.sync_mark_selected = () => Promise.reject("could not save the sync record");
    await mountOrange();
    await forget();
    await screen.findByRole("alert");
    answers.sync_mark_selected = () => Promise.resolve();
    await forget();
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});

describe("Diverged view, uploading new local files", () => {
  const upload = (name: string) => row(name).getByRole("button", { name: "Upload new file" });

  it("says why a file did not upload", async () => {
    answers.sync_push = () => Promise.resolve(pushed({ failed_total: 1, failed: ["new-a.txt"], first_error: "the host refused new-a" }));
    await mountOrange();
    await clickAndConfirm(upload("new-a.txt"));
    expect((await screen.findByRole("alert")).textContent).toContain("the host refused new-a");
    expect(mockInvoke).toHaveBeenCalledWith("sync_push", { projectId: "p", relPath: "new-a.txt", force: false });
  });

  it("says that the push itself failed", async () => {
    answers.sync_push = () => Promise.reject("not connected");
    await mountOrange();
    await clickAndConfirm(upload("new-a.txt"));
    expect((await screen.findByRole("alert")).textContent).toContain("not connected");
  });

  it("says when a copy that appeared on the host blocked the upload", async () => {
    answers.sync_push = () => Promise.resolve(pushed({ conflicts: ["new-a.txt"] }));
    await mountOrange();
    await clickAndConfirm(upload("new-a.txt"));
    expect((await screen.findByRole("alert")).textContent).toContain("1 skipped (changed on the host)");
  });

  it("counts the files that did not go in a partly failed upload of all", async () => {
    answers.sync_push = () => Promise.resolve(pushed({ pushed: 1, failed_total: 1, failed: ["new-b.txt"], first_error: "the host refused new-b" }));
    await mountOrange();
    await clickAndConfirm(screen.getByRole("button", { name: "Upload all new local files" }));
    expect((await screen.findByRole("alert")).textContent).toContain("1 file(s) did not transfer: the host refused new-b");
  });

  it("says nothing when everything went", async () => {
    answers.sync_push = () => Promise.resolve(pushed({ pushed: 1 }));
    await mountOrange();
    await clickAndConfirm(upload("new-a.txt"));
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("sync_status", expect.anything()));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("Diverged view, bulk actions against a host that moved", () => {
  /** The host as it is now, not as the last status read saw it. `sync_push`
   *  answers like the backend: a named file the host gained or changed is a
   *  conflict unless the push forces, which overwrites it. */
  let moved: Set<string>;
  let overwritten: string[];
  let uploaded: string[];

  beforeEach(() => {
    moved = new Set();
    overwritten = [];
    uploaded = [];
    // A side that moves after the status read, which only the push itself sees.
    answers.sync_status = nothingMoved;
    answers.sync_push = () => {
      const { relPath, relPaths, force } = mockInvoke.mock.lastCall![1] as
        { relPath: string; relPaths?: string[]; force: boolean };
      const files = relPaths ?? [relPath];
      const conflicts = force ? [] : files.filter((f) => moved.has(f));
      const sent = files.filter((f) => !conflicts.includes(f));
      uploaded.push(...sent);
      overwritten.push(...sent.filter((f) => moved.has(f)));
      return Promise.resolve(pushed({ pushed: sent.length, conflicts }));
    };
  });

  const calls = (cmd: string) => mockInvoke.mock.calls.filter(([c]) => c === cmd).map(([, args]) => args);

  it("uploads the new files and leaves alone the one that appeared on the host", async () => {
    moved.add("new-b.txt");
    await mountOrange();
    await clickAndConfirm(screen.getByRole("button", { name: "Upload all new local files" }));
    expect((await screen.findByRole("alert")).textContent).toBe("1 skipped (changed on the host)");
    expect(overwritten).toEqual([]);
    expect(uploaded).toEqual(["new-a.txt"]);
    expect(calls("sync_push")).toEqual([
      { projectId: "p", relPath: "", force: false, relPaths: ["new-a.txt", "new-b.txt"] },
    ]);
  });

  it("asks about the upload of all with the force it then runs with", async () => {
    await mountOrange();
    await clickAndConfirm(screen.getByRole("button", { name: "Upload all new local files" }));
    await waitFor(() => expect(calls("sync_push")).toHaveLength(1));
    expect(calls("sync_transfer_preview")).toEqual([
      expect.objectContaining({ direction: "push", force: false, relPaths: ["new-a.txt", "new-b.txt"] }),
    ]);
    expect(calls("sync_push")[0]).toMatchObject({ force: false });
    expect(uploaded).toEqual(["new-a.txt", "new-b.txt"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("names a failure and a skip of the same upload apart", async () => {
    answers.sync_push = () => Promise.resolve(pushed({ conflicts: ["new-b.txt"], failed_total: 1, failed: ["new-a.txt"], first_error: "the host refused new-a" }));
    await mountOrange();
    await clickAndConfirm(screen.getByRole("button", { name: "Upload all new local files" }));
    expect((await screen.findByRole("alert")).textContent)
      .toBe("1 file(s) did not transfer: the host refused new-a · 1 skipped (changed on the host)");
  });

  it("keeping local for all still overwrites the host, as its confirmation said", async () => {
    useSyncStore.setState({ byProject: { p: { "edited.txt": entry({ localDiverged: true }) } } });
    moved.add("edited.txt");
    await mountOrange();
    await clickAndConfirm(screen.getByRole("button", { name: "Keep the local copy for all" }));
    await waitFor(() => expect(overwritten).toEqual(["edited.txt"]));
    expect(calls("sync_transfer_preview")).toEqual([expect.objectContaining({ force: true, relPaths: ["edited.txt"] })]);
    expect(calls("sync_push")).toEqual([{ projectId: "p", relPath: "", force: true, relPaths: ["edited.txt"] }]);
  });

  it("taking the newer copy for all still overwrites the older one on the host", async () => {
    useSyncStore.setState({ byProject: { p: { "edited.txt": entry({ localDiverged: true }) } } });
    moved.add("edited.txt");
    await mountOrange();
    await clickAndConfirm(screen.getByRole("button", { name: "Take the newer copy for all" }));
    await waitFor(() => expect(overwritten).toEqual(["edited.txt"]));
    expect(calls("sync_transfer_preview")).toEqual([expect.objectContaining({ force: true, relPaths: ["edited.txt"] })]);
    expect(calls("sync_push")).toEqual([{ projectId: "p", relPath: "", force: true, relPaths: ["edited.txt"] }]);
  });
});

describe("Diverged view, deleting for all files deleted on one side", () => {
  const deleteAll = () => screen.getByRole("button", { name: "Delete for all files deleted on one side" });
  const deleted = () => mockInvoke.mock.calls.filter(([c]) => c === "sync_apply_delete").map(([, args]) => args);
  const goneHere = { "here-1.txt": entry({ localMtime: null }), "here-2.txt": entry({ localMtime: null }) };
  const goneThere = { "there-1.txt": entry({ hostMtime: null }) };

  beforeEach(() => {
    useSyncStore.setState({ byProject: { p: { ...goneHere, ...goneThere } } });
    answers.sync_apply_delete = () => Promise.resolve();
    answers.sync_status = nothingMoved;
  });

  it("asks once for both sides, before anything is deleted, then deletes both", async () => {
    const asked: unknown[] = [];
    const stop = useSyncConfirmStore.subscribe((s, before) => {
      if (s.pending && !before.pending) asked.push(s.pending);
    });
    await mountOrange();
    await userEvent.click(deleteAll());
    await waitFor(() => expect(useSyncConfirmStore.getState().pending).not.toBeNull());
    expect(useSyncConfirmStore.getState().pending).toMatchObject({
      projectId: "p", deletes: { host: ["here-1.txt", "here-2.txt"], local: ["there-1.txt"] },
    });
    expect(deleted()).toEqual([]);
    await act(async () => useSyncConfirmStore.getState().proceed());
    await waitFor(() => expect(deleted()).toEqual([
      { projectId: "p", relPath: "here-1.txt", side: "host" },
      { projectId: "p", relPath: "here-2.txt", side: "host" },
      { projectId: "p", relPath: "there-1.txt", side: "local" },
    ]));
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("sync_status", expect.anything()));
    expect(asked).toHaveLength(1);
    expect(useSyncConfirmStore.getState().pending).toBeNull();
    stop();
  });

  it("deletes nothing on either side when declined", async () => {
    await mountOrange();
    await userEvent.click(deleteAll());
    await waitFor(() => expect(useSyncConfirmStore.getState().pending).not.toBeNull());
    await act(async () => useSyncConfirmStore.getState().cancel());
    expect(useSyncConfirmStore.getState().pending).toBeNull();
    expect(deleted()).toEqual([]);
  });

  it("still deletes the second side when the first failed, and reports both together", async () => {
    answers.sync_apply_delete = () => {
      const { relPath } = mockInvoke.mock.lastCall![1] as { relPath: string };
      return relPath === "here-2.txt" ? Promise.resolve() : Promise.reject(`refused ${relPath}`);
    };
    await mountOrange();
    await clickAndConfirm(deleteAll());
    expect((await screen.findByRole("alert")).textContent).toBe("2 file(s) did not transfer: refused here-1.txt");
    expect(deleted()).toHaveLength(3);
  });

  it("asks about one side as before when only that side has files", async () => {
    useSyncStore.setState({ byProject: { p: goneThere } });
    await mountOrange();
    await userEvent.click(deleteAll());
    await waitFor(() => expect(useSyncConfirmStore.getState().pending).toMatchObject({ deleteSide: "local", relPaths: ["there-1.txt"] }));
  });

  it("finishes in its own project and says nothing over the one shown meanwhile", async () => {
    let refuse!: (why: string) => void;
    answers.sync_apply_delete = () => new Promise((_, reject) => { refuse = reject; });
    const other = { ...project, id: "q", name: "Other", local_file: "/q/project.json" };
    useProjectsStore.setState({ projects: [project, other] as never });
    const view = await mountOrange();
    await clickAndConfirm(deleteAll());
    await waitFor(() => expect(deleted()).toHaveLength(1));
    // The same panel now shows another project (a docked file view is not remounted).
    await act(async () => view.rerender(orangeView(other)));
    for (let n = 1; n <= 3; n++) {
      await waitFor(() => expect(deleted()).toHaveLength(n));
      await act(async () => refuse("the host went away"));
    }
    expect(deleted().map((args) => (args as { projectId: string }).projectId)).toEqual(["p", "p", "p"]);
    expect(useSyncConfirmStore.getState().pending).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => view.rerender(orangeView(project)));
    expect(screen.getByRole("alert").textContent).toContain("3 file(s) did not transfer");
  });
});
