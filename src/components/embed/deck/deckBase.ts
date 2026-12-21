/**
 * Loading a deck's **base plate** — the PDF the layers sit on.
 *
 * Kept apart from `DeckView` because it is the one piece with an awkward
 * lifetime: a `PDFDocumentProxy` owns a worker and must be destroyed, and pdf.js
 * *detaches* the ArrayBuffer it is handed, so the bytes cannot be reused
 * afterwards (the same trap `pdf/pdfDoc.ts` documents). Both facts are easy to
 * get wrong in a component body and invisible when you do — the symptom is a
 * leaked worker per reload, which only shows up after an hour of editing.
 */

import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { invoke } from "@tauri-apps/api/core";
import { fileMtime, readFileBytes, readFileText } from "../../../lib/files/fileAccess";
import { navPathForPdf, parseBeamerNav } from "../../../lib/viewers/deck/beamerNav";
import type { BasePage } from "../../../lib/viewers/deck/sidecar";
import { loadPdf } from "../../../lib/viewers/pdfLoad";
import { renderOffFrames } from "../../../lib/viewers/pdfRender";

/**
 * How much page text the fingerprint needs.
 *
 * Enough for the leading AND trailing window `sidecar.fingerprint` hashes, plus
 * slack — the trailing window is what tells two Beamer overlay pages apart, and
 * truncating at 400 characters would make it a copy of the leading one for any
 * page with real content. `getTextContent` has already produced the whole page by
 * the time this loop runs, so a larger budget costs only string concatenation.
 */
const TEXT_BUDGET = 4000;

export interface LoadedBase {
  doc: PDFDocumentProxy;
  pages: BasePage[];
}

export interface LoadBaseOptions {
  /** Describe the pages for `reconcile` (text, SyncTeX lines, Beamer frames).
   *  Default true; a talk window, which only draws the pages, passes false. */
  describe?: boolean;
  /** Pages described so far, out of all: the editor's "reading page n of N". */
  onProgress?: (done: number, total: number) => void;
  /** The view gave up on this load (closed, reopened, reloaded): stop reading,
   *  free the document and reject. */
  signal?: AbortSignal;
}

/** Pages whose text is fetched at once. Each `getPage` + `getTextContent` is a
 *  round trip to the pdf.js worker, and the answer waits for the main thread:
 *  one at a time, a 200-page plate in a busy window took that many waits on
 *  every open. Several in flight keep the worker busy instead. */
const PAGE_CONCURRENCY = 8;

/** What a page's text extraction found: everything of a `BasePage` that comes
 *  from the PDF itself. SyncTeX lines and frames are read fresh on every load. */
type PageText = Pick<BasePage, "page" | "width" | "height" | "text" | "items">;

/** Plates described in this window, by path, mtime and a sample of the bytes,
 *  so reopening a deck (or a reload whose PDF did not change) skips the text
 *  pass entirely. A few entries: one per deck someone is switching between. */
const describedPlates = new Map<string, PageText[]>();
const DESCRIBED_PLATES_MAX = 4;

/** Cheap identity of a PDF's bytes: length plus an FNV-1a hash of its head and
 *  tail (a PDF's trailer and xref sit at the end, so a rebuild changes it). */
function sampleHash(bytes: Uint8Array): string {
  const SPAN = 64 * 1024;
  let h = 0x811c9dc5;
  const mix = (from: number, to: number) => {
    for (let i = from; i < to; i += 1) {
      h ^= bytes[i];
      h = Math.imul(h, 0x01000193);
    }
  };
  mix(0, Math.min(SPAN, bytes.length));
  mix(Math.max(SPAN, bytes.length - SPAN), bytes.length);
  return `${bytes.length}:${(h >>> 0).toString(16)}`;
}

function aborted(): Error {
  return new DOMException("The deck load was abandoned.", "AbortError");
}

async function describePage(doc: PDFDocumentProxy, n: number): Promise<PageText> {
  const page = await doc.getPage(n);
  const vp = page.getViewport({ scale: 1 });
  let text = "";
  let items = 0;
  try {
    const content = await page.getTextContent();
    for (const item of content.items) {
      const s = (item as { str?: string }).str;
      if (!s) continue;
      items += 1;
      if (text.length < TEXT_BUDGET) text += `${s} `;
    }
  } catch {
    // A page whose text layer will not extract still has a valid box, and a
    // fingerprint over an empty string is stable. Anchoring falls back to
    // SyncTeX or to order, which is exactly what it is there for.
  }
  return { page: n, width: vp.width, height: vp.height, text: text.trim(), items };
}

