import { useModalFocus } from "../../hooks/useModalFocus";
import { useTauriListener } from "../../hooks/useTauriListener";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { Toggle } from "../common/Toggle";
import { UntestedTag } from "../common/UntestedTag";
import { formatBytes } from "../../lib/formatBytes";
import { useT, type TranslationKey } from "../../lib/i18n";
import type {
  BoxExportPreview,
  ExportPreview,
  ExportSetProgress,
  ExportSetReport,
  ProjectEntry,
} from "../../types";
import { useProjectsStore } from "../../stores/projects";
import { useBoxesStore } from "../../stores/boxes";
import { useRemoteStatusStore } from "../../stores/remote/remoteStatus";
import { isHostPinned } from "../../lib/projectTabHost";
import { ErrorNote } from "../common/ErrorNote";
import { NAMES } from "../../lib/brand";
import { CloseIcon } from "../common/icons/Icon";
import { categoryColor, projectCategories } from "../../lib/theme/categoryColor";
import { hasTag, tagCounts } from "../../../shared/projectTags";
import { isServerClient } from "../../lib/transport/linkState";

/** The box section's measurement: pending, measured, or why it could not be. */
type BoxMeasure = { preview?: BoxExportPreview; error?: string };

/** A row's measurement: pending, measured, or why it could not be. */
type Measure = { preview?: ExportPreview; error?: string };

/** The save dialog's name for a set: `projects-YYYY-MM-DD.<ext>` (UTC, like
 *  the single bundle's). */
export function suggestedSetName(now = new Date()): string {
  return `projects-${now.toISOString().slice(0, 10)}.${NAMES.exportExtension}`;
}

/** Bytes one measured project carries under the shared switches. */
export function setRowBytes(
  preview: ExportPreview,
  opts: { includeFiles: boolean; includeGit: boolean; skipRebuildable: boolean; includeAgentHistory: boolean },
): number {
  const history = opts.includeAgentHistory ? preview.agentHistoryBytes : 0;
  // A remote-only project's tree comes from the host and is not measured here.
  if (preview.blocked || preview.remoteOnly || !opts.includeFiles) return history;
  const missing = preview.remote ? preview.mirrorMissing : preview.directoryMissing;
  if (missing) return history;
  return (
    preview.bytes +
    (opts.includeGit ? preview.gitBytes : 0) +
    (opts.skipRebuildable ? 0 : preview.rebuildableBytes) +
    history
  );
}

/** Bytes the box's own state carries under the shared switches: its folder
 *  follows Project files, its conversations the agent-conversations switch
 *  (its tabs are small and not counted, as a project's are not). */
export function boxPartBytes(
  preview: BoxExportPreview,
  opts: { includeFiles: boolean; includeAgentHistory: boolean },
): number {
  return (
    (opts.includeFiles && preview.hasFolder ? preview.folderBytes : 0) +
    (opts.includeAgentHistory ? preview.agentHistoryBytes : 0)
  );
}

/**
 * "Export projects…" — several projects into one project-set file
 * (`commands::project_transfer::set`): one whole `.tabtivityproj` per project
 * inside, each exactly what "Export project…" writes, imported one by one by
 * the same "Import Project File".
 *
 * The switches are shared by every project; what one project alone can choose
 * (single rebuildable folders, a mirrored project's host copy) stays in the
 * single export. A ticked project is measured right away, one at a time, so
 * the estimate is a number before anything is written.
 *
 * With `boxId` it is "Export box…" (the box pill's menu): the same dialog with
 * the box's members preticked and a box section — its folder files, tabs and
 * agent conversations — that rides the same switches. The set then also
 * records the box, which an import can recreate (`set::SetBoxRecord`).
 *
 * With `tag` it is "Export projects tagged …" (the tag filter's pill, the tag
 * manager): the projects carrying the tag preticked. Either way the tag chips
 * above the list tick (or, all ticked, untick) every project with a tag. Tags
 * themselves ride in each project's bundle (`categories`), so an import
 * brings them back.
 */
