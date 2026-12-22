// The camera a markup of a 3D model was drawn on (docs/model_markup_plan.md).
// Three-free (like `formats.ts`): the markup core on both hosts names it
// without loading the renderer. The stage reads and applies it
// (`ModelStage.view` / `setView`); the markup object stores it as `view`.

import type { Axis, RenderMode } from "./types";

/** One saved view of a model. Positions are in the stage's world frame: the
 *  model centred on the origin and turned to `up`. The field of view is the
 *  stage's fixed one; the aspect is the marked page's own size. */
export interface ModelViewState {
  v: 1;
  /** Camera position. */
  position: [number, number, number];
  /** The point the camera orbits and looks at. */
  target: [number, number, number];
  up: "y" | "z";
  mode: RenderMode;
  cut: { axis: Axis; at: number; flip: boolean } | null;
}

/** The longest side of a snapshot, in pixels: a mark page's size. */
export const SNAPSHOT_MAX_SIDE = 2048;
/** The shortest side a snapshot may have. */
export const SNAPSHOT_MIN_SIDE = 64;
/** The largest coordinate a view may hold (camera far from a huge model). */
export const VIEW_MAX_COORD = 1e9;

const MODES: readonly RenderMode[] = ["smooth", "flat", "wireframe"];
const AXES: readonly Axis[] = ["x", "y", "z"];

function vec3(value: unknown): [number, number, number] | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const out = value.map(Number);
  return out.every((n) => Number.isFinite(n) && Math.abs(n) <= VIEW_MAX_COORD) ? (out as [number, number, number]) : null;
}

/** A view as stored or sent, checked: `null` for anything malformed (a view
 *  comes back from the markup store, which other devices write). Camera and
 *  target must differ. */
export function parseModelView(value: unknown): ModelViewState | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (raw.v !== 1) return null;
  const position = vec3(raw.position);
  const target = vec3(raw.target);
  if (!position || !target) return null;
  if (position.every((n, i) => n === target[i])) return null;
  if (raw.up !== "y" && raw.up !== "z") return null;
  if (!MODES.includes(raw.mode as RenderMode)) return null;
  let cut: ModelViewState["cut"] = null;
  if (raw.cut != null) {
    const c = raw.cut as Record<string, unknown>;
    if (typeof c !== "object" || !AXES.includes(c.axis as Axis) || typeof c.flip !== "boolean") return null;
    const at = Number(c.at);
    if (!Number.isFinite(at) || at < 0 || at > 1) return null;
    cut = { axis: c.axis as Axis, at, flip: c.flip };
  }
  return { v: 1, position, target, up: raw.up, mode: raw.mode as RenderMode, cut };
}

/** Whether two views are the same (a write sends a view only when it changed). */
export function sameModelView(a: ModelViewState | null | undefined, b: ModelViewState | null | undefined): boolean {
  if (!a || !b) return a === b || (!a && !b);
  return (
    a.up === b.up &&
    a.mode === b.mode &&
    a.position.every((n, i) => n === b.position[i]) &&
    a.target.every((n, i) => n === b.target[i]) &&
    (a.cut === null ? b.cut === null : b.cut !== null && a.cut.axis === b.cut.axis && a.cut.at === b.cut.at && a.cut.flip === b.cut.flip)
  );
}

/** The snapshot's size for a stage box of `width` × `height` CSS pixels at
 *  device pixel ratio `dpr` (at most 2): whole pixels, the longest side at
 *  most `SNAPSHOT_MAX_SIDE`, each side at least `SNAPSHOT_MIN_SIDE`, the
 *  box's aspect kept as nearly as whole pixels allow. */
export function snapshotSize(width: number, height: number, dpr = 1): [number, number] {
  const ratio = Math.min(2, Math.max(1, Number.isFinite(dpr) ? dpr : 1));
  let w = Math.max(1, width) * ratio;
  let h = Math.max(1, height) * ratio;
  const shrink = Math.min(1, SNAPSHOT_MAX_SIDE / Math.max(w, h));
  w *= shrink;
  h *= shrink;
  return [Math.max(SNAPSHOT_MIN_SIDE, Math.round(w)), Math.max(SNAPSHOT_MIN_SIDE, Math.round(h))];
}
