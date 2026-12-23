import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useProjectsStore } from "../../stores/projects";
import { usePoll, type PollRun } from "../../lib/usePoll";
import type { FilesPanelView, ProjectEntry } from "../../types";
import { basename } from "../../lib/paths";
import { UntestedTag } from "../common/UntestedTag";
import type { useDialogs } from "../common/PromptDialogs";
import {
  slurmQueue,
  slurmCancel,
  slurmJobOut,
  openLogTab,
  SLURM_STATE_CODE,
  type SlurmJob,
} from "../../lib/remote/hpc/slurm";
import { useHpcJobsStore } from "../../stores/remote/hpc/hpcJobs";
import {
  wsAvailable,
  wsList,
  wsExtend,
  sameWorkspace,
  wsAnchor,
  wsTargetForProject,
  setProjectHpc,
  pullLogs,
  moveProjectRoot,
  projectPathIn,
  findProjectWorkspace,
  shouldWarnExpiry,
  remainingLabel,
  expiryTone,
  type HpcWorkspace,
} from "../../lib/remote/hpc/hpcWorkspace";
import { useT } from "../../lib/i18n";
import { ArrowDownIcon, CloseIcon, DotIcon, RingIcon, EyeIcon } from "../common/icons/Icon";
import { SidePanelViewTitle } from "./SidePanelViewTitle";

/** A workspace's remaining-days bar is full from this many days up (the site
 *  reports no total lifetime to measure the rest against). */
const WS_BAR_DAYS = 30;

/** The Jobs view's state and actions: this user's SLURM queue and the
 *  workspace the project's tree lives in, with its expiry. Held by the panel:
 *  the expiry banner is drawn over every view. */
