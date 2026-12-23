import { useEffect, useState } from "react";
import { useT } from "../../lib/i18n";
import { hpcGuardRefusal, withHpcConfirm } from "../../lib/remote/hpc/hpcGuard";
import { basename } from "../../lib/paths";
import { outcomeText, splitHostOnlyByStanding } from "../../lib/remote/divergedRows";
import {
  answeredWithin,
  useSyncStore,
  type HostNewFile,
  type HostNewScan,
  type SyncEntryStatus,
  type SyncResolveOutcome,
} from "../../stores/remote/sync";
import { confirmSyncTransfer } from "../../stores/remote/syncConfirm";
import { ErrorNote } from "../common/ErrorNote";
import { ArrowDownIcon, SearchIcon, TrashIcon } from "../common/icons/Icon";
import { UntestedTag } from "../common/UntestedTag";

/** How long the scan after a yes may take: it walks the whole project on the host. */
const RESCAN_LIMIT_MS = 600_000;

/** One project's list, and what is under way or was last reported for it. */
interface Section {
  scan: HostNewScan | null;
  busy: "scanning" | "moving" | null;
  error: string | null;
}
const EMPTY: Section = { scan: null, busy: null, error: null };

/**
 * The diverged view's **remote-only** section: files the host holds that the
 * local mirror never had. The amber list only knows files the manifest has
 * seen and the local-new list only walks the mirror, so nothing else ever
 * names them. Finding them is a recursive host walk (`sync_scan_host_new`), so
 * it runs on the button, never on the status refresh — and on a host tagged
 * HPC only after the guard dialog. The result is a snapshot: a pulled file
 * leaves it once the status lists it, a deleted one as soon as it is gone, and a
 * confirmed act scans again before it touches a file.
 */
