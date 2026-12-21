/**
 * The stroke in flight — "wet ink" — drawn straight onto a canvas of its own,
 * at most once per animation frame, without React (`docs/pdf_handwriting_feel_plan.md`
 * §A). Each frame clears what the frame before drew (a padded dirty
 * rectangle) and draws the whole stroke with `drawMark`: the very drawing the
 * finished stroke gets on the layer, so nothing moves when the pen lifts. It
 * takes any `InkMark` — the pen, the marker, a dashed line, an arrow, or a
 * held stroke's snapped shape — usually one whose `points` are a
 * `StrokeBuilder`'s `preview()`.
 *
 * **The canvas** is the host's: one, laid over the page's layer canvas with
 * the same size and placement, `pointer-events: none`, and asked for with a
 * plain `getContext("2d")`. Never with `{ desynchronized: true }`: Chrome on
 * Android presents such a canvas as an opaque front-buffer overlay, so its
 * transparent pixels show black and the page under it vanishes the moment a
 * stroke sizes the canvas (2026-12-17, a picture gone black on the phone). Keep it
 * bounded (one per view, the active page's or the viewport's size at the
 * device's pixel ratio): Safari caps the canvas memory a page may hold. The
 * context's own transform must stay the identity: `WetInk` sets its own
 * page→canvas transform (`setTransform`) around each draw, and clears in
 * canvas pixels. `drop()` gives up nothing but its own frame and dirty
 * rectangle; the host sizes the canvas to 0 × 0 when it is done with it.
 *
 * **The highlighter.** `drawMark` draws the marker at `globalAlpha × 0.4`
 * with `multiply` *inside* the canvas it draws on. The layer canvas
 * (`.markup-page-layer` on the phone, `.file-viewer-pdf-markup-canvas` on the
 * desktop) is a transparent canvas laid over the page with no CSS blending
 * or opacity of its own: the marker's multiply acts only on the marks under
 * it in that canvas, and over bare page it is plain 40 % yellow composited
 * normally. The wet canvas must match: transparent, no `mix-blend-mode`, no
 * `opacity`, stacked directly above the layer canvas. Then the stroke in
 * flight looks exactly as committed over the page and its text; only where
 * it crosses earlier marks does the committed stroke come out a little
 * darker (multiplied into them on the layer canvas) than in flight. A CSS
 * `mix-blend-mode: multiply` on the wet canvas would *not* match: it would
 * multiply into the page picture, which the committed mark never does.
 *
 * **At lift**, in this order: `flush()` (the last frame drawn now), commit
 * the mark to the layer, and `clear()` only once the layer canvas has
 * painted it — the same frame, or the next one — never before (a frame with
 * neither shows a gap) and never long after (a highlighter would show twice
 * as dark where both are drawn).
 */

import { markBox, type InkMark } from "./layer";
import { drawMark, type Paint } from "./rasterize";

/** What `WetInk` draws with: the calls `drawMark` makes, and clearing and
 * moving the origin — a 2D context, narrow so tests can record it. */
export type WetPaint = Paint & Pick<CanvasRenderingContext2D, "clearRect" | "translate">;

/** Asks for a callback before the next frame, and takes the ask back:
 * `requestAnimationFrame` / `cancelAnimationFrame` by default, a test's own
 * otherwise. */
export type FrameScheduler = { request: (paint: () => void) => number; cancel: (id: number) => void };

/** Beyond a stroke's own box (`markBox`: half its widest line around its
 * samples, an arrow's head included) the dirty rectangle takes this many
 * canvas pixels for anti-aliasing, and one more line width for a round cap
 * or a dash's end. */
export const WET_PAD_PX = 2;

/** The browser's frames, or a timer at about 60 Hz where there are none. */
function defaultScheduler(): FrameScheduler {
  if (typeof requestAnimationFrame === "function" && typeof cancelAnimationFrame === "function") {
    return { request: (paint) => requestAnimationFrame(() => paint()), cancel: (id) => cancelAnimationFrame(id) };
  }
  return { request: (paint) => setTimeout(paint, 16) as unknown as number, cancel: (id) => clearTimeout(id) };
}