export function useProjectJobs({ t, scope, projectId, project, projectDir, active, view, slurmSupported, primaryReady, confirmAction, promptText, showMessage }: {
  t: ReturnType<typeof useT>;
  scope: string;
  projectId: string | null;
  project: ProjectEntry | null;
  projectDir: string;
  active: boolean;
  view: FilesPanelView;
  /** The primary host has SLURM (the panel's probe, a view gate). */
  slurmSupported: boolean;
  /** The primary host can be asked: a local project, or connected. */
  primaryReady: boolean;
  confirmAction: ReturnType<typeof useDialogs>["confirmAction"];
  promptText: ReturnType<typeof useDialogs>["promptText"];
  showMessage: ReturnType<typeof useDialogs>["showMessage"];
}) {
  // ── SLURM jobs (HPC) ──────────────────────────────────────────────────────
  // A Jobs view, primary-only to start: whether the primary host has SLURM, and
  // this user's live queue on it. Rides the primary's pooled ControlMaster; polled
  // only while the view is active (like Sessions). A local project with SLURM (a
  // login node) also gets it. The session store carries just-submitted jobs so a
  // Watch can resolve their log path without a fresh scontrol.
  const [jobRows, setJobRows] = useState<SlurmJob[]>([]);
  // Whether a queue reading ever came back: until then the rail's Jobs number
  // stays what it last knew (`stores/sidePanelCounts`), never 0.
  const [jobsKnown, setJobsKnown] = useState(false);
  const sessionJobs = useHpcJobsStore((s) =>
    projectId ? s.byProject[projectId] : undefined,
  );
  // The queue, every 7 s while the Jobs view shows and the window is in front.
  const pollJobs = useCallback(async (poll: PollRun) => {
    if (!projectDir) return;
    try {
      const jobs = await slurmQueue(projectDir);
      if (!poll.stopped) {
        setJobRows(jobs);
        setJobsKnown(true);
      }
    } catch {
      if (!poll.stopped) setJobRows([]);
    }
  }, [projectDir]);
  usePoll(pollJobs, 7000, { enabled: active && view === "jobs" && slurmSupported && !!projectDir });

  // Watch a job: open a log tab tailing its stdout. Use the session store's path
  // if we submitted it this session, else resolve via scontrol.
  const watchJob = async (jobId: string, name: string) => {
    if (!projectDir) return;
    try {
      const known = sessionJobs?.find((j) => j.jobId === jobId);
      const outFile =
        known?.outFile ??
        (await slurmJobOut(projectDir, jobId, undefined, project?.hpc?.logs_dir));
      openLogTab({
        scope,
        projectDir,
        outFile,
        jobLabel: `${jobId} ${name}`,
        hostId: "primary",
        isRemote: !!project?.remote,
      });
    } catch (e) {
      void showMessage({
        title: t("projectFilesView.watchJobDialogTitle"),
        body: t("projectFilesView.watchJobResolveFailed", { jobId, error: String(e) }),
        error: true,
      });
    }
  };

  // ── HPC workspaces (Phase C) ──────────────────────────────────────────────
  // A workspace is the piece of the cluster's parallel filesystem this project's
  // data lives on — and it is DELETED when it expires. The wizard is where one is
  // allocated; this is where an already-running project *sees the clock* and
  // spends an extension before the deadline. Read once when the Jobs view opens
  // (never polled: `ws_list` is a full SSH round trip and the number moves in
  // days, not seconds).
  const [wsRows, setWsRows] = useState<HpcWorkspace[]>([]);
  const [wsBusy, setWsBusy] = useState(false);
  // The read runs for the Jobs view AND — when the project records a workspace —
  // as soon as its host is reachable, because the expiry banner has to appear
  // without the user first opening a view they have no reason to visit.
  const wantWorkspaces = view === "jobs" || Boolean(project?.hpc?.workspace_id);
  useEffect(() => {
    if (!active || !wantWorkspaces || !projectDir || !primaryReady) return;
    let cancelled = false;
    void (async () => {
      try {
        const info = await wsAvailable(wsTargetForProject(projectDir));
        if (cancelled || !info.available) {
          if (!cancelled) setWsRows([]);
          return;
        }
        const list = await wsList(wsTargetForProject(projectDir));
        if (!cancelled) setWsRows(list);
      } catch {
        if (!cancelled) setWsRows([]);
      }
    })();
    return () => { cancelled = true; };
  }, [active, wantWorkspaces, projectDir, primaryReady]);

  // The workspace this project's tree actually lives in — the one whose expiry
  // deletes the host copy of the project, not merely "some data".
  const projectWs = useMemo(
    () => findProjectWorkspace(wsRows, project?.hpc, project?.remote?.remote_path),
    [wsRows, project?.hpc, project?.remote?.remote_path],
  );
  const [expiryDismissed, setExpiryDismissed] = useState("");
  const warnExpiry =
    shouldWarnExpiry(projectWs) && expiryDismissed !== `${projectWs?.id}:${projectWs?.remaining_days}`;

  // Spend one of a workspace's extensions. The filesystem it was allocated on has
  // to be repeated, so the row's own value is passed straight back.
  const extendWs = async (ws: HpcWorkspace) => {
    if (!projectDir) return;
    await promptText(
      {
        title: t("projectFilesView.extendWorkspaceDialogTitle"),
        body: t("projectFilesView.extendWorkspacePrompt", { id: ws.id }),
        label: t("projectFilesView.extendWorkspaceDaysLabel"),
        initial: "30",
        confirmLabel: t("projectFilesView.extendWorkspaceAction"),
        // A day count, so a non-number is refused where it was typed rather
        // than silently dropping the click on the floor as the prompt did.
        validate: (answer) =>
          Number.isFinite(Number(answer)) && Number(answer) >= 1
            ? null
            : t("projectFilesView.extendWorkspaceDaysInvalid"),
      },
      async (answer) => {
        const next = await wsExtend(
          wsTargetForProject(projectDir),
          ws.id,
          Number(answer),
          ws.filesystem,
        );
        setWsRows((rs) => rs.map((r) => (sameWorkspace(r, ws) ? { ...r, ...next } : r)));
      },
    );
  };

  // Move the project's host tree into another workspace — the escape hatch an
  // expiry makes inevitable (a primary's remote_path is otherwise fixed at
  // creation). Nothing is copied host-side: the new root starts empty and is
  // re-seeded from the LOCAL MIRROR, which is the durable copy. Whatever the old
  // workspace still holds stays there until it expires, so this must be said
  // before it happens, not after.
  const moveProjectTo = async (ws: HpcWorkspace) => {
    if (!projectId || !project?.remote) return;
    const folder = basename(project.remote.remote_path.replace(/\/+$/, "")) || projectId;
    const dest = projectPathIn(ws, folder);
    const ok = await confirmAction({
      title: t("projectFilesView.moveProjectTitle"),
      body: t("projectFilesView.confirmMoveProject", { dest }),
      confirmLabel: t("projectFilesView.moveProjectAction"),
      danger: true,
    });
    if (!ok) return;
    setWsBusy(true);
    try {
      // The pool caches the spec, so the connection has to be dropped around the
      // rewrite and re-opened against the new root.
      await invoke("remote_disconnect", { projectId }).catch(() => {});
      const updated = await moveProjectRoot(projectId, dest);
      useProjectsStore.setState((s) => ({
        projects: s.projects.map((p) => (p.id === projectId ? { ...p, ...updated } : p)),
      }));
      // Reconnect BEFORE re-anchoring: the anchor script rides the project's SSH
      // path, and between the disconnect above and this there is no session for
      // it to ride (on a password host it would have nothing to authenticate
      // with, and no prompt could be answered from here).
      // `viaLogin`: credential-less by necessity (there is no prompt to answer from
      // here), so it can only ride an existing master — never evidence of key auth.
      // `background: false`: this is the middle of a move the user clicked, and the
      // host it runs against is a cluster by construction — the dial policy's default
      // would refuse it on exactly the machines this flow exists for.
      await invoke("remote_connect", { projectId, viaLogin: true, background: false }).catch(
        () => {},
      );
      // Re-anchor: the record file gains a line naming the new workspace, and the
      // `workspace` symlink re-points. This is exactly the history the record
      // exists for — a project passes through several workspaces in a year.
      let logsDir = project.hpc?.logs_dir;
      const anchorRel = project.hpc?.anchor_rel;
      if (anchorRel) {
        try {
          const made = await wsAnchor(wsTargetForProject(projectDir), {
            anchorRel,
            workspacePath: ws.path,
            workspaceId: ws.id,
            projectName: project.name,
            makeLogs: true,
          });
          logsDir = made.logs_dir ?? logsDir;
        } catch {
          /* the move already succeeded; the anchor is a convenience */
        }
      }
      await setProjectHpc(projectId, {
        workspace_id: ws.id,
        workspace_path: ws.path,
        filesystem: ws.filesystem,
        anchor_dir: project.hpc?.anchor_dir,
        anchor_rel: anchorRel,
        logs_dir: logsDir,
      }).catch(() => {});
    } catch (e) {
      void showMessage({
        title: t("projectFilesView.moveProjectTitle"),
        body: t("projectFilesView.moveProjectFailed", { error: String(e) }),
        error: true,
      });
    } finally {
      setWsBusy(false);
    }
  };

  // Copy the home anchor's logs into the local mirror — the provenance record on
  // the machine the user actually reads logs on.
  const pullProjectLogs = async () => {
    const dir = project?.hpc?.logs_dir;
    if (!projectId || !dir) return;
    try {
      const n = await pullLogs(projectId, dir);
      await showMessage({
        title: t("projectFilesView.pullLogsDialogTitle"),
        body:
          n > 0
            ? t(n === 1 ? "projectFilesView.pulledLogsOne" : "projectFilesView.pulledLogsMany", { count: n })
            : t("projectFilesView.noLogsYet"),
      });
    } catch (e) {
      await showMessage({
        title: t("projectFilesView.pullLogsDialogTitle"),
        body: t("projectFilesView.copyLogsFailed", { error: String(e) }),
        error: true,
      });
    }
  };

  // Cancel a job (confirmed). Drops the row optimistically; the poll reconciles.
  const cancelJob = async (jobId: string, name: string) => {
    if (!projectDir) return;
    const ok = await confirmAction({
      title: t("projectFilesView.cancelJobDialogTitle"),
      body: t("projectFilesView.confirmCancelJob", { jobId, name: name ? ` (${name})` : "" }),
      confirmLabel: t("projectFilesView.cancelJobAction"),
      danger: true,
    });
    if (!ok) return;
    try {
      await slurmCancel(projectDir, jobId);
      setJobRows((rs) => rs.filter((r) => r.id !== jobId));
      if (projectId) useHpcJobsStore.getState().remove(projectId, jobId, "primary");
    } catch (e) {
      await showMessage({
        title: t("projectFilesView.cancelJobDialogTitle"),
        body: t("projectFilesView.cancelJobFailed", { error: String(e) }),
        error: true,
      });
    }
  };
  return {
    jobsKnown, jobRows, watchJob, cancelJob, wsRows, wsBusy, projectWs, extendWs, moveProjectTo, pullProjectLogs,
    warnExpiry, setExpiryDismissed,
  };
}

