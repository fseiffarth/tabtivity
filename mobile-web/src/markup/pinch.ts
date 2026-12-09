/**
 * The phone's pinch zoom as geometry (`docs/pdf_handwriting_feel_plan.md`
 * §B): while two fingers pinch, `MarkupView` scales the pages' box with a CSS
 * transform (`pinchTransform`) and lays nothing out; when the pinch ends or
 * rests, it commits the zoom — the pages laid out anew — and scrolls to
 * `pinchScroll`, which puts the very same spot under the fingers. Both come
 * from one place, so the commit does not jump.
 *
 * Coordinates are CSS pixels. "View" points are from the scroller's top-left
 * corner; the pages' box sits in the scroller's content at `inset(zoom)` from
 * its left and at its top. Pages are laid out one under the other with a
 * fixed gap that does not grow with the zoom, so the spot under the fingers
 * is followed by page (`mapY`), not by one factor: the page it is on lands
 * exactly; other pages' edges may move by the gaps' share of the zoom.
 *
 * The scroller cannot scroll past the content the committed layout holds
 * (what the transform showed beyond it is gone with the transform), so the
 * scroll a pinch asks for is clamped to that layout's range, and the
 * transform shows the clamped place too: the pages stop at their edges while
 * the fingers go on, and the commit lands where the transform showed.
 *
 * Pure: everything comes in as arguments.
 */

export type Point = [number, number];
/** One page's place in the pages' box: its top and height. */
export type Place = { top: number; height: number };

/** Where a pinch began: the zoom laid out then, the fingers' distance and
 * midpoint (view), and the scroll. */
export type PinchStart = { zoom: number; distance: number; mid: Point; scroll: Point };

/** The view's layout at any zoom. */
export type PinchLayout = {
  /** The pages' box's left edge in the scroller's content. */
  inset: (zoom: number) => number;
  /** The pages' box's width. */
  width: (zoom: number) => number;
  /** The pages' places in their box. */
  places: (zoom: number) => readonly Place[];
  /** The scroller's visible size. */
  view: Point;
  /** The room the scroller's content keeps right of and below the pages. */
  trail: Point;
};

/** The zoom two fingers `distance` apart ask for, from where they began,
 * kept within `min`…`max`. */
export function pinchZoom(start: PinchStart, distance: number, max: number, min = 1): number {
  const ratio = start.distance > 0 && distance > 0 ? distance / start.distance : 1;
  return Math.min(max, Math.max(min, start.zoom * ratio));
}

/** `y` in a box laid out as `from`, carried to the same spot laid out as
 * `to`: the same page, as far down it in proportion; in a gap after a page,
 * as far below it (gaps do not scale). Above the first page it stays. */
export function mapY(from: readonly Place[], to: readonly Place[], y: number): number {
  if (!from.length || from.length !== to.length || y < from[0].top) return y;
  let i = from.length - 1;
  while (i > 0 && y < from[i].top) i--;
  const offset = y - from[i].top;
  if (offset <= from[i].height) return to[i].top + (from[i].height > 0 ? offset * to[i].height / from[i].height : 0);
  return to[i].top + to[i].height + (offset - from[i].height);
}

/** How far the scroller can scroll at `zoom`: `[left, top]`. */
export function scrollRange(layout: PinchLayout, zoom: number): Point {
  const places = layout.places(zoom);
  const last = places[places.length - 1];
  const bottom = last ? last.top + last.height : 0;
  return [
    Math.max(0, layout.inset(zoom) + layout.width(zoom) + layout.trail[0] - layout.view[0]),
    Math.max(0, bottom + layout.trail[1] - layout.view[1]),
  ];
}

/** The spot under the fingers when the pinch began, in the pages' box at the
 * start's zoom. */
function anchorOf(start: PinchStart, layout: PinchLayout): Point {
  return [start.scroll[0] + start.mid[0] - layout.inset(start.zoom), start.scroll[1] + start.mid[1]];
}

/** That spot in the scroller's content once laid out at `zoom`. */
function anchorAt(start: PinchStart, layout: PinchLayout, zoom: number): Point {
  const [ax, ay] = anchorOf(start, layout);
  return [layout.inset(zoom) + ax * zoom / start.zoom, mapY(layout.places(start.zoom), layout.places(zoom), ay)];
}

/** The scroll that, laid out at `zoom`, puts what was under the fingers at
 * the start under them at `mid` — as near as the scroller's range allows. */
export function pinchScroll(start: PinchStart, layout: PinchLayout, zoom: number, mid: Point): Point {
  const [x, y] = anchorAt(start, layout, zoom);
  const [maxLeft, maxTop] = scrollRange(layout, zoom);
  return [Math.min(maxLeft, Math.max(0, x - mid[0])), Math.min(maxTop, Math.max(0, y - mid[1]))];
}

/** The CSS transform (`translate(x, y) scale(scale)`, origin at the box's
 * top-left) that shows the pages' box — still laid out at the start's zoom,
 * the scroller at `scroll` — as `pinchScroll` will leave it: the spot under
 * the fingers where the commit puts it. */
export function pinchTransform(start: PinchStart, layout: PinchLayout, zoom: number, mid: Point, scroll: Point): { scale: number; x: number; y: number } {
  const scale = zoom / start.zoom;
  const [ax, ay] = anchorOf(start, layout);
  const [cx, cy] = anchorAt(start, layout, zoom);
  const [left, top] = pinchScroll(start, layout, zoom, mid);
  // Where the commit shows the spot, in the view; the transform puts it there.
  const vx = cx - left;
  const vy = cy - top;
  return { scale, x: vx + scroll[0] - layout.inset(start.zoom) - scale * ax, y: vy + scroll[1] - scale * ay };
}
