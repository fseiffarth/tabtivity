/**
 * The Quay (`docs/lantern_ui_concept.md` §5.4, §5.5): everything waiting on
 * the user as one row of chips under the header, each opening its full card.
 * The cards come from the cockpit's Needs-you groups
 * (`lib/cockpit/decisions.ts`, `useDecisionsFor`); this module only decides
 * each card's kind, the order, the count chip and a chip's one action.
 *
 * Pure, no store or i18n import. The payload `T` is whatever the surface
 * renders the card from (a roster row, an agent's question, an alert).
 */

/** The decision groups a card can come from (the rail's groups). */
export type QuayGroup = "asking" | "agentAsks" | "interrupted" | "push" | "schedule" | "markup" | "unseen" | "alerts";

/** One card recipe, the ring and wash change per kind (§5.4). */
export type QuayKind = "alert" | "question" | "approval" | "markup" | "finished";

export const QUAY_KIND_OF: Record<QuayGroup, QuayKind> = {
  interrupted: "alert",
  alerts: "alert",
  asking: "question",
  agentAsks: "question",
  push: "approval",
  schedule: "approval",
  markup: "markup",
  unseen: "finished",
};

/** The Quay's order: alerts, questions, approvals, markup, finished (§5.4). */
export const QUAY_KIND_ORDER: readonly QuayKind[] = ["alert", "question", "approval", "markup", "finished"];

export interface QuayItem<T> {
  /** Unique across groups: the card's React key and its Surfacing identity. */
  id: string;
  /** When it started waiting (ms epoch); unknown sorts last in its kind. */
  at?: number;
  /** The agent tab it belongs to, `<scope>:<tab key>`: its lamp surfaces. */
  ptyId?: string;
  item: T;
}

export interface QuayCard<T> extends QuayItem<T> {
  group: QuayGroup;
  kind: QuayKind;
}

/** Every group's items as cards, alerts first and oldest first within a kind
 *  (the order is stable: same-time cards keep their group's order). */
export function quayCards<T>(groups: Partial<Record<QuayGroup, readonly QuayItem<T>[]>>): QuayCard<T>[] {
  const cards: (QuayCard<T> & { seq: number })[] = [];
  let seq = 0;
  for (const [group, items] of Object.entries(groups) as [QuayGroup, readonly QuayItem<T>[] | undefined][]) {
    for (const item of items ?? []) cards.push({ ...item, group, kind: QUAY_KIND_OF[group], seq: seq++ });
  }
  const rank = (kind: QuayKind) => QUAY_KIND_ORDER.indexOf(kind);
  const time = (at: number | undefined) => (at !== undefined && Number.isFinite(at) ? at : Number.POSITIVE_INFINITY);
  cards.sort((a, b) => rank(a.kind) - rank(b.kind) || time(a.at) - time(b.at) || a.seq - b.seq);
  return cards.map(({ seq: _seq, ...card }) => card);
}

export interface QuayCount {
  /** Questions, approvals and markup: what the user has to decide. */
  waiting: number;
  alerts: number;
  /** Finished turns nobody has seen: on the Quay, but not "waiting". */
  finished: number;
}

/** The count chip's numbers ("3 waiting · 1 alert"). */
export function quayCount(cards: readonly Pick<QuayCard<unknown>, "kind">[]): QuayCount {
  const count: QuayCount = { waiting: 0, alerts: 0, finished: 0 };
  for (const card of cards) {
    if (card.kind === "alert") count.alerts += 1;
    else if (card.kind === "finished") count.finished += 1;
    else count.waiting += 1;
  }
  return count;
}

/** A Quay chip's one action. The whole card (body, Dismiss, the schedule
 *  proposal's own buttons) is a click on the chip's title away. */
export type QuayPrimary = "answer" | "continue" | "open" | "review";

/** What a chip can act on: its agent tab, a Continue for an interrupted turn
 *  (the tab can take one), an alert's own surface (switched on). */
export interface QuayAbility {
  tab: boolean;
  continuable?: boolean;
  openable?: boolean;
}

/** The chip's primary action: Answer a question, Continue an interrupted turn
 *  that can be continued (else Open its tab), Open a finished tab, a markup ask's
 *  tab or an alert with a surface, Review (the whole card) for an approval or
 *  anything that has no tab to go to. `null` when nothing can act: the chip
 *  still opens its card. */
export function quayPrimary(group: QuayGroup, can: QuayAbility): QuayPrimary | null {
  switch (group) {
    case "asking":
    case "agentAsks":
      return can.tab ? "answer" : "review";
    case "interrupted":
      return can.continuable && can.tab ? "continue" : can.tab ? "open" : "review";
    case "push":
    case "schedule":
      return "review";
    case "markup":
      return can.tab ? "open" : "review";
    case "unseen":
      return can.tab ? "open" : null;
    case "alerts":
      return can.openable ? "open" : null;
  }
}

/** How many cards the band shows before its "+N more" chip. */
export const QUAY_VISIBLE = 5;

/** The cards the band draws and how many are left for "+N more". */
export function quayVisible<T>(cards: readonly T[], limit = QUAY_VISIBLE): { shown: T[]; more: number } {
  return { shown: cards.slice(0, limit), more: Math.max(0, cards.length - limit) };
}

/** Cards present now that were not there before (by id): the ones whose lamp
 *  may surface. The first reading of a band surfaces nothing. */
export function newlySurfaced(previous: ReadonlySet<string> | null, cards: readonly { id: string }[]): string[] {
  if (!previous) return [];
  return cards.filter((card) => !previous.has(card.id)).map((card) => card.id);
}

/** What the band remembers of a card the user hid: its id and when it began
 *  waiting, so the same tab asking or finishing again comes back. */
export function quayHideKey(card: Pick<QuayItem<unknown>, "id" | "at">): string {
  return `${card.id}@${card.at !== undefined && Number.isFinite(card.at) ? card.at : ""}`;
}

/** How many hidden keys the band keeps (oldest dropped first). */
export const QUAY_HIDDEN_CAP = 200;

/** The hidden keys with one more, deduplicated and capped. */
export function quayHide(hidden: readonly string[], key: string, cap = QUAY_HIDDEN_CAP): string[] {
  const next = [...hidden.filter((k) => k !== key), key];
  return next.length > cap ? next.slice(next.length - cap) : next;
}

/** The cards still on the band, and how many present cards are hidden. */
export function quayUnhidden<T extends Pick<QuayItem<unknown>, "id" | "at">>(
  cards: readonly T[],
  hidden: readonly string[],
): { cards: T[]; hidden: number } {
  if (hidden.length === 0) return { cards: [...cards], hidden: 0 };
  const set = new Set(hidden);
  const kept = cards.filter((card) => !set.has(quayHideKey(card)));
  return { cards: kept, hidden: cards.length - kept.length };
}
