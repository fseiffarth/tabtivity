/**
 * One page's markup layer in the desktop PDF viewer (`usePdfMarkup`): a canvas
 * over the page that draws the layer's vectors at the viewer's zoom and turns
 * pointer gestures into marks in the page's own units — its points after
 * `/Rotate`, the units the phone draws in and the backend bakes from.
 *
 * Mounted inside `PdfPageCanvas` like the blackout and copy surfaces, above
 * every other page layer while markup is on, so links, highlights, remarks and
 * the text layer take no pointer meanwhile. Mouse draws with the chosen tool;
 * a pen adds its pressure, and its eraser end erases; touch draws too. Redrawn from the vectors on every
 * zoom, so a mark stays sharp at any scale.
 *
 * Beside the pen, box, note and eraser: the text marks (a drag over the
 * page's words, snapped to its lines), the stamp (a click places the
 * symbol), and the select tool (a click or a dragged box picks marks, a drag
 * of the selection moves them; a lone mark takes a comment in a card). A pen
 * stroke held still at its end snaps to a line, an ellipse, a rectangle or a
 * triangle (`snapStroke`).
 *
 * The pen and the highlighter draw through the shared ink engine
 * (`docs/pdf_handwriting_feel_plan.md` §C): a `StrokeBuilder` turns the
 * pointer's samples (coalesced ones too) into the stabilised points the mark
 * stores, and `WetInk` shows the stroke in flight — up to the pointer, and
 * through its predicted samples — on a wet canvas laid over the layer canvas,
 * once per frame and without React. That canvas is sized as a gesture starts,
 * cleared once the layer canvas has painted the committed stroke, and given
 * back (0 × 0) when no stroke followed for `WET_LINGER_MS`.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useT, type TranslationKey } from "../../../lib/i18n";
import { textMarks } from "../../../../mobile-web/src/markup/anchors";
import {
  boxBetween,
  eraseAlong,
  eraseAt,
  eraseRect,
  finishStroke,
  markBox,
  marksAt,
  marksIn,
  noteSize,
  pagePoint,
  marksInLoop,
  MAX_COMMENT,
  moveMarks,
  moveNote,
  remarkAround,
  replaceMark,
  round,
  resizeMarks,
  snapStroke,
  straightenStroke,
  stampSize,
  stylusErases,
  type InkMark,
  type Mark,
  PEN_STYLES,
  type PenStyle,
  type StampMark,
  type TextMark,
} from "../../../../mobile-web/src/markup/layer";
import { CommittedMarks, drawMark, INK, paintAppended, paintLayer } from "../../../../mobile-web/src/markup/rasterize";
import { pdfRasterRatio } from "./raster";
import { markOutline, noteIndexAt, noteWidth, NOTE_LEADING, outlineBox } from "./markupEdit";
import { UntestedTag } from "../../common/UntestedTag";
import { colorsFor, eraserPx, inkStyle, penCursor, SNAP_HOLD_MS, SNAP_SLOP_PX, strokeWidth } from "../../../../mobile-web/src/markup/pen";
import { StrokeBuilder, type InkSample } from "../../../../mobile-web/src/markup/stroke";
import { WetInk } from "../../../../mobile-web/src/markup/wetInk";
import { selectionColors } from "./PdfMarkupBar";
import { PEN_STYLE_KEYS, SwatchButtons } from "./PdfMarkupDock";
import { onSheets, type NextSheets } from "./markupEdges";
import type { CommentDraft, MarkupEdit, NoteDraft } from "./usePdfMarkup";

/** The longest side the layer canvas is backed at, in device pixels. */
const MAX_BACKING = 8192;
/** How near a press must come to a note to grab it, CSS pixels. */
const NOTE_REACH_PX = 4;
/** Two clicks this close in time (ms) and place are a double click. */
const DOUBLE_CLICK_MS = 400;
/** How far a pointer travels on a note before it is a drag, not a click. */
const DRAG_SLOP = 4;
/** The eraser's reach at its medium size, CSS pixels (`eraserPx`). */
const ERASE_PX = 10;
/** How near a click must come to a mark to select it, CSS pixels. */
const PICK_PX = 6;
/** A pen has drawn in this window: from then on a finger pans the pages and
 *  only the pen (or the mouse) marks — the phone's rule, for a touch screen
 *  with a pen. Kept for the window's life. */
let penSeen = false;
/** The selection's resize handle: its side and how near a press must come, CSS px. */
const HANDLE_PX = 9;
/** How long the wet canvas keeps its backing store after a stroke, ms: the
 *  next stroke of a word starts on it at once instead of allocating a page-
 *  sized store anew; at rest it is given back. */
export const WET_LINGER_MS = 1500;

type Size = [number, number];

/** The layer's box on screen. */
type Box = { left: number; top: number; width: number; height: number };

/** Runs `then` after the next two frames — a stroke's committed paint is due
 *  well before. A timer where there are no frames. */
function afterFrames(then: () => void): () => void {
  if (typeof requestAnimationFrame !== "function") {
    const timer = window.setTimeout(then, 50);
    return () => window.clearTimeout(timer);
  }
  let id = requestAnimationFrame(() => {
    id = requestAnimationFrame(then);
  });
  return () => cancelAnimationFrame(id);
}

/** The select tool's drag: from where, and whether Shift adds to the selection. */
type SelectDrag = { pointerId: number; start: [number, number]; clientX: number; clientY: number; moved: boolean; add: boolean };

/** What a pointer is doing on the page between down and up. */
type Gesture =
  | {
      kind: "ink";
      pointerId: number;
      /** The stroke's colour, width and style; its points are the builder's. */
      mark: InkMark;
      builder: StrokeBuilder;
      /** Drawn by a stylus (`pointerType === "pen"`). */
      stylus: boolean;
      /** The client point of the last sample the builder took. */
      lastClient: [number, number];
      /** Where the pointer came to rest (client px) and the snap's timer. */
      hold: [number, number];
      timer: number | null;
      /** The stroke as the hold snapped it, kept on release. */
      snapped: InkMark | null;
    }
  | { kind: "box"; pointerId: number; start: [number, number] }
  | { kind: "textmark"; pointerId: number; start: [number, number] }
  | { kind: "stamp"; pointerId: number }
  /** The select tool: a click or a dragged box picking marks (`pick`), or a
   *  drag of the selection moving it (`move`). */
  | ({ kind: "pick" } & SelectDrag)
  | ({ kind: "move" } & SelectDrag)
  /** The lasso's freehand loop, page units. */
  | ({ kind: "loop"; loop: [number, number][] } & SelectDrag)
  /** The selection's corner handle dragged: resized about its top-left. */
  | { kind: "scale"; pointerId: number; origin: [number, number]; from: number }
  /** Rubbing marks out; `stylus`: with a pen's eraser end, whatever tool is
   *  armed (it never gives a tool back). */
  | { kind: "erase"; pointerId: number; layer: MarkupEdit["base"]; last: [number, number]; stylus: boolean }
  /** The area eraser's rectangle, from where it was pressed. */
  | { kind: "area"; pointerId: number; start: [number, number] }
  | {
      kind: "text";
      pointerId: number;
      start: [number, number];
      clientX: number;
      clientY: number;
      index: number;
      grab: [number, number];
      moved: boolean;
      /** The note was the selection already when it was pressed: a click
       *  that does not drag it then edits it (a first click only selects). */
      wasSelected: boolean;
    };



