import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";

import { useUiStyle } from "../../hooks/useUiStyle";
import type { AlertItem } from "../../lib/alerts";
import { dismissAttention } from "../../lib/cockpit/attention";
import type { AgentAskRef, Decisions, ScheduleProposalRef } from "../../lib/cockpit/decisions";
import type { RosterRow } from "../../lib/cockpit/roster";
import { useExperimental } from "../../lib/experimental";
import { useBarHidden } from "../../lib/projects/barHidden";
import { useT } from "../../lib/i18n";
import { lanternLook } from "../../lib/lantern/look";
import {
  quayCards,
  quayCount,
  quayHide,
  quayHideKey,
  quayPrimary,
  quayUnhidden,
  quayVisible,
  type QuayCard,
  type QuayItem,
} from "../../lib/lantern/quay";
import { THREAD_MESSAGE_MS } from "../../lib/lantern/threads";
import type { TabMessage } from "../../lib/window/tabsMcp";
import { useSettingsStore } from "../../stores/settings";
import { useTabMessages } from "../../stores/tabMessages";
import { useTabsStore } from "../../stores/tabs";
import { AgentScheduleProposal } from "../agents/AgentScheduleProposal";
import { formatAgo } from "../cockpit/cockpitFormat";
import { jumpToRow } from "../cockpit/CockpitRoster";
import { RootRailPopover } from "../cockpit/RootRail";
import { useCockpitScopes, useDecisionsFor, useScheduleProposals } from "../cockpit/useCockpitData";
import { ContextMenuPortal } from "../common/ContextMenuPortal";
import { CloseIcon, WarningIcon } from "../common/icons/Icon";
import { UntestedTag } from "../common/UntestedTag";
import { openAlertTarget } from "../header/AlertsMenu";
import { TabContinueButton } from "../tabs/TabLocalityBadges";
import { LanternLamp } from "./LanternLamp";
import { TabLampGlyph } from "./TabLampGlyph";
import { useLanternBloom } from "./LanternBloom";
import { lanternCliOfTab, useLampLabel } from "./tabLantern";
import { useDocumentVisible } from "./useDocumentVisible";
import { useSurfacing } from "./useSurfacing";

/**
 * The Quay (plan B2, concept §5.4–5.5): one row under the header, on the
 * header's own surface, with everything that waits on the user — the
 * cockpit's Needs-you groups (`useDecisionsFor`) — as chips. A chip keeps its
 * card's ring, wash and lamp and carries one action (`quayPrimary`); its line
 * opens the whole card as a popover, which acts through the same actions the
 * CockpitRail's rows use (the tab, Dismiss, ▶ Continue, the schedule
 * proposal's own card, the alert's own surface). The count chip opens the
 * full rail (`RootRailPopover`, which also loads push requests and markup
 * asks: those need a backend read, so the always-on band leaves them to it).
 *
 * Reads the live stores only (no clock, no backend read). While nothing waits
 * it keeps only the count chip: the rail has no other way in from a project
 * (the header's bell lists alerts only). Main window only, and held while the
 * window is hidden. Nothing in Classic.
 *
 * A chip's ✕ hides that card from the band only (`quayHide`): it still counts
 * and stays in the full rail, comes back when it starts waiting again (a new
 * question, turn or finish), and "N hidden" brings every hidden one back.
 * Remembered for this window's life, not across restarts.
 *
 * Hide mode (`lib/projects/barHidden`, the side panel's three-pills button) is
 * also the presenting switch: while it is on the band shows only the project
 * in scope (other projects' tab names stay off the screen) and no alerts at
 * all (mail subjects, appointments, due cards). The count chip counts only what
 * the band may show.
 */
export function LanternQuay() {
  if (useUiStyle() !== "lantern") return null;
  return <QuayBand />;
}

type QuayPayload =
  | { type: "row"; row: RosterRow }
  | { type: "ask"; ask: AgentAskRef }
  | { type: "schedule"; ref: ScheduleProposalRef; row?: RosterRow }
  | { type: "alert"; alert: AlertItem };

/** An alert worth a card: overdue or due now (the rest is the rail's list). */
function pressing(alert: AlertItem): boolean {
  return alert.severity === "overdue" || alert.severity === "now";
}

