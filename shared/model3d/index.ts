// The 3D model viewer core, shared by the desktop and the phone. Plain
// TypeScript: no React, no app imports, no display text (errors are codes the
// hosts translate). Startup code that only needs file names imports
// `./formats` instead, so `three` stays out of the entry chunks.

export { MODEL_EXTENSIONS, formatLength, modelFormatOf, type ModelFormat } from "./formats";
export { ModelError, type ModelErrorCode } from "./errors";
export type { Axis, MeasureEvent, ModelStats, RenderMode, StageColors } from "./types";
export type { CutState } from "./cut";
export { cutPlane, cutPosition } from "./cut";
export { Measurement, PICK_SLOP_PX, TAP_MAX_MS, distanceBetween, isPick } from "./measure";
export type { MeasureReading, Vec3 } from "./measure";
export { BlobGate, BlobTextureLoader, countGeometry } from "./scene";
export type { ParsedModel } from "./scene";
export { parseModel } from "./parse";
export type { ParseOptions } from "./parse";
export { isAsciiModel, modelByteCap, modelTriangleCap, type ModelHost } from "./limits";
export {
  ModelStage,
  createWebGLRenderer,
  type RendererFactory,
  type StageOptions,
  type StageRenderer,
} from "./stage";
export {
  SNAPSHOT_MAX_SIDE,
  SNAPSHOT_MIN_SIDE,
  VIEW_MAX_COORD,
  parseModelView,
  sameModelView,
  snapshotSize,
  type ModelViewState,
} from "./view";
