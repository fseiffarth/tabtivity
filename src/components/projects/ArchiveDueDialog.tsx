import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ArchivedProject, UnsyncedReport } from "../../types";
import { useT } from "../../lib/i18n";
import { DialogShell, useConfirmArmed } from "../common/PromptDialogs";
import { ErrorNote } from "../common/ErrorNote";
import { UntestedTag } from "../common/UntestedTag";
import { WarningIcon } from "../common/icons/Icon";

/** How often a window that stays open looks again. */
const CHECK_MS = 6 * 60 * 60 * 1000;
/** How long "Not now" lasts in a window that stays open. */
const SNOOZE_MS = 24 * 60 * 60 * 1000;

/**
 * Asks about projects that have been in the archive past the backend's keep
 * period (`ARCHIVE_KEEP_DAYS`). Nothing is deleted before the user confirms
 * here: "Delete" deletes the ticked projects for good and keeps the unticked
 * ones for another period, "Ask again in 30 days" keeps them all that long, and
 * "Not now" changes nothing and asks again later. Mounted
 * in the main window only (AppShell). The backend re-checks every project
 * before deleting it, so one restored meanwhile is left alone.
 */
export function ArchiveDueDialog() {
  const t = useT();
  const [items, setItems] = useState<ArchivedProject[]>([]);
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [unsynced, setUnsynced] = useState<Record<string, UnsyncedReport>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Set while a dialog is up, so a later check cannot swap the list under it.
  const openRef = useRef(false);
  const quietUntil = useRef(0);

  const check = useCallback(async () => {
    if (openRef.current || Date.now() < quietUntil.current) return;
    let due: ArchivedProject[];
    try {
      due = (await invoke<ArchivedProject[]>("list_archived_projects")).filter((a) => a.due);
    } catch {
      return; // Unreadable archive: nothing to ask about.
    }
    if (due.length === 0 || openRef.current) return;
    openRef.current = true;
    setUnticked(new Set());
    setUnsynced({});
    setError("");
    setItems(due);
    for (const a of due.filter((d) => d.remote)) {
      invoke<UnsyncedReport>("archived_mirror_unsynced", { projectId: a.id })
        .then((r) => setUnsynced((prev) => ({ ...prev, [a.id]: r })))
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    void check();
    const timer = window.setInterval(() => void check(), CHECK_MS);
    return () => window.clearInterval(timer);
  }, [check]);

  // The dialog opens on its own, maybe under a click or an Enter meant for
  // something else: Delete waits a moment, and "Not now" has the focus.
  const armed = useConfirmArmed(items.length > 0 ? 1 : null, true);
  if (items.length === 0) return null;

  const close = () => {
    openRef.current = false;
    setItems([]);
  };
  const later = () => {
    if (busy) return;
    quietUntil.current = Date.now() + SNOOZE_MS;
    close();
  };
  const ticked = items.filter((a) => !unticked.has(a.id));

  const run = async (keeps: (a: ArchivedProject) => boolean) => {
    setBusy(true);
    setError("");
    const failed: ArchivedProject[] = [];
    let reason = "";
    for (const a of items) {
      try {
        if (keeps(a)) await invoke("keep_archived_project", { projectId: a.id });
        else await invoke("delete_due_archived_project", { projectId: a.id });
      } catch (e) {
        failed.push(a);
        reason = String(e);
      }
    }
    setBusy(false);
    if (failed.length > 0) {
      setItems(failed);
      setError(reason);
    } else {
      close();
    }
  };

  const toggle = (id: string) =>
    setUnticked((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <DialogShell
      frame="project-dialog"
      scroll
      title={
        <>
          {t("archiveDue.title")} <UntestedTag id="archiveDue.ask" />
        </>
      }
      onDismiss={later}
      closeDisabled={busy}
    >
      <p className="file-delete-body">{t("archiveDue.body")}</p>
      {error && <ErrorNote className="project-dialog-error" error={error} />}
      <ul className="archived-projects-list">
        {items.map((a) => {
          const report = unsynced[a.id];
          return (
            <li key={a.id} className="archived-project-row">
              <label className="archived-project-info">
                <input
                  type="checkbox"
                  checked={!unticked.has(a.id)}
                  disabled={busy}
                  onChange={() => toggle(a.id)}
                />
                <span className="archived-project-name">{a.name}</span>
                {a.remote && <span className="archived-project-tag">{t("archive.remoteTag")}</span>}
                <span className="archived-project-date">{a.archived_at.slice(0, 10)}</span>
              </label>
              {report && report.total > 0 && (
                <p className="archived-project-warn">
                  <WarningIcon />{" "}
                  {report.verified
                    ? t(report.total === 1 ? "archive.unsyncedVerifiedOne" : "archive.unsyncedVerifiedMany", {
                        count: report.total,
                        branches: report.branches.map((b) => b.name).join(", "),
                      })
                    : t(report.total === 1 ? "archive.unsyncedUnverifiedOne" : "archive.unsyncedUnverifiedMany", {
                        count: report.total,
                      })}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <div className="project-dialog-actions">
        <button type="button" autoFocus disabled={busy} onClick={later}>
          {t("archiveDue.later")}
        </button>
        <button type="button" disabled={busy} onClick={() => void run(() => true)}>
          {t("archiveDue.keepAll")}
        </button>
        <button
          type="button"
          className="danger"
          disabled={busy || !armed || ticked.length === 0}
          onClick={() => void run((a) => unticked.has(a.id))}
        >
          {t(ticked.length === 1 ? "archiveDue.deleteOne" : "archiveDue.deleteMany", { count: ticked.length })}
        </button>
      </div>
    </DialogShell>
  );
}
