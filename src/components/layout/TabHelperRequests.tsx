import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";

import { useT } from "../../lib/i18n";
import { decideTabHelper, type TabHelper } from "../../lib/window/tabHelpers";
import { groupByAsker, shownHelperRequests, useTabHelpersStore, type HelperGroup } from "../../stores/tabHelpers";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore } from "../../stores/tabs";
import { UntestedTag } from "../common/UntestedTag";
import { stripInvisible } from "./RootReviewStrip";

/** The backend refusals of `tabs_mcp_helper_decide` the card says in words. */
const ERRORS = ["limit", "invalid", "not_found", "unavailable"] as const;

/** What the user may change on a card before approving. */
interface Edit {
  cli: string;
  model: string;
}
const editOf = (edits: Record<string, Edit>, helper: TabHelper): Edit => edits[helper.id] ?? { cli: helper.cli, model: helper.model ?? "" };

interface CliRow {
  bin: string;
  label: string;
  installed: boolean;
}

/** The installed agent CLIs, read once while the card is up. */
function useInstalledClis(active: boolean): CliRow[] {
  const [rows, setRows] = useState<CliRow[]>([]);
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    invoke<CliRow[]>("list_agents")
      .then((list) => { if (!stopped && Array.isArray(list)) setRows(list.filter((row) => row.installed)); })
      .catch(() => undefined);
    return () => { stopped = true; };
  }, [active]);
  return rows;
}

/** One request: its task as written, and the CLI and model the user may change before approving. */
function HelperRow({ helper, edit, clis, busy, onEdit, onDecide }: {
  helper: TabHelper;
  edit: Edit;
  clis: readonly CliRow[];
  busy: boolean;
  onEdit: (edit: Edit) => void;
  onDecide: (helper: TabHelper, approve: boolean) => void;
}) {
  const t = useT();
  const { cli, model } = edit;
  const setCli = (next: string) => onEdit({ ...edit, cli: next });
  const setModel = (next: string) => onEdit({ ...edit, model: next });
  const options = clis.some((row) => row.bin === cli) ? clis : [{ bin: cli, label: cli, installed: true }, ...clis];
  return (
    <div className="cal-alarm-row helper-request-row">
      <div className="cal-alarm-main">
        <div className="cal-alarm-event">{stripInvisible(helper.label)}</div>
        <p className="cockpit-note-text helper-request-task" title={t("tabHelper.task")}>{stripInvisible(helper.task)}</p>
        <div className="cal-alarm-when helper-request-edit">
          <label>
            {t("tabHelper.cli")}{" "}
            <select className="settings-input sm" value={cli} disabled={busy} onChange={(e) => setCli(e.target.value)}>
              {options.map((row) => (
                <option key={row.bin} value={row.bin}>{row.label}</option>
              ))}
            </select>
          </label>{" "}
          <label>
            {t("tabHelper.model")}{" "}
            <input
              type="text"
              className="settings-input sm"
              value={model}
              maxLength={256}
              placeholder={t("tabHelper.modelPlaceholder")}
              disabled={busy}
              onChange={(e) => setModel(e.target.value)}
            />
          </label>
        </div>
      </div>
      <div className="cal-alarm-actions">
        <button type="button" className="settings-btn" disabled={busy} onClick={() => onDecide(helper, false)}>
          {t("tabHelper.reject")}
        </button>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => onDecide(helper, true)}>
          {t("tabHelper.approve")}
        </button>
      </div>
    </div>
  );
}

