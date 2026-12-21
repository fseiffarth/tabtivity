/**
 * The arithmetic behind the mirrored laser and marker (`PresentationOverlay`
 * with `mirrorTo` → `AudienceInk` on the projector): mapping between a window's
 * pixels and fractions of the slide, scaling widths, coalescing pointer-rate
 * input into at most one message per frame, and the receiver's reducer. The wire
 * types live in `present.ts`.
 *
 * The slide is the element marked `data-ink-frame` (`PresentedSlide`'s page
 * box). The speaker's stage and the projector's stage have different sizes and
 * aspect ratios and the slide is contain-fit inside each, so the only frame the
 * two windows share is the slide itself. An interstitial has no slide rect:
 * nothing is mirrored over a GIF (the clip is fit to a stage whose shape differs
 * per window, so there is no shared frame to point in).
 */

import type { InkBox, InkPoint, InkStroke, PresentInk } from "./present";

/** Marks the slide's rendered page box; both windows find their frame by it. */
export const INK_FRAME_ATTR = "data-ink-frame";
const INK_FRAME_SELECTOR = `[${INK_FRAME_ATTR}]`;

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

// --- geometry (pure) -------------------------------------------------------

/** A point (same space as `frame`) as fractions of the frame. */
export function toFrame(x: number, y: number, frame: Rect): InkPoint {
  return [
    frame.width > 0 ? (x - frame.left) / frame.width : 0,
    frame.height > 0 ? (y - frame.top) / frame.height : 0,
  ];
}

/** Frame fractions back to a point in the frame's space. */
export function fromFrame(p: readonly [number, number], frame: Rect): { x: number; y: number } {
  return { x: frame.left + p[0] * frame.width, y: frame.top + p[1] * frame.height };
}

/** On the slide (edges included)? */
export function onFrame(p: readonly [number, number]): boolean {
  return p[0] >= 0 && p[0] <= 1 && p[1] >= 0 && p[1] <= 1;
}

/** Four decimals: under half a pixel on a 4K-wide slide, and a third of the bytes. */
export function roundFrac(v: number): number {
  return Math.round(v * 10000) / 10000;
}

export function wirePoint(p: readonly [number, number]): InkPoint {
  return [roundFrac(p[0]), roundFrac(p[1])];
}

/** A CSS-px width drawn on a frame `frameWidth` wide, as a fraction of it. */
export function widthFrac(px: number, frameWidth: number): number {
  return frameWidth > 0 ? px / frameWidth : 0;
}

/** A width fraction drawn on a frame `frameWidth` wide; never thinner than a
 *  hairline, so a stroke drawn on a big screen survives a thumbnail. */
export function widthPx(frac: number, frameWidth: number): number {
  return Math.max(0.5, frac * frameWidth);
}

/** Slide height at which the laser dot is drawn at its own size. */
const LASER_REF_HEIGHT = 720;

/**
 * How much bigger the projector's laser dot is drawn: it grows with the slide so
 * it reads from the back of the room, but never shrinks below the speaker's own
 * dot and never past 3× (a dot the size of a coin hides what it points at).
 */
export function laserScale(frameHeight: number): number {
  if (!(frameHeight > 0)) return 1;
  return Math.min(3, Math.max(1, frameHeight / LASER_REF_HEIGHT));
}

// --- Focus and Zoom boxes (pure) ---------------------------------------------

/** A drag shorter than this (CSS px, either axis) is a click: it clears the box. */
export const BOX_CLICK_PX = 5;
/** Zoom never magnifies past this. The slide's page is drawn at its laid-out
 *  size, so a box around one letter would otherwise fill the screen with a
 *  smear of pixels. */
export const MAX_ZOOM = 4;

/** The box spanned by two slide-fraction points, clamped to the slide; null
 *  when nothing of it lies on the slide. */
export function boxFrom(a: readonly [number, number], b: readonly [number, number]): InkBox | null {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const x0 = clamp(Math.min(a[0], b[0]));
  const x1 = clamp(Math.max(a[0], b[0]));
  const y0 = clamp(Math.min(a[1], b[1]));
  const y1 = clamp(Math.max(a[1], b[1]));
  if (x1 <= x0 || y1 <= y0) return null;
  return [roundFrac(x0), roundFrac(y0), roundFrac(x1), roundFrac(y1)];
}

