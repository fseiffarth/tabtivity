// The pill's "Delete project…": to the archive, which can be undone but frees
// no disk space, or for good, behind the typed name. Both show what the project
// takes on this computer first.

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { formatBytes } from "../../lib/formatBytes";
import { useT } from "../../lib/i18n";
import { removeProjectVia, useProjectsStore } from "../../stores/projects";
import type { ProjectDeletePreview, ProjectEntry } from "../../types";
import { AsyncConfirmDialog } from "../common/PromptDialogs";
import { UntestedTag } from "../common/UntestedTag";
import { WarningIcon } from "../common/icons/Icon";

export function DeleteProjectDialog({
  project,
  hostPinned,
  onClose,
}: {
  project: ProjectEntry;
  hostPinned: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const archiveProject = useProjectsStore((s) => s.archiveProject);
  const [preview, setPreview] = useState<ProjectDeletePreview | null>(null);
  const [refused, setRefused] = useState("");
  const [forGood, setForGood] = useState(false);
  const [typed, setTyped] = useState("");

  useEffect(() => {
    let live = true;
    invoke<ProjectDeletePreview>("project_delete_preview", { projectId: project.id }).then(
      (p) => live && setPreview(p),
      (error: unknown) => live && setRefused(String(error)),
    );
    return () => {
      live = false;
    };
  }, [project.id]);

  const size = preview && t(preview.partial ? "pill.deleteSizeAtLeast" : "pill.deleteSize", { size: formatBytes(preview.bytes) });
  const unsynced = preview?.unsynced;

  return (
    <AsyncConfirmDialog
      title={t("pill.deleteProjectTitle", { name: project.name })}
      confirmLabel={t(forGood ? "archive.deleteForever" : "pill.deleteToArchive")}
      busyLabel={t("pill.deleting")}
      danger
      armed={!forGood || typed.trim() === project.name.trim()}
      onConfirm={() =>
        forGood
          ? removeProjectVia(project.id, () => invoke("delete_project_forever", { projectId: project.id }))
          : archiveProject(project.id)
      }
      onClose={onClose}
    >
      {(confirm) => (
        <>
          {!forGood && (
            <p className="settings-help">
              {t("pill.archiveDescPre")} <strong>{project.name}</strong> {t("pill.archiveDescMid")}{" "}
              <em>{t("pill.archiveSettingsLink")}</em>. {t("pill.archiveKeepsSpace")}
            </p>
          )}
          {project.remote && !project.vm && (
            <p className="settings-help">
              {t("pill.archiveRemoteNotTouchedPre")} <strong>{t("pill.notWord")}</strong> {t("pill.archiveRemoteNotTouchedPost")}
            </p>
          )}
          {hostPinned && !forGood && (
            <p className="settings-help">
              {t("pill.archiveRemoteOnlyLine")} <UntestedTag id="pill.hostPinnedMenu" />
            </p>
          )}
          {!refused && <p className="settings-help" role="status">{size ?? t("pill.deleteMeasuring")}</p>}
          {refused ? (
            <p className="settings-help">{refused}</p>
          ) : (
            <label className="archived-project-info">
              <input
                type="checkbox"
                checked={forGood}
                disabled={!preview}
                onChange={(e) => {
                  setForGood(e.target.checked);
                  setTyped("");
                }}
              />
              <span>
                {t("pill.deleteForGood")} <UntestedTag id="pill.deleteForGood" />
              </span>
            </label>
          )}
          {forGood && preview && (
            <>
              <div className="project-dialog-error">
                {project.vm ? t("pill.deleteForGoodVm") : t("pill.deleteForGoodWarn")}{" "}
                <strong>{t("pill.cannotBeUndone")}</strong>
                {preview.folders.map((folder) => (
                  <div key={folder}><code>{folder}</code></div>
                ))}
              </div>
              {unsynced && unsynced.total > 0 && (
                <p className="archived-project-warn">
                  <WarningIcon />{" "}
                  {unsynced.verified
                    ? t(unsynced.total === 1 ? "archive.unsyncedVerifiedOne" : "archive.unsyncedVerifiedMany", {
                        count: unsynced.total,
                        branches: unsynced.branches.map((b) => b.name).join(", "),
                      })
                    : t(unsynced.total === 1 ? "archive.unsyncedUnverifiedOne" : "archive.unsyncedUnverifiedMany", {
                        count: unsynced.total,
                      })}
                </p>
              )}
              <label>
                {t("pill.typeNameConfirmPre")} <code>{project.name}</code> {t("pill.typeNameConfirmPost")}
                <input
                  type="text"
                  value={typed}
                  autoFocus
                  placeholder={project.name}
                  onChange={(e) => setTyped(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") confirm();
                  }}
                />
              </label>
            </>
          )}
        </>
      )}
    </AsyncConfirmDialog>
  );
}