/** The stroke in flight on one canvas — see the module comment. */
export class WetInk {
  private ctx: WetPaint | null;
  private readonly scheduler: FrameScheduler;
  private scale = 1;
  private dx = 0;
  private dy = 0;
  /** The mark to draw at the next frame. */
  private pending: InkMark | null = null;
  /** The mark the last frame drew. */
  private shown: InkMark | null = null;
  private frame: number | null = null;
  /** What the last frame drew over, in canvas pixels: `[x, y, w, h]`. */
  private dirty: [number, number, number, number] | null = null;

  /** `scale` canvas pixels per page unit, the page's origin at canvas pixel
   * `(dx, dy)`. */
  constructor(ctx: WetPaint, options: { scale?: number; dx?: number; dy?: number; scheduler?: FrameScheduler } = {}) {
    this.ctx = ctx;
    this.scheduler = options.scheduler ?? defaultScheduler();
    this.setTransform(options.scale ?? 1, options.dx ?? 0, options.dy ?? 0);
  }

  /** The page→canvas transform, for a zoom or a scroll of the canvas: the
   * stroke shown is wiped and drawn anew at the next frame. */
  setTransform(scale: number, dx = 0, dy = 0): void {
    if (scale === this.scale && dx === this.dx && dy === this.dy) return;
    this.scale = scale;
    this.dx = dx;
    this.dy = dy;
    // The next frame wipes the old rectangle (canvas pixels, still true) and
    // draws the stroke where it now is.
    if (this.shown && !this.pending) this.show(this.shown);
  }

  /** The canvas rectangle (`[x, y, w, h]`) `mark` covers drawn now, padded
   * (`WET_PAD_PX`); `null` for a mark with no samples. */
  bounds(mark: InkMark): [number, number, number, number] | null {
    if (!mark.points.length) return null;
    const [x, y, w, h] = markBox(mark);
    const pad = WET_PAD_PX + mark.width * this.scale;
    const left = Math.floor(this.dx + x * this.scale - pad);
    const top = Math.floor(this.dy + y * this.scale - pad);
    return [left, top, Math.ceil(this.dx + (x + w) * this.scale + pad) - left, Math.ceil(this.dy + (y + h) * this.scale + pad) - top];
  }

  /** Shows `mark` from the next frame on; several calls before it draw only
   * the last. */
  show(mark: InkMark): void {
    if (!this.ctx) return;
    this.pending = mark;
    if (this.frame === null) {
      this.frame = this.scheduler.request(() => {
        this.frame = null;
        this.paint();
      });
    }
  }

  /** Draws what is pending now, not at the next frame — before the host
   * commits the stroke. */
  flush(): void {
    if (this.frame !== null) {
      this.scheduler.cancel(this.frame);
      this.frame = null;
    }
    this.paint();
  }

  /** The gesture ended: nothing pending, and what the last frame drew wiped. */
  clear(): void {
    if (this.frame !== null) {
      this.scheduler.cancel(this.frame);
      this.frame = null;
    }
    this.pending = null;
    this.wipe();
  }

  /** Done with the canvas: cleared, and every later call does nothing. */
  drop(): void {
    this.clear();
    this.ctx = null;
  }

  private wipe(): void {
    if (this.ctx && this.dirty) this.ctx.clearRect(...this.dirty);
    this.dirty = null;
    this.shown = null;
  }

  private paint(): void {
    const ctx = this.ctx;
    const mark = this.pending;
    this.pending = null;
    if (!ctx || !mark) return;
    this.wipe();
    const box = this.bounds(mark);
    if (!box) return;
    ctx.save();
    ctx.translate(this.dx, this.dy);
    ctx.scale(this.scale, this.scale);
    drawMark(ctx, mark);
    ctx.restore();
    this.dirty = box;
    this.shown = mark;
  }
}
