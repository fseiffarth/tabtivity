/**
 * The present window's laser pointer: the same dot and trail as the viewers'
 * `PresentationOverlay` (`laserPaint.ts`), over the whole window while it is on.
 *
 * It never takes the pointer — clicks still turn sheets, the way a clicker with
 * a laser on it still has its buttons. It follows the window's own pointer moves
 * and goes dark over the bar, where the reader is pressing buttons rather than
 * pointing at the sheet.
 *
 * Holding the left button and moving draws a laser line, which stays lit until
 * the button comes up and then fades out slowly. A press that moved further
 * than `DRAG_PX` was a line, not a click, so its click is swallowed before the
 * window turns the sheet; a plain click still turns it and draws nothing.
 *
 * Frames are drawn only while something changes: a moved pointer, a trail or
 * line still fading, a resize. A resting dot is painted once and left there, so
 * a laser left on through a long answer does not repaint a full-window canvas
 * sixty times a second on the machine that is also driving the projector.
 */

import { useEffect, useRef } from "react";
import { type LaserLine, type LaserPoint, liveLaserLines, paintLaserFrame } from "../laserPaint";

/** Presenter red: reads on white paper and on a black blank alike. */
const LASER_COLOR = "#ff3b3b";

/** How far (CSS px) a held press must travel before it is a line, not a click. */
export const DRAG_PX = 6;

export function PdfPresentLaser() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    let trail: LaserPoint[] = [];
    let head: { x: number; y: number } | null = null;
    let lines: LaserLine[] = [];
    /** The press in progress: where it went down, and its line once it is one. */
    let press: { x: number; y: number; line: LaserLine | null } | null = null;
    /** The press that just ended drew a line: eat the click it ends with. */
    let swallowClick = false;
    let raf = 0;

    const frame = () => {
      raf = 0;
      const now = performance.now();
      lines = liveLaserLines(lines, now);
      trail = paintLaserFrame(c, trail, head, LASER_COLOR, now, 1, lines);
      // The trail or a line is still fading: keep going. Otherwise the last
      // frame (the resting dot, a held line, or nothing) stays on the canvas
      // until the next change.
      if (trail.length > 0 || lines.some((l) => l.end != null)) paint();
    };
    const paint = () => {
      if (!raf) raf = requestAnimationFrame(frame);
    };

    const size = () => {
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.max(1, Math.round(window.innerWidth * dpr));
      c.height = Math.max(1, Math.round(window.innerHeight * dpr));
      // Sizing a canvas clears it.
      paint();
    };
    size();

    const overBar = (e: Event) => e.target instanceof Element && !!e.target.closest(".pdf-present-bar");

    const onDown = (e: PointerEvent) => {
      swallowClick = false;
      if (e.button !== 0 || overBar(e)) return;
      press = { x: e.clientX, y: e.clientY, line: null };
    };
    const onMove = (e: PointerEvent) => {
      if (overBar(e) && !press) {
        head = null;
      } else {
        head = { x: e.clientX, y: e.clientY };
        trail.push({ ...head, t: performance.now() });
        if (press && !press.line && Math.hypot(e.clientX - press.x, e.clientY - press.y) > DRAG_PX) {
          press.line = { pts: [{ x: press.x, y: press.y }], end: null };
          lines.push(press.line);
        }
        press?.line?.pts.push(head);
      }
      paint();
    };
    const onUp = () => {
      if (!press) return;
      if (press.line) {
        press.line.end = performance.now();
        swallowClick = true;
      }
      press = null;
      paint();
    };
    // Capture phase on the window: ahead of the root's own click, which turns
    // the sheet.
    const onClick = (e: MouseEvent) => {
      if (!swallowClick) return;
      swallowClick = false;
      e.stopPropagation();
      e.preventDefault();
    };
    const onLeave = () => {
      head = null;
      paint();
    };

    window.addEventListener("resize", size);
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("click", onClick, true);
    document.documentElement.addEventListener("pointerleave", onLeave);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", size);
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("click", onClick, true);
      document.documentElement.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  return <canvas ref={canvasRef} className="pdf-present-laser" aria-hidden="true" />;
}
