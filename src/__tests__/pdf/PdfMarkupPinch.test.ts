/**
 * The phone's pinch (`mobile-web/src/markup/pinch.ts`): the CSS transform
 * shown while two fingers pinch and the scroll the committed zoom lands on
 * put the same spot under the fingers — the commit does not jump — also where
 * the pages' edges stop them, and a page's spot stays on that page although
 * the gaps between pages do not grow with the zoom.
 */
import { describe, expect, it } from "vitest";

import { mapY, pinchScroll, pinchTransform, pinchZoom, scrollRange, type PinchLayout, type PinchStart, type Place, type Point } from "../../../mobile-web/src/markup/pinch";

const GAP = 12;
const BASE = 300;
/** Three pages 3:4, laid out as `MarkupView` does: 400 px high at zoom 1. */
const places = (zoom: number): Place[] => {
  let top = 0;
  return [0, 1, 2].map(() => {
    const height = BASE * zoom * 4 / 3;
    const place = { top, height };
    top += height + GAP;
    return place;
  });
};
const VIEW: Point = [324, 600];
const LAYOUT: PinchLayout = {
  inset: (zoom) => Math.max(GAP, (VIEW[0] - BASE * zoom) / 2),
  width: (zoom) => BASE * zoom,
  places,
  view: VIEW,
  trail: [GAP, 84],
};

/** Where content point `[x, y]` (scroller content) shows in the view, the
 * scroller at `scroll`. */
const inView = ([x, y]: Point, scroll: Point): Point => [x - scroll[0], y - scroll[1]];

/** The pages' box point `local` (laid out at the start's zoom) as the
 * transform shows it, in the view. */
function shown(start: PinchStart, zoom: number, mid: Point, scroll: Point, local: Point): Point {
  const { scale, x, y } = pinchTransform(start, LAYOUT, zoom, mid, scroll);
  return inView([LAYOUT.inset(start.zoom) + x + scale * local[0], y + scale * local[1]], scroll);
}

/** The same box point once the zoom is committed and scrolled to `pinchScroll`. */
function committed(start: PinchStart, zoom: number, mid: Point, local: Point): Point {
  const scroll = pinchScroll(start, LAYOUT, zoom, mid);
  const x = LAYOUT.inset(zoom) + local[0] * zoom / start.zoom;
  return inView([x, mapY(places(start.zoom), places(zoom), local[1])], scroll);
}

const near = (a: Point, b: Point) => {
  expect(a[0]).toBeCloseTo(b[0], 6);
  expect(a[1]).toBeCloseTo(b[1], 6);
};

describe("pinch zoom geometry", () => {
  it("asks for the zoom the fingers spread to, within its bounds", () => {
    const start: PinchStart = { zoom: 2, distance: 100, mid: [0, 0], scroll: [0, 0] };
    expect(pinchZoom(start, 150, 4)).toBe(3);
    expect(pinchZoom(start, 300, 4)).toBe(4);
    expect(pinchZoom(start, 20, 4)).toBe(1);
    expect(pinchZoom({ ...start, distance: 0 }, 150, 4)).toBe(2);
  });

  it("carries a spot to the same place on its page, and a gap's spot past its page", () => {
    const from = places(1);
    const to = places(2);
    // A quarter down page 2.
    expect(mapY(from, to, from[1].top + 100)).toBeCloseTo(to[1].top + 200);
    // In the gap under page 1: as far below it, the gap does not grow.
    expect(mapY(from, to, from[0].height + 5)).toBeCloseTo(to[0].height + 5);
    expect(mapY(from, to, -4)).toBe(-4);
    // Below the last page: the trailing room, unscaled.
    expect(mapY(from, to, from[2].top + from[2].height + 30)).toBeCloseTo(to[2].top + to[2].height + 30);
  });

  it("changes nothing for fingers that have not moved", () => {
    const start: PinchStart = { zoom: 1.5, distance: 120, mid: [160, 300], scroll: [40, 700] };
    expect(pinchTransform(start, LAYOUT, 1.5, start.mid, start.scroll)).toEqual({ scale: 1, x: 0, y: 0 });
    expect(pinchScroll(start, LAYOUT, 1.5, start.mid)).toEqual([40, 700]);
  });

  it("keeps what was under the fingers under them, shown and committed alike", () => {
    const start: PinchStart = { zoom: 1, distance: 100, mid: [150, 250], scroll: [0, 300] };
    // The spot under the fingers: on page 1, 150 px across the pages.
    const anchor: Point = [start.scroll[0] + start.mid[0] - LAYOUT.inset(1), start.scroll[1] + start.mid[1]];
    for (const [zoom, mid] of [[2, [150, 250]], [3, [180, 220]], [1.4, [100, 300]]] as [number, Point][]) {
      near(committed(start, zoom, mid, anchor), mid);
      near(shown(start, zoom, mid, start.scroll, anchor), mid);
      // Every spot on that page lands where the transform showed it.
      for (const local of [[0, places(1)[1].top], [200, places(1)[1].top + 333]] as Point[]) {
        near(shown(start, zoom, mid, start.scroll, local), committed(start, zoom, mid, local));
      }
    }
  });

  it("stops at the pages' edges, and the commit lands where the transform stopped", () => {
    // Zoomed in at the bottom of the last page, then pinched back out there.
    const start: PinchStart = { zoom: 3, distance: 200, mid: [160, 500], scroll: [300, scrollRange(LAYOUT, 3)[1]] };
    const zoom = 1.2;
    const mid: Point = [160, 500];
    const scroll = pinchScroll(start, LAYOUT, zoom, mid);
    const [maxLeft, maxTop] = scrollRange(LAYOUT, zoom);
    expect(scroll[1]).toBe(maxTop);
    expect(scroll[0]).toBeLessThanOrEqual(maxLeft);
    // The spot under the fingers could not stay there (the pages ended),
    // but the transform shows it exactly where the commit puts it.
    const anchor: Point = [start.scroll[0] + start.mid[0] - LAYOUT.inset(3), start.scroll[1] + start.mid[1]];
    near(shown(start, zoom, mid, start.scroll, anchor), committed(start, zoom, mid, anchor));
    // Zoomed out to fit: centred, no sideways scroll.
    expect(pinchScroll(start, LAYOUT, 1, mid)[0]).toBe(0);
    // Dragged past the top-left: held at 0.
    const top: PinchStart = { zoom: 2, distance: 100, mid: [100, 100], scroll: [10, 10] };
    expect(pinchScroll(top, LAYOUT, 2, [300, 400])).toEqual([0, 0]);
    near(shown(top, 2, [300, 400], top.scroll, [50, 50]), committed(top, 2, [300, 400], [50, 50]));
  });

  it("scrolls a two-finger drag by the fingers' travel", () => {
    const start: PinchStart = { zoom: 2, distance: 100, mid: [150, 250], scroll: [100, 900] };
    expect(pinchScroll(start, LAYOUT, 2, [120, 200])).toEqual([130, 950]);
  });
});
