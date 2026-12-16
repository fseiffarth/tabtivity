/**
 * The phone's drawing feel (`MarkupView`, `docs/pdf_handwriting_feel_plan.md`
 * §B): a stroke goes through the stroke builder and shows in flight on the
 * page's wet canvas — sized as the layer while it draws, wiped at lift as the
 * stroke lands on the layer, given back when marking ends; a cancelled stroke
 * keeps nothing; the pen's options pick its kind in one row and favourites
 * carry the tip; Eraser returns gives the pen back after one rub, while a
 * ring shows the eraser's reach; two fingers tapped twice undo, three redo,
 * with a toast — not when they moved.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetPhoneMarkups } from "../helpers/phoneMarkupsFake";

import { EMPTY_LAYER, addMark, type InkMark, type Layer } from "../../../mobile-web/src/markup/layer";
import { readPenPrefs } from "../../../mobile-web/src/markup/pen";

const store = vi.hoisted(() => ({
  loadLayer: vi.fn(),
  saveLayer: vi.fn(async (..._args: unknown[]) => ({ status: "saved", stamp: 2 })),
  clearLayer: vi.fn(async () => true),
  moveLayer: vi.fn(async () => true),
}));
vi.mock("../../../mobile-web/src/markup/store", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/markup/store")>()),
  ...store,
  ...(await import("../helpers/phoneMarkupsFake")).legacyStoreBridge(store),
}));
// The file's markup object, on an in-memory host (`phoneMarkupsFake.ts`).
vi.mock("../../../mobile-web/src/api", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/api")>()),
  ...(await import("../helpers/phoneMarkupsFake")).markupApiFakes(),
}));

import { MarkupView } from "../../../mobile-web/src/components/MarkupView";

const PICTURE = { name: "20261001-120000-plot.png", original: "plot.png", kind: "image/png", size: 4_000, modified: 1_790_000_000 };
const LAYER = addMark(EMPTY_LAYER, 1, [800, 600], { kind: "ink", color: "red", width: 2, points: [[10, 10, 0.5], [40, 30, 0.5]] });
/** The picture is 336 CSS pixels wide here: 800 / 336 page units a pixel. */
const px = (units: number) => units * 336 / 800;

/** Every 2D context call per canvas — jsdom draws nothing, so a recording
 * context stands in, one per canvas. */
type Call = [string, ...unknown[]];
const contexts = new WeakMap<HTMLCanvasElement, { calls: Call[]; ctx: unknown }>();
function recorder(canvas: HTMLCanvasElement) {
  let entry = contexts.get(canvas);
  if (!entry) {
    const calls: Call[] = [];
    const state: Record<string | symbol, unknown> = { canvas, globalAlpha: 1, lineWidth: 1 };
    const ctx = new Proxy(state, {
      get: (target, key) => (key in target ? target[key] : (...args: unknown[]) => { calls.push([String(key), ...args]); }),
      set: (target, key, value) => { target[key] = value; return true; },
    });
    entry = { calls, ctx };
    contexts.set(canvas, entry);
  }
  return entry;
}
const callsOf = (canvas: Element) => recorder(canvas as HTMLCanvasElement).calls;

const lastSaved = () => {
  const calls = store.saveLayer.mock.calls as unknown as [string, Layer][];
  return calls[calls.length - 1]?.[1];
};
const lastMarks = () => lastSaved()?.pages[1]?.marks ?? [];

function showPicture() {
  const image = screen.getByAltText("plot.png") as HTMLImageElement;
  Object.defineProperty(image, "naturalWidth", { value: 800 });
  Object.defineProperty(image, "naturalHeight", { value: 600 });
  fireEvent.load(image);
}

async function open(layer: Layer | null = null, past?: Layer[], reader?: { actions: null }) {
  store.loadLayer.mockResolvedValue(layer && { layer, fingerprint: { size: PICTURE.size, modified: PICTURE.modified }, saved: 1, past });
  store.saveLayer.mockClear();
  const view = render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={() => "sent"} onClose={() => {}} reader={reader} />);
  showPicture();
  await waitFor(() => expect(store.loadLayer).toHaveBeenCalled());
  await act(async () => {});
  const q = (selector: string) => view.container.querySelector(selector)!;
  return { layer: q(".markup-page-layer") as HTMLCanvasElement, wet: q(".markup-page-wet") as HTMLCanvasElement, scroller: q(".markup-scroller") as HTMLElement, ring: q(".markup-eraser-ring") as HTMLElement };
}

/** Lets a frame or two pass (`WetInk` paints once per frame). */
const frames = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });

