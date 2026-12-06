/**
 * The Quay (`docs/lantern_ui_concept.md` §5.4, §5.5): everything waiting on
 * the user as one row of cards under the header. The cards come from the
 * cockpit's Needs-you groups (`lib/cockpit/decisions.ts`, `useDecisionsFor`);
 * this module only decides each card's kind, the order and the count chip.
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
