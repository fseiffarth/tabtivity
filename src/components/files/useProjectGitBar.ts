import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../../hooks/useTauriListener";
import { gitWorktreeArgs, type GitWorktreeSelection } from "../../lib/gitWorktree";
import { useGitDirtyStore, gitDirtyState, GIT_WATCH_COALESCE_MS } from "../../stores/gitDirty";
import { coalescedRun, type CoalescedRun } from "../../lib/coalescedRun";
import { usePoll } from "../../lib/usePoll";
import type { FilesPanelView, ProjectEntry } from "../../types";
import { readGitBarSnapshot, writeGitBarSnapshot, type GitStatus } from "../../lib/projects/fileViewSnapshots";
import { usePaneSleepHold } from "../../lib/sleepWhenHidden";

/** Git view re-read cadence: nothing watches the repo while that view shows. */
const GIT_VIEW_POLL_MS = 5_000;

/** Whether an `fs-change` payload (the watched folder, as `FileTree` asked
 *  for it) lies in `dir`. A payload that is not a string is not filtered. */
function fsChangeIsUnder(payload: unknown, dir: string): boolean {
  if (typeof payload !== "string") return true;
  if (payload === dir) return true;
  const base = dir.replace(/[/\\]+$/, "");
  return payload.startsWith(`${base}/`) || payload.startsWith(`${base}\\`);
}

/** The state behind the panel's Git section: which repository and worktree it
 *  acts on, the status and unpushed reading with the one way it is re-read,
 *  the commit drafts, and what the last git verb reported. */
