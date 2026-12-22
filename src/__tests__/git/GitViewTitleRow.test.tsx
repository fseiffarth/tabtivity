/**
 * The Git view of the side panel (docs/side_panel_redesign_plan.md, C1-C4):
 * its one toolbar row starts with the view title and the next-step dot, holds
 * the branch chip, the ↑n ↓n counts and Refresh; the clean states are said once
 * above the history; commits the upstream lacks wear a hollow "not pushed" dot
 * and the word in their sub line; the footer has one solid primary and no lamp.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { ProjectFilesView } from "../../components/files/ProjectFilesView";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore } from "../../stores/tabs";
import { clearFileViewSnapshots } from "../../lib/projects/fileViewSnapshots";

const project = { id: "p", name: "Project", status: "active", position: 10, local_file: "/p/project.json" };

const COMMITS = [
  { hash: "ccc", short: "ccc3333", subject: "feat: third", author: "me", date: "1h ago", refs: "HEAD -> main", is_head: true, parents: ["bbb"] },
  { hash: "bbb", short: "bbb2222", subject: "fix: second", author: "me", date: "2h ago", refs: "", is_head: false, parents: ["aaa"] },
  { hash: "aaa", short: "aaa1111", subject: "chore: first", author: "me", date: "3d ago", refs: "origin/main", is_head: false, parents: [] },
];

interface Setup { staged?: number; unstaged?: number; ahead?: number; behind?: number; upstream?: string | null }

function setup({ staged = 0, unstaged = 0, ahead = 0, behind = 0, upstream = "origin/main" }: Setup = {}) {
  mockInvoke.mockImplementation((cmd: string) => {
    if (cmd === "git_status") {
      return Promise.resolve({
        staged, unstaged, untracked: 0, has_remote: true, is_repo: true,
        branch_exchange: {
          state: "branch", branch: "main", head: "ccc", checkout: "/p", upstream, ahead, behind,
          destinations: ahead > 0 ? [{ remote: "origin", branch: "main", action: "push", ahead, behind, tracking: null }] : [],
        },
      });
    }
    if (cmd === "git_log") return Promise.resolve(COMMITS);
    if (cmd === "git_branches") {
      return Promise.resolve([{ name: "main", is_current: true, is_remote: false, upstream: upstream ?? "", ahead, behind }]);
    }
    if (cmd === "git_unpushed_commits") return Promise.resolve(ahead > 0 ? ["ccc feat: third"] : []);
    return Promise.resolve([]);
  });
}

async function mountGit() {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <ProjectFilesView scope="p" projectId="p" project={project} projectDir="/p"
        folder="" onFolderChange={() => {}} source="local" setSource={() => {}}
        active mountTree={false} containerClassName="test-view" view="git" />,
    );
  });
  await screen.findByText("feat: third");
  // The status lands on its own read: the footer is its sign.
  await waitFor(() => expect(mockInvoke.mock.calls.some(([cmd]) => cmd === "git_status")).toBe(true));
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  return view.container;
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  clearFileViewSnapshots();
  useProjectsStore.setState({ projects: [project], activeId: "p", loaded: true });
  useTabsStore.setState({ scope: "p", tabsByScope: {} });
});

describe("Git title row", () => {
  it("starts with the view title and its next-step dot, then the branch chip, ↑n ↓n and Refresh", async () => {
    setup({ unstaged: 2, ahead: 1, behind: 3 });
    const c = await mountGit();
    const row = c.querySelector(".git-history-toolbar")!;
    const title = row.querySelector("h2.sp-view-title")!;
    expect(title.getAttribute("data-view")).toBe("git");
    expect(title.textContent).toBe("Git");
    expect((title.querySelector(".sp-view-title-flag") as HTMLElement).style.backgroundColor).toBe("var(--warning)");
    expect(row.querySelector(".git-history-branch")!.textContent).toContain("main");
    const counts = [...row.querySelectorAll(".git-history-count")].map((n) => n.textContent);
    expect(counts).toEqual(["1", "3"]);
    expect(row.querySelector(".git-history-upstream")!.getAttribute("title")).toContain("origin/main");
    expect(row.querySelector('button[aria-label="Refresh"]')).not.toBeNull();
    expect(c.querySelectorAll(".sp-toolbar")).toHaveLength(1);
  });
});

describe("Git clean states", () => {
  it("says what is not on the upstream yet when nothing is left to commit", async () => {
    setup({ ahead: 2 });
    const c = await mountGit();
    expect(c.querySelector(".git-clean-note")!.textContent).toBe("Nothing to commit. 2 commits not on origin/main yet.");
  });

  it("says it is in step with the upstream", async () => {
    setup({});
    const c = await mountGit();
    expect(c.querySelector(".git-clean-note")!.textContent).toBe("Nothing to commit, in step with origin/main.");
  });

  it("says nothing while there are changes, and nothing without an upstream to compare with", async () => {
    setup({ unstaged: 1 });
    expect((await mountGit()).querySelector(".git-clean-note")).toBeNull();
    cleanup();
    setup({ upstream: null });
    expect((await mountGit()).querySelector(".git-clean-note")).toBeNull();
  });
});

describe("Git history timeline", () => {
  it("marks the commits the upstream lacks with a hollow dot and the words 'not pushed'", async () => {
    setup({ ahead: 2 });
    const c = await mountGit();
    const row = (subject: string) => screen.getByText(subject).closest(".git-commit-row") as HTMLElement;
    expect(row("feat: third").className).toContain("unpushed");
    expect(row("feat: third").querySelector(".git-commit-unpushed")!.textContent).toBe("not pushed");
    expect(row("fix: second").querySelector(".git-commit-unpushed")).not.toBeNull();
    expect(row("chore: first").className).not.toContain("unpushed");
    expect(row("chore: first").querySelector(".git-commit-unpushed")).toBeNull();
    // the hollow dot: filled with the panel, ringed in --success
    const dot = [...row("feat: third").querySelectorAll("svg circle")].pop()!;
    expect(dot.getAttribute("stroke")).toBe("var(--success)");
    expect(c.querySelectorAll(".git-commit-unpushed")).toHaveLength(2);
  });

  it("marks nothing when the branch is in step", async () => {
    setup({});
    const c = await mountGit();
    expect(c.querySelector(".git-commit-unpushed")).toBeNull();
  });
});

describe("Git footer", () => {
  it("has one solid primary and no state lamp", async () => {
    setup({ staged: 1, unstaged: 1, ahead: 1 });
    const c = await mountGit();
    const foot = c.querySelector(".git-action-bar")!;
    expect(foot.querySelector(".git-step-dot")).toBeNull();
    expect(foot.querySelectorAll("button.primary")).toHaveLength(1);
    expect(screen.getByTestId("commit-bar").className).toContain("primary");
    expect(screen.getByTestId("add-bar").className).toContain("btn-quiet");
  });
});
