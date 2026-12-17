/**
 * Picking marks, the marks list and the resize handle on the phone
 * (`MarkupView`, `docs/markup_usability_plan.md` decisions 5 and 6, Step 3
 * items 10–12): a tap picks the first mark under the finger (ink, then the
 * smallest box), the same spot again steps to the mark beneath, a quick second
 * tap picks the whole handwritten remark; ⋯ Marks lists the layer by page and
 * round, a row jumps to and selects its mark and its ✕ removes it as one undo
 * step; a corner handle resizes the selection.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetPhoneMarkups } from "../helpers/phoneMarkupsFake";

import { EMPTY_LAYER, addMark, markSent, type InkMark, type Layer, type Mark } from "../../../mobile-web/src/markup/layer";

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
/** The picture is 336 CSS pixels wide here: 800 / 336 page units a pixel. */
const SCALE = 336 / 800;
const px = (units: number) => units * SCALE;
const lastSaved = () => {
  const calls = store.saveLayer.mock.calls as unknown as [string, Layer][];
  return calls[calls.length - 1]?.[1];
};
const layerOf = (...marks: Mark[]) => marks.reduce((layer, mark) => addMark(layer, 1, [800, 600], mark), EMPTY_LAYER);

function showPicture() {
  const image = screen.getByAltText("plot.png") as HTMLImageElement;
  Object.defineProperty(image, "naturalWidth", { value: 800 });
  Object.defineProperty(image, "naturalHeight", { value: 600 });
  fireEvent.load(image);
}

async function open(layer: Layer) {
  store.loadLayer.mockResolvedValue({ layer, fingerprint: { size: PICTURE.size, modified: PICTURE.modified }, saved: 1 });
  store.saveLayer.mockClear();
  const view = render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={() => "sent"} onClose={() => {}} />);
  showPicture();
  await waitFor(() => expect(store.loadLayer).toHaveBeenCalled());
  await act(async () => {});
  const q = (selector: string) => view.container.querySelector(selector) as HTMLElement | null;
  return { page: q(".markup-page-layer") as HTMLCanvasElement, q };
}
let clock = 1_000;
const tapAt = (page: Element, at: [number, number], after = 1_000) => {
  clock += after;
  const init = { pointerId: 1, pointerType: "mouse", clientX: px(at[0]), clientY: px(at[1]) };
  fireEvent.pointerDown(page, init);
  fireEvent.pointerUp(page, init);
};
/** The selection's box as the outline shows it, page units. */
const outline = (q: (selector: string) => HTMLElement | null) => {
  const el = q(".markup-selection");
  if (!el) return null;
  return { x: (parseFloat(el.style.left) + 4) / SCALE, y: (parseFloat(el.style.top) + 4) / SCALE, w: (parseFloat(el.style.width) - 8) / SCALE, h: (parseFloat(el.style.height) - 8) / SCALE };
};

const BIG: Mark = { kind: "box", color: "yellow", rect: [100, 100, 200, 100] };
const SMALL: Mark = { kind: "box", color: "blue", rect: [150, 130, 40, 20] };
const stroke = (x: number): InkMark => ({ kind: "ink", color: "red", width: 2, points: [[x, 100, 0.5], [x + 10, 102, 0.5]] });