export function ProjectSetExportDialog({
  onClose,
  boxId,
  tag,
}: {
  onClose: () => void;
  boxId?: string;
  tag?: string;
}) {
  const t = useT();
  const modalRef = useModalFocus(onClose);
  const projects = useProjectsStore((s) => s.projects);
  const connected = useRemoteStatusStore((s) => s.byProject);
  const box = useBoxesStore((s) => (boxId ? s.boxes.find((b) => b.id === boxId) : undefined));
  const boxName = box?.name ?? "";

  // A box's members in the box's own order, those still registered.
  const [picked, setPicked] = useState<string[]>(() => {
    if (tag) return projects.filter((p) => hasTag(projectCategories(p), tag)).map((p) => p.id);
    if (!boxId) return [];
    const known = new Set(projects.map((p) => p.id));
    return (box?.member_ids ?? []).filter((id) => known.has(id));
  });
  const [measured, setMeasured] = useState<Record<string, Measure>>({});
  const [boxMeasure, setBoxMeasure] = useState<BoxMeasure>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<ExportSetProgress | null>(null);
  const [report, setReport] = useState<ExportSetReport | null>(null);

  const [includeFiles, setIncludeFiles] = useState(true);
  const [includeGit, setIncludeGit] = useState(true);
  const [skipRebuildable, setSkipRebuildable] = useState(true);
  const [includeSession, setIncludeSession] = useState(true);
  // Off unless asked: a transcript holds whatever the agents read or printed.
  const [includeAgentHistory, setIncludeAgentHistory] = useState(false);

  const pickedSet = useMemo(() => new Set(picked), [picked]);
  const byId = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const hostUp = (id: string) => connected[id]?.ssh === "connected";

  const toggle = (id: string) =>
    setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  // Tick by tag: every tag in use, with the projects carrying it.
  const tagRows = useMemo(() => tagCounts(projects.map((p) => projectCategories(p))), [projects]);
  const taggedIds = (name: string) => projects.filter((p) => hasTag(projectCategories(p), name)).map((p) => p.id);
  const allTicked = (name: string) => {
    const ids = taggedIds(name);
    return ids.length > 0 && ids.every((id) => pickedSet.has(id));
  };
  const toggleTag = (name: string) => {
    const ids = taggedIds(name);
    setPicked((prev) =>
      allTicked(name) ? prev.filter((id) => !ids.includes(id)) : [...prev, ...ids.filter((id) => !prev.includes(id))],
    );
  };

  // Measure the ticked projects one at a time: each preview walks a whole tree.
  const next = picked.find((id) => !measured[id]);
  useEffect(() => {
    if (!next) return;
    let alive = true;
    invoke<ExportPreview>("preview_project_export", { projectId: next })
      .then((preview) => alive && setMeasured((m) => ({ ...m, [next]: { preview } })))
      .catch((e) => alive && setMeasured((m) => ({ ...m, [next]: { error: String(e) } })));
    return () => {
      alive = false;
    };
  }, [next]);

  // The box's own parts are measured once; the switches only dim them.
  useEffect(() => {
    if (!boxId) return;
    let alive = true;
    invoke<BoxExportPreview>("preview_box_export", { boxId })
      .then((preview) => alive && setBoxMeasure({ preview }))
      .catch((e) => alive && setBoxMeasure({ error: String(e) }));
    return () => {
      alive = false;
    };
  }, [boxId]);

  useTauriListener(
    () =>
      listen<ExportSetProgress>("project-export-set", (event) => {
        setProgress(event.payload.phase === "done" ? null : event.payload);
      }),
    [],
  );

  /** Ticked projects that go in: measured, not refused. */
  const exportable = picked.filter((id) => {
    const m = measured[id];
    return m?.preview && !m.preview.blocked;
  });
  const boxPending = !!boxId && !boxMeasure.preview && !boxMeasure.error;
  const measuring = picked.some((id) => !measured[id]) || boxPending;
  const opts = { includeFiles, includeGit, skipRebuildable, includeAgentHistory };
  const boxBytes = boxMeasure.preview ? boxPartBytes(boxMeasure.preview, opts) : 0;
  const estimate =
    exportable.reduce((sum, id) => sum + setRowBytes(measured[id].preview!, opts), 0) + boxBytes;
  const agentFiles = exportable.reduce((sum, id) => sum + measured[id].preview!.agentHistoryFiles, 0);
  const tabs = exportable.reduce((sum, id) => sum + measured[id].preview!.tabs, 0);

  const rowNote = (project: ProjectEntry): { text: string; error?: boolean } | null => {
    if (!pickedSet.has(project.id)) return null;
    const m = measured[project.id];
    if (!m) return { text: t("transfer.set.measuring") };
    if (m.error) return { text: m.error, error: true };
    const p = m.preview!;
    if (p.blocked) return { text: t(`transfer.blocked.${p.blocked}` as TranslationKey), error: true };
    if (p.remoteOnly) {
      return {
        text: hostUp(project.id) ? t("transfer.set.fromHost") : t("transfer.set.hostOffline"),
      };
    }
    if (p.remote ? p.mirrorMissing : p.directoryMissing) {
      return { text: t("transfer.set.settingsOnly") };
    }
    return { text: formatBytes(setRowBytes(p, opts)) };
  };

  const runExport = async () => {
    if (exportable.length === 0) return;
    const destination = await saveDialog({
      defaultPath: suggestedSetName(),
      filters: [{ name: t("transfer.set.filter"), extensions: [NAMES.exportExtension] }],
    });
    if (typeof destination !== "string") return;

    setBusy(true);
    setError("");
    try {
      const result = await invoke<ExportSetReport>("export_project_set", {
        req: {
          projectIds: exportable,
          ...(boxId ? { boxId } : {}),
          destPath: destination,
          includeFiles,
          includeGit,
          includeSession,
          includeMirror: includeFiles,
          skipRebuildable,
          includeAgentHistory,
          // A remote-only project has no local copy: its tree comes from the
          // host, and only while the host can be read.
          hostCopy: exportable.filter((id) => {
            const project = byId.get(id);
            return !!project && isHostPinned(project) && hostUp(id);
          }),
        },
      });
      setReport(result);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const revealSet = () => {
    if (!report) return;
    void invoke("open_in_file_manager", { path: report.path }).catch((e) => setError(String(e)));
  };

  // The box is one more step, named `box:<id>` (never a project's id).
  const progressIsBox = !!progress && progress.projectId.startsWith("box:");
  const progressName = progress && !progressIsBox ? byId.get(progress.projectId)?.name ?? "" : "";
  const title = boxId
    ? t("transfer.box.exportTitle", { name: boxName })
    : tag
      ? t("transfer.tag.exportTitle", { tag })
      : t("transfer.set.exportTitle");

  return createPortal(
    <div className="modal-backdrop" onMouseDown={() => { if (!busy) onClose(); }}>
      <div
        ref={modalRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="project-dialog dialog-framed"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="settings-title-row">
          <h2>
            {title} <UntestedTag id="transfer.exportSet" />
          </h2>
          <button aria-label={t("common.close")} type="button" className="dialog-close-btn" onClick={onClose} disabled={busy}>
            <CloseIcon />
          </button>
        </div>

        <div className="dialog-scroll">
          {!report && (
            <>
              <p className="settings-help">
                {boxId ? t("transfer.box.exportIntro", { name: boxName }) : t("transfer.set.exportIntro")}
              </p>
              {tagRows.length > 0 && (
                <div className="category-chip-row" role="group" aria-label={t("transfer.tag.chipsLabel")}>
                  <span className="settings-help">{t("transfer.tag.chipsLabel")}</span>
                  {tagRows.map((row) => {
                    const on = allTicked(row.tag);
                    return (
                      <button
                        type="button"
                        key={row.tag.toLowerCase()}
                        className={`category-chip has-count${on ? " on" : ""}`}
                        style={{ "--cat-color": categoryColor(row.tag) } as React.CSSProperties}
                        disabled={busy}
                        aria-pressed={on}
                        title={t(on ? "transfer.tag.untickTitle" : "transfer.tag.tickTitle", { tag: row.tag })}
                        onClick={() => toggleTag(row.tag)}
                      >
                        <span className="category-chip-dot" />
                        {row.tag}
                        <span className="tag-chip-count">{row.count}</span>
                      </button>
                    );
                  })}
                  <UntestedTag id="tags.export" />
                </div>
              )}
              <div className="project-dialog-actions dialog-actions-start">
                <button type="button" disabled={busy} onClick={() => setPicked(projects.map((p) => p.id))}>
                  {t("transfer.set.selectAll")}
                </button>
                <button type="button" disabled={busy} onClick={() => setPicked([])}>
                  {t("transfer.set.selectNone")}
                </button>
              </div>
              <div className="big-folder-list">
                {projects.map((project) => {
                  const note = rowNote(project);
                  return (
                    <label key={project.id} className="big-folder-row transfer-rebuildable-row">
                      <input
                        type="checkbox"
                        checked={pickedSet.has(project.id)}
                        disabled={busy}
                        aria-label={project.name}
                        onChange={() => toggle(project.id)}
                      />
                      <span className="big-folder-path" title={project.name}>
                        {project.name}
                      </span>
                      <span
                        className={note?.error ? "big-folder-files project-dialog-error" : "big-folder-files"}
                        title={note?.text}
                      >
                        {note?.text ?? ""}
                      </span>
                    </label>
                  );
                })}
              </div>

              {boxId && (
                <div>
                  <h3 className="project-form-heading">
                    {t("transfer.box.sectionTitle", { name: boxName })} <UntestedTag id="transfer.exportBox" />
                  </h3>
                  {boxMeasure.error && (
                    <p className="settings-help project-dialog-error">{boxMeasure.error}</p>
                  )}
                  {boxPending && <p className="settings-help">{t("transfer.set.measuring")}</p>}
                  {boxMeasure.preview && (
                    <div className="big-folder-list">
                      <BoxPartRow
                        on={includeFiles}
                        label={t("transfer.box.partFolder")}
                        value={
                          boxMeasure.preview.hasFolder
                            ? t("transfer.box.partFolderValue", {
                                count: String(boxMeasure.preview.folderFiles),
                                size: formatBytes(boxMeasure.preview.folderBytes),
                              })
                            : t("transfer.box.partFolderNone")
                        }
                      />
                      <BoxPartRow
                        on={includeSession}
                        label={t("transfer.box.partTabs")}
                        value={t("transfer.box.partTabsValue", { count: String(boxMeasure.preview.tabs) })}
                      />
                      <BoxPartRow
                        on={includeAgentHistory}
                        label={t("transfer.box.partAgents")}
                        value={t("transfer.box.partAgentsValue", {
                          count: String(boxMeasure.preview.agentHistoryFiles),
                          size: formatBytes(boxMeasure.preview.agentHistoryBytes),
                        })}
                      />
                    </div>
                  )}
                  <p className="settings-help">{t("transfer.box.sectionHelp")}</p>
                </div>
              )}

              <label className="container-settings-toggle">
                <span>
                  {t("transfer.includeFiles")}
                  <span className="settings-help">{t("transfer.set.includeFilesHelp")}</span>
                </span>
                <Toggle
                  checked={includeFiles}
                  aria-label={t("transfer.includeFiles")}
                  onChange={(e) => setIncludeFiles(e.target.checked)}
                  size="sm"
                />
              </label>
              <label className="container-settings-toggle">
                <span>
                  {t("transfer.includeGit")}
                  <span className="settings-help">{t("transfer.set.includeGitHelp")}</span>
                </span>
                <Toggle
                  checked={includeGit}
                  aria-label={t("transfer.includeGit")}
                  onChange={(e) => setIncludeGit(e.target.checked)}
                  size="sm"
                />
              </label>
              <label className="container-settings-toggle">
                <span>
                  {t("transfer.skipRebuildable")}
                  <span className="settings-help">{t("transfer.set.skipRebuildableHelp")}</span>
                </span>
                <Toggle
                  checked={skipRebuildable}
                  aria-label={t("transfer.skipRebuildable")}
                  onChange={(e) => setSkipRebuildable(e.target.checked)}
                  size="sm"
                />
              </label>
              <label className="container-settings-toggle">
                <span>
                  {t("transfer.includeSession")}
                  <span className="settings-help">
                    {t("transfer.set.includeSessionHelp", { count: String(tabs) })}
                  </span>
                </span>
                <Toggle
                  checked={includeSession}
                  aria-label={t("transfer.includeSession")}
                  onChange={(e) => setIncludeSession(e.target.checked)}
                  size="sm"
                />
              </label>
              <label className="container-settings-toggle">
                <span>
                  {t("transfer.includeAgentHistory")}
                  <span className="settings-help">
                    {t("transfer.set.includeAgentHistoryHelp", { count: String(agentFiles) })}
                  </span>
                </span>
                <Toggle
                  checked={includeAgentHistory}
                  aria-label={t("transfer.includeAgentHistory")}
                  onChange={(e) => setIncludeAgentHistory(e.target.checked)}
                  size="sm"
                />
              </label>

              <p className="settings-help">{t("transfer.set.singleOnly")}</p>
              <p className="settings-help">{t("transfer.neverCarried")}</p>

              <p className="project-dialog-path">
                {measuring
                  ? t("transfer.set.measuringAll")
                  : t(boxId ? "transfer.box.estimate" : "transfer.set.estimate", {
                      count: String(exportable.length),
                      size: formatBytes(estimate),
                    })}
              </p>

              {progress && (
                <p className="settings-help">
                  {t(progressIsBox ? "transfer.box.progress" : "transfer.set.progress", {
                    index: String(progress.index + 1),
                    count: String(progress.count),
                    name: progressIsBox ? boxName : progressName,
                    done: String(progress.done),
                    total: String(progress.total),
                  })}
                </p>
              )}
            </>
          )}

          {report && (
            <>
              <p className="settings-help">
                {t("transfer.set.exportDone", {
                  size: formatBytes(report.bytes),
                  count: String(report.members.filter((m) => m.report).length),
                })}
              </p>
              <p className="project-dialog-path">{report.path}</p>
              {isServerClient() && <p className="settings-help">{t("transfer.savedOnServer")} <UntestedTag id="server.web.downloads" /></p>}
              <div className="big-folder-list">
                {report.members.map((member) => (
                  <div key={member.projectId} className="big-folder-row transfer-rebuildable-row">
                    <span>{member.report ? "✓" : "✗"}</span>
                    <span className="big-folder-path" title={member.name || member.projectId}>
                      {member.name || member.projectId}
                    </span>
                    <span
                      className={member.error ? "big-folder-files project-dialog-error" : "big-folder-files"}
                      title={member.error ?? undefined}
                    >
                      {member.report
                        ? member.report.skippedCount > 0
                          ? t("transfer.set.memberFilesSkipped", {
                              count: String(member.report.files),
                              skipped: String(member.report.skippedCount),
                            })
                          : t("transfer.set.memberFiles", { count: String(member.report.files) })
                        : member.error}
                    </span>
                  </div>
                ))}
                {report.box && (
                  <div className="big-folder-row transfer-rebuildable-row">
                    <span>{report.box.error ? "✗" : "✓"}</span>
                    <span className="big-folder-path" title={report.box.name}>
                      {t("transfer.box.reportName", { name: report.box.name })}
                    </span>
                    <span
                      className={report.box.error ? "big-folder-files project-dialog-error" : "big-folder-files"}
                      title={report.box.error ?? undefined}
                    >
                      {report.box.error
                        ? report.box.error
                        : report.box.skippedCount > 0
                          ? t("transfer.set.memberFilesSkipped", {
                              count: String(report.box.files),
                              skipped: String(report.box.skippedCount),
                            })
                          : t("transfer.set.memberFiles", { count: String(report.box.files) })}
                    </span>
                  </div>
                )}
              </div>
              <p className="settings-help">{t("transfer.exportNextStep")}</p>
            </>
          )}
        </div>

        <div className="dialog-fixed-footer">
          {error && <ErrorNote className="project-dialog-error" role="alert" error={error} />}
          <div className="project-dialog-actions">
            <button type="button" onClick={onClose} disabled={busy}>
              {report ? t("common.close") : t("common.cancel")}
            </button>
            {report ? (
              !isServerClient() && <button type="button" onClick={revealSet}>
                {t("transfer.showBundle")}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void runExport()}
                disabled={busy || measuring || exportable.length === 0}
              >
                {busy ? t("transfer.exporting") : t("transfer.exportEllipsis")}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** One part of a box's own state; dimmed while the switch that carries it is off. */
function BoxPartRow({ on, label, value }: { on: boolean; label: string; value: string }) {
  return (
    <div className="big-folder-row transfer-rebuildable-row" style={on ? undefined : { opacity: 0.5 }}>
      <span className="big-folder-path">{label}</span>
      <span className="big-folder-files">{value}</span>
    </div>
  );
}
