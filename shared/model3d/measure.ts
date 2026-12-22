// The measure tool's state, with no renderer in it: up to two picked points and
// the distance between them. A third pick starts over. Points are plain
// triples in whatever space the stage keeps them (model units).

export type Vec3 = readonly [number, number, number];

export interface MeasureReading {
  /** 0, 1 or 2 picked points. */
  points: number;
  /** Set once both points are picked. */
  distance: number | null;
}

/** A pointer that moved less than this many CSS pixels between press and
 *  release is a pick; anything longer is an orbit or a pan. */
export const PICK_SLOP_PX = 6;

/** A touch counts as a tap only if it was lifted within this time. */
export const TAP_MAX_MS = 600;

export function distanceBetween(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** Press-to-release movement test, shared by both hosts' pointer handling. */
export function isPick(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) < PICK_SLOP_PX;
}

export class Measurement {
  private picked: Vec3[] = [];

  get points(): readonly Vec3[] {
    return this.picked;
  }

  reading(): MeasureReading {
    const [a, b] = this.picked;
    return {
      points: this.picked.length,
      distance: a && b ? distanceBetween(a, b) : null,
    };
  }

  /** Add a pick; the third one drops the pair and starts a new one. */
  add(point: Vec3): MeasureReading {
    if (this.picked.length >= 2) this.picked = [];
    this.picked.push(point);
    return this.reading();
  }

  clear(): MeasureReading {
    this.picked = [];
    return this.reading();
  }
}