/** Every page's text, {@link PAGE_CONCURRENCY} at a time, in page order. */
async function describePages(
  doc: PDFDocumentProxy,
  onProgress: LoadBaseOptions["onProgress"],
  signal: AbortSignal | undefined,
): Promise<PageText[]> {
  const total = doc.numPages;
  const out: PageText[] = new Array<PageText>(total);
  let next = 1;
  let done = 0;
  const lane = async () => {
    while (next <= total) {
      if (signal?.aborted) throw aborted();
      const n = next;
      next += 1;
      out[n - 1] = await describePage(doc, n);
      done += 1;
      onProgress?.(done, total);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PAGE_CONCURRENCY, total) }, lane));
  if (signal?.aborted) throw aborted();
  return out;
}

/**
 * Open `path` and describe every page: its box in points, enough text to
 * fingerprint it, and — when the plate was compiled from a `.tex` that left a
 * SyncTeX map beside it — the source lines that produced it.
 *
 * The SyncTeX read is the *good* anchor (`model.SlideAnchor`) and is best-effort
 * by design: an imported PDF, a remote project, or a plate built by something
 * that emitted no map all simply return no lines, and `reconcile` falls back to
 * content fingerprinting exactly as before.
 *
 * The caller owns the returned `doc` and **must** `destroy()` it. A load that
 * rejects (an abort included) has already destroyed it.
 */
export async function loadBase(
  path: string,
  scope: string | null,
  opts: LoadBaseOptions = {},
): Promise<LoadedBase> {
  const { describe = true, onProgress, signal } = opts;
  // Read before the bytes: a rebuild landing between the two leaves an entry
  // under the old mtime, which no later open asks for.
  const mtime = describe ? await fileMtime(path, scope).catch(() => null) : null;
  const bytes = await readFileBytes(path, scope);
  if (signal?.aborted) throw aborted();
  const key = mtime == null ? null : `${scope ?? ""}\n${path}\n${mtime}\n${sampleHash(bytes)}`;
  // pdf.js detaches the buffer: the key is taken first.
  const doc = await loadPdf(new Uint8Array(bytes));
  try {
    if (!describe) return { doc, pages: [] };

    let texts = key == null ? undefined : describedPlates.get(key);
    if (texts && texts.length === doc.numPages) {
      // Most recently used goes last, so the oldest is evicted first.
      describedPlates.delete(key!);
      describedPlates.set(key!, texts);
      onProgress?.(texts.length, texts.length);
    } else {
      texts = await describePages(doc, onProgress, signal);
      if (key != null) {
        describedPlates.set(key, texts);
        while (describedPlates.size > DESCRIBED_PLATES_MAX) {
          describedPlates.delete(describedPlates.keys().next().value!);
        }
      }
    }

    const [linesByPage, frameByPage] = await Promise.all([
      pageLines(path, scope),
      pageFrames(path, scope, doc.numPages),
    ]);
    if (signal?.aborted) throw aborted();

    const pages: BasePage[] = texts.map((p) => {
      const lines = linesByPage.get(p.page);
      const frame = frameByPage?.get(p.page);
      return {
        ...p,
        ...(lines && lines.length ? { lines } : {}),
        ...(frame != null ? { frame } : {}),
      };
    });
    return { doc, pages };
  } catch (e) {
    // Nobody else holds the document yet: a failed or abandoned load ends its
    // worker here, rather than reading on to the last page with no one waiting.
    void doc.loadingTask.destroy().catch(() => {});
    throw e;
  }
}

/** SyncTeX's page → source-line map for `pdfPath`, or an empty map. Never throws:
 *  the anchor is an optimisation over the fingerprint, not a requirement. */
async function pageLines(pdfPath: string, projectId: string | null): Promise<Map<number, number[]>> {
  try {
    const rows = await invoke<Array<{ page: number; lines: number[] }>>("synctex_page_lines", {
      pdf: pdfPath,
      projectId,
    });
    return new Map(rows.map((r) => [r.page, r.lines]));
  } catch {
    return new Map();
  }
}

