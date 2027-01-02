/**
 * Text marks at a sheet's edge (`PdfMarkupLayer`, the Mark text tool).
 *
 * A rendered text document is cut into sheets at fixed heights, so a line can
 * lie across a cut. Its words are on both sheets (`measureSheets`) and a mark
 * over it reaches past the one it was drawn on, which the backend refuses
 * (`invalid_markup`, and with it every later save).
 */
import type { Mark } from "../../../../mobile-web/src/markup/layer";
import { round } from "../../../../mobile-web/src/markup/layer";

/** The sheets that go on where this one ends; absent at the document's ends
 *  and for pages that stand alone (a PDF's). */
export type NextSheets = { above?: number; below?: number };

/** `marks` of the text-mark tool, each part on the sheet it lies on: a
 *  highlight is cut in two, a stroke moves over whole. It is never pushed to
 *  the edge instead, where a line under the words would run through them and
 *  read as struck out. With no sheet there, what is past the edge is kept on
 *  the page. All sheets are `size`. */
export function onSheets(marks: readonly Mark[], n: number, size: readonly [number, number], next: NextSheets): Map<number, Mark[]> {
  const height = size[1];
  const out = new Map<number, Mark[]>([[n, []]]);
  const put = (page: number, mark: Mark) => out.set(page, [...(out.get(page) ?? []), mark]);
  const places: [page: number | undefined, top: number][] = [[n, 0], [next.above, -height], [next.below, height]];
  for (const mark of marks) {
    if (mark.kind === "box") {
      const [x, y, w, h] = mark.rect;
      for (const [page, top] of places) {
        const from = Math.max(y, top);
        const tall = round(Math.min(y + h, top + height) - from);
        // Less than a unit is the cut's own rounding, not a part to see.
        if (page !== undefined && tall >= 1) put(page, { ...mark, rect: [x, round(from - top), w, tall] });
      }
    } else if (mark.kind === "ink") {
      const y = mark.points[0][1];
      const [page, top] = (y < 0 ? places[1] : y > height ? places[2] : places[0]);
      const at = page === undefined ? Math.min(height, Math.max(0, y)) : round(y - top);
      put(page ?? n, { ...mark, points: mark.points.map(([x, , pressure]) => [x, at, pressure]) });
    } else put(n, mark);
  }
  return out;
}
