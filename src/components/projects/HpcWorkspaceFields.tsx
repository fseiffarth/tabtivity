/**
 * The **cluster workspace** form, shared by the HPC pipeline wizard's Workspace
 * step and New project → Remote (state: `useHpcWorkspace`): allocate a workspace or
 * pick one of yours, say where the project goes, and the small extras that follow
 * from it (project folders, the home anchor).
 *
 * `$HOME` on a cluster is a small, quota'd filesystem for code; the data of a
 * computation belongs in a time-limited workspace on the parallel filesystem. The
 * chosen workspace becomes the project's remote root, so every transport lands
 * there with no change of its own.
 */
import {
  expiryTone,
  freeSpaceLabel,
  linkedWorkspaceCaveat,
  remainingLabel,
  sameWorkspace,
} from "../../lib/remote/hpc/hpcWorkspace";
import { useT } from "../../lib/i18n";
import { ErrorNote } from "../common/ErrorNote";
import type { HpcWorkspaceState } from "./useHpcWorkspace";

export function HpcWorkspaceFields({
  ws,
  browsedPath,
  remoteOnly = false,
  disabled = false,
}: {
  ws: HpcWorkspaceState;
  /** The folder the browse step chose: where the project goes without a workspace. */
  browsedPath: string;
  /** The project keeps no local copy, so an expiry deletes the only one. */
  remoteOnly?: boolean;
  disabled?: boolean;
}) {
  const t = useT();
  const { info, workspace } = ws;
  if (!info?.available) return null;

  return (
    <fieldset className="hpc-ws-fields" disabled={disabled}>
      <p className="ssh-optional-hint">
        {t("hpcWizard.introPre")} <strong>{t("hpcWizard.introStrongWorkspace")}</strong>{" "}
        {t("hpcWizard.introMid")}{" "}
        <strong>{t("hpcWizard.introStrongDeleted")}</strong>
        {t("hpcWizard.introPost")}
      </p>
      {ws.error && <ErrorNote className="project-dialog-error" error={ws.error} />}

      <div className="hpc-ws-form">
        <label className="slurm-directive-field">
          <span className="slurm-directive-key">{t("hpcWizard.workspaceNameLabel")}</span>
          <input
            className="file-viewer-run-args-input"
            value={ws.wsName}
            spellCheck={false}
            onChange={(e) => ws.setWsName(e.target.value)}
          />
        </label>
        <label className="slurm-directive-field">
          <span className="slurm-directive-key">{t("hpcWizard.daysLabel")}</span>
          <input
            className="file-viewer-run-args-input"
            value={ws.days}
            inputMode="numeric"
            onChange={(e) => ws.setDays(e.target.value.replace(/[^0-9]/g, ""))}
          />
        </label>
        <label className="slurm-directive-field">
          <span className="slurm-directive-key">{t("hpcWizard.filesystemLabel")}</span>
          {info.filesystems.length > 0 ? (
            <select value={ws.filesystem} onChange={(e) => ws.setFilesystem(e.target.value)}>
              <option value="">{t("hpcWizard.siteDefault")}</option>
              {info.filesystems.map((f) => (
                <option key={f.name} value={f.name}>
                  {f.name}
                  {f.default ? t("hpcWizard.defaultSuffix") : ""}
                </option>
              ))}
            </select>
          ) : (
            <input
              className="file-viewer-run-args-input"
              value={ws.filesystem}
              spellCheck={false}
              placeholder={t("hpcWizard.siteDefault")}
              onChange={(e) => ws.setFilesystem(e.target.value)}
            />
          )}
        </label>
        <label className="slurm-directive-field">
          <span className="slurm-directive-key">{t("hpcWizard.reminderEmailLabel")}</span>
          <input
            className="file-viewer-run-args-input"
            value={ws.mail}
            spellCheck={false}
            placeholder={t("hpcWizard.optionalPlaceholder")}
            onChange={(e) => ws.setMail(e.target.value)}
          />
        </label>
        <label className="slurm-directive-field">
          <span className="slurm-directive-key">{t("hpcWizard.remindDaysLabel")}</span>
          <input
            className="file-viewer-run-args-input"
            value={ws.reminder}
            inputMode="numeric"
            onChange={(e) => ws.setReminder(e.target.value.replace(/[^0-9]/g, ""))}
          />
        </label>
      </div>
      <span className="ssh-optional-hint">{t("hpcWizard.reminderHint")}</span>
      <div className="folder-picker-row">
        <button
          type="button"
          disabled={ws.allocating || !ws.id || !ws.days}
          onClick={() => void ws.allocate()}
        >
          {ws.allocating ? t("hpcWizard.allocating") : t("hpcWizard.allocateWorkspace")}
        </button>
      </div>

      {ws.loading && <p className="ssh-optional-hint">{t("hpcWizard.readingWorkspaces")}</p>}
      {ws.existing.length > 0 && (
        <div className="hpc-ws-list">
          <div className="slurm-directive-key">{t("hpcWizard.yourWorkspaces")}</div>
          <label className="hpc-ws-row">
            <input
              type="radio"
              name="hpc-ws-pick"
              checked={!workspace}
              onChange={() => ws.setWorkspace(null)}
            />
            <span className="hpc-ws-id">{t("hpcWorkspace.none")}</span>
            <span className="hpc-ws-path" title={browsedPath}>{browsedPath}</span>
          </label>
          {ws.existing.map((w) => (
            <label key={`${w.filesystem ?? ""}/${w.id}/${w.path}`} className="hpc-ws-row">
              <input
                type="radio"
                name="hpc-ws-pick"
                checked={workspace !== null && sameWorkspace(workspace, w)}
                onChange={() => ws.setWorkspace(w)}
              />
              <span className="hpc-ws-id">{w.id}</span>
              <span className="hpc-ws-path" title={w.path}>{w.path}</span>
              {remainingLabel(w) && (
                <span className={`hpc-ws-remaining tone-${expiryTone(w)}`}>{remainingLabel(w)}</span>
              )}
            </label>
          ))}
        </div>
      )}

      {workspace && !ws.emptyFolder && (
        <div className="hpc-ws-layout">
          <div className="slurm-directive-key">{t("hpcWizard.whereProjectGoes")}</div>
          <label className="hpc-ws-row">
            <input
              type="radio"
              name="hpc-ws-layout"
              checked={ws.layout === "in-workspace"}
              onChange={() => ws.setLayout("in-workspace")}
            />
            <span>
              <strong>{t("hpcWizard.inWorkspaceStrong")}</strong> {t("hpcWizard.inWorkspaceDesc")}
            </span>
          </label>
          <label className="hpc-ws-row">
            <input
              type="radio"
              name="hpc-ws-layout"
              checked={ws.layout === "link"}
              onChange={() => ws.setLayout("link")}
            />
            <span>
              <strong>{t("hpcWizard.inBrowsedStrong")}</strong>{t("hpcWizard.inBrowsedDesc")}{" "}
              <code>./{ws.linkName || "data"}</code>. {t(linkedWorkspaceCaveat)}
            </span>
          </label>
          {ws.layout === "link" && (
            <label className="slurm-directive-field">
              <span className="slurm-directive-key">{t("hpcWizard.linkNameLabel")}</span>
              <input
                className="file-viewer-run-args-input"
                value={ws.linkName}
                spellCheck={false}
                onChange={(e) => ws.setLinkName(e.target.value.replace(/[^A-Za-z0-9._-]/g, ""))}
              />
            </label>
          )}
        </div>
      )}
      {remoteOnly && ws.inWorkspace && (
        <div className="project-dialog-path">{t("hpcWorkspace.remoteOnlyWarning")}</div>
      )}
    </fieldset>
  );
}

