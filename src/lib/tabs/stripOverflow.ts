import { useCallback, useEffect, useState, type RefObject } from "react";
import { observeStripResize } from "../observeStripResize";

/**
 * What a scrolled tab strip hides past each edge: whether it can scroll that
 * way, how many tabs are wholly out of view there, and whether one of those is
 * waiting on a decision (`.tab.needs-decision`). The chevrons show the count
 * and turn amber on a waiting one (`StripChevron`); the strip fades the edge it
 * can scroll toward (`.tab-strip.fade-left` / `.fade-right`).
 */
export interface StripOverflow {
  canLeft: boolean;
  canRight: boolean;
  left: number;
  right: number;
  leftWaiting: boolean;
  rightWaiting: boolean;
}

export const NO_STRIP_OVERFLOW: StripOverflow = {
  canLeft: false,
  canRight: false,
  left: 0,
  right: 0,
  leftWaiting: false,
  rightWaiting: false,
};

/** One tab's horizontal extent, in the same coordinates as the viewport. */
export interface StripItemBox {
  left: number;
  right: number;
  waiting: boolean;
}

/** Counts the items wholly past each edge of the visible span `[viewLeft,
 *  viewRight]`. A tab still partly in view (under the fade) is on screen, so it
 *  is not counted; a 1 px slack absorbs sub-pixel layout. */
export function hiddenPastEdges(
  viewLeft: number,
  viewRight: number,
  items: readonly StripItemBox[],
): Pick<StripOverflow, "left" | "right" | "leftWaiting" | "rightWaiting"> {
  let left = 0;
  let right = 0;
  let leftWaiting = false;
  let rightWaiting = false;
  for (const item of items) {
    if (item.right <= viewLeft + 1) {
      left += 1;
      leftWaiting ||= item.waiting;
    } else if (item.left >= viewRight - 1) {
      right += 1;
      rightWaiting ||= item.waiting;
    }
  }
  return { left, right, leftWaiting, rightWaiting };
}

function sameOverflow(a: StripOverflow, b: StripOverflow): boolean {
  return (
    a.canLeft === b.canLeft &&
    a.canRight === b.canRight &&
    a.left === b.left &&
    a.right === b.right &&
    a.leftWaiting === b.leftWaiting &&
    a.rightWaiting === b.rightWaiting
  );
}

/** Reads a `.tab-strip`'s overflow, and marks each tab label that its width cap
 *  cuts (`data-clipped`: the label fades out instead of ending in "…"; CSS
 *  cannot tell a cut label from one that just fits). */
export function readStripOverflow(el: HTMLElement): StripOverflow {
  const canLeft = el.scrollLeft > 1;
  const canRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
  const items: StripItemBox[] = [];
  const view = el.getBoundingClientRect();
  for (const child of Array.from(el.children)) {
    if (!(child instanceof HTMLElement) || !child.classList.contains("tab")) continue;
    const label = child.querySelector<HTMLElement>(":scope > .tab-label");
    label?.toggleAttribute("data-clipped", label.scrollWidth > label.clientWidth + 1);
    if (!canLeft && !canRight) continue;
    const r = child.getBoundingClientRect();
    items.push({ left: r.left, right: r.right, waiting: child.classList.contains("needs-decision") });
  }
  return { canLeft, canRight, ...hiddenPastEdges(view.left, view.right, items) };
}

/**
 * Keeps a strip's {@link StripOverflow} current: on scroll, on the strip or any
 * tab resizing (`observeStripResize`), and when a tab's state class changes (a
 * hidden tab starting to ask turns its chevron amber without any resize).
 * Returns the reading and an `update` for callers that know the tab set changed.
 */
export function useStripOverflow(stripRef: RefObject<HTMLElement | null>): [StripOverflow, () => void] {
  const [overflow, setOverflow] = useState<StripOverflow>(NO_STRIP_OVERFLOW);
  const update = useCallback(() => {
    const el = stripRef.current;
    const next = el ? readStripOverflow(el) : NO_STRIP_OVERFLOW;
    setOverflow((prev) => (sameOverflow(prev, next) ? prev : next));
  }, [stripRef]);

  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    update();
    el.addEventListener("scroll", update, { passive: true });
    // Children too: a tab growing inside a capped strip changes no strip box.
    const stopResize = observeStripResize(el, update);
    // A tab's own class (its state) only; a frame coalesces a burst of them.
    let frame: number | null = null;
    const classes =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver((records) => {
            if (frame !== null || !records.some((r) => r.target.parentElement === el)) return;
            frame = requestAnimationFrame(() => {
              frame = null;
              update();
            });
          });
    classes?.observe(el, { attributes: true, attributeFilter: ["class"], subtree: true });
    return () => {
      el.removeEventListener("scroll", update);
      stopResize();
      classes?.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [stripRef, update]);

  return [overflow, update];
}
