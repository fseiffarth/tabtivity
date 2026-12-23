import { useEffect, useMemo, useState } from "react";
import {
  useSyncStore,
  amberPaths,
  localNewPaths,
  pushFailure,
  type SyncResolveOutcome,
} from "../../stores/remote/sync";
import {
  deleteSideOf,
  mtimeDivergenceCue,
  splitByDeleteSide,
  splitByNewerSide,
  splitByStanding,
  withoutChangedOnBoth,
  bothChangedPaths,
  type DivergedOp,
} from "../../lib/remote/divergedRows";
import { confirmSyncTransfer } from "../../stores/remote/syncConfirm";
import { openLinkedFile, viewerForPath } from "../embed/fileViewer/openLinked";
import { SyncHandoffButton } from "../embed/SyncHandoffButton";
import { collectHandoffFiles } from "../../lib/viewers/syncHandoffCollect";
import { resolveLocalMirror, type FilesPanelView, type ProjectEntry } from "../../types";
import { basename, dirname } from "../../lib/paths";
import { UntestedTag } from "../common/UntestedTag";
import { SyncHostOnlyFiles } from "./SyncHostOnlyFiles";
import { useT } from "../../lib/i18n";
import { ArrowDownIcon, ArrowsHorizontalIcon, ArrowUpIcon, CloseIcon, TrashIcon, PlusIcon } from "../common/icons/Icon";
import { ErrorNote } from "../common/ErrorNote";
import { SidePanelViewTitle } from "./SidePanelViewTitle";

/** A remote project's diverged (amber) and new local files: which they are,
 *  which of them each bulk action takes, and what the last one reported. Held
 *  by the panel, not by the view, so the choices survive a view switch. */
