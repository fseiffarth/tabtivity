// First: what pdf.js needs on an older WebKit, in place before it is called.
import { workerNeedsPolyfills } from "./pdfPolyfills";
import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy, PDFWorker } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import polyfilledWorkerUrl from "./pdfWorkerEntry?worker&url";

// pdf.js parses and renders on a Web Worker; point it at the bundled worker
// asset (Vite emits a hashed URL that resolves in dev and in the packaged
// build). Set here, once, because every opener below goes through this module —
// the viewer, the deck, the present window (which loads the viewer's module for
// nothing else, and a worker-less pdf.js parses on the UI thread: a black
// projector for seconds on a 300-page document) and the TeX hover preview.
//
// The legacy build, worker and main module alike (`pdfjs-dist` is aliased to it in
// `vite.config.ts` and `vite.web.config.ts`): the modern one calls built-ins such as
// `Map.prototype.getOrInsertComputed` and `Math.sumPrecise` without a polyfill, and
// WebKit has them only from Safari 26.2 on, so an older macOS could not open a PDF.
pdfjs.GlobalWorkerOptions.workerSrc = workerNeedsPolyfills ? polyfilledWorkerUrl : pdfWorkerUrl;

/**
 * The asset URLs of pdf.js's outlines for the fourteen standard fonts, keyed by file
 * name — what its worker asks for when a PDF names Helvetica, Times or Courier
 * without embedding it. Only the URLs are in the bundle's code; a font's bytes are
 * fetched the first time a document needs it (pdf.js caches them per worker).
 *
 * Needed because of `disableFontFace` (see {@link loadPdf}): pdf.js then draws every
 * glyph from outlines, and a font it has no outlines for is handed to the canvas's
 * `fillText` in a fallback family instead. The desktop window drew nothing that way:
 * a filled-in form whose field appearances use the usual non-embedded `/Helvetica`
 * showed its check boxes and none of its text (2026-11-27), while the OS viewer and
 * the flattened copy (fonts embedded) showed everything. With the outlines there,
 * those glyphs take the same path as an embedded font's.
 */
const STANDARD_FONT_URLS: ReadonlyMap<string, string> = new Map(
  Object.entries(
    import.meta.glob<string>("../../../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}", {
      query: "?url",
      import: "default",
      eager: true,
    }),
  ).map(([path, url]) => [path.slice(path.lastIndexOf("/") + 1), url]),
);

/**
 * pdf.js's `BinaryDataFactory`, serving the standard fonts from the bundle (pdf.js
 * constructs it with the URL options, which are not used). Being a factory of our
 * own also keeps the worker from fetching anything itself (`useWorkerFetch` stays
 * off). CMaps and the image-decoder wasm are refused, as they were before any
 * factory was passed: no URL for them has ever been configured.
 */
