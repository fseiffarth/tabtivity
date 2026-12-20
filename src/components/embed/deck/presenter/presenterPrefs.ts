/**
 * The speaker's own settings that outlive one talk: the target length the
 * clock warns against and the notes text size. Kept in `localStorage` through
 * `lib/persist`, so a refused or hand-edited store reads as the defaults.
 */

import { useCallback, useState } from "react";
import { storageKey } from "../../../../lib/brand";
import { readJson, writeJson } from "../../../../lib/persist";
import { TALK_TARGETS } from "../../../../lib/viewers/talkClock";

export const PRESENTER_PREFS_KEY = storageKey("deckPresenter.prefs");

/** Notes text sizes (px) the size button cycles through. */
export const NOTES_SIZES = [13, 15, 17, 19, 22, 26, 30, 36] as const;

export interface PresenterPrefs {
  /** Target talk length in minutes; 0 = none (no amber/red). */
  target: number;
  notesSize: number;
}

export const DEFAULT_PRESENTER_PREFS: PresenterPrefs = { target: 0, notesSize: 19 };

export function nextNotesSize(current: number): number {
  const i = NOTES_SIZES.indexOf(current as (typeof NOTES_SIZES)[number]);
  return NOTES_SIZES[(i + 1) % NOTES_SIZES.length];
}

/** A stored record, field by field: anything off the two cycles is the default. */
export function parsePresenterPrefs(raw: unknown): PresenterPrefs {
  const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const target = (TALK_TARGETS as readonly unknown[]).includes(rec.target)
    ? (rec.target as number)
    : DEFAULT_PRESENTER_PREFS.target;
  const notesSize = (NOTES_SIZES as readonly unknown[]).includes(rec.notesSize)
    ? (rec.notesSize as number)
    : DEFAULT_PRESENTER_PREFS.notesSize;
  return { target, notesSize };
}

export function usePresenterPrefs() {
  const [prefs, setPrefs] = useState(() =>
    readJson(PRESENTER_PREFS_KEY, parsePresenterPrefs, DEFAULT_PRESENTER_PREFS),
  );
  const update = useCallback((change: (p: PresenterPrefs) => Partial<PresenterPrefs>) => {
    setPrefs((p) => {
      const next = { ...p, ...change(p) };
      writeJson(PRESENTER_PREFS_KEY, next);
      return next;
    });
  }, []);
  return { prefs, update };
}