/** The decision groups as Quay cards. */
export function quayFromDecisions(decisions: Decisions): QuayCard<QuayPayload>[] {
  const { items } = decisions;
  const rows = (prefix: string, list: RosterRow[], at: (row: RosterRow) => number | undefined): QuayItem<QuayPayload>[] =>
    list.map((row) => ({ id: `${prefix}:${row.ptyId}`, at: at(row), ptyId: row.ptyId, item: { type: "row", row } }));
  const byPty = new Map([...items.asking, ...items.interrupted, ...items.unseen].map((row) => [row.ptyId, row]));
  return quayCards<QuayPayload>({
    asking: rows("asking", items.asking, (row) => row.facts.workingAt),
    agentAsks: items.agentAsks.map((ask) => ({
      id: `ask:${ask.row.ptyId}:${ask.id}`,
      at: ask.setAt,
      ptyId: ask.row.ptyId,
      item: { type: "ask", ask },
    })),
    interrupted: rows("interrupted", items.interrupted, (row) => row.facts.workingAt),
    schedule: items.schedule.map((ref) => ({
      id: `schedule:${ref.targetId}/${ref.schedule.id}`,
      ...(ref.ptyId ? { ptyId: ref.ptyId } : {}),
      item: { type: "schedule", ref, ...(ref.ptyId && byPty.get(ref.ptyId) ? { row: byPty.get(ref.ptyId) } : {}) },
    })),
    unseen: rows("unseen", items.unseen, (row) => row.facts.doneAt),
    alerts: items.alerts.filter(pressing).map((alert) => ({ id: `alert:${alert.id}`, item: { type: "alert", alert } })),
  });
}

function QuayBand() {
  const visible = useDocumentVisible();
  const [all, setAll] = useState<{ x: number; y: number } | null>(null);
  // Held here, not in the chips: those unmount while the window is hidden.
  const [hidden, setHidden] = useState<string[]>([]);
  const countRef = useRef<HTMLButtonElement>(null);
  if (!visible) return <section className="ln-quay" data-held="" aria-hidden="true" />;
  const toggleAll = () => {
    if (all) return setAll(null);
    const rect = countRef.current?.getBoundingClientRect();
    if (rect) setAll({ x: rect.left, y: rect.bottom + 4 });
  };
  return (
    <>
      <QuayChips
        countRef={countRef}
        onOpenAll={toggleAll}
        hidden={hidden}
        onHide={(key) => setHidden((list) => quayHide(list, key))}
        onShowHidden={() => setHidden([])}
      />
      {all && <RootRailPopover anchor={{ ...all, group: null }} onClose={() => setAll(null)} />}
    </>
  );
}

/** The chip whose whole card is open, and where its popover hangs. */
type OpenCard = { id: string; x: number; y: number };

