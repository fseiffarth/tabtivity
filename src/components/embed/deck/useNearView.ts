/**
 * "Has this element come near the visible part of its scroller yet?" — the
 * deck's thumbnails (editor rail, presenter grid) paint only once it has, so a
 * 200-slide deck does not rasterise 200 pages the moment it opens. Sticky: once
 * near, a thumbnail keeps its pixels, so scrolling back costs nothing.
 *
 * The observer's root is the nearest ancestor matching `rootSelector`, not the
 * viewport: `rootMargin` only widens the root, and with the viewport as root an
 * item just below the scroller's edge is clipped by the scroller and would stay
 * blank until it was already on screen.
 */

import { type RefObject, useEffect, useState } from "react";

/** How far outside the scroller a thumbnail starts painting (px). */
const NEAR_MARGIN = "400px";

export function useNearView(ref: RefObject<Element | null>, rootSelector: string): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setNear(true); // no observer (tests/jsdom): just render
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setNear(true);
      },
      { root: el.closest(rootSelector), rootMargin: NEAR_MARGIN },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [near, ref, rootSelector]);
  return near;
}
