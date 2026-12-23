/**
 * A release preview that answers after the user moved on to another repository
 * puts neither its error nor its dialog on the one now shown.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { ProjectFilesView } from "../../components/files/ProjectFilesView";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore } from "../../stores/tabs";
import { clearFileViewSnapshots } from "../../lib/projects/fileViewSnapshots";
import type { GitReleasePreview } from "../../types";

const project = { id: "p", name: "Project", status: "active", position: 10, local_file: "/p/project.json" };

let failPreview: (reason: string) => void;
let answerPreview: (preview: GitReleasePreview) => void;

const ready: GitReleasePreview = {
  suggested: "v1.2.4", problem: null, category: null, head: "cccccccc", subject: "ccc Ship it", branch: "main",
  url: "https://example.org/p.git", source: null,
};

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  clearFileViewSnapshots();
  useProjectsStore.setState({ projects: [project], activeId: "p", loaded: true });
  useTabsStore.setState({ scope: "p", tabsByScope: {} });
  mockInvoke.mockImplementation((cmd: string, args: Record<string, unknown> = {}) => {
    if (cmd === "git_repo_root") return Promise.resolve(args.relPath ? "/p/sub" : "/p");
    if (cmd === "git_status") {
      return Promise.resolve({
        staged: 0, unstaged: 0, untracked: 0, has_remote: true, is_repo: true,
        branch_exchange: {
          state: "branch", branch: "main", head: "ccc", checkout: args.projectDir, upstream: "origin/main",
          ahead: 0, behind: 0, destinations: [],
        },
      });
    }
    if (cmd === "git_release_preview") return new Promise((resolve, reject) => { answerPreview = resolve; failPreview = reject; });
    return Promise.resolve([]);
  });
});

/** The Git view on the project's own repository, a nested one one click away. */
async function mountAndRelease() {
  await act(async () => {
    render(
      <ProjectFilesView scope="p" projectId="p" project={project} projectDir="/p"
        folder="sub" onFolderChange={() => {}} source="local" setSource={() => {}}
        active mountTree={false} containerClassName="test-view" view="git" />,
    );
  });
  await userEvent.click(await screen.findByRole("button", { name: "Project" }));
  await userEvent.click(await screen.findByRole("button", { name: /^Release/ }));
  await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("git_release_preview", { projectDir: "/p", projectId: "p" }));
}

/** Show the nested repository while the preview of the project's own is out. */
async function moveToNestedRepo() {
  await userEvent.click(screen.getByRole("button", { name: "sub" }));
  await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("git_status", { projectDir: "/p/sub", branchExchange: true }));
}

/** The verb is over: the bar of the repository now shown is usable again. */
const barUsable = () =>
  waitFor(() => expect((screen.getByRole("button", { name: "Project" }) as HTMLButtonElement).disabled).toBe(false));

describe("a failed release preview", () => {
  it("is shown on the repository it was asked for", async () => {
    await mountAndRelease();
    await act(async () => failPreview("no token for origin"));
    expect(await screen.findByText(/no token for origin/)).toBeTruthy();
  });

  it("is not shown on another repository", async () => {
    await mountAndRelease();
    await moveToNestedRepo();
    await act(async () => failPreview("no token for origin"));
    await barUsable();
    expect(screen.queryByText(/no token for origin/)).toBeNull();
  });
});

describe("a release preview that succeeds", () => {
  it("opens the release dialog on the repository it was asked for", async () => {
    await mountAndRelease();
    await act(async () => answerPreview(ready));
    expect(await screen.findByDisplayValue("v1.2.4")).toBeTruthy();
  });

  it("opens no dialog over another repository", async () => {
    await mountAndRelease();
    await moveToNestedRepo();
    await act(async () => answerPreview(ready));
    await barUsable();
    expect(screen.queryByDisplayValue("v1.2.4")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not say over another repository why the release is blocked", async () => {
    await mountAndRelease();
    await moveToNestedRepo();
    await act(async () => answerPreview({ ...ready, problem: "push main first", category: "unpushed" }));
    await barUsable();
    expect(screen.queryByText(/push main first/)).toBeNull();
  });
});