function QuayChips({
  countRef,
  onOpenAll,
  hidden,
  onHide,
  onShowHidden,
}: {
  countRef: RefObject<HTMLButtonElement>;
  onOpenAll: () => void;
  hidden: readonly string[];
  onHide: (key: string) => void;
  onShowHidden: () => void;
}) {
  const t = useT();
  const solo = useBarHidden().solo;
  const inScope = useTabsStore((s) => s.scope);
  const allScopes = useCockpitScopes();
  const scopes = useMemo(
    () => (solo ? allScopes.filter((entry) => entry.scope.id === inScope) : allScopes),
    [solo, allScopes, inScope],
  );
  const schedules = useScheduleProposals(scopes);
  const extras = useMemo(() => ({ push: [], schedules, markup: [] }), [schedules]);
  const { decisions } = useDecisionsFor(scopes, extras);
  const cards = useMemo(() => {
    const all = quayFromDecisions(decisions);
    return solo ? all.filter((card) => card.group !== "alerts") : all;
  }, [decisions, solo]);
  const count = quayCount(cards);
  const unhidden = useMemo(() => quayUnhidden(cards, hidden), [cards, hidden]);
  const { shown, more } = quayVisible(unhidden.cards);
  const bandRef = useRef<HTMLElement>(null);
  useSurfacing(bandRef, shown);
  const [open, setOpen] = useState<OpenCard | null>(null);
  const openCard = open ? cards.find((card) => card.id === open.id) : undefined;
  // A card that left the Quay (answered, dismissed, seen) takes its popover along.
  useEffect(() => {
    if (open && !openCard) setOpen(null);
  }, [open, openCard]);
  const toggleCard = (id: string, anchor: HTMLElement) => {
    if (open?.id === id) return setOpen(null);
    const rect = anchor.getBoundingClientRect();
    setOpen({ id, x: rect.left, y: rect.bottom + 4 });
  };
  const empty = cards.length === 0;
  const countText =
    count.alerts === 0
      ? t("lantern.quay.waiting", { count: count.waiting })
      : t(count.alerts === 1 ? "lantern.quay.waitingAlert" : "lantern.quay.waitingAlerts", { count: count.waiting, alerts: count.alerts });
  return (
    <section ref={bandRef} className="ln-quay" data-empty={empty ? "" : undefined} aria-label={t("lantern.quay.title")}>
      <div className="ln-quay-head">
        <button ref={countRef} type="button" className="ln-quay-count" title={t("lantern.quay.openAll")} onClick={onOpenAll}>
          {empty ? t("lantern.quay.empty") : countText}
        </button>
        <UntestedTag id="lantern.quay" />
        <UntestedTag id="lantern.lamps" />
        <UntestedTag id="lantern.deckLamp" />
        <UntestedTag id="lantern.surfacing" />
        {!empty && <UntestedTag id="lantern.quayHide" />}
      </div>
      {!empty && (
        <div className="ln-quay-row" role="list">
          {shown.map((card) => (
            <QuayChip
              key={card.id}
              card={card}
              open={open?.id === card.id}
              onToggle={(anchor) => toggleCard(card.id, anchor)}
              onHide={() => {
                if (open?.id === card.id) setOpen(null);
                onHide(quayHideKey(card));
              }}
            />
          ))}
          {more > 0 && (
            <button type="button" className="ln-quay-more" onClick={onOpenAll}>
              {t("lantern.quay.more", { count: more })}
            </button>
          )}
          {unhidden.hidden > 0 && (
            <button type="button" className="ln-quay-more" title={t("lantern.quay.showHiddenTitle")} onClick={onShowHidden}>
              {t("lantern.quay.hiddenCount", { count: unhidden.hidden })}
            </button>
          )}
        </div>
      )}
      {open && openCard && (
        <ContextMenuPortal x={open.x} y={open.y} keepBelow className="context-menu ln-quay-pop" onClose={() => setOpen(null)}>
          <QuayCardView card={openCard} onDone={() => setOpen(null)} />
        </ContextMenuPortal>
      )}
    </section>
  );
}

/** The lamp at a card's head: its tab's, or an alert's warning mark. */
function CardLamp({ row }: { row?: RosterRow }) {
  const label = useLampLabel();
  if (!row) {
    return (
      <span className="ln-quay-mark" aria-hidden="true">
        <WarningIcon />
      </span>
    );
  }
  return <CardLampLit row={row} label={label} />;
}

/** A card's lamp: a button to the tab, with the bloom on hold, right click or
 *  the context-menu key (B4). */
function CardLampLit({ row, label }: { row: RosterRow; label: ReturnType<typeof useLampLabel> }) {
  const look = lanternLook(row.state, lanternCliOfTab(row.tab));
  const text = label(look, row.tab, row.tab.label);
  const bloom = useLanternBloom({ scope: row.scope.id, tab: row.tab, state: row.state, look, label: text });
  return (
    <>
      <LanternLamp
        look={look}
        size={20}
        as="button"
        glyph={<TabLampGlyph kind={row.tab.kind} />}
        className="ln-quay-lamp"
        label={text}
        data-ln-quay-pty={row.ptyId}
        style={{ "--ln-lamp-bg": "var(--ln-surface-2)" } as CSSProperties}
        onClick={() => jumpToRow(row.ptyId)}
        {...bloom.handlers}
      />
      {bloom.element}
    </>
  );
}

/** The tab that messaged this card's agent last, within the Threads window
 *  (plan B7): a card that came from a message says from whom. */
export function lastSenderTo(messages: readonly TabMessage[], tabId: string | undefined, now: number): TabMessage | null {
  if (!tabId) return null;
  let newest: TabMessage | null = null;
  for (const message of messages) {
    // A user's or the app's message has no sending tab.
    if (message.toTab !== tabId || !message.fromTab || message.fromTab === tabId) continue;
    const at = Date.parse(message.sentAt);
    if (!(at >= now - THREAD_MESSAGE_MS && at <= now)) continue;
    if (!newest || at > Date.parse(newest.sentAt)) newest = message;
  }
  return newest;
}

