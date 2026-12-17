/**
 * What keeps the phone's Mark up from losing a mark (`MarkupView`,
 * `docs/markup_usability_plan.md` Step 3 items 1–4): undo, redo and Clear are
 * off while a Submit goes out or a note is open; a Submit moves only the marks
 * it sent; a finger's pointerup that never came does not turn the next stroke
 * into a pinch; a pen left down does not outlive its mode; and a save is
 * checked against the record the view last saw — never blind, never over a
 * newer one, off when the record could not be read.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetPhoneMarkups } from "../helpers/phoneMarkupsFake";

import { EMPTY_LAYER, addMark, type Layer } from "../../../mobile-web/src/markup/layer";
import { NAMES } from "../../lib/brand";

const store = vi.hoisted(() => ({
  loadLayer: vi.fn(),
  saveLayer: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ status: "saved", stamp: 2 })),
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

vi.mock("../../../mobile-web/src/markup/rasterize", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/markup/rasterize")>()),
  layerPng: vi.fn(async () => new Blob(["layer"], { type: "image/png" })),
  composedPng: vi.fn(async () => new Blob(["composed"], { type: "image/png" })),
}));

import { MarkupView } from "../../../mobile-web/src/components/MarkupView";

const PICTURE = { name: "20261001-120000-plot.png", original: "plot.png", kind: "image/png", size: 4_000, modified: 1_790_000_000 };
const FINGERPRINT = { size: PICTURE.size, modified: PICTURE.modified };
const LAYER = addMark(EMPTY_LAYER, 1, [800, 600], { kind: "ink", color: "red", width: 2, points: [[10, 10, 0.5], [40, 30, 0.5]] });
/** The picture is 336 CSS pixels wide here: 800 / 336 page units a pixel. */
const px = (units: number) => units * 336 / 800;

const lastSaved = () => {
  const calls = store.saveLayer.mock.calls as unknown as [string, Layer][];
  return calls[calls.length - 1]?.[1];
};

function showPicture() {
  const image = screen.getByAltText("plot.png") as HTMLImageElement;
  Object.defineProperty(image, "naturalWidth", { value: 800 });
  Object.defineProperty(image, "naturalHeight", { value: 600 });
  fireEvent.load(image);
}

type Props = Partial<React.ComponentProps<typeof MarkupView>>;

async function open(stored: unknown, props: Props = {}) {
  store.loadLayer.mockResolvedValue(stored);
  store.saveLayer.mockClear();
  const view = render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={() => "sent"} onClose={() => {}} {...props} />);
  showPicture();
  await waitFor(() => expect(store.loadLayer).toHaveBeenCalled());
  await act(async () => {});
  const q = (selector: string) => view.container.querySelector(selector)!;
  return { layer: q(".markup-page-layer") as HTMLCanvasElement, scroller: q(".markup-scroller") as HTMLElement, view };
}
const record = (layer: Layer, saved = 1, past?: Layer[]) => ({ layer, fingerprint: FINGERPRINT, saved, past });

/** A stroke with a mouse from `from` to `to`, page units. */
function stroke(layer: Element, from: [number, number], to: [number, number], init: Record<string, unknown> = { pointerId: 1, pointerType: "mouse" }, lift = true) {
  fireEvent.pointerDown(layer, { ...init, clientX: px(from[0]), clientY: px(from[1]) });
  fireEvent.pointerMove(layer, { ...init, clientX: px((from[0] + to[0]) / 2), clientY: px((from[1] + to[1]) / 2) });
  fireEvent.pointerMove(layer, { ...init, clientX: px(to[0]), clientY: px(to[1]) });
  if (lift) fireEvent.pointerUp(layer, { ...init, clientX: px(to[0]), clientY: px(to[1]) });
}

