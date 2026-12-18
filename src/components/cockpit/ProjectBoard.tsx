import { useEffect, useMemo, useRef, useState } from "react";

import { boardWarnings, timeline, type BoardWarning } from "../../lib/cockpit/tabBoard";
import { isRosterAgentKind } from "../../lib/agents/agentRoster";
import { useT } from "../../lib/i18n";
import { clearTabMessages, postTabMessage, type TabMessage } from "../../lib/window/tabsMcp";
import { queuePromptForTab } from "../../stores/agents/agentPrompts";
import { useTabBoard, useTabChanged, useTabMessages, useTabMessagesStore } from "../../stores/tabMessages";
import { useTabsStore } from "../../stores/tabs";
import { useDialogs } from "../common/PromptDialogs";
import { UntestedTag } from "../common/UntestedTag";
import { WarningIcon } from "../common/icons/Icon";
import { formatClock } from "./cockpitFormat";

/** The backend refusals of `tabs_mcp_post` the composer says in words. */
const POST_ERRORS = ["off", "invalid", "too_large", "not_found", "inbox_full", "unavailable"] as const;

/** The post box sends at most what `tabs_mcp::MAX_TEXT_CHARS` accepts. */
const MAX_TEXT = 4000;

/** One host event as a sentence, from its structured fields. The fields are
 *  recorded by the app, but the paths in them were chosen by an agent: all of
 *  it is plain React text. */
function eventLine(m: TabMessage, labelOf: (id: string) => string, t: ReturnType<typeof useT>): string {
  const event = m.event ?? {};
  const name = typeof event.event === "string" ? event.event : "";
  const tab = typeof event.tab === "string" ? labelOf(event.tab) : labelOf(m.toTab);
  if (name === "claim_conflict") {
    const paths = Array.isArray(event.paths) ? event.paths.filter((p): p is string => typeof p === "string").join(", ") : "";
    return t("tabsMcp.board.event.claim_conflict", { tab, paths });
  }
  if (name === "helper") {
    return t("tabsMcp.board.event.helper", { tab, status: typeof event.status === "string" ? event.status : "" });
  }
  return t("tabsMcp.board.event.other", { event: name });
}

/**
 * A project's Board (`docs/tab_coordination_plan.md`, step 6), the expansion
 * of its row in the cockpit's Projects view: what its tabs claim (with a
 * warning where two claim or changed the same path), then ONE timeline in
 * time order of everything the lane carried (board posts, your posts, direct
 * messages between tabs and the app's own events, each with sender,
 * recipient and read state), then the composer.
 *
 * Text written by agent tabs is plain React text, never markup or a link, and
 * never typed into a prompt. Your own posts are stored as yours; what a tab
 * is asked to read is the host's fixed notice, queued through the scheduler's
 * idle gate exactly as Deliver does.
 */
