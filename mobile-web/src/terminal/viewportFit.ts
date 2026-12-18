/**
 * Where the full-bleed terminal screen sits while the on-screen keyboard comes
 * and goes.
 *
 * Both phone browsers shrink only the *visual* viewport for the keyboard: iOS
 * Safari always, Android Chrome by default (`interactive-widget=resizes-visual`,
 * pinned in `index.html` so the two agree). The layout viewport, and with it
 * `100dvh` and every `position:fixed` box, keeps its full height under the
 * keyboard. To seat the focused composer the browser then pans the visual
 * viewport down (`visualViewport.offsetTop`). A screen sized to
 * `visualViewport.height` but left at the layout viewport's top had its header
 * panned off the top and its composer under the keyboard. So the screen is
 * fixed to the visual viewport itself: its top at `offsetTop`, its height the
 * visual height, refitted on the viewport's `resize` *and* `scroll`.
 */
import type { CSSProperties } from "react";

/** The parts of `window.visualViewport` the fit reads. */
export type ViewportLike = Pick<VisualViewport, "height" | "offsetTop"> & { scale?: number };

export type ViewportFit = {
  /** CSS pixels from the layout viewport's top to the visible area's. */
  top: number;
  /** The visible height, CSS pixels. */
  height: number;
  /** The on-screen keyboard covers the bottom of the screen: the home
   * indicator's inset is under it, so the screen drops its bottom padding. */
  keyboard: boolean;
};

/** How much shorter than the layout viewport the visible area must be to count
 * as a keyboard. A collapsing browser toolbar takes well under this; the
 * smallest phone keyboard (a landscape one) takes more. */
export const KEYBOARD_MIN_PX = 150;

/** The fit for a visual viewport over a layout viewport `layoutHeight` tall.
 * `null` while pinch-zoomed (the visible area is then a magnified part of the
 * page, not room to lay the screen out in) or when there is nothing to read:
 * the caller keeps the fit it had. */
export function fitToViewport(viewport: ViewportLike, layoutHeight: number): ViewportFit | null {
  if (!(viewport.height > 0)) return null;
  if ((viewport.scale ?? 1) > 1.01) return null;
  // iOS's rubber band can report a negative offset for a frame; the screen
  // never leaves the top for it.
  const top = Math.max(0, viewport.offsetTop || 0);
  return {
    top,
    height: viewport.height,
    keyboard: layoutHeight - viewport.height >= KEYBOARD_MIN_PX,
  };
}

/** Whether two fits lay the screen out alike (sub-pixel drift is not a move). */
export function sameFit(a: ViewportFit | undefined, b: ViewportFit): boolean {
  return !!a && a.keyboard === b.keyboard
    && Math.abs(a.top - b.top) < 0.5 && Math.abs(a.height - b.height) < 0.5;
}

/** The layout viewport's height: what the visual one is measured against.
 * `innerHeight` can follow the visual viewport in some WebKit builds, while the
 * root's client height is the initial containing block, which a keyboard never
 * shrinks; the larger of the two is the layout height either way. */
export function layoutViewportHeight(): number {
  return Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0);
}

/** The inline style that pins the screen to `fit`. `--terminal-fit-h` lets the
 * composer cap its growth by the visible height rather than by `vh`, which
 * still measures the layout viewport under an open keyboard. */
export function fitStyle(fit: ViewportFit | undefined): CSSProperties | undefined {
  if (!fit) return undefined;
  return { top: fit.top, height: fit.height, ["--terminal-fit-h" as string]: `${fit.height}px` } as CSSProperties;
}
