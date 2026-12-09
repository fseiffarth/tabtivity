import { useState } from "react";
import type { TideEvent, TideTarget } from "../../../../src/lib/lantern";
import { dateLocale, useT, type TranslationKey } from "../../../../src/lib/i18n";
import { isUntested } from "../../../../src/lib/untested";
import type { ActivityTab, MobileAlertItem } from "../../api";
import { nextAhead, nowStopIndex, tideStep, tideStops, type TideStop } from "./tidePhone";

const KIND_WORD: Partial<Record<TideEvent["kind"], TranslationKey>> = {
  turn: "lantern.phone.tide.kind.turn",
  schedule: "lantern.phone.tide.kind.schedule",
  event: "lantern.phone.tide.kind.event",
  todo: "lantern.phone.tide.kind.todo",
};

/** "14:32", or "Fri 14:32" off today. */
function clock(at: number, now: number): string {
  const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
  return new Intl.DateTimeFormat(dateLocale(), sameDay ? { hour: "2-digit", minute: "2-digit" } : { weekday: "short", hour: "2-digit", minute: "2-digit" }).format(at);
}

/**
 * The Tide pill (plan C2, concept §5.6): one line under the Quay deck — the
 * clock and what comes next — that opens into a stepped scrub over the
 * phone's own events: past turns, scheduled prompts, meetings and due to-dos
 * (`tideStops`). The slider jumps event to event with Now as a stop; the
 * caption names the stop, "Go there" opens it (the tab, the calendar, the
 * to-do card) and "Back to now" returns. It lists and jumps only.
 */
export function TidePill({ tabs, alerts, now, jump }: {
  tabs: readonly ActivityTab[];
  alerts: readonly MobileAlertItem[];
  now: number;
  jump: (target: NonNullable<TideTarget>) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const stops = tideStops(tabs, alerts, now);
  const home = nowStopIndex(stops);
  /** The stop under the marker, as an offset from Now, so a poll that adds
   *  an event earlier does not move what the reader is looking at off Now. */
  const [offset, setOffset] = useState(0);
  const index = tideStep(stops.length, home, offset);
  const stop: TideStop | undefined = stops[index];
  const next = nextAhead(stops);
  const nowLine = t("lantern.phone.tide.now", { time: clock(now, now) });
  const caption = (entry: TideStop | undefined): string => {
    if (!entry || entry.kind === "now") return nowLine;
    const kind = entry.event.overdue ? "lantern.phone.tide.kind.overdue" : KIND_WORD[entry.event.kind];
    return t("lantern.phone.tide.at", { time: clock(entry.event.at, now), kind: kind ? t(kind) : "", title: entry.event.title });
  };
  const summary = next ? t("lantern.phone.tide.next", { time: clock(next.at, now), title: next.title }) : t("lantern.phone.tide.quiet");
  const target = stop?.kind === "event" ? stop.event.target : null;
  return <section className="ln-tide" data-open={open ? "" : undefined} aria-label={t("lantern.phone.tide.region")}>
    <button type="button" className="ln-tide-pill" aria-expanded={open} title={t(open ? "lantern.phone.tide.fold" : "lantern.phone.tide.open")} onClick={() => setOpen((was) => !was)}>
      <span className="ln-tide-clock">{nowLine}</span>
      <span className="ln-tide-next">{summary}</span>
      {isUntested("lantern.phone.tide") && <span className="untested">{t("mobile.newTab.untested")}</span>}
    </button>
    {open && <div className="ln-tide-scrub">
      <input
        type="range"
        min={0}
        max={Math.max(0, stops.length - 1)}
        step={1}
        value={index}
        aria-label={t("lantern.phone.tide.scrub")}
        aria-valuetext={caption(stop)}
        onChange={(event) => setOffset(tideStep(stops.length, Number(event.target.value), 0) - home)}
      />
      <p className="ln-tide-caption" aria-live="polite" data-past={stop?.kind === "event" && stop.event.past ? "" : undefined}>{caption(stop)}</p>
      <div className="ln-tide-actions">
        <button type="button" className="primary" disabled={!target} onClick={() => target && jump(target)}>{t("lantern.phone.tide.go")}</button>
        <button type="button" disabled={stop?.kind === "now"} onClick={() => setOffset(0)}>{t("lantern.phone.tide.back")}</button>
      </div>
    </div>}
  </section>;
}
