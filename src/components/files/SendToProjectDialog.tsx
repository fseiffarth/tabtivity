import { useModalFocus } from "../../hooks/useModalFocus";
import { useCallback, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useTauriListener } from "../../hooks/useTauriListener";
import { useProjectsStore } from "../../stores/projects";
import { type ProjectEntry } from "../../types";
import { isHostPinned } from "../../lib/projectTabHost";
import { type FileEntry } from "../../lib/viewers/fileUtils";
import { formatBytes } from "../../lib/formatBytes";
import { destLabelFor, destRootFor, loadLastSendTarget, saveLastSendTarget } from "../../lib/projects/sendToProject";
import { useT } from "../../lib/i18n";
import { ArrowLeftIcon, ArrowUpIcon, CheckIcon, CloseIcon, FolderIcon, GlobeIcon } from "../common/icons/Icon";
import { ErrorNote } from "../common/ErrorNote";
import { UntestedTag } from "../common/UntestedTag";
import { dirname } from "../../lib/paths";

/** The item being sent — always a LOCAL absolute path (the dialog is only opened
 *  for local file-tree rows, so `import_external_file` can read it as an ordinary
 *  filesystem source). */
export interface SendSource {
  path: string;
  name: string;
  isDir: boolean;
}

interface Props {
  source: SendSource;
  /** The project the file is being sent FROM. Not excluded from the list — a copy
   *  into another folder of the same project is valid — but the source project's
   *  own folder is a common destination, so it's kept selectable. */
  fromProjectId?: string | null;
  onClose: () => void;
}

/** One `import-progress` event: how far the copy with this `id` has come.
 *  Totals of 0 mean the source could not be counted. */
interface ImportProgress {
  id: string;
  filesDone: number;
  filesTotal: number;
  bytesDone: number;
  bytesTotal: number;
}

/** Whole percent by size, by file count for a folder of empty files, or `null`
 *  while nothing is known. */
function percentOf(p: ImportProgress | null): number | null {
  if (!p) return null;
  const [done, total] = p.bytesTotal > 0 ? [p.bytesDone, p.bytesTotal] : [p.filesDone, p.filesTotal];
  return total > 0 ? Math.min(100, Math.floor((done / total) * 100)) : null;
}

/**
 * "Send to project" — the file-tree right-click flow that copies a file (or
 * folder) into another project. Two steps: pick one of the active projects, then
 * browse the folders inside it (project-confined via `list_dir`, so the browse
 * cannot escape the project) and confirm. The chosen project + folder are
 * remembered for next time (`lib/projects/sendToProject`). The copy is non-destructive —
 * the source stays put and a name collision keeps both (`import_external_file`
 * appends " (n)").
 */
