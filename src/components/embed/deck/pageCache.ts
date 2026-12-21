/**
 * Rendered base pages for a RUNNING talk, kept and drawn ahead of time.
 *
 * `renderPage` paints straight into the canvas it is given, so a slide shown
 * for the first time is blank until pdf.js finishes — tens to hundreds of
 * milliseconds. In the editor that is invisible; in a talk it is a flash of
 * empty page on every page change, and on a Beamer frame revealed in steps
 * (one PDF page per step) the whole slide blinks at each step instead of the
 * new line appearing. This module renders each page OFF screen, keeps the
 * last few, and lets `PresentedSlide` copy one into its canvas synchronously —
 * before the browser paints — when it is already there. `PresentedStop`
 * warms the next and previous pages while the current one is up, so a step
 * normally finds its page waiting.
 *
 * Keyed per document (a `WeakMap`, so a closed plate takes its pages with it)
 * and per DEVICE-pixel size, because the speaker's stage, the projector and
 * the next-slide preview draw the same page at different sizes.
 */

import type { PDFDocumentProxy } from "pdfjs-dist";
import { renderOffFrames } from "../../../lib/viewers/pdfRender";

/** Pages kept per document per window: the one shown, the one being left,
 *  the next and the previous, and the speaker's next-slide preview. A 4K
 *  page is ~33 MB, so this is a memory bound, not a tuning knob. */
const KEEP = 5;

interface Pending {
  promise: Promise<HTMLCanvasElement | null>;
  task: { cancel: () => void } | null;
  /** Painters waiting on it; a warm-up is not one. At zero, and not warmed,
   *  the render is cancelled — holding → through a deck must not queue a
   *  render for every page it passes. */
  waiters: number;
  warm: boolean;
  cancelled: boolean;
}

interface DocCache {
  done: Map<string, HTMLCanvasElement>;
  pending: Map<string, Pending>;
}

const caches = new WeakMap<PDFDocumentProxy, DocCache>();

function cacheOf(doc: PDFDocumentProxy): DocCache {
  let c = caches.get(doc);
  if (!c) {
    c = { done: new Map(), pending: new Map() };
    caches.set(doc, c);
  }
  return c;
}

function keyOf(page: number, cssW: number, cssH: number): string {
  const dpr = window.devicePixelRatio || 1;
  return `${page}:${Math.round(cssW * dpr)}x${Math.round(cssH * dpr)}`;
}

/** A finished page, marked most recently used, or undefined. */
function peek(c: DocCache, key: string): HTMLCanvasElement | undefined {
  const hit = c.done.get(key);
  if (hit) {
    c.done.delete(key);
    c.done.set(key, hit);
  }
  return hit;
}

function store(c: DocCache, key: string, canvas: HTMLCanvasElement): void {
  c.done.delete(key);
  c.done.set(key, canvas);
  while (c.done.size > KEEP) {
    const oldest = c.done.keys().next().value;
    if (oldest == null) break;
    const gone = c.done.get(oldest);
    c.done.delete(oldest);
    // Let the backing store go now rather than at the next GC.
    if (gone) {
      gone.width = 0;
      gone.height = 0;
    }
  }
}

/** Start (or join) the off-screen render of `page` at `cssW × cssH`. */
function obtain(doc: PDFDocumentProxy, page: number, cssW: number, cssH: number): Pending {
  const c = cacheOf(doc);
  const key = keyOf(page, cssW, cssH);
  const running = c.pending.get(key);
  if (running && !running.cancelled) return running;
  const p: Pending = { promise: Promise.resolve(null), task: null, waiters: 0, warm: false, cancelled: false };
  p.promise = (async () => {
    try {
      const pg = await doc.getPage(page);
      if (p.cancelled) return null;
      const dpr = window.devicePixelRatio || 1;
      const base = pg.getViewport({ scale: 1 });
      // Same fit as `renderPage`: a mixed-size PDF must not stretch.
      const scale = Math.min(cssW / base.width, cssH / base.height);
      const viewport = pg.getViewport({ scale: scale * dpr });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      const task = renderOffFrames(pg, { canvas, canvasContext: ctx, viewport });
      p.task = task;
      await task.promise;
      if (p.cancelled) return null;
      store(c, key, canvas);
      return canvas;
    } catch {
      // Cancelled, or the plate was reloaded under it: the next paint retries.
      return null;
    } finally {
      if (c.pending.get(key) === p) c.pending.delete(key);
    }
  })();
  c.pending.set(key, p);
  return p;
}

function release(doc: PDFDocumentProxy, page: number, cssW: number, cssH: number, p: Pending): void {
  p.waiters -= 1;
  if (p.waiters > 0 || p.warm || p.cancelled) return;
  p.cancelled = true;
  try {
    p.task?.cancel();
  } catch {
    /* already finished */
  }
  const c = cacheOf(doc);
  const key = keyOf(page, cssW, cssH);
  if (c.pending.get(key) === p) c.pending.delete(key);
}

/** Copy a finished page into the visible canvas (backing store in device
 *  pixels, CSS size in CSS pixels — `renderPage`'s contract). */
function blit(src: HTMLCanvasElement, target: HTMLCanvasElement): void {
  // An evicted page has its backing store zeroed, and drawing a 0×0 canvas throws.
  if (!src.width || !src.height) return;
  const dpr = window.devicePixelRatio || 1;
  if (target.width !== src.width) target.width = src.width;
  if (target.height !== src.height) target.height = src.height;
  target.style.width = `${src.width / dpr}px`;
  target.style.height = `${src.height / dpr}px`;
  const ctx = target.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, target.width, target.height);
  ctx.drawImage(src, 0, 0);
}

/**
 * Draw 1-based `page` into `canvas` at `cssW × cssH` and call `onPainted` once
 * it is there. When the page is already rendered at that size this happens
 * **synchronously** (call it from a layout effect and the browser never paints
 * the empty canvas); otherwise it is rendered off screen and copied in when
 * done. The canvas keeps what it showed until then, never a blank. Returns a
 * cancel function.
 */
export function paintPage(
  doc: PDFDocumentProxy,
  page: number,
  canvas: HTMLCanvasElement,
  cssW: number,
  cssH: number,
  onPainted: () => void,
): () => void {
  const hit = peek(cacheOf(doc), keyOf(page, cssW, cssH));
  if (hit) {
    blit(hit, canvas);
    onPainted();
    return () => {};
  }
  const p = obtain(doc, page, cssW, cssH);
  p.waiters += 1;
  let live = true;
  void p.promise.then((src) => {
    if (!live) return;
    // Null while this painter is live means the page failed to render (a
    // cancel needs every painter gone). Report it painted anyway: the slide
    // and its layers must show, on an empty page, rather than stay hidden and
    // hold the page being left on screen for good.
    if (src) blit(src, canvas);
    onPainted();
  });
  return () => {
    if (!live) return;
    live = false;
    release(doc, page, cssW, cssH, p);
  };
}

/** Render `page` at `cssW × cssH` ahead of time, unless it already is. */
export function warmPage(doc: PDFDocumentProxy, page: number, cssW: number, cssH: number): void {
  if (!(page >= 1 && page <= doc.numPages) || cssW <= 0 || cssH <= 0) return;
  const c = cacheOf(doc);
  const key = keyOf(page, cssW, cssH);
  if (c.done.has(key)) return;
  obtain(doc, page, cssW, cssH).warm = true;
}
