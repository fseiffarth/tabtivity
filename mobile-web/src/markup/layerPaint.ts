/**
 * What a page's layer canvas needs after a change (`MarkupView`'s
 * `LayerCanvas`, `docs/markup_usability_plan.md` Step 3 item 14): nothing, only
 * the marks added at the end, a whole repaint, or — a page with no marks — to
 * be given back at 0 × 0. A stroke that lifted is already drawn on the canvas
 * (`MarkupView` `commitInk`), so the effect that follows it finds the canvas
 * showing exactly the page and paints nothing; a note or a paste appended
 * after the painted marks draws only itself.
 */
import { onlyAppended } from "./rasterize";
import type { Mark, PageLayer } from "./layer";

/** What a layer canvas shows: the page's marks (object for object), the sent
 * page drawn dimmed under them, and its pixel size. */
export type Shown = { marks: readonly Mark[]; sent: PageLayer | undefined; w: number; h: number };

/** Each layer canvas's `Shown`, while it shows a page as committed (not a
 * gesture's scratch or preview). */
export const shownOn = new WeakMap<HTMLCanvasElement, Shown>();

export type PaintPlan = "empty" | "keep" | "append" | "full";

/** Whether `a` and `b` are the same marks, object for object. */
export function sameMarks(a: readonly Mark[], b: readonly Mark[]): boolean {
  return a.length === b.length && a.every((mark, i) => mark === b[i]);
}

/** What to do for `page` over `sent` at `w` × `h` pixels, given what the canvas
 * `shown`. `busy`: a gesture's preview or scratch is on show — always a whole
 * repaint. */
export function planPaint(shown: Shown | undefined, page: PageLayer | undefined, sent: PageLayer | undefined, w: number, h: number, busy: boolean): PaintPlan {
  const marks = page?.marks ?? [];
  if (busy) return "full";
  if (!marks.length && !(sent?.marks.length)) return "empty";
  if (shown && shown.sent === sent && shown.w === w && shown.h === h) {
    if (sameMarks(shown.marks, marks)) return "keep";
    if (onlyAppended(shown.marks, marks)) return "append";
  }
  return "full";
}
