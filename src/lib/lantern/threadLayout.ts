/**
 * Drawing Threads and Surfacing (`docs/lantern_ui_concept.md` §3.1, §3.4):
 * the geometry only. A thread is an under-rail: risers from the two lamps it
 * joins down to a lane under the tab strip; its one travelling dot is a list
 * of points the surface turns into `transform` keyframes (no other property
 * animates). A surfacing flight is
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

/** The centre of a box. */
export function centreOf(box: Box): Point {
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

const r = (value: number) => Math.round(value * 10) / 10 + 0;

/** One end of a rail: what it is drawn to (a lamp, or the counted chevron
 *  of the strip a hidden partner is scrolled behind) and the end's id, which
 *  rails sharing that end have in common. */
export interface RailEnd {
  id: string;
  box: Box;
}

export interface RailInput {
  key: string;
  a: RailEnd;
  b: RailEnd;
  /** The y the lanes hang from: the bottom of the tab strip the rail runs
   *  under (the upper one when the two ends sit in different rows). */
  base: number;
}

export interface Rail {
  key: string;
  lane: number;
  /** The lane's y. */
  y: number;
  /** Where each end's riser meets its box (x is the end's port). */
  aTip: Point;
  bTip: Point;
  /** The SVG path (`M … V … Q … H … Q … V …`). */
  d: string;
}

/** The first lane's distance below its base, and the step between lanes. */
export const RAIL_TOP = 4;
export const RAIL_STEP = 4;
/** Ports on a shared end sit this far apart. */
export const RAIL_PORT = 4;
/** Deeper threads share the last lane. */
export const RAIL_LANES = 4;
const CORNER = 3;

/**
 * The under-rail (`docs/context/lantern_ui.md` Threads): each thread drops a
 * riser from its two ends to a lane under the strip and runs along it. Rails
 * of one row take lanes shortest span first, so a span nested inside another
 * runs nearer the tabs and the two never cross; touching spans (a shared
 * lamp) count as overlapping. A shared end gives each of its rails its own
 * port: the rails heading left on the left, the shallower lane outermost, so
 * no riser crosses a neighbour's lane.
 */
export function layoutRails(inputs: readonly RailInput[]): Rail[] {
  const xa = (i: RailInput) => centreOf(i.a.box).x;
  const xb = (i: RailInput) => centreOf(i.b.box).x;
  const lanes = new Map<string, number>();
  const rows = new Map<number, RailInput[]>();
  for (const input of inputs) {
    const row = Math.round(input.base);
    rows.set(row, [...(rows.get(row) ?? []), input]);
  }
  for (const row of rows.values()) {
    const placed: { lane: number; lo: number; hi: number }[] = [];
    const bySpan = [...row].sort((p, q) => Math.abs(xb(p) - xa(p)) - Math.abs(xb(q) - xa(q)) || (p.key < q.key ? -1 : 1));
    for (const input of bySpan) {
      const lo = Math.min(xa(input), xb(input)) - 1;
      const hi = Math.max(xa(input), xb(input)) + 1;
      let lane = 0;
      while (lane < RAIL_LANES - 1 && placed.some((p) => p.lane === lane && p.lo <= hi && lo <= p.hi)) lane += 1;
      placed.push({ lane, lo, hi });
      lanes.set(input.key, lane);
    }
  }
  // Ports: per end id, the rails leaving it sorted left to right.
  const ends = new Map<string, { key: string; side: "a" | "b"; lane: number; dir: number }[]>();
  for (const input of inputs) {
    const lane = lanes.get(input.key) ?? 0;
    const dir = Math.sign(xb(input) - xa(input)) || 1;
    for (const [side, end, d] of [["a", input.a, dir], ["b", input.b, -dir]] as const) {
      ends.set(end.id, [...(ends.get(end.id) ?? []), { key: input.key, side, lane, dir: d }]);
    }
  }
  const port = new Map<string, number>();
  for (const list of ends.values()) {
    const left = list.filter((e) => e.dir < 0).sort((p, q) => p.lane - q.lane);
    const right = list.filter((e) => e.dir >= 0).sort((p, q) => q.lane - p.lane);
    const ordered = [...left, ...right];
    ordered.forEach((e, i) => port.set(`${e.key}|${e.side}`, (i - (ordered.length - 1) / 2) * RAIL_PORT));
  }
  return inputs.map((input) => {
    const lane = lanes.get(input.key) ?? 0;
    const y = r(input.base + RAIL_TOP + lane * RAIL_STEP);
    const tip = (end: RailEnd, side: "a" | "b"): Point => {
      const x = r(centreOf(end.box).x + (port.get(`${input.key}|${side}`) ?? 0));
      const above = centreOf(end.box).y < y;
      return { x, y: r(above ? end.box.top + end.box.height + 1 : end.box.top - 1) };
    };
    const aTip = tip(input.a, "a");
    const bTip = tip(input.b, "b");
    return { key: input.key, lane, y, aTip, bTip, d: railPath(aTip, bTip, y) };
  });
}

function railPath(a: Point, b: Point, y: number): string {
  const [l, rt] = a.x <= b.x ? [a, b] : [b, a];
  const run = rt.x - l.x;
  const corner = (p: Point) => Math.min(CORNER, Math.abs(y - p.y), run / 2);
  const cl = corner(l);
  const cr = corner(rt);
  const sl = l.y < y ? 1 : -1;
  const sr = rt.y < y ? 1 : -1;
  return (
    `M ${l.x} ${l.y} V ${r(y - sl * cl)} Q ${l.x} ${y} ${r(l.x + cl)} ${y} ` +
    `H ${r(rt.x - cr)} Q ${rt.x} ${y} ${rt.x} ${r(y - sr * cr)} V ${rt.y}`
  );
}

/** The arrowhead at an end that received: a small open chevron on the riser,
 *  pointing into the end's box (up when the box sits above its lane). */
export function railChevron(tip: Point, laneY: number): string {
  const s = tip.y < laneY ? 1 : -1;
  return `M ${r(tip.x - 2.6)} ${r(tip.y + s * 3.6)} L ${tip.x} ${r(tip.y + s * 0.6)} L ${r(tip.x + 2.6)} ${r(tip.y + s * 3.6)}`;
}

/** `count` points along a rail from one end's tip to the other's (corners
 *  cut square): the travelling dot's keyframes. */
export function railPointsAlong(rail: Rail, count: number, from: "a" | "b" = "a"): Point[] {
  const [s, e] = from === "a" ? [rail.aTip, rail.bTip] : [rail.bTip, rail.aTip];
  const path = [s, { x: s.x, y: rail.y }, { x: e.x, y: rail.y }, e];
  const lengths = path.slice(1).map((p, i) => Math.hypot(p.x - path[i].x, p.y - path[i].y));
  const total = lengths.reduce((sum, len) => sum + len, 0);
  const steps = Math.max(2, count);
  const out: Point[] = [];
  for (let i = 0; i < steps; i += 1) {
    let left = (total * i) / (steps - 1);
    let seg = 0;
    while (seg < lengths.length - 1 && left > lengths[seg]) {
      left -= lengths[seg];
      seg += 1;
    }
    const u = lengths[seg] > 0 ? Math.min(1, left / lengths[seg]) : 0;
    out.push({ x: r(path[seg].x + (path[seg + 1].x - path[seg].x) * u), y: r(path[seg].y + (path[seg + 1].y - path[seg].y) * u) });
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