export function useProjectGitBar({ projectId, project, projectDir, folder, view, active, remoteBlocked }: {
  projectId: string | null;
  project: ProjectEntry | null;
  projectDir: string;
  /** The browsed folder: a repository of its own re-roots the section. */
  folder: string;
  view: FilesPanelView;
  active: boolean;
  remoteBlocked: boolean;
}) {
  // Seeded from the last snapshot of this repo so a reveal (the whole view is
  // unmounted by the `panelsHidden` toggle) shows the action bar populated on
  // the first frame instead of an empty one that fills in a `git status` later.
  // Keyed by `projectDir`, which is what `effectiveGitRoot` is until nested-repo
  // detection says otherwise — and that detection refreshes the bar itself.
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(
    () => readGitBarSnapshot(projectDir)?.status ?? null,
  );
  const [unpushedCommits, setUnpushedCommits] = useState<string[]>(
    () => readGitBarSnapshot(projectDir)?.unpushed ?? [],
  );
  const [publishContext, setPublishContext] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [receipt, setReceipt] = useState<{ context: string; text: string } | null>(null);
  const [gitBusy, setGitBusy] = useState(false);
  // An open commit box (its message may be the user's own text) or a git verb
  // in flight keeps a sleepable Files (Project) pane awake: a sleeping pane is
  // unmounted, which would drop both (performance plan §5.3). No-op outside a
  // pane (the side panel).
  const [gitWorktree, setGitWorktree] = useState<{ root: string; selection: GitWorktreeSelection | null } | null>(null);
  // Bumped by the Pull button: GitHistory owns the pull preview it opens.
  const [pullRequest, setPullRequest] = useState(0);
  const [gitRecovery, setGitRecovery] = useState<string | null>(null);
  const [gitError, setGitError] = useState<string | null>(null);
  // Why the last `git status` read failed (no git, a refused or damaged repo):
  // the bar hides without a reading, and this says why in its place.
  const [gitReadError, setGitReadError] = useState<string | null>(null);
  // Nested-repo detection: when the browsed folder lives in a git repo distinct
  // from the project's own repo, `nestedRoot` holds that repo's root and the git
  // section re-roots at it. `preferProjectRepo` is the manual toggle override
  // back to the project repo.
  const [nestedRoot, setNestedRoot] = useState<string | null>(null);
  const [preferProjectRepo, setPreferProjectRepo] = useState(false);
  const commitRef = useRef<HTMLTextAreaElement>(null);
  const barScheduler = useRef<CoalescedRun | null>(null);

  const runRefreshGit = async (dir: string): Promise<void> => {
    const context = gitContextKey;
    const worktreeArgs = gitWorktreeArgs(selectedGitWorktree);
    let readError: string | null = null;
    const wantExchange = view === "git";
    const readUnpushed = () =>
      invoke<string[]>("git_unpushed_commits", { projectDir: dir, ...worktreeArgs }).catch(() => null);
    // Outside the Git view the status carries no branch exchange, so the
    // unpushed list is always needed: ask for both at once instead of one
    // after the other (every project switch waits on this pair for its bar).
    const unpushedEarly = wantExchange ? null : readUnpushed();
    const status = await invoke<GitStatus>("git_status", {
      projectDir: dir, ...worktreeArgs, branchExchange: wantExchange,
    }).catch((e: unknown) => {
      readError = String(e);
      return null;
    });
    const branch = status?.branch_exchange;
    // The previous binary still serves the bar while a backend rebuild is pending.
    const unpushed = branch ? null : await (unpushedEarly ?? readUnpushed());
    if (context !== gitContextKeyRef.current) return;
    setGitStatus(status);
    setGitReadError(readError);
    if (unpushed) setUnpushedCommits(unpushed);
    if (!selectedGitWorktree && (branch || unpushed)) {
      writeGitBarSnapshot(dir, { status, unpushed: unpushed ?? [] });
    }
    // Nested repositories and worktrees have their own counts.
    if (active && projectId && status && !onNestedRepo && !selectedGitWorktree) {
      const count = branch?.state === "branch"
        ? branch.ahead ?? Math.max(0, ...branch.destinations.map((dest) => dest.ahead))
        : unpushed?.length ?? 0;
      const level = gitDirtyState(status, count);
      if ((branch && branch.state !== "error") || unpushed || level !== "clean") {
        useGitDirtyStore.getState().set(projectId, level);
      }
    }
  };

  // Debounced entry point (Eff #9): bursts of git-affecting actions (add →
  // commit → push, or rapid fs changes) coalesce into a single refresh instead
  // of spawning a fresh trio of subprocesses per call.
  const refreshGit = (dir: string) => {
    if (dir === effectiveGitRoot && gitContextKey === gitContextKeyRef.current) barScheduler.current?.request();
  };

  // Detect a nested git repo: if the folder currently browsed in the file tree
  // lives inside a git repo distinct from the project's own repo, re-root the
  // git section at it (auto-switch). Local projects only — the backend returns
  // null for remote ones, so `nestedRoot` stays null and behavior is unchanged.
  useEffect(() => {
    // At the project's own root the browsed folder IS the project folder: both
    // lookups would return the same repo, so there is nothing nested to find.
    if (!projectDir || project?.remote || !folder) {
      setNestedRoot(null);
      return;
    }
    // A hidden view keeps what it knew and asks again when shown.
    if (!active) return;
    let cancelled = false;
    void Promise.all([
      invoke<string | null>("git_repo_root", { projectDir, relPath: "" }).catch(() => null),
      invoke<string | null>("git_repo_root", { projectDir, relPath: folder }).catch(() => null),
    ]).then(([projRoot, folderRoot]) => {
      if (cancelled) return;
      const norm = (p: string | null) => (p ? p.replace(/[/\\]+$/, "") : null);
      const pr = norm(projRoot);
      const fr = norm(folderRoot);
      setNestedRoot(fr && fr !== pr ? fr : null);
    });
    return () => {
      cancelled = true;
    };
  }, [projectDir, folder, project?.remote, active]);

  // Default to auto-switch: reset the manual override on a project switch or
  // whenever we leave the nested repo, so entering one always shows it first.
  useEffect(() => {
    setPreferProjectRepo(false);
  }, [projectId]);
  useEffect(() => {
    if (!nestedRoot) setPreferProjectRepo(false);
  }, [nestedRoot]);

  // The repo root the whole git section (status, commit, push, history) operates
  // on: the nested repo when detected and not overridden, else the project repo.
  const effectiveGitRoot = nestedRoot && !preferProjectRepo ? nestedRoot : projectDir;
  const onNestedRepo = !!nestedRoot && effectiveGitRoot !== projectDir;
  const selectedGitWorktree = view === "git" && gitWorktree?.root === effectiveGitRoot ? gitWorktree.selection : null;
  const gitContextKey = JSON.stringify([effectiveGitRoot, selectedGitWorktree?.site ?? "host", selectedGitWorktree?.path ?? ""]);
  const gitContextKeyRef = useRef(gitContextKey);
  gitContextKeyRef.current = gitContextKey;
  const currentBarRead = useRef(runRefreshGit);
  currentBarRead.current = runRefreshGit;
  useEffect(() => {
    if (!active || !effectiveGitRoot || remoteBlocked) return;
    const scheduler = coalescedRun(() => currentBarRead.current(effectiveGitRoot), 120);
    barScheduler.current = scheduler;
    return () => { scheduler.cancel(); barScheduler.current = null; };
  }, [active, effectiveGitRoot, gitContextKey, remoteBlocked]);
  const commitMsg = drafts[gitContextKey] ?? null;
  const setCommitMsg = (msg: string | null) => setDrafts((previous) => {
    const next = { ...previous };
    if (msg === null) delete next[gitContextKey];
    else next[gitContextKey] = msg;
    return next;
  });
  const setGitReceipt = (text: string) => setReceipt({ context: gitContextKey, text });
  usePaneSleepHold(commitMsg !== null || gitBusy);
  const onGitWorktreeChanged = useCallback((selection: GitWorktreeSelection | null) => {
    setGitWorktree({ root: effectiveGitRoot, selection });
  }, [effectiveGitRoot]);
  const previousGitContext = useRef(gitContextKey);
  useEffect(() => {
    if (previousGitContext.current === gitContextKey) return;
    previousGitContext.current = gitContextKey;
    setGitError(null);
    setGitReadError(null);
    setGitRecovery(null);
    setGitStatus(null);
    setUnpushedCommits([]);
  }, [gitContextKey]);
  return {
    gitStatus, setGitStatus, unpushedCommits, setUnpushedCommits, publishContext, setPublishContext, receipt,
    setGitReceipt, gitBusy, setGitBusy, pullRequest, setPullRequest, gitRecovery, setGitRecovery, gitError,
    setGitError, gitReadError, setGitReadError, nestedRoot, setPreferProjectRepo, commitRef, barScheduler,
    runRefreshGit, refreshGit, effectiveGitRoot, onNestedRepo, selectedGitWorktree, gitContextKey,
    gitContextKeyRef, commitMsg, setCommitMsg, onGitWorktreeChanged,
  };
}

