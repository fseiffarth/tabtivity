/**
 * Threads (`docs/lantern_ui_concept.md` §3.4): a line between two agents that
 * messaged each other (`stores/tabMessages.ts`) or where one handed its
 * session to the other (Continue in another CLI / in a new session).
 *
 * Pure, no store or i18n import. Ids are opaque: whatever the caller keys its
 * lamps by (`TabMessage.fromTab`/`toTab` are tab ids). A pair is undirected.
 */

/** A message between two tabs: `lib/window/tabsMcp.ts` `TabMessage` fits as
 *  is (`sentAt` RFC 3339); a ms epoch is read too. */
export interface ThreadMessageInput {
  fromTab: string;
  toTab: string;
  sentAt: string | number;
}

/** A session handed from one tab to another. Nothing records these yet: the
 *  surface that runs the hand-off keeps them (`docs/context/lantern_ui.md`). */
export interface ThreadHandoffInput {
  fromTab: string;
  toTab: string;
  at: number;
}

export interface ThreadPair {
  /** `a|b`, the two ids in sorted order: stable across renders. */
  key: string;
  a: string;
  b: string;
  /** What joins them: messages, a hand-off, or both. */
  kind: "message" | "handoff" | "both";
  /** Messages inside the window, either way. */
  messages: number;
  /** The newest message or hand-off. */
  lastAt: number;
  /** Who sent the newest message or made the newest hand-off (the travelling
   *  dot runs from this end). */
  lastFrom: string;
  /** A message newer than `freshMs`: the one moment a dot may travel. */
  fresh: boolean;
  /** Whether `a` / `b` received a message or a hand-off inside the window:
   *  the ends that get the thread's arrowhead. */
  toA: boolean;
  toB: boolean;
}

/** How long a message keeps its thread drawn (plan B7: ten minutes). */
export const THREAD_MESSAGE_MS = 10 * 60_000;
/** How long after a message its dot may still travel once. */
export const THREAD_FRESH_MS = 5_000;

export interface ThreadWindow {
  messageMs?: number;
  freshMs?: number;
}

function epoch(value: string | number): number {
  return typeof value === "number" ? value : Date.parse(value);
}

/**
 * Every pair joined by a message inside the last `messageMs` or by a hand-off
 * (any age: the caller passes the hand-offs it still wants drawn), newest
 * first. A tab messaging itself and an unreadable time are skipped.
 */
export function threadPairs(
  messages: readonly ThreadMessageInput[],
  handoffs: readonly ThreadHandoffInput[],
  now: number,
  window: ThreadWindow = {},
): ThreadPair[] {
  const since = now - (window.messageMs ?? THREAD_MESSAGE_MS);
  const freshSince = now - (window.freshMs ?? THREAD_FRESH_MS);
  const pairs = new Map<string, ThreadPair>();
  const touch = (from: string, to: string, at: number, via: "message" | "handoff") => {
    if (!from || !to || from === to || !Number.isFinite(at)) return;
    const [a, b] = from < to ? [from, to] : [to, from];
    const key = `${a}|${b}`;
    const pair: ThreadPair = pairs.get(key) ?? { key, a, b, kind: via, messages: 0, lastAt: -Infinity, lastFrom: from, fresh: false, toA: false, toB: false };
    if (pair.kind !== via) pair.kind = "both";
    if (to === a) pair.toA = true;
    else pair.toB = true;
    if (via === "message") {
      pair.messages += 1;
      if (at >= freshSince && at <= now) pair.fresh = true;
    }
    if (at > pair.lastAt) {
      pair.lastAt = at;
      pair.lastFrom = from;
    }
    pairs.set(key, pair);
  };
  for (const message of messages) {
    const at = epoch(message.sentAt);
    if (at < since) continue;
    touch(message.fromTab, message.toTab, at, "message");
  }
  for (const handoff of handoffs) touch(handoff.fromTab, handoff.toTab, handoff.at, "handoff");
  return [...pairs.values()].sort((x, y) => y.lastAt - x.lastAt || (x.key < y.key ? -1 : 1));
}

/** How strongly a thread is drawn (stroke opacity): 0.9 while fresh, else
 *  0.6 fading to 0.25 across the message window (a hand-off older than the
 *  window stays at 0.25 until its caller drops it). */
export function threadStrength(pair: Pick<ThreadPair, "fresh" | "lastAt">, now: number, windowMs = THREAD_MESSAGE_MS): number {
  if (pair.fresh) return 0.9;
  const age = Math.min(1, Math.max(0, (now - pair.lastAt) / windowMs));
  return Math.round((0.6 - 0.35 * age) * 100) / 100;
}
