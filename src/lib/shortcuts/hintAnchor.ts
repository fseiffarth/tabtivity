/**
 * DOM helpers for the contextual hints: which element a hint's selector means
 * right now, whether the user can see it, and where its bubble goes. Kept apart
 * from `HintHost` (timing) and `HintBubble` (painting) so the geometry is pure
 * and unit-testable.
 */

/** Room the bubble needs when it is placed above or below its target. */
export const BUBBLE_W = 280;
const BUBBLE_H = 170;
const EDGE = 8;

/** First element matching `selector` that has a box on screen, or null. The
 *  first match alone is not enough: a selector like `.tab-bar` hits every
 *  subwindow, and hidden panes (`display:none`) keep their DOM. With `within`,
 *  only matches inside that element count. */
export function firstVisibleAnchor(
  selector: string,
  doc: Document = document,
  within: Element | null = null,
): Element | null {
  let nodes: NodeListOf<Element>;
  try {
    nodes = doc.querySelectorAll(selector);
  } catch {
    return null;
  }
  const win = doc.defaultView;
  const vw = win?.innerWidth ?? 0;
  const vh = win?.innerHeight ?? 0;
  for (const el of Array.from(nodes)) {
    if (within && !within.contains(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw) continue;
    return el;
  }
  return null;
}

/** The console window (`RootOverlay`: Root, Mail, Calendar, To-do, Agents,
 *  Models) is a `.modal-backdrop` too, but it is a workspace, not a passing
 *  dialog: hints may point inside it. */
const CONSOLE_BACKDROP = "root-console-backdrop";

/** Where a hint may point right now. `blocked`: a dialog covers everything.
 *  `within`: only the console window is open, so only targets inside it are
 *  in reach (and the bubble is raised above it). A backdrop kept in the DOM but
 *  hidden (the console while an unsent mail waits) covers nothing. */
export function hintLayer(doc: Document = document): { blocked: boolean; within: Element | null } {
  const win = doc.defaultView;
  const open = Array.from(doc.querySelectorAll(".modal-backdrop")).filter(
    (el) => win?.getComputedStyle(el).display !== "none",
  );
  if (open.length === 0) return { blocked: false, within: null };
  if (open.length === 1 && open[0].classList.contains(CONSOLE_BACKDROP)) {
    return { blocked: false, within: open[0] };
  }
  return { blocked: true, within: null };
}

/** A dialog is open: the hint layer sits below `.modal-backdrop`, so a bubble
 *  would be painted behind it. The console window alone does not count. */
export function modalOpen(doc: Document = document): boolean {
  return hintLayer(doc).blocked;
}

/** The element a hint's bubble points at: the first visible match in the layer
 *  the user can reach, or null. */
export function hintTarget(selector: string, doc: Document = document): Element | null {
  const layer = hintLayer(doc);
  return layer.blocked ? null : firstVisibleAnchor(selector, doc, layer.within);
}

/** True while the user can actually see the hint's target and nothing covers it
 *  with a dialog. */
export function anchorOnScreen(selector: string, doc: Document = document): boolean {
  return hintTarget(selector, doc) !== null;
}

export interface BubblePlacement {
  left: number;
  top: number;
  /** Shift the bubble up by its own height (it sits above the target). */
  above: boolean;
}

/** Where the bubble goes for a target `rect`. Prefers `placement`, flips to the
 *  other side when that one would leave the window, and for a target that fills
 *  the window (a pane, a rail) tucks the bubble inside its top edge. */
export function placeBubble(
  rect: Pick<DOMRect, "left" | "top" | "bottom">,
  placement: "top" | "bottom",
  vw: number,
  vh: number,
): BubblePlacement {
  const left = Math.max(EDGE, Math.min(rect.left, vw - BUBBLE_W - EDGE));
  const fitsBelow = rect.bottom + EDGE + BUBBLE_H <= vh;
  const fitsAbove = rect.top - EDGE - BUBBLE_H >= 0;
  const above: BubblePlacement = { left, top: rect.top - EDGE, above: true };
  const below: BubblePlacement = { left, top: rect.bottom + EDGE, above: false };
  const order = placement === "top" ? [[fitsAbove, above], [fitsBelow, below]] as const
    : [[fitsBelow, below], [fitsAbove, above]] as const;
  for (const [fits, spot] of order) if (fits) return spot;
  // Neither side has room: sit just inside the target's top edge.
  return { left, top: Math.max(EDGE, Math.min(rect.top + EDGE, vh - BUBBLE_H - EDGE)), above: false };
}
