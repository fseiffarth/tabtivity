/**
 * The git lane's pull-request and comment cards, their summary lines, the
 * "Fix CI while I'm away" switch, the CI watch rows and the wake host
 * (`docs/git_lane_pr_plan.md` §7 and §11).
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitPushProposal, ProjectEntry } from "../../types";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
const listeners = new Map<string, Set<() => void>>();
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, handler: () => void) => {
    const set = listeners.get(name) ?? new Set();
    set.add(handler);
    listeners.set(name, set);
    return Promise.resolve(() => void set.delete(handler));
  }),
}));
const queuePromptForTab = vi.fn().mockResolvedValue({ pruned: 0, id: "q" });
vi.mock("../../stores/agents/agentPrompts", async (original) => ({
  ...(await original<typeof import("../../stores/agents/agentPrompts")>()),
  queuePromptForTab: (...args: unknown[]) => queuePromptForTab(...args),
}));

const { GitPushProposalCard, GitPushProposals } = await import("../../components/agents/GitPushMcp");
const { CiWatchWakeHost } = await import("../../components/layout/CiWatchWakeHost");
const { GitLaneMenuItems } = await import("../../components/projects/GitLaneMenuItems");
const { nextClockTime, nextEightAm, twelveHoursFrom } = await import("../../lib/ciAutopilot");
const { gitProposalLabel } = await import("../../lib/gitProposalLabel");
const { translate } = await import("../../lib/i18n");
const { useProjectsStore } = await import("../../stores/projects");
const { useLinkAsks, answerLinkAsk } = await import("../../lib/externalLinks");

const pr: GitPushProposal = {
  id: "pr-a", session: "s", tab: "p:t", project: "p", kind: "pull_request", tag: null, repo: "o/r", branch: "feature/x", remote: "origin",
  url: null, head: "abcdef0123456789", remote_sha: null, commits: ["abc1234 Fix the thing"], diffstat: "", files: ["M src/a.ts"], files_total: 1,
  note: "", needs_url_confirm: false, to_default: true, created_at: "2026-12-22T01:00:00Z", status: "pending", category: null, message: "",
  output: "", preflight_output: "", cleared: false, pr_number: null, pr_url: null, title: "Fix the thing", base: "main", draft: true,
  body: "# Not a heading\n<img src=x> @alice", mentions: ["@alice"], pr_author: null, from_fork: false,
  state: { branch: "feature/x", head: "abcdef0123456789", remote: "origin", upstream: null, url: null, remote_sha: null, ahead: 0, behind: 0 },
};
const comment: GitPushProposal = {
  ...pr, id: "c-a", kind: "pr_comment", pr_number: 7, title: "Their change", base: null, draft: false, to_default: false,
  commits: [], files: [], files_total: 0, mentions: [], body: "Looks good", pr_author: "bob", from_fork: true,
};
const project = { id: "p", name: "P", status: "current", position: 0, local_file: "/x/project.json" } as ProjectEntry;

beforeEach(() => {
  invoke.mockReset();
  queuePromptForTab.mockClear();
  listeners.clear();
  useProjectsStore.setState({ projects: [] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const changed = async () => {
  await act(async () => { for (const handler of listeners.get("git-push-mcp-changed") ?? []) handler(); });
};

describe("pull-request and comment cards", () => {
  it("shows the whole pull request as plain text and opens it through decide", async () => {
    invoke.mockResolvedValueOnce({ ...pr, status: "pushed" });
    const { container } = render(<GitPushProposalCard proposal={pr} />);
    expect(screen.getByText("Agent pull request · waiting for you")).toBeTruthy();
    expect(screen.getByText("Fix the thing")).toBeTruthy();
    expect(screen.getByText("feature/x → main")).toBeTruthy();
    expect(screen.getByText("abcdef0")).toBeTruthy();
    expect(screen.getByText("Draft")).toBeTruthy();
    expect(screen.getByText("This pull request targets the default branch.")).toBeTruthy();
    expect(screen.getByText("Posting this notifies or links: @alice")).toBeTruthy();
    expect(screen.getByText("Posted under your GitHub account:")).toBeTruthy();
    expect(container.querySelector("pre")?.textContent).toBe(pr.body);
    expect(container.querySelector("img, h1")).toBeNull();
    expect(screen.getByText("abc1234 Fix the thing")).toBeTruthy();
    expect(screen.getByText("M src/a.ts")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "View on GitHub" })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open PR" })); });
    expect(invoke).toHaveBeenCalledWith("git_push_mcp_decide", { id: "pr-a", approve: true });
  });

  it("names the author and the fork on a comment card", async () => {
    invoke.mockResolvedValueOnce({ ...comment, status: "pushed" });
    render(<GitPushProposalCard proposal={comment} />);
    expect(screen.getByText("Comment on #7")).toBeTruthy();
    expect(screen.getByText("by bob")).toBeTruthy();
    expect(screen.getByText("From a fork")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Post comment" })); });
    expect(invoke).toHaveBeenCalledWith("git_push_mcp_decide", { id: "c-a", approve: true });
  });

  it("View on GitHub asks with the address before opening", async () => {
    invoke.mockResolvedValue(undefined);
    const url = "https://github.com/o/r/pull/9";
    render(<GitPushProposalCard proposal={{ ...pr, status: "pushed", pr_url: url }} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "View on GitHub" })); });
    const [ask] = useLinkAsks.getState().asks;
    expect(ask.url).toBe(url);
    expect(invoke).not.toHaveBeenCalledWith("open_external_url", expect.anything());
    await act(async () => { answerLinkAsk(ask.id, true); });
    expect(invoke).toHaveBeenCalledWith("open_external_url", { url });
  });

  it("names a pull request and a comment on the summary lines", () => {
    const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) => translate("en", key, params);
    expect(gitProposalLabel(t, pr)).toBe("PR: Fix the thing");
    expect(gitProposalLabel(t, comment)).toBe("Comment on #7");
    expect(gitProposalLabel(t, { ...pr, kind: "push" })).toBe("feature/x");
  });
});

describe("Fix CI while I'm away", () => {
  it("expires at the next local 08:00 or after 12 h, never past 24 h", () => {
    expect(nextEightAm(new Date(2026, 5, 10, 7, 0))).toEqual(new Date(2026, 5, 10, 8, 0));
    expect(nextEightAm(new Date(2026, 5, 10, 22, 0))).toEqual(new Date(2026, 5, 11, 8, 0));
    const atEight = new Date(2026, 5, 10, 8, 0);
    expect(nextEightAm(atEight).getTime() - atEight.getTime()).toBeLessThanOrEqual(24 * 3_600_000 - 60_000);
    expect(twelveHoursFrom(atEight)).toEqual(new Date(2026, 5, 10, 20, 0));
    expect(nextClockTime(atEight, 17 * 60 + 30)).toEqual(new Date(2026, 5, 10, 17, 30));
    expect(nextClockTime(atEight, 5 * 60)).toEqual(new Date(2026, 5, 11, 5, 0));
  });

  it("turns on until a custom time, and stays off when that question is cancelled", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 10, 22, 10));
    useProjectsStore.setState({ projects: [project] });
    invoke.mockImplementation(async (cmd: string, args: { until?: string | null }) => {
      if (cmd === "git_autopilot_get") return { on: false, until: null };
      if (cmd === "git_autopilot_set") return { on: true, until: args.until };
      return [];
    });
    await act(async () => { render(<GitPushProposals projectId="p" />); });
    const askCustom = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Fix CI while I'm away…" }));
      await act(async () => { fireEvent.click(screen.getByRole("option", { name: "Custom time…" })); });
    };
    await askCustom();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel" })); });
    expect(invoke).not.toHaveBeenCalledWith("git_autopilot_set", expect.anything());

    await askCustom();
    const hour = screen.getByLabelText<HTMLInputElement>("On until (h)");
    const minute = screen.getByLabelText<HTMLInputElement>("On until (min)");
    expect([hour.value, minute.value]).toEqual(["12", "00"]);
    fireEvent.change(hour, { target: { value: "6" } });
    fireEvent.change(minute, { target: { value: "" } });
    await act(async () => { fireEvent.keyDown(minute, { key: "Enter" }); });
    expect(invoke).not.toHaveBeenCalledWith("git_autopilot_set", expect.anything());
    fireEvent.change(minute, { target: { value: "45" } });
    await act(async () => { fireEvent.keyDown(minute, { key: "Enter" }); });
    expect(invoke).toHaveBeenCalledWith("git_autopilot_set", { projectId: "p", until: new Date(2026, 5, 11, 6, 45).toISOString() });
    expect(screen.getByText(/CI autopilot on · until .*06:45/)).toBeTruthy();
  });

  it("turns on from the git bar, shows the chip with its expiry, and drops it when it runs out", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 10, 22, 0));
    useProjectsStore.setState({ projects: [project] });
    let state: { on: boolean; until: string | null } = { on: false, until: null };
    invoke.mockImplementation(async (cmd: string, args: { until?: string | null }) => {
      if (cmd === "git_autopilot_get") return state;
      if (cmd === "git_autopilot_set") return (state = { on: !!args.until, until: args.until ?? null });
      return [];
    });
    await act(async () => { render(<GitPushProposals projectId="p" />); });
    expect(screen.queryByText(/CI autopilot on/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Fix CI while I'm away…" }));
    await act(async () => { fireEvent.click(screen.getByRole("option", { name: "Until 08:00" })); });
    expect(invoke).toHaveBeenCalledWith("git_autopilot_set", { projectId: "p", until: new Date(2026, 5, 11, 8, 0).toISOString() });
    expect(screen.getByText(/CI autopilot on · until .*08:00/)).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(10 * 3_600_000); });
    expect(screen.queryByText(/CI autopilot on/)).toBeNull();
  });

  it("is turned off from the pill menu", async () => {
    const until = new Date(Date.now() + 3_600_000).toISOString();
    invoke.mockImplementation(async (cmd: string) => (cmd === "git_autopilot_get" ? { on: true, until } : { on: false, until: null }));
    const onClose = vi.fn();
    await act(async () => {
      render(<GitLaneMenuItems project={project} onClose={onClose} confirmAction={vi.fn()} chooseOption={vi.fn()} promptText={vi.fn()} showMessage={vi.fn()} />);
    });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /CI autopilot on until .* turn off/ })); });
    expect(onClose).toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("git_autopilot_set", { projectId: "p", until: null });
  });

  it("lists watched runs with Cancel and keeps the ended ones", async () => {
    useProjectsStore.setState({ projects: [project] });
    const watch = { id: "w1", tab: "t", project: "p", run: 42, sha: "abcdef0123", status: "watching", created_at: "2026-12-22T01:00:00Z", woke: false };
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "git_ci_watches") return [watch, { ...watch, id: "w2", run: 41, status: "finished", woke: true }];
      if (cmd === "git_ci_watch_cancel") return { ...watch, status: "dropped" };
      if (cmd === "git_autopilot_get") return { on: false, until: null };
      return [];
    });
    await act(async () => { render(<GitPushProposals projectId="p" />); });
    expect(screen.getByText("Watching CI run #42")).toBeTruthy();
    expect(screen.getByText("CI run #41 finished")).toBeTruthy();
    expect(screen.getByText("tab woken")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel" })); });
    expect(invoke).toHaveBeenCalledWith("git_ci_watch_cancel", { id: "w1" });
    expect(screen.getByText("Stopped watching CI run #42")).toBeTruthy();
  });

  it("queues exactly one notice for a claimed wake, unchanged and through the idle gate", async () => {
    const notice = "A CI run you are watching has finished.";
    const wakes = [{ notice, scheduleTargetIds: ["sched"], targets: [{ projectId: "p", scheduleTargetId: "sched" }] }];
    invoke.mockImplementation(async (cmd: string) =>
      cmd === "git_ci_watch_wake_claim" ? (wakes.shift() ?? { notice, scheduleTargetIds: [], targets: [] }) : null);
    await act(async () => { render(<CiWatchWakeHost />); });
    await changed();
    expect(invoke).toHaveBeenCalledWith("git_ci_watch_wake_claim", {});
    expect(queuePromptForTab.mock.calls).toEqual([["p", "sched", notice]]);
  });
});
