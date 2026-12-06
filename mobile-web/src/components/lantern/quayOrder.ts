// The Quay deck's order (plan C2, concept §5.4/§5.5): pure, so the deck, its
// "Later" and Surfacing read the same cards the tests do. The cards are Needs
// you's own rows (`needsYouGroups.ts` and the desktop's alerts) — Lantern
// draws them as a deck, it does not decide anew what waits on the reader.

import type { ActivityTab, MobileAlertItem } from "../../api";

export type QuayCard =
  | { key: string; kind: "asking" | "interrupted" | "finished"; tab: ActivityTab }
  | { key: string; kind: "alert"; alert: MobileAlertItem; urgent: boolean };

/** An alert's key: its handle, else the row's own facts (Needs you's key). */
export function alertKey(item: MobileAlertItem, index: number): string {
  return `alert:${item.alert_id ?? `${item.kind}-${item.at ?? ""}-${item.title}-${index}`}`;
}

/**
 * Every card, front first: an overdue or due-now alert (the red ones), then
 * the tabs asking or cut off in `needsYouGroups`' order (a question first),
 * then the finished tabs not opened here yet, then the other alerts
 * (reminders of what is coming).
 */
export function quayCards(asking: readonly ActivityTab[], finished: readonly ActivityTab[], alerts: readonly MobileAlertItem[]): QuayCard[] {
  const alertCards = alerts.map((alert, index): QuayCard => ({
    key: alertKey(alert, index),
    kind: "alert",
    alert,
    urgent: alert.severity === "overdue" || alert.severity === "now",
  }));
  const urgent = alertCards.filter((card) => card.kind === "alert" && card.urgent);
  const later = alertCards.filter((card) => card.kind === "alert" && !card.urgent);
  return [
    ...urgent,
    ...asking.map((tab): QuayCard => ({ key: `tab:${tab.id}`, kind: tab.agent_status === "interrupted" ? "interrupted" : "asking", tab })),
    ...finished.map((tab): QuayCard => ({ key: `tab:${tab.id}`, kind: "finished", tab })),
    ...later,
  ];
}

/** The deck as drawn: the cards no "Later" touched in their own order, then
 *  the ones sent back, in the order they were sent (the latest last). A key
 *  whose card is gone is ignored. */
export function deckOrder(cards: readonly QuayCard[], later: readonly string[]): QuayCard[] {
  const byKey = new Map(cards.map((card) => [card.key, card]));
  const back = later.filter((key, index) => byKey.has(key) && later.indexOf(key) === index);
  const sent = new Set(back);
  return [...cards.filter((card) => !sent.has(card.key)), ...back.map((key) => byKey.get(key) as QuayCard)];
}

/** "Later" on `key`: it goes to the very back. */
export function sendLater(later: readonly string[], key: string): string[] {
  return [...later.filter((entry) => entry !== key), key];
}

/** The Later list without the cards that left the deck, so it cannot grow
 *  without bound and a card that comes back later starts at its own place. */
export function pruneLater(later: readonly string[], cards: readonly QuayCard[]): string[] {
  const keys = new Set(cards.map((card) => card.key));
  const kept = later.filter((key) => keys.has(key));
  return kept.length === later.length ? (later as string[]) : kept;
}

/**
 * Surfacing (concept §3.1): the key of the front card when it is a tab that
 * just started asking — not on the deck the last time it was drawn. Null on
 * the first draw (`previous` null: nothing surfaced, the list just arrived)
 * and for every other front card. `front` is the deck's first card's key and
 * kind — all the deck's effect holds on to between draws.
 */
export function surfacingKey(previous: ReadonlySet<string> | null, front: Pick<QuayCard, "key" | "kind"> | undefined): string | null {
  if (previous === null || !front || front.kind !== "asking" || previous.has(front.key)) return null;
  return front.key;
}
