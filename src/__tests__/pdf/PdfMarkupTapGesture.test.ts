/**
 * The phone's undo / redo by gesture (`mobile-web/src/markup/tapGesture.ts`):
 * two fingers tapped twice undo, three redo — and nothing else does: fingers
 * that moved, slow taps, a long gap, a pinch, a pen, one finger, four, or two
 * taps of different counts.
 */
import { describe, expect, it } from "vitest";

import { TAP_GAP_MS, TAP_MAX_MS, TAP_SLOP_PX, TapGesture, type TapAction } from "../../../mobile-web/src/markup/tapGesture";

/** One tap of `count` fingers from `t`, lasting `hold` ms; `moveBy` moves the
 * first finger that far before it lifts; `spoil` runs while they are down.
 * Gives what the last lift made. */
function tap(taps: TapGesture, t: number, count: number, options: { hold?: number; moveBy?: number; spoil?: boolean; ids?: number } = {}): TapAction | null {
  const { hold = 80, moveBy = 0, spoil = false, ids = 0 } = options;
  for (let i = 0; i < count; i++) taps.down(ids + i, 100 + 40 * i, 200, t + i * 10, i + 1);
  if (moveBy) taps.move(ids, 100 + moveBy, 200);
  if (spoil) taps.spoil();
  let made: TapAction | null = null;
  for (let i = 0; i < count; i++) made = taps.up(ids + i, t + hold + i * 5);
  return made;
}

describe("two- and three-finger double taps", () => {
  it("undoes on a two-finger double tap, redoes on a three-finger one", () => {
    const taps = new TapGesture();
    expect(tap(taps, 0, 2)).toBeNull();
    expect(tap(taps, 200, 2, { ids: 10 })).toBe("undo");
    expect(tap(taps, 1000, 3)).toBeNull();
    expect(tap(taps, 1200, 3, { ids: 10 })).toBe("redo");
  });

  it("takes fingers that land and lift a little apart, and a third double tap starts afresh", () => {
    const taps = new TapGesture();
    taps.down(1, 0, 0, 0, 1);
    taps.down(2, 50, 0, 40, 2);
    expect(taps.up(1, 120)).toBeNull();
    expect(taps.up(2, 160)).toBeNull();
    taps.down(3, 0, 0, 300, 1);
    taps.down(4, 50, 0, 330, 2);
    expect(taps.up(4, 380)).toBeNull();
    expect(taps.up(3, 400)).toBe("undo");
    // The pair is used up: one more tap is only a first.
    expect(tap(taps, 500, 2)).toBeNull();
  });

  it("ignores fingers that moved past the slop", () => {
    const taps = new TapGesture();
    expect(tap(taps, 0, 2)).toBeNull();
    expect(tap(taps, 200, 2, { moveBy: TAP_SLOP_PX + 1 })).toBeNull();
    // A wobble within the slop is still a tap.
    expect(tap(taps, 400, 2, { moveBy: TAP_SLOP_PX - 1 })).toBeNull();
    expect(tap(taps, 600, 2)).toBe("undo");
  });

  it("ignores a slow tap and a slow second tap", () => {
    const taps = new TapGesture();
    expect(tap(taps, 0, 2, { hold: TAP_MAX_MS + 1 })).toBeNull();
    // A first tap, its last finger up at 485 …
    expect(tap(taps, 400, 2)).toBeNull();
    // … and the second landing too long after.
    expect(tap(taps, 485 + TAP_GAP_MS + 1, 2)).toBeNull();
    // A slow second tap is no pair either.
    expect(tap(taps, 2000, 2)).toBeNull();
    expect(tap(taps, 2200, 2, { hold: TAP_MAX_MS + 1 })).toBeNull();
  });

  it("ignores a pinch or a scroll the host reports, and a pen", () => {
    const taps = new TapGesture();
    expect(tap(taps, 0, 2)).toBeNull();
    expect(tap(taps, 200, 2, { spoil: true })).toBeNull();
    expect(tap(taps, 400, 2)).toBeNull();
    // A pen between two taps: no pair.
    taps.spoil();
    expect(tap(taps, 600, 2)).toBeNull();
    expect(tap(taps, 800, 2)).toBe("undo");
  });

  it("wants the same count twice, and only two or three fingers", () => {
    const taps = new TapGesture();
    expect(tap(taps, 0, 2)).toBeNull();
    expect(tap(taps, 200, 3)).toBeNull();
    expect(tap(taps, 400, 1)).toBeNull();
    expect(tap(taps, 600, 1)).toBeNull();
    expect(tap(taps, 800, 4)).toBeNull();
    expect(tap(taps, 1000, 4)).toBeNull();
  });

  it("takes no tap the browser cancelled, and recovers from a lost touchend", () => {
    const taps = new TapGesture();
    expect(tap(taps, 0, 2)).toBeNull();
    taps.down(1, 0, 0, 200, 1);
    taps.down(2, 50, 0, 210, 2);
    taps.cancel(1);
    expect(taps.up(2, 260)).toBeNull();
    // Finger 9's end never came: the next first touch lets it go.
    taps.down(9, 0, 0, 400, 1);
    expect(tap(taps, 1000, 2)).toBeNull();
    expect(tap(taps, 1200, 2)).toBe("undo");
  });
});