function FromChip({ row }: { row: RosterRow }) {
  const t = useT();
  const scope = row.scope.kind === "project" ? row.scope.id : undefined;
  const messages = useTabMessages(scope, !!row.tab.id);
  const tabs = useTabsStore((s) => (scope ? s.tabsByScope[scope] : undefined));
  const sender = lastSenderTo(messages, row.tab.id, Date.now());
  if (!sender) return null;
  const label = tabs?.find((tab) => tab.id === sender.fromTab)?.label ?? t("tabsMcp.closedTab");
  return (
    <span className="ln-quay-from" title={t("lantern.threads.fromTitle", { tab: label })}>
      {t("lantern.threads.from", { tab: label })}
      <UntestedTag id="lantern.threads" />
    </span>
  );
}

/** A card's row, if it has an agent tab behind it. */
function rowOf(payload: QuayPayload): RosterRow | undefined {
  switch (payload.type) {
    case "row":
      return payload.row;
    case "ask":
      return payload.ask.row;
    case "schedule":
      return payload.row;
    case "alert":
      return undefined;
  }
}

/** Who a card is about and what it says, shared by the chip and its card. */
function useCardText(card: QuayCard<QuayPayload>): { who: string; body: string } {
  const t = useT();
  const payload = card.item;
  switch (payload.type) {
    case "row":
      return {
        who: t("lantern.quay.who", { tab: payload.row.tab.label, where: payload.row.scope.name }),
        body:
          card.group === "asking"
            ? t("lantern.quay.askingBody")
            : card.group === "interrupted"
              ? t("lantern.quay.interruptedBody")
              : t("lantern.quay.finishedBody"),
      };
    case "ask":
      return { who: t("lantern.quay.who", { tab: payload.ask.row.tab.label, where: payload.ask.row.scope.name }), body: payload.ask.question };
    case "schedule":
      return {
        who: payload.row ? t("lantern.quay.who", { tab: payload.row.tab.label, where: payload.row.scope.name }) : t("lantern.quay.scheduleWho"),
        body: payload.ref.schedule.message,
      };
    case "alert":
      return { who: payload.alert.detail || t("lantern.quay.alertWho"), body: payload.alert.title };
  }
}

/** Whether an alert's own surface (mail, calendar, to-do board) is switched on. */
function useAlertOpenable(alert: AlertItem | undefined): boolean {
  const mailClient = useExperimental("mail_client");
  const calendarApp = useSettingsStore((s) => s.settings?.calendar_global_app ?? true);
  const todoBoard = useSettingsStore((s) => s.settings?.todo_board ?? true);
  if (!alert) return false;
  return alert.kind === "mail" ? mailClient : alert.kind === "event" ? calendarApp : todoBoard;
}

/**
 * One Quay item as a chip on the band's single row: the card's ring and wash,
 * its lamp (a button to the tab, with the bloom), one line naming it (an
 * alert by its own title), the age and one action (`quayPrimary`). The line
 * opens the whole card (`QuayCardView`) as a popover under the chip.
 */