export function useProjectDiverged({ t, projectId, project, projectDir, active, view }: {
  t: ReturnType<typeof useT>;
  projectId: string | null;
  project: ProjectEntry | null;
  projectDir: string;
  active: boolean;
  view: FilesPanelView;
}) {
  // Why a take-a-side in the diverged view did not transfer: the backend's
  // refusal used to reach only the console, so the click read as doing nothing.
  // Kept per project: a bulk action can outlast the project shown (a docked file
  // view changes project without a remount), and what it says belongs to its own.
  const [orangeErrors, setOrangeErrors] = useState<Record<string, string | null>>({});
  const errorKey = projectId ?? "";
  const orangeError = orangeErrors[errorKey] ?? null;
  const setOrangeError = (message: string | null) => setOrangeErrors((all) => ({ ...all, [errorKey]: message }));
  const noteResolveFailures = (...outcomes: SyncResolveOutcome[]) => {
    // A file the host's own copy blocked is a skip, not a failure: named as the
    // single-row upload names it.
    const blocked = outcomes.reduce((n, o) => n + (o.blocked ?? 0), 0);
    const failed = outcomes.reduce((n, o) => n + o.failed, 0) - blocked;
    const first = outcomes.find((o) => o.firstError)?.firstError ?? "";
    const parts: string[] = [];
    if (failed > 0) parts.push(t("projectFilesView.resolveFailed", { count: failed, error: first }));
    if (blocked > 0) parts.push(t("projectFilesPane.syncSkipped", { count: blocked }));
    const moved = outcomes.reduce((n, o) => n + (o.moved ?? 0), 0);
    if (moved > 0) parts.push(t("projectFilesView.changedSinceRead", { count: moved }));
    if (parts.length > 0) setOrangeError(parts.join(" · "));
  };

  // Where a confirmed bulk action is, per project like its error: reading the
  // status again, or moving files. Its buttons stay off until it is through.
  const [bulkPhases, setBulkPhases] = useState<Record<string, "checking" | "moving" | null>>({});
  const bulkPhase = bulkPhases[errorKey] ?? null;
  /**
   * Run a confirmed bulk action, one half after the other. The yes was about the
   * files as `syncMap` had them, so before each half the status is read again and
   * only the files that still stand are touched (`splitByStanding`); the others
   * are counted. No answer about the host is no licence: that half moves nothing.
   */
  const runConfirmed = async (halves: { op: Exclude<DivergedOp, "forget">; relPaths: string[] }[]) => {
    if (!projectId) return;
    const phase = (now: "checking" | "moving" | null) => setBulkPhases((all) => ({ ...all, [projectId]: now }));
    const store = useSyncStore.getState();
    setOrangeError(null);
    const outcomes: SyncResolveOutcome[] = [];
    try {
      for (const { op, relPaths } of halves) {
        if (relPaths.length === 0) continue;
        phase("checking");
        const notChecked = (count: number, why?: unknown): SyncResolveOutcome =>
          ({ failed: count, firstError: why === undefined ? t("projectFilesView.hostNotChecked") : String(why) });
        let now: Awaited<ReturnType<typeof store.readStatus>>;
        try {
          now = await store.readStatus(projectId);
        } catch (e) {
          outcomes.push(notChecked(relPaths.length, e));
          continue;
        }
        if (!now) {
          outcomes.push(notChecked(relPaths.length));
          continue;
        }
        const { standing, moved, unchecked } = splitByStanding(op, relPaths, syncMap, now);
        if (moved.length > 0) outcomes.push({ failed: 0, firstError: null, moved: moved.length });
        if (unchecked.length > 0) outcomes.push(notChecked(unchecked.length));
        if (standing.length === 0) continue;
        phase("moving");
        outcomes.push(
          op === "pull" ? await store.resolveAll(projectId, standing, "host")
            : op === "push" ? await store.resolveAll(projectId, standing, "local")
            : await store.applyDeleteAll(projectId, standing, op === "delete_host" ? "host" : "local"),
        );
      }
    } finally {
      phase(null);
    }
    noteResolveFailures(...outcomes);
  };

  // Diverged (amber/orange) files for a remote project, from the cached sync
  // status — backs the toolbar count badge and the "Orange" list view. These are
  // exactly the files auto-sync refuses to touch (both sides changed), so they
  // need a human to pick a side.
  const syncMap = useSyncStore((s) => (projectId ? s.byProject[projectId] : undefined));
  const orangeFiles = useMemo(() => amberPaths(syncMap), [syncMap]);
  // The bulk take-a-side bar's files. "Exclude changed on both" (default on)
  // leaves out every file both sides edited, so a "…for all" never throws away
  // one side's edits of a true conflict; those are resolved row by row.
  const [excludeBothChanged, setExcludeBothChanged] = useState(true);
  const bulkFiles = useMemo(
    () => (excludeBothChanged ? withoutChangedOnBoth(syncMap, orangeFiles) : orangeFiles),
    [excludeBothChanged, syncMap, orangeFiles],
  );
  const newerSplit = useMemo(() => splitByNewerSide(syncMap, bulkFiles), [syncMap, bulkFiles]);
  // "Take the newer copy automatically" (`services::sync_take_newer`): the auto-sync
  // engine resolves a file both sides changed by the newer mtime, backing up the
  // other. Read whenever the orange view shows, so two surfaces agree.
  const takeNewer = useSyncStore((s) => (projectId ? s.takeNewerByProject[projectId] : undefined));
  const anyAutoSync = useMemo(() => Object.values(syncMap ?? {}).some((e) => e.auto), [syncMap]);
  useEffect(() => {
    if (!projectId || !active || view !== "orange") return;
    useSyncStore
      .getState()
      .loadTakeNewer(projectId)
      .catch(() => {});
  }, [projectId, active, view]);
  const deleteSplit = useMemo(() => splitByDeleteSide(syncMap, orangeFiles), [syncMap, orangeFiles]);
  // The true conflicts (both sides changed since the last sync), for "Hand to an agent".
  const conflictFiles = useMemo(() => bothChangedPaths(syncMap, orangeFiles), [syncMap, orangeFiles]);
  // NEW local-only files (never synced — the host has no copy). A separate list
  // from the amber one on purpose: these have nothing to merge and no remote
  // side to take, so their whole vocabulary is "upload" or "leave local".
  const newLocalFiles = useMemo(() => localNewPaths(syncMap), [syncMap]);
  // The local mirror root, to open an amber file's mirror copy for inspection.
  const mirrorRoot = resolveLocalMirror(project) ?? (projectDir ? `${projectDir}/mirror` : null);
  return {
    syncMap, orangeFiles, excludeBothChanged, setExcludeBothChanged, bulkFiles, newerSplit, takeNewer, anyAutoSync,
    deleteSplit, conflictFiles, newLocalFiles, mirrorRoot, orangeError, setOrangeError, noteResolveFailures,
    bulkPhase, runConfirmed,
  };
}