/** A dashed outline, white under dark so it shows on any page: `stroke` draws
 *  the shape with whatever line is set (twice — the white line, then the
 *  dashed dark one over it). */
function dashedStroke(ctx: CanvasRenderingContext2D, dpr: number, stroke: () => void, join?: CanvasLineJoin) {
  ctx.save();
  if (join) ctx.lineJoin = join;
  ctx.lineWidth = 2 * dpr;
  ctx.strokeStyle = "white";
  stroke();
  ctx.setLineDash([4 * dpr, 3 * dpr]);
  ctx.lineWidth = dpr;
  ctx.strokeStyle = "#333";
  stroke();
  ctx.restore();
}

/** The area eraser's rectangle, the select tool's box and its selection. */
function dashedRect(ctx: CanvasRenderingContext2D, rect: readonly number[], k: number, dpr: number) {
  const [x0, y0, x1, y1] = rect.map((v) => v * k);
  dashedStroke(ctx, dpr, () => ctx.strokeRect(x0, y0, x1 - x0, y1 - y0));
}

/** The lasso's loop as it is drawn, dashed like the select tool's box. */
function dashedLoop(ctx: CanvasRenderingContext2D, loop: readonly [number, number][], k: number, dpr: number) {
  if (loop.length < 2) return;
  dashedStroke(ctx, dpr, () => {
    ctx.beginPath();
    ctx.moveTo(loop[0][0] * k, loop[0][1] * k);
    for (const [x, y] of loop.slice(1)) ctx.lineTo(x * k, y * k);
    ctx.stroke();
  }, "round");
}

/** The mark picked in the marks list: a soft wash of the accent under a
 *  solid accent line (white under it), a little off the mark — plain to
 *  see on any page. `rect` is corners, `[x0, y0, x1, y1]` (`markOutline`). */
function spotRect(ctx: CanvasRenderingContext2D, rect: readonly number[], k: number, dpr: number, accent: string) {
  const pad = 5 * dpr;
  const [x0, y0, x1, y1] = rect.map((v) => v * k);
  const x = x0 - pad;
  const y = y0 - pad;
  const w = x1 - x0 + 2 * pad;
  const h = y1 - y0 + 2 * pad;
  ctx.save();
  ctx.globalAlpha = 0.18;
  ctx.fillStyle = accent;
  ctx.fillRect(x, y, w, h);
  ctx.globalAlpha = 1;
  ctx.lineJoin = "round";
  ctx.lineWidth = 3 * dpr;
  ctx.strokeStyle = "white";
  ctx.strokeRect(x, y, w, h);
  ctx.lineWidth = 2 * dpr;
  ctx.strokeStyle = accent;
  ctx.strokeRect(x, y, w, h);
  ctx.restore();
}

/** The selection's resize handle at its bottom-right corner. */
function handleSquare(ctx: CanvasRenderingContext2D, at: [number, number], dpr: number) {
  const side = HANDLE_PX * dpr;
  ctx.save();
  ctx.fillStyle = "white";
  ctx.strokeStyle = "#333";
  ctx.lineWidth = dpr;
  ctx.fillRect(at[0] - side / 2, at[1] - side / 2, side, side);
  ctx.strokeRect(at[0] - side / 2, at[1] - side / 2, side, side);
  ctx.restore();
}