/** The workspace clock's banner, over whichever view is open. */
export function WorkspaceExpiryBanner({ jobs, projectWs, setView }: {
  jobs: ReturnType<typeof useProjectJobs>;
  projectWs: HpcWorkspace;
  setView: (next: FilesPanelView) => void;
}) {
  const t = useT();
  const { extendWs, setExpiryDismissed } = jobs;
  return (
    <div className={`hpc-expiry-banner tone-${expiryTone(projectWs)}`}>
      <span>
        {t("projectFilesView.expiryPre")} <strong>{projectWs.id}</strong> — {remainingLabel(projectWs)}.{" "}
        {t("projectFilesView.expiryPost")}
      </span>
      <div className="hpc-expiry-actions">
        <button type="button" onClick={() => void extendWs(projectWs)}>
          {t("projectFilesView.extendEllipsis")}
        </button>
        <button type="button" onClick={() => setView("jobs")}>
          {t("projectFilesView.workspaces")}
        </button>
        <button
          type="button"
          title={t("projectFilesView.dismissExpiryTitle")}
          onClick={() => setExpiryDismissed(`${projectWs.id}:${projectWs.remaining_days}`)}
        >
          <CloseIcon />
        </button>
      </div>
    </div>
  );
}

/** The Jobs view: the queue, then the workspaces. */
export function JobsView({ jobs, project, remoteBlocked }: {
  jobs: ReturnType<typeof useProjectJobs>;
  project: ProjectEntry | null;
  remoteBlocked: boolean;
}) {
  const t = useT();
  const {
    jobRows, watchJob, cancelJob, wsRows, wsBusy, projectWs, extendWs, moveProjectTo, pullProjectLogs,
  } = jobs;
  return (
    <div className="side-panel-scroll sp-list-view jobs-view" style={{ flex: 1, overflowY: "auto" }}>
      <div className="sp-toolbar">
        <SidePanelViewTitle view="jobs" count={jobRows.length} />
        <UntestedTag id="projectFilesView.6" />
        {wsRows.length > 0 && project?.hpc?.logs_dir && (
          <span className="sp-toolbar-end">
            <button
              type="button"
              className="toolbar-btn toolbar-btn--sm"
              title={t("projectFilesView.pullLogsTitle", { dir: project.hpc.logs_dir })}
              onClick={() => void pullProjectLogs()}
            >
              <ArrowDownIcon /> {t("projectFilesView.pullLogs")}
            </button>
          </span>
        )}
      </div>
      {/* The queue first: it is what moves (polled every 7 s); the
          workspaces below change in days. */}
      <div className="sp-head jobs-head">
        <span>{t("projectFilesView.jobsQueue")}</span>
        {jobRows.length > 0 && (
          <span className="sp-head-meta">
            {t("projectFilesView.jobsQueueMeta", {
              running: jobRows.filter((j) => j.state === "RUNNING").length,
              pending: jobRows.filter((j) => j.state === "PENDING").length,
            })}
          </span>
        )}
      </div>
      {jobRows.length === 0 ? (
        <p className="sp-note">
          {t(
            remoteBlocked
              ? "projectFilesView.connectToListJobs"
              : "projectFilesView.noQueuedJobs",
          )}
        </p>
      ) : (
        jobRows.map((j) => {
          const code = SLURM_STATE_CODE[j.state] ?? j.state.slice(0, 2);
          const color = j.state === "RUNNING" ? "var(--success)"
            : j.state === "PENDING" ? "var(--warning)"
            : j.state === "FAILED" ? "var(--danger)"
            : undefined;
          return (
            <div key={j.id} className="sp-row sp-row--two orange-file-row" title={`${j.id} ${j.name}`}>
              <span className="sp-row-state">
                <span className="sp-chip jobs-state-chip" title={j.state} style={color ? { color } : undefined}>{code}</span>
              </span>
              <span className="sp-row-act">
                <button
                  type="button"
                  className="btn-quiet jobs-icon-btn"
                  title={t("projectFilesView.watchJobTitle", { id: j.id })}
                  aria-label={t("projectFilesView.watch")}
                  onClick={() => void watchJob(j.id, j.name)}
                >
                  <EyeIcon />
                </button>
              </span>
              <button
                type="button"
                className="sp-row-main orange-file-name"
                title={t("projectFilesView.watchJobTitle", { id: j.id })}
                onClick={() => void watchJob(j.id, j.name)}
              >
                <span className="sp-row-text">
                  <span className="sp-row-name">{j.name || j.id}</span>
                  <span className="sp-row-sub">
                    {j.id} · {j.state}
                    {j.nodes ? ` · ${j.nodes} node${j.nodes === "1" ? "" : "s"}` : ""}
                    {j.reason && j.reason !== "(None)" ? ` · ${j.reason}` : ""}
                  </span>
                </span>
              </button>
              <span className="sp-row-meta">
                {j.time}
                <button
                  type="button"
                  className="btn-quiet is-danger jobs-icon-btn"
                  title={t("projectFilesView.cancelJobTitle")}
                  aria-label={t("projectFilesView.cancelJobAria", { id: j.id })}
                  onClick={() => void cancelJob(j.id, j.name)}
                >
                  <CloseIcon />
                </button>
              </span>
            </div>
          );
        })
      )}
      {wsRows.length > 0 && (
        <>
          <div className="sp-head jobs-head">
            <span>{t("projectFilesView.workspacesNote")}</span>
          </div>
          {wsRows.map((ws) => {
            const here = projectWs !== undefined && sameWorkspace(projectWs, ws);
            const sub = [here ? t("projectFilesView.thisProject") : "", ws.filesystem ?? ""].filter(Boolean).join(" · ");
            // A workspace is deleted at expiry: the last week is tinted.
            const tone = expiryTone(ws);
            const expiring = tone === "warn" || tone === "urgent";
            return (
              <div key={`${ws.filesystem ?? ""}/${ws.id}/${ws.path}`} className={`sp-row${sub ? " sp-row--two" : ""} orange-file-row jobs-ws-row${expiring ? " expiring" : ""}`} title={ws.path}>
                <span className="sp-row-state jobs-ws-here" aria-hidden="true">{here ? <DotIcon /> : <RingIcon />}</span>
                <span className="sp-row-act" />
                <span className="sp-row-main">
                  <span className="sp-row-text">
                    <span className="sp-row-name">{ws.id}</span>
                    {sub && <span className="sp-row-sub">{sub}</span>}
                  </span>
                </span>
                <span className="sp-row-meta">
                  {ws.remaining_days !== undefined && (
                    <span className="sp-bar jobs-ws-bar" aria-hidden="true">
                      <span style={{ width: `${Math.round(Math.min(Math.max(ws.remaining_days, 0), WS_BAR_DAYS) / WS_BAR_DAYS * 100)}%` }} />
                    </span>
                  )}
                  <span className={`hpc-ws-remaining tone-${tone}`}>{remainingLabel(ws)}</span>
                  {!here && project?.remote && (
                    <button
                      type="button"
                      className="btn-quiet"
                      disabled={wsBusy}
                      title={t("projectFilesView.moveHereTitle")}
                      onClick={() => void moveProjectTo(ws)}
                    >
                      {t("projectFilesView.moveHere")}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-quiet"
                    title={t("projectFilesView.extendWorkspaceTitle")}
                    onClick={() => void extendWs(ws)}
                  >
                    {t("projectFilesView.extendEllipsis")}
                  </button>
                </span>
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}