/** The Beamer frame of each page, from the `.nav` beside the PDF, or null.
 *  Never throws: a missing or stale `.nav` only means the presenter counts
 *  every page as a slide of its own, as it did before frames were read. */
async function pageFrames(
  pdfPath: string,
  scope: string | null,
  numPages: number,
): Promise<Map<number, number> | null> {
  try {
    return parseBeamerNav(await readFileText(navPathForPdf(pdfPath), scope), numPages);
  } catch {
    return null;
  }
}

/**
 * Render 1-based `pageNumber` into `canvas` at `cssW × cssH`.
 *
 * The canvas contract is the PDF viewer's, deliberately: backing store in
 * **device** pixels (`css × dpr`), CSS size in **CSS** pixels. Getting this wrong
 * is what makes a slide look soft on a HiDPI screen and, worse, look fine on the
 * laptop and soft on the projector.
 *
 * Returns a cancel function; pdf.js render tasks must be cancelled when the
 * component re-renders under them, or two tasks race for one canvas.
 *
 * `onPainted`: the page is on the canvas (not called for a cancelled render).
 *
 * `release` (thumbnails): hand the page's decoded images back once drawn, on
 * every path. pdf.js caches them on the page object until asked, so a rail that
 * paints every slide once otherwise holds every slide's images for the
 * document's life (the PDF rail's `PdfThumb` measured ~660 MB for a 57-page
 * talk). A page the stage is rendering right now refuses the cleanup and
 * retries after that render.
 */
export function renderPage(
  doc: PDFDocumentProxy,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  cssW: number,
  cssH: number,
  opts: { release?: boolean; onPainted?: () => void } = {},
): () => void {
  let cancelled = false;
  let task: { cancel: () => void } | null = null;

  void (async () => {
    let page: PDFPageProxy | null = null;
    try {
      page = await doc.getPage(pageNumber);
      if (cancelled) return;
      const dpr = window.devicePixelRatio || 1;
      const base = page.getViewport({ scale: 1 });
      // Fit the page box to the requested CSS size. They agree in aspect for a
      // normal deck, but a mixed-size PDF must not stretch.
      const scale = Math.min(cssW / base.width, cssH / base.height);
      const viewport = page.getViewport({ scale: scale * dpr });
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      canvas.style.width = `${viewport.width / dpr}px`;
      canvas.style.height = `${viewport.height / dpr}px`;
      const ctx = canvas.getContext("2d");
      if (!ctx || cancelled) return;
      task = renderOffFrames(page, { canvas, canvasContext: ctx, viewport });
      await (task as unknown as { promise: Promise<void> }).promise;
      if (!cancelled) opts.onPainted?.();
    } catch {
      // A cancelled render rejects; so does a page that disappeared under a
      // reload. Neither is worth surfacing — the next render replaces it.
    }
    if (opts.release) page?.cleanup();
  })();

  return () => {
    cancelled = true;
    try {
      task?.cancel();
    } catch {
      /* already finished */
    }
  };
}

/** Raster resolution for a TeX figure, as a multiple of the PDF's own point
 *  size. Higher than the base plate's on-screen render because a figure is
 *  often placed small and then enlarged — a blurry formula is worse than a
 *  slightly larger PNG. */
const TEX_FIGURE_SCALE = 3;

export interface RasterizedFigure {
  png: Uint8Array;
  /** Pixel size of the PNG — callers use the ratio to size the deck object so a
   *  wide formula doesn't get squashed into a square placeholder box. */
  width: number;
  height: number;
}

/**
 * Compile a standalone TeX figure's PDF into a PNG of its (cropped) first page.
 *
 * Used for the deck's TeX-figure objects: `standalone` crops the PDF to its
 * content, so page 1 at a fixed scale is the whole figure with no page
 * furniture to trim. Opens its own throwaway `PDFDocumentProxy` — this PDF is
 * never the base plate, so it has none of `loadBase`'s multi-page/lifetime
 * concerns — and destroys it before returning.
 */
export async function renderPdfPageToPng(bytes: Uint8Array): Promise<RasterizedFigure | null> {
  const doc = await loadPdf(bytes);
  try {
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: TEX_FIGURE_SCALE });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    await renderOffFrames(page, { canvas, canvasContext: ctx, viewport }).promise;
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) return null;
    return { png: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
  } finally {
    await doc.loadingTask.destroy();
  }
}
