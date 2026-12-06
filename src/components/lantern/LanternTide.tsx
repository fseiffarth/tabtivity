import { useEffect, useMemo, useState, type KeyboardEvent } from "react";

import { useUiStyle } from "../../hooks/useUiStyle";
import type { AlertItem } from "../../lib/alerts";
import { currentMilestones } from "../../lib/cockpit/agentNotes";
import { scheduleItems, warmupItems } from "../../lib/cockpit/tonight";
import { useT, type TranslationKey } from "../../lib/i18n";
import { tideEvents, tideNowIndex, type TideCalendarInput, type TideEvent, type TideComingUpInput, type TideKind, type TideMilestoneInput, type TideTarget, type TideTodoInput, type TideTurnInput } from "../../lib/lantern/tide";
import { tideCounts, tideHourTicks, tidePercent, tideStep } from "../../lib/lantern/tideScrub";
import { useActivityStore } from "../../stores/activity";
import { scheduleCacheKey, useAgentSchedulesStore } from "../../stores/agents/agentSchedules";
import { useCalendarStore } from "../../stores/calendar/calendar";
import { useSettingsStore } from "../../stores/settings";
import { useTodoStore } from "../../stores/todo";
import { formatClock } from "../cockpit/cockpitFormat";
import { jumpToRow } from "../cockpit/CockpitRoster";
import { useCockpitScopes, useLoadSchedules } from "../cockpit/useCockpitData";
import { UntestedTag } from "../common/UntestedTag";
import { useAlertsFeed } from "../files/useAlertsFeed";
import { lanternCliOfTab, tabLanternState } from "./tabLantern";
import { useDocumentVisible } from "./useDocumentVisible";

/**
 * The Tide (plan B6, concept §3.2, §5.6): a strip along the window's bottom
 * edge with the last six hours and the next twelve — agent turns, the
 * milestones agents reported, schedules and warm-ups ahead, meetings and due
 * to-dos (`tideEvents` over the stores the cockpit's Tonight view reads). A
 * range input scrubs event to event, the caption names the one under the
 * marker, Enter or Go jumps there (the tab, the calendar, the to-do board),
 * Now returns. It lists and jumps; it never re-lights a past state.
 *
 * Main window only; its minute clock stops while the window is hidden.
 * Nothing in Classic.
 */
export function LanternTide() {
  if (useUiStyle() !== "lantern") return null;
  return <TideHost />;
}

function TideHost() {
  const visible = useDocumentVisible();
  if (!visible) return <footer className="ln-tide" data-held="" aria-hidden="true" />;
  return <TideStrip />;
}

const KIND_LABEL: Record<TideKind, TranslationKey> = {
  turn: "lantern.tide.kind.turn",
  milestone: "lantern.tide.kind.milestone",
  schedule: "lantern.tide.kind.schedule",
  warmup: "lantern.tide.kind.warmup",
  chart: "lantern.tide.kind.chart",
  event: "lantern.tide.kind.event",
  todo: "lantern.tide.kind.todo",
};

/** A local wall-clock stamp (`"YYYY-MM-DDTHH:MM"`) or a date (`"YYYY-MM-DD"`,
 *  read as the end of that day, as the alert list reads a date-only due). */
export function alertTime(at: string | null, allDay: boolean): number | null {
  if (!at) return null;
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(at);
  if (date) return new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3]), 23, 59).getTime();
  if (allDay) return null;
  const ms = new Date(at).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** The alert feed's timed events and dated tasks as Tide inputs. */
export function alertTideInputs(items: readonly AlertItem[]): { events: TideCalendarInput[]; todos: TideTodoInput[] } {
  const events: TideCalendarInput[] = [];
  const todos: TideTodoInput[] = [];
  for (const item of items) {
    if (item.kind === "event" && !item.allDay) {
      const start = alertTime(item.at, false);
      if (start !== null) events.push({ id: item.id, start, title: item.title });
    } else if (item.kind === "task") {
      const due = alertTime(item.at, item.allDay);
      if (due !== null) todos.push({ id: item.source.taskId ?? item.id, due, title: item.title });
    }
  }
  return { events, todos };
}

/** Go where an event points. */
function jumpTo(target: TideTarget): void {
  if (!target) return;
  switch (target.kind) {
    case "tab":
      jumpToRow(target.ptyId);
      return;
    case "schedule":
      if (target.ptyId) jumpToRow(target.ptyId);
      return;
    case "calendar":
      useCalendarStore.getState().openOverlay();
      return;
    case "todo":
      useTodoStore.getState().openCard(target.cardId);
      return;
  }
}

/** A minute clock, while mounted. */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

/** Everything on the Tide around `now`, from the live stores (and the
 *  schedules the cockpit's own loader keeps current). */