export function PdfMarkupLayer({ n, size, scale, edit, next }: { n: number; size: Size; scale: number; edit: MarkupEdit; /** A text document's sheets, which run on into each other. */ next?: NextSheets }) {
  const t = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  /** The wet canvas: the pen's or the highlighter's stroke in flight. */
  const wetRef = useRef<HTMLCanvasElement>(null);
  /** While it holds a backing store: the canvas and its painter; `settle` —
   *  a committed stroke waits for the layer canvas's paint to clear it; the
   *  cancel of that wait's fallback, and the timer giving the store back. */
  const wet = useRef<{ canvas: HTMLCanvasElement; ink: WetInk; settle: boolean; fallback: (() => void) | null; linger: number | null } | null>(null);
  const gesture = useRef<Gesture | null>(null);
  /** The layer's box, read once per gesture and again only after a scroll or
   *  a zoom moved it — not per pointer sample. */
  const rectRef = useRef<{ rect: Box; scale: number } | null>(null);
  /** What a gesture in flight will add: a box, a stamp, the lines a text-mark
   *  drag covers (ink shows on the wet canvas instead). */
  const [preview, setPreview] = useState<Mark[]>([]);
  /** The area eraser's or the select tool's rectangle while it is dragged,
   *  `[x0, y0, x1, y1]`. */
  const [area, setArea] = useState<[number, number, number, number] | null>(null);
  /** The lasso's loop while it is drawn. */
  const [loop, setLoop] = useState<[number, number][] | null>(null);
  const [fingersPan, setFingersPan] = useState(penSeen);
  // The page's size, for the keys that paste onto it (`edit.pageSize`).
  useEffect(() => {
    edit.pageSize(n, size);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n, size[0], size[1]]);

  const cssW = size[0] * scale;
  const cssH = size[1] * scale;
  // Backed as the page's own canvas is (`pdfRasterRatio`: the screen's ratio,
  // lowered where the page would pass the pixel cap) — never by width alone,
  // which let a tall page at high zoom hold a store of hundreds of megabytes.
  const screenRatio = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
  const dpr = Math.min(pdfRasterRatio(cssW, cssH, screenRatio), MAX_BACKING / Math.max(1, cssW, cssH));
  // Rounded down where the cap lowered the ratio, so the store stays within it.
  const fit = dpr < screenRatio ? Math.floor : Math.round;
  const pixelW = Math.max(1, fit(cssW * dpr));
  const pixelH = Math.max(1, fit(cssH * dpr));
  const page = edit.layer.pages[n];
  const sent = edit.showSent ? edit.layer.sent?.pages[n] : undefined;
  const selection = edit.selection?.n === n ? edit.selection : null;
  /** The note being typed on this page: its drawn text is hidden, its editor
   *  stands in its place, and nothing is outlined meanwhile. */
  const noting = edit.note?.n === n ? edit.note : null;
  /** The selection's outline, following a move in flight — a note as its
   *  text is drawn, not as the core's estimate boxes it. */
  const selBox = selection && !noting ? outlineBox(page, selection.indices) : null;
  /** What the layer canvas paints: the page without the note being edited. */
  const hidden = noting?.mark ?? null;
  const shown = useMemo(
    () => (hidden && page ? { ...page, marks: page.marks.filter((mark) => mark !== hidden) } : page),
    [page, hidden],
  );
  /** The mark picked in the marks list, boxed on this page: an unsent one as
   *  the selection outlines it, a sent one by its own box. */
  const spot = edit.spot?.page === n ? edit.spot : null;
  const spotIndex = spot && !spot.sent ? page?.marks.indexOf(spot.mark) ?? -1 : -1;
  const spotBox = !spot || noting ? null : spot.sent ? markOutline(spot.mark) : spotIndex >= 0 ? outlineBox(page, [spotIndex]) : null;
  const spotKey = spotBox?.join(",") ?? "";
  /** The selection's outline as drawn, padded a little off the marks. */
  const selPad = 3 / scale;
  const selKey = selBox?.join(",") ?? "";

  /** The committed marks drawn once, for the length of a gesture that repaints
   *  the layer on every pointer move (a box, a stamp, an area, a move, a
   *  resize, the eraser — not ink, which goes on the wet canvas): each move
   *  then copies this and draws only the marks the gesture changed. Dropped
   *  as the gesture ends, so it holds no second backing store at rest. */
  const committed = useRef(new CommittedMarks());
  /** The page and its sent marks as they stood before a gesture changed them. */
  const basePage = edit.base.pages[n];
  const baseSent = edit.showSent ? edit.base.sent?.pages[n] : undefined;
  /** A gesture is changing this page: it repaints from the copy. */
  const repainting = preview.length > 0 || area !== null || loop !== null || page !== basePage || sent !== baseSent;

  /** What the layer canvas shows of the marks, to paint only what came after
   *  (`paintAppended`): the page's marks as painted, the sent side, the
   *  canvas's size, and whether an overlay (a preview, the selection's outline,
   *  a rectangle, a loop) was drawn over them — which a patch would leave. */
  const painted = useRef<{ marks: readonly Mark[]; sent: typeof sent; w: number; h: number; overlays: boolean } | null>(null);
  /** Whether this page shows anything on the layer canvas at all. */
  const blank = !(shown?.marks.length) && !sent?.marks.length && preview.length === 0 && !selBox && !spotBox && !area && !loop;

  const redraw = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const k = canvas.width / size[0];
    const overlays = preview.length > 0 || !!selBox || !!spotBox || !!area || !!loop;
    const last = painted.current;
    // A stroke, a note, a paste committed: the marks before it are on the
    // canvas as they were, so only the new ones are drawn over them.
    if (
      last && shown && !overlays && !last.overlays && !repainting && !hidden
      && last.sent === sent && last.w === canvas.width && last.h === canvas.height
      && paintAppended(ctx, shown, last.marks, k)
    ) {
      painted.current = { marks: shown.marks, sent, w: canvas.width, h: canvas.height, overlays };
      return;
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (repainting && !hidden) {
      committed.current.paint(ctx, canvas, page, basePage, sent, k);
    } else {
      committed.current.drop();
      paintLayer(ctx, shown, sent, k);
    }
    painted.current = { marks: shown?.marks ?? [], sent, w: canvas.width, h: canvas.height, overlays };
    if (preview.length) {
      ctx.save();
      ctx.scale(k, k);
      for (const mark of preview) drawMark(ctx, mark);
      ctx.restore();
    }
    if (spotBox) spotRect(ctx, spotBox, k, dpr, getComputedStyle(canvas).getPropertyValue("--accent").trim() || "#36c5f0");
    if (selBox) {
      const pad = 3 / (k / dpr);
      dashedRect(ctx, [selBox[0] - pad, selBox[1] - pad, selBox[2] + pad, selBox[3] + pad], k, dpr);
      handleSquare(ctx, [(selBox[2] + pad) * k, (selBox[3] + pad) * k], dpr);
    }
    if (area) dashedRect(ctx, area, k, dpr);
    if (loop) dashedLoop(ctx, loop, k, dpr);
  };
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (blank) {
      // Nothing to show: the backing store is given back (a page of a long
      // document that carries no mark holds none).
      painted.current = null;
      if (canvas.width !== 0) canvas.width = 0;
      if (canvas.height !== 0) canvas.height = 0;
    } else {
      // Setting a size reallocates the backing store even when unchanged:
      // only on a resize, not on every preview move (`redraw` clears).
      if (canvas.width !== pixelW) canvas.width = pixelW;
      if (canvas.height !== pixelH) canvas.height = pixelH;
      redraw();
    }
    // The committed stroke is on the layer canvas now: its wet twin goes in
    // the same frame — not before (a gap), not after (a highlighter twice as
    // dark where both lie).
    if (wet.current?.settle) settleWet();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, shown, sent, preview, area, loop, selKey, spotKey, pixelW, pixelH, blank]);
  // A committed gesture leaves the page as it was drawn last: only the copy goes.
  useEffect(() => {
    if (!repainting) committed.current.drop();
  }, [repainting]);
  /** A scroll moved the layer under the pointer: its box is read again. */
  const dropBox = useCallback(() => {
    rectRef.current = null;
  }, []);
  // A canvas gives its backing store back the moment it goes; a snap's timer
  // goes with the layer, and so does the wet canvas.
  useEffect(
    () => () => {
      const g = gesture.current;
      if (g?.kind === "ink" && g.timer !== null) window.clearTimeout(g.timer);
      if (g) edit.holding(false);
      window.removeEventListener("scroll", dropBox, { capture: true });
      releaseWet();
      committed.current.drop();
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /** The layer's box on screen. Read as a gesture starts and kept for it (a
   *  stroke's samples need no layout read each); read again after a scroll
   *  (`dropBox`) or a zoom (`scale`) moved the page meanwhile. */
  const layerBox = (): Box => {
    const cached = rectRef.current;
    if (cached && cached.scale === scale) return cached.rect;
    const rect = wrapRef.current?.getBoundingClientRect() ?? { left: 0, top: 0, width: 0, height: 0 };
    if (gesture.current) rectRef.current = { rect, scale };
    return rect;
  };
  /** A gesture starts: its box read once, and dropped by any scroll. */
  const beginBox = () => {
    window.addEventListener("scroll", dropBox, { capture: true, passive: true });
    rectRef.current = null;
    rectRef.current = { rect: layerBox(), scale };
  };
  const endBox = () => {
    rectRef.current = null;
    window.removeEventListener("scroll", dropBox, { capture: true });
  };
  const toPage = (clientX: number, clientY: number): [number, number] => pagePoint(layerBox(), size, scale, clientX, clientY);
  const unitsPerPixel = () => size[0] / (layerBox().width || cssW);

  /** The wet canvas sized as the layer canvas, its painter at its scale. */
  const fitWet = (canvas: HTMLCanvasElement) => {
    if (canvas.width !== pixelW) canvas.width = pixelW;
    if (canvas.height !== pixelH) canvas.height = pixelH;
    wet.current?.ink.setTransform(pixelW / size[0]);
  };
  /** Readies the wet canvas for a stroke — the backing store still held from
   *  the last stroke, or a new one — and gives its painter; null where the
   *  canvas has no 2D context. */
  const startWet = (): WetInk | null => {
    const canvas = wetRef.current;
    if (!canvas) return null;
    const live = wet.current;
    if (live) {
      if (live.settle) settleWet();
      if (live.linger !== null) window.clearTimeout(live.linger);
      live.linger = null;
      fitWet(canvas);
      return live.ink;
    }
    fitWet(canvas);
    // No `desynchronized` hint: a Chromium webview may show such a canvas as
    // an opaque overlay, black wherever it is transparent (`wetInk.ts`).
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      return null;
    }
    const ink = new WetInk(ctx, { scale: pixelW / size[0] });
    wet.current = { canvas, ink, settle: false, fallback: null, linger: null };
    return ink;
  };
  /** Shows `mark` on the wet canvas from its next frame on. */
  const showWet = (mark: InkMark) => {
    const canvas = wetRef.current;
    if (!wet.current || !canvas) return;
    fitWet(canvas);
    wet.current.ink.show(mark);
  };
  /** The stroke in flight is done with — its committed paint is on the layer
   *  canvas, or it was refused or cancelled: the wet canvas is cleared now,
   *  and its backing store given back unless another stroke starts soon. */
  const settleWet = () => {
    const live = wet.current;
    if (!live) return;
    live.settle = false;
    live.fallback?.();
    live.fallback = null;
    live.ink.clear();
    if (live.linger !== null) window.clearTimeout(live.linger);
    live.linger = window.setTimeout(releaseWet, WET_LINGER_MS);
  };
  /** The wet canvas back to 0 × 0. */
  const releaseWet = () => {
    const live = wet.current;
    if (!live) return;
    wet.current = null;
    live.fallback?.();
    if (live.linger !== null) window.clearTimeout(live.linger);
    live.ink.drop();
    // Its own canvas: as the layer unmounts, the ref is already let go.
    live.canvas.width = 0;
    live.canvas.height = 0;
  };
  /** A finished pen or highlighter stroke kept: drawn on the wet canvas now,
   *  as it is kept, then added. The layer canvas paints it as this layer
   *  renders next, and that paint clears the wet canvas (`settle`) — within
   *  two frames in any case. */
  const commitInk = (mark: InkMark) => {
    const live = wet.current;
    if (live) {
      showWet(mark);
      live.ink.flush();
      live.settle = true;
    }
    if (!edit.add(n, size, mark)) {
      // Refused (the layer is full): nothing will paint it.
      settleWet();
      return;
    }
    if (live && wet.current === live && live.settle) live.fallback = afterFrames(settleWet);
  };

  /** The style the armed pen or highlighter draws in. */
  const style = inkStyle(edit.pen);
  /** A pointer sample for the stroke builder, in page units, with the device's
   *  raw pressure (the builder bends a stylus's by the curve and the tip). */
  const sampleOf = (event: { clientX: number; clientY: number; pressure: number; timeStamp: number }, stylus: boolean): InkSample => {
    const [x, y] = toPage(event.clientX, event.clientY);
    return { x, y, pressure: event.pressure, t: event.timeStamp, stylus };
  };
  const eraseReach = () => eraserPx(ERASE_PX, edit.pen.eraser) * unitsPerPixel();
  /** How the eraser takes marks: whole strokes unless it rubs (Partial) — a
   *  pen's eraser end or side button rubs as the eraser's mode says, whole
   *  strokes for the area mode. */
  const eraseHow = () => ({ sent: edit.showSent, whole: edit.pen.eraser !== "partial", highlights: edit.pen.eraseHighlights });
  /** A highlighter stroke with Straight lines on is shown — and kept — as its
   *  straight line: in flight, from its start to the pointer. */
  const straight = edit.tool === "highlight" && edit.pen.straight;
  const shaped = (mark: InkMark): InkMark => (straight ? straightenStroke(mark) : mark);
  const areaOf = (a: [number, number], b: [number, number]): [number, number, number, number] =>
    [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  /** What a text-mark drag from `start` to `at` covers; none until the page's
   *  text is read. */
  const textMarksTo = (start: [number, number], at: [number, number]): Mark[] => {
    const runs = edit.text(n);
    if (!runs?.length) return [];
    return textMarks(runs, start, at, edit.pen.textMark, edit.color, strokeWidth(size[0], { size: edit.pen.size, style: "pen" }));
  };
  const stampAt = (at: [number, number]): StampMark => ({
    kind: "stamp",
    color: edit.color,
    at: [round(at[0]), round(at[1])],
    size: stampSize(size[0]),
    symbol: edit.pen.stamp,
  });
  /** (Re)starts the wait for a held stroke to snap: held still that long, the
   *  stroke shows as the shape it almost is, and is kept so on release. */
  const holdFor = (g: Extract<Gesture, { kind: "ink" }>) => {
    if (g.timer !== null) window.clearTimeout(g.timer);
    g.timer = null;
    // A straight highlighter stroke is a line already.
    if (!edit.pen.snap || straight) return;
    g.timer = window.setTimeout(() => {
      g.timer = null;
      if (gesture.current !== g) return;
      // Snapped once and kept so: never through `finishStroke` again, whose
      // simplify would take the doubled corners out.
      const snapped = snapStroke(finishStroke({ ...g.mark, points: g.builder.finish() }, size), size);
      if (!snapped) return;
      g.snapped = snapped;
      showWet(snapped);
    }, SNAP_HOLD_MS);
  };

  /** The pointer is over a note (the note and select tools): a grab cursor. */
  const [overNote, setOverNote] = useState(false);
  const hoverNote = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (edit.tool !== "text" && edit.tool !== "select") {
      if (overNote) setOverNote(false);
      return;
    }
    const at = toPage(event.clientX, event.clientY);
    setOverNote(noteIndexAt(edit.base.pages[n], at[0], at[1], NOTE_REACH_PX * unitsPerPixel()) >= 0);
  };
  /** The note at `index` as an editing draft. */
  const draftOf = (index: number): NoteDraft => {
    const mark = edit.base.pages[n].marks[index] as TextMark;
    return { n, pageSize: size, at: mark.at, mark, text: mark.text, color: mark.color, size: mark.size };
  };
  /** The last unmoved click of the select tool, for the double click. */
  const lastClick = useRef<{ time: number; at: [number, number] } | null>(null);
  /** The select tool's click at `at`, the pointer not moved: it picks the
   *  mark there — ink within reach first, then the smallest box
   *  (`marksAt`) — and the same spot clicked again steps to the mark beneath;
   *  a double click takes the whole remark; a lone selected note clicked again
   *  is edited. Shift adds to the selection (a selected mark: takes from it).
   *  `inside`: the click began on the selection's outline, which an empty
   *  spot there leaves standing. */
  const clickSelect = (at: [number, number], add: boolean, inside: boolean) => {
    const reach = PICK_PX * unitsPerPixel();
    const marks = edit.base.pages[n];
    const hits = marksAt(marks, at[0], at[1], reach);
    const now = Date.now();
    const before = lastClick.current;
    const double = !!before && now - before.time <= DOUBLE_CLICK_MS && Math.hypot(at[0] - before.at[0], at[1] - before.at[1]) <= reach;
    lastClick.current = double ? null : { time: now, at };
    const kept = selection ? selection.indices : [];
    if (add) {
      const toggled = hits.length > 0 && kept.includes(hits[0]);
      const next = toggled ? kept.filter((i) => i !== hits[0]) : [...new Set([...kept, ...hits.slice(0, 1)])].sort((a, b) => a - b);
      if (next.length) edit.select(n, next);
      else edit.clearSelection();
      return;
    }
    const only = kept.length === 1 ? kept[0] : -1;
    const standing = only >= 0 && hits.includes(only);
    if (standing && marks?.marks[only]?.kind === "text") {
      edit.openNote(draftOf(only));
      return;
    }
    if (double && standing) {
      edit.select(n, remarkAround(marks, only));
      return;
    }
    if (!hits.length) {
      if (!inside) edit.clearSelection();
      return;
    }
    edit.select(n, [standing && hits.length > 1 ? hits[(hits.indexOf(only) + 1) % hits.length] : hits[0]]);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "pen" && !penSeen) {
      penSeen = true;
      setFingersPan(true);
    }
    // Once a pen has drawn, a finger scrolls: the browser takes it.
    if (event.pointerType === "touch" && penSeen) return;
    // A pen's eraser end presses button 5.
    if (edit.busy || (event.button !== 0 && !stylusErases(event))) return;
    if (edit.note) {
      // A click away from an open note keeps what was typed, as Done would.
      edit.saveNote(edit.note.text);
      return;
    }
    if (edit.comment) {
      // The same for a comment being typed.
      edit.saveComment(edit.comment.text);
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    beginBox();
    // Undo, redo and Clear wait until this gesture is over.
    edit.holding(true);
    const at = toPage(event.clientX, event.clientY);
    if (edit.tool === "eraser" && edit.pen.eraser === "area" && !stylusErases(event)) {
      gesture.current = { kind: "area", pointerId: event.pointerId, start: at };
      setArea(areaOf(at, at));
    } else if (edit.tool === "eraser" || stylusErases(event)) {
      const next = eraseAt(edit.base, n, at[0], at[1], eraseReach(), eraseHow());
      gesture.current = { kind: "erase", pointerId: event.pointerId, layer: next, last: at, stylus: stylusErases(event) };
      if (next !== edit.base) edit.scratch(next);
    } else if (edit.tool === "ink" || edit.tool === "highlight") {
      const stylus = event.pointerType === "pen";
      const builder = new StrokeBuilder({ style, tip: edit.pen.tip, curve: edit.pen.pressure, unit: unitsPerPixel() });
      builder.add(sampleOf(event, stylus));
      const mark: InkMark = { kind: "ink", color: edit.color, width: strokeWidth(size[0], { size: edit.pen.size, style }), points: [] };
      if (style !== "pen") mark.style = style;
      const g: Gesture = {
        kind: "ink",
        pointerId: event.pointerId,
        mark,
        builder,
        stylus,
        lastClient: [event.clientX, event.clientY],
        hold: [event.clientX, event.clientY],
        timer: null,
        snapped: null,
      };
      gesture.current = g;
      if (!straight) holdFor(g);
      if (startWet()) showWet(shaped({ ...mark, points: builder.preview() }));
    } else if (edit.tool === "box") {
      gesture.current = { kind: "box", pointerId: event.pointerId, start: at };
    } else if (edit.tool === "textmark") {
      edit.wantText(n);
      gesture.current = { kind: "textmark", pointerId: event.pointerId, start: at };
      setPreview(textMarksTo(at, at));
    } else if (edit.tool === "stamp") {
      gesture.current = { kind: "stamp", pointerId: event.pointerId };
      setPreview([stampAt(at)]);
    } else if (edit.tool === "select") {
      // On the selection's corner handle: a drag resizes it; on its outline:
      // a drag moves it. Elsewhere: a click picks the mark under it, a drag a
      // loop (or, in rectangle mode, a box) of marks; Shift adds to them.
      const units = unitsPerPixel();
      const pad = PICK_PX * units;
      const corner: [number, number] | null = selBox ? [selBox[2] + selPad, selBox[3] + selPad] : null;
      if (corner && selBox && !event.shiftKey && Math.max(Math.abs(at[0] - corner[0]), Math.abs(at[1] - corner[1])) <= HANDLE_PX * units) {
        const origin: [number, number] = [selBox[0], selBox[1]];
        gesture.current = { kind: "scale", pointerId: event.pointerId, origin, from: Math.max(1e-6, Math.hypot(at[0] - origin[0], at[1] - origin[1])) };
        return;
      }
      const onSelection = !!selBox && !event.shiftKey
        && at[0] >= selBox[0] - pad && at[0] <= selBox[2] + pad && at[1] >= selBox[1] - pad && at[1] <= selBox[3] + pad;
      const drag: SelectDrag = { pointerId: event.pointerId, start: at, clientX: event.clientX, clientY: event.clientY, moved: false, add: event.shiftKey };
      gesture.current = onSelection
        ? { kind: "move", ...drag }
        : edit.pen.lasso === "free"
          ? { kind: "loop", loop: [at], ...drag }
          : { kind: "pick", ...drag };
    } else {
      const index = noteIndexAt(edit.base.pages[n], at[0], at[1], NOTE_REACH_PX * unitsPerPixel());
      const grabbed = index >= 0 ? (edit.base.pages[n].marks[index] as TextMark) : null;
      const wasSelected = !!selection && selection.indices.length === 1 && selection.indices[0] === index;
      // A press on a note selects it: a drag then moves it, and it keeps its bar.
      if (grabbed && !wasSelected) edit.select(n, [index]);
      gesture.current = {
        kind: "text",
        pointerId: event.pointerId,
        start: at,
        clientX: event.clientX,
        clientY: event.clientY,
        index,
        grab: grabbed ? [at[0] - grabbed.at[0], at[1] - grabbed.at[1]] : [0, 0],
        moved: false,
        wasSelected,
      };
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g) {
      hoverNote(event);
      return;
    }
    if (g.pointerId !== event.pointerId) return;
    if (g.kind === "ink") {
      // Every sample the browser coalesced into this event goes in (where it
      // offers them; WebKitGTK may not); predicted ones are only shown.
      const native = event.nativeEvent as PointerEvent;
      const coalesced = typeof native.getCoalescedEvents === "function" ? native.getCoalescedEvents() : [];
      for (const sample of coalesced.length ? coalesced : [native]) g.builder.add(sampleOf(sample, g.stylus));
      g.lastClient = [event.clientX, event.clientY];
      // Moving on past the hold's slop: a snapped stroke is itself again,
      // and the wait starts over.
      if (Math.hypot(event.clientX - g.hold[0], event.clientY - g.hold[1]) > SNAP_SLOP_PX) {
        g.hold = [event.clientX, event.clientY];
        g.snapped = null;
        holdFor(g);
      }
      // Held as a shape, the shape shows until the pointer moves on.
      if (g.snapped) return;
      const predicted = typeof native.getPredictedEvents === "function" ? native.getPredictedEvents() : [];
      showWet(shaped({ ...g.mark, points: g.builder.preview(predicted.map((sample) => sampleOf(sample, g.stylus))) }));
    } else if (g.kind === "area") {
      setArea(areaOf(g.start, toPage(event.clientX, event.clientY)));
    } else if (g.kind === "box") {
      setPreview([boxBetween(g.start, toPage(event.clientX, event.clientY), edit.color)]);
    } else if (g.kind === "textmark") {
      setPreview(textMarksTo(g.start, toPage(event.clientX, event.clientY)));
    } else if (g.kind === "stamp") {
      setPreview([stampAt(toPage(event.clientX, event.clientY))]);
    } else if (g.kind === "scale") {
      if (!selection) return;
      const at = toPage(event.clientX, event.clientY);
      edit.scratch(resizeMarks(edit.base, n, selection.indices, g.origin, Math.hypot(at[0] - g.origin[0], at[1] - g.origin[1]) / g.from));
    } else if (g.kind === "pick" || g.kind === "move" || g.kind === "loop") {
      if (!g.moved && Math.hypot(event.clientX - g.clientX, event.clientY - g.clientY) < DRAG_SLOP) return;
      g.moved = true;
      const at = toPage(event.clientX, event.clientY);
      if (g.kind === "pick") setArea(areaOf(g.start, at));
      else if (g.kind === "loop") {
        g.loop.push(at);
        setLoop(g.loop.slice());
      } else if (selection) edit.scratch(moveMarks(edit.base, n, selection.indices, at[0] - g.start[0], at[1] - g.start[1]));
    } else if (g.kind === "erase") {
      const at = toPage(event.clientX, event.clientY);
      const next = eraseAlong(g.layer, n, g.last, at, eraseReach(), eraseHow());
      g.last = at;
      if (next !== g.layer) {
        g.layer = next;
        edit.scratch(next);
      }
    } else if (g.index >= 0) {
      if (!g.moved && Math.hypot(event.clientX - g.clientX, event.clientY - g.clientY) < DRAG_SLOP) return;
      g.moved = true;
      const grabbed = edit.base.pages[n]?.marks[g.index];
      if (grabbed?.kind !== "text") return;
      const at = toPage(event.clientX, event.clientY);
      edit.scratch(replaceMark(edit.base, n, g.index, moveNote(grabbed, [at[0] - g.grab[0], at[1] - g.grab[1]], size)));
    }
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || g.pointerId !== event.pointerId) return;
    gesture.current = null;
    edit.holding(false);
    if (g.kind === "ink" && g.timer !== null) window.clearTimeout(g.timer);
    if (event.type === "pointercancel" && g.kind !== "erase") {
      // A gesture the engine took over is not a mark, nor a move.
      setPreview([]);
      setArea(null);
      setLoop(null);
      if (g.kind === "text" || g.kind === "move" || g.kind === "scale") edit.scratch(null);
      if (g.kind === "ink") settleWet();
      redraw();
      endBox();
      return;
    }
    if (g.kind === "ink") {
      // The lift's own place, where it moved on from the last sample; the
      // stroke as stored ends there. A snapped shape is kept as it is.
      if (event.clientX !== g.lastClient[0] || event.clientY !== g.lastClient[1]) g.builder.add(sampleOf(event, g.stylus));
      commitInk(g.snapped ?? shaped(finishStroke({ ...g.mark, points: g.builder.finish() }, size)));
    } else if (g.kind === "area") {
      setArea(null);
      const next = eraseRect(edit.base, n, g.start, toPage(event.clientX, event.clientY), { sent: edit.showSent, highlights: edit.pen.eraseHighlights });
      if (next !== edit.base) edit.commit(next);
      edit.erased();
    } else if (g.kind === "box") {
      setPreview([]);
      const box = boxBetween(g.start, toPage(event.clientX, event.clientY), edit.color);
      if (box.rect[2] >= 2 && box.rect[3] >= 2) edit.add(n, size, box);
    } else if (g.kind === "textmark") {
      setPreview([]);
      const made = textMarksTo(g.start, toPage(event.clientX, event.clientY));
      edit.addAll(size, next ? onSheets(made, n, size, next) : new Map([[n, made]]));
    } else if (g.kind === "stamp") {
      setPreview([]);
      edit.add(n, size, stampAt(toPage(event.clientX, event.clientY)));
    } else if (g.kind === "scale") {
      if (edit.layer !== edit.base) edit.commitSelection(edit.layer);
      else edit.scratch(null);
    } else if (g.kind === "pick" || g.kind === "loop") {
      setArea(null);
      setLoop(null);
      const at = toPage(event.clientX, event.clientY);
      if (!g.moved) clickSelect(at, g.add, false);
      else {
        const picked = g.kind === "loop" ? marksInLoop(edit.base.pages[n], g.loop) : marksIn(edit.base.pages[n], areaOf(g.start, at));
        // Shift adds to this page's selection.
        const kept = g.add && selection ? selection.indices : [];
        const next = [...new Set([...kept, ...picked])].sort((a, b) => a - b);
        if (next.length) edit.select(n, next);
        else edit.clearSelection();
      }
    } else if (g.kind === "move") {
      const at = toPage(event.clientX, event.clientY);
      const next = g.moved && selection ? moveMarks(edit.base, n, selection.indices, at[0] - g.start[0], at[1] - g.start[1]) : edit.base;
      if (next !== edit.base) edit.commitSelection(next);
      else edit.scratch(null);
      // An unmoved click inside the selection picks again (a mark beneath, the remark).
      if (!g.moved) clickSelect(at, false, true);
    } else if (g.kind === "erase") {
      if (g.layer !== edit.base) edit.commit(g.layer);
      else edit.scratch(null);
      // A pen's eraser end gives nothing back: it never took the tool.
      if (!g.stylus) edit.erased();
    } else if (g.moved) {
      // A dragged note stays selected.
      if (edit.layer !== edit.base) edit.commitSelection(edit.layer);
      else edit.scratch(null);
    } else if (g.index >= 0) {
      // A first click on a note selects it (already done as it was pressed);
      // a second one edits it.
      if (g.wasSelected) edit.openNote(draftOf(g.index));
    } else {
      // A click on the bare page starts a new note there.
      edit.openNote({
        n,
        pageSize: size,
        at: [round(g.start[0]), round(g.start[1])],
        mark: null,
        text: "",
        color: edit.color,
        size: noteSize(size[0]),
      });
    }
    endBox();
  };

  /** A move, a resize, a loop or a box in flight: the selection bar waits. */
  const gesturing = edit.layer !== edit.base || area !== null || loop !== null;
  const note = noting;
  const comment = edit.comment?.n === n ? edit.comment : null;
  const commented = comment ? edit.base.pages[n]?.marks[comment.index] : undefined;
  /** The cursor shows what the next stroke draws: a dot of the pen's colour
   *  at its width, the eraser's ring at its reach; the area eraser, the box
   *  and the note keep the strip's own cursors. */
  const cursor =
    edit.tool === "ink" || edit.tool === "highlight"
      ? penCursor("dot", strokeWidth(size[0], { size: edit.pen.size, style }) * scale, INK[edit.color])
      : edit.tool === "eraser" && edit.pen.eraser !== "area"
        ? penCursor("ring", 2 * eraserPx(ERASE_PX, edit.pen.eraser), "")
        : undefined;
  return (
    <div
      ref={wrapRef}
      className={`file-viewer-pdf-markup-layer is-${edit.tool}${edit.tool === "eraser" && edit.pen.eraser === "area" ? " is-area" : ""}${fingersPan || penSeen ? " is-fingers-pan" : ""}`}
      style={{ width: cssW, height: cssH, cursor: overNote ? (edit.layer !== edit.base ? "grabbing" : "grab") : cursor }}
      aria-label={t("pdfMarkup.layerLabel", { n })}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => setOverNote(false)}
      // The text marks need the page's words: read as the pointer comes over it.
      onPointerEnter={edit.tool === "textmark" ? () => edit.wantText(n) : undefined}
      // Right-click is not a markup gesture, and the page's own (place a remark)
      // is off while marking.
      onContextMenu={(event) => event.preventDefault()}
    >
      <canvas ref={canvasRef} className="file-viewer-pdf-markup-canvas" aria-hidden="true" />
      {/* The stroke in flight, right above the layer canvas and placed as it is:
          transparent, no blending or opacity of its own, so a highlighter
          looks in flight as it will committed. 0 × 0 but while drawing. */}
      <canvas ref={wetRef} className="file-viewer-pdf-markup-canvas file-viewer-pdf-markup-wet" width={0} height={0} aria-hidden="true" />
      {note && <MarkupNoteEditor note={note} scale={scale} pageWidth={size[0]} edit={edit} />}
      {comment && commented && (
        <MarkupCommentEditor comment={comment} mark={commented} scale={scale} pageWidth={size[0]} edit={edit} />
      )}
      {selection && selBox && !comment && !gesturing && (
        <MarkupSelectionBar box={selBox} scale={scale} pageWidth={size[0]} edit={edit} />
      )}
    </div>
  );
}

