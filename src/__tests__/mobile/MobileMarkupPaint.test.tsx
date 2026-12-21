/**
 * What a page's layer canvas repaints (`MarkupView`'s `LayerCanvas`,
 * `markup/layerPaint.ts`; `docs/markup_usability_plan.md` Step 3 item 14): a
 * stroke that lifted paints nothing twice, a note or paste appended after the
 * painted marks draws only itself, and a page with no marks holds no pixels
 * (0 × 0) until its first mark.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetPhoneMarkups } from "../helpers/phoneMarkupsFake";

import { EMPTY_LAYER, addMark, type Layer, type Mark, type PageLayer } from "../../../mobile-web/src/markup/layer";
import { planPaint, sameMarks } from "../../../mobile-web/src/markup/layerPaint";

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

const INK: Mark = { kind: "ink", color: "red", width: 2, points: [[10, 10, 0.5], [40, 30, 0.5]] };
const BOX: Mark = { kind: "box", color: "yellow", rect: [100, 100, 50, 20] };
const page = (...marks: Mark[]): PageLayer => ({ size: [800, 600], marks });

describe("planPaint", () => {
  const shown = { marks: [INK], sent: undefined, w: 336, h: 252 };
  it("keeps a canvas that shows the page, appends what came after, repaints the rest", () => {
    expect(planPaint(shown, page(INK), undefined, 336, 252, false)).toBe("keep");
    expect(planPaint(shown, page(INK, BOX), undefined, 336, 252, false)).toBe("append");
    expect(planPaint(shown, page(BOX), undefined, 336, 252, false)).toBe("full");
    expect(planPaint(shown, page(BOX, INK), undefined, 336, 252, false)).toBe("full");
  });
  it("repaints whole for a gesture, a new size, another sent side, or a canvas it knows nothing of", () => {
    expect(planPaint(shown, page(INK), undefined, 336, 252, true)).toBe("full");
    expect(planPaint(shown, page(INK), undefined, 672, 504, false)).toBe("full");
    expect(planPaint(shown, page(INK), page(BOX), 336, 252, false)).toBe("full");
    expect(planPaint(undefined, page(INK), undefined, 336, 252, false)).toBe("full");
  });
  it("gives a page with nothing on it back as empty — unless a gesture is on show", () => {
    expect(planPaint(shown, undefined, undefined, 336, 252, false)).toBe("empty");
    expect(planPaint(shown, page(), undefined, 336, 252, false)).toBe("empty");
    expect(planPaint(shown, page(), page(BOX), 336, 252, false)).toBe("full");
    expect(planPaint(shown, page(), undefined, 336, 252, true)).toBe("full");
  });
  it("compares marks object for object", () => {
    expect(sameMarks([INK], [INK])).toBe(true);
    expect(sameMarks([INK], [{ ...INK }])).toBe(false);
    expect(sameMarks([INK], [INK, BOX])).toBe(false);
  });
});

const PICTURE = { name: "20261001-120000-plot.png", original: "plot.png", kind: "image/png", size: 4_000, modified: 1_790_000_000 };
const px = (units: number) => units * 336 / 800;

type Call = [string, ...unknown[]];
const contexts = new WeakMap<HTMLCanvasElement, Call[]>();
function recorder(canvas: HTMLCanvasElement) {
  let calls = contexts.get(canvas);
  if (!calls) { calls = []; contexts.set(canvas, calls); }
  const log = calls;
  const state: Record<string | symbol, unknown> = { canvas, globalAlpha: 1, lineWidth: 1 };
  return new Proxy(state, {
    get: (target, key) => (key in target ? target[key] : (...args: unknown[]) => { log.push([String(key), ...args]); }),
    set: (target, key, value) => { target[key] = value; return true; },
  });
}

async function open(layer: Layer | null) {
  store.loadLayer.mockResolvedValue(layer && { layer, fingerprint: { size: PICTURE.size, modified: PICTURE.modified }, saved: 1 });
  store.saveLayer.mockClear();
  const view = render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={() => "sent"} onClose={() => {}} />);
  const image = screen.getByAltText("plot.png") as HTMLImageElement;
  Object.defineProperty(image, "naturalWidth", { value: 800 });
  Object.defineProperty(image, "naturalHeight", { value: 600 });
  fireEvent.load(image);
  await waitFor(() => expect(store.loadLayer).toHaveBeenCalled());
  await act(async () => {});
  return view.container.querySelector(".markup-page-layer") as HTMLCanvasElement;
}
const callsOf = (canvas: HTMLCanvasElement) => contexts.get(canvas) ?? [];
const names = (calls: Call[]) => calls.map(([name]) => name);

beforeEach(() => {
  resetPhoneMarkups();
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 })));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return recorder(this) as never;
  } as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("MarkupView · layer canvases", () => {
  it("holds no pixels for a page with no marks, gives them with the first, and takes them back", async () => {
    const layer = await open(null);
    expect(layer.width).toBe(0);
    expect(layer.height).toBe(0);
    const init = { pointerId: 1, pointerType: "mouse" };
    fireEvent.pointerDown(layer, { ...init, clientX: px(100), clientY: px(100) });
    fireEvent.pointerMove(layer, { ...init, clientX: px(200), clientY: px(150) });
    fireEvent.pointerUp(layer, { ...init, clientX: px(200), clientY: px(150) });
    await waitFor(() => expect(layer.width).toBe(336));
    expect(layer.height).toBe(252);
    // Clear page: back to nothing.
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: /^Clear page/ }));
    await waitFor(() => expect(layer.width).toBe(0));
  });

  it("paints a stroke that lifted once, not again when the commit repaints", async () => {
    const layer = await open(addMark(EMPTY_LAYER, 1, [800, 600], INK));
    await act(async () => {});
    expect(layer.width).toBe(336);
    const before = callsOf(layer).length;
    const init = { pointerId: 1, pointerType: "mouse" };
    fireEvent.pointerDown(layer, { ...init, clientX: px(300), clientY: px(300) });
    fireEvent.pointerMove(layer, { ...init, clientX: px(400), clientY: px(340) });
    fireEvent.pointerUp(layer, { ...init, clientX: px(400), clientY: px(340) });
    await act(async () => {});
    await waitFor(() => expect(store.saveLayer).toHaveBeenCalled());
    const since = names(callsOf(layer).slice(before));
    // Drawn at lift, and the effect that followed repainted nothing.
    expect(since.filter((name) => name === "stroke").length).toBeGreaterThan(0);
    expect(since).not.toContain("clearRect");
    const strokes = since.filter((name) => name === "stroke").length;
    // The same canvas, redrawn whole, would stroke the earlier mark too.
    expect(strokes).toBeLessThanOrEqual(8);
  });

  it("draws only the note appended after the painted marks", async () => {
    const layer = await open(addMark(EMPTY_LAYER, 1, [800, 600], INK));
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Text note" }));
    const before = callsOf(layer).length;
    const init = { pointerId: 1, pointerType: "mouse", clientX: px(300), clientY: px(300) };
    fireEvent.pointerDown(layer, init);
    fireEvent.pointerUp(layer, init);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(store.saveLayer).toHaveBeenCalled());
    await act(async () => {});
    const since = names(callsOf(layer).slice(before));
    expect(since).toContain("fillText");
    expect(since).not.toContain("clearRect");
    expect(since).not.toContain("stroke");
  });
});
