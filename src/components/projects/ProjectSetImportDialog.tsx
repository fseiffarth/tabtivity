import { useModalFocus } from "../../hooks/useModalFocus";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { Toggle } from "../common/Toggle";
import { UntestedTag } from "../common/UntestedTag";
import { FolderPickerDialog } from "../common/FolderPickerDialog";
import { formatBytes } from "../../lib/formatBytes";
import { useT, type TranslationKey } from "../../lib/i18n";
import type {
  BundleInfo,
  ImportBoxResult,
  ImportBundleResult,
  ImportedBoxMember,
  ProjectEntry,
  SetInfo,
} from "../../types";
import { ErrorNote } from "../common/ErrorNote";
import { useBoxesStore } from "../../stores/boxes";
import { CloseIcon } from "../common/icons/Icon";

/** One member's import outcome. */
type Outcome = { member: string; name: string; result?: ImportBundleResult; error?: string };

/** How the box half of the import went: the box, or why it did not happen. */
type BoxOutcome = { result?: ImportBoxResult; error?: string };

/** A member can be imported: it was read, and its host folder is not
 *  already a project here. */
export function memberImportable(info: BundleInfo | undefined): info is BundleInfo {
  return !!info && !info.siteConflict;
}

/**
 * The project-set half of "Import Project File": the file picked in
 * `ProjectImportBundleDialog` turned out to hold several projects
 * (`commands::project_transfer::set`). Each ticked one runs the very same
 * single-project import, one after the other, so a project that fails is
 * named and the rest still land. Local projects land in one folder, the
 * remote ones' working copies in another; each keeps its own name (a clash
 * gets a `-2` folder, as in the single import).
 *
 * A set exported from a box (`set.box`) also offers to create that box: a row
 * ticked by default, acted on only after every member has landed, since the
 * box record needs the ids they landed under (`import_box_from_set`). A box of
 * the same name here is joined instead, and none of the file's box state is
 * applied to it.
 */
