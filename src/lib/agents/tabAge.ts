import { useSyncExternalStore, type CSSProperties } from "react";
import type { TabKind } from "../../stores/tabs/types";

/**
 * How long an agent tab has sat unused, as the length of the thin age bar
 * under its name: the desktop tab strip (`TabBar`) and the phone's tab cards
 * (`mobile-web` `TabCard`) draw the same reading from the tab's last-use mark
 * (`TabEntry.lastUsedAt`, the phone's `last_used_at`).
 *
 * Full while the tab was used within the hour, then shorter on a log scale
 * (each step reads about the same whether it is hours or days), down to a
 * stub at a week and beyond. Length only: the bar has one neutral colour and
 * no thresholds that mean anything of their own.
 */
/** The tab kinds that keep a last-use mark and draw an age bar: every agent
 *  tab, a local-model tab (`local_agent`) included — the phone's catalog
 *  already counts it as an agent (`services::mobile_control::discovery`). */
export function tabKindHasAge(kind: TabKind): boolean {
  return kind === "agent" || kind === "local_agent";
}

export const TAB_AGE_FULL_MS = 60 * 60_000;
export const TAB_AGE_STUB_MS = 7 * 24 * 60 * 60_000;
/** The stub a week-old tab keeps, so its bar still reads as "old", not absent. */
export const TAB_AGE_MIN_FRACTION = 0.12;

/** The age bar's length as a fraction of its track, or `undefined` when the
 *  tab has no last-use mark (never drawn as an empty bar: a missing reading
 *  is not "old"). A mark ahead of `now` (another machine's clock) reads as
 *  fresh. */
export function tabAgeFraction(lastUsedAt: number | undefined, now: number): number | undefined {
  if (typeof lastUsedAt !== "number" || !Number.isFinite(lastUsedAt) || lastUsedAt <= 0) return undefined;
  const idle = now - lastUsedAt;
  if (idle <= TAB_AGE_FULL_MS) return 1;
  if (idle >= TAB_AGE_STUB_MS) return TAB_AGE_MIN_FRACTION;
  const t = Math.log(idle / TAB_AGE_FULL_MS) / Math.log(TAB_AGE_STUB_MS / TAB_AGE_FULL_MS);
  return 1 - (1 - TAB_AGE_MIN_FRACTION) * t;
}

/** The fraction as the unitless CSS custom property the bar's fill reads
 *  (`calc(var(--tab-age) * 100%)`), rounded to whole percent so a re-render
 *  with the same reading writes the same style. */
export function tabAgeStyle(fraction: number): CSSProperties {
  return { "--tab-age": String(Math.round(fraction * 100) / 100) } as CSSProperties;
}

// ── A shared minute clock ───────────────────────────────────────────────────
// One interval for every bar on the page, running only while one is mounted.

const MINUTE_MS = 60_000;
const listeners = new Set<() => void>();
let minuteNow = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribeMinute(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === undefined) {
    minuteNow = Date.now();
    timer = setInterval(() => {
      minuteNow = Date.now();
      for (const l of listeners) l();
    }, MINUTE_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

function minuteSnapshot(): number {
  return minuteNow;
}

/** `Date.now()`, moved once a minute: enough for a bar whose steps are hours. */
export function useMinuteNow(): number {
  return useSyncExternalStore(subscribeMinute, minuteSnapshot);
}
