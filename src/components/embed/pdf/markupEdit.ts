/**
 * Small pure helpers of the desktop markup view (`usePdfMarkup`,
 * `PdfMarkupLayer`, `PdfMarkupDock`): what a typed note measures as drawn, the
 * note under a point, the words of an undo step, and the steps of a note's
 * text size. Nothing here touches React.
 */
import { useT } from "../../../lib/i18n";
import { LEADING, markBox, noteAt, textBox, type Mark, type PageLayer, type StepInfo, type TextMark } from "../../../../mobile-web/src/markup/layer";

/** The font a note is drawn in (`rasterize.ts` `drawMark`). */
export function noteFont(size: number): string {
  return `${size}px Helvetica, Arial, sans-serif`;
}

/** The advance of an average character when no canvas can measure, in em. */
const FALLBACK_EM = 0.55;
/** Most text widths kept; the oldest go first. */
const KEPT_WIDTHS = 400;

let measuring: CanvasRenderingContext2D | null | undefined;
const widths = new Map<string, number>();

function measurer(): CanvasRenderingContext2D | null {
  if (measuring !== undefined) return measuring;
  try {
    measuring = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  } catch {
    measuring = null;
  }
  return measuring;
}

/** The widest line of a note as it is drawn, in page units. `textBox`'s width
 * is an estimate (0.72 em a character) and stays so for the core; the
 * selection outline, the hit test and the in-place editor follow the drawn
 * text instead. Where no canvas can measure, an average advance stands in. */
export function noteWidth(mark: Pick<TextMark, "text" | "size">): number {
  const key = `${mark.size}\n${mark.text}`;
  const known = widths.get(key);
  if (known !== undefined) return known;
  const ctx = measurer();
  let width = 0;
  for (const line of mark.text.split("\n")) {
    if (ctx) {
      ctx.font = noteFont(mark.size);
      width = Math.max(width, ctx.measureText(line).width);
    } else width = Math.max(width, [...line].length * mark.size * FALLBACK_EM);
  }
  width = Math.max(width, mark.size * 0.5);
  if (widths.size >= KEPT_WIDTHS) widths.delete(widths.keys().next().value as string);
  widths.set(key, width);
  return width;
}

/** A note's box as drawn: the core's top left and height, the measured width. */
export function noteBox(mark: TextMark): [number, number, number, number] {
  const [x, y, , h] = textBox(mark);
  return [x, y, noteWidth(mark), h];
}

/** One mark's corners, a note taken as drawn: `[x0, y0, x1, y1]` — not
 * `markBox`'s `[x, y, w, h]`. */
export function markOutline(mark: Mark): [number, number, number, number] {
  const [x, y, w, h] = mark.kind === "text" ? noteBox(mark) : markBox(mark);
  return [x, y, x + w, y + h];
}

/** The selected marks' box together (`selectionBox`), with each note taken as
 * drawn: `[x0, y0, x1, y1]`, or `null`. */
export function outlineBox(page: PageLayer | undefined, indices: readonly number[]): [number, number, number, number] | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const i of indices) {
    const mark = page?.marks[i];
    if (!mark) continue;
    const [mx0, my0, mx1, my1] = markOutline(mark);
    x0 = Math.min(x0, mx0); y0 = Math.min(y0, my0); x1 = Math.max(x1, mx1); y1 = Math.max(y1, my1);
  }
  return x0 <= x1 ? [x0, y0, x1, y1] : null;
}

/** The topmost note under `(x, y)` — its core box (`noteAt`) or the text as
 * drawn, `pad` page units around either — or -1. */
export function noteIndexAt(page: PageLayer | undefined, x: number, y: number, pad = 0): number {
  const core = noteAt(page, x, y, pad);
  const marks = page?.marks ?? [];
  for (let i = marks.length - 1; i > core; i--) {
    const mark = marks[i];
    if (mark.kind !== "text") continue;
    const [bx, by, bw, bh] = noteBox(mark);
    if (x >= bx - pad && x <= bx + bw + pad && y >= by - pad && y <= by + bh + pad) return i;
  }
  return core;
}

/** The smallest and largest a note's text is stepped to, page units. */
export const NOTE_SIZE_RANGE = [4, 96] as const;
const NOTE_STEP = 1.15;

/** A note's text size one step smaller (`-1`) or larger (`1`): in half units,
 * always moving by at least one, inside `NOTE_SIZE_RANGE`. */
export function stepNoteSize(size: number, delta: -1 | 1): number {
  const next = Math.round(size * (delta > 0 ? NOTE_STEP : 1 / NOTE_STEP) * 2) / 2;
  const moved = next === size ? size + delta * 0.5 : next;
  return Math.min(NOTE_SIZE_RANGE[1], Math.max(NOTE_SIZE_RANGE[0], moved));
}

/** The line height of a note, em. */
export const NOTE_LEADING = LEADING;

/** An undo or redo step in words — `draw · 2 marks · page 3` — from what
 * `describeStep` said; `null` when it said nothing (a plain "Undo"). */
export function useStepWords(): (info: StepInfo | null) => string | null {
  const t = useT();
  return (info) => {
    if (!info) return null;
    let step = t(`markupStep.${info.verb}`);
    step = info.count === 1 ? t("markupStep.markOne", { step }) : t("markupStep.marks", { step, count: info.count });
    if (info.pages.length === 1) step = t("markupStep.page", { step, page: info.pages[0] });
    else if (info.pages.length > 1) step = t("markupStep.pages", { step, pages: info.pages.join(", ") });
    return step;
  };
}
