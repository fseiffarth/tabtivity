/**
 * The mirrored laser/marker's arithmetic (`deck/ink.ts`). The speaker's stage
 * and the projector's stage differ in size and aspect, and the slide is
 * letterboxed differently in each, so the only shared frame is the slide: a
 * point must map pointer → slide fraction → the other window's slide and land
 * on the same spot of the slide, and a stroke must keep its thickness relative
 * to the slide. Pointer-rate input is coalesced to one message per frame, and
 * the receiver's reducer has to survive lost or overlapping stroke parts.
 */
import { describe, expect, it, vi } from "vitest";
import {
  EMPTY_PICTURE,
  MAX_ZOOM,
  applyInk,
  applyLaserLine,
  boxFrom,
  createInkBatcher,
  focusLook,
  inflateRect,
  roundedRectPath,
  viewRect,
  viewTransform,
  zoomView,
  frameRectIn,
  fromFrame,
  laserScale,
  onFrame,
  roundFrac,
  toFrame,
  widthFrac,
  widthPx,
} from "../../lib/viewers/deck/ink";
import type { PresentInk } from "../../lib/viewers/deck/present";

describe("slide-fraction mapping", () => {
  // Speaker: a 16:9 slide pillarboxed in a stage next to a notes column.
  const speaker = { left: 40, top: 100, width: 800, height: 450 };
  // Projector: the same slide letterboxed full screen.
  const audience = { left: 0, top: 60, width: 1920, height: 1080 };

  it("lands a point on the same spot of the slide in both windows", () => {
    const f = toFrame(440, 325, speaker); // the slide's centre
    expect(f).toEqual([0.5, 0.5]);
    expect(fromFrame(f, audience)).toEqual({ x: 960, y: 600 });
    const corner = toFrame(40 + 800 * 0.25, 100 + 450 * 0.75, speaker);
    expect(fromFrame(corner, audience)).toEqual({ x: 480, y: 60 + 810 });
  });

  it("round-trips through the fraction", () => {
    const p = fromFrame(toFrame(123.5, 456.25, speaker), speaker);
    expect(p.x).toBeCloseTo(123.5, 9);
    expect(p.y).toBeCloseTo(456.25, 9);
  });

  it("tells on-slide from the letterbox", () => {
    expect(onFrame([0, 1])).toBe(true);
    expect(onFrame([0.5, 0.5])).toBe(true);
    expect(onFrame([-0.01, 0.5])).toBe(false);
    expect(onFrame([0.5, 1.2])).toBe(false);
  });

  it("does not divide by an empty frame", () => {
    expect(toFrame(5, 5, { left: 0, top: 0, width: 0, height: 0 })).toEqual([0, 0]);
  });

  it("rounds to four decimals", () => {
    expect(roundFrac(0.123456)).toBe(0.1235);
    expect(roundFrac(1 / 3)).toBe(0.3333);
  });
});

describe("width scaling", () => {
  it("keeps a stroke's thickness relative to the slide", () => {
    const w = widthFrac(16, 800);
    expect(w).toBe(0.02);
    expect(widthPx(w, 1920)).toBeCloseTo(38.4, 9);
    expect(widthPx(w, 800)).toBeCloseTo(16, 9);
  });

  it("never draws thinner than a hairline, and copes with no frame", () => {
    expect(widthPx(0.0001, 100)).toBe(0.5);
    expect(widthFrac(16, 0)).toBe(0);
  });

  it("grows the projector's laser with the slide, within bounds", () => {
    expect(laserScale(450)).toBe(1);
    expect(laserScale(1080)).toBe(1.5);
    expect(laserScale(5000)).toBe(3);
    expect(laserScale(0)).toBe(1);
    expect(laserScale(Number.NaN)).toBe(1);
  });
});

describe("frameRectIn", () => {
  it("falls back to bounding rects when the offset chain misses the host", () => {
    const host = document.createElement("div");
    const frame = document.createElement("div");
    host.appendChild(frame);
    host.getBoundingClientRect = () => ({ left: 10, top: 20, width: 500, height: 300 }) as DOMRect;
    frame.getBoundingClientRect = () => ({ left: 60, top: 45, width: 400, height: 225 }) as DOMRect;
    expect(frameRectIn(frame, host)).toEqual({ left: 50, top: 25, width: 400, height: 225 });
  });
});

