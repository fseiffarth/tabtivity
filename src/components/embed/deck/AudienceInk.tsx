/**
 * The speaker's laser and marker, on the projector.
 *
 * The audience window renders what the presenter window tells it; ink is no
 * different. `PresentationOverlay` (with `mirrorTo`) sends laser samples and
 * marker strokes as fractions of the SLIDE (`deck/present.ts`, `deck/ink.ts`);
 * this layer maps them onto its own slide box (`[data-ink-frame]`, found beside
 * it in the host) and paints them with the speaker's own painters, so the dot
 * lands on the same word of the slide on both screens whatever their shapes.
 *
 * Mounted by the audience window inside its `.presentation-host
 * .deck-presenter-stage`, after the slide (and before a blank layer, so blanking
 * the screen hides the ink too). It never takes the pointer. With no slide on
 * screen (an interstitial) it paints nothing. Its rAF loop runs only while a
 * laser dot, trail or fading laser line is live — the speaker's pointer is the
 * work in progress.
 *
 * The speaker's Focus and Zoom boxes come the same way (`view` messages): the
 * blur is drawn here (`FocusBlur`), the zoom handed to the host for its slide
 * layer (`onZoom`), fitted to this window's own stage.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../../../hooks/useTauriListener";
import { FocusBlur } from "./FocusBlur";
import {
  type InkBox,
  type InkPoint,
  type PresentInk,
  PRESENT_INK_READY,
  presentInkEvent,
} from "../../../lib/viewers/deck/present";
import {
  EMPTY_PICTURE,
  type InkPicture,
  type ReceivedLaserLine,
  type Rect,
  applyInk,
  applyLaserLine,
  findInkFrame,
  frameRectIn,
  fromFrame,
  laserScale,
  viewRect,
  viewTransform,
  widthPx,
  zoomView,
} from "../../../lib/viewers/deck/ink";
import { LASER_LIFETIME, liveLaserLines, paintLaserFrame, paintStrokes } from "../laserPaint";

/** A received laser sample: slide fractions + arrival time. */
interface TrailPoint {
  p: InkPoint;
  t: number;
}

/** Spacing given to samples that arrived together, so a batch still fades in order. */
const SAMPLE_SPACING_MS = 4;

