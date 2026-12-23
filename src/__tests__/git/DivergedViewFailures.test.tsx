/**
 * The Diverged view says when an action on a file did not go: a refused
 * deletion and a failed upload of a new local file land in the view's error
 * line, as the take-a-side buttons beside them do.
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

async function mountOrange() {
  await act(async () => {
    render(
      <ProjectFilesView scope="p" projectId="p" project={project as never} projectDir="/p"
        folder="" onFolderChange={() => {}} source="local" setSource={() => {}}
        active mountTree={false} containerClassName="test-view" view="orange" />,
    );
  });
}

/** Click a control and answer its confirmation with yes. */
async function clickAndConfirm(button: HTMLElement) {
  await userEvent.click(button);
  await waitFor(() => expect(useSyncConfirmStore.getState().pending).not.toBeNull());
  await act(async () => useSyncConfirmStore.getState().proceed());
}

const row = (name: string) => within(screen.getByText(name).closest(".sp-row") as HTMLElement);

describe("Diverged view, a row's deletion", () => {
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