/** A manual frame clock for the batcher. */
function clock() {
  let next = 1;
  const queued = new Map<number, () => void>();
  return {
    schedule: (cb: () => void) => {
      const h = next++;
      queued.set(h, cb);
      return h;
    },
    cancel: (h: number) => {
      queued.delete(h);
    },
    frame: () => {
      const cbs = [...queued.values()];
      queued.clear();
      cbs.forEach((cb) => cb());
    },
    pending: () => queued.size,
  };
}

describe("createInkBatcher", () => {
  it("coalesces pointer-rate laser samples into one message per frame", () => {
    const c = clock();
    const sent: PresentInk[] = [];
    const b = createInkBatcher((m) => sent.push(m), c.schedule, c.cancel);
    b.laser([0.1, 0.1], "#f00");
    b.laser([0.2, 0.2], "#f00");
    b.laser([0.30004, 0.3], "#f00");
    expect(sent).toEqual([]);
    expect(c.pending()).toBe(1);
    c.frame();
    expect(sent).toEqual([
      { kind: "laser", color: "#f00", pts: [[0.1, 0.1], [0.2, 0.2], [0.3, 0.3]], head: [0.3, 0.3] },
    ]);
    c.frame();
    expect(sent).toHaveLength(1);
  });

  it("keeps the trail short and hides the dot when the pointer leaves the slide", () => {
    const c = clock();
    const sent: PresentInk[] = [];
    const b = createInkBatcher((m) => sent.push(m), c.schedule, c.cancel);
    for (let i = 0; i < 20; i++) b.laser([i / 100, 0], "#f00");
    b.laser(null, "#f00");
    c.frame();
    const msg = sent[0] as Extract<PresentInk, { kind: "laser" }>;
    expect(msg.pts).toHaveLength(8);
    expect(msg.pts[7]).toEqual([0.19, 0]);
    expect(msg.head).toBeNull();
  });

  it("streams a stroke as parts that continue where the last one ended", () => {
    const c = clock();
    const sent: PresentInk[] = [];
    const b = createInkBatcher((m) => sent.push(m), c.schedule, c.cancel);
    const stroke = { color: "#ff0", w: 0.02, a: 0.4, pts: [[0, 0]] as Array<[number, number]> };
    b.draft(1, stroke);
    stroke.pts.push([0.1, 0.1]);
    b.draft(1, stroke);
    c.frame();
    stroke.pts.push([0.2, 0.2]);
    b.draft(1, stroke);
    c.frame();
    expect(sent).toEqual([
      { kind: "draft", id: 1, color: "#ff0", w: 0.02, a: 0.4, start: 0, pts: [[0, 0], [0.1, 0.1]] },
      { kind: "draft", id: 1, color: "#ff0", w: 0.02, a: 0.4, start: 2, pts: [[0.2, 0.2]] },
    ]);
    // A new stroke starts from 0.
    b.draft(2, { ...stroke, pts: [[0.5, 0.5]] });
    c.frame();
    expect(sent[2]).toMatchObject({ kind: "draft", id: 2, start: 0, pts: [[0.5, 0.5]] });
  });

  it("flushes what is pending before an immediate message, so a commit is never overtaken", () => {
    const c = clock();
    const sent: PresentInk[] = [];
    const b = createInkBatcher((m) => sent.push(m), c.schedule, c.cancel);
    b.draft(1, { color: "#ff0", w: 0.02, a: 0.4, pts: [[0, 0]] });
    b.send({ kind: "strokes", strokes: [] });
    expect(sent.map((m) => m.kind)).toEqual(["draft", "strokes"]);
    expect(c.pending()).toBe(0);
    c.frame();
    expect(sent).toHaveLength(2);
  });

  it("sends nothing after dispose", () => {
    const c = clock();
    const emit = vi.fn();
    const b = createInkBatcher(emit, c.schedule, c.cancel);
    b.laser([0.5, 0.5], "#f00");
    b.dispose();
    c.frame();
    b.send({ kind: "off" });
    expect(emit).not.toHaveBeenCalled();
  });
});