/** The pen styles' names, the highlighter's (`marker`) by its tool's name. */
const STYLE_NAME_KEYS: Record<PenStyle, TranslationKey> = { ...PEN_STYLE_KEYS, marker: "mobile.markup.tool.highlight" };
/** How far a copy lands from the marks it copies, CSS pixels. */
const COPY_PX = 16;
/** The selection bar's height and its gap to the marks, CSS pixels. */
const BAR_H = 34;

/** The selected marks' own bar, just above them (below where the page ends
 *  above): their colours, Copy, Comment for a lone mark, Delete. */
function MarkupSelectionBar({ box, scale, pageWidth, edit }: { box: [number, number, number, number]; scale: number; pageWidth: number; edit: MarkupEdit }) {
  const t = useT();
  const selection = edit.selection;
  if (!selection) return null;
  const marks = selection.indices.flatMap((i) => edit.base.pages[selection.n]?.marks[i] ?? []);
  const shared = marks.length && marks.every((mark) => mark.color === marks[0].color) ? marks[0].color : null;
  const inks = marks.flatMap((mark) => (mark.kind === "ink" ? [mark] : []));
  const style = inks.length && inks.every((mark) => (mark.style ?? "pen") === (inks[0].style ?? "pen")) ? inks[0].style ?? "pen" : null;
  const top = box[1] * scale - BAR_H - 8 >= 0 ? box[1] * scale - BAR_H - 8 : box[3] * scale + 8;
  const left = Math.max(0, Math.min(box[0] * scale, pageWidth * scale - 280));
  return (
    <div
      className="context-menu file-viewer-pdf-markup-selbar"
      style={{ left, top }}
      role="toolbar"
      aria-label={t("mobile.markup.selected", { count: selection.indices.length })}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <span className="file-viewer-pdf-markup-colors" role="group" aria-label={t("mobile.markup.color")}>
        <SwatchButtons colors={selectionColors(edit.base, selection)} chosen={shared} onPick={(color) => edit.restyleSelection({ color })} />
      </span>
      {inks.length > 0 && (
        <select
          className="file-viewer-pdf-markup-selstyle"
          value={style ?? ""}
          aria-label={t("mobile.markup.style")}
          title={t("mobile.markup.style")}
          onChange={(event) => event.target.value && edit.restyleSelection({ style: event.target.value as PenStyle })}
        >
          {style === null && <option value="">{t("mobile.markup.style")}</option>}
          {PEN_STYLES.map((option) => (
            <option key={option} value={option}>
              {t(STYLE_NAME_KEYS[option])}
            </option>
          ))}
        </select>
      )}
      <button type="button" className="file-viewer-zoom-btn file-viewer-zoom-text" onClick={() => edit.copySelection(COPY_PX / scale)}>
        {t("pdfMarkup.copy")}
      </button>
      {edit.canComment && (
        <button type="button" className="file-viewer-zoom-btn file-viewer-zoom-text" onClick={edit.openComment}>
          {t("mobile.markup.comment")}
        </button>
      )}
      <button type="button" className="file-viewer-zoom-btn file-viewer-zoom-text file-viewer-pdf-note-del" onClick={edit.deleteSelection}>
        {t("mobile.markup.deleteSelected")}
      </button>
    </div>
  );
}

