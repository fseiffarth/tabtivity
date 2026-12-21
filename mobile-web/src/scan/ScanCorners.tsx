import { useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useT, type TranslationKey } from "../../../src/lib/i18n";
import type { Point, Quad } from "./types";

const CORNER_KEYS: readonly TranslationKey[] = ["mobile.scan.corner.tl", "mobile.scan.corner.tr", "mobile.scan.corner.br", "mobile.scan.corner.bl"];
/** How far one arrow press moves a focused corner, in screen px (Shift: ten times). */
const NUDGE = 2;
/** Kept free around the photo, so a corner handle on the photo's very edge
 * (Whole photo) is still whole inside the stage. */
const MARGIN = 24;
/** The loupe's diameter and magnification. */
const LOUPE = 112;
const ZOOM = 2.5;

/** A drag in progress: which handle (0–3 a corner, 4–7 the edge after that
 * corner), where the pointer started, and the points as they stood then. */
interface Drag { handle: number; pointer: number; startX: number; startY: number; quad: Quad }

const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));

/** The largest box of the photo's shape that fits the stage. */
function fitted(stage: { width: number; height: number }, width: number, height: number) {
  if (stage.width <= 0 || stage.height <= 0) return null;
  const scale = Math.min(stage.width / width, stage.height / height);
  return { width: width * scale, height: height * scale, scale };
}

/**
 * The corner step's photo: fitted to the stage, the page's outline drawn over
 * it, and a handle on each corner and each edge to drag it into place. The
 * points are in the photo's own pixels (`width` × `height`), whatever size it
 * is drawn at. A corner handle takes the focus and moves with the arrow keys;
 * while one is dragged, a loupe in the stage's far top corner shows what is
 * under the finger.
 */
export function ScanCorners({ preview, width, height, quad, usable, disabled, onChange }: {
  preview: string;
  width: number;
  height: number;
  quad: Quad;
  usable: boolean;
  disabled: boolean;
  onChange: (quad: Quad) => void;
}) {
  const t = useT();
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [dragging, setDragging] = useState<number | null>(null);

  useLayoutEffect(() => {
    const node = stage.current;
    if (!node) return;
    const measure = () => setStageSize({ width: node.clientWidth, height: node.clientHeight });
    measure();
    if (typeof ResizeObserver !== "function") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const shown = fitted({ width: stageSize.width - 2 * MARGIN, height: stageSize.height - 2 * MARGIN }, width, height);
  /** Photo pixels per screen pixel. */
  const perPx = shown ? 1 / shown.scale : 1;

  const moved = (from: Quad, handle: number, dx: number, dy: number): Quad => {
    const next = from.map((point) => ({ ...point })) as Quad;
    const shift = (index: number) => {
      next[index] = { x: clamp(from[index].x + dx, width), y: clamp(from[index].y + dy, height) };
    };
    if (handle < 4) shift(handle);
    else {
      shift(handle - 4);
      shift((handle - 3) % 4);
    }
    return next;
  };

  const down = (handle: number) => (event: ReactPointerEvent<HTMLElement>) => {
    if (disabled) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = { handle, pointer: event.pointerId, startX: event.clientX, startY: event.clientY, quad };
    setDragging(handle);
  };
  const move = (event: ReactPointerEvent<HTMLElement>) => {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    // The handle keeps its offset from the finger: it never jumps under it.
    onChange(moved(current.quad, current.handle, (event.clientX - current.startX) * perPx, (event.clientY - current.startY) * perPx));
  };
  const up = (event: ReactPointerEvent<HTMLElement>) => {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    setDragging(null);
  };
  const nudge = (handle: number) => (event: ReactKeyboardEvent<HTMLElement>) => {
    const step = (event.shiftKey ? NUDGE * 10 : NUDGE) * perPx;
    const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (!delta || disabled) return;
    event.preventDefault();
    onChange(moved(quad, handle, delta[0], delta[1]));
  };

  const at = (point: Point) => ({ left: `${(point.x / width) * 100}%`, top: `${(point.y / height) * 100}%` });
  const middle = (index: number): Point => {
    const a = quad[index];
    const b = quad[(index + 1) % 4];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  const outline = quad.map((point) => `${point.x},${point.y}`).join(" ");
  const handlers = { onPointerMove: move, onPointerUp: up, onPointerCancel: up, onLostPointerCapture: up };

  // The loupe: the corner being dragged (an edge's first corner), drawn
  // ZOOM times larger, in the stage's top corner away from it.
  const focus = dragging === null ? null : dragging < 4 ? quad[dragging] : middle(dragging - 4);
  const loupe = focus && shown && <div className={`scan-loupe ${focus.x < width / 2 ? "scan-loupe-right" : "scan-loupe-left"}`} aria-hidden="true"
    style={{
      width: LOUPE,
      height: LOUPE,
      backgroundImage: `url("${preview}")`,
      backgroundSize: `${shown.width * ZOOM}px ${shown.height * ZOOM}px`,
      backgroundPosition: `${LOUPE / 2 - (focus.x / width) * shown.width * ZOOM}px ${LOUPE / 2 - (focus.y / height) * shown.height * ZOOM}px`,
    }}><span /></div>;

  return <div ref={stage} className="scan-stage">
    <div className="scan-photo" style={shown ? { width: shown.width, height: shown.height } : undefined}>
      <img src={preview} alt="" draggable={false} />
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
        <path className="scan-shade" fillRule="evenodd" d={`M0 0H${width}V${height}H0Z M${outline.split(" ").join(" L")}Z`} />
        <polygon className={usable ? "scan-outline" : "scan-outline scan-outline-bad"} points={outline} vectorEffect="non-scaling-stroke" />
      </svg>
      {[0, 1, 2, 3].map((index) => <span key={`edge-${index}`} className="scan-edge" style={at(middle(index))} aria-hidden="true"
        onPointerDown={down(4 + index)} {...handlers}><i /></span>)}
      {quad.map((point, index) => <button key={CORNER_KEYS[index]} type="button" className={dragging === index ? "scan-corner dragging" : "scan-corner"} style={at(point)}
        aria-label={t(CORNER_KEYS[index])} title={t("mobile.scan.cornerKeys")} disabled={disabled}
        onPointerDown={down(index)} onKeyDown={nudge(index)} {...handlers}><i /></button>)}
    </div>
    {loupe}
  </div>;
}
