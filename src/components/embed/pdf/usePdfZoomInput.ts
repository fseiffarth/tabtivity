import { useEffect, type RefObject } from "react";
import { wheelZoomFactor } from "../../../lib/viewers/wheelZoom";
import { attachPinchZoom } from "../../../lib/viewers/usePinchZoom";
import { PDF_ZOOM_STEP } from "./zoomAnchor";

/** Ctrl/⌘+wheel and trackpad pinch on the page scroller (a plain wheel keeps
 *  native scrolling). The wheel is bound non-passively so `preventDefault()`
 *  cancels the scroll — a React `onWheel` is passive, so Ctrl+wheel would
 *  otherwise scroll the page to its limit before the zoom took hold. */
export function usePdfZoomInput(
  scrollRef: RefObject<HTMLElement | null>,
  zoomBy: (factor: number, clientX: number, clientY: number) => void,
) {
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const factor = wheelZoomFactor(e, PDF_ZOOM_STEP);
      if (factor !== 1) zoomBy(factor, e.clientX, e.clientY);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    const unpinch = attachPinchZoom(el, (factor, at) => zoomBy(factor, at.clientX, at.clientY));
    return () => {
      el.removeEventListener("wheel", onWheel);
      unpinch();
    };
  }, [scrollRef, zoomBy]);
}
