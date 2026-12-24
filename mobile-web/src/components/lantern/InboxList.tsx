import { useContext, type ComponentType, type ReactNode } from "react";
import type { IconProps } from "../../../../src/components/common/icons/Icon";
import { LanternLamp } from "../../../../src/components/lantern/LanternLamp";
import { useT } from "../../../../src/lib/i18n";
import { isUntested } from "../../../../src/lib/untested";
import { lastPrompt } from "../../agentPrompts";
import type { ActivityTab, MobileAlertItem } from "../../api";
import { CheckIcon, ChevronRightIcon } from "../../glyphs";
import type { InboxGroups } from "../../homeParts";
import { since } from "../../needsYouGroups";
import { ageLabel } from "../../terminal/fileLabels";
import { lampLabel, TabRowGlyph } from "./LampButton";
import { tabLook } from "./phoneLantern";
import { SelectedTab } from "./selectedTab";

type Band = "asking" | "review" | "running" | "today";
const bandId = (band: Band) => `inbox-${band}`;

/**
 * The Inbox under Lantern (`docs/ui_redesign_plan.md`, step 1): what waits on
 * the reader, then what is worth a look, what runs, and today's mail, to-dos
 * and meetings. `NeedsYou` owns the reads and the acts; this only draws them.
 * A question names its tab and opens the chat: the desktop reports that a tab
 * asks, not what it asks (step 3).
 */
