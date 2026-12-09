/**
 * How wide a typed note's text really draws — for the selection's outline and
 * the editor that sits where the text is. `layer.ts` `textBox` is an estimate
 * (`CHAR_WIDTH` × size per character): a drawn line is usually 0.59–0.73 of
 * its width but up to 1.3× for wide letters, so the view measures the text in
 * the font `rasterize.ts` draws it with. `textBox` itself stays as it is: it
 * is the box the hit test and the desktop agree on.
 */
import { CHAR_WIDTH, LEADING, type TextMark } from "./layer";

let probe: CanvasRenderingContext2D | null | undefined;

function context(): CanvasRenderingContext2D | null {
  if (probe !== undefined) return probe;
  try {
    probe = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  } catch {
    probe = null;
  }
  return probe;
}

/** What the estimate says of a typical line: the share of `textBox`'s width an
 * English line draws at. Used where the text cannot be measured. */
const TYPICAL = 0.66;

/** The widest line of `text` as it draws at `size`, page units. */
export function noteWidth(text: string, size: number): number {
  const lines = text.split("\n");
  const ctx = context();
  if (ctx && typeof ctx.measureText === "function") {
    try {
      ctx.font = `${size}px Helvetica, Arial, sans-serif`;
      let widest = 0;
      for (const line of lines) {
        const width = ctx.measureText(line).width;
        if (typeof width !== "number" || !Number.isFinite(width)) throw new Error("unmeasured");
        widest = Math.max(widest, width);
      }
      return widest;
    } catch {
      // Fall through to the estimate.
    }
  }
  return Math.max(1, ...lines.map((line) => [...line].length)) * size * CHAR_WIDTH * TYPICAL;
}

/** The box a note's drawn text covers, `[x, y, w, h]` page units: the
 * measured width, the rows `LEADING` apart. */
export function noteOutline(mark: Pick<TextMark, "at" | "text" | "size">): [number, number, number, number] {
  const rows = mark.text.split("\n").length;
  return [mark.at[0], mark.at[1], noteWidth(mark.text, mark.size), rows * mark.size * LEADING];
}

/** The smallest and largest note size the editor steps to, page units. */
export const NOTE_SIZE_LIMITS = [4, 200] as const;

/** A note size one step larger (`up`) or smaller: a seventh of itself, at
 * least half a unit, kept within `NOTE_SIZE_LIMITS`. */
export function stepNoteSize(size: number, up: boolean): number {
  const step = Math.max(0.5, size / 7);
  const next = Math.round((up ? size + step : size - step) * 10) / 10;
  return Math.min(NOTE_SIZE_LIMITS[1], Math.max(NOTE_SIZE_LIMITS[0], next));
}
