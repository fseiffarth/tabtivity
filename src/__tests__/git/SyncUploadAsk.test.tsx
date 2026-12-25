/**
 * What the upload confirmation says about files the host blocks, by who asks:
 * the file tree goes on to ask about each, the diverged view and the whole-mirror
 * push skip and report them. A file that is left alone is never also counted as
 * one that will be replaced.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { SyncConfirmDialog } from "../../components/common/SyncConfirmDialog";
import { ProjectFilesView } from "../../components/files/ProjectFilesView";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore } from "../../stores/tabs";
import { useRemoteStatusStore } from "../../stores/remote/remoteStatus";
import { useSyncConfirmStore } from "../../stores/remote/syncConfirm";
import { resetSyncStatusPasses, useSyncStore } from "../../stores/remote/sync";
import { clearFileViewSnapshots } from "../../lib/projects/fileViewSnapshots";

const project = {
  id: "p", name: "Project", status: "active", position: 10, local_file: "/p/project.json",
  remote: { host: "gpu.example.org", remote_path: "/home/me/proj" },
};
const newRow = (rel_path: string) => ({
  rel_path, is_dir: false, selected: false, state: "localnew", auto_sync: false, excluded: false,
  host_mtime: null, local_mtime: 100, host_diverged: false, local_diverged: true, host_checked: false,
});

let preview: Record<string, unknown>;

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  clearFileViewSnapshots();
  resetSyncStatusPasses();
  preview = { files: 2, bytes: 10, overwrites: 0, destructive: [], destructiveTotal: 0, conflicts: 0, tracked: 0, exact: true };
  mockInvoke.mockImplementation((cmd: string) => {
    if (cmd === "sync_transfer_preview") return Promise.resolve(preview);
    if (cmd === "sync_status") return Promise.resolve([newRow("a.txt"), newRow("b.txt")]);
    if (cmd === "git_status") return Promise.resolve({ staged: 0, unstaged: 0, untracked: 0, has_remote: false, is_repo: false });
    if (cmd === "git_file_statuses" || cmd === "load_project") return Promise.resolve({});
    return Promise.resolve([]);
  });
  useProjectsStore.setState({ projects: [project] as never, activeId: "p", loaded: true });
  useTabsStore.setState({ scope: "p", tabsByScope: {} });
  useSyncConfirmStore.setState({ pending: null });
  useRemoteStatusStore.setState({ byProject: { p: { ssh: "connected", vpn: "off" } } });
});

async function open(view: "orange" | "files", button: string) {
  await useSyncStore.getState().refreshStatus("p");
  await act(async () => {
    render(
      <>
        <SyncConfirmDialog />
        <ProjectFilesView scope="p" projectId="p" project={project as never} projectDir="/p"
          folder="" onFolderChange={() => {}} source="local" setSource={() => {}}
          active mountTree={view === "files"} containerClassName="test-view" view={view} />
      </>,
    );
  });
  await userEvent.click(await screen.findByRole("button", { name: button }));
  await screen.findByText(/^\d+ file\(s\), /);
  return screen.getByRole("dialog").textContent ?? "";
}

const UPLOAD_ALL = "Upload all new local files";
const TREE = "Push mirror — this folder and everything in it — to the host";
const SYNC_ALL = "Sync all";

describe("the upload confirmation", () => {
  it("speaks of no file left alone when none is blocked", async () => {
    const text = await open("orange", UPLOAD_ALL);
    expect(text).toContain("will be copied to the host. Nothing on the host is replaced.");
    expect(text).not.toContain("left alone");
  });

  it("says from the diverged view that a blocked file is left alone, not replaced, and promises no question", async () => {
    preview = { ...preview, overwrites: 1, conflicts: 1 };
    const text = await open("orange", UPLOAD_ALL);
    expect(text).toContain("1 file(s) changed on the host will be left alone.");
    expect(text).not.toContain("asked");
    expect(text).not.toContain("will be replaced");
    expect(text).not.toContain("written over");
    expect(screen.getByRole("button", { name: "Copy to host" })).toBeTruthy();
  });

  it("says from the file tree that it will ask about each blocked file, and counts only the others as replaced", async () => {
    preview = { ...preview, files: 3, overwrites: 3, conflicts: 1 };
    const text = await open("files", TREE);
    expect(text).toContain("2 of them already exist on the host and will be replaced.");
    expect(text).toContain("1 file(s) changed on the host will be left alone — you'll be asked about each one.");
  });

  it("promises no question from the whole-mirror push, which skips and reports", async () => {
    preview = { ...preview, files: 3, overwrites: 3, conflicts: 1 };
    const text = await open("files", SYNC_ALL);
    expect(text).toContain("2 of them already exist on the host and will be replaced.");
    expect(text).toContain("1 file(s) changed on the host will be left alone.");
    expect(text).not.toContain("asked");
  });
});
