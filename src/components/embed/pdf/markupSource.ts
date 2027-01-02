/**
 * What a desktop Mark up reads from the file it marks (`usePdfMarkup`): the
 * words of a page for the text marks, the marks list and a tick's caption
 * (`useMarkupText`), and the pages a Submit sends (`markupBody`). Three kinds
 * of source: a PDF document, a picture (one page, no words) and the sheets of
 * a rendered text document (`markupSheets.ts`).
 */
import { useCallback, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { blobBase64, type PdfMarkupPage } from "../../../lib/viewers/pdfMarkup";
import type { TextRun } from "../../../../mobile-web/src/markup/findText";
import type { Layer } from "../../../../mobile-web/src/markup/layer";
import { composedPng, layerPng } from "../../../../mobile-web/src/markup/rasterize";
import { markupPagePicture, markupSheetPicture } from "./markupPage";
import type { MarkupSheets } from "./markupSheets";
import { pageTextItemBoxes } from "./pageText";

export type MarkupSource = {
  doc: PDFDocumentProxy | null;
  picture: HTMLImageElement | null;
  /** A rendered text document's sheets; `null` for the other kinds, and while
   *  they are not measured. */
  sheets: MarkupSheets | null;
};

/** A picture's words: none, so the text marks say so. */
const NO_RUNS: readonly TextRun[] = [];

/** Page `n`'s text runs, read as they are first asked for; a new load of the
 *  file reads them again. `undefined` until read, `null` when they could not
 *  be. A sheet carries its own. */
export function useMarkupText({ doc, picture, sheets }: MarkupSource) {
  const [runs, setRuns] = useState<{ doc: PDFDocumentProxy | null; pages: Record<number, TextRun[] | null> }>({ doc: null, pages: {} });
  const runsAsked = useRef<{ doc: PDFDocumentProxy | null; pages: Set<number> }>({ doc: null, pages: new Set() });
  const wantText = useCallback(
    (n: number) => {
      if (!doc || n < 1 || n > doc.numPages) return;
      if (runsAsked.current.doc !== doc) runsAsked.current = { doc, pages: new Set() };
      if (runsAsked.current.pages.has(n)) return;
      runsAsked.current.pages.add(n);
      void pageTextItemBoxes(doc, n)
        .then((read): TextRun[] | null => read, () => null)
        .then((read) => {
          // A read from a document since replaced is dropped.
          if (runsAsked.current.doc !== doc) return;
          setRuns((was) => ({ doc, pages: { ...(was.doc === doc ? was.pages : {}), [n]: read } }));
        });
    },
    [doc],
  );
  const runsOf = useCallback(
    (n: number): readonly TextRun[] | null | undefined =>
      sheets ? sheets.sheets[n - 1]?.runs : picture ? NO_RUNS : runs.doc === doc ? runs.pages[n] : undefined,
    [runs, doc, picture, sheets],
  );
  return { runsOf, wantText };
}

/** The marked `pages` of `present` as `pdf_markup_submit` takes them, with the
 *  picture's composed copy for a picture, and the words under each mark by
 *  page (the round log keeps them for a ✓ group's before/after caption). */
export async function markupBody(
  { doc, picture, sheets }: MarkupSource,
  present: Layer,
  pages: readonly number[],
): Promise<{ body: PdfMarkupPage[]; picturePng?: string; words: Record<number, (string | null)[]> }> {
  const words: Record<number, (string | null)[]> = {};
  if (picture) {
    // The phone's picture Submit: the marks alone, and the picture with
    // them drawn on as the marked copy.
    const page = present.pages[pages[0]];
    const body = [{ n: 1, size: page.size, marks: page.marks, layerPng: await blobBase64(await layerPng(page)) }];
    return { body, picturePng: await blobBase64(await composedPng(picture, page)), words };
  }
  // A page's encoding runs while the next page is drawn: two pages at
  // most are in flight, the request keeps page order, and a failure is
  // the earliest page's.
  const encoded: Promise<PdfMarkupPage>[] = [];
  let failed: { error: unknown } | null = null;
  try {
    for (const [i, n] of pages.entries()) {
      if (i >= 2) await encoded[i - 2];
      const page = present.pages[n];
      const sheet = sheets?.sheets[n - 1];
      const drawn = sheet ? await markupSheetPicture(sheet, page) : await markupPagePicture(doc, n, page);
      if (drawn.words) words[n] = drawn.words;
      const work = blobBase64(drawn.png).then((png): PdfMarkupPage => ({
        n,
        size: page.size,
        marks: page.marks,
        layerPng: png,
        ...(drawn.composed ? { composed: true } : {}),
        ...(drawn.anchors.length ? { anchors: drawn.anchors } : {}),
      }));
      // Settled below with the rest; not an unhandled rejection meanwhile.
      work.catch(() => {});
      encoded.push(work);
    }
  } catch (error) {
    failed = { error };
  }
  const settled = await Promise.allSettled(encoded);
  const body: PdfMarkupPage[] = [];
  for (const result of settled) {
    if (result.status === "rejected") throw result.reason;
    body.push(result.value);
  }
  if (failed) throw failed.error;
  return { body, words };
}
