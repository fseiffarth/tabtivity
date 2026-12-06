import { create } from "zustand";

import type { ThreadHandoffInput } from "../lib/lantern/threads";

/**
 * The sessions this window handed from one tab to another (Continue in
 * another CLI), for Lantern's Threads (plan B7). In memory only, keyed by
 * pty id (`<scope>:<tab key>`): a thread is a glance at what just happened,
 * not history, so a restart forgets it, and a record older than
 * {@link HANDOFF_KEEP_MS} or past the newest {@link HANDOFF_KEEP} drops out.
 */
export const HANDOFF_KEEP_MS = 30 * 60_000;
export const HANDOFF_KEEP = 20;

interface LanternHandoffsState {
  handoffs: readonly ThreadHandoffInput[];
  note: (fromPty: string, toPty: string, at?: number) => void;
}

export const useLanternHandoffs = create<LanternHandoffsState>((set) => ({
  handoffs: [],
  note: (fromPty, toPty, at = Date.now()) => {
    if (!fromPty || !toPty || fromPty === toPty) return;
    set((s) => ({
      handoffs: [...s.handoffs.filter((h) => at - h.at < HANDOFF_KEEP_MS), { fromTab: fromPty, toTab: toPty, at }].slice(-HANDOFF_KEEP),
    }));
  },
}));
