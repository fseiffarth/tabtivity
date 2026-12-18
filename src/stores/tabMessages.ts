import { useEffect } from "react";
import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../hooks/useTauriListener";
import { usePaneVisible } from "../lib/files/fileAccess";
import {
  TABS_MCP_CHANGED,
  tabMessages,
  tabMessagesBoard,
  tabMessagesChanged,
  type TabMessage,
  type TabMessagesBoard,
  type TabMessagesChanged,
} from "../lib/window/tabsMcp";

/**
 * The messages agent tabs left each other (`services::tabs_mcp`), per scope,
 * for the cockpit's Messages fold, the project Board and the tab hover card's
 * unread line. A scope is read only while a visible surface watches it
 * ({@link useTabMessages}, {@link useTabBoard}, {@link useTabChanged}):
 * `watch` fetches at once (the catch-up on show) and every `tabs-mcp-changed`
 * refetches what is watched. Nothing is read while the pane is hidden, and
 * nothing polls.
 */
interface TabMessagesState {
  byScope: Record<string, TabMessage[]>;
  /** The round counter, Stop and claims; null where the backend has no board. */
  boardByScope: Record<string, TabMessagesBoard | null>;
  /** What each live tab changed; null where the backend has no reading. */
  changedByScope: Record<string, TabMessagesChanged | null>;
  refresh: (scope: string) => Promise<void>;
  refreshBoard: (scope: string) => Promise<void>;
  refreshChanged: (scope: string) => Promise<void>;
  /** Keep `scope`'s messages current until the returned release. */
  watch: (scope: string) => () => void;
  /** Keep `scope`'s board state (rounds, Stop, claims) current. */
  watchBoard: (scope: string) => () => void;
  /** Keep `scope`'s changed files current (git runs: only for a Board on screen). */
  watchChanged: (scope: string) => () => void;
}

type Topic = "messages" | "board" | "changed";
const watchers: Record<Topic, Map<string, number>> = { messages: new Map(), board: new Map(), changed: new Map() };
let stop: (() => void) | null = null;
/** Bumped per refresh of a scope and topic, so a slow answer never overwrites a newer one. */
const generation = new Map<string, number>();

function newRun(topic: Topic, scope: string): number {
  const key = `${topic}\0${scope}`;
  const run = (generation.get(key) ?? 0) + 1;
  generation.set(key, run);
  return run;
}
const isCurrent = (topic: Topic, scope: string, run: number) => generation.get(`${topic}\0${scope}`) === run;

/** One `tabs-mcp-changed` listener for every watcher, up while any exists. */
function retain(topic: Topic, scope: string, refetch: (scope: string) => Promise<void>, refreshAll: () => void): () => void {
  const map = watchers[topic];
  map.set(scope, (map.get(scope) ?? 0) + 1);
  stop ??= subscribeTauri(() => listen(TABS_MCP_CHANGED, refreshAll));
  void refetch(scope);
  return () => {
    const left = (map.get(scope) ?? 1) - 1;
    if (left > 0) map.set(scope, left);
    else map.delete(scope);
    if (Object.values(watchers).every((m) => m.size === 0)) {
      stop?.();
      stop = null;
    }
  };
}

export const useTabMessagesStore = create<TabMessagesState>((set, get) => {
  const refreshAll = () => {
    for (const scope of watchers.messages.keys()) void get().refresh(scope);
    for (const scope of watchers.board.keys()) void get().refreshBoard(scope);
    for (const scope of watchers.changed.keys()) void get().refreshChanged(scope);
  };
  return {
    byScope: {},
    boardByScope: {},
    changedByScope: {},
    refresh: async (scope) => {
      const run = newRun("messages", scope);
      const messages = await tabMessages(scope);
      if (!isCurrent("messages", scope, run)) return;
      set((s) => ({ byScope: { ...s.byScope, [scope]: messages } }));
    },
    refreshBoard: async (scope) => {
      const run = newRun("board", scope);
      const board = await tabMessagesBoard(scope);
      if (!isCurrent("board", scope, run)) return;
      set((s) => ({ boardByScope: { ...s.boardByScope, [scope]: board } }));
    },
    refreshChanged: async (scope) => {
      const run = newRun("changed", scope);
      const changed = await tabMessagesChanged(scope);
      if (!isCurrent("changed", scope, run)) return;
      set((s) => ({ changedByScope: { ...s.changedByScope, [scope]: changed } }));
    },
    watch: (scope) => retain("messages", scope, get().refresh, refreshAll),
    watchBoard: (scope) => retain("board", scope, get().refreshBoard, refreshAll),
    watchChanged: (scope) => retain("changed", scope, get().refreshChanged, refreshAll),
  };
});

const NONE: readonly TabMessage[] = [];

/** Watch `scope` for as long as the surrounding pane is visible and `enabled` holds. */
function useWatch(scope: string | undefined, enabled: boolean, watch: (scope: string) => () => void) {
  const visible = usePaneVisible();
  const active = !!scope && enabled && visible;
  useEffect(() => {
    if (!active || !scope) return;
    return watch(scope);
  }, [active, scope, watch]);
}

/** `scope`'s messages, kept current while the surrounding pane is visible and
 *  `enabled` holds; `[]` until the first answer. */
export function useTabMessages(scope: string | undefined, enabled = true): readonly TabMessage[] {
  useWatch(scope, enabled, useTabMessagesStore.getState().watch);
  return useTabMessagesStore((s) => (scope ? s.byScope[scope] : undefined)) ?? NONE;
}

/** `scope`'s board state (round counter, Stop, claims), kept current like
 *  {@link useTabMessages}; null until the first answer or on an older backend. */
export function useTabBoard(scope: string | undefined, enabled = true): TabMessagesBoard | null {
  useWatch(scope, enabled, useTabMessagesStore.getState().watchBoard);
  return useTabMessagesStore((s) => (scope ? s.boardByScope[scope] : undefined)) ?? null;
}

/** What each live tab of `scope` changed, kept current while a Board shows it. */
export function useTabChanged(scope: string | undefined, enabled = true): TabMessagesChanged | null {
  useWatch(scope, enabled, useTabMessagesStore.getState().watchChanged);
  return useTabMessagesStore((s) => (scope ? s.changedByScope[scope] : undefined)) ?? null;
}

/** How many of `messages` `tabId` has not acked. */
export function unreadFor(messages: readonly TabMessage[], tabId: string | undefined): number {
  if (!tabId) return 0;
  return messages.filter((m) => m.toTab === tabId && !m.read).length;
}
