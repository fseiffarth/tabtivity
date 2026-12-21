/**
 * The slide each deck was last left on, per window profile, so a deck opened
 * again in a new tab comes back where its author was rather than on slide 1.
 * The tab's own `viewerState.deckSlideId` outranks it (a restart, a popout, a
 * waking pane); this covers the tab that was closed and the file opened anew.
 *
 * Slide ids, not indices: a reorder or an inserted slide since then must not
 * land on a different slide. Never written into the deck file itself, since
 * looking at a deck must not change a tracked file (TODO V #94).
 */
import { storageKey } from "../../brand";

export const DECK_LAST_SLIDE_KEY = storageKey("deck.lastSlide");
/** Decks remembered; the least recently left is dropped first. */
const MAX_DECKS = 50;

type Remembered = Record<string, string>;

function entryKey(path: string, scope: string | null): string {
  return `${scope ?? ""}\n${path}`;
}

function read(): Remembered {
  try {
    const raw = localStorage.getItem(DECK_LAST_SLIDE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Remembered = {};
    for (const [k, v] of Object.entries(parsed)) if (typeof v === "string") out[k] = v;
    return out;
  } catch {
    return {};
  }
}

/** The slide id `path` was last left on, or null. */
export function recallDeckSlide(path: string, scope: string | null): string | null {
  return read()[entryKey(path, scope)] ?? null;
}

/** Note that `path` is now on slide `slideId`. */
export function rememberDeckSlide(path: string, scope: string | null, slideId: string): void {
  const key = entryKey(path, scope);
  const cur = read();
  if (cur[key] === slideId) return;
  // Re-inserted last: insertion order is the recency order the cap trims by.
  delete cur[key];
  cur[key] = slideId;
  const keys = Object.keys(cur);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_DECKS))) delete cur[k];
  try {
    localStorage.setItem(DECK_LAST_SLIDE_KEY, JSON.stringify(cur));
  } catch {
    // Storage full or refused: the deck simply opens on its first slide.
  }
}