/** The width of the note card, CSS pixels — the remark card's. */
const CARD_W = 260;

/** The card the note and the comment are typed in, on the remark card's
 *  chrome: where it sits, the keys it keeps from the viewer (Escape lets the
 *  text be, Enter alone saves it), and the row of actions under `children`. */
function MarkupCard({ kind, label, left, top, onEscape, onEnter, children, actions }: {
  kind: "note" | "comment";
  label: string;
  left: number;
  top: number;
  onEscape: () => void;
  onEnter: () => void;
  children: ReactNode;
  actions: ReactNode;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // The viewer's own keys (undo, page steps, Delete, leaving markup) stay out
    // of a card being typed in.
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      onEscape();
    } else if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      onEnter();
    }
  };
  return (
    <div
      className={`file-viewer-pdf-note-card file-viewer-pdf-markup-${kind}`}
      style={{ left, top }}
      role="group"
      aria-label={label}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      {children}
      <div className="file-viewer-pdf-note-actions">{actions}</div>
    </div>
  );
}

/** The typed note, edited where its text is drawn: a transparent text box in
 *  the note's own size and colour over the page (the drawn note is hidden
 *  meanwhile), with a small bar of colour, text size, Done and Delete. A click
 *  outside saves it (the layer's pointer-down), Escape cancels, Enter saves,
 *  Shift+Enter breaks the line. */
