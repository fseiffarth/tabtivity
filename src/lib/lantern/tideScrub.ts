/**
 * The Tide strip's scrub (`docs/lantern_ui_concept.md` §3.2, §5.6, plan B6):
 * a stepped slider over the events `tideEvents` returns. The marker rests at
 * Now (`null`); a step or a count chip moves it event to event; it never
 * re-lights a past state, it only names the event under it and jumps there.
 *
 * Pure, no store or i18n import.
 */
import { TIDE_AHEAD_MS, TIDE_PAST_MS, type TideEvent, type TideWindow } from "./tide";

/** Where `at` sits on the strip, 0 (the far past) to 100 (the far future),
 *  clamped. */
export function tidePercent(at: number, now: number, window: TideWindow = {}): number {
  const from = now - (window.pastMs ?? TIDE_PAST_MS);
  const to = now + (window.aheadMs ?? TIDE_AHEAD_MS);
  if (!(to > from)) return 0;
  const percent = ((at - from) / (to - from)) * 100;
  return Math.min(100, Math.max(0, Math.round(percent * 100) / 100));
}

/** The event a step from `index` (null = Now) lands on. Stepping back from
 *  Now lands on the newest past event, forward on the first one ahead (Now
 *  stays put with nothing on that side); stepping past either end of the list
 *  stays on the end. */
export function tideStep(events: readonly Pick<TideEvent, "at">[], index: number | null, delta: number, now: number): number | null {
  if (events.length === 0 || delta === 0) return index;
  if (index === null) {
    const ahead = events.findIndex((event) => event.at >= now);
    const firstAhead = ahead === -1 ? events.length : ahead;
    const target = delta < 0 ? firstAhead + delta : firstAhead + delta - 1;
    // Nothing on that side of Now: the marker stays where it is.
    if (delta < 0 && firstAhead === 0) return null;
    if (delta > 0 && firstAhead === events.length) return null;
    return Math.min(events.length - 1, Math.max(0, target));
  }
  return Math.min(events.length - 1, Math.max(0, index + delta));
}

/** The past and ahead counts for the strip's end chips ("7 away", "4
 *  ahead"). */
export function tideCounts(events: readonly Pick<TideEvent, "past">[]): { past: number; ahead: number } {
  let past = 0;
  for (const event of events) if (event.past) past += 1;
  return { past, ahead: events.length - past };
}

/** Where a count chip sends the marker: the away chip to the newest past
 *  event, the ahead chip to the first one ahead (`null` with nothing on that
 *  side, so the marker stays at Now). */
export function tideChipTarget(events: readonly Pick<TideEvent, "at">[], side: "past" | "ahead", now: number): number | null {
  return tideStep(events, null, side === "past" ? -1 : 1, now);
}

/** Which edge of the floating Go pill sits on the marker, so a pill near
 *  either end of the strip opens inward instead of running off the window. */
export function tidePillAnchor(percent: number): "start" | "middle" | "end" {
  if (percent < 12) return "start";
  if (percent > 88) return "end";
  return "middle";
}

/** Whole-hour ticks inside the window, as `{at, percent}`. */
export function tideHourTicks(now: number, window: TideWindow = {}, stepHours = 3): { at: number; percent: number }[] {
  const from = now - (window.pastMs ?? TIDE_PAST_MS);
  const to = now + (window.aheadMs ?? TIDE_AHEAD_MS);
  const first = new Date(from);
  first.setMinutes(0, 0, 0);
  if (first.getTime() < from) first.setHours(first.getHours() + 1);
  const ticks: { at: number; percent: number }[] = [];
  for (let at = first.getTime(); at <= to; at += 3_600_000) {
    if (new Date(at).getHours() % stepHours !== 0) continue;
    ticks.push({ at, percent: tidePercent(at, now, window) });
  }
  return ticks;
}
