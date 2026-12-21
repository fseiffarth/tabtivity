/**
 * A project's open markup objects as the phone last read them
 * (`docs/markup_objects_plan.md` §5, §6): one list per project, shared by
 * every surface that shows it — the markup view (its head switcher, its Next
 * chip, the re-read when a markup's `rev` moved), `MarkupsSheet`, the Project
 * screen's strip, the drawer's badge and an agent chat's bar — and one poll
 * behind them: every `MARKUPS_POLL` while at least one of them is on screen
 * and the page is visible, at once on an agent edge (`edge`), never while
 * hidden. A read that fails keeps the last list and says `unreachable`.
 *
 * The project's tabs come with it (the rows name the tab a round went to and
 * whether it works): fed by a screen that lists them anyway (`noteTabs`),
 * else read with the project's detail when a row names a tab not known yet —
 * at most every `TABS_EVERY_MS`.
 */
import { useCallback, useEffect, useState } from "react";
import { getProjectDetail, listMarkups, type MobileMarkupSummary, type TabRow } from "../api";
import { startVisiblePoll, type VisiblePoll } from "../visiblePoll";

/** How often the list is read while a markup surface is on screen. */
export const MARKUPS_POLL = 3_000;
/** How often the project's tabs may be read for the rows' names. */
const TABS_EVERY_MS = 15_000;

export type ProjectMarkups = {
  /** The open markups; null until the first read answered. */
  markups: MobileMarkupSummary[] | null;
  tabs: TabRow[];
  /** The last read failed: what is shown is the list before it. */
  unreachable: boolean;
};

const EMPTY: ProjectMarkups = { markups: null, tabs: [], unreachable: false };
const cache = new Map<string, ProjectMarkups>();
const listeners = new Map<string, Set<() => void>>();
const polls = new Map<string, { users: number; poll: VisiblePoll }>();
const tabsAt = new Map<string, number>();

function put(projectId: string, patch: Partial<ProjectMarkups>): void {
  const was = cache.get(projectId) ?? EMPTY;
  const next = { ...was, ...patch };
  if (next.markups === was.markups && next.tabs === was.tabs && next.unreachable === was.unreachable) return;
  cache.set(projectId, next);
  listeners.get(projectId)?.forEach((listener) => listener());
}

/** The list as last read (`EMPTY` before any). */
export function projectMarkups(projectId: string): ProjectMarkups {
  return cache.get(projectId) ?? EMPTY;
}

/** The project's tabs, from a screen that lists them anyway. */
export function noteTabs(projectId: string, tabs: readonly TabRow[]): void {
  if (!projectId) return;
  tabsAt.set(projectId, Date.now());
  put(projectId, { tabs: [...tabs] });
}

/** Whether two lists say the same (a poll that found nothing new changes
 * nothing on screen). */
function sameList(a: readonly MobileMarkupSummary[] | null, b: readonly MobileMarkupSummary[]): boolean {
  return a !== null && JSON.stringify(a) === JSON.stringify(b);
}

async function readTabs(projectId: string, signal?: AbortSignal): Promise<void> {
  tabsAt.set(projectId, Date.now());
  try {
    const detail = await getProjectDetail(projectId, signal);
    if (!signal?.aborted && Array.isArray(detail?.tabs)) put(projectId, { tabs: detail.tabs });
  } catch {
    // The rows name no tab until the next try.
  }
}

/** One read of the list (and, when a row names a tab not known, the tabs). */
export async function readProjectMarkups(projectId: string, signal?: AbortSignal): Promise<void> {
  let markups: MobileMarkupSummary[];
  try {
    markups = await listMarkups(projectId, signal);
  } catch {
    if (!signal?.aborted) put(projectId, { unreachable: true });
    return;
  }
  if (signal?.aborted) return;
  const was = projectMarkups(projectId);
  put(projectId, { markups: sameList(was.markups, markups) ? was.markups : markups, unreachable: false });
  const known = new Set(was.tabs.map((tab) => tab.id));
  const unknown = markups.some((row) => row.rounds.some((round) => round.tab && !known.has(round.tab)));
  const last = tabsAt.get(projectId);
  if ((last === undefined || (unknown && Date.now() - last > TABS_EVERY_MS))) void readTabs(projectId, signal);
}

/** Read the list again now (after a Finish, a Submit, an answer). */
export function refreshProjectMarkups(projectId: string): void {
  const running = polls.get(projectId);
  if (running) running.poll.now();
  else void readProjectMarkups(projectId);
}

/**
 * The project's open markups, kept fresh while `active`: the poll runs as
 * long as one active user holds it; `edge` (an agent's state) reads at once
 * when it changes. `projectId` empty or a `tab:` stand-in reads nothing.
 */
export function useProjectMarkups(projectId: string | null | undefined, active = true, edge?: unknown): ProjectMarkups & { refresh: () => void } {
  const id = projectId && !projectId.startsWith("tab:") ? projectId : "";
  const [state, setState] = useState<ProjectMarkups>(() => (id ? projectMarkups(id) : EMPTY));
  useEffect(() => {
    if (!id) { setState(EMPTY); return; }
    setState(projectMarkups(id));
    const listener = () => setState(projectMarkups(id));
    const set = listeners.get(id) ?? new Set();
    set.add(listener);
    listeners.set(id, set);
    return () => { set.delete(listener); };
  }, [id]);
  useEffect(() => {
    if (!id || !active) return;
    let running = polls.get(id);
    if (running) running.users += 1;
    else {
      running = { users: 1, poll: startVisiblePoll((signal) => readProjectMarkups(id, signal), MARKUPS_POLL) };
      polls.set(id, running);
    }
    const mine = running;
    return () => {
      mine.users -= 1;
      if (mine.users <= 0) {
        mine.poll.stop();
        if (polls.get(id) === mine) polls.delete(id);
      }
    };
  }, [id, active]);
  // An agent's turn ended or began: a question or a tick may have come.
  const first = useState(() => ({ edge }))[0];
  useEffect(() => {
    if (!id || !active || first.edge === edge) return;
    first.edge = edge;
    refreshProjectMarkups(id);
  }, [id, active, edge, first]);
  const refresh = useCallback(() => { if (id) refreshProjectMarkups(id); }, [id]);
  return { ...state, refresh };
}

/** Test hook: forget every list, listener and poll. */
export function resetProjectMarkupsForTests(): void {
  for (const { poll } of polls.values()) poll.stop();
  polls.clear();
  cache.clear();
  listeners.clear();
  tabsAt.clear();
}
