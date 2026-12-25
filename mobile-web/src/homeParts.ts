// The phone's four sections under Lantern (`docs/ui_redesign_plan.md`): Home
// shows one part of itself at a time. One mounted Home serves all four, so a
// switch keeps its polls, its lists and an upload that is still running.
// Classic passes no part and draws the whole page.

import type { ActivityTab } from "./api";
import type { SeenDone } from "./seenDone";
import { needsYouGroups } from "./needsYouGroups";

export type HomePart = "inbox" | "projects" | "tools" | "you";
export const HOME_PARTS: readonly HomePart[] = ["inbox", "projects", "tools", "you"];

export interface InboxGroups {
  /** Agents that cannot go on without an answer. */
  asking: ActivityTab[];
  /** Cut-off turns, then finished ones this phone has not opened. */
  review: ActivityTab[];
  /** At work, the newest turn first. */
  running: ActivityTab[];
}

/** The Inbox's agent bands, off the same filter Needs you uses. */
export function inboxGroups(tabs: readonly ActivityTab[], seen: SeenDone): InboxGroups {
  const { asking: waiting, finished } = needsYouGroups(tabs, seen);
  return {
    asking: waiting.filter((tab) => tab.agent_status === "question"),
    review: [...waiting.filter((tab) => tab.agent_status !== "question"), ...finished],
    running: tabs
      .filter((tab) => tab.agent_status === "working")
      .sort((a, b) => (b.turn_started_at ?? 0) - (a.turn_started_at ?? 0)),
  };
}