/** A cluster with no workspace tooling: the big filesystems its own profile
 *  nominates. Dropping the project into the browsed folder would mean `$HOME`. */
export function HpcScratchFields({ ws, browsedPath, projectPath }: {
  ws: HpcWorkspaceState;
  browsedPath: string;
  projectPath: string;
}) {
  const t = useT();
  return (
    <>
      <p className="ssh-optional-hint">
        {t("hpcWizard.noToolingPre")}<code>ws_allocate</code>{t("hpcWizard.noToolingPost")}{" "}
        {ws.scratch.length > 0 ? (
          t("hpcWizard.noToolingScratchHint")
        ) : (
          <>
            {t("hpcWizard.noToolingNoScratchPre")} <code>{projectPath}</code>.
          </>
        )}
      </p>
      {ws.scratch.length > 0 && (
        <div className="hpc-ws-list">
          <label className="hpc-ws-row">
            <input
              type="radio"
              name="hpc-scratch"
              checked={!ws.scratchRoot}
              onChange={() => ws.setScratchRoot(null)}
            />
            <span className="hpc-ws-id">{t("hpcWizard.homeRadioLabel")}</span>
            <span className="hpc-ws-path" title={browsedPath}>{browsedPath}</span>
          </label>
          {ws.scratch.map((c) => (
            <label key={c.path} className="hpc-ws-row">
              <input
                type="radio"
                name="hpc-scratch"
                disabled={!c.writable}
                checked={ws.scratchRoot?.path === c.path}
                onChange={() => ws.setScratchRoot(c)}
              />
              <span className="hpc-ws-id">{c.label}</span>
              <span className="hpc-ws-path" title={c.path}>{c.path}</span>
              <span className="hpc-ws-remaining tone-ok">
                {[c.writable ? "" : t("hpcWizard.readOnly"), freeSpaceLabel(c.free_kb)]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </label>
          ))}
        </div>
      )}
    </>
  );
}

/** What gets made beside the project: its `data/` and `results/` folders, and the
 *  **home anchor**, whose record of the workspace's name is what makes an expiry
 *  recoverable (the restore path is keyed by it, and by then the directory that
 *  carried it is gone). */
export function HpcWorkspaceExtras({ ws, disabled = false }: { ws: HpcWorkspaceState; disabled?: boolean }) {
  const t = useT();
  return (
    <fieldset className="hpc-ws-fields hpc-ws-layout" disabled={disabled}>
      {ws.canMakeFolders && (
        <label className="hpc-ws-row">
          <input
            type="checkbox"
            checked={ws.foldersOn}
            onChange={(e) => ws.setFoldersOn(e.target.checked)}
          />
          <span>{t("hpcWorkspace.foldersLabel")}</span>
        </label>
      )}
      <label className="hpc-ws-row">
        <input
          type="checkbox"
          checked={ws.anchorOn}
          onChange={(e) => ws.setAnchorOn(e.target.checked)}
        />
        <span>
          {t("hpcWizard.anchorPre")}{" "}
          <code>logs/</code>{t("hpcWizard.anchorMid")} <code>workspace</code>{" "}
          {t("hpcWizard.anchorPost")}
        </span>
      </label>
      {ws.anchorOn && (
        <label className="slurm-directive-field">
          <span className="slurm-directive-key">{t("hpcWizard.anchorFolderLabel")}</span>
          <input
            className="file-viewer-run-args-input"
            value={ws.anchorRel}
            spellCheck={false}
            onChange={(e) => ws.setAnchorRel(e.target.value.replace(/[^A-Za-z0-9._/-]/g, ""))}
          />
        </label>
      )}
    </fieldset>
  );
}