function QuayChip({
  card,
  open,
  onToggle,
  onHide,
}: {
  card: QuayCard<QuayPayload>;
  open: boolean;
  onToggle: (anchor: HTMLElement) => void;
  onHide: () => void;
}) {
  const t = useT();
  const payload = card.item;
  const row = rowOf(payload);
  const alert = payload.type === "alert" ? payload.alert : undefined;
  const openable = useAlertOpenable(alert);
  const { who, body } = useCardText(card);
  const chipRef = useRef<HTMLElement>(null);
  const tab = row?.tab;
  const continuable = !!tab && (tab.kind === "agent" || tab.kind === "local_agent") && !!tab.scheduleTargetId;
  const primary = quayPrimary(card.group, { tab: !!row, continuable, openable });
  const line = alert ? alert.title : who;
  const toggle = () => {
    if (chipRef.current) onToggle(chipRef.current);
  };
  let action: ReactNode = null;
  if (primary === "answer" && row) {
    action = (
      <button type="button" className="settings-btn sm primary" onClick={() => jumpToRow(row.ptyId)}>
        {t("lantern.quay.answer")}
      </button>
    );
  } else if (primary === "continue" && tab) {
    action = <TabContinueButton tab={tab} stateClass="interrupted" />;
  } else if (primary === "open") {
    action = (
      <button
        type="button"
        className="settings-btn sm"
        onClick={() => {
          if (row) jumpToRow(row.ptyId);
          else if (alert) void openAlertTarget(alert);
        }}
      >
        {t("lantern.quay.open")}
      </button>
    );
  } else if (primary === "review") {
    action = (
      <button type="button" className="settings-btn sm" aria-expanded={open} onClick={toggle}>
        {t("lantern.quay.review")}
      </button>
    );
  }
  return (
    <article ref={chipRef} className="ln-quay-card" role="listitem" data-chip="" data-quay-id={card.id} data-kind={card.kind} data-group={card.group}>
      <CardLamp row={row} />
      <button
        type="button"
        className="ln-quay-who"
        title={`${who}\n${body}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggle}
      >
        {line}
      </button>
      {row && <FromChip row={row} />}
      {card.at !== undefined && <span className="ln-quay-age">{formatAgo(card.at, Date.now())}</span>}
      {action}
      <button type="button" className="ln-quay-hide" title={t("lantern.quay.hide")} aria-label={t("lantern.quay.hide")} onClick={onHide}>
        <CloseIcon size={12} />
      </button>
    </article>
  );
}

/** The whole card, in its chip's popover: who and what, the from chip, the
 *  body, and every action the cockpit rail's row has (Dismiss, Continue, the
 *  schedule proposal's own card, the alert's surface). `onDone` closes the
 *  popover once an action went to the tab or the alert. */
function QuayCardView({ card, onDone }: { card: QuayCard<QuayPayload>; onDone: () => void }) {
  const t = useT();
  const now = Date.now();
  const payload = card.item;
  const row = rowOf(payload);
  const alert = payload.type === "alert" ? payload.alert : undefined;
  const openable = useAlertOpenable(alert);
  const { who, body } = useCardText(card);
  const openButton = (primary: boolean, label = t("lantern.quay.open")) =>
    row ? (
      <button
        type="button"
        className={primary ? "settings-btn sm primary" : "settings-btn sm"}
        onClick={() => {
          jumpToRow(row.ptyId);
          onDone();
        }}
      >
        {label}
      </button>
    ) : null;

  let actions: ReactNode;
  switch (payload.type) {
    case "row":
      actions =
        card.group === "asking" ? (
          openButton(true, t("lantern.quay.answer"))
        ) : card.group === "interrupted" ? (
          <>
            {openButton(false)}
            <TabContinueButton tab={payload.row.tab} stateClass="interrupted" />
          </>
        ) : (
          openButton(false)
        );
      break;
    case "ask":
      actions = (
        <>
          {openButton(true, t("lantern.quay.answer"))}
          <button
            type="button"
            className="btn-quiet"
            title={t("cockpit.rail.agentAsksDismissTitle")}
            onClick={() => void dismissAttention(payload.ask.row.scope.id, payload.ask.row.tab.id, payload.ask.id)}
          >
            {t("cockpit.rail.agentAsksDismiss")}
          </button>
        </>
      );
      break;
    case "schedule":
      actions = <AgentScheduleProposal projectId={payload.ref.projectId} targetId={payload.ref.targetId} schedule={payload.ref.schedule} />;
      break;
    case "alert":
      actions =
        alert && openable ? (
          <button
            type="button"
            className="settings-btn sm"
            onClick={() => {
              void openAlertTarget(alert);
              onDone();
            }}
          >
            {t("lantern.quay.open")}
          </button>
        ) : null;
      break;
  }
  return (
    <article className="ln-quay-card" role="dialog" aria-label={who} data-kind={card.kind} data-group={card.group}>
      <header className="ln-quay-card-head">
        <CardLamp row={row} />
        <span className="ln-quay-who" title={who}>
          {who}
        </span>
        {row && <FromChip row={row} />}
        {card.at !== undefined && <span className="ln-quay-age">{formatAgo(card.at, now)}</span>}
      </header>
      <p className="ln-quay-body">{body}</p>
      {actions && <div className="ln-quay-actions">{actions}</div>}
    </article>
  );
}
