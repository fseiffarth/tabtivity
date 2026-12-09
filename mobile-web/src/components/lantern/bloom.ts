// The lamp bloom's petals (plan C3, concept §3.3): Answer / Open / Stop /
// Continue, each only where the phone already offers that act from where the
// lamp is. Pure, so the mapping is tested once.
//
// - Home (a mooring's lamp, a Quay card's lamp): Open is the row's own opener
//   (an unavailable tab opens its project, as Needs you does); Answer opens a
//   tab that asks, where the phone answers (the chat's question dock); the
//   ▶ Continue Needs you offers a cut-off turn. Home cannot stop an agent: the
//   phone stops a turn only from inside its chat.
// - The chat header: Answer goes to the question on screen, Stop is the
//   working row's Stop. Open is where the reader already is.
// "Continue in…" (hand a session to another CLI) is no phone act today; the
// petal for it is the cut-off turn's Continue, and it is absent otherwise.

import type { AgentStatus } from "../../api";

export type BloomAction = "answer" | "open" | "stop" | "continue";

/** Where each petal opens, clockwise from 12 (concept §3.3). The calm menu
 *  lists them in this same order. */
export const BLOOM_ORDER: readonly BloomAction[] = ["answer", "open", "stop", "continue"];
export const BLOOM_PETAL: Record<BloomAction, "top" | "right" | "bottom" | "left"> = {
  answer: "top",
  open: "right",
  stop: "bottom",
  continue: "left",
};

export type BloomContext =
  | {
    place: "home";
    kind: "agent" | "shell";
    status?: AgentStatus;
    /** The tab has a live session here (`TabRow.available`). */
    available: boolean;
    /** The desktop's AI switch is off: no ▶ Continue, as on its tab strip. */
    aiOff?: boolean;
    /** A Continue for this cut is already on its way or sent. */
    continued?: boolean;
  }
  | {
    place: "chat";
    /** A question is on screen (the dock is drawn). */
    asking: boolean;
    /** A turn runs and the working row offers Stop. */
    busy: boolean;
    connected: boolean;
  };

/** The petals to draw, in `BLOOM_ORDER`. Empty: the lamp opens no bloom. */
export function bloomActions(context: BloomContext): BloomAction[] {
  const offered = new Set<BloomAction>();
  if (context.place === "home") {
    offered.add("open");
    if (context.kind === "agent" && context.available && context.status === "question") offered.add("answer");
    if (context.kind === "agent" && context.available && context.status === "interrupted" && !context.aiOff && !context.continued) offered.add("continue");
  } else {
    if (context.asking) offered.add("answer");
    if (context.busy && context.connected) offered.add("stop");
  }
  return BLOOM_ORDER.filter((action) => offered.has(action));
}
