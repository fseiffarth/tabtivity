/**
 * The Diverged view says when an action on a file did not go: a refused
 * deletion lands in the view's error line, as a failed take-a-side does.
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
import { useSyncStore, type SyncEntryStatus } from "../../stores/remote/sync";
import { clearFileViewSnapshots } from "../../lib/projects/fileViewSnapshots";

const project = {
  id: "p", name: "Project", status: "active", position: 10, local_file: "/p/project.json",
  remote: { host: "gpu.example", remote_path: "/home/me/proj" },
};

const entry = (over: Partial<SyncEntryStatus>): SyncEntryStatus => ({
  state: "amber", selected: true, isDir: false, auto: false, excluded: false,
  hostMtime: 200, localMtime: 100, hostDiverged: false, localDiverged: false, hostChecked: true, ...over,
});

const rows = {
  // Deleted here, still on the host: the 🗑 deletes the host copy.
  "gone-here.txt": entry({ localMtime: null }),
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