export function SendToProjectDialog({ source, fromProjectId, onClose }: Props) {
  const t = useT();
  const projects = useProjectsStore((s) => s.projects);
  const last = useMemo(() => loadLastSendTarget(), []);

  // Active projects (the pill strip's own definition), last-used floated to the
  // top, then alphabetical — a stable order the eye can rely on.
  const active = useMemo(() => {
    return projects
      .filter((p) => p.status !== "inactive")
      .slice()
      .sort((a, b) => {
        if (last) {
          if (a.id === last.projectId && b.id !== last.projectId) return -1;
          if (b.id === last.projectId && a.id !== last.projectId) return 1;
        }
        return a.name.localeCompare(b.name);
      });
  }, [projects, last]);

  const [phase, setPhase] = useState<"project" | "folder" | "done">("project");
  const [selected, setSelected] = useState<ProjectEntry | null>(null);
  const [rel, setRel] = useState("");
  const [listing, setListing] = useState<FileEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [finalRel, setFinalRel] = useState("");
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  /** The running copy's id, so another window's copy is not shown here. */
  const progressId = useRef<string | null>(null);
  const [stop, setStop] = useState<"asked" | "stopped" | null>(null);
  const stopAsked = useRef(false);
  const percent = percentOf(progress);

  useTauriListener(
    () =>
      listen<ImportProgress>("import-progress", (e) => {
        if (e.payload.id === progressId.current) setProgress(e.payload);
      }),
    [],
  );

  // Escape closes, mirroring the app's other modals.
  const modalRef = useModalFocus(onClose);

  const loadFolder = useCallback(
    (project: ProjectEntry, target: string) => {
      const dir = destRootFor(project);
      if (!dir) {
        setError(t("sendToProject.noLocalRoot"));
        return;
      }
      setLoading(true);
      setError(null);
      invoke<FileEntry[]>("list_dir", { projectDir: dir, relPath: target })
        .then((items) => {
          setListing(items.filter((i) => i.is_dir));
          setRel(target);
        })
        .catch((e) => {
          // A remembered folder can be gone by the time we send there again; fall
          // back to the project root rather than stranding the browse on an error.
          if (target !== "") {
            loadFolder(project, "");
            return;
          }
          setError(String(e));
        })
        .finally(() => setLoading(false));
    },
    [t],
  );

  const pickProject = useCallback(
    (project: ProjectEntry) => {
      setSelected(project);
      setPhase("folder");
      // Seed at the remembered folder only when re-sending to the same project.
      const seed = last && last.projectId === project.id ? last.destRel : "";
      loadFolder(project, seed);
    },
    [last, loadFolder],
  );

  const doCopy = useCallback(() => {
    if (!selected) return;
    const dir = destRootFor(selected);
    if (!dir) return;
    const id = crypto.randomUUID();
    progressId.current = id;
    setProgress(null);
    stopAsked.current = false;
    setStop(null);
    setBusy(true);
    setError(null);
    invoke<string>("import_external_file", {
      projectDir: dir,
      sourcePath: source.path,
      destRel: rel,
      replace: false,
      progressId: id,
    })
      .then((landed) => {
        saveLastSendTarget({ projectId: selected.id, destRel: rel });
        setFinalRel(landed);
        setPhase("done");
      })
      .catch((e) => {
        setStop(stopAsked.current ? "stopped" : null);
        if (!stopAsked.current) setError(String(e));
      })
      .finally(() => {
        progressId.current = null;
        setBusy(false);
      });
  }, [selected, rel, source.path]);

  const stopCopy = () => {
    if (!progressId.current) return;
    stopAsked.current = true;
    setStop("asked");
    void invoke("import_cancel", { progressId: progressId.current }).catch((e) => {
      stopAsked.current = false;
      setStop(null);
      setError(String(e));
    });
  };

  const relLabel = rel || t("sendToProject.projectRoot");

  return createPortal(
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        ref={modalRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        className="settings-dialog folder-picker-dialog send-to-project-dialog"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="settings-title-row">
          <h2>{t("sendToProject.title")}</h2>
          <button aria-label={t("common.close")} type="button" className="dialog-close-btn" onClick={onClose}><CloseIcon /></button>
        </div>

        <div className="dialog-scroll">
          <p className="settings-help send-to-project-source" title={source.path}>
            {t("sendToProject.sourceLabel")} <strong>{source.name}</strong>
          </p>

          {phase === "project" && (
            <>
              <p className="settings-help">{t("sendToProject.pickProject")}</p>
              <div className="folder-picker-list">
                {active.length === 0 ? (
                  <p className="settings-help">{t("sendToProject.noProjects")}</p>
                ) : (
                  active.map((p) => {
                    const disabled = !destRootFor(p);
                    const onHost = isHostPinned(p);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className="folder-picker-item send-to-project-item"
                        disabled={disabled}
                        title={disabled ? t("sendToProject.remoteUnsupported") : destLabelFor(p)}
                        onClick={() => pickProject(p)}
                      >
                        <span className="folder-picker-icon">{p.remote ? <GlobeIcon /> : <FolderIcon />}</span>
                        <span className="folder-picker-name">{p.name}</span>
                        {p.id === fromProjectId && (
                          <span className="send-to-project-tag">{t("sendToProject.thisProject")}</span>
                        )}
                        {last?.projectId === p.id && (
                          <span className="send-to-project-tag">{t("sendToProject.lastUsed")}</span>
                        )}
                        {onHost && <UntestedTag id="sendToProject.remoteOnly" />}
                      </button>
                    );
                  })
                )}
              </div>
              {error && <ErrorNote className="settings-help folder-picker-error" as="p" error={error} />}
            </>
          )}

          {phase === "folder" && selected && (
            <>
              <div className="folder-picker-nav">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setPhase("project")}
                  title={t("sendToProject.changeProject")}
                >
                  <ArrowLeftIcon /> {t("common.back")}
                </button>
                <button
                  type="button"
                  disabled={busy || rel === ""}
                  onClick={() => loadFolder(selected, dirname(rel))}
                  title={t("folderPicker.upOneFolder")}
                >
                  <ArrowUpIcon /> {t("folderPicker.up")}
                </button>
                <span className="folder-picker-cur" title={`${selected.name}/${rel}`}>
                  {selected.name} / {relLabel}
                </span>
              </div>

              <div className="folder-picker-list">
                {loading && !listing ? (
                  <p className="settings-help">{t("common.loading")}</p>
                ) : listing && listing.length === 0 ? (
                  <p className="settings-help">{t("folderPicker.noSubfolders")}</p>
                ) : (
                  listing?.map((entry) => (
                    <button
                      key={entry.path}
                      type="button"
                      className="folder-picker-item send-to-project-item"
                      disabled={busy}
                      onClick={() => loadFolder(selected, rel ? `${rel}/${entry.name}` : entry.name)}
                      title={entry.path}
                    >
                      <span className="folder-picker-icon"><FolderIcon /></span>
                      <span className="folder-picker-name">{entry.name}</span>
                    </button>
                  ))
                )}
              </div>

              {error && <ErrorNote className="settings-help folder-picker-error" as="p" error={error} />}

              {stop === "stopped" && <p className="settings-help" role="status">{t("sendToProject.stopped")}</p>}

              {busy && (
                <div className="send-to-project-progress">
                  <div
                    className="send-to-project-bar"
                    role="progressbar"
                    aria-label={t("sendToProject.copying")}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={percent ?? undefined}
                  >
                    <div
                      className={`send-to-project-bar-fill${percent == null ? " indeterminate" : ""}`}
                      style={percent != null ? { width: `${percent}%` } : undefined}
                    />
                  </div>
                  <p className="settings-help">
                    {!progress
                      ? t("sendToProject.counting")
                      : percent == null
                        ? formatBytes(progress.bytesDone)
                        : t("sendToProject.progress", {
                            done: formatBytes(progress.bytesDone),
                            total: formatBytes(progress.bytesTotal),
                            files: progress.filesDone,
                            filesTotal: progress.filesTotal,
                          })}
                    <UntestedTag id="sendToProject.progress" />
                  </p>
                  <p className="settings-help">{t("sendToProject.closeHint")}</p>
                </div>
              )}

              <div className="folder-picker-actions">
                <button type="button" onClick={onClose}>{t(busy ? "common.close" : "common.cancel")}</button>
                {busy ? (
                  <button type="button" disabled={stop === "asked"} onClick={stopCopy}>
                    {t(stop === "asked" ? "sendToProject.stopping" : "sendToProject.stop")}
                  </button>
                ) : (
                  <button type="button" className="primary" onClick={doCopy}>{t("sendToProject.copyHere")}</button>
                )}
              </div>
            </>
          )}

          {phase === "done" && selected && (
            <>
              <div className="send-to-project-done">
                <p className="send-to-project-done-title"><CheckIcon /> {t("sendToProject.successTitle")}</p>
                <p className="settings-help">
                  {t("sendToProject.successBody", {
                    name: source.name,
                    dest: `${selected.name} / ${finalRel}`,
                  })}
                </p>
              </div>
              <div className="folder-picker-actions">
                <button type="button" className="primary" onClick={onClose}>
                  {t("common.close")}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
