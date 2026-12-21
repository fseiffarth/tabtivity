// The cut tool's plane math. One clipping plane on a model axis, placed by a
// 0..1 slider across the bounding box.

import { Box3, Plane, Vector3 } from "three";
import type { Axis } from "./types";

export interface CutState {
  axis: Axis;
  /** 0..1 across the bounding box along `axis`. */
  at: number;
  /** Keep the other side. */
  flip: boolean;
}

const AXIS_INDEX: Record<Axis, 0 | 1 | 2> = { x: 0, y: 1, z: 2 };

/** The coordinate on `axis` that slider position `at` stands for. */
export function cutPosition(bounds: Box3, axis: Axis, at: number): number {
  const t = Math.min(1, Math.max(0, Number.isFinite(at) ? at : 0));
  const lo = bounds.min.getComponent(AXIS_INDEX[axis]);
  const hi = bounds.max.getComponent(AXIS_INDEX[axis]);
  return lo + t * (hi - lo);
}

/** The clipping plane for `cut`, in the space `bounds` is in. three clips what
 *  lies on the negative side, so the default keeps the high side of the axis
 *  and `flip` keeps the low side. */
export function cutPlane(bounds: Box3, cut: CutState): Plane {
  const v = cutPosition(bounds, cut.axis, cut.at);
  const normal = new Vector3();
  normal.setComponent(AXIS_INDEX[cut.axis], cut.flip ? -1 : 1);
  return new Plane(normal, cut.flip ? v : -v);
}