beforeEach(() => {
  resetPhoneMarkups();
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 })));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return recorder(this).ctx as never;
  } as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("MarkupView · the stroke in flight", () => {
  it("draws a jittery stroke steadied, in flight on the wet canvas, and keeps it at lift", async () => {
    const { layer, wet } = await open();
    expect(wet.width).toBe(0);
    // A mouse's wobble of ±2 units around a straight line.
    const raw: [number, number][] = Array.from({ length: 41 }, (_, i) => [100 + i * 10, i === 0 || i === 40 ? 300 : 300 + (i % 2 ? 2 : -2)]);
    const init = { pointerId: 1, pointerType: "mouse" };
    fireEvent.pointerDown(layer, { ...init, clientX: px(raw[0][0]), clientY: px(raw[0][1]) });
    for (const [x, y] of raw.slice(1)) fireEvent.pointerMove(layer, { ...init, clientX: px(x), clientY: px(y) });
    await frames();
    // In flight: the wet canvas is sized as the page's layer will be (the
    // empty page's layer holds no pixels until the stroke lands) and draws the
    // stroke; nothing is kept yet.
    expect(layer.width).toBe(0);
    expect(wet.width).toBe(336);
    expect(wet.height).toBe(252);
    expect(callsOf(wet).some(([name]) => name === "stroke")).toBe(true);
    expect(lastMarks()).toEqual([]);
    const wetBefore = callsOf(wet).length;
    const layerBefore = callsOf(layer).length;
    fireEvent.pointerUp(layer, { ...init, clientX: px(500), clientY: px(300) });
    // At lift the layer gets its pixels, draws the stroke and the wet canvas is wiped.
    expect(layer.width).toBe(wet.width);
    expect(callsOf(layer).slice(layerBefore).some(([name]) => name === "stroke")).toBe(true);
    expect(callsOf(wet).slice(wetBefore).some(([name]) => name === "clearRect")).toBe(true);
    await waitFor(() => expect(lastMarks()).toHaveLength(1));
    const mark = lastMarks()[0] as InkMark;
    expect(mark).toMatchObject({ kind: "ink", color: "red" });
    expect(mark.style).toBeUndefined();
    // From its first sample to its last, steadied: no point as far off the
    // line as the wobble.
    expect(mark.points[0].slice(0, 2)).toEqual([100, 300]);
    expect(mark.points[mark.points.length - 1].slice(0, 2)).toEqual([500, 300]);
    expect(Math.max(...mark.points.map(([, y]) => Math.abs(y - 300)))).toBeLessThan(2);
    // The fountain pen (the default tip) for a mouse: pressures within its band.
    for (const [, , p] of mark.points) expect(p).toBeGreaterThan(0);
    for (const [, , p] of mark.points) expect(p).toBeLessThanOrEqual(0.65);
  });

  it("keeps nothing of a stroke the browser cancelled, and wipes it", async () => {
    const { layer, wet } = await open(LAYER);
    const init = { pointerId: 1, pointerType: "touch", width: 8, height: 8 };
    fireEvent.pointerDown(layer, { ...init, clientX: px(100), clientY: px(100) });
    fireEvent.pointerMove(layer, { ...init, clientX: px(200), clientY: px(150) });
    await frames();
    const before = callsOf(wet).length;
    fireEvent.pointerCancel(layer, { ...init, clientX: px(200), clientY: px(150) });
    expect(callsOf(wet).slice(before).some(([name]) => name === "clearRect")).toBe(true);
    await act(async () => {});
    expect(store.saveLayer).not.toHaveBeenCalled();
  });

  it("gives the wet canvas back when marking ends", async () => {
    const { layer, wet } = await open(null, undefined, { actions: null });
    const init = { pointerId: 2, pointerType: "pen", pressure: 0.6 };
    fireEvent.pointerDown(layer, { ...init, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(layer, { ...init, clientX: 60, clientY: 40 });
    fireEvent.pointerUp(layer, { ...init, clientX: 60, clientY: 40 });
    expect(wet.width).toBe(layer.width);
    await waitFor(() => expect(lastMarks()).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("toolbar")).toBeNull();
    expect(wet.width).toBe(0);
    expect(wet.height).toBe(0);
  });
});

describe("MarkupView · pen kinds and the eraser", () => {
  it("picks the pen's kind in one row, and a favourite carries its tip", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Pen" }));
    const kinds = () => within(screen.getByRole("group", { name: "Pen" }));
    expect(kinds().getAllByRole("button").map((button) => button.textContent)).toEqual(["Ballpoint", "Fountain pen", "Brush pen", "Dashed", "Arrow"]);
    expect(kinds().getByRole("button", { name: "Fountain pen" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(kinds().getByRole("button", { name: "Brush pen" }));
    expect(readPenPrefs()).toMatchObject({ tool: "ink", style: "pen", tip: "brush" });
    // Saved, it takes the place of the red pen saved without a tip (`savePreset`).
    fireEvent.click(screen.getByRole("button", { name: "Save as favourite" }));
    expect(readPenPrefs().presets).toHaveLength(4);
    expect(readPenPrefs().presets[3]).toMatchObject({ tool: "ink", color: "red", style: "pen", tip: "brush" });
    expect(screen.getByRole("button", { name: "Favourite 4 · Brush pen" })).toBeTruthy();
    // Dashed keeps the tip for later.
    fireEvent.click(kinds().getByRole("button", { name: "Dashed" }));
    expect(readPenPrefs()).toMatchObject({ style: "dashed", tip: "brush" });
    expect(kinds().getByRole("button", { name: "Brush pen" }).getAttribute("aria-pressed")).toBe("false");
    // The favourite arms its tip again.
    fireEvent.click(screen.getByRole("button", { name: "Favourite 4 · Brush pen" }));
    expect(readPenPrefs()).toMatchObject({ tool: "ink", style: "pen", tip: "brush" });
  });

  it("gives the pen back after one rub with Eraser returns on, a ring showing its reach meanwhile", async () => {
    const { layer, ring } = await open(LAYER);
    fireEvent.click(screen.getByRole("button", { name: "Eraser" }));
    fireEvent.click(screen.getByRole("button", { name: "Eraser" }));
    const returns = within(screen.getByRole("group", { name: "Eraser: options" })).getByRole("switch", { name: /Return to the pen after erasing/ });
    expect(returns.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(returns);
    expect(readPenPrefs()).toMatchObject({ tool: "eraser", eraserReturns: true });
    fireEvent.click(screen.getByRole("button", { name: "Eraser" }));
    expect(ring.hidden).toBe(true);
    const init = { pointerId: 1, pointerType: "mouse" };
    fireEvent.pointerDown(layer, { ...init, clientX: px(5), clientY: px(20) });
    expect(ring.hidden).toBe(false);
    expect(ring.style.width).toBe("24px");
    fireEvent.pointerMove(layer, { ...init, clientX: px(45), clientY: px(20) });
    expect(ring.style.transform).toMatch(/^translate\(/);
    fireEvent.pointerUp(layer, { ...init, clientX: px(45), clientY: px(20) });
    expect(ring.hidden).toBe(true);
    await waitFor(() => expect(lastSaved()?.pages).toEqual({}));
    expect(readPenPrefs().tool).toBe("ink");
  });
});

describe("MarkupView · double taps", () => {
  const touch = (id: number, dx = 0) => ({ identifier: id, clientX: 100 + id * 30 + dx, clientY: 200 });
  /** `count` fingers tapped twice on the pages; `moveBy` moves them first. */
  function doubleTap(scroller: Element, count: number, moveBy = 0) {
    for (let round = 0; round < 2; round++) {
      const down: ReturnType<typeof touch>[] = [];
      for (let i = 0; i < count; i++) {
        const finger = touch(round * 10 + i);
        down.push(finger);
        fireEvent.touchStart(scroller, { touches: [...down], changedTouches: [finger] });
      }
      if (moveBy) {
        const moved = down.map((finger) => ({ ...finger, clientX: finger.clientX + moveBy }));
        fireEvent.touchMove(scroller, { touches: moved, changedTouches: moved });
      }
      down.forEach((finger, i) => fireEvent.touchEnd(scroller, { touches: down.slice(i + 1), changedTouches: [finger] }));
    }
  }

  it("undoes on two fingers tapped twice and redoes on three, saying so", async () => {
    const { scroller } = await open(LAYER, [EMPTY_LAYER]);
    await waitFor(() => expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(false));
    doubleTap(scroller, 2);
    await waitFor(() => expect(lastSaved()).toEqual(EMPTY_LAYER));
    expect(screen.getByText("Undo draw · page 1").closest("p")!.getAttribute("role")).toBe("status");
    doubleTap(scroller, 3);
    await waitFor(() => expect(lastSaved()).toEqual(LAYER));
    expect(screen.getByText("Redo draw · page 1")).toBeTruthy();
  });

  it("leaves the layer alone while a note is being written", async () => {
    const { layer, scroller } = await open(LAYER, [EMPTY_LAYER]);
    await waitFor(() => expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Text note" }));
    const init = { pointerId: 1, pointerType: "mouse" };
    fireEvent.pointerDown(layer, { ...init, clientX: px(300), clientY: px(300) });
    fireEvent.pointerUp(layer, { ...init, clientX: px(300), clientY: px(300) });
    expect(screen.getByRole("textbox")).toBeTruthy();
    doubleTap(scroller, 2);
    await act(async () => {});
    expect(store.saveLayer).not.toHaveBeenCalled();
    expect(screen.queryByText(/^Undo draw/)).toBeNull();
  });

  it("does nothing for fingers that moved", async () => {
    const { scroller } = await open(LAYER, [EMPTY_LAYER]);
    await waitFor(() => expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(false));
    doubleTap(scroller, 2, 30);
    await act(async () => {});
    expect(store.saveLayer).not.toHaveBeenCalled();
    expect(screen.queryByText(/^Undo draw/)).toBeNull();
  });
});