export function InboxList({ groups, loaded, now, alerts, markups, openTab, continueKey, continuing, onContinue, alertOpener, alertIcon, alertTime, alertDoneLabel, finishing, onFinish }: {
  groups: InboxGroups;
  /** False until the first answer: no count and no "nothing waits" before it. */
  loaded: boolean;
  now: number;
  alerts: MobileAlertItem[];
  /** The Markups row, when marks wait on the reader; first of the review band. */
  markups: ReactNode;
  openTab: (tab: ActivityTab) => void;
  continueKey: (tab: ActivityTab) => string | null;
  continuing: string | null;
  onContinue: (tab: ActivityTab, key: string) => void;
  alertOpener: (item: MobileAlertItem) => (() => void) | undefined;
  alertIcon: (item: MobileAlertItem) => ComponentType<IconProps>;
  alertTime: (item: MobileAlertItem) => string;
  alertDoneLabel: (item: MobileAlertItem) => string;
  finishing: string | null;
  onFinish: (alertId: string) => void;
}) {
  const t = useT();
  const selected = useContext(SelectedTab);
  /** A tab row's marks: the steering row, and the one whose chat is beside. */
  const row = (tab: ActivityTab) => ({ "data-steer-row": tab.id, "aria-current": tab.id === selected ? ("true" as const) : undefined });
  const counts: { band: Band; label: string; count: number }[] = [
    { band: "asking", label: t("mobile.home.needsYou"), count: groups.asking.length },
    { band: "review", label: t("mobile.inbox.review"), count: groups.review.length + (markups ? 1 : 0) },
    { band: "running", label: t("mobile.inbox.running"), count: groups.running.length },
    { band: "today", label: t("mobile.inbox.today"), count: alerts.length },
  ];
  const age = (at: number | undefined) => (at === undefined ? null : ageLabel((now - at) / 1000, t));
  const lamp = (tab: ActivityTab) => {
    const look = tabLook(tab);
    return <LanternLamp look={look} size={32} glyph={<TabRowGlyph tab={tab} />} label={lampLabel(t, tab, look)} aria-hidden="true" />;
  };
  /** Title, then state, age and project on one line (the project is what a
   * narrow row cuts). The state word carries the colour. */
  const copy = (tab: ActivityTab, at: number | undefined) => {
    const look = tabLook(tab);
    return <span className="inbox-copy">
      <strong>{tab.label}</strong>
      <small><span className="inbox-state" data-kind={look.kind}>{t(look.stateKey)}</span>{age(at) && ` · ${age(at)}`}{` · ${tab.project_label}`}</small>
    </span>;
  };
  const heading = (band: Band) => {
    const entry = counts.find((row) => row.band === band)!;
    return <h2 id={bandId(band)} tabIndex={-1}>{entry.label} <span>{entry.count}</span></h2>;
  };
  return <div className="inbox">
    <nav className="inbox-counts" aria-label={t("mobile.inbox.jump")}>
      {counts.map(({ band, label, count }) => <button
        key={band}
        data-band={band}
        className={count > 0 ? "lit" : undefined}
        disabled={!loaded || count === 0}
        aria-label={loaded ? t("mobile.home.glanceCount", { label, count }) : label}
        onClick={() => {
          const target = document.getElementById(bandId(band));
          target?.scrollIntoView?.({ block: "start" });
          target?.focus({ preventScroll: true });
        }}
      ><strong aria-hidden="true">{loaded ? count : "–"}</strong><span aria-hidden="true">{label}</span></button>)}
      {isUntested("mobile.inbox") && <span className="untested">{t("mobile.newTab.untested")}</span>}
    </nav>
    {groups.asking.length > 0 && <section aria-labelledby={bandId("asking")}>
      {heading("asking")}
      <div className="inbox-asks">{groups.asking.map((tab) => {
        const asked = lastPrompt(tab);
        return <article key={tab.id} className="inbox-ask" aria-label={tab.label}>
          <button className="inbox-row" {...row(tab)} onClick={() => openTab(tab)}>{lamp(tab)}{copy(tab, since(tab))}<ChevronRightIcon size="18px" /></button>
          {asked && <p>{t("lantern.phone.quay.youAsked", { text: asked.text })}</p>}
          {/* Violet marks one next step. With several agents asking, none of
              them is it, and a row of violet buttons would invite a slip. */}
          <button className={groups.asking.length === 1 ? "inbox-act primary" : "inbox-act"} onClick={() => openTab(tab)}>{t("lantern.phone.quay.answer")}</button>
        </article>;
      })}</div>
    </section>}
    {counts[1].count > 0 && <section aria-labelledby={bandId("review")}>
      {heading("review")}
      <div className="inbox-rows">
        {markups}
        {groups.review.map((tab) => {
          const key = continueKey(tab);
          return <div className="inbox-line" key={tab.id}>
            <button className="inbox-row" {...row(tab)} onClick={() => openTab(tab)}>{lamp(tab)}{copy(tab, since(tab))}</button>
            {key && <button
              className="inbox-act"
              disabled={continuing !== null}
              onClick={() => onContinue(tab, key)}
              title={t("tabBar.continueTitle")}
              aria-label={t("mobile.inbox.continueTab", { label: tab.label })}
            >{continuing === key ? "…" : t("tabBar.continue")}</button>}
          </div>;
        })}
      </div>
    </section>}
    {groups.running.length > 0 && <section aria-labelledby={bandId("running")}>
      {heading("running")}
      <div className="inbox-rows">{groups.running.map((tab) => <div className="inbox-line" key={tab.id}>
        <button className="inbox-row" {...row(tab)} onClick={() => openTab(tab)}>{lamp(tab)}{copy(tab, tab.turn_started_at)}</button>
      </div>)}</div>
    </section>}
    {alerts.length > 0 && <section aria-labelledby={bandId("today")}>
      {heading("today")}
      <div className="inbox-rows">{alerts.map((item, index) => {
        const opener = alertOpener(item);
        const AlertIcon = alertIcon(item);
        const contents = <>
          <span className="inbox-tile" aria-hidden="true"><AlertIcon /></span>
          <span className="inbox-copy"><strong>{item.title}</strong><small>{item.detail && `${item.detail} · `}{alertTime(item)}</small></span>
        </>;
        const alertId = item.alert_id;
        return <div className="inbox-line" key={alertId ?? `${item.kind}-${item.at ?? ""}-${item.title}-${index}`}>
          {opener ? <button className="inbox-row" onClick={opener}>{contents}</button> : <div className="inbox-row">{contents}</div>}
          {alertId && <button className="inbox-act inbox-done" disabled={finishing !== null} onClick={() => onFinish(alertId)} title={alertDoneLabel(item)} aria-label={alertDoneLabel(item)}>{finishing === alertId ? "…" : <CheckIcon size="1em" />}</button>}
        </div>;
      })}</div>
    </section>}
    {loaded && counts.every((row) => row.count === 0) && <p className="inbox-clear">{t("lantern.phone.quay.empty")}</p>}
  </div>;
}
