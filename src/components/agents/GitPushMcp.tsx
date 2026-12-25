import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../../hooks/useTauriListener";
import { GIT_PUSH_MCP_CHANGED } from "../../lib/ciAutopilot";
import { useT, type TranslationKey } from "../../lib/i18n";
import { useExecTrustStore } from "../../stores/execTrust";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import type { GitPushMcpLevel as Level, GitPushProposal } from "../../types";
import { Dropdown } from "../common/Dropdown";
import { UntestedTag } from "../common/UntestedTag";
import { SettingRow, ToggleRow } from "../layout/settingsUi";
import { CiAutopilotBar } from "./CiAutopilot";
import { CiWatchRows } from "./CiWatchRows";
import { GitPrHead, GitPrText } from "./GitPullRequestParts";

export { GIT_PUSH_MCP_CHANGED };
const LEVELS = ["off", "propose", "apply"] as const;

/** Per-project level dropdown plus the protected-branch list, in Manage CLIs. */
export function GitPushMcpLevel({ projectId }: { projectId: string }) {
  const t = useT();
  const project = useProjectsStore((s) => s.projects.find((p) => p.id === projectId));
  const policy = project?.git_push_mcp;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [protectedText, setProtectedText] = useState((policy?.protected ?? []).join(", "));
  useEffect(() => { setProtectedText((policy?.protected ?? []).join(", ")); }, [policy?.protected]);
  const save = (level?: Level, protectedList?: string[]) => {
    setBusy(true);
    void useProjectsStore.getState().setProjectGitPushMcp(projectId, level, protectedList)
      .then(() => setError("")).catch((e) => setError(String(e))).finally(() => setBusy(false));
  };
  return <div className="git-push-mcp-level">
    <Dropdown value={policy?.level ?? "propose"} disabled={busy} title={t("gitPushMcp.level")}
      options={LEVELS.map((value) => ({ value, label: t(`gitPushMcp.${value}`) }))}
      onChange={(value) => save(value as Level)} />
    <input className="git-push-mcp-protected" type="text" value={protectedText} disabled={busy}
      placeholder={t("gitPushMcp.protectedPlaceholder")} title={t("gitPushMcp.protectedTitle")} aria-label={t("gitPushMcp.protectedTitle")}
      onChange={(e) => setProtectedText(e.target.value)}
      onBlur={() => {
        const list = protectedText.split(",").map((s) => s.trim()).filter(Boolean);
        if (list.join(",") !== (policy?.protected ?? []).join(",")) save(undefined, list);
      }} />
    {error && <small role="alert">{error}</small>}
  </div>;
}

/** The off-by-default switch in Manage CLIs and the per-project levels. */
export function GitPushMcpSettings() {
  const t = useT();
  const enabled = useSettingsStore((s) => s.settings?.git_push_mcp ?? true);
  const projects = useProjectsStore((s) => s.projects);
  return <>
    <ToggleRow label={<>{t("gitPushMcp.title")} <UntestedTag id="gitPushMcp" /></>} checked={enabled}
      onChange={(e) => void useSettingsStore.getState().updateSettings({ git_push_mcp: e.target.checked })} />
    <p className="settings-help">{t("gitPushMcp.help")}</p>
    {enabled && projects.filter((p) => !p.remote).map((p) => <SettingRow key={p.id} label={p.name} control={<GitPushMcpLevel projectId={p.id} />} />)}
  </>;
}

/** The project's push proposals, re-read on the backend's change event. */
export function useGitPushProposals(projectId: string | null | undefined): GitPushProposal[] {
  const [rows, setRows] = useState<GitPushProposal[]>([]);
  const refresh = useCallback(() => {
    if (!projectId) { setRows([]); return; }
    void invoke<GitPushProposal[]>("git_push_mcp_proposals", { projectId })
      .then((rows) => setRows(Array.isArray(rows) ? rows : [])).catch(() => setRows([]));
  }, [projectId]);
  useEffect(() => {
    refresh();
    return subscribeTauri(() => listen(GIT_PUSH_MCP_CHANGED, refresh));
  }, [refresh]);
  return rows;
}

function shortSha(sha: string | null | undefined): string { return sha ? sha.slice(0, 7) : "—"; }

/** The card's status pill. An "Allow CI" card is only ever waiting, allowed,
 *  dismissed or expired; `allowed` is never a push's or a release's. */
function statusLabel(proposal: GitPushProposal): TranslationKey {
  const { kind, status } = proposal;
  if (kind === "ci_repo") {
    return status === "allowed" || status === "dismissed" || status === "expired" ? `gitPushMcp.ciStatus.${status}` : "gitPushMcp.ciStatus.pending";
  }
  const shown = status === "allowed" ? "pushed" : status;
  if (kind === "pull_request") return `gitPushMcp.prStatus.${shown}`;
  if (kind === "pr_comment") return `gitPushMcp.commentStatus.${shown}`;
  return kind === "release" ? `gitPushMcp.releaseStatus.${shown}` : `gitPushMcp.status.${shown}`;
}