export function ProjectBoard({ scope, projectName }: { scope: string; projectName: string }) {
  const t = useT();
  const messages = useTabMessages(scope);
  const board = useTabBoard(scope);
  const changed = useTabChanged(scope);
  const tabs = useTabsStore((s) => s.tabsByScope[scope]);
  const { confirmAction, dialogs } = useDialogs();
  const [to, setTo] = useState("");
  const [text, setText] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const agentTabs = useMemo(() => (tabs ?? []).filter((tab) => isRosterAgentKind(tab.kind) && !!tab.id), [tabs]);
  const labelOf = (id: string) => tabs?.find((tab) => tab.id === id)?.label || t("tabsMcp.closedTab");
  const target = agentTabs.some((tab) => tab.id === to) ? to : "";
  const rows = useMemo(() => timeline(messages), [messages]);
  const claims = board?.claims ?? [];
  const warnings = useMemo(() => boardWarnings(claims, changed), [claims, changed]);

  // The newest row is the one to see: keep the timeline scrolled to its end.
  const newest = rows[rows.length - 1]?.id;
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [newest]);

  const warningText = (w: BoardWarning): string => {
    const names = w.tabs.map(labelOf).join(", ");
    if (w.kind === "claimedChanged") {
      return t("tabsMcp.board.warn.claimedChanged", { changer: labelOf(w.tabs[1]), path: w.path, claimant: labelOf(w.tabs[0]) });
    }
    return t(w.kind === "claimed" ? "tabsMcp.board.warn.claimed" : "tabsMcp.board.warn.changed", { tabs: names, path: w.path });
  };
  const claimWarnings = (tab: string) => warnings.filter((w) => w.tabs.includes(tab));

  const post = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setStatus("");
    try {
      const { notice, scheduleTargetIds } = await postTabMessage(scope, body, target || undefined);
      for (const target of scheduleTargetIds) await queuePromptForTab(scope, target, notice).catch(() => undefined);
      setText("");
      setStatus(t("tabsMcp.board.posted"));
    } catch (error) {
      const code = String(error);
      const known = POST_ERRORS.find((c) => c === code);
      setStatus(known ? t(`tabsMcp.error.${known}`) : code);
    } finally {
      setBusy(false);
    }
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
    void useTabMessagesStore.getState().refresh(scope);
    void useTabMessagesStore.getState().refreshBoard(scope);
  };

  if (board && !board.available) {
    return (
      <div className="cockpit-board cockpit-detail-fold" role="region" aria-label={t("tabsMcp.board.region", { project: projectName })}>
        <p className="cockpit-meta" role="status">{t("tabsMcp.board.unavailable")}</p>
        <button type="button" className="btn-quiet is-danger" onClick={() => void clear()}>{t("tabsMcp.clear")}</button>
        {dialogs}
      </div>
    );
  }

  return (
    <div className="cockpit-board cockpit-detail-fold" role="region" aria-label={t("tabsMcp.board.region", { project: projectName })}>
      <div className="cockpit-board-head">
        <span className="cockpit-meta">{t("tabsMcp.board.claims")}</span> <UntestedTag id="tabs.mcp.board" />
        <button type="button" className="btn-quiet" onClick={() => void useTabMessagesStore.getState().refreshChanged(scope)}>
          {t("tabsMcp.board.refreshChanged")}
        </button>
      </div>
      {claims.length === 0 && <p className="cockpit-meta">{t("tabsMcp.board.noClaims")}</p>}
      {claims.map((claim) => (
        <div key={claim.tab} className="cockpit-note-field cockpit-board-claim">
          <span className="cockpit-note-tag">{labelOf(claim.tab)}</span>{" "}
          <span className="cockpit-meta">{t("tabsMcp.board.claimedAt", { time: formatClock(claim.atMs) })}</span>
          <p className="cockpit-note-text">
            {claim.paths.join(", ")}
            {claim.note ? ` · ${claim.note}` : ""}
          </p>
          {claimWarnings(claim.tab).map((w) => (
            <p key={`${w.kind}/${w.path}/${w.tabs.join()}`} className="cockpit-board-warn">
              <WarningIcon /> {warningText(w)}
            </p>
          ))}
        </div>
      ))}
      {changed?.partial && <p className="cockpit-meta">{t("tabsMcp.board.changedPartial")}</p>}

      <div className="cockpit-board-head">
        <span className="cockpit-meta">{t("tabsMcp.board.timeline")}</span>
      </div>
      <p className="cockpit-meta">{t("tabsMcp.board.authored")}</p>
      {rows.length === 0 && <p className="cockpit-meta">{t("tabsMcp.board.empty")}</p>}
      <div className="cockpit-board-timeline" ref={listRef}>
        {rows.map((m) => {
          const kind = m.kind ?? "tab";
          const from = kind === "user" ? t("tabsMcp.board.you") : kind === "host" ? t("tabsMcp.board.app") : labelOf(m.fromTab);
          const recipient = m.board || !m.toTab ? t("tabsMcp.board.allTabs") : labelOf(m.toTab);
          const readers = m.readBy ?? [];
          const read = m.board
            ? readers.length > 0 ? t("tabsMcp.board.readBy", { tabs: readers.map(labelOf).join(", ") }) : t("tabsMcp.unread")
            : t(m.read ? "tabsMcp.read" : "tabsMcp.unread");
          return (
            <div key={m.id} className="cockpit-note-field cockpit-board-row" data-kind={kind}>
              <span className={`cockpit-note-tag${kind === "user" ? " is-you" : ""}`}>{t("tabsMcp.board.route", { from, to: recipient })}</span>{" "}
              <span className="cockpit-meta">{formatClock(m.sentAtMs ?? Date.parse(m.sentAt))} · {read}</span>
              <p className="cockpit-note-text">{kind === "host" ? eventLine(m, labelOf, t) : m.text}</p>
            </div>
          );
        })}
      </div>

      <form
        className="cockpit-board-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void post();
        }}
      >
        <label className="cockpit-meta">
          {t("tabsMcp.board.composeTo")}{" "}
          <select className="settings-input sm" value={target} onChange={(e) => setTo(e.target.value)}>
            <option value="">{t("tabsMcp.board.toAll")}</option>
            {agentTabs.map((tab) => (
              <option key={tab.id} value={tab.id}>{tab.label}</option>
            ))}
          </select>
        </label>
        <textarea
          className="settings-input"
          rows={2}
          maxLength={MAX_TEXT}
          value={text}
          placeholder={t("tabsMcp.board.composePlaceholder")}
          aria-label={t("tabsMcp.board.composeLabel")}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void post();
            }
          }}
        />
        <button type="submit" className="settings-btn sm" disabled={busy || !text.trim()} title={t("tabsMcp.board.postTitle")}>
          {t("tabsMcp.board.post")}
        </button>
      </form>
      {status && <p className="cockpit-meta" role="status">{status}</p>}
      {dialogs}
    </div>
  );
}
