/**
 * Drawing Threads and Surfacing (`docs/lantern_ui_concept.md` §3.1, §3.4):
 * the geometry only. A thread is a quadratic curve lifted above the two lamps
 * it joins; its one travelling dot is a list of points the surface turns into
 * `transform` keyframes (no other property animates). A surfacing flight is
 * a FLIP: the card's lamp starts where the tab's lamp was and plays back.
 *
 * Pure, no store or i18n import.
 */

export interface Point {
  x: number;
  y: number;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ThreadCurve {
  from: Point;
  control: Point;
  to: Point;
  /** The SVG path (`M … Q …`). */
  d: string;
}

/** The centre of a box. */
export function centreOf(box: Box): Point {
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

const r = (value: number) => Math.round(value * 10) / 10 + 0;

/**
 * The curve between two lamp centres, bowed up by `lift` plus a share of the
 * distance (a thread across the whole strip arches higher than one between
 * neighbours), and never above `ceiling` (the window's top edge).
 */
export function threadCurve(a: Point, b: Point, lift = 12, ceiling = 2): ThreadCurve {
  const [from, to] = a.x <= b.x ? [a, b] : [b, a];
  const span = Math.hypot(to.x - from.x, to.y - from.y);
  const control = { x: r((from.x + to.x) / 2), y: r(Math.max(ceiling, Math.min(from.y, to.y) - lift - span * 0.12)) };
  return {
    from,
    control,
    to,
    d: `M ${r(from.x)} ${r(from.y)} Q ${control.x} ${control.y} ${r(to.x)} ${r(to.y)}`,
  };
}

/** `count` points along the curve from `start` (one of its two ends) to the
 *  other: the dot's keyframes. */
export function pointsAlong(curve: ThreadCurve, count: number, start: Point = curve.from): Point[] {
  const forward = start.x === curve.from.x && start.y === curve.from.y;
  const steps = Math.max(2, count);
  const out: Point[] = [];
  for (let i = 0; i < steps; i += 1) {
    const u = i / (steps - 1);
    const s = forward ? u : 1 - u;
    const x = (1 - s) * (1 - s) * curve.from.x + 2 * (1 - s) * s * curve.control.x + s * s * curve.to.x;
    const y = (1 - s) * (1 - s) * curve.from.y + 2 * (1 - s) * s * curve.control.y + s * s * curve.to.y;
    out.push({ x: r(x), y: r(y) });
  }
  return out;
}

/** The FLIP inverse: the translation and scale that put a box drawn at `to`
 *  back over `from`. Played from this to identity, it flies from → to. */
export function flipFrom(from: Box, to: Box): { dx: number; dy: number; scale: number } {
  const a = centreOf(from);
  const b = centreOf(to);
  const scale = to.width > 0 ? from.width / to.width : 1;
  return { dx: r(a.x - b.x), dy: r(a.y - b.y), scale: Math.round(scale * 1000) / 1000 };
}

/** A box worth flying from: on screen and not collapsed (a hidden pane's lamp
 *  has no size, a scrolled-away one sits outside the viewport). */
export function visibleBox(box: Box, viewport: { width: number; height: number }): boolean {
  return (
    box.width > 0 &&
    box.height > 0 &&
    box.left + box.width > 0 &&
    box.top + box.height > 0 &&
    box.left < viewport.width &&
    box.top < viewport.height
  );
}

/** Whether a box's centre, where a thread ends, lies within `clip`. */
export function centreInside(box: Box, clip: Box): boolean {
  const { x, y } = centreOf(box);
  return x >= clip.left && x <= clip.left + clip.width && y >= clip.top && y <= clip.top + clip.height;
}