/** When the bar is re-read: as the view is shown, on the tree's `fs-change`,
 *  and on the Git view's own poll. Apart from `useProjectGitBar` because the
 *  panel's other effects run between the two. */
export function useProjectGitFollow(git: ReturnType<typeof useProjectGitBar>, { projectId, project, projectDir, view, active, remoteBlocked }: {
  projectId: string | null;
  project: ProjectEntry | null;
  projectDir: string;
  view: FilesPanelView;
  active: boolean;
  remoteBlocked: boolean;
}) {
  const {
    effectiveGitRoot, gitContextKey, barScheduler, refreshGit, setGitStatus, setGitReadError, setUnpushedCommits,
  } = git;
  useEffect(() => {
    if (active && effectiveGitRoot && !remoteBlocked) {
      refreshGit(effectiveGitRoot);
    } else if (!effectiveGitRoot || remoteBlocked) {
      // No repo to describe, or a remote pool that can't be asked — those are
      // real "we don't know" states, so the bar clears. Merely going inactive is
      // not: the counts stay put so the next reveal has something to show, and
      // the branch above refreshes them the moment it comes back.
      setGitStatus(null);
      setGitReadError(null);
      setUnpushedCommits([]);
    }
  }, [active, effectiveGitRoot, remoteBlocked, gitContextKey]);

  // The counts are one `git status` reading; nothing above re-reads them when
  // the repo moves under the view (an agent's or a terminal's add/commit/
  // checkout), so a bar read mid-edit went on offering "Add 163" after the
  // tree was clean. Follow the file tree's `fs-change` (its watch covers the
  // repo's index/HEAD/refs, `fs_watch.rs`), and in the Git view — which mounts
  // no tree, and must not steal the backend's single watch slot from one shown
  // elsewhere — re-read on entry and on a slow poll while it is on screen.
  //
  // The full reading follows `fs-change` only while the Git view — the bar —
  // is on screen, at most once a second and never twice at once
  // (`coalescedRun`). Elsewhere the event refreshes the project's pill dot (one
  // spawn, shared with the switcher, `stores/gitDirty`), which is what the Git
  // button's flag then shows; the full counts are re-read on show and on
  // entering the Git view (a scope with no project keeps the coalesced full
  // reading). Only events for this project's own tree count.
  const gitViewFullRef = useRef<CoalescedRun | null>(null);
  useEffect(() => {
    if (!active || !effectiveGitRoot || remoteBlocked) return;
    const root = effectiveGitRoot;
    const local = !project?.remote;
    const inGitView = view === "git";
    const full = coalescedRun(() => barScheduler.current?.request(), GIT_WATCH_COALESCE_MS);
    const dotProject = projectId;
    const dot =
      !inGitView && dotProject && projectDir
        ? coalescedRun(() => useGitDirtyStore.getState().refresh(dotProject, projectDir), GIT_WATCH_COALESCE_MS)
        : null;
    const unlisten = local
      ? subscribeTauri(() => listen<string>("fs-change", (event) => {
          if (projectDir && !fsChangeIsUnder(event?.payload, projectDir)) return;
          // No project to hang a dot on (the root scope): the counts, coalesced.
          (inGitView || !dot ? full : dot).request();
        }))
      : null;
    if (inGitView) {
      refreshGit(root);
      // The backstop poll below asks this coalesced reading.
      if (local) gitViewFullRef.current = full;
    }
    return () => {
      unlisten?.();
      full.cancel();
      dot?.cancel();
      if (gitViewFullRef.current === full) gitViewFullRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, effectiveGitRoot, remoteBlocked, project?.remote, view, gitContextKey, projectId, projectDir]);

  // The Git view's backstop for what `fs-change` misses (a commit made outside,
  // `.git` internals): every GIT_VIEW_POLL_MS while the Git view of a local
  // project shows and the window is in front (`usePoll`), through the effect's
  // coalesced full reading.
  const requestGitView = useCallback(() => gitViewFullRef.current?.request(), []);
  usePoll(requestGitView, GIT_VIEW_POLL_MS, {
    enabled: active && view === "git" && !!effectiveGitRoot && !remoteBlocked && !project?.remote,
    immediate: false,
  });
}
