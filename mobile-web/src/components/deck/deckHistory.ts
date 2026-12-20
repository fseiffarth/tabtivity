/**
 * The phone editor's undo stack: snapshots of the whole deck (a deck is a
 * plain value and every model operation returns a new one, so a snapshot is
 * just a reference). Same idea as the desktop's inline history in `DeckView`
 * (`apply`, `COALESCE_MS`, `HISTORY_MAX`): that one is tied to its component's
 * refs and cannot be lifted out cleanly, so this is a pure twin — a known
 * duplicate, kept deliberately small.
 */

/** How long two same-key edits stay one undo step: a burst of typing is one. */
export const COALESCE_MS = 600;
/** The most undo steps kept. */
export const HISTORY_MAX = 100;

export interface History<T> {
  past: readonly T[];
  present: T;
  future: readonly T[];
  /** The key and time of the newest push, for coalescing. */
  last: { key: string; at: number } | null;
}

export function startHistory<T>(present: T): History<T> {
  return { past: [], present, future: [], last: null };
}

/**
 * `next` becomes the present, the old present a step back. `key` opts the edit
 * into coalescing: a same-key push within `COALESCE_MS` of the last replaces
 * the present without adding a step. An unchanged value is not an edit.
 */
export function pushHistory<T>(history: History<T>, next: T, key?: string, now = Date.now()): History<T> {
  if (next === history.present) return history;
  const coalesce = key !== undefined
    && history.last?.key === key
    && now - history.last.at < COALESCE_MS
    && history.past.length > 0;
  return {
    past: coalesce ? history.past : [...history.past.slice(-(HISTORY_MAX - 1)), history.present],
    present: next,
    future: [],
    last: key !== undefined ? { key, at: now } : null,
  };
}

export const canUndo = (history: History<unknown>): boolean => history.past.length > 0;
export const canRedo = (history: History<unknown>): boolean => history.future.length > 0;

export function undoHistory<T>(history: History<T>): History<T> {
  if (history.past.length === 0) return history;
  return {
    past: history.past.slice(0, -1),
    present: history.past[history.past.length - 1],
    future: [history.present, ...history.future],
    last: null,
  };
}

export function redoHistory<T>(history: History<T>): History<T> {
  if (history.future.length === 0) return history;
  return {
    past: [...history.past, history.present],
    present: history.future[0],
    future: history.future.slice(1),
    last: null,
  };
}
