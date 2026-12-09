/**
 * Keeping a field in sight above the phone's on-screen keyboard. The keyboard
 * shrinks the visual viewport (`window.visualViewport`), not always the layout
 * one, so a note typed low on a page — or a sheet fixed to the bottom — ends
 * up behind it. Both are lifted by what the viewport lost.
 */
import { useEffect, useState } from "react";

/** How much of the window's bottom the keyboard covers now, CSS pixels. */
export function keyboardInset(): number {
  const viewport = typeof window === "undefined" ? undefined : window.visualViewport;
  if (!viewport) return 0;
  return Math.max(0, Math.round(window.innerHeight - (viewport.height + viewport.offsetTop)));
}

/** The keyboard's height while `active`, following the visual viewport. */
export function useKeyboardInset(active: boolean): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    if (!active) { setInset(0); return; }
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => setInset(keyboardInset());
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, [active]);
  return inset;
}

/** Scrolls `scroller` so `element`'s box lies inside the visual viewport —
 * above the keyboard, below the browser's bar — as far as it fits. */
export function liftIntoView(element: Element, scroller: HTMLElement | null): void {
  const viewport = window.visualViewport;
  if (!scroller || !viewport) return;
  const rect = element.getBoundingClientRect();
  const top = viewport.offsetTop + 8;
  const bottom = viewport.offsetTop + viewport.height - 8;
  if (rect.height > bottom - top) {
    // Taller than the room: the top stays, where the typing is.
    if (rect.top < top || rect.top > bottom) scroller.scrollTop += rect.top - top;
    return;
  }
  if (rect.bottom > bottom) scroller.scrollTop += rect.bottom - bottom;
  else if (rect.top < top) scroller.scrollTop -= top - rect.top;
}
