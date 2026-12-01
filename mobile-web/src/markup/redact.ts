/**
 * **Black out** on the phone, pure half: which areas of which pages go to the
 * frame (`pdfFrame/redact.ts`), and what a drag over words covers. An area is
 * a box of its own layer (`store.ts` `REDACT_KEY`), in page points as the
 * reader sees the page; nothing here holds the words under it.
 */
import type { RedactPage } from "./frameProtocol";
import type { Layer, Mark } from "./layer";

/** How long a copy may take: every marked page is drawn at 200 dpi first. */
export const REDACT_TIMEOUT = 600_000;

/** How far a box over words reaches past them: sideways in points, up and
 * down in parts of the line. A run's box is an estimate off the baseline, and
 * an accent or a tail left over names the letter. */
const SIDE = 1;
const LINE_PART = 0.15;

/** The marks of a drag over words, grown to cover all of their letters. */
export function redactWords(marks: readonly Mark[], [width, height]: readonly [number, number]): Mark[] {
  return marks.map((mark) => {
    if (mark.kind !== "box") return mark;
    const [x, y, w, h] = mark.rect;
    const up = h * LINE_PART;
    const left = Math.max(0, x - SIDE);
    const top = Math.max(0, y - up);
    return { ...mark, rect: [left, top, Math.min(width, x + w + SIDE) - left, Math.min(height, y + h + up) - top] };
  });
}

/** The areas to burn in, by page, in page order; pages past the end of the
 * PDF (it shrank since) are left out. */
export function redactPages(layer: Layer, pageCount: number): RedactPage[] {
  return Object.entries(layer.pages)
    .map(([n, page]) => ({
      n: Number(n),
      rects: page.marks.flatMap((mark) => (mark.kind === "box" && mark.rect[2] > 0 && mark.rect[3] > 0
        ? [{ x: mark.rect[0], y: mark.rect[1], w: mark.rect[2], h: mark.rect[3] }] : [])),
    }))
    .filter(({ n, rects }) => rects.length > 0 && n >= 1 && n <= pageCount)
    .sort((a, b) => a.n - b.n);
}

/** The copy's name beside the original's. */
export function redactedName(stem: string): string {
  return `${stem}-redacted.pdf`;
}