/** How the zoom moves the slide: host px → `translate(tx, ty) scale(s)` from
 *  the host's top-left corner. */
export interface ZoomView {
  s: number;
  tx: number;
  ty: number;
}

/**
 * The view that fits `box` of the slide (laid out at `frame`, host px) to a
 * host `hostW` × `hostH`, centred, never past {@link MAX_ZOOM} and never
 * smaller than the slide as laid out. Each window computes its own from the
 * shared box, so the room sees the same part of the slide on a screen of
 * another shape.
 */
export function zoomView(box: InkBox, frame: Rect, hostW: number, hostH: number): ZoomView | null {
  const w = (box[2] - box[0]) * frame.width;
  const h = (box[3] - box[1]) * frame.height;
  if (!(w > 0 && h > 0 && hostW > 0 && hostH > 0)) return null;
  const s = Math.min(MAX_ZOOM, Math.max(1, Math.min(hostW / w, hostH / h)));
  const cx = frame.left + ((box[0] + box[2]) / 2) * frame.width;
  const cy = frame.top + ((box[1] + box[3]) / 2) * frame.height;
  return { s, tx: hostW / 2 - s * cx, ty: hostH / 2 - s * cy };
}

/** Where `r` (host px) appears under `view`. */
export function viewRect(r: Rect, view: ZoomView | null): Rect {
  if (!view) return r;
  return {
    left: view.tx + view.s * r.left,
    top: view.ty + view.s * r.top,
    width: view.s * r.width,
    height: view.s * r.height,
  };
}

/** The CSS transform that applies `view` (with `transform-origin: 0 0`). */
export function viewTransform(view: ZoomView | null): string | null {
  return view ? `translate(${view.tx}px, ${view.ty}px) scale(${view.s})` : null;
}

/** The Focus box's look on a slide `slide` px big: the clear hole (slide px,
 *  from the slide's top-left), its corner radius, the blur radius, and the
 *  feather band around the hole that blurs at half strength, so the blur fades
 *  in instead of starting at a hard edge. Relative to the slide, so every
 *  screen shows the same. */
export interface FocusLook {
  hole: Rect;
  radius: number;
  blur: number;
  feather: number;
}

export function focusLook(slide: { width: number; height: number }, box: InkBox): FocusLook {
  const left = box[0] * slide.width;
  const top = box[1] * slide.height;
  const width = Math.max(0, (box[2] - box[0]) * slide.width);
  const height = Math.max(0, (box[3] - box[1]) * slide.height);
  const blur = focusBlurPx(slide.height);
  const radius = Math.min(Math.min(14, Math.max(4, slide.height * 0.014)), width / 2, height / 2);
  return { hole: { left, top, width, height }, radius, blur, feather: blur * 1.25 };
}

/** SVG path of a rounded rectangle (radius clamped to fit). */
export function roundedRectPath(r: Rect, radius: number): string {
  const k = Math.max(0, Math.min(radius, r.width / 2, r.height / 2));
  const n = (v: number) => +v.toFixed(2);
  const x0 = n(r.left);
  const y0 = n(r.top);
  const x1 = n(r.left + r.width);
  const y1 = n(r.top + r.height);
  const c = n(k);
  if (c === 0) return `M${x0} ${y0}H${x1}V${y1}H${x0}Z`;
  return (
    `M${n(x0 + c)} ${y0}H${n(x1 - c)}A${c} ${c} 0 0 1 ${x1} ${n(y0 + c)}` +
    `V${n(y1 - c)}A${c} ${c} 0 0 1 ${n(x1 - c)} ${y1}` +
    `H${n(x0 + c)}A${c} ${c} 0 0 1 ${x0} ${n(y1 - c)}` +
    `V${n(y0 + c)}A${c} ${c} 0 0 1 ${n(x0 + c)} ${y0}Z`
  );
}

