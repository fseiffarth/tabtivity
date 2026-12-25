/** Wheel travel that counts as one full zoom step: under a mouse notch on
 *  WebKitGTK (viewHeight^⅔ px) and WebView2 (100 px), so a notch still steps,
 *  while a trackpad's stream of small deltas adds up in proportion. */
export const WHEEL_ZOOM_STEP_PX = 80;
/** The same for Ctrl+wheel: a pinch arrives that way with deltas of a few
 *  pixels, where `1.2^(px/18)` is the usual `e^(px/100)` of a pinch. */
export const PINCH_WHEEL_STEP_PX = 18;

const LINE_PX = 40;
const PAGE_PX = 800;

/** Zoom factor for one wheel event: proportional to its travel, at most one
 *  `step`, and 1 for a sideways scroll (`deltaY` 0). */
export function wheelZoomFactor(
  e: { deltaY: number; deltaMode?: number; ctrlKey?: boolean },
  step: number,
): number {
  const px = e.deltaY * (e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? PAGE_PX : 1);
  if (!Number.isFinite(px) || px === 0) return 1;
  const full = e.ctrlKey ? PINCH_WHEEL_STEP_PX : WHEEL_ZOOM_STEP_PX;
  return step ** -Math.max(-1, Math.min(1, px / full));
}