export function ProjectSetImportDialog({
  set,
  onClose,
  onProject,
}: {
  set: SetInfo;
  onClose: () => void;
  onProject: (project: ProjectEntry) => void;
}) {
  const t = useT();
  const [picked, setPicked] = useState<Set<string>>(
    () => new Set(set.members.filter((m) => memberImportable(m.info)).map((m) => m.member)),
  );
  const [parent, setParent] = useState(set.suggestedParent);
  const [mirrorParent, setMirrorParent] = useState(set.suggestedMirrorParent);
  const [picking, setPicking] = useState<"local" | "mirror" | null>(null);
  const [restoreSession, setRestoreSession] = useState(true);
  const [restoreTime, setRestoreTime] = useState(true);
  const [joinBoxes, setJoinBoxes] = useState(true);
  const [restoreAgentHistory, setRestoreAgentHistory] = useState(true);
  const [createBox, setCreateBox] = useState(true);
  const [busy, setBusy] = useState(false);
  const [current, setCurrent] = useState("");
  const [error, setError] = useState("");
  const [outcomes, setOutcomes] = useState<Outcome[] | null>(null);
  const [boxOutcome, setBoxOutcome] = useState<BoxOutcome | null>(null);
  const modalRef = useModalFocus(() => {
    if (!busy) onClose();
  });

  const chosen = useMemo(
    () => set.members.filter((m) => picked.has(m.member) && memberImportable(m.info)),
    [set.members, picked],
  );
  const anyLocal = chosen.some((m) => !m.info!.remote);
  const anyMirror = chosen.some((m) => m.info!.remote && !m.info!.remoteOnly);
  const anyAgents = chosen.some((m) => m.info!.contents.agentHistory);
  const anyBoxes = chosen.some((m) => m.info!.boxNames.length > 0);
  const anyRemote = chosen.some((m) => m.info!.remote);

  const setBox = set.box;
  // A box section that could not be read is shown but never acted on.
  const boxUsable = !!setBox && !setBox.error;
  const boxExists = boxUsable && !!setBox.existingBoxId;
  // A new box needs its row ticked; joining one that exists follows the same
  // "Join the same boxes" switch the members' own import uses.
  const boxWanted = boxUsable && (boxExists ? joinBoxes : createBox);
  const boxHasAgents = boxUsable && !boxExists && setBox.contents.agentHistory;

  const toggle = (member: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(member)) next.delete(member);
      else next.add(member);
      return next;
    });

  const runImport = async () => {
    setBusy(true);
    setError("");
    const done: Outcome[] = [];
    let joined = false;
    for (const m of chosen) {
      const info = m.info!;
      setCurrent(info.name);
      try {
        const result = await invoke<ImportBundleResult>("import_project_export", {
          req: {
            bundlePath: set.path,
            member: m.member,
            name: null,
            targetParent: parent.trim() || null,
            mirrorParent: info.remote && !info.remoteOnly ? mirrorParent.trim() || null : null,
            restoreSession,
            restoreTime,
            joinBoxes,
            restoreAgentHistory,
          },
        });
        done.push({ member: m.member, name: info.name, result });
        onProject(result.entry);
        if (result.boxesJoined.length > 0) joined = true;
      } catch (e) {
        done.push({ member: m.member, name: info.name, error: String(e) });
      }
    }
    // The box goes last: its record needs the ids the members landed under.
    let boxResult: BoxOutcome | null = null;
    const landed: ImportedBoxMember[] = done
      .filter((o) => o.result)
      .map((o) => ({ member: o.member, projectId: o.result!.entry.id }));
    if (boxWanted && landed.length > 0) {
      setCurrent(setBox!.name);
      try {
        const result = await invoke<ImportBoxResult>("import_box_from_set", {
          req: { bundlePath: set.path, members: landed, restoreSession, restoreAgentHistory },
        });
        boxResult = { result };
      } catch (e) {
        boxResult = { error: String(e) };
      }
      joined = true;
    }
    // Joining boxes wrote `boxes.json` behind the store's back: reload it, or
    // the store's next whole-list box save is refused as stale.
    if (joined) void useBoxesStore.getState().load();
    setBoxOutcome(boxResult);
    setOutcomes(done);
    setCurrent("");
    setBusy(false);
  };

  /** Notes worth saying once for the whole set, in first-seen order. */
  const notes = useMemo(() => {
    const seen = new Set<string>();
    for (const o of outcomes ?? []) for (const n of o.result?.notes ?? []) seen.add(n);
    return [...seen];
  }, [outcomes]);

  /** One word for a box note token; an unknown token is shown as it is. */
  const boxNote = (token: string): string => {
    const key = `transfer.boxNote.${token}`;
    const text = t(key as TranslationKey);
    return text === key ? token : text;
  };

  const memberLine = (info: BundleInfo): string => {
    const files =
      info.contents.files > 0
        ? t("transfer.bundleFiles", {
            count: String(info.contents.files),
            size: formatBytes(info.contents.bytes),
          })
        : t("transfer.set.settingsOnly");
    return info.remote ? `${files} · ${t("transfer.set.remoteTag")}` : files;
  };

  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div
        ref={modalRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t("transfer.set.importTitle")}
        className="project-dialog dialog-framed"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="settings-title-row">
          <h2>
            {t("transfer.set.importTitle")} <UntestedTag id="transfer.importSet" />
          </h2>
          <button aria-label={t("common.close")} type="button" className="dialog-close-btn" onClick={onClose} disabled={busy}>
            <CloseIcon />
          </button>
        </div>

        <div className="dialog-scroll">
          <p className="project-dialog-path">{set.path}</p>
          <p className="settings-help">
            {t("transfer.set.summary", {
              count: String(set.members.length),
              date: set.exportedAt.slice(0, 10),
              version: set.appVersion,
            })}
          </p>

          {!outcomes && (
            <>
              <div className="big-folder-list">
                {set.members.map((m) => {
                  const info = m.info;
                  const blocked = !memberImportable(info);
                  const why = !info
                    ? m.error ?? ""
                    : info.siteConflict
                      ? t("transfer.siteConflict", { name: info.siteConflict })
                      : info.idInUse
                        ? `${memberLine(info)} · ${t("transfer.set.newId")}`
                        : memberLine(info);
                  return (
                    <label key={m.member} className="big-folder-row transfer-rebuildable-row">
                      <input
                        type="checkbox"
                        checked={!blocked && picked.has(m.member)}
                        disabled={blocked || busy}
                        aria-label={info?.name ?? m.member}
                        onChange={() => toggle(m.member)}
                      />
                      <span className="big-folder-path" title={info?.name ?? m.member}>
                        {info?.name ?? m.member}
                      </span>
                      <span
                        className={blocked ? "big-folder-files project-dialog-error" : "big-folder-files"}
                        title={why}
                      >
                        {why}
                      </span>
                    </label>
                  );
                })}
              </div>

              {setBox && (
                <div>
                  <label className="big-folder-row transfer-rebuildable-row">
                    <input
                      type="checkbox"
                      checked={boxExists ? joinBoxes : boxUsable && createBox}
                      disabled={busy || !boxUsable || boxExists}
                      aria-label={
                        boxExists
                          ? t("transfer.box.joinExisting", { name: setBox.name })
                          : t("transfer.box.create", { name: setBox.name })
                      }
                      onChange={(e) => setCreateBox(e.target.checked)}
                    />
                    <span className="big-folder-path" title={setBox.name}>
                      {boxExists
                        ? t("transfer.box.joinExisting", { name: setBox.name })
                        : t("transfer.box.create", { name: setBox.name })}{" "}
                      <UntestedTag id="transfer.importBox" />
                    </span>
                  </label>
                  {setBox.error ? (
                    <p className="settings-help project-dialog-error">
                      {t("transfer.box.unreadable", { error: setBox.error })}
                    </p>
                  ) : (
                    <p className="settings-help">
                      {boxExists
                        ? t("transfer.box.existingHelp")
                        : t("transfer.box.createHelp", {
                            files: String(setBox.contents.folder ? setBox.contents.files : 0),
                            tabs: String(setBox.tabs),
                          })}
                    </p>
                  )}
                </div>
              )}

              {anyLocal && (
                <>
                  <label>
                    {t("transfer.set.importLocation")}
                    <input type="text" value={parent} onChange={(e) => setParent(e.target.value)} spellCheck={false} />
                  </label>
                  <div className="project-dialog-actions dialog-actions-start">
                    <button type="button" onClick={() => setPicking("local")} disabled={busy}>
                      {t("transfer.browseEllipsis")}
                    </button>
                  </div>
                </>
              )}
              {anyMirror && (
                <>
                  <label>
                    {t("transfer.set.mirrorLocation")}
                    <input
                      type="text"
                      value={mirrorParent}
                      onChange={(e) => setMirrorParent(e.target.value)}
                      spellCheck={false}
                    />
                  </label>
                  <div className="project-dialog-actions dialog-actions-start">
                    <button type="button" onClick={() => setPicking("mirror")} disabled={busy}>
                      {t("transfer.browseEllipsis")}
                    </button>
                  </div>
                </>
              )}

              <label className="container-settings-toggle">
                <span>
                  {t("transfer.restoreSession")}
                  <span className="settings-help">{t("transfer.set.restoreSessionHelp")}</span>
                </span>
                <Toggle
                  checked={restoreSession}
                  aria-label={t("transfer.restoreSession")}
                  onChange={(e) => setRestoreSession(e.target.checked)}
                  size="sm"
                />
              </label>
              <label className="container-settings-toggle">
                <span>{t("transfer.restoreTime")}</span>
                <Toggle
                  checked={restoreTime}
                  aria-label={t("transfer.restoreTime")}
                  onChange={(e) => setRestoreTime(e.target.checked)}
                  size="sm"
                />
              </label>
              {(anyAgents || boxHasAgents) && (
                <label className="container-settings-toggle">
                  <span>
                    {t("transfer.restoreAgentHistory")}
                    <span className="settings-help">{t("transfer.restoreAgentHistoryHelp")}</span>
                  </span>
                  <Toggle
                    checked={restoreAgentHistory}
                    aria-label={t("transfer.restoreAgentHistory")}
                    onChange={(e) => setRestoreAgentHistory(e.target.checked)}
                    size="sm"
                  />
                </label>
              )}
              {anyBoxes && (
                <label className="container-settings-toggle">
                  <span>{t("transfer.joinBoxes")}</span>
                  <Toggle
                    checked={joinBoxes}
                    aria-label={t("transfer.joinBoxes")}
                    onChange={(e) => setJoinBoxes(e.target.checked)}
                    size="sm"
                  />
                </label>
              )}
              {anyRemote && <p className="settings-help">{t("transfer.note.remoteCredentials")}</p>}
              {busy && current && (
                <p className="settings-help">{t("transfer.set.importingOne", { name: current })}</p>
              )}
            </>
          )}

          {outcomes && (
            <>
              <p className="settings-help">
                {t("transfer.set.importDone", {
                  count: String(outcomes.filter((o) => o.result).length),
                  total: String(outcomes.length),
                })}
              </p>
              <div className="big-folder-list">
                {outcomes.map((o) => (
                  <div key={o.member} className="big-folder-row transfer-rebuildable-row">
                    <span>{o.result ? "✓" : "✗"}</span>
                    <span className="big-folder-path" title={o.result?.directory ?? o.name}>
                      {o.result?.entry.name ?? o.name}
                    </span>
                    <span
                      className={o.error ? "big-folder-files project-dialog-error" : "big-folder-files"}
                      title={o.error ?? o.result?.directory}
                    >
                      {o.result ? t("transfer.set.memberFiles", { count: String(o.result.files) }) : o.error}
                    </span>
                  </div>
                ))}
              </div>
              {notes.map((note) => (
                <p className="settings-help" key={note}>
                  {t(`transfer.note.${note}` as TranslationKey)}
                </p>
              ))}
              {boxOutcome?.error && (
                <p className="settings-help project-dialog-error" role="alert">
                  {t("transfer.box.failed", { error: boxOutcome.error })}
                </p>
              )}
              {boxOutcome?.result && <BoxOutcomeLines result={boxOutcome.result} note={boxNote} />}
              {setBox && boxWanted && !boxOutcome && outcomes.every((o) => !o.result) && (
                <p className="settings-help">{t("transfer.box.skippedNoProjects")}</p>
              )}
            </>
          )}
        </div>

        <div className="dialog-fixed-footer">
          {error && <ErrorNote className="project-dialog-error" role="alert" error={error} />}
          <div className="project-dialog-actions">
            <button type="button" onClick={onClose} disabled={busy}>
              {outcomes ? t("common.close") : t("common.cancel")}
            </button>
            {!outcomes && (
              <button type="button" onClick={() => void runImport()} disabled={busy || chosen.length === 0}>
                {busy
                  ? t("transfer.importing")
                  : t("transfer.set.importCount", { count: String(chosen.length) })}
              </button>
            )}
          </div>
        </div>
      </div>

      {picking && (
        <FolderPickerDialog
          initialPath={(picking === "local" ? parent : mirrorParent) || undefined}
          title={t("transfer.set.pickLocationTitle")}
          confirmLabel={t("transfer.useThisFolder")}
          allowCreateFolder
          onConfirm={(dir) => {
            if (picking === "local") setParent(dir);
            else setMirrorParent(dir);
            setPicking(null);
          }}
          onClose={() => setPicking(null)}
        />
      )}
    </div>,
    document.body,
  );
}

/** What the box half of a set import did, one line each. */
function BoxOutcomeLines({ result, note }: { result: ImportBoxResult; note: (token: string) => string }) {
  const t = useT();
  return (
    <>
      <p className="settings-help">
        {t(result.joinedExisting ? "transfer.box.joined" : "transfer.box.created", { name: result.box.name })}
      </p>
      {result.folder && result.files > 0 && (
        <p className="settings-help" title={result.folder}>
          {t("transfer.box.folderFiles", { count: String(result.files) })}
        </p>
      )}
      {result.tabsRestored > 0 && (
        <p className="settings-help">{t("transfer.tabsRestored", { count: String(result.tabsRestored) })}</p>
      )}
      {result.tabsDowngraded > 0 && (
        <p className="settings-help">{t("transfer.box.tabsDowngraded", { count: String(result.tabsDowngraded) })}</p>
      )}
      {result.agentFiles > 0 && (
        <p className="settings-help">{t("transfer.agentFilesRestored", { count: String(result.agentFiles) })}</p>
      )}
      {result.notes.map((token) => (
        <p className="settings-help" key={token}>
          {note(token)}
        </p>
      ))}
    </>
  );
}
