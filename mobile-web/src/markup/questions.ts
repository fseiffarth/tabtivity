import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, readMarkupAsks, readMarkupQuestions, type MarkupSource, type PhoneMarkupAsk } from "../api";
import type { MarkTick } from "./layer";
import { startVisiblePoll } from "../visiblePoll";

/** How often an open markup view (or a Focus chat) asks whether the agent has
 * a markup question, while it is on screen and the page is visible. */
export const MARKUP_ASK_POLL = 3_000;

/** Whether two listings show the same asks (or ticks) — a poll that found
 * nothing new leaves the card and the badges alone. */
function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The agent tab's open markup questions (`markup_ask`,
 * `docs/done/markup_questions_mcp_plan.md` P3), for the file `source` names — or
 * every open one, without a source (the Focus banner).
 *
 * Read now, every `MARKUP_ASK_POLL` while `active` and the page is visible,
 * at once when the page comes back, and on every change of `edge` (the
 * agent's state: an ask comes with the end of a turn). Never while hidden or
 * inactive, and not while `paused` (an answer on its way, so the card does not
 * flicker between the answer and its reopen). A closed desktop
 * (`desktop_unavailable`) and a refusal read as no ask — the card hides; a
 * dropped connection keeps what is shown until the next poll.
 *
 * The same read brings the agent's ticks for that file (`markup_done`,
 * `docs/done/markup_tick_approve_plan.md` §4) — none without a source.
 */
export function useMarkupAsks(tabId: string | undefined, source: MarkupSource | undefined, active: boolean, edge?: unknown, paused = false): {
  asks: PhoneMarkupAsk[];
  /** The agent's ticks on this file's sent marks, as the desktop holds them. */
  ticks: MarkTick[];
  /** Read again now (after an answer or a refusal). */
  refresh: () => void;
  /** Take one ask off the card at once (answered or dismissed here). */
  drop: (id: string) => void;
} {
  const [asks, setAsks] = useState<PhoneMarkupAsk[]>([]);
  const [ticks, setTicks] = useState<MarkTick[]>([]);
  const [tick, setTick] = useState(0);
  const sourceKey = !source ? "" : "files" in source ? `files:${source.files}` : `outbox:${source.outbox}`;
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const on = Boolean(tabId) && active && !paused;

  useEffect(() => {
    if (!tabId || !active) {
      setAsks((was) => (was.length ? [] : was));
      setTicks((was) => (was.length ? [] : was));
    }
  }, [tabId, active]);

  useEffect(() => {
    if (!on || !tabId) return;
    return startVisiblePoll((signal) => readMarkupQuestions(tabId, sourceRef.current, signal).then(
      (next) => {
        if (signal.aborted) return;
        setAsks((was) => (sameList(was, next.asks) ? was : next.asks));
        setTicks((was) => (sameList(was, next.ticks) ? was : next.ticks));
      },
      (error: unknown) => {
        if (signal.aborted) return;
        const code = error instanceof ApiError ? error.code : "";
        // Offline or slow: keep the card; the next poll retries.
        if (code === "offline" || code === "timeout") return;
        setAsks((was) => (was.length ? [] : was));
        setTicks((was) => (was.length ? [] : was));
      },
    ), MARKUP_ASK_POLL).stop;
  }, [on, tabId, sourceKey, edge, tick]);

  const refresh = useCallback(() => setTick((was) => was + 1), []);
  const drop = useCallback((id: string) => setAsks((was) => was.filter((ask) => ask.id !== id)), []);
  return { asks, ticks, refresh, drop };
}

/**
 * The open questions on one markup object (`docs/markup_objects_plan.md` §5):
 * every agent tab's, each naming the tab that asked (`tab`) — so a file opened
 * from anywhere shows them. Read as `useMarkupAsks` reads: now, every
 * `MARKUP_ASK_POLL` while `active` and the page is visible, on every change of
 * `edge`, never while `paused`. No object yet (`markupId` null): none.
 */
export function useMarkupObjectAsks(projectId: string, markupId: string | null, active: boolean, edge?: unknown, paused = false): {
  asks: PhoneMarkupAsk[];
  refresh: () => void;
  drop: (id: string) => void;
  /** The asks of `markupId` were read at least once (or failed to be). */
  read: boolean;
} {
  const [asks, setAsks] = useState<PhoneMarkupAsk[]>([]);
  const [readFor, setReadFor] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const on = !!projectId && !!markupId && active && !paused;
  useEffect(() => {
    if (!markupId || !active) setAsks((was) => (was.length ? [] : was));
  }, [markupId, active]);
  useEffect(() => {
    if (!on || !markupId) return;
    return startVisiblePoll((signal) => readMarkupAsks(projectId, markupId, signal).then(
      (next) => {
        if (signal.aborted) return;
        setAsks((was) => (sameList(was, next) ? was : next));
        setReadFor(markupId);
      },
      (error: unknown) => {
        if (signal.aborted) return;
        setReadFor(markupId);
        const code = error instanceof ApiError ? error.code : "";
        if (code === "offline" || code === "timeout") return;
        setAsks((was) => (was.length ? [] : was));
      },
    ), MARKUP_ASK_POLL).stop;
  }, [on, projectId, markupId, edge, tick]);
  const refresh = useCallback(() => setTick((was) => was + 1), []);
  const drop = useCallback((id: string) => setAsks((was) => was.filter((ask) => ask.id !== id)), []);
  return { asks, refresh, drop, read: !!markupId && readFor === markupId };
}
