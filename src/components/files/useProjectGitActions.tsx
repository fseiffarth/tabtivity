import { invoke } from "@tauri-apps/api/core";
import { invokeTrusted } from "../../lib/execTrust";
import { gitWorktreeArgs } from "../../lib/gitWorktree";
import { GIT_STATE_COLOR, dotFlagColor } from "../../lib/theme/gitColors";
import { useGitDirtyStore } from "../../stores/gitDirty";
import type { FilesPanelView, GitReleasePreview, ProjectEntry, ProjectBox } from "../../types";
import type { GitBranchDestination } from "../../lib/projects/fileViewSnapshots";
import { UntestedTag } from "../common/UntestedTag";
import type { useDialogs } from "../common/PromptDialogs";
import type { useT } from "../../lib/i18n";
import type { useProjectGitBar } from "./useProjectGitBar";

/** What the Git section offers next and does: add, commit, push (and a push's
 *  recovery), a branch, a release. Each acts on the repository and worktree of
 *  the render it was clicked in, and reports only while that is still shown. */
export function useProjectGitActions(git: ReturnType<typeof useProjectGitBar>, { t, projectId, project, view, activeBox, promptText, confirmAction, chooseOption, showMessage }: {
  t: ReturnType<typeof useT>;
  projectId: string | null;
  project: ProjectEntry | null;
  view: FilesPanelView;
  activeBox: ProjectBox | null;
  promptText: ReturnType<typeof useDialogs>["promptText"];
  confirmAction: ReturnType<typeof useDialogs>["confirmAction"];
  chooseOption: ReturnType<typeof useDialogs>["chooseOption"];
  showMessage: ReturnType<typeof useDialogs>["showMessage"];
}) {
  const {
    gitStatus, unpushedCommits, setGitReceipt, setGitBusy, setPullRequest, gitRecovery, setGitRecovery,
    setGitError, commitRef, runRefreshGit, refreshGit, effectiveGitRoot, onNestedRepo, selectedGitWorktree,
    gitContextKey, gitContextKeyRef, commitMsg, setCommitMsg,
  } = git;

  const handleAdd = async () => {
    if (!effectiveGitRoot) return;
    setGitBusy(true);
    setGitError(null);
    try {
      await invoke("git_add_all", { projectDir: effectiveGitRoot, ...gitWorktreeArgs(selectedGitWorktree) });
      refreshGit(effectiveGitRoot);
    } catch (e) {
      if (gitContextKey === gitContextKeyRef.current) setGitError(String(e));
    } finally {
      setGitBusy(false);
    }
  };

  const handleCommitOpen = async () => {
    if (!effectiveGitRoot) return;
    setGitBusy(true);
    setGitError(null);
    try {
      const msg = await invoke<string>("git_generate_commit_message", { projectDir: effectiveGitRoot, ...gitWorktreeArgs(selectedGitWorktree) });
      setCommitMsg(msg);
      setTimeout(() => { if (gitContextKey === gitContextKeyRef.current) commitRef.current?.focus(); }, 50);
    } catch (e) {
      if (gitContextKey === gitContextKeyRef.current) setGitError(String(e));
    } finally {
      setGitBusy(false);
    }
  };

  const handleCommitConfirm = async () => {
    if (!effectiveGitRoot || commitMsg === null) return;
    setGitBusy(true);
    setGitError(null);
    try {
      const summary = await invokeTrusted<string>("git_commit", { projectDir: effectiveGitRoot, ...gitWorktreeArgs(selectedGitWorktree), message: commitMsg });
      setGitReceipt(summary || t("gitChangeTree.committed"));
      setCommitMsg(null);
      refreshGit(effectiveGitRoot);
    } catch (e) {
      if (gitContextKey === gitContextKeyRef.current) setGitError(String(e));
    } finally {
      setGitBusy(false);
    }
  };

  const exchange = gitStatus?.branch_exchange;
  const networkBranch = exchange?.state === "branch" ? exchange : null;
  const destinations = networkBranch?.destinations.filter((dest) =>
    dest.action !== "push" || dest.ahead > 0) ?? [];
  const networkAhead = networkBranch
    ? Math.max(networkBranch.ahead ?? 0, ...networkBranch.destinations.map((dest) => dest.ahead))
    : exchange ? 0 : unpushedCommits.length;
  const comparisonTracking = destinations.length === 1 && destinations[0].ahead > 0
    ? destinations[0].tracking ?? undefined
    : undefined;
  const canReviewOutgoing = exchange ? !!comparisonTracking : networkAhead > 0;
  const networkBehind = networkBranch ? networkBranch.behind ?? 0 : exchange ? 0 : gitStatus?.behind ?? 0;
  const canPublishRepo = exchange?.state === "no_remote" && project && projectId &&
    !onNestedRepo && !selectedGitWorktree;
  // The Git footer's actions, and the one of them that is the view's primary:
  // the next step a change has to take (commit what is staged, push what is
  // committed, add what is changed), then pull, then release.
  const gitCanAdd = !!gitStatus && gitStatus.unstaged + gitStatus.untracked > 0;
  const gitCanCommit = !!gitStatus && gitStatus.staged > 0;
  const gitCanPush = (!exchange && networkAhead > 0) || destinations.length > 0;
  const gitCanPull = networkBehind > 0;
  // Release: only once everything is pushed and nothing is incoming, on a
  // local project's own repo, and not when the tip already carries a tag.
  const gitCanRelease = !!gitStatus && !onNestedRepo && !project?.remote && gitStatus.has_remote && !gitStatus.head_tagged &&
    networkAhead === 0 && networkBehind === 0 && (!exchange || (!!networkBranch && destinations.length === 0 && !!networkBranch.upstream));
  const gitPrimary = gitCanCommit ? "commit" : gitCanPush ? "push" : gitCanAdd ? "add" : gitCanPull ? "pull" : gitCanRelease ? "release" : null;
  // One solid primary (the next step); the other actions are quiet.
  const gitBtn = (action: NonNullable<typeof gitPrimary>) => gitPrimary === action ? "settings-btn sm primary git-action-btn" : "btn-quiet git-action-btn";
  // "Nothing to commit …" above the history, only once the status is known
  // and names an upstream to compare with.
  const gitCleanNote = gitStatus?.is_repo && networkBranch?.upstream
    && gitStatus.unstaged + gitStatus.untracked + gitStatus.staged === 0
    ? networkAhead > 0
      ? t(networkAhead === 1 ? "projectFilesView.gitCleanAheadOne" : "projectFilesView.gitCleanAheadMany", { count: networkAhead, upstream: networkBranch.upstream })
      : networkBehind === 0
        ? t("projectFilesView.gitCleanInStep", { upstream: networkBranch.upstream })
        : null
    : null;
  // The inline change lists re-read whenever the status they summarise moves.
  const gitChangesKey = JSON.stringify([gitStatus, unpushedCommits]);
  const actionLabel = (dest: GitBranchDestination) => {
    const destination = `${dest.remote}/${dest.branch}`;
    if (dest.action === "publish") return t("projectFilesView.publishBranchTo", { destination });
    if (dest.action === "track") return t("projectFilesView.trackBranchTo", { destination });
    return t("projectFilesView.pushBranchTo", { count: dest.ahead, destination });
  };

  const handlePush = async () => {
    if (!effectiveGitRoot) return;
    const context = gitContextKey;
    const branch = networkBranch;
    let destination = destinations[0];
    setGitBusy(true);
    setGitError(null);
    try {
      if (destinations.length > 1) {
        const choice = await chooseOption({
          title: t("projectFilesView.choosePushTarget"),
          body: t("projectFilesView.choosePushTargetBody", { branch: branch?.branch ?? "" }),
          options: destinations.map((dest, index) => ({ id: String(index), label: actionLabel(dest) })),
          untested: "gitBranchExchange",
        });
        if (choice === null) return;
        destination = destinations[Number(choice)];
      }
      if (branch && !destination) return;
      if (branch && destination && destination.action !== "push" && destinations.length === 1) {
        const action = actionLabel(destination);
        const approved = await confirmAction({
          title: action,
          body: destination.action === "publish"
            ? t("projectFilesView.publishBranchBody", { branch: branch.branch, checkout: branch.checkout })
            : t("projectFilesView.trackBranchBody", { ahead: destination.ahead, behind: destination.behind }),
          confirmLabel: action,
        });
        if (!approved) return;
      }
      if (context !== gitContextKeyRef.current) return;
      const output = await invokeTrusted<string>("git_push", {
        projectDir: effectiveGitRoot,
        ...gitWorktreeArgs(selectedGitWorktree),
        projectId: onNestedRepo ? null : projectId ?? null,
        ...(branch && destination ? {
          branchAction: {
            kind: destination.action,
            branch: branch.branch,
            head: branch.head,
            checkout: branch.checkout,
            remote: destination.remote,
            remote_branch: destination.branch,
          },
        } : {}),
      });
      if (context !== gitContextKeyRef.current) return;
      if (destination) {
        const ref = `${destination.remote}/${destination.branch}`;
        setGitReceipt(t(destination.action === "track" ? "projectFilesView.trackedBranch" : "projectFilesView.pushedBranch", { destination: ref }));
      } else if (output) {
        setGitReceipt(output);
      }
      refreshGit(effectiveGitRoot);
    } catch (e) {
      if (context !== gitContextKeyRef.current) return;
      const error = String(e);
      if (/non-fast-forward|fetch first|stale info/i.test(error)) {
        setGitError(t("projectFilesView.pushRejected", { error }));
        setGitRecovery(destination?.remote ?? "");
      } else if (/timed out|timeout|connection.*(?:closed|reset)|broken pipe|unexpected disconnect|hung up|RPC failed|SSH session/i.test(error)) {
        setGitError(t("projectFilesView.pushUncertain", { error }));
        setGitRecovery(destination?.remote ?? "");
      } else {
        setGitError(error);
      }
    } finally {
      setGitBusy(false);
    }
  };

  const handlePushRecovery = async () => {
    if (!effectiveGitRoot || gitRecovery === null) return;
    const context = gitContextKey;
    setGitBusy(true);
    try {
      const destination = networkBranch?.destinations.find((dest) => dest.remote === gitRecovery);
      if (networkBranch && destination) {
        await invokeTrusted("git_push", {
          projectDir: effectiveGitRoot,
          ...gitWorktreeArgs(selectedGitWorktree),
          projectId: onNestedRepo ? null : projectId ?? null,
          branchAction: {
            kind: destination.action,
            branch: networkBranch.branch,
            head: networkBranch.head,
            checkout: networkBranch.checkout,
            remote: destination.remote,
            remote_branch: destination.branch,
            check_remote: true,
          },
        });
      } else {
        await invokeTrusted("git_fetch", {
          projectDir: effectiveGitRoot,
          ...gitWorktreeArgs(selectedGitWorktree),
          projectId: onNestedRepo ? null : projectId ?? null,
        });
      }
      if (context !== gitContextKeyRef.current) return;
      setGitRecovery(null);
      setGitError(null);
      await runRefreshGit(effectiveGitRoot);
      if (context === gitContextKeyRef.current && networkBranch?.upstream === `${destination?.remote}/${destination?.branch}`) {
        setPullRequest((n) => n + 1);
      }
    } catch (e) {
      if (context === gitContextKeyRef.current) setGitError(String(e));
    } finally {
      setGitBusy(false);
    }
  };

  const handleCreateBranch = async () => {
    if (!effectiveGitRoot) return;
    const context = gitContextKey;
    const branch = await promptText({
      title: t("projectFilesView.createBranch"),
      label: t("gitHistory.branchLabel"),
      validate: (value) => value.trim() ? null : t("projectFilesView.enterBranch"),
    }, async (value) => {
      if (context !== gitContextKeyRef.current) return;
      await invoke("git_checkout", {
        projectDir: effectiveGitRoot,
        ...gitWorktreeArgs(selectedGitWorktree),
        target: value.trim(),
        createBranch: true,
      });
    });
    if (branch !== null && context === gitContextKeyRef.current) refreshGit(effectiveGitRoot);
  };

  // Release: tag the branch's pushed tip and push only that tag
  // (`services::git_release`). The dialog opens on the backend's suggestion;
  // anything that blocks a release right now (push first, tag exists) is
  // said instead of offered.
  const handleRelease = async () => {
    if (!effectiveGitRoot || onNestedRepo) return;
    const context = gitContextKey;
    setGitBusy(true);
    setGitError(null);
    let preview: GitReleasePreview;
    try {
      preview = await invokeTrusted<GitReleasePreview>("git_release_preview", { projectDir: effectiveGitRoot, ...gitWorktreeArgs(selectedGitWorktree), projectId: projectId ?? null });
    } catch (e) {
      if (context === gitContextKeyRef.current) setGitError(String(e));
      setGitBusy(false);
      return;
    }
    setGitBusy(false);
    // The dialog tags the repository it was asked for: not over another one.
    if (context !== gitContextKeyRef.current) return;
    if (preview.problem && preview.category !== "tag_exists") {
      await showMessage({ title: t("projectFilesView.releaseBlockedTitle"), body: preview.problem, error: true });
      return;
    }
    let done = "";
    const tag = await promptText({
      title: <>{t("projectFilesView.releaseDialogTitle")} <UntestedTag id="gitRelease" /></>,
      body: [
        t("projectFilesView.releaseBody", {
          sha: preview.head?.slice(0, 7) ?? "",
          subject: preview.subject?.replace(/^\S+\s/, "") ?? "",
          branch: preview.branch ?? "",
          url: preview.url ?? "",
        }),
        preview.source ? t("projectFilesView.releaseSource", { file: preview.source }) : t("projectFilesView.releaseCounted"),
        preview.problem ?? "",
      ].filter(Boolean).join("\n\n"),
      label: t("projectFilesView.releaseLabel"),
      initial: preview.suggested,
      confirmLabel: t("projectFilesView.releaseConfirm"),
      validate: (value) => (/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(value.trim()) ? null : t("projectFilesView.releaseInvalid")),
    }, async (value) => {
      done = await invokeTrusted<string>("git_release_tag", { projectDir: effectiveGitRoot, ...gitWorktreeArgs(selectedGitWorktree), projectId: projectId ?? null, tag: value.trim() });
    });
    if (tag !== null && done) {
      refreshGit(effectiveGitRoot);
      await showMessage({ title: t("projectFilesView.releaseDoneTitle"), body: done });
    }
  };

  // Keep pending Git work visible from the Files view without keeping the
  // action controls in a separate header row. The colour matches the next
  // actionable step: add, then commit, then push.
  //
  // Outside the Git view the counts are only read on show, so the flag follows
  // the project's pill dot instead, which the `.git` watcher keeps current
  // (above); a nested repo, a remote project or no dot reading yet falls back
  // to the last counts.
  const dotLevel = useGitDirtyStore((s) => (projectId ? s.byId[projectId] : undefined));
  const dotFlag = view !== "git" && !onNestedRepo && !project?.remote && !activeBox ? dotFlagColor(dotLevel) : undefined;
  const gitPendingColor = dotFlag !== undefined
    ? dotFlag
    : !gitStatus?.is_repo
    ? null
    : gitStatus.unstaged + gitStatus.untracked > 0
      ? GIT_STATE_COLOR.modified
      : gitStatus.staged > 0
        ? GIT_STATE_COLOR.staged
        : networkAhead > 0 || destinations.some((dest) => dest.action === "publish")
          ? GIT_STATE_COLOR.unpushed
          : null;
  return {
    handleAdd, handleCommitOpen, handleCommitConfirm, exchange, networkBranch, destinations, networkAhead,
    comparisonTracking, canReviewOutgoing, networkBehind, canPublishRepo, gitCanAdd, gitCanCommit, gitCanPush,
    gitCanPull, gitCanRelease, gitBtn, gitCleanNote, gitChangesKey, actionLabel, handlePush, handlePushRecovery,
    handleCreateBranch, handleRelease, gitPendingColor,
  };
}