/** One asking tab's section: who asks, from which project, and its requests. */
function GroupSection({ group, edits, clis, busy, onEdit, onDecide, onAll }: {
  group: HelperGroup;
  edits: Record<string, Edit>;
  clis: readonly CliRow[];
  busy: boolean;
  onEdit: (id: string, edit: Edit) => void;
  onDecide: (helper: TabHelper, approve: boolean) => void;
  onAll: (helpers: readonly TabHelper[], approve: boolean) => void;
}) {
  const t = useT();
  const tab = useTabsStore((s) => s.tabsByScope[group.scope]?.find((tab) => tab.id === group.parentTab)?.label);
  const project = useProjectsStore((s) => s.projects.find((p) => p.id === group.scope)?.name);
  const params = {
    tab: stripInvisible(tab ?? t("tabHelper.anAgent")),
    project: stripInvisible(project ?? group.scope),
    count: group.helpers.length,
  };
  return (
    <section className="helper-request-group">
      <div className="cal-alarm-when">{t(group.helpers.length === 1 ? "tabHelper.one" : "tabHelper.many", params)}</div>
      {group.helpers.map((helper) => (
        <HelperRow key={helper.id} helper={helper} edit={editOf(edits, helper)} clis={clis} busy={busy} onEdit={(e) => onEdit(helper.id, e)} onDecide={onDecide} />
      ))}
      {group.helpers.length > 1 && (
        <div className="cal-alarm-actions">
          <button type="button" className="settings-btn" disabled={busy} onClick={() => onAll(group.helpers, false)}>
            {t("tabHelper.rejectAll")}
          </button>
          <button type="button" className="btn-primary" disabled={busy} onClick={() => onAll(group.helpers, true)}>
            {t("tabHelper.approveAll")}
          </button>
        </div>
      )}
    </section>
  );
}

/**
 * Shell-mounted: the approval card for helper subagent requests
 * (`services::tab_helpers`), copied from `PrintRequestsHost`. An agent tab
 * asked, through `tabs_helper`, for a helper on another CLI or model; nothing
 * starts until you press Approve. One section per asking tab lists every
 * request it has waiting: its label and full task as the agent wrote them (plain
 * text, not by you), the CLI and model, which you may change here, then
 * Approve or Reject each, or all of that tab's at once. Later puts the card off
 * until another request arrives. Renders nothing while nothing waits.
 */
export function TabHelperRequestsHost() {
  const t = useT();
  const helpers = useTabHelpersStore((s) => s.helpers);
  const later = useTabHelpersStore((s) => s.later);
  const start = useTabHelpersStore((s) => s.start);
  const putOff = useTabHelpersStore((s) => s.putOff);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  useEffect(() => start(), [start]);
  const shown = shownHelperRequests({ helpers, later });
  const clis = useInstalledClis(shown.length > 0);
  if (shown.length === 0) return null;

  const decide = async (rows: readonly { helper: TabHelper; approve: boolean }[]) => {
    setBusy(true);
    setError("");
    try {
      for (const { helper, approve } of rows) {
        // Only what the user changed is sent: an untouched row keeps what was asked for.
        const edit = editOf(edits, helper);
        const changed = edit.cli !== helper.cli || edit.model.trim() !== (helper.model ?? "");
        try {
          await decideTabHelper(helper.id, approve, approve && changed ? { cli: edit.cli, model: edit.model.trim() } : {});
        } catch (e) {
          const code = String(e);
          const known = ERRORS.find((c) => c === code);
          setError(known ? t(`tabHelper.error.${known}`) : code);
        }
      }
    } finally {
      setBusy(false);
      void useTabHelpersStore.getState().refresh();
    }
  };

  return createPortal(
    <div className="cal-alarm-popup helper-request-popup" role="alertdialog" aria-label={t("tabHelper.cardTitle")} style={{ color: "var(--text-primary)" }}>
      <div className="cal-alarm-head">
        <span className="cal-alarm-title">
          {t("tabHelper.cardTitle")} <UntestedTag id="tabs.mcp.helpers" />
        </span>
        <button type="button" className="btn-quiet" onClick={() => putOff(shown.map((h) => h.id))}>
          {t("tabHelper.later")}
        </button>
      </div>
      <p className="cockpit-meta helper-request-note">{t("tabHelper.untrusted")}</p>
      {error && <p className="cockpit-meta" role="alert">{error}</p>}
      <div className="cal-alarm-list">
        {groupByAsker(shown).map((group) => (
          <GroupSection
            key={`${group.scope}/${group.parentTab}`}
            group={group}
            edits={edits}
            clis={clis}
            busy={busy}
            onEdit={(id, edit) => setEdits((all) => ({ ...all, [id]: edit }))}
            onDecide={(helper, approve) => void decide([{ helper, approve }])}
            onAll={(rows, approve) => void decide(rows.map((helper) => ({ helper, approve })))}
          />
        ))}
      </div>
    </div>,
    document.body,
  );
}