beforeEach(() => {
  resetPhoneMarkups();
  localStorage.clear();
  clock = 1_000;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 })));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("MarkupView · picking", () => {
  it("picks the smallest box first, and the same spot again steps to the one beneath", async () => {
    const { page, q } = await open(layerOf(BIG, SMALL));
    fireEvent.click(screen.getByRole("button", { name: "Lasso" }));
    tapAt(page, [160, 140]);
    expect(outline(q)!.w).toBeCloseTo(40, 0);
    // A slower second tap on the same spot: the box beneath.
    tapAt(page, [160, 140], 2_000);
    expect(outline(q)!.w).toBeCloseTo(200, 0);
    // And round again.
    tapAt(page, [160, 140], 2_000);
    expect(outline(q)!.w).toBeCloseTo(40, 0);
    // Another spot starts over at the first.
    tapAt(page, [110, 110], 2_000);
    expect(outline(q)!.w).toBeCloseTo(200, 0);
  });

  it("picks the whole handwritten remark with a quick second tap", async () => {
    const { page, q } = await open(layerOf(stroke(100), stroke(112), stroke(124)));
    fireEvent.click(screen.getByRole("button", { name: "Lasso" }));
    tapAt(page, [105, 101]);
    const one = outline(q)!;
    tapAt(page, [105, 101], 150);
    const all = outline(q)!;
    expect(all.w).toBeGreaterThan(one.w + 20);
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("MarkupView · the marks list", () => {
  const sentLayer = () => {
    const sent = markSent(layerOf({ kind: "box", color: "pink", rect: [400, 300, 60, 20] }));
    return { ...sent, pages: layerOf(BIG, { kind: "text", color: "black", at: [120, 120], size: 20, text: "check this" }).pages };
  };

  it("lists the layer by page and round, with the count in ⋯", async () => {
    await open(sentLayer());
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(within(screen.getByRole("button", { name: /^Marks/ })).getByText("3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Marks/ }));
    const sheet = within(screen.getByRole("dialog", { name: "Marks in plot.png" }));
    expect(sheet.getByText("Page 1")).toBeTruthy();
    expect(sheet.getByText("Sent earlier")).toBeTruthy();
    expect(sheet.getByText("check this")).toBeTruthy();
    // Sent marks have no ✕.
    expect(sheet.getAllByRole("button", { name: /^Remove this mark/ })).toHaveLength(2);
  });

  it("jumps to a mark and selects it, arming the select tool", async () => {
    const { q } = await open(sentLayer());
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: /^Marks/ }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Marks in plot.png" })).getAllByText("Box")[0]);
    expect(screen.queryByRole("dialog", { name: "Marks in plot.png" })).toBeNull();
    expect(screen.getByRole("button", { name: "Lasso" }).getAttribute("aria-pressed")).toBe("true");
    expect(outline(q)!.w).toBeCloseTo(200, 0);
  });

  it("removes a mark with its ✕, as one undo step", async () => {
    await open(sentLayer());
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: /^Marks/ }));
    const sheet = within(screen.getByRole("dialog", { name: "Marks in plot.png" }));
    fireEvent.click(sheet.getByRole("button", { name: /^Remove this mark: check this/ }));
    await waitFor(() => expect(lastSaved()?.pages[1].marks).toEqual([BIG]));
    expect(sheet.queryByText("check this")).toBeNull();
    fireEvent.click(sheet.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(lastSaved()?.pages[1].marks).toHaveLength(2));
  });
});

describe("MarkupView · the resize handle", () => {
  it("scales the selection about its top left by the handle's pull, as one undo step", async () => {
    const ink: InkMark = { kind: "ink", color: "red", width: 2, points: [[100, 100, 0.5], [140, 130, 0.5]] };
    const { page, q } = await open(layerOf(ink));
    fireEvent.click(screen.getByRole("button", { name: "Lasso" }));
    tapAt(page, [100, 100]);
    const box = outline(q)!;
    const handle = screen.getByRole("button", { name: "Resize the selection" });
    const init = { pointerId: 7, pointerType: "touch" };
    fireEvent.pointerDown(handle, { ...init, clientX: px(box.x + box.w), clientY: px(box.y + box.h) });
    // Pulled out to one and a half times the diagonal.
    fireEvent.pointerMove(handle, { ...init, clientX: px(box.x + box.w * 1.5), clientY: px(box.y + box.h * 1.5) });
    fireEvent.pointerUp(handle, { ...init, clientX: px(box.x + box.w * 1.5), clientY: px(box.y + box.h * 1.5) });
    await waitFor(() => expect((lastSaved()?.pages[1].marks[0] as InkMark | undefined)?.width).toBe(3));
    const resized = lastSaved()!.pages[1].marks[0] as InkMark;
    expect(resized.points[1][0]).toBeCloseTo(box.x + (140 - box.x) * 1.5, 0);
    expect(resized.points[1][1]).toBeCloseTo(box.y + (130 - box.y) * 1.5, 0);
    // Still selected, in the layer the resize left; one undo takes it back.
    expect(q(".markup-selection")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    // The object holds the mark read back: the same in value.
    await waitFor(() => expect(lastSaved()?.pages[1].marks[0]).toEqual(ink));
  });

  it("stops at the page edge when the pull would leave the page", async () => {
    const ink: InkMark = { kind: "ink", color: "red", width: 2, points: [[700, 500, 0.5], [780, 580, 0.5]] };
    const { page, q } = await open(layerOf(ink));
    fireEvent.click(screen.getByRole("button", { name: "Lasso" }));
    tapAt(page, [700, 500]);
    const box = outline(q)!;
    const handle = screen.getByRole("button", { name: "Resize the selection" });
    const init = { pointerId: 7, pointerType: "touch" };
    fireEvent.pointerDown(handle, { ...init, clientX: px(box.x + box.w), clientY: px(box.y + box.h) });
    fireEvent.pointerMove(handle, { ...init, clientX: px(box.x + box.w * 3), clientY: px(box.y + box.h * 3) });
    fireEvent.pointerUp(handle, { ...init, clientX: px(box.x + box.w * 3), clientY: px(box.y + box.h * 3) });
    await act(async () => {});
    // The pull is held at the page's edge: it grows as far as the page lets it.
    const grown = lastSaved()!.pages[1].marks[0] as InkMark;
    expect(grown.width).toBeGreaterThan(2);
    expect(grown.points[1][0]).toBeLessThanOrEqual(800);
    expect(grown.points[1][1]).toBeLessThanOrEqual(600);
    expect(grown.points[1][0]).toBeGreaterThan(790);
  });
});