describe("applyInk", () => {
  const part = (id: number, start: number, pts: Array<[number, number]>): PresentInk => ({
    kind: "draft",
    id,
    color: "#ff0",
    w: 0.02,
    a: 0.4,
    start,
    pts,
  });

  it("builds a draft from its parts, tolerating a resent overlap", () => {
    let pic = applyInk(EMPTY_PICTURE, part(1, 0, [[0, 0], [0.1, 0.1]]));
    pic = applyInk(pic, part(1, 2, [[0.2, 0.2]]));
    pic = applyInk(pic, part(1, 1, [[0.15, 0.15], [0.25, 0.25]]));
    expect(pic.draft?.stroke.pts).toEqual([[0, 0], [0.15, 0.15], [0.25, 0.25]]);
  });

  it("ignores a part that does not join up, and one with no start", () => {
    let pic = applyInk(EMPTY_PICTURE, part(1, 0, [[0, 0]]));
    const gap = applyInk(pic, part(1, 5, [[0.9, 0.9]]));
    expect(gap).toBe(pic);
    pic = applyInk(EMPTY_PICTURE, part(2, 3, [[0.9, 0.9]]));
    expect(pic.draft).toBeNull();
  });

  it("replaces everything on a strokes message and ends the draft", () => {
    let pic = applyInk(EMPTY_PICTURE, part(1, 0, [[0, 0]]));
    const strokes = [{ color: "#0f0", w: 0.01, a: 1, pts: [[0.3, 0.3]] as Array<[number, number]> }];
    pic = applyInk(pic, { kind: "strokes", strokes });
    expect(pic).toEqual({ strokes, draft: null });
    pic = applyInk(pic, { kind: "strokes", strokes: [] });
    expect(pic.strokes).toEqual([]);
  });

  it("wipes on off, and leaves the picture alone for the laser", () => {
    const pic = applyInk(EMPTY_PICTURE, part(1, 0, [[0, 0]]));
    expect(applyInk(pic, { kind: "laser", color: "#f00", pts: [], head: null })).toBe(pic);
    expect(applyInk(pic, { kind: "off" })).toEqual(EMPTY_PICTURE);
  });
});

describe("laser lines on the wire", () => {
  it("streams a line in parts, then its end, and sends a pending end before the next line", () => {
    const c = clock();
    const sent: PresentInk[] = [];
    const b = createInkBatcher((m) => sent.push(m), c.schedule, c.cancel);
    const pts: Array<[number, number]> = [[0, 0], [0.1, 0.1]];
    b.line(1, pts, false);
    c.frame();
    pts.push([0.2, 0.2]);
    b.line(1, pts, true);
    // The next line arrives before the frame: line 1's end goes out first.
    b.line(2, [[0.5, 0.5]], false);
    c.frame();
    expect(sent).toEqual([
      { kind: "laserLine", id: 1, start: 0, pts: [[0, 0], [0.1, 0.1]], done: false },
      { kind: "laserLine", id: 1, start: 2, pts: [[0.2, 0.2]], done: true },
      { kind: "laserLine", id: 2, start: 0, pts: [[0.5, 0.5]], done: false },
    ]);
  });

  it("builds lines on the receiver, ends them on its own clock, and drops them on clear", () => {
    const line = (id: number, start: number, pts: Array<[number, number]>, done = false): PresentInk => ({
      kind: "laserLine",
      id,
      start,
      pts,
      done,
    });
    let lines = applyLaserLine([], line(1, 0, [[0, 0]]), 10);
    lines = applyLaserLine(lines, line(1, 1, [[0.1, 0.1]]), 20);
    // A part that does not join up adds nothing, but its end still counts.
    lines = applyLaserLine(lines, line(1, 9, [[0.9, 0.9]], true), 30);
    expect(lines).toEqual([{ id: 1, pts: [[0, 0], [0.1, 0.1]], end: 30 }]);
    // A line is only started from its first point.
    expect(applyLaserLine(lines, line(2, 3, [[0.5, 0.5]]), 40)).toBe(lines);
    // The laser dot's messages leave lines alone; clear and off drop them.
    expect(applyLaserLine(lines, { kind: "laser", color: "#f00", pts: [], head: null }, 40)).toBe(lines);
    expect(applyLaserLine(lines, { kind: "laserClear" }, 40)).toEqual([]);
    expect(applyLaserLine(lines, { kind: "off" }, 40)).toEqual([]);
  });
});

