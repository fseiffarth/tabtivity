import { useState } from "react";

import type { RosterRow } from "../../lib/cockpit/roster";
import { hostEventText, timeline } from "../../lib/cockpit/tabBoard";
import { useT } from "../../lib/i18n";
import { clearTabMessages, deliverTabMessages, type TabMessage } from "../../lib/window/tabsMcp";
import { queuePromptForTab } from "../../stores/agents/agentPrompts";
import { useProjectsStore } from "../../stores/projects";
import { useCockpitStore } from "../../stores/cockpit";
import { useRootOverlayStore } from "../../stores/rootOverlay";
import { useTabMessages } from "../../stores/tabMessages";
import { useTabsStore } from "../../stores/tabs";
import { useDialogs } from "../common/PromptDialogs";
import { UntestedTag } from "../common/UntestedTag";
import { formatClock } from "./cockpitFormat";
import { isServerClient } from "../../lib/transport/linkState";

/** Backend refusals of `tabs_mcp_deliver` the fold says in words. */
const DELIVER_ERRORS = ["off", "nothing_unread", "not_found"] as const;

/** Whether `tabId` has not read `m`: a direct message it received and did not
 *  ack, or a board post of another tab that is not in its `readBy`. */
function unreadBy(m: TabMessage, tabId: string): boolean {
  if (m.board) return m.fromTab !== tabId && !(m.readBy ?? []).includes(tabId);
  return m.toTab === tabId && !m.read;
}

/**
 * The Messages fold of the cockpit detail pane (`services::tabs_mcp`): every
 * message the shown tab sent or can read, with sender, recipient, time and
 * the full text: its direct messages, the board posts of its kind, your posts
 * to it and the app's events about it. The text is the sending agent's: plain
 * React text, never markup or a link, and never typed into a prompt. Your own
 * posts are marked. "Open board" goes to the project's Board. Deliver queues the host's
 * fixed notice (asking the tab to read its inbox) through the scheduler's
 * idle gate; Clear empties the project's mailbox. Project agent tabs only:
 * root, box and Tabby tabs are never on the lane.
 */
export function CockpitMessages({ row }: { row: RosterRow }) {
  const t = useT();
  const scope = row.scope.kind === "project" ? row.scope.id : undefined;
  const tabId = row.tab.id;
  const all = useTabMessages(scope, !!tabId, tabId);
  const tabs = useTabsStore((s) => (scope ? s.tabsByScope[scope] : undefined));
  const projectName = useProjectsStore((s) => s.projects.find((p) => p.id === scope)?.name ?? "");
  const { confirmAction, dialogs } = useDialogs();
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  if (!scope || !tabId) return null;
  // The backend filters to what this tab sent or can read; a stale answer for
  // another tab is dropped here too.
  const messages = timeline(all).filter((m) => m.toTab === tabId || m.fromTab === tabId || !!m.board);
  if (messages.length === 0) return null;
  const unread = messages.filter((m) => unreadBy(m, tabId)).length;
  const showsYours = messages.some((m) => m.kind === "user" || m.kind === "host");
  const labelOf = (id: string) => tabs?.find((tab) => tab.id === id)?.label ?? t("tabsMcp.closedTab");

  const deliver = async () => {
    setBusy(true);
    try {
      const { notice, scheduleTargetId } = await deliverTabMessages(scope, tabId);
      await queuePromptForTab(scope, scheduleTargetId, notice);
      setStatus(t("tabsMcp.delivered"));
    } catch (error) {
      const code = String(error);
      const known = DELIVER_ERRORS.find((c) => c === code);
      setStatus(known ? t(`tabsMcp.error.${known}`) : code);
    } finally {
      setBusy(false);
    }
  };
  // The Board is the project row's expansion in the Projects view.
  const openBoard = () => {
    useCockpitStore.getState().askBoard(scope);
    useRootOverlayStore.getState().openView("projects");
  };
  const clear = async () => {
    const ok = await confirmAction({
      title: t("tabsMcp.clearTitle"),
      body: t("tabsMcp.clearBody", { project: projectName }),
      confirmLabel: t("tabsMcp.clear"),
      danger: true,
    });
    if (!ok) return;
    await clearTabMessages(scope).catch(() => 0);
    setStatus("");
  };

  return (
    <details className="cockpit-detail-fold cockpit-agent-note" open={unread > 0}>
      <summary>
        {t("tabsMcp.fold", { count: messages.length })}
        {unread > 0 && <> · {t("tabsMcp.unreadCount", { count: unread })}</>} <UntestedTag id="tabs.mcp.traffic" /> {isServerClient() && <UntestedTag id="server.tabsMcp" />}
      </summary>
      <p className="cockpit-meta">{t(showsYours ? "tabsMcp.board.authored" : "tabsMcp.authored")}</p>
      {messages.map((m) => {
        const kind = m.kind ?? "tab";
        const mine = m.fromTab === tabId;
        const tag =
          kind === "user"
            ? t(m.board ? "tabsMcp.boardFromYou" : "tabsMcp.fromYou")
            : kind === "host"
              ? t("tabsMcp.fromApp")
              : m.board
                ? t(mine ? "tabsMcp.toAll" : "tabsMcp.boardFrom", { tab: labelOf(m.fromTab) })
                : t(mine ? "tabsMcp.to" : "tabsMcp.from", { tab: labelOf(mine ? m.toTab : m.fromTab) });
        const read = m.board ? !mine && (m.readBy ?? []).includes(tabId) : m.read;
        return (
          <div key={m.id} className="cockpit-note-field" data-kind={kind}>
            <span className={`cockpit-note-tag${kind === "user" ? " is-you" : ""}`}>{tag}</span>{" "}
            <span className="cockpit-meta">
              {formatClock(m.sentAtMs ?? Date.parse(m.sentAt))}
              {mine && m.board ? "" : ` · ${t(read ? "tabsMcp.read" : "tabsMcp.unread")}`}
            </span>
            <p className="cockpit-note-text">{kind === "host" ? hostEventText(m, labelOf, t) : m.text}</p>
          </div>
        );
      })}
      <p>
        <button
          type="button"
          className="settings-btn sm"
          disabled={busy || unread === 0}
          title={t("tabsMcp.deliverTitle")}
          onClick={() => void deliver()}
        >
          {t("tabsMcp.deliver")}
        </button>{" "}
        <UntestedTag id="tabs.mcp.deliver" />{" "}
        <button type="button" className="btn-quiet" title={t("tabsMcp.openBoardTitle")} onClick={openBoard}>
          {t("tabsMcp.openBoard")}
        </button>{" "}
        <button type="button" className="btn-quiet is-danger" onClick={() => void clear()}>
          {t("tabsMcp.clear")}
        </button>
      </p>
      {status && <p className="cockpit-meta" role="status">{status}</p>}
      {dialogs}
    </details>
  );
}
