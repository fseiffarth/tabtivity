/**
 * The desktop markup layer (`PdfMarkupLayer`): a pointer on the page becomes a
 * mark in the page's own units — its points after `/Rotate`, what the phone
 * draws in and the backend bakes from — whatever the viewer's zoom.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfMarkupLayer, WET_LINGER_MS } from "../../components/embed/pdf/PdfMarkupLayer";
import type { MarkupEdit } from "../../components/embed/pdf/usePdfMarkup";
import { EMPTY_LAYER, addMark, eraseAt, moveMarks, pagePoint, type InkMark, type Layer, type TextMark } from "../../../mobile-web/src/markup/layer";
import { DEFAULT_PEN_PREFS, SNAP_HOLD_MS } from "../../../mobile-web/src/markup/pen";

const SIZE: [number, number] = [600, 800];

function stubEdit(over: Partial<MarkupEdit> = {}, base: Layer = EMPTY_LAYER): MarkupEdit {
  return {
    layer: base,
    base,
    showSent: true,
    tool: "box",
    color: "yellow",
    pen: DEFAULT_PEN_PREFS,
    busy: false,
    note: null,
    add: vi.fn(() => true),
    scratch: vi.fn(),
    commit: vi.fn(),
    erased: vi.fn(),
    openNote: vi.fn(),
    editNote: vi.fn(),
    saveNote: vi.fn(),
    cancelNote: vi.fn(),
    addAll: vi.fn(() => true),
    editNoteColor: vi.fn(),
    text: () => undefined,
    wantText: vi.fn(),
    selection: null,
    spot: null,
    select: vi.fn(),
    clearSelection: vi.fn(),
    commitSelection: vi.fn(),
    restyleSelection: vi.fn(),
    deleteSelection: vi.fn(),
    copySelection: vi.fn(),
    canComment: false,
    openComment: vi.fn(),
    comment: null,
    editComment: vi.fn(),
    saveComment: vi.fn(),
    cancelComment: vi.fn(),
    sizeNote: vi.fn(),
    editSelected: vi.fn(() => false),
    holding: vi.fn(),
    pageSize: vi.fn(),
    ...over,
  };
}

/** The layer as laid out at `scale`, 10 px from the left, 20 from the top. */
function mount(scale: number, edit: MarkupEdit) {
  const { container } = render(<PdfMarkupLayer n={1} size={SIZE} scale={scale} edit={edit} />);
  const layer = container.querySelector(".file-viewer-pdf-markup-layer") as HTMLDivElement;
  layer.getBoundingClientRect = () =>
    ({ left: 10, top: 20, width: SIZE[0] * scale, height: SIZE[1] * scale, right: 0, bottom: 0, x: 10, y: 20, toJSON() {} }) as DOMRect;
  /** A client point over page point (x, y). */
  const at = (x: number, y: number) => ({ clientX: 10 + x * scale, clientY: 20 + y * scale });
  return { layer, at };
}

// jsdom has no 2D canvas; the drawing itself is the phone's `rasterize.ts`.
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("pagePoint", () => {
  it("maps the same page point at any zoom and keeps it on the page", () => {
    const box1 = { left: 10, top: 20, width: 600, height: 800 };
    const box2 = { left: 10, top: 20, width: 1200, height: 1600 };
    expect(pagePoint(box1, SIZE, 1, 310, 420)).toEqual([300, 400]);
    expect(pagePoint(box2, SIZE, 2, 610, 820)).toEqual([300, 400]);
    expect(pagePoint(box1, SIZE, 1, -50, 5_000)).toEqual([0, 800]);
    // No layout yet (a zero box): the viewer's scale stands in.
    expect(pagePoint({ left: 0, top: 0, width: 0, height: 0 }, SIZE, 2, 200, 100)).toEqual([100, 50]);
  });
});

