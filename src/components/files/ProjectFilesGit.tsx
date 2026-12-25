import { GitHistory } from "./GitHistory";
import { GitChangeGroup } from "./GitChangeTree";
import { GitPushProposals } from "../agents/GitPushMcp";
import { useProjectsStore } from "../../stores/projects";
import type { ProjectEntry, ProjectBox } from "../../types";
import { basename } from "../../lib/paths";
import { PublishWindow } from "../projects/PublishWindow";
import { UntestedTag } from "../common/UntestedTag";
import { useT } from "../../lib/i18n";
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, TagIcon, ArrowLeftIcon, PlusIcon } from "../common/icons/Icon";
import { ErrorNote } from "../common/ErrorNote";
import type { useProjectGitBar } from "./useProjectGitBar";
import type { useProjectGitActions } from "./useProjectGitActions";

/** The Git view: the nested-repo switch, the history with the changes behind
 *  each action, and the action bar at the panel's foot. */
export function GitView({ git, actions, projectId, project, projectDir, source, active, activeBox, hostPinned, remoteBlocked }: {
  git: ReturnType<typeof useProjectGitBar>;
  actions: ReturnType<typeof useProjectGitActions>;
  projectId: string | null;
  project: ProjectEntry | null;
  projectDir: string;
  source: "remote" | "local";
  active: boolean;
  activeBox: ProjectBox | null;
  hostPinned: boolean;
  remoteBlocked: boolean;
}) {
  const t = useT();
  const {
    gitStatus, publishContext, setPublishContext, receipt, gitBusy, setGitBusy, pullRequest, setPullRequest,
    gitRecovery, gitError, gitReadError, nestedRoot, setPreferProjectRepo, commitRef, refreshGit, effectiveGitRoot,
    onNestedRepo, selectedGitWorktree, gitContextKey, gitContextKeyRef, commitMsg, setCommitMsg,
    onGitWorktreeChanged,
  } = git;
  const {
    handleAdd, handleCommitOpen, handleCommitConfirm, exchange, networkBranch, destinations, networkAhead,
    comparisonTracking, canReviewOutgoing, networkBehind, canPublishRepo, gitCanAdd, gitCanCommit, gitCanPush,
    gitCanPull, gitCanRelease, gitBtn, gitCleanNote, gitChangesKey, actionLabel, handlePush, handlePushRecovery,
    handleCreateBranch, handleRelease, gitPendingColor,
  } = actions;
  return (
    <>
    <div className="side-panel-scroll" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, overflowY: "auto" }}>
      {nestedRoot && (
        <div className="nested-repo-toggle" role="group" aria-label={t("projectFilesView.gitRepositoryAriaLabel")}>
          <button
            type="button"
            className={`nested-repo-pill${!onNestedRepo ? " active" : ""}`}
            title={projectDir}
            onClick={() => setPreferProjectRepo(true)}
          >
            {project?.name || t("projectFilesView.projectFallback")}
          </button>
          <button
            type="button"
            className={`nested-repo-pill${onNestedRepo ? " active" : ""}`}
            title={nestedRoot}
            onClick={() => setPreferProjectRepo(false)}
          >
            {basename(nestedRoot) || nestedRoot}
          </button>
        </div>
      )}
      <GitHistory
        projectDir={effectiveGitRoot}
        projectId={onNestedRepo ? undefined : project?.remote ? projectId ?? undefined : undefined}
        remote={!onNestedRepo && !!project?.remote}
        hostPinned={hostPinned}
        site={source === "local" ? "mirror" : "host"}
        authProjectId={onNestedRepo ? undefined : projectId ?? undefined}
        onChanged={() => effectiveGitRoot && refreshGit(effectiveGitRoot)}
        onWorktreeChanged={onGitWorktreeChanged}
        actionsBusy={gitBusy || commitMsg !== null}
        selectionBusy={gitBusy}
        connected={active && !remoteBlocked}
        pullRequest={pullRequest}
        upstream={networkBranch && (networkBranch.ahead !== null || networkBranch.behind !== null)
          ? {
              destination: networkBranch.upstream ?? networkBranch.branch,
              ahead: networkBranch.ahead ?? 0,
              behind: networkBranch.behind ?? 0,
            }
          : undefined}
        titleFlag={gitPendingColor}
        cleanNote={gitCleanNote}
        // The files behind Add / Commit / Push, inline above the history
        // (they were popovers off the footer's carets until 2026-11-22).
        // Read only while the repo is reachable: a remote read over a dead
        // session would hang.
        changes={!activeBox && gitStatus?.is_repo && projectDir && active && !remoteBlocked && (
          <div className="git-change-groups">
            {gitCanAdd && (
              <GitChangeGroup key={gitContextKey + "unstaged"} contextKey={gitContextKey} title={t("gitChangeTree.groupUnstaged")}
                meta={String(gitStatus.unstaged + gitStatus.untracked)}
                projectDir={effectiveGitRoot} worktree={selectedGitWorktree} scope="unstaged" refreshKey={gitChangesKey}
                disabled={gitBusy || commitMsg !== null} onBusy={setGitBusy} onChanged={() => refreshGit(effectiveGitRoot)} />
            )}
            {gitCanCommit && (
              <GitChangeGroup key={gitContextKey + "staged"} contextKey={gitContextKey} title={t("gitChangeTree.groupStaged")}
                meta={String(gitStatus.staged)}
                projectDir={effectiveGitRoot} worktree={selectedGitWorktree} scope="staged" refreshKey={gitChangesKey}
                disabled={gitBusy || commitMsg !== null} onBusy={setGitBusy} onChanged={() => refreshGit(effectiveGitRoot)} />
            )}
            {gitCanPush && canReviewOutgoing && (
              <GitChangeGroup key={gitContextKey + "unpushed"} contextKey={gitContextKey}
                title={networkBranch?.upstream
                  ? t("gitChangeTree.groupOutgoingTo", { destination: networkBranch.upstream })
                  : t("gitChangeTree.groupOutgoing")}
                meta={networkAhead > 0 ? t(networkAhead === 1 ? "gitChangeTree.commitsOne" : "gitChangeTree.commitsMany", { count: networkAhead }) : undefined}
                projectDir={effectiveGitRoot} worktree={selectedGitWorktree} scope="unpushed" refreshKey={gitChangesKey}
                comparisonCheckout={networkBranch?.checkout} comparisonHead={networkBranch?.head} comparisonTracking={comparisonTracking}
                disabled={gitBusy || commitMsg !== null} onBusy={setGitBusy} onChanged={() => refreshGit(effectiveGitRoot)} />
            )}
          </div>
        )}
      />
    </div>
    {/* Add / Commit / Push live at the FOOT of the panel, below the history
        they act on — the same place every other "do it" control in the app
        sits, and out of the scroll area so they stay reachable however far
        down the log you are. The commit box is rendered above the buttons
        for that reason too: the footer grows upward, so the confirm stays
        the bottom-most thing. One of the buttons is the primary
        (`gitPrimary`); the files each acts on are listed inline above. */}
    {!activeBox && gitStatus?.is_repo && (
      <div className="sp-foot git-action-bar">
        {commitMsg !== null && (
          <label className="git-commit-card">
            <span className="git-commit-card-label">{t("projectFilesView.commitMessageLabel")}</span>
            <textarea
              ref={commitRef}
              value={commitMsg}
              onChange={(e) => setCommitMsg(e.target.value)}
              rows={7}
              className="git-commit-input"
              data-steering-field
            />
          </label>
        )}
        {commitMsg !== null ? (
          <>
            <button className="settings-btn sm primary git-action-btn" data-testid="commit-bar" disabled={gitBusy} onClick={handleCommitConfirm} title={t("projectFilesView.confirmCommitTitle")}>
              <CheckIcon /><span className="git-btn-label">{t("projectFilesView.confirm")}</span>
            </button>
            <button className="btn-quiet git-action-btn" disabled={gitBusy} onClick={() => setCommitMsg(null)} title={t("projectFilesView.goBackTitle")}>
              <ArrowLeftIcon /><span className="git-btn-label">{t("projectFilesView.back")}</span>
            </button>
          </>
        ) : (
          <>
            {gitCanAdd && (
              <button className={gitBtn("add")} data-testid="add-bar" disabled={gitBusy} onClick={handleAdd} title={t("projectFilesView.stageAllTitle", { count: gitStatus.unstaged + gitStatus.untracked })}>
                <PlusIcon /><span className="git-btn-label">{t("projectFilesView.add", { count: gitStatus.unstaged + gitStatus.untracked })}</span>
              </button>
            )}
            {gitCanCommit && (
              <button className={gitBtn("commit")} data-testid="commit-bar" disabled={gitBusy} onClick={handleCommitOpen} title={t("projectFilesView.commitStagedTitle", { count: gitStatus.staged })}>
                <CheckIcon /><span className="git-btn-label">{t("projectFilesView.commit", { count: gitStatus.staged })}</span>
              </button>
            )}
            {exchange?.state === "detached" && (
              <button className="settings-btn sm git-action-btn" disabled={gitBusy} onClick={() => void handleCreateBranch()}>
                {t("projectFilesView.detachedCreateBranch")} <UntestedTag id="gitBranchExchange" />
              </button>
            )}
            {exchange?.state === "unborn" && (
              <span className="git-branch-status">{t("projectFilesView.unbornBranch", { branch: exchange.branch })}</span>
            )}
            {exchange?.state === "no_remote" && !canPublishRepo && (
              <span className="git-branch-status">{t("projectFilesView.noRemoteBranch", { branch: exchange.branch })}</span>
            )}
            {canPublishRepo && (
              <button className="settings-btn sm git-action-btn" disabled={gitBusy} onClick={() => setPublishContext(gitContextKey)}>
                {t("pill.publishEllipsis")} <UntestedTag id="gitBranchExchange" />
              </button>
            )}
            {gitCanPush && (
              <button className={gitBtn("push")} data-testid="push-bar" disabled={gitBusy || gitRecovery !== null} onClick={handlePush} title={exchange ? undefined : t(networkAhead === 1 ? "projectFilesView.pushCommitOneTitle" : "projectFilesView.pushCommitManyTitle", { count: networkAhead })}>
                <ArrowUpIcon />
                <span className="git-btn-label">{destinations.length > 1
                  ? t("projectFilesView.choosePushTarget")
                  : destinations[0] ? actionLabel(destinations[0]) : t("projectFilesView.push", { count: networkAhead })}</span>
                {exchange && <UntestedTag id="gitBranchExchange" />}
              </button>
            )}
            {/* The preview it opens is GitHistory's pull panel, above. */}
            {gitCanPull && (
              <button
                className={gitBtn("pull")}
                disabled={gitBusy}
                onClick={() => setPullRequest((n) => n + 1)}
                title={t("projectFilesView.pullTitle", { count: networkBehind })}
              >
                <ArrowDownIcon /><span className="git-btn-label">{t("projectFilesView.pull", { count: networkBehind })}</span>
              </button>
            )}
            {gitCanRelease && (
              <button className={gitBtn("release")} disabled={gitBusy} onClick={() => void handleRelease()} title={t("projectFilesView.releaseTitle")}>
                <TagIcon /><span className="git-btn-label">{t("projectFilesView.release")}</span>
                <UntestedTag id="gitRelease" />
              </button>
            )}
          </>
        )}
        {exchange?.state === "error" && (
          <>
            <ErrorNote className="git-action-error" error={t("projectFilesView.branchComparisonFailed", { error: exchange.error })} />
            <button className="settings-btn sm git-action-btn" disabled={gitBusy} onClick={() => refreshGit(effectiveGitRoot)}>{t("projectFilesView.retryGitStatus")}</button>
          </>
        )}
        {gitRecovery !== null && (
          <button className="settings-btn sm git-action-btn" disabled={gitBusy} onClick={() => void handlePushRecovery()}>{t("projectFilesView.fetchPushTarget")}</button>
        )}
        {gitError && <ErrorNote className="git-action-error" error={gitError} />}
        {!gitError && receipt?.context === gitContextKey && <span role="status" className="git-action-receipt">{receipt.text}</span>}
        {/* An agent's push request for this project (`services::git_push_mcp`):
            the card that approves or dismisses it, beside the user's own Push. */}
        {!onNestedRepo && <GitPushProposals projectId={projectId} />}
      </div>
    )}
    {!activeBox && !gitStatus?.is_repo && gitReadError && (
      <div className="sp-foot git-action-bar">
        <ErrorNote className="git-action-error" error={t("projectFilesView.gitStatusFailed", { error: gitReadError })} />
        <button className="settings-btn sm git-action-btn" disabled={gitBusy} onClick={() => refreshGit(effectiveGitRoot)}>{t("projectFilesView.retryGitStatus")}</button>
      </div>
    )}
    {project && projectId && publishContext === gitContextKey && (
      <PublishWindow
        project={project}
        showSource
        onClose={() => setPublishContext(null)}
        onPublish={async (provider, visibility, source) => {
          const result = await useProjectsStore.getState().publishProject(projectId, provider, visibility, source);
          if (publishContext === gitContextKeyRef.current) refreshGit(effectiveGitRoot);
          return result;
        }}
      />
    )}
    </>
  );
}