export function AudienceInk({
  label,
  onZoom,
}: {
  label: string;
  /** The CSS transform (origin top-left) for the host's slide layer while the
   *  speaker has a Zoom box set, null without one. */
  onZoom?: (transform: string | null) => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inkRef = useRef<HTMLCanvasElement | null>(null);
  const laserRef = useRef<HTMLCanvasElement | null>(null);

  const picture = useRef<InkPicture>(EMPTY_PICTURE);
  const trail = useRef<TrailPoint[]>([]);
  const head = useRef<InkPoint | null>(null);
  const lines = useRef<ReceivedLaserLine[]>([]);
  const laserColor = useRef("#ff3b3b");
  const rafRef = useRef<number | null>(null);
  const [focusBox, setFocusBox] = useState<InkBox | null>(null);
  const zoomRef = useRef<InkBox | null>(null);
  const focusRef = useRef<InkBox | null>(null);
  const onZoomRef = useRef(onZoom);
  onZoomRef.current = onZoom;
  // Bumped when the slide's box moves while a box is set, to re-lay the blur.
  const [, setLayoutTick] = useState(0);

  /** The slide's laid-out box in the host (unzoomed) and the zoom on it. */
  const slideLayout = useCallback(() => {
    const host = rootRef.current?.parentElement;
    const frame = findInkFrame(host);
    if (!host || !frame) return null;
    const base = frameRectIn(frame, host);
    const z = zoomRef.current;
    return { base, view: z ? zoomView(z, base, host.clientWidth, host.clientHeight) : null };
  }, []);

  /** The slide's box as shown in this layer's CSS px (zoom applied), or null
   *  (no slide on screen). */
  const slideRect = useCallback((): Rect | null => {
    const l = slideLayout();
    return l ? viewRect(l.base, l.view) : null;
  }, [slideLayout]);

  /** Hand the host the zoom for its slide layer, and re-lay the blur. */
  const syncView = useCallback(() => {
    const l = slideLayout();
    onZoomRef.current?.(l ? viewTransform(l.view) : null);
    if (zoomRef.current || focusRef.current) setLayoutTick((n) => n + 1);
  }, [slideLayout]);

  const sizeCanvases = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const dpr = window.devicePixelRatio || 1;
    const pw = Math.max(1, Math.round(root.clientWidth * dpr));
    const ph = Math.max(1, Math.round(root.clientHeight * dpr));
    for (const c of [inkRef.current, laserRef.current]) {
      if (c && (c.width !== pw || c.height !== ph)) {
        c.width = pw;
        c.height = ph;
      }
    }
  }, []);

  const drawInk = useCallback(() => {
    const c = inkRef.current;
    if (!c) return;
    const r = slideRect();
    const { strokes, draft } = picture.current;
    if (!r) {
      paintStrokes(c, [], { left: 0, top: 0, width: 0, height: 0 });
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    const all = draft ? [...strokes, draft.stroke] : strokes;
    paintStrokes(
      c,
      all.map((s) => ({ color: s.color, alpha: s.a, lineWidth: widthPx(s.w, r.width) * dpr, pts: s.pts })),
      { left: r.left * dpr, top: r.top * dpr, width: r.width * dpr, height: r.height * dpr },
      true,
    );
  }, [slideRect]);

  const stopLaser = useCallback(() => {
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    const c = laserRef.current;
    c?.getContext("2d")?.clearRect(0, 0, c.width, c.height);
  }, []);

  const tick = useCallback(() => {
    rafRef.current = null;
    const c = laserRef.current;
    const now = performance.now();
    trail.current = trail.current.filter((s) => now - s.t < LASER_LIFETIME);
    lines.current = liveLaserLines(lines.current, now);
    const r = slideRect();
    if (!c || !r || (!head.current && trail.current.length === 0 && lines.current.length === 0)) {
      stopLaser();
      return;
    }
    const pts = trail.current.map((s) => ({ ...fromFrame(s.p, r), t: s.t }));
    paintLaserFrame(
      c,
      pts,
      head.current ? fromFrame(head.current, r) : null,
      laserColor.current,
      now,
      laserScale(r.height),
      lines.current.map((l) => ({ pts: l.pts.map((p) => fromFrame(p, r)), end: l.end })),
    );
    // A resting dot with no trail and no line fading is a still picture: stop
    // until the next sample. A line still being drawn (no end yet) is still too.
    if (trail.current.length > 0 || lines.current.some((l) => l.end != null)) {
      rafRef.current = requestAnimationFrame(tick);
    }
  }, [slideRect, stopLaser]);

  const wakeLaser = useCallback(() => {
    if (rafRef.current == null) rafRef.current = requestAnimationFrame(tick);
  }, [tick]);

  const onInk = useCallback(
    (msg: PresentInk) => {
      if (msg.kind === "laser") {
        const now = performance.now();
        const n = msg.pts.length;
        msg.pts.forEach((p, i) => trail.current.push({ p, t: now - (n - 1 - i) * SAMPLE_SPACING_MS }));
        head.current = msg.head;
        laserColor.current = msg.color;
        wakeLaser();
        return;
      }
      if (msg.kind === "laserLine" || msg.kind === "laserClear") {
        lines.current = applyLaserLine(lines.current, msg, performance.now());
        wakeLaser();
        return;
      }
      if (msg.kind === "view" || msg.kind === "off") {
        const focus = msg.kind === "view" ? msg.focus : null;
        zoomRef.current = msg.kind === "view" ? msg.zoom : null;
        focusRef.current = focus;
        setFocusBox(focus);
        syncView();
        if (msg.kind === "view") {
          drawInk();
          if (head.current || lines.current.length) wakeLaser();
          return;
        }
      }
      if (msg.kind === "off") {
        trail.current = [];
        head.current = null;
        lines.current = [];
        stopLaser();
      }
      picture.current = applyInk(picture.current, msg);
      drawInk();
    },
    [drawInk, stopLaser, wakeLaser, syncView],
  );
  const onInkRef = useRef(onInk);
  onInkRef.current = onInk;

  // Listen first, then ask for what is already drawn: a window opened mid-talk
  // shows the strokes on the current slide straight away.
  useEffect(() => {
    picture.current = EMPTY_PICTURE;
    return subscribeTauri(async () => {
      const unlisten = await listen<PresentInk>(presentInkEvent(label), (e) => onInkRef.current(e.payload));
      try {
        void emit(PRESENT_INK_READY, { label }).catch(() => {});
      } catch {
        // No Tauri runtime: nobody to ask.
      }
      return unlisten;
    });
  }, [label]);

  // Size to the stage and repaint when it — or the slide box inside it — moves.
  useLayoutEffect(() => {
    const redraw = () => {
      sizeCanvases();
      syncView();
      drawInk();
      if (head.current || lines.current.length) wakeLaser();
    };
    redraw();
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(redraw);
    ro.observe(root);
    return () => ro.disconnect();
  }, [sizeCanvases, drawInk, wakeLaser, syncView]);

  // The slide box is replaced on every slide change and fits itself after the
  // stage resizes; follow it. No deps on purpose — the host re-renders this on
  // every stop, and one querySelector is the cheap way to notice a new box.
  const observedFrame = useRef<HTMLElement | null>(null);
  const frameRo = useRef<ResizeObserver | null>(null);
  useEffect(() => {
    const frame = findInkFrame(rootRef.current?.parentElement);
    if (frame === observedFrame.current) return;
    observedFrame.current = frame;
    frameRo.current?.disconnect();
    frameRo.current = null;
    if (frame && typeof ResizeObserver !== "undefined") {
      frameRo.current = new ResizeObserver(() => {
        syncView();
        drawInk();
        if (head.current || lines.current.length) wakeLaser();
      });
      frameRo.current.observe(frame);
    }
    syncView();
    drawInk();
    // Onto a slide or off it: repaint (or clear) the resting dot.
    if (head.current || lines.current.length) wakeLaser();
    else if (!frame) stopLaser();
  });
  useEffect(
    () => () => {
      frameRo.current?.disconnect();
      frameRo.current = null;
      observedFrame.current = null;
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    },
    [],
  );

  const shownSlide = focusBox ? slideRect() : null;

  return (
    <div
      ref={rootRef}
      className="audience-ink"
      aria-hidden="true"
      style={{ position: "absolute", inset: 0, pointerEvents: "none", overflow: "hidden" }}
    >
      {focusBox && shownSlide && <FocusBlur slide={shownSlide} box={focusBox} />}
      <canvas ref={inkRef} className="presentation-canvas" />
      <canvas ref={laserRef} className="presentation-canvas" />
    </div>
  );
}
