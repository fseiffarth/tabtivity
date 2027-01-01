import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { LanternLamp } from "../../../../src/components/lantern/LanternLamp";
import { useT } from "../../../../src/lib/i18n";
import type { LanternLook } from "../../../../src/lib/lantern";
import { isUntested } from "../../../../src/lib/untested";
import { getActivity, type ActivityTab, type TabRow } from "../../api";
import { inboxGroups } from "../../homeParts";
import { readSeenDone } from "../../seenDone";
import { startVisiblePoll } from "../../visiblePoll";
import { lampLabel, TabRowGlyph } from "./LampButton";
import { tabLook } from "./phoneLantern";

/** The Inbox's own cadence (`NeedsYou`). */
const STRIP_POLL = 5_000;
const NONE: readonly ActivityTab[] = [];

/** The last list read, so the chat a lamp opens (the screen is re-keyed) draws
 *  its strip at once instead of jumping when the first read lands. */
let lastRows: readonly ActivityTab[] = NONE;

/** The agents that are asking, then the ones at work, across every project:
 *  what the chat's lamp strip switches between. Read only while `enabled`. */
export function useStripTabs(enabled: boolean): readonly ActivityTab[] {
  const [rows, setRows] = useState<readonly ActivityTab[]>(() => (enabled ? lastRows : NONE));
  useEffect(() => {
    if (!enabled) return;
    return startVisiblePoll((signal) => getActivity(signal).then(
      (list) => {
        if (signal.aborted || !Array.isArray(list?.tabs)) return;
        const groups = inboxGroups(list.tabs, readSeenDone());
        lastRows = [...groups.asking, ...groups.running];
        setRows(lastRows);
      },
      // The last list stands: one dropped read must not take the lamps away.
      () => {},
    ), STRIP_POLL).stop;
  }, [enabled]);
  return enabled ? rows : NONE;
}

/**
 * The phone chat's lamps under Lantern (`docs/ui_redesign_plan.md`, step 2):
 * one per agent that is asking or at work, each under its tab's name, and the
 * chat on screen among them. A tap switches chat; the chat's own lamp opens
 * its bloom, as the header's lamp does when there is nothing to switch to.
 * Upright it is a row under the header, which two lamps share between them
 * (`data-pair`), name and state beside each; sideways, the left edge
 * (`lantern-chat.css`), where each lamp also says its state.
 */
export function LampStrip({ rows, current, currentLook, onCurrent, onOpen }: {
  rows: readonly ActivityTab[];
  /** The tab on screen, under the label the desktop gives it now. */
  current: TabRow;
  /** Its lamp as the live screen lights it. */
  currentLook: LanternLook;
  onCurrent: () => void;
  onOpen: (row: ActivityTab) => void;
}) {
  const t = useT();
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    list.current?.querySelector<HTMLElement>('[aria-current="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [current.id]);
  const here = rows.some((row) => row.id === current.id);
  const shown: readonly (TabRow | ActivityTab)[] = here ? rows : [current, ...rows];
  return <nav className="ln-strip" data-pair={shown.length === 2 ? "" : undefined} aria-label={t("lantern.phone.strip.region")}>
    <ul ref={list}>
      {shown.map((row) => {
        const mine = row.id === current.id;
        const tab = mine ? current : row;
        const look = mine ? currentLook : tabLook(row);
        const label = lampLabel(t, tab, look);
        return <li key={row.id}><button
          type="button"
          className="ln-strip-item"
          data-kind={look.kind}
          aria-current={mine ? "true" : undefined}
          aria-haspopup={mine ? "dialog" : undefined}
          aria-label={label}
          disabled={!mine && !row.available}
          onClick={() => (mine ? onCurrent() : onOpen(row as ActivityTab))}
        >
          <LanternLamp look={look} size={32} glyph={<TabRowGlyph tab={tab} />} label={label} aria-hidden="true" />
          <span className="ln-strip-name" aria-hidden="true">{tab.label}</span>
          <span className="ln-strip-state" aria-hidden="true">{t(look.stateKey)}</span>
        </button></li>;
      })}
    </ul>
    {(isUntested("lantern.phone.lampStrip") || (shown.length === 2 && isUntested("lantern.phone.lampPair"))) && <span className="untested">{t("mobile.newTab.untested")}</span>}
  </nav>;
}