function MarkupNoteEditor({ note, scale, pageWidth, edit }: { note: NoteDraft; scale: number; pageWidth: number; edit: MarkupEdit }) {
  const t = useT();
  const px = note.size * scale;
  const lines = note.text.split("\n").length;
  // Room for the text as drawn and a few letters more.
  const width = noteWidth({ text: note.text, size: note.size }) * scale + px * 3;
  const height = lines * NOTE_LEADING * px;
  // The canvas puts the first baseline 0.9 em under the row's top, a CSS line
  // 1.0 em: the box sits that much higher, so the typed text lies on the drawn.
  const top = note.at[1] * scale - 0.1 * px;
  const barTop = top - BAR_H - 6 >= 0 ? top - BAR_H - 6 : top + height + 6;
  const left = note.at[0] * scale;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // The viewer's own keys (undo, page steps, Delete, leaving markup) stay out
    // of a note being typed.
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      edit.cancelNote();
    } else if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      if (note.text.trim()) edit.saveNote(note.text);
    }
  };
  return (
    <div
      className="file-viewer-pdf-markup-noteedit"
      role="group"
      aria-label={t("pdfMarkup.noteLabel")}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      <textarea
        autoFocus
        className="file-viewer-pdf-markup-notetext"
        value={note.text}
        rows={lines}
        wrap="off"
        spellCheck={false}
        maxLength={2000}
        placeholder={t("mobile.markup.notePlaceholder")}
        aria-label={t("mobile.markup.notePlaceholder")}
        style={{ left, top, width, height, color: INK[note.color], fontFamily: "Helvetica, Arial, sans-serif", fontSize: px, lineHeight: NOTE_LEADING }}
        onFocus={(event) => event.target.setSelectionRange(event.target.value.length, event.target.value.length)}
        onChange={(event) => edit.editNote(event.target.value)}
      />
      <div
        className="context-menu file-viewer-pdf-markup-selbar file-viewer-pdf-markup-notebar"
        role="toolbar"
        aria-label={t("pdfMarkup.noteLabel")}
        style={{ left: Math.max(0, Math.min(left, pageWidth * scale - 330)), top: barTop }}
      >
        {/* The note's colour — the prompt names it unless black. */}
        <span className="file-viewer-pdf-markup-colors" role="group" aria-label={t("mobile.markup.noteColor")}>
          <SwatchButtons colors={colorsFor("text", "pen")} chosen={note.color} onPick={edit.editNoteColor} />
        </span>
        <button
          type="button"
          className="file-viewer-zoom-btn file-viewer-zoom-text"
          title={t("pdfMarkup.noteSmaller")}
          aria-label={t("pdfMarkup.noteSmaller")}
          onClick={() => edit.sizeNote(-1)}
        >
          A−
        </button>
        <button
          type="button"
          className="file-viewer-zoom-btn file-viewer-zoom-text"
          title={t("pdfMarkup.noteLarger")}
          aria-label={t("pdfMarkup.noteLarger")}
          onClick={() => edit.sizeNote(1)}
        >
          A+
        </button>
        <button
          type="button"
          className="file-viewer-zoom-btn file-viewer-zoom-text"
          onClick={() => edit.saveNote(note.text)}
          disabled={!note.text.trim()}
        >
          {t("mobile.markup.noteDone")}
        </button>
        {note.mark !== null && (
          <button type="button" className="file-viewer-zoom-btn file-viewer-zoom-text file-viewer-pdf-note-del" onClick={() => edit.saveNote(null)}>
            {t("mobile.markup.noteDelete")}
          </button>
        )}
        <UntestedTag id="desktop.markup.notes" />
      </div>
    </div>
  );
}