/** One proposal: what would be pushed, with Push / Dismiss while pending and
 *  the outcome afterwards. Shared by the git bar and the Agents view. */
export function GitPushProposalCard({ proposal, onDecided }: { proposal: GitPushProposal; onDecided?: (next: GitPushProposal, approve: boolean) => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showOutput, setShowOutput] = useState(false);
  const run = async (command: string, args: Record<string, unknown>) => {
    setBusy(true);
    setError("");
    try {
      const next = await invoke<GitPushProposal>(command, { id: proposal.id, ...args });
      onDecided?.(next, args.approve === true);
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  };
  const decide = (approve: boolean) => run("git_push_mcp_decide", { approve });
  // The pre-push hook would run on this computer unapproved: show it in the
  // shared hook dialog, record the approval, and let the push run again.
  const hooksTrust = proposal.hooks_trust ?? null;
  const reviewHooks = async () => {
    if (!hooksTrust) return;
    if (!(await useExecTrustStore.getState().ask(hooksTrust))) return;
    setBusy(true);
    try {
      await invoke("exec_trust_approve", { kind: hooksTrust.kind, dir: hooksTrust.dir, fingerprint: hooksTrust.fingerprint });
    } catch (cause) { setError(String(cause)); setBusy(false); return; }
    await decide(true);
  };
  const pending = proposal.status === "pending";
  const finished = !pending && proposal.status !== "running";
  const release = proposal.kind === "release";
  const ciRepo = proposal.kind === "ci_repo";
  const comment = proposal.kind === "pr_comment";
  const pr = proposal.kind === "pull_request" || comment;
  const output = proposal.output || proposal.preflight_output;
  const files = proposal.files ?? [];
  const filesTotal = proposal.files_total ?? files.length;
  // A card something other than the user closed (a newer request, the remote
  // already holding the commit, the agent's withdrawal) says why until cleared.
  const systemClosed = proposal.status === "dismissed" && proposal.dismissed_by === "system";
  return <div className="git-push-proposal" data-status={proposal.status} onClick={(event) => event.stopPropagation()}>
    <div className="git-push-proposal-head">
      <span className="agent-schedule-pill">{t(statusLabel(proposal))}</span>
      {ciRepo ? <UntestedTag id="gitPushMcp.ciAllow" />
        : comment ? <UntestedTag id="gitPushMcp.prComment" />
        : pr ? <UntestedTag id="gitPushMcp.pr" />
        : <UntestedTag id={release ? "gitRelease" : "gitPushMcp"} />}
      {(files.length > 0 || systemClosed) && <UntestedTag id="gitPushMcp.settled" />}
      {pr ? <GitPrHead proposal={proposal} /> : ciRepo ? <strong>{t("gitPushMcp.ciAllowTitle", { repo: proposal.repo ?? "…" })}</strong> : release ? <>
        <strong>{proposal.tag ?? "…"}</strong>
        <small>{t("gitPushMcp.releaseOn", { branch: proposal.branch ?? "…" })}</small>
        <small className="git-push-proposal-sha">{shortSha(proposal.head)}</small>
      </> : <>
        <strong>{proposal.branch ?? "…"}</strong>
        {proposal.remote && <small>→ {proposal.remote}</small>}
        <small className="git-push-proposal-sha">{shortSha(proposal.remote_sha)} → {shortSha(proposal.head)}</small>
      </>}
    </div>
    {proposal.url && <small className="git-push-proposal-url" title={proposal.url}>{proposal.url}</small>}
    {proposal.needs_url_confirm && pending && <small className="git-push-proposal-confirm">{t("gitPushMcp.confirmUrl")}</small>}
    {proposal.to_default && pending && !pr && <small className="git-push-proposal-confirm">{t("gitPushMcp.toDefault")}{filesTotal > 0 && <> {t("gitPushMcp.filesTouched", { count: filesTotal })}</>} <UntestedTag id="gitPushMcp.toDefault" /></small>}
    {ciRepo && pending && <small className="git-push-proposal-confirm">{t("gitPushMcp.ciAllowHelp")}</small>}
    {hooksTrust && pending && <small className="git-push-proposal-confirm">{t(hooksTrust.changed ? "gitPushMcp.hooksChanged" : "gitPushMcp.hooksReview")} <UntestedTag id="gitPushMcp.hooksReview" /></small>}
    {proposal.note && <p className="git-push-proposal-note">{t("gitPushMcp.note", { note: proposal.note })}</p>}
    {pr && <GitPrText proposal={proposal} />}
    {proposal.commits.length > 0 && <ul className="git-push-proposal-commits">
      {proposal.commits.map((line) => <li key={line}><code>{line}</code></li>)}
    </ul>}
    {proposal.diffstat && <small>{proposal.diffstat}</small>}
    {files.length > 0 && <ul className="git-push-proposal-commits git-push-proposal-files" aria-label={t("gitPushMcp.filesLabel")}>
      {files.map((line, index) => <li key={`${index}:${line}`}><code>{line}</code></li>)}
      {filesTotal > files.length && <li><small>{t("gitPushMcp.filesMore", { count: filesTotal - files.length })}</small></li>}
    </ul>}
    {proposal.message && !pending && <p className="git-push-proposal-message">
      {systemClosed ? <>{t("gitPushMcp.closedWithoutYou", { reason: proposal.message })}</> : proposal.message}
    </p>}
    {output && <>
      <button className="settings-btn sm" type="button" onClick={() => setShowOutput((v) => !v)}>{t(showOutput ? "gitPushMcp.hideOutput" : "gitPushMcp.showOutput")}</button>
      {showOutput && <pre className="git-push-proposal-output">{output}</pre>}
    </>}
    {pending && <div className="git-push-proposal-actions">
      {hooksTrust ? <button className="settings-btn sm primary" disabled={busy} onClick={() => void reviewHooks()}>{t("gitPushMcp.reviewHooks")}</button>
      : <button className="settings-btn sm primary" disabled={busy} onClick={() => void decide(true)}>{t(comment ? "gitPushMcp.postComment" : pr ? "gitPushMcp.openPr" : ciRepo ? "gitPushMcp.ciAllow" : release ? "gitPushMcp.release" : proposal.needs_url_confirm ? "gitPushMcp.confirmAndPush" : "gitPushMcp.push")}</button>}
      <button className="settings-btn sm" disabled={busy} onClick={() => void decide(false)}>{t("gitPushMcp.dismiss")}</button>
    </div>}
    {finished && <div className="git-push-proposal-actions">
      <button className="settings-btn sm" disabled={busy} onClick={() => void run("git_push_mcp_clear", {})}>{t(systemClosed ? "gitPushMcp.clear" : "gitPushMcp.dismiss")}</button>
    </div>}
    {error && <small role="alert">{error}</small>}
  </div>;
}

/** `projectId` when it names a local project of a window whose agent git lane
 *  is on, else null. */
function useCiAutopilotEligible(projectId: string | null | undefined): string | null {
  const enabled = useSettingsStore((s) => s.settings?.git_push_mcp ?? true);
  const local = useProjectsStore((s) => s.projects.some((p) => p.id === projectId && !p.remote));
  return enabled && local && projectId ? projectId : null;
}

/** Every proposal of a project that is still worth showing: pending and
 *  running ones, and the last decided ones until they age out or the user
 *  dismisses them. A card the user dismissed hides; one the system closed
 *  stays, with its reason, until cleared. */
export function GitPushProposals({ projectId }: { projectId: string | null | undefined }) {
  const rows = useGitPushProposals(projectId);
  const [overrides, setOverrides] = useState<Record<string, GitPushProposal>>({});
  const shown = rows.map((row) => overrides[row.id] ?? row).filter((row) => !row.cleared && row.status !== "expired" && (row.status !== "dismissed" || row.dismissed_by === "system"));
  // A push or release the user approved here closes its card once it went
  // through (a failed one stays until dismissed); an agent-applied one stays,
  // and so does a pull request or comment: its card holds the GitHub link.
  const [approved, setApproved] = useState<Set<string>>(() => new Set());
  const doneIds = shown.filter((row) => row.status === "pushed" && row.kind !== "pull_request" && row.kind !== "pr_comment" && approved.has(row.id)).map((row) => row.id).join(",");
  useEffect(() => {
    if (!doneIds) return;
    for (const id of doneIds.split(",")) void invoke("git_push_mcp_clear", { id }).catch(() => {});
  }, [doneIds]);
  // The autopilot switch and the CI watches exist for local projects only.
  const autopilot = useCiAutopilotEligible(projectId);
  if (shown.length === 0 && !autopilot) return null;
  return <div className="git-push-proposals">
    {autopilot && <CiAutopilotBar projectId={autopilot} />}
    {shown.map((row) => <GitPushProposalCard key={row.id} proposal={row} onDecided={(next, approve) => {
      setOverrides((prev) => ({ ...prev, [next.id]: next }));
      if (approve) setApproved((prev) => new Set(prev).add(next.id));
    }} />)}
    {autopilot && <CiWatchRows projectId={autopilot} />}
  </div>;
}
