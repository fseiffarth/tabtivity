import { useMemo, useRef, useState, type CSSProperties } from "react";

import { useUiStyle } from "../../hooks/useUiStyle";
import type { Decisions } from "../../lib/cockpit/decisions";
import type { RosterRow } from "../../lib/cockpit/roster";
import { useT } from "../../lib/i18n";
import { lanternLook } from "../../lib/lantern/look";
import { useInboxShownStore } from "../../stores/inboxShown";
import { useTabsStore } from "../../stores/tabs";
import { jumpToRow } from "../cockpit/CockpitRoster";
import { RootRailPopover } from "../cockpit/RootRail";
import { useDecisionsFor, useScheduleProposals } from "../cockpit/useCockpitData";
import { useInboxScopes } from "../cockpit/useInboxData";
import { useNeedYouCount } from "../cockpit/useNeedYouCount";
import { UntestedTag } from "../common/UntestedTag";
import { LanternLamp } from "../lantern/LanternLamp";
import { TabLampGlyph } from "../lantern/TabLampGlyph";
import { lanternCliOfTab, useLampLabel } from "../lantern/tabLantern";
import { useDocumentVisible } from "../lantern/useDocumentVisible";
import { TabContinueButton } from "../tabs/TabLocalityBadges";

/** The Inbox view's door on the side panel's rail, while there is one. */
const INBOX_TAB = '.side-panel-reveal-rail [data-rail-view="inbox"]';

/**
 * The top bar's one "need you" button and the next item waiting (Lantern; it
 * stands where the Quay row stood). The count opens the side panel's Inbox, or
 * the Needs-you rail as a popover where there is no panel. Gone while nothing
 * waits, and while an Inbox is on screen, so nothing is counted twice. Reads
 * the live stores only.
 */
export function NeedYouButton() {
  const lantern = useUiStyle() === "lantern";
  const covered = useInboxShownStore((s) => s.shown > 0);
  const visible = useDocumentVisible();
  return lantern && !covered && visible ? <NeedYou /> : null;
}

interface NextItem {
  row: RosterRow;
  reason: string;
  kind: "asking" | "interrupted" | "other";
}

/** The first waiting item that is not the tab already on screen, in the rail's
 *  order. */
function useNextItem(decisions: Decisions): NextItem | null {
  const t = useT();
  const onScreen = useTabsStore((s) => (s.activeKey ? `${s.scope}:${s.activeKey}` : null));
  const { items } = decisions;
  const scheduled = items.schedule.flatMap((ref): NextItem[] => {
    const row = [...items.asking, ...items.interrupted, ...items.unseen].find((r) => r.ptyId === ref.ptyId);
    return row ? [{ row, reason: ref.schedule.message, kind: "other" }] : [];
  });
  const all: NextItem[] = [
    ...items.asking.map((row): NextItem => ({ row, reason: t("lantern.quay.askingBody"), kind: "asking" })),
    ...items.agentAsks.map((ask): NextItem => ({ row: ask.row, reason: ask.question, kind: "asking" })),
    ...items.interrupted.map((row): NextItem => ({ row, reason: t("lantern.quay.interruptedBody"), kind: "interrupted" })),
    ...scheduled,
  ];
  return all.find((item) => item.row.ptyId !== onScreen) ?? null;
}

function NeedYou() {
  const t = useT();
  const { scopes, only } = useInboxScopes();
  const count = useNeedYouCount(only);
  const schedules = useScheduleProposals(scopes);
  const extras = useMemo(() => ({ push: [], schedules, markup: [] }), [schedules]);
  const { decisions } = useDecisionsFor(scopes, extras, { withoutAlerts: true });
  const next = useNextItem(decisions);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [popover, setPopover] = useState<{ x: number; y: number } | null>(null);
  if (count === 0) return null;

  const open = () => {
    if (popover) return setPopover(null);
    if (document.querySelector(INBOX_TAB)) {
      window.dispatchEvent(new CustomEvent("app:reveal-side-panel", { detail: { view: "inbox" } }));
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) setPopover({ x: rect.left, y: rect.bottom + 4 });
  };
  return (
    <div className="ln-needyou no-drag">
      <button ref={buttonRef} type="button" className="ln-needyou-count" title={t("header.needYouOpen")} onClick={open}>
        <span className="ln-needyou-number">{count}</span>
        {t(count === 1 ? "header.needYouOne" : "header.needYou")}
      </button>
      {next && <Next item={next} />}
      <UntestedTag id="lantern.inbox.needYou" />
      {popover && <RootRailPopover anchor={{ ...popover, group: null }} onClose={() => setPopover(null)} />}
    </div>
  );
}

function Next({ item }: { item: NextItem }) {
  const t = useT();
  const label = useLampLabel();
  const { row, reason, kind } = item;
  const look = lanternLook(row.state, lanternCliOfTab(row.tab));
  const continuable = kind === "interrupted" && !!row.tab.scheduleTargetId;
  return (
    <span className="ln-needyou-next">
      <button type="button" className="ln-needyou-item" title={`${row.scope.name} · ${row.tab.label}\n${reason}`} onClick={() => jumpToRow(row.ptyId)}>
        <LanternLamp
          look={look}
          size={20}
          glyph={<TabLampGlyph kind={row.tab.kind} />}
          label={label(look, row.tab, row.tab.label)}
          style={{ "--ln-lamp-bg": "var(--ln-surface-2)" } as CSSProperties}
        />
        <span className="ln-needyou-name">{row.tab.label}</span>
        <span className="ln-needyou-reason">{reason}</span>
      </button>
      {continuable ? (
        <TabContinueButton tab={row.tab} stateClass="interrupted" />
      ) : (
        <button type="button" className="settings-btn sm" onClick={() => jumpToRow(row.ptyId)}>
          {t(kind === "asking" ? "lantern.quay.answer" : "lantern.quay.open")}
        </button>
      )}
    </span>
  );
}