/** Grow `r` by `d` on every side. */
export function inflateRect(r: Rect, d: number): Rect {
  return { left: r.left - d, top: r.top - d, width: r.width + 2 * d, height: r.height + 2 * d };
}

/** Focus blur radius for a slide `height` px tall: the same blur, relative to
 *  the slide, on every screen. */
export function focusBlurPx(height: number): number {
  return Math.min(24, Math.max(4, height * 0.012));
}

// --- DOM helpers -----------------------------------------------------------

/** The slide frame inside `host`, or null (an interstitial, or still loading). */
export function findInkFrame(host: Element | null | undefined): HTMLElement | null {
  return host?.querySelector<HTMLElement>(INK_FRAME_SELECTOR) ?? null;
}

/**
 * `frame`'s LAYOUT box in `host`'s coordinates, in CSS px.
 *
 * Layout, not `getBoundingClientRect`: a slide entering with the `push`
 * transition is translated for its first 280 ms, and ink must land where the
 * slide is going, not chase the animation. Falls back to the bounding rects when
 * the offset chain does not reach `host` (a host that is not positioned).
 */
export function frameRectIn(frame: HTMLElement, host: HTMLElement): Rect {
  let left = 0;
  let top = 0;
  let el: HTMLElement | null = frame;
  while (el && el !== host) {
    left += el.offsetLeft;
    top += el.offsetTop;
    el = el.offsetParent as HTMLElement | null;
  }
  if (el === host && frame.offsetWidth > 0) {
    return { left, top, width: frame.offsetWidth, height: frame.offsetHeight };
  }
  const f = frame.getBoundingClientRect();
  const h = host.getBoundingClientRect();
  return { left: f.left - h.left, top: f.top - h.top, width: f.width, height: f.height };
}

// --- sender: one message per frame -----------------------------------------

/** At most this many laser samples per message; the trail only needs a few. */
const MAX_LASER_PTS = 8;

export interface InkBatcher {
  /** A laser sample: on the slide (frame fractions), or null = hide the dot. */
  laser(p: InkPoint | null, color: string): void;
  /** The in-progress stroke changed (its `pts` grow in place). */
  draft(id: number, stroke: InkStroke): void;
  /** Laser line `id` grew (its `pts` grow in place) or, `done`, ended. */
  line(id: number, pts: readonly InkPoint[], done: boolean): void;
  /** Send now, after whatever is pending — order is kept, so a commit is never
   *  overtaken by a late part of the stroke it commits. */
  send(msg: PresentInk): void;
  flush(): void;
  /** Drop anything pending and stop scheduling. */
  dispose(): void;
}

/**
 * Coalesce pointer-rate ink into at most one laser message and one draft
 * message per animation frame. `schedule`/`cancel` are injectable for tests.
 */
export function createInkBatcher(
  emit: (msg: PresentInk) => void,
  schedule: (cb: () => void) => number = (cb) => requestAnimationFrame(cb),
  cancel: (handle: number) => void = (h) => cancelAnimationFrame(h),
): InkBatcher {
  let handle: number | null = null;
  let disposed = false;
  let laser: { color: string; pts: InkPoint[]; head: InkPoint | null } | null = null;
  let draft: { id: number; stroke: InkStroke } | null = null;
  let sentId = -1;
  let sentLen = 0;
  let line: { id: number; pts: readonly InkPoint[]; done: boolean } | null = null;
  let lineSentId = -1;
  let lineSentLen = 0;

  const flush = () => {
    if (handle != null) {
      cancel(handle);
      handle = null;
    }
    if (laser) {
      const l = laser;
      laser = null;
      emit({ kind: "laser", color: l.color, pts: l.pts.slice(-MAX_LASER_PTS), head: l.head });
    }
    if (line) {
      const { id, pts, done } = line;
      line = null;
      if (id !== lineSentId) {
        lineSentId = id;
        lineSentLen = 0;
      }
      if (pts.length > lineSentLen || done) {
        emit({ kind: "laserLine", id, start: lineSentLen, pts: pts.slice(lineSentLen).map(wirePoint), done });
        lineSentLen = pts.length;
      }
    }
    if (draft) {
      const { id, stroke } = draft;
      draft = null;
      if (id !== sentId) {
        sentId = id;
        sentLen = 0;
      }
      if (stroke.pts.length > sentLen) {
        emit({
          kind: "draft",
          id,
          color: stroke.color,
          w: stroke.w,
          a: stroke.a,
          start: sentLen,
          pts: stroke.pts.slice(sentLen).map(wirePoint),
        });
        sentLen = stroke.pts.length;
      }
    }
  };

  const arm = () => {
    if (handle == null && !disposed) handle = schedule(() => {
      handle = null;
      flush();
    });
  };

  return {
    laser(p, color) {
      if (disposed) return;
      if (!laser) laser = { color, pts: [], head: null };
      laser.color = color;
      if (p) {
        const w = wirePoint(p);
        laser.pts.push(w);
        laser.head = w;
      } else {
        laser.head = null;
      }
      arm();
    },
    draft(id, stroke) {
      if (disposed) return;
      draft = { id, stroke };
      arm();
    },
    line(id, pts, done) {
      if (disposed) return;
      // A new line while the last one's end is still pending: send that first,
      // so the receiver never keeps a line that never ends.
      if (line && line.id !== id) flush();
      line = { id, pts, done };
      arm();
    },
    send(msg) {
      if (disposed) return;
      flush();
      emit(msg);
    },
    flush,
    dispose() {
      disposed = true;
      laser = null;
      draft = null;
      line = null;
      if (handle != null) cancel(handle);
      handle = null;
    },
  };
}