describe("PdfMarkupLayer", () => {
  it.each([1, 2.5])("draws a highlighter box in page units at %sx", (scale) => {
    const edit = stubEdit();
    const { layer, at } = mount(scale, edit);
    fireEvent.pointerDown(layer, { pointerId: 1, pointerType: "mouse", button: 0, ...at(100, 100) });
    fireEvent.pointerMove(layer, { pointerId: 1, pointerType: "mouse", ...at(160, 130) });
    fireEvent.pointerUp(layer, { pointerId: 1, pointerType: "mouse", ...at(200, 150) });
    expect(edit.add).toHaveBeenCalledWith(1, SIZE, { kind: "box", color: "yellow", rect: [100, 100, 100, 50] });
  });

  it.each([1, 2])("draws a pen stroke in page units at %sx", (scale) => {
    const edit = stubEdit({ tool: "ink", color: "red" });
    const { layer, at } = mount(scale, edit);
    fireEvent.pointerDown(layer, { pointerId: 1, pointerType: "mouse", button: 0, ...at(50, 60) });
    fireEvent.pointerMove(layer, { pointerId: 1, pointerType: "mouse", ...at(120, 60) });
    fireEvent.pointerUp(layer, { pointerId: 1, pointerType: "mouse", ...at(120, 60) });
    const [n, size, mark] = (edit.add as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(n).toBe(1);
    expect(size).toEqual(SIZE);
    expect(mark.kind).toBe("ink");
    // The stabilised stroke starts and ends on the real samples; a mouse under
    // the fountain pen (the default tip) swells a little and tapers its ends.
    expect(mark.points[0].slice(0, 2)).toEqual([50, 60]);
    expect(mark.points[mark.points.length - 1].slice(0, 2)).toEqual([120, 60]);
    for (const [, , p] of mark.points) {
      expect(p).toBeGreaterThan(0.2);
      expect(p).toBeLessThanOrEqual(0.65);
    }
  });

  it("draws the ballpoint at one even width", () => {
    const edit = stubEdit({ tool: "ink", color: "red", pen: { ...DEFAULT_PEN_PREFS, tip: "ball" } });
    const { layer, at } = mount(1, edit);
    fireEvent.pointerDown(layer, { pointerId: 1, pointerType: "mouse", button: 0, ...at(50, 60) });
    fireEvent.pointerMove(layer, { pointerId: 1, pointerType: "mouse", ...at(90, 70) });
    fireEvent.pointerUp(layer, { pointerId: 1, pointerType: "mouse", ...at(120, 60) });
    const [, , mark] = (edit.add as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(mark.points[0]).toEqual([50, 60, 0.5]);
    expect(mark.points[mark.points.length - 1]).toEqual([120, 60, 0.5]);
    expect(mark.points.every((p: number[]) => p[2] === 0.5)).toBe(true);
  });

  it("paints the committed marks once while a box is dragged, then from a copy", () => {
    const calls: Record<string, number> = {};
    const ctx = new Proxy({}, {
      get: (_target, name: string) => {
        if (name === "canvas") return undefined;
        return (...args: unknown[]) => {
          if (name === "drawImage") expect(args[0]).toBeInstanceOf(HTMLCanvasElement);
          calls[name] = (calls[name] ?? 0) + 1;
        };
      },
      set: () => true,
    }) as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
    const base = addMark(EMPTY_LAYER, 1, SIZE, { kind: "box", color: "red", rect: [300, 300, 50, 50] });
    const edit = stubEdit({}, base);
    const { layer, at } = mount(1, edit);
    fireEvent.pointerDown(layer, { pointerId: 1, pointerType: "mouse", button: 0, ...at(100, 100) });
    for (const x of [120, 140, 160, 180]) fireEvent.pointerMove(layer, { pointerId: 1, pointerType: "mouse", ...at(x, 130) });
    // Each move repaints from the copy of the committed marks.
    expect(calls.drawImage ?? 0).toBeGreaterThanOrEqual(4);
  });

  it.each(["a move", "the eraser"])("repaints %s over a copy of the marks below the first it changes, and gives the copy back after", (gesture) => {
    const calls = new Map<HTMLCanvasElement, string[]>();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      const log: string[] = [];
      calls.set(this, log);
      return new Proxy({}, {
        get: (_target, name: string) => (...args: unknown[]) => { log.push(args.length ? `${name}(${args.length})` : name); },
        set: () => true,
      }) as never;
    } as never);
    let base = EMPTY_LAYER;
    for (let i = 0; i < 4; i++) base = addMark(base, 1, SIZE, { kind: "box", color: "yellow", rect: [100 + 120 * i, 100, 100, 50] });
    const scratch = gesture === "a move" ? moveMarks(base, 1, [2], 10, 10) : eraseAt(base, 1, 360, 120, 4, { whole: true });
    const { rerender, container } = render(<PdfMarkupLayer n={1} size={SIZE} scale={1} edit={stubEdit({ layer: scratch }, base)} />);
    const copies = () => [...calls.keys()].filter((canvas) => canvas.className === "");
    // The first two boxes sit in the copy; the main canvas draws the rest over it.
    expect(copies()).toHaveLength(1);
    expect(calls.get(copies()[0])!.filter((c) => c === "fillRect(4)")).toHaveLength(2);
    const main = container.querySelector("canvas") as HTMLCanvasElement;
    expect(calls.get(main)).toContain("drawImage(3)");
    expect(calls.get(main)!.filter((c) => c === "fillRect(4)")).toHaveLength(gesture === "a move" ? 2 : 1);
    expect(copies()[0].width).toBeGreaterThan(0);
    // The gesture over (the scratch layer is the base), the copy's store goes.
    rerender(<PdfMarkupLayer n={1} size={SIZE} scale={1} edit={stubEdit({ layer: scratch, base: scratch }, scratch)} />);
    expect(copies()[0].width).toBe(0);
  });

  describe("the stroke in flight (wet ink)", () => {
    /** Every canvas's calls in one log, each tagged by its canvas: `main` (the
     *  layer canvas), `wet`, or `copy` (the committed marks' copy). */
    function recordCanvases() {
      const log: string[] = [];
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
        const tag = () =>
          this.classList.contains("file-viewer-pdf-markup-wet") ? "wet" : this.classList.contains("file-viewer-pdf-markup-canvas") ? "main" : "copy";
        return new Proxy({}, {
          get: (_target, name: string) => (...args: unknown[]) => { log.push(`${tag()}:${name === "setLineDash" ? `dash(${args[0]})` : name}`); },
          set: () => true,
        }) as never;
      } as never);
      return log;
    }
    /** Animation frames, run by hand (`tick`). */
    function frames() {
      const queue = new Map<number, FrameRequestCallback>();
      let next = 1;
      vi.stubGlobal("requestAnimationFrame", (paint: FrameRequestCallback) => {
        queue.set(next, paint);
        return next++;
      });
      vi.stubGlobal("cancelAnimationFrame", (id: number) => queue.delete(id));
      return () => {
        const due = [...queue.values()];
        queue.clear();
        for (const paint of due) paint(0);
      };
    }
    const count = (log: readonly string[], entry: string) => log.filter((e) => e === entry).length;
    const lastOf = (log: readonly string[], canvas: string) => log.map((e) => e.startsWith(`${canvas}:`)).lastIndexOf(true);
    const wetOf = (layer: HTMLElement) => layer.querySelector(".file-viewer-pdf-markup-wet") as HTMLCanvasElement;
    const mouse = { pointerId: 1, pointerType: "mouse" };
    const added = (edit: MarkupEdit) => (edit.add as ReturnType<typeof vi.fn>).mock.calls[0]?.[2] as InkMark | undefined;
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    });

    it("draws a styled stroke on the wet canvas once per frame, never through the layer canvas", () => {
      const log = recordCanvases();
      const tick = frames();
      const edit = stubEdit({ tool: "ink", color: "red", pen: { ...DEFAULT_PEN_PREFS, style: "dashed", snap: false } });
      const { layer, at } = mount(1, edit);
      const wet = wetOf(layer);
      // No backing store at rest; the layer canvas's size while drawing.
      expect([wet.width, wet.height]).toEqual([0, 0]);
      const mainBefore = log.filter((e) => e.startsWith("main:")).length;
      fireEvent.pointerDown(layer, { ...mouse, button: 0, ...at(50, 60) });
      expect([wet.width, wet.height]).toEqual([600, 800]);
      for (const x of [70, 90, 110]) fireEvent.pointerMove(layer, { ...mouse, ...at(x, 60) });
      // Three moves, one frame: the stroke drawn once, as one dashed path.
      expect(count(log, "wet:translate")).toBe(0);
      tick();
      expect(count(log, "wet:translate")).toBe(1);
      expect(log.some((e) => e.startsWith("wet:dash("))).toBe(true);
      for (const x of [130, 150]) fireEvent.pointerMove(layer, { ...mouse, ...at(x, 60) });
      tick();
      expect(count(log, "wet:translate")).toBe(2);
      // No React preview: the layer canvas was not repainted per move.
      expect(log.filter((e) => e.startsWith("main:")).length).toBe(mainBefore);
      fireEvent.pointerUp(layer, { ...mouse, ...at(150, 60) });
      const mark = added(edit)!;
      expect(mark.style).toBe("dashed");
      expect(mark.points[0]).toEqual([50, 60, 0.5]);
      expect(mark.points[mark.points.length - 1]).toEqual([150, 60, 0.5]);
    });

    it("clears the wet stroke only after the layer canvas painted the kept one, then gives the canvas back", () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const log = recordCanvases();
      const tick = frames();
      const pen = { ...DEFAULT_PEN_PREFS, tool: "highlight" as const, straight: false, snap: false };
      const edit = stubEdit({ tool: "highlight", color: "yellow", pen });
      const { container, rerender } = render(<PdfMarkupLayer n={1} size={SIZE} scale={1} edit={edit} />);
      const layer = container.querySelector(".file-viewer-pdf-markup-layer") as HTMLDivElement;
      layer.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 800, right: 600, bottom: 800, x: 0, y: 0, toJSON() {} }) as DOMRect;
      const wet = wetOf(layer);
      fireEvent.pointerDown(layer, { ...mouse, button: 0, clientX: 100, clientY: 100 });
      for (const x of [130, 160, 190]) fireEvent.pointerMove(layer, { ...mouse, clientX: x, clientY: 104 });
      tick();
      fireEvent.pointerUp(layer, { ...mouse, clientX: 200, clientY: 104 });
      const mark = added(edit)!;
      expect(mark.style).toBe("marker");
      // At the lift the kept stroke is drawn on the wet canvas at once, and stays.
      expect(log[lastOf(log, "wet")]).toBe("wet:restore");
      const committed = addMark(EMPTY_LAYER, 1, SIZE, mark);
      const lifted = log.length;
      rerender(<PdfMarkupLayer n={1} size={SIZE} scale={1} edit={stubEdit({ tool: "highlight", color: "yellow", pen }, committed)} />);
      // The layer canvas paints the stroke, then — in the same effect — the wet one goes.
      const after = log.slice(lifted);
      expect(after.some((e) => e.startsWith("main:"))).toBe(true);
      expect(after[after.length - 1]).toBe("wet:clearRect");
      expect(lastOf(after, "main")).toBeLessThan(after.length - 1);
      // Held a moment for the next stroke, then 0 × 0.
      expect(wet.width).toBe(600);
      act(() => vi.advanceTimersByTime(WET_LINGER_MS));
      expect([wet.width, wet.height]).toEqual([0, 0]);
    });

    it("clears the wet stroke within two frames if no paint of the layer comes, and at once if the layer is full", () => {
      const log = recordCanvases();
      const tick = frames();
      const edit = stubEdit({ tool: "ink", pen: { ...DEFAULT_PEN_PREFS, snap: false } });
      const { layer, at } = mount(1, edit);
      fireEvent.pointerDown(layer, { ...mouse, button: 0, ...at(50, 60) });
      fireEvent.pointerMove(layer, { ...mouse, ...at(90, 60) });
      fireEvent.pointerUp(layer, { ...mouse, ...at(120, 60) });
      expect(log[lastOf(log, "wet")]).toBe("wet:restore");
      tick();
      expect(log[lastOf(log, "wet")]).toBe("wet:restore");
      tick();
      expect(log[lastOf(log, "wet")]).toBe("wet:clearRect");
      cleanup();
      const full = stubEdit({ tool: "ink", pen: { ...DEFAULT_PEN_PREFS, snap: false }, add: vi.fn(() => false) });
      const again = mount(1, full);
      fireEvent.pointerDown(again.layer, { ...mouse, button: 0, ...again.at(50, 60) });
      fireEvent.pointerMove(again.layer, { ...mouse, ...again.at(90, 60) });
      fireEvent.pointerUp(again.layer, { ...mouse, ...again.at(120, 60) });
      expect(log[lastOf(log, "wet")]).toBe("wet:clearRect");
    });

    it("adds nothing on pointercancel and clears the wet canvas", () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const log = recordCanvases();
      const tick = frames();
      const edit = stubEdit({ tool: "ink" });
      const { layer, at } = mount(1, edit);
      fireEvent.pointerDown(layer, { ...mouse, button: 0, ...at(50, 60) });
      fireEvent.pointerMove(layer, { ...mouse, ...at(90, 70) });
      tick();
      expect(count(log, "wet:translate")).toBe(1);
      fireEvent.pointerCancel(layer, { ...mouse, ...at(90, 70) });
      expect(edit.add).not.toHaveBeenCalled();
      expect(log[lastOf(log, "wet")]).toBe("wet:clearRect");
      // Nothing waits for a frame either.
      tick();
      expect(count(log, "wet:translate")).toBe(1);
      act(() => vi.advanceTimersByTime(WET_LINGER_MS));
      expect(wetOf(layer).width).toBe(0);
    });

    it("commits a tap as one dot", () => {
      const edit = stubEdit({ tool: "ink" });
      const { layer, at } = mount(1, edit);
      fireEvent.pointerDown(layer, { ...mouse, button: 0, ...at(200, 300) });
      fireEvent.pointerUp(layer, { ...mouse, ...at(200, 300) });
      expect(added(edit)!.points).toEqual([[200, 300, 0.5]]);
    });

    it("stores a mouse's staircase straighter, ending on its last sample", () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const edit = stubEdit({ tool: "ink", pen: { ...DEFAULT_PEN_PREFS, snap: false } });
      const { layer, at } = mount(1, edit);
      // One pixel right, one down, …: 60 px of diagonal at 125 samples a second.
      const stairs: [number, number][] = [];
      for (let i = 1; i <= 60; i++) stairs.push([100 + i, 100 + i - 1], [100 + i, 100 + i]);
      fireEvent.pointerDown(layer, { ...mouse, button: 0, ...at(100, 100) });
      for (const [x, y] of stairs) {
        vi.advanceTimersByTime(8);
        fireEvent.pointerMove(layer, { ...mouse, ...at(x, y) });
      }
      fireEvent.pointerUp(layer, { ...mouse, ...at(160, 160) });
      const points = added(edit)!.points;
      expect(points[0].slice(0, 2)).toEqual([100, 100]);
      expect(points[points.length - 1].slice(0, 2)).toEqual([160, 160]);
      const length = points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - points[i][0], p[1] - points[i][1]), 0);
      // The raw staircase runs 120 px; the diagonal is 84.9.
      expect(length).toBeLessThan(90);
    });

    it("takes every coalesced sample and only shows the predicted ones", () => {
      const edit = stubEdit({ tool: "ink", pen: { ...DEFAULT_PEN_PREFS, snap: false } });
      const { layer, at } = mount(1, edit);
      const sample = (x: number, y: number) => new PointerEvent("pointermove", { ...mouse, ...at(x, y) });
      fireEvent.pointerDown(layer, { ...mouse, button: 0, ...at(100, 100) });
      fireEvent.pointerMove(layer, {
        ...mouse,
        ...at(140, 100),
        coalescedEvents: [sample(110, 120), sample(120, 140), sample(130, 120), sample(140, 100)],
        predictedEvents: [sample(300, 300)],
      });
      fireEvent.pointerUp(layer, { ...mouse, ...at(140, 100) });
      const points = added(edit)!.points;
      // The V's bottom, seen only in the coalesced samples, is in the stroke
      // (the event's own place lies on the line it started from)…
      expect(Math.max(...points.map((p) => p[1]))).toBeGreaterThan(125);
      // …and the predicted sample is not.
      expect(Math.max(...points.map((p) => p[0]))).toBeLessThanOrEqual(140);
    });

    it("shows a held stroke's shape on the wet canvas and keeps it, without a layer repaint", () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const log = recordCanvases();
      const tick = frames();
      const edit = stubEdit({ tool: "ink" });
      const { layer, at } = mount(1, edit);
      const mainBefore = log.filter((e) => e.startsWith("main:")).length;
      // A rectangle, 200 × 150, drawn round to where it began.
      const corners: [number, number][] = [[100, 100], [300, 100], [300, 250], [100, 250], [100, 100]];
      const path: [number, number][] = [];
      for (let c = 1; c < corners.length; c++) {
        const [x0, y0] = corners[c - 1];
        const [x1, y1] = corners[c];
        for (let s = 1; s <= 20; s++) path.push([x0 + ((x1 - x0) * s) / 20, y0 + ((y1 - y0) * s) / 20]);
      }
      fireEvent.pointerDown(layer, { ...mouse, button: 0, ...at(100, 100) });
      for (const [x, y] of path) {
        act(() => vi.advanceTimersByTime(16));
        fireEvent.pointerMove(layer, { ...mouse, ...at(x, y) });
      }
      tick();
      const drawn = count(log, "wet:translate");
      act(() => vi.advanceTimersByTime(SNAP_HOLD_MS + 20));
      tick();
      // The shape is drawn as the hold snaps it.
      expect(count(log, "wet:translate")).toBe(drawn + 1);
      expect(log.filter((e) => e.startsWith("main:")).length).toBe(mainBefore);
      fireEvent.pointerUp(layer, { ...mouse, ...at(100, 100) });
      const points = added(edit)!.points;
      // Kept as the rectangle: its corners, sharp (doubled), not the drawn curve.
      expect(points.length).toBeLessThan(12);
      for (const [x, y] of corners.slice(0, 4)) {
        expect(points.filter((p) => Math.hypot(p[0] - x, p[1] - y) < 3).length).toBeGreaterThanOrEqual(2);
      }
    });
  });

  it("gives the tool back after an erasing gesture of the eraser, not of a pen's eraser end", () => {
    const base = addMark(EMPTY_LAYER, 1, SIZE, { kind: "box", color: "yellow", rect: [100, 100, 50, 50] });
    for (const [pen, how] of [
      [{ ...DEFAULT_PEN_PREFS, tool: "eraser" as const }, { pointerType: "mouse", button: 0 }],
      [{ ...DEFAULT_PEN_PREFS, tool: "eraser" as const, eraser: "area" as const }, { pointerType: "mouse", button: 0 }],
    ] as const) {
      const edit = stubEdit({ tool: "eraser", pen }, base);
      const { layer, at } = mount(1, edit);
      fireEvent.pointerDown(layer, { pointerId: 1, ...how, ...at(120, 120) });
      fireEvent.pointerUp(layer, { pointerId: 1, ...how, ...at(130, 130) });
      expect(edit.erased).toHaveBeenCalledTimes(1);
      cleanup();
    }
    const inking = stubEdit({ tool: "ink" }, base);
    const { layer, at } = mount(1, inking);
    fireEvent.pointerDown(layer, { pointerId: 1, pointerType: "pen", button: 5, buttons: 32, ...at(120, 120) });
    fireEvent.pointerUp(layer, { pointerId: 1, pointerType: "pen", ...at(120, 120) });
    expect(inking.commit).toHaveBeenCalled();
    expect(inking.erased).not.toHaveBeenCalled();
  });

  describe("dashed outlines, op for op", () => {
    /** The calls and property writes of the canvas context since its last clear. */
    function recordOps() {
      const log: string[] = [];
      const ctx = new Proxy({}, {
        get: (_target, name: string) => (...args: unknown[]) => {
          if (name === "clearRect") log.length = 0;
          else log.push(`${name}(${args.join(",")})`);
        },
        set: (_target, name: string, value: unknown) => {
          log.push(`${name}=${String(value)}`);
          return true;
        },
      }) as unknown as CanvasRenderingContext2D;
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
      return log;
    }

    it("draws the area eraser's rectangle white under dark, dashed", () => {
      const log = recordOps();
      const edit = stubEdit({ tool: "eraser", pen: { ...DEFAULT_PEN_PREFS, eraser: "area" } });
      const { layer, at } = mount(1, edit);
      fireEvent.pointerDown(layer, { pointerId: 1, pointerType: "mouse", button: 0, ...at(100, 100) });
      fireEvent.pointerMove(layer, { pointerId: 1, pointerType: "mouse", ...at(160, 130) });
      expect(log).toEqual([
        "save()", "lineWidth=2", "strokeStyle=white", "strokeRect(100,100,60,30)",
        "setLineDash(4,3)", "lineWidth=1", "strokeStyle=#333", "strokeRect(100,100,60,30)", "restore()",
      ]);
    });

    it("draws the lasso's loop the same way, with round joins", () => {
      const log = recordOps();
      const edit = stubEdit({ tool: "select" });
      const { layer, at } = mount(1, edit);
      fireEvent.pointerDown(layer, { pointerId: 1, pointerType: "mouse", button: 0, ...at(100, 100) });
      for (const [x, y] of [[140, 100], [140, 160]]) fireEvent.pointerMove(layer, { pointerId: 1, pointerType: "mouse", ...at(x, y) });
      const trace = ["beginPath()", "moveTo(100,100)", "lineTo(140,100)", "lineTo(140,160)", "stroke()"];
      expect(log).toEqual([
        "save()", "lineJoin=round", "lineWidth=2", "strokeStyle=white", ...trace,
        "setLineDash(4,3)", "lineWidth=1", "strokeStyle=#333", ...trace, "restore()",
      ]);
    });
  });

  describe("the note and comment cards", () => {
    const draft = (text: string, mark: TextMark | null = null) => ({ n: 1, pageSize: SIZE, at: [40, 70] as [number, number], mark, text, color: "blue" as const, size: 15 });
    const keys = (element: Element, key: string, init: object = {}) => fireEvent.keyDown(element, { key, ...init });

    it("saves a note on Enter, cancels on Escape, and keeps the viewer's keys out", () => {
      const outer = vi.fn();
      const edit = stubEdit({ tool: "text", note: draft("teh") });
      const { container } = render(<div onKeyDown={outer}><PdfMarkupLayer n={1} size={SIZE} scale={1} edit={edit} /></div>);
      const field = container.querySelector(".file-viewer-pdf-markup-notetext")!;
      keys(field, "Enter", { shiftKey: true });
      keys(field, "Enter", { altKey: true });
      expect(edit.saveNote).not.toHaveBeenCalled();
      keys(field, "Enter");
      expect(edit.saveNote).toHaveBeenCalledWith("teh");
      keys(field, "Escape");
      expect(edit.cancelNote).toHaveBeenCalledTimes(1);
      keys(field, "z");
      expect(outer).not.toHaveBeenCalled();
    });

    it("does not save an empty note on Enter, and offers Delete only for an edited one", () => {
      const edit = stubEdit({ tool: "text", note: draft("  ") });
      const { container, rerender } = render(<PdfMarkupLayer n={1} size={SIZE} scale={1} edit={edit} />);
      keys(container.querySelector(".file-viewer-pdf-markup-notetext")!, "Enter");
      expect(edit.saveNote).not.toHaveBeenCalled();
      expect(screen.queryByText("Delete")).toBeNull();
      rerender(<PdfMarkupLayer n={1} size={SIZE} scale={1} edit={stubEdit({ tool: "text", note: draft("x", { kind: "text", color: "blue", at: [40, 70], size: 15, text: "x" }) })} />);
      expect(screen.getByText("Delete")).toBeTruthy();
    });

    it("saves a comment on Enter and cancels it on Escape", () => {
      const base = addMark(EMPTY_LAYER, 1, SIZE, { kind: "box", color: "yellow", rect: [100, 100, 50, 50] });
      const edit = stubEdit({ tool: "select", comment: { n: 1, index: 0, text: "fix this" } }, base);
      const { container } = render(<PdfMarkupLayer n={1} size={SIZE} scale={1} edit={edit} />);
      const field = container.querySelector(".file-viewer-pdf-markup-comment textarea")!;
      keys(field, "Enter", { shiftKey: true });
      expect(edit.saveComment).not.toHaveBeenCalled();
      keys(field, "Enter");
      expect(edit.saveComment).toHaveBeenCalledWith("fix this");
      keys(field, "Escape");
      expect(edit.cancelComment).toHaveBeenCalledTimes(1);
    });
  });

  it("ignores a right or middle button", () => {
    const edit = stubEdit();
    const { layer, at } = mount(1, edit);
    fireEvent.pointerDown(layer, { pointerId: 1, pointerType: "mouse", button: 2, ...at(100, 100) });
    fireEvent.pointerUp(layer, { pointerId: 1, pointerType: "mouse", ...at(200, 200) });
    expect(edit.add).not.toHaveBeenCalled();
  });

  it("opens a note where the note tool clicks, sized to the page", () => {
    const edit = stubEdit({ tool: "text", color: "blue" });
    const { layer, at } = mount(2, edit);
    fireEvent.pointerDown(layer, { pointerId: 1, pointerType: "mouse", button: 0, ...at(40, 70) });
    fireEvent.pointerUp(layer, { pointerId: 1, pointerType: "mouse", ...at(40, 70) });
    expect(edit.openNote).toHaveBeenCalledWith({
      n: 1, pageSize: SIZE, at: [40, 70], mark: null, text: "", color: "blue", size: 15,
    });
  });

  it("erases the whole mark under the eraser in one undo step", () => {
    const base = addMark(EMPTY_LAYER, 1, SIZE, { kind: "box", color: "yellow", rect: [100, 100, 50, 50] });
    const edit = stubEdit({ tool: "eraser" }, base);
    const { layer, at } = mount(1, edit);
    fireEvent.pointerDown(layer, { pointerId: 1, pointerType: "mouse", button: 0, ...at(120, 120) });
    fireEvent.pointerUp(layer, { pointerId: 1, pointerType: "mouse", ...at(120, 120) });
    expect(edit.commit).toHaveBeenCalledWith({ ...base, pages: {} });
  });

  it("erases with a pen's eraser end whatever tool is armed", () => {
    const base = addMark(EMPTY_LAYER, 1, SIZE, { kind: "box", color: "yellow", rect: [100, 100, 50, 50] });
    const edit = stubEdit({ tool: "ink" }, base);
    const { layer, at } = mount(1, edit);
    fireEvent.pointerDown(layer, { pointerId: 1, pointerType: "pen", button: 5, buttons: 32, ...at(120, 120) });
    fireEvent.pointerUp(layer, { pointerId: 1, pointerType: "pen", ...at(120, 120) });
    expect(edit.commit).toHaveBeenCalledWith({ ...base, pages: {} });
    expect(edit.add).not.toHaveBeenCalled();
  });

  it("draws nothing while a Submit uploads", () => {
    const edit = stubEdit({ busy: true });
    const { layer, at } = mount(1, edit);
    fireEvent.pointerDown(layer, { pointerId: 1, pointerType: "mouse", button: 0, ...at(100, 100) });
    fireEvent.pointerUp(layer, { pointerId: 1, pointerType: "mouse", ...at(200, 150) });
    expect(edit.add).not.toHaveBeenCalled();
  });
});
