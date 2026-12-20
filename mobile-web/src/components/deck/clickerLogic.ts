/**
 * The clicker's pure parts: which key presses what, the notes size the phone
 * remembers, the clock, and the build/overlay dots. No DOM, so a test reads
 * them straight.
 */
import { storageKey } from "../../../../src/lib/brand";
import type { PresentAction } from "../../api";

/**
 * A hardware key (a Bluetooth clicker, a keyboard) as a press: →, PageDown and
 * Space step forward; ←, PageUp back; B blanks. Up/Down stay with the notes'
 * scroll. A chord (Ctrl/Alt/Meta) belongs to the browser.
 */
export function clickerKey(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">): PresentAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  switch (e.key) {
    case " ":
    case "ArrowRight":
    case "PageDown":
      return "next";
    case "ArrowLeft":
    case "PageUp":
      return "prev";
    case "b":
    case "B":
      return "black";
    default:
      return null;
  }
}

/** The notes sizes A−/A+ step through, in px. */
export const NOTES_SIZES = [15, 18, 22, 28, 36] as const;
export const DEFAULT_NOTES_SIZE = 22;
export const NOTES_SIZE_KEY = storageKey("mobile.clickerNotesSize");

/** The remembered size, or the default for anything that is not one of the steps. */
export function parseNotesSize(raw: string | null): number {
  const n = Number(raw);
  return (NOTES_SIZES as readonly number[]).includes(n) ? n : DEFAULT_NOTES_SIZE;
}

/** One step bigger (+1) or smaller (-1), held at the ends. */
export function stepNotesSize(size: number, dir: 1 | -1): number {
  const at = (NOTES_SIZES as readonly number[]).indexOf(size);
  const from = at < 0 ? (NOTES_SIZES as readonly number[]).indexOf(DEFAULT_NOTES_SIZE) : at;
  return NOTES_SIZES[Math.min(NOTES_SIZES.length - 1, Math.max(0, from + dir))];
}

/** m:ss, or h:mm:ss from an hour on. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** The talk's clock now: what the answer said, carried on from its arrival
 *  unless the talk's timer is paused. */
export function elapsedNow(elapsedMs: number, paused: boolean, receivedAt: number, now: number): number {
  return paused ? elapsedMs : elapsedMs + Math.max(0, now - receivedAt);
}

/** Dots for `steps` stops, the `step`-th (1-based) lit. Capped so a long build
 *  stays a row, not a wall. */
export function stepDots(step: number, steps: number, cap = 12): boolean[] {
  const n = Math.min(Math.max(1, steps), cap);
  const lit = Math.min(Math.max(1, step), n);
  return Array.from({ length: n }, (_, i) => i + 1 === lit);
}
