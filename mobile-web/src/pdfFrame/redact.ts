/**
 * The phone's **Black out**, in the sealed frame: the blacked-out copy of the
 * open document. The desktop's rule (`components/embed/pdf/pdfDoc.ts`,
 * `flattenPage`): a page with a mark is not copied and covered — its pixels,
 * the marks painted out of them, become the page — and every other page is
 * copied whole, with nothing of the marked ones reachable from it
 * (`src/lib/viewers/pdfScrub.ts`). The copy says nothing about itself: no
 * title, author, dates or producer.
 *
 * pdf-lib only, and the rasteriser is handed in, so it runs in a test.
 */

import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { flattenFormFields, forgetPages, keepNamedResources, scrubMetadata } from "../../../src/lib/viewers/pdfScrub";

/** A page's picture with its marks burned in, and the page box it fills, in
 * points (as displayed: a turned page's turn is in the pixels). */
export type PageRaster = { jpeg: Uint8Array; w: number; h: number };

/** Objects written per tick: the frame shares the phone's UI thread. */
const SAVE_TICK = 500;

/** The copy's bytes; `marked` holds 1-based pages. An encrypted document is
 * refused: pdf-lib does not decrypt, so its pages would be copied as noise. */
export async function redactedCopy(
  bytes: Uint8Array,
  /** The pages pdf.js counts: the marks are on those, so pdf-lib must agree. */
  pageCount: number,
  marked: ReadonlySet<number>,
  rasterize: (n: number) => Promise<PageRaster>,
): Promise<Uint8Array | "encrypted"> {
  const from = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, parseSpeed: ParseSpeeds.Fast });
  if (from.isEncrypted) return "encrypted";
  const count = from.getPageCount();
  if (count !== pageCount) throw new Error("page counts differ");
  for (const n of marked) if (n < 1 || n > count) throw new Error("no such page");
  const plain = Array.from({ length: count }, (_, i) => i).filter((i) => !marked.has(i + 1));
  // A copied page cannot keep a form (its fields live in the catalog); it
  // keeps what they show.
  flattenFormFields(from);
  const kept = new Set(plain);
  forgetPages(from, kept);
  keepNamedResources(from, kept);

  const out = await PDFDocument.create({ updateMetadata: false });
  const copies = await out.copyPages(from, plain);
  let copied = 0;
  for (let i = 0; i < count; i++) {
    if (!marked.has(i + 1)) {
      out.addPage(copies[copied++]);
      continue;
    }
    const raster = await rasterize(i + 1);
    const image = await out.embedJpg(raster.jpeg);
    out.addPage([raster.w, raster.h]).drawImage(image, { x: 0, y: 0, width: raster.w, height: raster.h });
  }
  scrubMetadata(out, true);
  return out.save({ objectsPerTick: SAVE_TICK });
}