function useTideEvents(now: number): TideEvent[] {
  const scopes = useCockpitScopes();
  useLoadSchedules(scopes);
  const busy = useActivityStore((s) => s.busyByTab);
  const attention = useActivityStore((s) => s.attentionByTab);
  const lastDone = useActivityStore((s) => s.lastDoneByTab);
  const schedules = useAgentSchedulesStore((s) => s.byTarget);
  const cron = useSettingsStore((s) => s.settings?.agent_cron);
  const alerts = useAlertsFeed();
  return useMemo(() => {
    const inputs: { turns: TideTurnInput[]; milestones: TideMilestoneInput[]; comingUp: TideComingUpInput[] } = { turns: [], milestones: [], comingUp: [] };
    for (const { scope, tabs } of scopes) {
      for (const tab of tabs) {
        const ptyId = `${scope.id}:${tab.key}`;
        const cli = lanternCliOfTab(tab);
        if (busy[ptyId]) {
          inputs.turns.push({ ptyId, title: tab.label, at: now, state: "working", cli });
        } else if (lastDone[ptyId] !== undefined) {
          const state = tabLanternState(ptyId, tab.kind, false, attention[ptyId], lastDone[ptyId]);
          inputs.turns.push({ ptyId, title: tab.label, at: lastDone[ptyId], state: state === "question" || state === "interrupted" ? state : "done", cli });
        }
        for (const milestone of currentMilestones(tab.cockpitMeta)) {
          inputs.milestones.push({ ptyId, at: milestone.at, title: milestone.text });
        }
        if (!tab.scheduleTargetId) continue;
        const rules = schedules[scheduleCacheKey(scope.id, tab.scheduleTargetId)] ?? [];
        inputs.comingUp.push(
          ...scheduleItems(rules, { scope: scope.id, scopeName: scope.name, tabLabel: tab.label, ptyId, targetId: tab.scheduleTargetId }, now),
        );
      }
    }
    inputs.comingUp.push(...warmupItems(cron, now));
    const fromAlerts = alerts.enabled ? alertTideInputs(alerts.items) : { events: [], todos: [] };
    return tideEvents({ ...inputs, ...fromAlerts }, now);
  }, [scopes, busy, attention, lastDone, schedules, cron, alerts.enabled, alerts.items, now]);
}

function TideStrip() {
  const t = useT();
  const now = useMinute();
  const events = useTideEvents(now);
  const [index, setIndex] = useState<number | null>(null);
  // A list that shrank under the marker sends it home.
  const picked = index !== null && index < events.length ? events[index] : null;
  const counts = tideCounts(events);
  const ticks = useMemo(() => tideHourTicks(now), [now]);
  const nowPercent = tidePercent(now, now);
  const caption = picked
    ? t("lantern.tide.caption", { time: formatClock(picked.at), kind: t(KIND_LABEL[picked.kind]), title: picked.title })
    : events.length === 0
      ? t("lantern.tide.empty")
      : t("lantern.tide.nowCaption", { time: formatClock(now) });
  const step = (delta: number) => setIndex((current) => tideStep(events, current !== null && current < events.length ? current : null, delta, now));
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      e.preventDefault();
      step(-1);
    } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      e.preventDefault();
      step(1);
    } else if (e.key === "Enter" && picked) {
      e.preventDefault();
      jumpTo(picked.target);
    } else if (e.key === "Escape" || e.key === "Home") {
      e.preventDefault();
      setIndex(null);
    }
  };
  const restIndex = Math.min(tideNowIndex(events, now), Math.max(0, events.length - 1));
  return (
    <footer className="ln-tide" aria-label={t("lantern.tide.title")}>
      <span className="ln-tide-chip" data-side="past">
        {t("lantern.tide.away", { count: counts.past })}
      </span>
      <div className="ln-tide-track">
        {ticks.map((tick) => (
          <span key={tick.at} className="ln-tide-tick" style={{ left: `${tick.percent}%` }} aria-hidden="true">
            {formatClock(tick.at)}
          </span>
        ))}
        {events.map((event, i) => (
          <span
            key={event.id}
            className="ln-tide-dot"
            data-kind={event.kind}
            data-state={event.state}
            data-past={event.past ? "" : undefined}
            data-overdue={event.overdue ? "" : undefined}
            data-picked={i === index ? "" : undefined}
            style={{ left: `${tidePercent(event.at, now)}%` }}
            aria-hidden="true"
          />
        ))}
        <span className="ln-tide-now" style={{ left: `${nowPercent}%` }} aria-hidden="true" />
        {picked && <span className="ln-tide-marker" style={{ left: `${tidePercent(picked.at, now)}%` }} aria-hidden="true" />}
        {events.length > 0 && (
          <input
            type="range"
            className="ln-tide-range"
            min={0}
            max={events.length - 1}
            step={1}
            value={picked ? index! : restIndex}
            aria-label={t("lantern.tide.scrub")}
            aria-valuetext={caption}
            onChange={(e) => setIndex(Number(e.target.value))}
            onKeyDown={onKeyDown}
          />
        )}
      </div>
      <span className="ln-tide-caption" aria-live="polite" title={caption}>
        {caption}
      </span>
      <button type="button" className="ln-tide-btn" disabled={!picked?.target} onClick={() => picked && jumpTo(picked.target)}>
        {t("lantern.tide.go")}
      </button>
      <button type="button" className="ln-tide-btn" disabled={!picked} onClick={() => setIndex(null)}>
        {t("lantern.tide.now")}
      </button>
      <span className="ln-tide-chip" data-side="ahead">
        {t("lantern.tide.ahead", { count: counts.ahead })}
      </span>
      <UntestedTag id="lantern.tide" />
    </footer>
  );
}