// --- receiver (pure) ---------------------------------------------------------

/** What the audience's marker layer shows. */
export interface InkPicture {
  strokes: InkStroke[];
  draft: { id: number; stroke: InkStroke } | null;
}

export const EMPTY_PICTURE: InkPicture = { strokes: [], draft: null };

/** Apply one message to the marker picture. Laser messages leave it as is. */
export function applyInk(pic: InkPicture, msg: PresentInk): InkPicture {
  switch (msg.kind) {
    case "strokes":
      return { strokes: msg.strokes, draft: null };
    case "off":
      return EMPTY_PICTURE;
    case "draft": {
      const cur = pic.draft;
      if (!cur || cur.id !== msg.id) {
        // A stroke is only started from its first point; a later part on its own
        // waits for the commit rather than drawing half a line.
        if (msg.start !== 0) return pic;
        return {
          strokes: pic.strokes,
          draft: { id: msg.id, stroke: { color: msg.color, w: msg.w, a: msg.a, pts: msg.pts } },
        };
      }
      if (msg.start > cur.stroke.pts.length) return pic;
      return {
        strokes: pic.strokes,
        draft: {
          id: cur.id,
          stroke: { ...cur.stroke, pts: cur.stroke.pts.slice(0, msg.start).concat(msg.pts) },
        },
      };
    }
    default:
      return pic;
  }
}

/** A received laser line: slide fractions, and when it ended on this clock. */
export interface ReceivedLaserLine {
  id: number;
  pts: InkPoint[];
  /** `performance.now()` when its `done` arrived; null while still drawn. */
  end: number | null;
}

/**
 * Apply one message to the laser lines on screen. A line is only started from
 * its first point; a resent overlap is taken, a part that does not join up is
 * dropped (its end still counts, so a line never stays lit for good). `off` and `laserClear` drop all.
 */
export function applyLaserLine(
  lines: ReceivedLaserLine[],
  msg: PresentInk,
  now: number,
): ReceivedLaserLine[] {
  if (msg.kind === "off" || msg.kind === "laserClear") return lines.length ? [] : lines;
  if (msg.kind !== "laserLine") return lines;
  const i = lines.findIndex((l) => l.id === msg.id);
  const end = msg.done ? now : null;
  if (i < 0) {
    if (msg.start !== 0 || msg.pts.length === 0) return lines;
    return [...lines, { id: msg.id, pts: msg.pts, end }];
  }
  const cur = lines[i];
  const pts = msg.start <= cur.pts.length ? cur.pts.slice(0, msg.start).concat(msg.pts) : cur.pts;
  const next = lines.slice();
  next[i] = { id: cur.id, pts, end: end ?? cur.end };
  return next;
}