/** The Orange view: every file auto-sync refuses to touch, with the actions
 *  that take a side, finish a deletion or upload it. */
export function DivergedView({ diverged, projectId, project, remoteBlocked }: {
  diverged: ReturnType<typeof useProjectDiverged>;
  projectId: string | null;
  project: ProjectEntry | null;
  remoteBlocked: boolean;
}) {
  const t = useT();
  const {
    syncMap, orangeFiles, excludeBothChanged, setExcludeBothChanged, bulkFiles, newerSplit, takeNewer, anyAutoSync,
    deleteSplit, conflictFiles, newLocalFiles, mirrorRoot, orangeError, setOrangeError, noteResolveFailures,
    bulkPhase, runConfirmed,
  } = diverged;
  return (
    <div className="side-panel-scroll sp-list-view diverged-view" aria-busy={!!bulkPhase} style={{ flex: 1, overflowY: "auto" }}>
      {/* The title row: the view, how many files diverged, and the bulk
          "take the newer copy" (it was an icon in the group head). */}
      <div className="sp-toolbar">
        <SidePanelViewTitle view="orange" />
        {orangeFiles.length > 0 && (
          <span className="sp-toolbar-meta">{t(orangeFiles.length === 1 ? "projectFilesView.divergedFilesMetaOne" : "projectFilesView.divergedFilesMetaMany", { count: orangeFiles.length })}</span>
        )}
        {orangeFiles.length > 0 && (
          <span className="sp-toolbar-end">
            <button
              type="button"
              className="toolbar-btn toolbar-btn--sm orange-take-newer-all"
              aria-label={t("projectFilesView.takeNewerAllAria")}
              title={t("projectFilesView.takeNewerAllTitle")}
              disabled={remoteBlocked || !!bulkPhase || newerSplit.host.length + newerSplit.local.length === 0}
              onClick={() => {
                if (!projectId) return;
                void (async () => {
                  // ONE confirmation for both directions, naming each
                  // side's files: a second ask would only come up once the
                  // first transfer finished — minutes later, maybe over
                  // another project.
                  const ok = await confirmSyncTransfer({
                    projectId,
                    relPath: "",
                    isDir: true,
                    label: project?.name ?? projectId,
                    newer: newerSplit,
                    force: true,
                  });
                  if (ok)
                    await runConfirmed([
                      { op: "pull", relPaths: newerSplit.host },
                      { op: "push", relPaths: newerSplit.local },
                    ]);
                })();
              }}
            >
              <ArrowsHorizontalIcon /> {t("projectFilesView.takeNewerAllLabel")}
            </button>
            <UntestedTag id="projectFilesView.takeNewerAll" />
          </span>
        )}
      </div>
      <div className="orange-auto-row">
        <label className="tmux-scope-toggle" title={t("projectFilesView.takeNewerAutoTitle")}>
          <input
            type="checkbox"
            checked={takeNewer ?? false}
            disabled={!projectId || takeNewer === undefined}
            onChange={(e) => {
              if (!projectId) return;
              const on = e.target.checked;
              useSyncStore
                .getState()
                .setTakeNewer(projectId, on)
                .catch((err: unknown) =>
                  setOrangeError(t("projectFilesView.takeNewerAutoFailed", { error: String(err) })),
                );
            }}
          />
          {t("projectFilesView.takeNewerAuto")}
          <UntestedTag id="projectFilesView.takeNewerAuto" />
        </label>
      </div>
      {takeNewer && !anyAutoSync && (
        <p className="sp-note">{t("projectFilesView.takeNewerAutoNoAuto")}</p>
      )}
      {bulkPhase && (
        <p className="sp-note" role="status">
          {t(bulkPhase === "checking" ? "syncConfirm.checking" : "projectFilesPane.syncAllBusy")}
        </p>
      )}
      {orangeError && (
        <div className="project-files-sync-result" role="alert">
          <ErrorNote as="span" error={orangeError} />
          <button
            className="file-tree-up"
            onClick={() => setOrangeError(null)}
            title={t("common.close")}
            aria-label={t("common.close")}
          >
            <CloseIcon />
          </button>
        </div>
      )}
      {orangeFiles.length === 0 && newLocalFiles.length === 0 ? (
        <p className="sp-note">{t("projectFilesView.noDivergedFiles")}</p>
      ) : (
        <>
          {/* Bulk "…for all" resolution: take one side for every diverged
              file at once. Both are destructive to the losing side — and by
              definition every file here has content on BOTH sides — so each
              goes through the shared transfer confirmation, which names the
              losing files rather than only counting them. Icon buttons in
              the group's head (not a text button per row) so it stays one
              line. */}
          {orangeFiles.length > 0 && (
          <>
          <div className="sp-head orange-head">
            <span>{t("projectFilesView.divergedCount", { count: orangeFiles.length })}</span>
            <UntestedTag id="projectFilesView.3" />
            <div className="sp-head-end orange-file-actions">
              <button
                type="button"
                className="orange-file-act orange-file-act--icon orange-file-act--remote"
                aria-label={t("projectFilesView.takeRemoteAllAria")}
                title={t("projectFilesView.takeRemoteAllTitle")}
                disabled={remoteBlocked || !!bulkPhase || bulkFiles.length === 0}
                onClick={() => {
                  if (!projectId) return;
                  void (async () => {
                    const ok = await confirmSyncTransfer({
                      projectId,
                      direction: "pull",
                      relPath: "",
                      isDir: true,
                      label: project?.name ?? projectId,
                      relPaths: bulkFiles,
                      force: true,
                    });
                    if (ok) await runConfirmed([{ op: "pull", relPaths: bulkFiles }]);
                  })();
                }}
              >
                <ArrowDownIcon /> {t("projectFilesView.divergedBulkHost")}
              </button>
              <button
                type="button"
                className="orange-file-act orange-file-act--icon orange-file-act--local"
                aria-label={t("projectFilesView.keepLocalAllAria")}
                title={t("projectFilesView.keepLocalAllTitle")}
                disabled={remoteBlocked || !!bulkPhase || bulkFiles.length === 0}
                onClick={() => {
                  if (!projectId) return;
                  void (async () => {
                    const ok = await confirmSyncTransfer({
                      projectId,
                      direction: "push",
                      relPath: "",
                      isDir: true,
                      label: project?.name ?? projectId,
                      relPaths: bulkFiles,
                      force: true,
                    });
                    if (ok) await runConfirmed([{ op: "push", relPaths: bulkFiles }]);
                  })();
                }}
              >
                <ArrowUpIcon /> {t("projectFilesView.divergedBulkLocal")}
              </button>
              <SyncHandoffButton
                projectId={projectId}
                connected={!remoteBlocked}
                disabled={conflictFiles.length === 0 || !mirrorRoot}
                className="orange-file-act"
                label={t("syncHandoff.buttonCount", { count: conflictFiles.length })}
                title={t("syncHandoff.bulkTitle")}
                collect={(progress) =>
                  collectHandoffFiles({
                    projectId: projectId ?? "",
                    rels: conflictFiles,
                    mirrorRoot: mirrorRoot ?? "",
                    remotePath: project?.remote?.remote_path ?? "",
                    byPath: syncMap,
                    progress,
                  })
                }
              />
              <UntestedTag id="syncHandoff.panel" />
              <button
                type="button"
                className="orange-file-act orange-file-act--icon orange-file-act--delete"
                aria-label={t("projectFilesView.deleteAllAria")}
                title={t("projectFilesView.deleteAllTitle")}
                disabled={remoteBlocked || !!bulkPhase || deleteSplit.host.length + deleteSplit.local.length === 0}
                // Every row's 🗑 at once: each file deleted on one side loses
                // its surviving copy too. ONE confirmation for both sides, naming
                // the files whose last copy goes on each, like take-newer above:
                // a second ask would only come up once the first side's files were
                // gone, maybe over another project.
                onClick={() => {
                  if (!projectId) return;
                  const sides = (["host", "local"] as const).filter((side) => deleteSplit[side].length > 0);
                  void (async () => {
                    const ask = { projectId, relPath: "", isDir: true, label: project?.name ?? projectId };
                    const ok = await confirmSyncTransfer(
                      sides.length > 1
                        ? { ...ask, deletes: deleteSplit }
                        : { ...ask, deleteSide: sides[0], relPaths: deleteSplit[sides[0]] },
                    );
                    // A file that fails is counted; the other side still runs.
                    if (ok)
                      await runConfirmed([
                        { op: "delete_host", relPaths: deleteSplit.host },
                        { op: "delete_local", relPaths: deleteSplit.local },
                      ]);
                  })();
                }}
              >
                <TrashIcon />
              </button>
              <UntestedTag id="projectFilesView.deleteAll" />
            </div>
          </div>
          <label
            className="tmux-scope-toggle orange-bulk-exclude"
            title={t("projectFilesView.excludeBothChangedTitle")}
          >
            <input
              type="checkbox"
              checked={excludeBothChanged}
              onChange={(e) => setExcludeBothChanged(e.target.checked)}
            />
            {t("projectFilesView.excludeBothChanged")}
            <UntestedTag id="projectFilesView.excludeBothChanged" />
          </label>
          </>
          )}
          {orangeFiles.map((rel) => {
            const rowHostMtime = syncMap?.[rel]?.hostMtime;
            const rowLocalMtime = syncMap?.[rel]?.localMtime;
            const rowHostChecked = syncMap?.[rel]?.hostChecked ?? false;
            const rowHostDiverged = syncMap?.[rel]?.hostDiverged ?? false;
            const rowLocalDiverged = syncMap?.[rel]?.localDiverged ?? false;
            const mtimeCue = mtimeDivergenceCue(
              t,
              rowHostMtime,
              rowLocalMtime,
              rowHostDiverged,
              rowLocalDiverged,
              rowHostChecked,
            );
            // "Remote only" / "Local only": the other side has no file at
            // all, so the action that would act on it is a no-op — disable
            // it rather than leave a button that errors when clicked. What a
            // one-sided deletion gets INSTEAD is the 🗑 action below: the
            // arrows can only undo the deletion (restore the gone side from
            // the surviving copy), so without it a file deleted locally kept
            // resurrecting from the host however often it was deleted.
            const noHostFile = rowHostMtime == null;
            const noLocalFile = rowLocalMtime == null;
            // Which side a 🗑 would delete: the surviving copy of a file
            // deleted on exactly one side (`deleteSideOf`).
            const deleteSide = deleteSideOf(syncMap?.[rel]);
            // Deleted on BOTH sides since the last sync: nothing to
            // transfer, nothing to merge — the only sensible action left is
            // to stop tracking the entry.
            const goneBoth = noHostFile && noLocalFile;
            // The row's chip: which side moved, as a direction (the cue's
            // word is its title and the second line). Newer here: up;
            // newer on the host: down; only here (no host copy): plus;
            // only on the host (no local copy): down; both changed: B;
            // gone on both: D.
            const chip = goneBoth ? "D"
              : noHostFile ? "+"
              : noLocalFile ? "down"
              : rowHostDiverged && rowLocalDiverged ? "B"
              : rowHostDiverged ? "down"
              : rowLocalDiverged ? "up"
              : "=";
            const chipColor = chip === "B" ? "var(--warning)"
              : mtimeCue.tone === "remote" ? "var(--warning)"
              : mtimeCue.tone === "local" ? "var(--success)"
              : "var(--text-secondary)";
            return (
              <div key={rel} className="sp-row sp-row--two orange-file-row" title={rel}>
                <span className="sp-row-state">
                  <span className="sp-chip" style={{ color: chipColor }} title={mtimeCue.text}>
                    {chip === "up" ? <ArrowUpIcon /> : chip === "down" ? <ArrowDownIcon /> : chip === "+" ? <PlusIcon /> : chip}
                  </span>
                </span>
                <span className="sp-row-act" />
                <button
                  type="button"
                  className="sp-row-main orange-file-name"
                  disabled={!mirrorRoot || goneBoth}
                  title={mirrorRoot && !goneBoth ? t("projectFilesView.openFileTitle", { rel }) : rel}
                  onClick={() => {
                    if (!mirrorRoot) return;
                    const abs = `${mirrorRoot}/${rel}`;
                    // Open the diverged file in the three-way merge viewer
                    // (local mirror ⇄ merged ⇄ remote host, PyCharm-style), so
                    // the user can take changes from either side per block and
                    // resolve the divergence in one place.
                    openLinkedFile(undefined, dirname(abs), {
                      path: abs,
                      viewer: "syncmerge",
                      label: basename(abs),
                    });
                  }}
                >
                  <span className="sp-row-text">
                    <span className="sp-row-name">{rel}</span>
                    <span className="sp-row-sub">
                      <span
                        className={`orange-mtime-badge orange-mtime-badge--${mtimeCue.tone}`}
                        title={mtimeCue.title}
                      >
                        {mtimeCue.text}
                      </span>
                      {" · "}
                      {mtimeCue.title.split("\n").join(" · ")}
                    </span>
                  </span>
                </button>
            {goneBoth ? (
              <div className="sp-row-meta orange-file-actions">
                {/* Deselecting drops the row to state "none" immediately and
                    stops tracking; the manifest keeps an inert unselected
                    marker (the backend prune only runs for entries still
                    selected). No transfer, nothing deleted. */}
                <button
                  type="button"
                  className="orange-file-act"
                  title={t(
                    rowHostChecked
                      ? "projectFilesView.forgetFileTitle"
                      : "projectFilesView.forgetFileUncheckedTitle",
                  )}
                  onClick={() => {
                    if (!projectId) return;
                    void (async () => {
                      setOrangeError(null);
                      try {
                        await useSyncStore.getState().markSelected(projectId, [rel], false, false);
                      } catch (e) {
                        setOrangeError(String(e));
                      }
                    })();
                  }}
                >
                  {t("projectFilesView.forgetFile")}
                </button>
              </div>
            ) : (
            <div className="sp-row-meta orange-file-actions">
              <button
                type="button"
                className="orange-file-act orange-file-act--icon orange-file-act--remote"
                aria-label={t("projectFilesView.takeRemoteAria")}
                title={t(noHostFile ? "projectFilesView.noRemoteCopyTitle" : "projectFilesView.takeRemoteTitle")}
                disabled={remoteBlocked || noHostFile}
                // Per-row take-a-side: the other side's copy of this file is
                // gone the moment it runs, and this row exists precisely
                // because both sides hold something. Ask, naming the file.
                onClick={() => {
                  if (!projectId) return;
                  void (async () => {
                    const ok = await confirmSyncTransfer({
                      projectId,
                      direction: "pull",
                      relPath: rel,
                      isDir: false,
                      label: basename(rel) || rel,
                      force: true,
                    });
                    if (!ok) return;
                    setOrangeError(null);
                    try {
                      await useSyncStore.getState().pull(projectId, rel);
                    } catch (e) {
                      setOrangeError(String(e));
                    }
                  })();
                }}
              >
                <ArrowDownIcon />
              </button>
              <button
                type="button"
                className="orange-file-act orange-file-act--icon orange-file-act--local"
                aria-label={t("projectFilesView.keepLocalAria")}
                title={t(noLocalFile ? "projectFilesView.noLocalCopyTitle" : "projectFilesView.keepLocalTitle")}
                disabled={remoteBlocked || noLocalFile}
                onClick={() => {
                  if (!projectId) return;
                  void (async () => {
                    const ok = await confirmSyncTransfer({
                      projectId,
                      direction: "push",
                      relPath: rel,
                      isDir: false,
                      label: basename(rel) || rel,
                      force: true,
                    });
                    if (!ok) return;
                    setOrangeError(null);
                    try {
                      const why = pushFailure(await useSyncStore.getState().push(projectId, rel, true));
                      if (why) setOrangeError(why);
                    } catch (e) {
                      setOrangeError(String(e));
                    }
                  })();
                }}
              >
                <ArrowUpIcon />
              </button>
              {deleteSide && (
                <button
                  type="button"
                  className="orange-file-act orange-file-act--icon orange-file-act--delete"
                  aria-label={t(
                    deleteSide === "host"
                      ? "projectFilesView.deleteHostAria"
                      : "projectFilesView.deleteLocalAria",
                  )}
                  title={t(
                    deleteSide === "host"
                      ? "projectFilesView.deleteHostTitle"
                      : "projectFilesView.deleteLocalTitle",
                  )}
                  disabled={remoteBlocked}
                  // Complete the deletion instead of undoing it: delete the
                  // surviving copy on the other side. Destroys the file's
                  // LAST copy anywhere, so it goes through the shared sync
                  // confirm dialog's delete variant, which says exactly that.
                  onClick={() => {
                    if (!projectId) return;
                    void (async () => {
                      const ok = await confirmSyncTransfer({
                        projectId,
                        deleteSide,
                        relPath: rel,
                        isDir: false,
                        label: basename(rel) || rel,
                      });
                      if (!ok) return;
                      setOrangeError(null);
                      try {
                        await useSyncStore
                          .getState()
                          .applyDelete(projectId, rel, deleteSide);
                      } catch (e) {
                        setOrangeError(String(e));
                      }
                    })();
                  }}
                >
                  <TrashIcon />
                </button>
              )}
            </div>
            )}
              </div>
            );
          })}
          {/* NEW local-only files: exist in the mirror, never synced, so
              the host has no copy. A section of its own rather than rows in
              the amber list above, because the vocabulary differs — nothing
              to merge, no remote side to take, no deletion to complete; the
              whole offer is "upload" (or leave it local). Without this
              section such a file was invisible everywhere: the remote tree
              lists the host's readdir, and the amber list only knows files
              the manifest has seen. */}
          {newLocalFiles.length > 0 && (
            <>
              <div className="sp-head orange-head">
                <span>{t("projectFilesView.newLocalCount", { count: newLocalFiles.length })}</span>
                <UntestedTag id="projectFilesView.4" />
                <div className="sp-head-end orange-file-actions">
                  <button
                    type="button"
                    className="orange-file-act orange-file-act--icon orange-file-act--local"
                    aria-label={t("projectFilesView.uploadNewAllAria")}
                    title={t("projectFilesView.uploadNewAllTitle")}
                    disabled={remoteBlocked}
                    onClick={() => {
                      if (!projectId) return;
                      void (async () => {
                        const ok = await confirmSyncTransfer({
                          projectId,
                          direction: "push",
                          relPath: "",
                          isDir: true,
                          label: project?.name ?? projectId,
                          relPaths: newLocalFiles,
                          newFiles: true,
                        });
                        if (!ok) return;
                        setOrangeError(null);
                        noteResolveFailures(
                          // Unforced, as the confirmation was asked: a copy that
                          // appeared on the host since is skipped, never overwritten.
                          await useSyncStore.getState().resolveAll(projectId, newLocalFiles, "local", false),
                        );
                      })();
                    }}
                  >
                    <ArrowUpIcon />
                  </button>
                </div>
              </div>
              {newLocalFiles.map((rel) => (
                <div key={rel} className="sp-row orange-file-row" title={rel}>
                  <span className="sp-row-state">
                    <span className="sp-chip" title={t("projectFilesView.newLocalChipTitle")}><PlusIcon /></span>
                  </span>
                  <span className="sp-row-act" />
                  <button
                    type="button"
                    className="sp-row-main orange-file-name"
                    disabled={!mirrorRoot}
                    title={
                      mirrorRoot
                        ? t("projectFilesView.openFileTitle", { rel })
                        : rel
                    }
                    onClick={() => {
                      if (!mirrorRoot) return;
                      const abs = `${mirrorRoot}/${rel}`;
                      // Plain open (no merge viewer): there is no host copy
                      // to merge against — this is just the local file.
                      openLinkedFile(undefined, dirname(abs), {
                        path: abs,
                        viewer: viewerForPath(abs),
                        label: basename(abs),
                      });
                    }}
                  >
                    <span className="sp-row-name">{rel}</span>
                  </button>
                  <div className="sp-row-meta orange-file-actions">
                    <button
                      type="button"
                      className="orange-file-act orange-file-act--icon orange-file-act--local"
                      aria-label={t("projectFilesView.uploadNewAria")}
                      title={t("projectFilesView.uploadNewTitle")}
                      disabled={remoteBlocked}
                      onClick={() => {
                        if (!projectId) return;
                        void (async () => {
                          const ok = await confirmSyncTransfer({
                            projectId,
                            direction: "push",
                            relPath: rel,
                            isDir: false,
                            label: basename(rel) || rel,
                            newFiles: true,
                          });
                          if (!ok) return;
                          setOrangeError(null);
                          try {
                            const result = await useSyncStore.getState().push(projectId, rel);
                            const why = pushFailure(result);
                            if (why) setOrangeError(why);
                            // Unforced: a copy that appeared on the host since blocks it.
                            else if (result?.conflicts?.length)
                              setOrangeError(t("projectFilesPane.syncSkipped", { count: result.conflicts.length }));
                          } catch (e) {
                            setOrangeError(String(e));
                          }
                        })();
                      }}
                    >
                      <ArrowUpIcon />
                    </button>
                  </div>
                </div>
              ))}
            </>
          )}
        </>
      )}
      {projectId && project?.remote && (
        <SyncHostOnlyFiles
          projectId={projectId}
          label={project.name ?? projectId}
          remoteBlocked={remoteBlocked}
          syncMap={syncMap}
        />
      )}
    </div>
  );
}
