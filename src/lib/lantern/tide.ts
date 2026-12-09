import type { MobileAgentState } from "../mobileAgentTurns";

/**
 * The Tide (`docs/lantern_ui_concept.md` §3.2, §5.6): one strip of time, the
 * last hours on the left and the night ahead on the right, every agent turn,
 * milestone, schedule, meeting and due to-do on it. v1 lists and jumps to
 * events; it never re-lights a past state (Fixed decision 4).
 *
 * Pure, no store or i18n import: each surface reads its own stores (the
 * desktop: activity, `lib/cockpit/tonight.ts`, calendar, to-do; the phone: what
 * its API returns) into {@link TideInputs} and draws what comes back. Times
 * are ms epoch.
 */

export type TideKind = "turn" | "milestone" | "schedule" | "warmup" | "chart" | "event" | "todo";

/** Where a click on an event goes. The surface owns the jump (focus a tab,
 *  open the calendar / to-do / schedule); null where there is nowhere to go. */
export type TideTarget =
  | { kind: "tab"; ptyId: string }
  | { kind: "schedule"; targetId: string; ptyId?: string }
  | { kind: "calendar"; eventId: string }
  | { kind: "todo"; cardId: string }
  | null;

export interface TideEvent {
  /** Unique within one result: `<kind>:<source id>`. */
  id: string;
  at: number;
  kind: TideKind;
  title: string;
  target: TideTarget;
  /** Before `now`. */
  past: boolean;
  /** An agent turn's state, for its capsule's stroke. */
  state?: MobileAgentState;
  /** An agent turn's CLI, for its monogram (`lanternMonogram`). */
  cli?: string;
  recurring?: boolean;
  /** A to-do whose due time has passed. */
  overdue?: boolean;
}

/** One agent turn: when it ended (or started, while it runs). */
export interface TideTurnInput {
  ptyId: string;
  /** The tab's label. */
  title: string;
  at: number;
  state: MobileAgentState;
  cli?: string;
}

/** A milestone an agent reported (`cockpitMeta.milestones`). */
export interface TideMilestoneInput {
  ptyId: string;
  at: number;
  title: string;
}

/** A *Coming up* item: `lib/cockpit/tonight.ts` `ComingUpItem` fits as is.
 *  `autoContinue` and any item without a time are standing states, not
 *  moments, and are left off the strip. */
export interface TideComingUpInput {
  id: string;
  kind: string;
  at: number | null;
  title: string;
  ptyId?: string;
  targetId?: string;
  recurring?: boolean;
}

export interface TideCalendarInput {
  id: string;
  start: number;
  title: string;
}

export interface TideTodoInput {
  id: string;
  due: number;
  title: string;
  /** A done card is not on the Tide. */
  done?: boolean;
}

export interface TideInputs {
  turns?: readonly TideTurnInput[];
  milestones?: readonly TideMilestoneInput[];
  comingUp?: readonly TideComingUpInput[];
  events?: readonly TideCalendarInput[];
  todos?: readonly TideTodoInput[];
}

/** How far the strip reaches (§5.6: about 6 h past to 12 h ahead). */
export const TIDE_PAST_MS = 6 * 3_600_000;
export const TIDE_AHEAD_MS = 12 * 3_600_000;

export interface TideWindow {
  pastMs?: number;
  aheadMs?: number;
}

/** Same-instant events sort in this order, then by id, so the list is stable. */
const KIND_ORDER: Record<TideKind, number> = { turn: 0, milestone: 1, schedule: 2, chart: 3, warmup: 4, event: 5, todo: 6 };

const COMING_UP_KINDS: Record<string, TideKind> = { schedule: "schedule", warmup: "warmup", chart: "chart", event: "event" };

/**
 * Every input inside the window around `now`, oldest first. An input with no
 * finite time, a done to-do and a standing *Coming up* state are left out.
 */
export function tideEvents(inputs: TideInputs, now: number, window: TideWindow = {}): TideEvent[] {
  const from = now - (window.pastMs ?? TIDE_PAST_MS);
  const to = now + (window.aheadMs ?? TIDE_AHEAD_MS);
  const out: TideEvent[] = [];
  const add = (event: Omit<TideEvent, "past">) => {
    if (!Number.isFinite(event.at) || event.at < from || event.at > to) return;
    out.push({ ...event, past: event.at < now });
  };
  for (const turn of inputs.turns ?? []) {
    add({
      id: `turn:${turn.ptyId}:${turn.at}`,
      at: turn.at,
      kind: "turn",
      title: turn.title,
      target: { kind: "tab", ptyId: turn.ptyId },
      state: turn.state,
      ...(turn.cli ? { cli: turn.cli } : {}),
    });
  }
  for (const milestone of inputs.milestones ?? []) {
    add({
      id: `milestone:${milestone.ptyId}:${milestone.at}`,
      at: milestone.at,
      kind: "milestone",
      title: milestone.title,
      target: { kind: "tab", ptyId: milestone.ptyId },
    });
  }
  for (const item of inputs.comingUp ?? []) {
    const kind = COMING_UP_KINDS[item.kind];
    if (!kind || item.at === null) continue;
    const target: TideTarget =
      kind === "event"
        ? { kind: "calendar", eventId: item.id }
        : item.targetId
          ? { kind: "schedule", targetId: item.targetId, ...(item.ptyId ? { ptyId: item.ptyId } : {}) }
          : item.ptyId
            ? { kind: "tab", ptyId: item.ptyId }
            : null;
    add({
      id: `${kind}:${item.id}`,
      at: item.at,
      kind,
      title: item.title,
      target,
      ...(item.recurring ? { recurring: true } : {}),
    });
  }
  for (const event of inputs.events ?? []) {
    add({ id: `event:${event.id}`, at: event.start, kind: "event", title: event.title, target: { kind: "calendar", eventId: event.id } });
  }
  for (const todo of inputs.todos ?? []) {
    if (todo.done) continue;
    add({
      id: `todo:${todo.id}`,
      at: todo.due,
      kind: "todo",
      title: todo.title,
      target: { kind: "todo", cardId: todo.id },
      ...(todo.due < now ? { overdue: true } : {}),
    });
  }
  // A calendar event that came both as a Coming up item and on its own is one event.
  const seen = new Set<string>();
  const unique = out.filter((event) => (seen.has(event.id) ? false : (seen.add(event.id), true)));
  return unique.sort((a, b) => a.at - b.at || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The index of the first event at or after `now` in a sorted list (the list's
 *  length when everything is past): where a scrub's "Now" lands. */
export function tideNowIndex(events: readonly TideEvent[], now: number): number {
  const index = events.findIndex((event) => event.at >= now);
  return index === -1 ? events.length : index;
}