export function SyncHostOnlyFiles({
  projectId,
  label,
  remoteBlocked,
  syncMap,
}: {
  projectId: string;
  label: string;
  remoteBlocked: boolean;
  syncMap: Record<string, SyncEntryStatus> | undefined;
}) {
  const t = useT();
  // Kept per project: a scan or an act can outlast the project shown, and what
  // it finds and says belongs to its own.
  const [sections, setSections] = useState<Record<string, Section>>({});
  const { scan, busy, error } = sections[projectId] ?? EMPTY;
  const patch = (change: Partial<Section>) =>
    setSections((all) => ({ ...all, [projectId]: { ...(all[projectId] ?? EMPTY), ...change } }));

  // A list is not kept for when its project is shown again.
  useEffect(
    () => () =>
      setSections((all) => ({ ...all, [projectId]: { ...EMPTY, busy: all[projectId]?.busy ?? null } })),
    [projectId],
  );

  // A pulled file gets a manifest entry (and its own row elsewhere, if any).
  const files = (scan?.files ?? []).filter((f) => !syncMap?.[f.relPath]);

  const runScan = async () => {
    patch({ busy: "scanning", error: null });
    try {
      patch({
        scan: await withHpcConfirm((confirmed) =>
          useSyncStore.getState().scanHostNew(projectId, confirmed),
        ),
      });
    } catch (e) {
      // A declined HPC confirmation is an answer, not an error.
      if (!hpcGuardRefusal(e)) patch({ error: String(e) });
    } finally {
      patch({ busy: null });
    }
  };

  /**
   * Run a confirmed act on the files that still stand. The yes was about `shown`,
   * and the status knows none of them, so the host is scanned again first
   * (`splitHostOnlyByStanding`); no answer from it is no licence. The new scan
   * becomes the list, so asking again is about the files as they are now.
   */
  const runConfirmed = async (
    op: "pull" | "delete_host",
    shown: HostNewFile[],
    act: (relPaths: string[]) => Promise<SyncResolveOutcome & { failedPaths?: string[] }>,
  ) => {
    patch({ busy: "scanning", error: null });
    const outcomes: SyncResolveOutcome[] = [];
    const notChecked = (count: number, why = t("projectFilesView.hostNotChecked")) =>
      outcomes.push({ failed: count, firstError: why });
    try {
      let now: HostNewScan | null = null;
      try {
        now = await withHpcConfirm((confirmed) =>
          answeredWithin(useSyncStore.getState().scanHostNew(projectId, confirmed), RESCAN_LIMIT_MS),
        );
        if (!now) notChecked(shown.length);
      } catch (e) {
        notChecked(shown.length, hpcGuardRefusal(e) ? undefined : String(e));
      }
      if (!now) return;
      const { standing, moved, unchecked } = splitHostOnlyByStanding(op, shown, now);
      if (moved.length > 0) outcomes.push({ failed: 0, firstError: null, moved: moved.length });
      if (unchecked.length > 0) notChecked(unchecked.length);
      patch({ scan: now, busy: "moving" });
      if (standing.length === 0) return;
      const outcome = await act(standing);
      outcomes.push(outcome);
      if (!outcome.failedPaths) return;
      const kept = new Set(outcome.failedPaths);
      const gone = new Set(standing.filter((rel) => !kept.has(rel)));
      patch({ scan: { ...now, files: now.files.filter((f) => !gone.has(f.relPath)) } });
    } finally {
      patch({ busy: null, error: outcomeText(t, outcomes) });
    }
  };

  /** What both confirmations say of the files they are about. */
  const about = (shown: HostNewFile[]) => {
    const paths = shown.map((f) => f.relPath);
    const one = paths.length === 1;
    return {
      projectId,
      relPath: one ? paths[0] : "",
      isDir: !one,
      label: one ? basename(paths[0]) || paths[0] : label,
      relPaths: one ? undefined : paths,
    };
  };

  const pull = async (shown: HostNewFile[]) => {
    if (!(await confirmSyncTransfer({ ...about(shown), direction: "pull" }))) return;
    await runConfirmed("pull", shown, (rels) => useSyncStore.getState().resolveAll(projectId, rels, "host"));
  };

  const remove = async (shown: HostNewFile[]) => {
    if (!(await confirmSyncTransfer({ ...about(shown), deleteSide: "host", hostOnly: true }))) return;
    await runConfirmed("delete_host", shown, (rels) => useSyncStore.getState().applyDeleteAll(projectId, rels, "host"));
  };

  return (
    <>
      <div className="sp-head orange-head">
        <span>
          {busy
            ? t(busy === "scanning" ? "projectFilesView.scanningHost" : "projectFilesPane.syncAllBusy")
            : scan
              ? files.length > 0
                ? t("projectFilesView.hostOnlyCount", { count: files.length })
                : t("projectFilesView.hostOnlyNone")
              : t("projectFilesView.scanHost")}
        </span>
        <UntestedTag id="syncHostOnlyFiles.scan" />
        <div className="sp-head-end orange-file-actions">
          <button
            type="button"
            className="orange-file-act orange-file-act--icon"
            aria-label={t("projectFilesView.scanHost")}
            title={t("projectFilesView.scanHostTitle")}
            disabled={remoteBlocked || !!busy}
            onClick={() => void runScan()}
          >
            <SearchIcon />
          </button>
          {files.length > 0 && (
            <>
              <button
                type="button"
                className="orange-file-act orange-file-act--icon orange-file-act--remote"
                aria-label={t("projectFilesView.pullHostOnlyAllAria")}
                title={t("projectFilesView.pullHostOnlyAllTitle")}
                disabled={remoteBlocked || !!busy}
                onClick={() => void pull(files)}
              >
                <ArrowDownIcon />
              </button>
              <button
                type="button"
                className="orange-file-act orange-file-act--icon orange-file-act--delete"
                aria-label={t("projectFilesView.deleteHostOnlyAllAria")}
                title={t("projectFilesView.deleteHostOnlyAllTitle")}
                disabled={remoteBlocked || !!busy}
                onClick={() => void remove(files)}
              >
                <TrashIcon />
              </button>
            </>
          )}
        </div>
      </div>
      {scan?.truncated && (
        <p className="sp-note">
          {t("projectFilesView.hostOnlyTruncated")}
        </p>
      )}
      {error && <ErrorNote className="project-files-sync-result" role="alert" error={error} />}
      {files.map((f) => (
        <div key={f.relPath} className="sp-row orange-file-row" title={f.relPath}>
          <span className="sp-row-state">
            <span className="sp-chip" title={t("projectFilesView.hostOnlyChipTitle")}>H</span>
          </span>
          <span className="sp-row-act" />
          <span className="sp-row-main">
            <span className="sp-row-name">{f.relPath}</span>
          </span>
          <div className="sp-row-meta orange-file-actions">
            <button
              type="button"
              className="orange-file-act orange-file-act--icon orange-file-act--remote"
              aria-label={t("projectFilesView.pullHostOnlyAria")}
              title={t("projectFilesView.pullHostOnlyTitle")}
              disabled={remoteBlocked || !!busy}
              onClick={() => void pull([f])}
            >
              <ArrowDownIcon />
            </button>
            <button
              type="button"
              className="orange-file-act orange-file-act--icon orange-file-act--delete"
              aria-label={t("projectFilesView.deleteHostOnlyAria")}
              title={t("projectFilesView.deleteHostOnlyTitle")}
              disabled={remoteBlocked || !!busy}
              onClick={() => void remove([f])}
            >
              <TrashIcon />
            </button>
          </div>
        </div>
      ))}
    </>
  );
}
