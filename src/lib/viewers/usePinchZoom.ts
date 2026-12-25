/**
 * Trackpad pinch as WebKit reports it on macOS: the non-standard
 * `gesturestart` / `gesturechange` / `gestureend` events with a cumulative
 * `scale`. Engines without them never fire, so this is inert there.
 */
import { useCallback, useRef } from "react";

export interface PinchPoint {
  clientX: number;
  clientY: number;
}
/** `factor` is relative to the previous event, not to the gesture's start. */
export type PinchHandler = (factor: number, at: PinchPoint) => void;

type GestureLike = Event & { scale?: number; clientX?: number; clientY?: number };

/** Bind pinch zoom on `el`; returns the unbind. */
export function attachPinchZoom(el: HTMLElement, onZoom: PinchHandler): () => void {
  let last: number | null = null;

  // The same pinch may also arrive as Ctrl+wheel: swallow it while the gesture
  // is running. On the window in capture, so it beats every wheel handler.
  const swallow = (e: WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const end = () => {
    last = null;
    window.removeEventListener("wheel", swallow, true);
    window.removeEventListener("blur", end);
  };
  const scaleOf = (e: GestureLike) => (e.scale != null && e.scale > 0 ? e.scale : null);
  const pointOf = (e: GestureLike): PinchPoint => {
    if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
      return { clientX: e.clientX!, clientY: e.clientY! };
    }
    const r = el.getBoundingClientRect();
    return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  };

  const onStart = (e: GestureLike) => {
    e.preventDefault(); // or the webview zooms the whole page
    last = scaleOf(e) ?? 1;
    window.addEventListener("wheel", swallow, { capture: true, passive: false });
    window.addEventListener("blur", end); // a lost `gestureend`
  };
  const onChange = (e: GestureLike) => {
    e.preventDefault();
    const scale = scaleOf(e);
    if (last == null || scale == null) return;
    const factor = scale / last;
    last = scale;
    if (factor !== 1) onZoom(factor, pointOf(e));
  };
  const onEnd = (e: Event) => {
    e.preventDefault();
    end();
  };

  el.addEventListener("gesturestart", onStart, { passive: false });
  el.addEventListener("gesturechange", onChange, { passive: false });
  el.addEventListener("gestureend", onEnd, { passive: false });
  return () => {
    end();
    el.removeEventListener("gesturestart", onStart);
    el.removeEventListener("gesturechange", onChange);
    el.removeEventListener("gestureend", onEnd);
  };
}

/** {@link attachPinchZoom} as a callback ref, for a viewport that mounts late. */
export function usePinchZoom(onZoom: PinchHandler) {
  const cb = useRef(onZoom);
  cb.current = onZoom;
  const detach = useRef<(() => void) | null>(null);
  return useCallback((el: HTMLElement | null) => {
    detach.current?.();
    detach.current = el ? attachPinchZoom(el, (factor, at) => cb.current(factor, at)) : null;
  }, []);
}
