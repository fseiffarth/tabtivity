import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../hooks/useTauriListener";
import { TABS_MCP_CHANGED } from "../lib/window/tabsMcp";
import { helperWaitsFor, tabHelpers, type TabHelper } from "../lib/window/tabHelpers";

/**
 * The helper requests of this window (`services::tab_helpers`), shared by the
 * shell's approval card and (next step) the helper host and dock. `start`
 * subscribes once and refetches on every `tabs-mcp-changed`. Only what this
 * process took is listed: a request never outlives the app.
 */
interface TabHelpersState {
  helpers: TabHelper[];
  /** Ids the user put off with Later: the card stays down until a new request comes. */
  later: string[];
  /** The helper whose raw terminal is shown in its window, if any. */
  viewing: string | null;
  view: (id: string | null) => void;
  refresh: () => Promise<void>;
  start: () => () => void;
  putOff: (ids: string[]) => void;
}

let started = 0;
let stop: (() => void) | null = null;
let stopTurns: (() => void) | null = null;
/** Bumped per refresh, so a slow answer never overwrites a newer one. */
let generation = 0;

export const useTabHelpersStore = create<TabHelpersState>((set, get) => ({
  helpers: [],
  later: [],
  viewing: null,
  view: (id) => set({ viewing: id }),
  refresh: async () => {
    const run = ++generation;
    const helpers = await tabHelpers();
    if (run !== generation) return;
    const waiting = new Set(helpers.filter((h) => h.state === "pending").map((h) => h.id));
    set((s) => ({
      helpers,
      later: s.later.filter((id) => waiting.has(id)),
      viewing: s.viewing && helpers.some((h) => h.id === s.viewing && h.state === "live") ? s.viewing : null,
    }));
  },
  start: () => {
    started += 1;
    if (started === 1) {
      stop = subscribeTauri(() => listen(TABS_MCP_CHANGED, () => void get().refresh()));
      // A live helper's own hooks reporting a turn state (a question asked, an
      // answer given) is the one change the lane does not ring for: read it
      // again, and only for a helper's pane — no timer.
      stopTurns = subscribeTauri(() => listen<{ id?: string }>("agent-turn", (ev) => {
        const id = ev.payload?.id;
        if (id && get().helpers.some((h) => h.state === "live" && helperPtyId(h) === id)) void get().refresh();
      }));
      void get().refresh();
    }
    return () => {
      started -= 1;
      if (started === 0) {
        stop?.();
        stop = null;
        stopTurns?.();
        stopTurns = null;
      }
    };
  },
  putOff: (ids) => set((s) => ({ later: [...new Set([...s.later, ...ids])] })),
}));

/** The requests the card shows: waiting, and not put off. */
export function shownHelperRequests(s: Pick<TabHelpersState, "helpers" | "later">): TabHelper[] {
  return s.helpers.filter((h) => h.state === "pending" && !s.later.includes(h.id));
}

/** One asking tab's waiting requests, in the order they were asked. */
export interface HelperGroup {
  scope: string;
  parentTab: string;
  helpers: TabHelper[];
}

/** The shown requests grouped by asking tab (one card section per tab). */
export function groupByAsker(rows: readonly TabHelper[]): HelperGroup[] {
  const groups: HelperGroup[] = [];
  for (const h of [...rows].sort((a, b) => a.requestedAt - b.requestedAt)) {
    const group = groups.find((g) => g.scope === h.scope && g.parentTab === h.parentTab);
    if (group) group.helpers.push(h);
    else groups.push({ scope: h.scope, parentTab: h.parentTab, helpers: [h] });
  }
  return groups;
}

/** Whether any helper runs: the user's typing must then be reported, so a
 *  helper chain's round counter can start over (`lib/window/tabsMcp`). */
export const anyHelperLive = (s: Pick<TabHelpersState, "helpers">): boolean => s.helpers.some((h) => h.state === "live");

/** The PTY id a live helper's session runs under (`services::tab_helpers::session::pty_id`). */
export const helperPtyId = (h: Pick<TabHelper, "scope" | "id">): string => `${h.scope}:${h.id}`;

/** The helper-waits reading of one tab, as a store selector: a boolean, so a
 *  tab's item re-renders only when its own answer flips. */
export function useHelperWaits(scope: string, tabId: string | undefined): boolean {
  return useTabHelpersStore((s) => helperWaitsFor(s.helpers, scope, tabId));
}