describe("Focus and Zoom boxes", () => {
  it("spans two points in either order, clamped to the slide", () => {
    expect(boxFrom([0.8, 0.9], [0.2, 0.1])).toEqual([0.2, 0.1, 0.8, 0.9]);
    expect(boxFrom([-0.5, 0.5], [0.5, 1.5])).toEqual([0, 0.5, 0.5, 1]);
    // Wholly off the slide, or flat: no box.
    expect(boxFrom([1.2, 0.2], [1.5, 0.8])).toBeNull();
    expect(boxFrom([0.2, 0.5], [0.8, 0.5])).toBeNull();
  });

  it("fits the box to the stage, centred, and maps it back on screen", () => {
    const frame = { left: 40, top: 100, width: 800, height: 450 };
    const box: [number, number, number, number] = [0.25, 0.25, 0.75, 0.75];
    const view = zoomView(box, frame, 880, 650)!;
    // The box is 400 × 225 px: 880/400 = 2.2 wide, 650/225 ≈ 2.89 tall → 2.2.
    expect(view.s).toBeCloseTo(2.2);
    const shown = viewRect(frame, view);
    // The box's centre lands on the stage's centre.
    expect(shown.left + 0.5 * shown.width).toBeCloseTo(440);
    expect(shown.top + 0.5 * shown.height).toBeCloseTo(325);
    // A point picked on the zoomed slide is the same slide fraction.
    expect(toFrame(440, 325, shown)[0]).toBeCloseTo(0.5);
    expect(viewTransform(view)).toBe(`translate(${view.tx}px, ${view.ty}px) scale(${view.s})`);
    expect(viewTransform(null)).toBeNull();
  });

  it("never magnifies past the cap nor shrinks the slide", () => {
    const frame = { left: 0, top: 0, width: 800, height: 450 };
    expect(zoomView([0.5, 0.5, 0.501, 0.501], frame, 800, 450)!.s).toBe(MAX_ZOOM);
    expect(zoomView([0, 0, 1, 1], frame, 800, 450)!.s).toBe(1);
    expect(zoomView([0, 0, 1, 1], frame, 0, 450)).toBeNull();
  });

  it("cuts a rounded hole for the Focus box, the same on every screen", () => {
    const look = focusLook({ width: 1000, height: 500 }, [0.2, 0.2, 0.6, 0.8]);
    const { left, top, width, height } = look.hole;
    expect([left, top, width, height].map((v) => +v.toFixed(6))).toEqual([200, 100, 400, 300]);
    expect(look.radius).toBe(7);
    expect(look.blur).toBe(6);
    expect(look.feather).toBe(7.5);
    // A sliver of a box never gets a radius wider than itself.
    expect(focusLook({ width: 1000, height: 500 }, [0.5, 0.5, 0.505, 0.9]).radius).toBeCloseTo(2.5, 9);
    expect(inflateRect({ left: 10, top: 10, width: 20, height: 20 }, 5)).toEqual({ left: 5, top: 5, width: 30, height: 30 });
  });

  it("draws rounded rectangles as closed paths", () => {
    expect(roundedRectPath({ left: 0, top: 0, width: 100, height: 50 }, 0)).toBe("M0 0H100V50H0Z");
    expect(roundedRectPath({ left: 0, top: 0, width: 20, height: 10 }, 99)).toBe(
      "M5 0H15A5 5 0 0 1 20 5V5A5 5 0 0 1 15 10H5A5 5 0 0 1 0 5V5A5 5 0 0 1 5 0Z",
    );
  });
});