beforeEach(() => {
  resetPhoneMarkups();
  localStorage.clear();
  store.saveLayer.mockImplementation(async () => ({ status: "saved", stamp: 2 }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MarkupView · undo, redo and Clear are off while they would pull marks out from under work", () => {
  it("is off while a note is open", async () => {
    await open(record(LAYER, 1, [EMPTY_LAYER]));
    const undo = screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement;
    expect(undo.disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Text note" }));
    const layer = document.querySelector(".markup-page-layer")!;
    fireEvent.pointerDown(layer, { pointerId: 1, pointerType: "mouse", clientX: px(300), clientY: px(300) });
    fireEvent.pointerUp(layer, { pointerId: 1, pointerType: "mouse", clientX: px(300), clientY: px(300) });
    expect(screen.getByRole("textbox")).toBeTruthy();
    expect(undo.disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Redo" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect((screen.getByRole("button", { name: /Clear all marks/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /^Clear page/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("is off while a Submit goes out", async () => {
    const hold: { release: () => void } = { release: () => {} };
    const gate = new Promise<void>((resolve) => { hold.release = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      await gate;
      if (url.includes("/inbox?name=")) return new Response(JSON.stringify({ attachment: { name: "x", reference: `${NAMES.inboxDir}/x`, size: 6 } }), { status: 201 });
      return new Response(JSON.stringify({ prompt: "p", marked: null }), { status: 200 });
    }));
    await open(record(LAYER, 1, [EMPTY_LAYER]));
    const submit = screen.getByRole("button", { name: "Send to agent" }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true));
    hold.release();
    await waitFor(() => expect(screen.queryByRole("status", { name: "" })?.textContent ?? null).toBeNull());
  });
});

describe("MarkupView · a Submit moves only what it sent", () => {
  it("keeps a stroke that lifted while the request was going out as unsent", async () => {
    const hold: { release: () => void } = { release: () => {} };
    const gate = new Promise<void>((resolve) => { hold.release = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      await gate;
      if (url.includes("/inbox?name=")) return new Response(JSON.stringify({ attachment: { name: "x", reference: `${NAMES.inboxDir}/x`, size: 6 } }), { status: 201 });
      return new Response(JSON.stringify({ prompt: "Apply.", marked: null }), { status: 200 });
    }));
    const { layer } = await open(record(LAYER));
    const submit = screen.getByRole("button", { name: "Send to agent" }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    // A stroke is under way when the Submit is tapped, and lifts while it goes out.
    stroke(layer, [300, 300], [400, 320], { pointerId: 1, pointerType: "mouse" }, false);
    fireEvent.click(submit);
    fireEvent.pointerUp(layer, { pointerId: 1, pointerType: "mouse", clientX: px(400), clientY: px(320) });
    hold.release();
    await waitFor(() => {
      const saved = lastSaved();
      expect(saved?.sent?.pages[1].marks).toHaveLength(1);
    });
    const saved = lastSaved()!;
    // The new stroke was never sent: it stays unsent, to go with the next round.
    expect(saved.pages[1].marks).toHaveLength(1);
    expect(saved.pages[1].marks[0]).not.toBe(LAYER.pages[1].marks[0]);
    expect(saved.sent!.pages[1].marks[0]).toEqual(LAYER.pages[1].marks[0]);
    // The round is logged with the marks the request listed.
    expect(saved.sent!.log).toHaveLength(1);
    expect(saved.sent!.log![0].pages[1]).toEqual(LAYER.pages[1].marks);
  });
});

describe("MarkupView · a pointer that never lifted", () => {
  it("does not make the next finger a second finger once none is down", async () => {
    const { layer, scroller } = await open(null);
    fireEvent.pointerDown(layer, { pointerId: 1, pointerType: "touch", clientX: px(100), clientY: px(100) });
    // The finger lifted and no pointerup came: the touch events say nothing is down.
    fireEvent.touchEnd(scroller, { touches: [], changedTouches: [] });
    stroke(layer, [200, 200], [300, 260], { pointerId: 2, pointerType: "touch" });
    await waitFor(() => expect(lastSaved()?.pages[1]?.marks).toHaveLength(1));
  });

  it("does not outlive Done: a finger taps a note after a pen was left down", async () => {
    const { layer } = await open(null, { reader: { actions: null } });
    fireEvent.click(screen.getByRole("button", { name: /^Mark up/ }));
    fireEvent.click(screen.getByRole("button", { name: "Text note" }));
    fireEvent.pointerDown(layer, { pointerId: 1, pointerType: "pen", clientX: px(100), clientY: px(100) });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(screen.getByRole("button", { name: /^Mark up/ }));
    fireEvent.pointerDown(layer, { pointerId: 2, pointerType: "touch", clientX: px(300), clientY: px(300) });
    fireEvent.pointerUp(layer, { pointerId: 2, pointerType: "touch", clientX: px(300), clientY: px(300) });
    expect(screen.getByRole("textbox")).toBeTruthy();
  });
});

// This phone's own store keeps the layer of a tab with no project (and the
// reader's own layers); a project's file is its markup object's.
const NO_PROJECT: Props = { projectId: "tab:t1" };

describe("MarkupView · saves are checked against the record the view last saw", () => {
  it("hands the loaded record's stamp to the save, then each save's own", async () => {
    const { layer } = await open(record(LAYER, 5), NO_PROJECT);
    store.saveLayer.mockResolvedValueOnce({ status: "saved", stamp: 6 });
    stroke(layer, [300, 300], [400, 320]);
    await waitFor(() => expect(store.saveLayer).toHaveBeenCalledTimes(1));
    expect(store.saveLayer.mock.calls[0][5]).toBe(5);
    store.saveLayer.mockResolvedValueOnce({ status: "saved", stamp: 7 });
    stroke(layer, [300, 400], [400, 420], { pointerId: 2, pointerType: "mouse" });
    await waitFor(() => expect(store.saveLayer).toHaveBeenCalledTimes(2));
    expect(store.saveLayer.mock.calls[1][5]).toBe(6);
  });

  it("stamps a key with no record as null", async () => {
    const { layer } = await open(null, NO_PROJECT);
    stroke(layer, [300, 300], [400, 320]);
    await waitFor(() => expect(store.saveLayer).toHaveBeenCalledTimes(1));
    expect(store.saveLayer.mock.calls[0][5]).toBeNull();
  });

  it("does not save at all when the record could not be read, and says so", async () => {
    const { layer } = await open("unavailable", NO_PROJECT);
    expect(await screen.findByText(/Not saved on this phone/)).toBeTruthy();
    stroke(layer, [300, 300], [400, 320]);
    await act(async () => {});
    expect(store.saveLayer).not.toHaveBeenCalled();
    // The marks are still drawn and can be sent.
    expect((screen.getByRole("button", { name: "Send to agent" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows a newer record in place of the marks in hand, once told", async () => {
    const theirs = addMark(EMPTY_LAYER, 1, [800, 600], { kind: "box", color: "yellow", rect: [10, 10, 50, 50] });
    const { layer } = await open(record(LAYER, 5), NO_PROJECT);
    store.saveLayer.mockResolvedValueOnce({ status: "newer", stored: { layer: theirs, fingerprint: FINGERPRINT, saved: 9 } });
    stroke(layer, [300, 300], [400, 320]);
    expect(await screen.findByText(/Another view of this file saved its marks meanwhile/)).toBeTruthy();
    // The newer record's marks are the ones shown (and not saved back over it).
    await act(async () => {});
    expect(store.saveLayer).toHaveBeenCalledTimes(1);
    store.saveLayer.mockResolvedValueOnce({ status: "saved", stamp: 10 });
    stroke(layer, [300, 400], [400, 420], { pointerId: 2, pointerType: "mouse" });
    await waitFor(() => expect(store.saveLayer).toHaveBeenCalledTimes(2));
    expect(store.saveLayer.mock.calls[1][5]).toBe(9);
    expect((store.saveLayer.mock.calls[1] as unknown as [string, Layer])[1].pages[1].marks[0]).toBe(theirs.pages[1].marks[0]);
  });
});
