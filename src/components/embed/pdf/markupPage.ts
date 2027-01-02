/**
 * What a desktop Mark up Submit sends for one marked page (`usePdfMarkup`):
 * the page drawn with its marks on it, and the page's words each mark is on —
 * the phone's own routines (`mobile-web/src/markup/rasterize.ts`,
 * `anchors.ts`) fed from this viewer's document instead of the sealed frame.
 * A page that cannot be drawn goes as its marks alone and without words —
 * a word counts only where the drawn page shows it (`visibleText.ts`) — and
 * one whose text cannot be read goes without words. The words under each
 * mark (`words`) are kept in the round log for a ✓ group's before/after
 * caption. A sheet of a rendered text document (`markupSheetPicture`) goes
 * the same way, its picture drawn from the measured words (`sheetPicture.ts`).
 */
import type { PDFDocumentProxy } from "pdfjs-dist";
import { anchorsFor, wordsIn, type Anchor } from "../../../../mobile-web/src/markup/anchors";
import { markBox, type PageLayer } from "../../../../mobile-web/src/markup/layer";
import { LAYER_WIDTH, layerPng, pagePng } from "../../../../mobile-web/src/markup/rasterize";
import { visibleRuns, type PagePixels } from "../../../../mobile-web/src/markup/visibleText";
import type { MarkupSheet } from "./markupSheets";
import { pageTextItemBoxes } from "./pageText";
import { sheetPicture } from "./sheetPicture";

/** `words`: by mark, the page's words under it (`null` where none); absent
 *  when the page's text could not be read. */
export type MarkupPagePicture = { png: Blob; composed: boolean; anchors: Anchor[]; words?: (string | null)[] };

/** Page `n` of `doc` drawn `LAYER_WIDTH` wide after its `/Rotate` — the units
 * the marks are in — and its pixels per point, or `null`. */
async function drawPage(doc: PDFDocumentProxy, n: number): Promise<{ canvas: HTMLCanvasElement; scale: number } | null> {
  const page = await doc.getPage(n);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: LAYER_WIDTH / base.width });
  const canvas = document.createElement("canvas");
  canvas.width = LAYER_WIDTH;
  canvas.height = Math.max(1, Math.round(viewport.height));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: ctx, viewport }).promise;
  return { canvas, scale: LAYER_WIDTH / base.width };
}

export async function markupPagePicture(doc: PDFDocumentProxy | null, n: number, layer: PageLayer): Promise<MarkupPagePicture> {
  let png: Blob | null = null;
  let anchors: Anchor[] = [];
  let words: (string | null)[] | undefined;
  if (doc) {
    // Read beside the drawing, not after it; a draw that throws first would
    // leave a failed read nobody awaits, so it is marked handled here.
    const text = pageTextItemBoxes(doc, n);
    text.catch(() => {});
    let pixels: PagePixels | null = null;
    let scale = 0;
    try {
      const drawn = await drawPage(doc, n);
      if (drawn) {
        const { canvas } = drawn;
        png = await pagePng(canvas, layer);
        // The page alone: `pagePng` drew the marks onto a copy.
        try {
          pixels = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height) ?? null;
          scale = drawn.scale;
        } catch {
          pixels = null;
        }
        canvas.width = 0;
        canvas.height = 0;
      }
    } catch {
      png = null;
    }
    try {
      if (pixels) {
        const runs = visibleRuns(await text, pixels, scale);
        anchors = anchorsFor(layer, runs);
        words = layer.marks.map((mark) => wordsIn(runs, markBox(mark)) || null);
      }
    } catch {
      anchors = [];
      words = undefined;
    }
  }
  return { png: png ?? (await layerPng(layer)), composed: png !== null, anchors, ...(words ? { words } : {}) };
}

/** A marked sheet of a rendered text document. Its words are the page's own
 *  text, so they stand even where the picture could not be drawn. */
export async function markupSheetPicture(sheet: MarkupSheet, layer: PageLayer): Promise<MarkupPagePicture> {
  let png: Blob | null = null;
  try {
    png = await sheetPicture(sheet, layer);
  } catch {
    png = null;
  }
  return {
    png: png ?? (await layerPng(layer)),
    composed: png !== null,
    anchors: anchorsFor(layer, sheet.runs),
    words: layer.marks.map((mark) => wordsIn(sheet.runs, markBox(mark)) || null),
  };
}
