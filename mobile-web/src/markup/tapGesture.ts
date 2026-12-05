/**
 * Undo and redo by gesture while marking on the phone, as handwriting apps
 * have them (`docs/pdf_handwriting_feel_plan.md` §B): two fingers tapped
 * twice undo, three fingers tapped twice redo.
 *
 * The phone's `MarkupView` feeds every finger's touch start, move and end
 * (`touchstart` / `touchmove` / `touchend`, client pixels, the events' time
 * stamps) and asks `up` what the lift made. A tap is one contact group —
 * from the first finger down to the last one up — of two or three fingers
 * (the most down at once), none of which moved past `TAP_SLOP_PX`, over
 * within `TAP_MAX_MS`. Two taps of the same count, the second touching down
 * within `TAP_GAP_MS` of the first lifting, are the gesture. Anything else in
 * between — one finger, another count, a pen, a pinch or a scroll the host
 * reports with `spoil` — starts the count afresh.
 *
 * Pure: time comes only from the events.
 */

export type TapAction = "undo" | "redo";

/** Every finger of a tap is down and up again within this (ms). */
export const TAP_MAX_MS = 300;
/** The second tap touches down within this (ms) of the first lifting. */
export const TAP_GAP_MS = 350;
/** A finger moving further than this (CSS px) from where it landed makes no tap. */
export const TAP_SLOP_PX = 12;

/** The double taps — see the module comment. */
export class TapGesture {
  /** The fingers down now, where each landed. */
  private readonly fingers = new Map<number, [number, number]>();
  /** The contact group under way: when its first finger landed, the most
   * fingers down at once, and whether it can no longer be a tap. */
  private group: { start: number; most: number; spoiled: boolean } | null = null;
  /** The last tap: how many fingers, and when it lifted. */
  private last: { count: number; end: number } | null = null;

  /** A finger lands; `count` is how many are down now, it included (the
   * event's `touches.length`). Fingers the detector still holds beyond that
   * lifted unseen — a lost `touchend` — and are let go. */
  down(id: number, x: number, y: number, t: number, count: number): void {
    if (this.fingers.size >= count) {
      this.fingers.clear();
      this.group = null;
    }
    if (!this.group) this.group = { start: t, most: 0, spoiled: false };
    this.fingers.set(id, [x, y]);
    this.group.most = Math.max(this.group.most, this.fingers.size);
  }

  /** A finger moves: past the slop, the group is no tap. */
  move(id: number, x: number, y: number): void {
    const at = this.fingers.get(id);
    if (at && this.group && Math.hypot(x - at[0], y - at[1]) > TAP_SLOP_PX) this.group.spoiled = true;
  }

  /** The group under way is no tap (a pen touched, the fingers pinched or
   * scrolled), nor can it be the second of two. */
  spoil(): void {
    if (this.group) this.group.spoiled = true;
    this.last = null;
  }

  /** The browser took a finger (`touchcancel`): no tap. */
  cancel(id: number): void {
    this.spoil();
    this.fingers.delete(id);
    if (!this.fingers.size) this.group = null;
  }

  /** A finger lifts at `t`: what the double tap it ends does, if it ends one. */
  up(id: number, t: number): TapAction | null {
    if (!this.fingers.delete(id) || this.fingers.size) return null;
    const group = this.group;
    this.group = null;
    if (!group) return null;
    const tap = !group.spoiled && t - group.start <= TAP_MAX_MS && (group.most === 2 || group.most === 3);
    if (!tap) {
      this.last = null;
      return null;
    }
    const before = this.last;
    if (before && before.count === group.most && group.start - before.end <= TAP_GAP_MS) {
      this.last = null;
      return group.most === 2 ? "undo" : "redo";
    }
    this.last = { count: group.most, end: t };
    return null;
  }
}