export class BundledPdfData {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const url = kind === "standardFontDataUrl" ? STANDARD_FONT_URLS.get(filename) : undefined;
    if (!url) throw new Error(`No bundled pdf.js data for ${kind} ${filename}`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Unable to load font data ${filename}: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

/**
 * Open PDF bytes with pdf.js — the one call every opener goes through, so that a
 * load which FAILS gives back the Worker it was given.
 *
 * `getDocument()` spawns a Worker per document, and the only thing that ends it
 * is `loadingTask.destroy()`. When the load succeeds the caller owns the task
 * (`doc.loadingTask`) and destroys it when the document goes. When the promise
 * REJECTS nobody owned anything: every caller wrote
 * `await getDocument(…).promise` and let the rejection propagate, and the Worker
 * behind it stayed — a thread, a JavaScript VM of its own with the worker script
 * parsed into it, about 18 MB, unreferenced and uncollectable. Measured in an
 * offscreen WebKitGTK 2.52.6: twelve rejected loads left twelve `WebCore: Worker`
 * threads, heap pressure on the page reclaimed none, and destroying each task
 * freed each one.
 *
 * That was the LaTeX leak (2026-09-08). A build rewrites the PDF over several
 * seconds while the viewer polls its mtime every 1.5 s and retries a truncated
 * read thirteen times, 250 ms apart — each attempt a rejected load, each a Worker
 * kept — so one compile cost dozens and a working session hundreds: the main
 * window was found holding 303 worker threads at 4.7 GB, and the renderer that
 * had crashed that morning (WebKit's own trap) held 575 at 8.7 GB. The memory
 * watchdog could not name it — a mapping is "[anon]" whether it is a canvas or a
 * dead worker's heap — which is why the renderer report now carries the thread
 * count as well.
 *
 * Destroying a failed task is safe: pdf.js resolves its setup capability in a
 * `finally`, so `destroy()` always reaches the worker teardown, and it never
 * changes the error the caller sees.
 */
export async function loadPdf(
  data: Uint8Array,
  /** A worker the caller owns (see {@link PdfWorkerSlot}). Without one the load
   *  spawns a Worker of its own, which the document's task then owns. */
  worker?: PDFWorker,
): Promise<PDFDocumentProxy> {
  // `disableFontFace`: pdf.js draws glyphs itself from the font's outlines
  // instead of handing the embedded font programs to WebKit's `FontFace` — the
  // window that renders this holds the whole IPC bridge and, on Linux, its
  // WebKit process is not sandboxed (docs/browser_plan_b.md), so a PDF's font
  // bytes never reach WebKit's font parser. The standard fonts' outlines come from
  // the bundle (`BundledPdfData`) and are parsed by pdf.js the same way.
  const opts = { data, disableFontFace: true, BinaryDataFactory: BundledPdfData };
  const task = pdfjs.getDocument(worker ? { ...opts, worker } : opts);
  try {
    return await task.promise;
  } catch (e) {
    // The rejection is the caller's; the worker is nobody's. Fire and forget —
    // waiting on it would only delay the error, and its own failure says
    // nothing the caller can act on.
    void task.destroy().catch(() => {});
    throw e;
  }
}

/** How long a {@link PdfWorkerSlot} waits for its documents' teardown before it
 *  ends the worker under them anyway. */
const WORKER_RELEASE_DEADLINE_MS = 10_000;

/**
 * One pdf.js Worker for an owner that opens document after document — the PDF
 * viewer, which reloads its file on every LaTeX build (and up to thirteen times per
 * build while the compiler is still writing it).
 *
 * Without it every one of those loads spawned a Worker of its own: a thread, a
 * JavaScript VM with the 1.2 MB worker script parsed into it again (~18 MB), torn
 * down a moment later when the next build replaced the document. pdf.js keeps any
 * number of documents apart on one worker, and a document opened on a worker it
 * was handed leaves that worker alone when its task is destroyed — so the owner
 * holds one for its whole life and ends it once, in {@link dispose}.
 *
 * Started on first use. After {@link dispose} it hands out nothing, so a load that
 * races the owner's unmount gets a Worker of its own, which its task ends.
 */
export class PdfWorkerSlot {
  private worker: PDFWorker | null = null;
  private disposed = false;

  /** The slot's worker, started now if it is not running; `undefined` once disposed. */
  get(): PDFWorker | undefined {
    if (this.disposed) return undefined;
    // A worker something else destroyed would fail every later load on it.
    if (this.worker?.destroyed) this.worker = null;
    this.worker ??= new pdfjs.PDFWorker();
    return this.worker;
  }

  /**
   * End the worker — after `pending`, the teardown of the documents still open on
   * it, has settled (a document's `destroy()` is a round trip to the worker, and
   * terminating first would leave it waiting forever), but no later than
   * {@link WORKER_RELEASE_DEADLINE_MS}.
   */
  dispose(pending: readonly Promise<unknown>[] = []): void {
    if (this.disposed) return;
    this.disposed = true;
    const worker = this.worker;
    this.worker = null;
    if (!worker) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, WORKER_RELEASE_DEADLINE_MS);
    });
    void Promise.race([Promise.allSettled(pending), deadline]).then(() => {
      clearTimeout(timer);
      worker.destroy();
    });
  }
}