/** A selected mark's comment, typed in a card under the mark — the note
 *  card's chrome. One line: Enter saves, Escape lets it be. */
function MarkupCommentEditor({
  comment,
  mark,
  scale,
  pageWidth,
  edit,
}: {
  comment: CommentDraft;
  mark: Mark;
  scale: number;
  pageWidth: number;
  edit: MarkupEdit;
}) {
  const t = useT();
  const [x, y, , h] = markBox(mark);
  const had = mark.kind !== "text" && !!mark.comment;
  return (
    <MarkupCard
      kind="comment"
      label={t("mobile.markup.comment")}
      left={Math.max(0, Math.min(x * scale, pageWidth * scale - CARD_W))}
      top={(y + h) * scale + 6}
      onEscape={edit.cancelComment}
      onEnter={() => edit.saveComment(comment.text)}
      actions={
        <>
          <button
            type="button"
            className="file-viewer-zoom-btn file-viewer-zoom-text"
            onClick={() => edit.saveComment(comment.text)}
            disabled={!comment.text.trim() && !had}
          >
            {t("mobile.markup.commentSave")}
          </button>
          <button type="button" className="file-viewer-zoom-btn file-viewer-zoom-text" onClick={edit.cancelComment}>
            {t("mobile.markup.noteCancel")}
          </button>
          {had && (
            <button
              type="button"
              className="file-viewer-zoom-btn file-viewer-zoom-text file-viewer-pdf-note-del"
              onClick={() => edit.saveComment(null)}
            >
              {t("mobile.markup.commentRemove")}
            </button>
          )}
        </>
      }
    >
      <textarea
        autoFocus
        className="file-viewer-pdf-note-text"
        value={comment.text}
        rows={2}
        maxLength={MAX_COMMENT}
        placeholder={t("mobile.markup.commentPlaceholder")}
        aria-label={t("mobile.markup.commentPlaceholder")}
        onChange={(event) => edit.editComment(event.target.value)}
      />
    </MarkupCard>
  );
}
