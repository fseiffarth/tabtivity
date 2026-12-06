// The phone's Tide (plan C2, concept §5.6): the shared `tideEvents` model fed
// with what the phone already holds — the activity list's turns and their
// tabs' upcoming scheduled prompts, and the desktop's alerts (meetings and
// due to-dos). No new request. The pill scrubs as a stepped slider, event to
// event, with Now as a stop of its own; it lists and jumps, it never
// re-lights a past state (Fixed decision 4).

import { tideEvents, tideNowIndex, type TideEvent, type TideInputs, type TideTurnInput } from "../../../../src/lib/lantern";
import type { ActivityTab, MobileAlertItem } from "../../api";
import { tabCli } from "./phoneLantern";

/** A finite ms stamp from an ISO string, else undefined. */
function stamp(at: string | undefined): number | undefined {
  if (!at) return undefined;
  const value = Date.parse(at);
  return Number.isFinite(value) ? value : undefined;
}

/** When an alert happens: its own time, else now plus how far away it is. */
function alertAt(item: MobileAlertItem, now: number): number | undefined {
  const at = stamp(item.at);
  if (at !== undefined) return at;
  if (item.minutes_away !== undefined) return now + item.minutes_away * 60_000;
  if (item.days_away !== undefined) return now + item.days_away * 86_400_000;
  return undefined;
}

/** The Tide's inputs from the activity list and the alerts. A turn sits at
 *  its start while it runs, else where it ended; a tab with no stamp is left
 *  out rather than guessed. */
export function phoneTideInputs(tabs: readonly ActivityTab[], alerts: readonly MobileAlertItem[], now: number): TideInputs {
  const turns: TideTurnInput[] = [];
  const comingUp: NonNullable<TideInputs["comingUp"]>[number][] = [];
  for (const tab of tabs) {
    const title = `${tab.project_label} · ${tab.label}`;
    const status = tab.agent_status;
    const at = status === "working" ? tab.turn_started_at ?? tab.working_at : tab.done_at ?? tab.working_at;
    if (tab.kind === "agent" && status && at !== undefined) turns.push({ ptyId: tab.id, title, at, state: status, cli: tabCli(tab) });
    for (const prompt of tab.schedules?.upcoming ?? []) {
      const due = stamp(prompt.at);
      if (due !== undefined) comingUp.push({ id: `${tab.id}:${prompt.at}`, kind: "schedule", at: due, title: prompt.text || title, ptyId: tab.id });
    }
  }
  const events: NonNullable<TideInputs["events"]>[number][] = [];
  const todos: NonNullable<TideInputs["todos"]>[number][] = [];
  alerts.forEach((item, index) => {
    const at = alertAt(item, now);
    if (at === undefined) return;
    if (item.kind === "event") events.push({ id: item.alert_id ?? `${index}`, start: at, title: item.title });
    else if (item.kind === "task" && item.task_id) todos.push({ id: item.task_id, due: at, title: item.title });
  });
  return { turns, comingUp, events, todos };
}

export type TideStop = { kind: "now"; at: number } | { kind: "event"; event: TideEvent };

/** The slider's stops: the past events, Now, the events ahead. */
export function tideStops(tabs: readonly ActivityTab[], alerts: readonly MobileAlertItem[], now: number): TideStop[] {
  const events = tideEvents(phoneTideInputs(tabs, alerts, now), now);
  const split = tideNowIndex(events, now);
  return [
    ...events.slice(0, split).map((event): TideStop => ({ kind: "event", event })),
    { kind: "now", at: now },
    ...events.slice(split).map((event): TideStop => ({ kind: "event", event })),
  ];
}

/** Where Now stands among the stops. */
export function nowStopIndex(stops: readonly TideStop[]): number {
  return Math.max(0, stops.findIndex((stop) => stop.kind === "now"));
}

/** One step of the scrub (an arrow, a drag past a stop), held to the ends. */
export function tideStep(length: number, index: number, delta: number): number {
  if (length <= 0) return 0;
  return Math.min(length - 1, Math.max(0, Math.round(index) + delta));
}

/** The first event ahead of Now, for the pill's "next:" line. */
export function nextAhead(stops: readonly TideStop[]): TideEvent | null {
  const at = nowStopIndex(stops);
  const next = stops[at + 1];
  return next?.kind === "event" ? next.event : null;
}
