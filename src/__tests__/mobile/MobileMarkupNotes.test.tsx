/**
 * A typed note is an object on the phone (`MarkupView`,
 * `docs/markup_usability_plan.md` decision 10, Step 3 item 16): a tap selects
 * it, a drag moves it, a tap on the selected note edits it, in a field where
 * the text is drawn — the drawn note hidden meanwhile — in its size and
 * colour, kept above the keyboard; a tap outside saves, Escape cancels, a note
 * just typed stays selected, text size steps smaller and larger, and the
 * selection's ✕ removes the note.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetPhoneMarkups } from "../helpers/phoneMarkupsFake";

import { EMPTY_LAYER, addMark, type Layer, type TextMark } from "../../../mobile-web/src/markup/layer";
import { noteOutline, noteWidth, stepNoteSize } from "../../../mobile-web/src/markup/noteMetrics";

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
import { MIN_FIELD_FONT } from "../../../mobile-web/src/components/MarkupNoteEditor";

const PICTURE = { name: "20261001-120000-plot.png", original: "plot.png", kind: "image/png", size: 4_000, modified: 1_790_000_000 };
const NOTE: TextMark = { kind: "text", color: "blue", at: [100, 100], size: 20, text: "hi" };
const WITH_NOTE = addMark(EMPTY_LAYER, 1, [800, 600], NOTE);
/** The picture is 336 CSS pixels wide here: 800 / 336 page units a pixel. */
const px = (units: number) => units * 336 / 800;
/** The font a field shows its text at: its own, times the scale it is drawn
 * at — a note smaller than 16 px is typed in a 16 px field scaled down, so
 * iOS does not zoom the page in on focus (`MIN_FIELD_FONT`). */
const shownFont = (field: HTMLElement) => parseFloat(field.style.fontSize) * Number(/scale\(([\d.]+)\)/.exec(field.style.transform)?.[1] ?? 1);

const lastSaved = () => {
  const calls = store.saveLayer.mock.calls as unknown as [string, Layer][];
  return calls[calls.length - 1]?.[1];
};
const savedMarks = () => lastSaved()?.pages[1]?.marks ?? [];

function showPicture() {
  const image = screen.getByAltText("plot.png") as HTMLImageElement;
  Object.defineProperty(image, "naturalWidth", { value: 800 });
  Object.defineProperty(image, "naturalHeight", { value: 600 });
  fireEvent.load(image);
}

async function open(layer: Layer | null = WITH_NOTE) {
  store.loadLayer.mockResolvedValue(layer && { layer, fingerprint: { size: PICTURE.size, modified: PICTURE.modified }, saved: 1 });
  store.saveLayer.mockClear();
  const view = render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={() => "sent"} onClose={() => {}} />);
  showPicture();
  await waitFor(() => expect(store.loadLayer).toHaveBeenCalled());
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Text note" }));
  const q = (selector: string) => view.container.querySelector(selector) as HTMLElement;
  return { page: q(".markup-page-layer") as HTMLCanvasElement, scroller: q(".markup-scroller"), q, view };
}
const init = { pointerId: 1, pointerType: "mouse" };
function tap(page: Element, at: [number, number]) {
  fireEvent.pointerDown(page, { ...init, clientX: px(at[0]), clientY: px(at[1]) });
  fireEvent.pointerUp(page, { ...init, clientX: px(at[0]), clientY: px(at[1]) });
}

beforeEach(() => {
  resetPhoneMarkups();
  localStorage.clear();
  store.saveLayer.mockImplementation(async () => ({ status: "saved", stamp: 2 }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 })));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Object.defineProperty(window, "visualViewport", { value: undefined, configurable: true });
});

describe("MarkupView · a note is selected, moved and edited as one object", () => {
  it("selects a note on a tap, edits it on the next, in a field where the text is drawn", async () => {
    const { page, q } = await open();
    tap(page, [105, 105]);
    // Selected: outlined, no editor yet.
    expect(q(".markup-selection")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    tap(page, [105, 105]);
    const field = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(field.value).toBe("hi");
    const editor = q(".markup-note-editor");
    // On the note's own place, in its size (20 page units at 0.42 px each) and colour.
    expect(editor.style.left).toBe(`${px(100)}px`);
    expect(editor.style.top).toBe(`${px(100)}px`);
    expect(shownFont(field)).toBeCloseTo(px(20), 3);
    // 8.4 px on this page: the field itself never goes under 16 px.
    expect(parseFloat(field.style.fontSize)).toBe(MIN_FIELD_FONT);
    expect(field.style.color).toBe("rgb(38, 99, 235)");
    // The outline gives way to the editor.
    expect(q(".markup-selection")).toBeNull();
  });

  it("grabs a note a finger's reach beside its text", async () => {
    const { page, q } = await open();
    // The text box is 100…129 × 100…124; 8 pixels past its edge is within reach.
    tap(page, [100 + 29 + 8 / 0.42 / 2, 110]);
    expect(q(".markup-selection")).toBeTruthy();
  });

  it("moves a dragged note and leaves it selected", async () => {
    const { page, q } = await open();
    fireEvent.pointerDown(page, { ...init, clientX: px(110), clientY: px(110) });
    fireEvent.pointerMove(page, { ...init, clientX: px(210), clientY: px(160) });
    fireEvent.pointerUp(page, { ...init, clientX: px(210), clientY: px(160) });
    await waitFor(() => expect(savedMarks()[0]).toMatchObject({ at: [200, 150], text: "hi" }));
    expect(q(".markup-selection")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    // Another tap on it edits, where it is now.
    tap(page, [205, 155]);
    expect(q(".markup-note-editor").style.left).toBe(`${px(200)}px`);
  });

  it("starts a new note on bare page, keeps it selected once typed, and saves it on a tap outside", async () => {
    const { page, q } = await open(null);
    tap(page, [300, 300]);
    const field = screen.getByRole("textbox");
    fireEvent.change(field, { target: { value: "check this" } });
    // A tap outside saves — and starts nothing else.
    tap(page, [500, 450]);
    expect(screen.queryByRole("textbox")).toBeNull();
    await waitFor(() => expect(savedMarks()).toHaveLength(1));
    expect(savedMarks()[0]).toMatchObject({ kind: "text", text: "check this", at: [300, 300] });
    expect(q(".markup-selection")).toBeTruthy();
    // The next tap on bare page lets the selection go first, not a new note.
    tap(page, [600, 100]);
    expect(q(".markup-selection")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("drops an empty note, and Escape cancels an edit", async () => {
    const { page } = await open();
    tap(page, [300, 300]);
    tap(page, [500, 450]);
    await act(async () => {});
    expect(store.saveLayer).not.toHaveBeenCalled();
    tap(page, [105, 105]);
    tap(page, [105, 105]);
    const field = screen.getByRole("textbox");
    fireEvent.change(field, { target: { value: "changed" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    await act(async () => {});
    expect(store.saveLayer).not.toHaveBeenCalled();
  });

  it("steps the text size smaller and larger, and keeps the colour", async () => {
    const { page } = await open();
    tap(page, [105, 105]);
    tap(page, [105, 105]);
    const field = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.click(screen.getByRole("button", { name: "Larger text" }));
    expect(shownFont(field)).toBeCloseTo(px(stepNoteSize(20, true)), 3);
    fireEvent.click(screen.getByRole("button", { name: "Larger text" }));
    fireEvent.click(screen.getByRole("button", { name: "Smaller text" }));
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(savedMarks()).toHaveLength(1));
    const mark = savedMarks()[0] as TextMark;
    expect(mark.size).toBe(stepNoteSize(stepNoteSize(stepNoteSize(20, true), true), false));
    expect(mark.size).toBeGreaterThan(20);
    expect(mark.color).toBe("blue");
  });

  it("removes the selected note with the selection's ✕", async () => {
    const { page } = await open();
    tap(page, [105, 105]);
    fireEvent.click(screen.getByRole("button", { name: "Remove the selection" }));
    await waitFor(() => expect(lastSaved()?.pages[1]).toBeUndefined());
  });

  it("hides the drawn note while it is edited", async () => {
    const calls: string[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      return new Proxy({ canvas: this, globalAlpha: 1 } as Record<string | symbol, unknown>, {
        get: (target, key) => (key in target ? target[key] : (..._args: unknown[]) => { if (this.className === "markup-page-layer") calls.push(String(key)); }),
        set: (target, key, value) => { target[key] = value; return true; },
      }) as never;
    } as never);
    const { page } = await open();
    await act(async () => {});
    expect(calls).toContain("fillText");
    tap(page, [105, 105]);
    tap(page, [105, 105]);
    await act(async () => {});
    calls.length = 0;
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "hi there" } });
    await act(async () => {});
    // Typing repaints nothing the editor would double.
    expect(calls).not.toContain("fillText");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => {});
    expect(calls).toContain("fillText");
  });

  it("keeps the editor above the on-screen keyboard", async () => {
    const lifted = { top: 0 };
    const viewport = { height: 300, offsetTop: 0, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    Object.defineProperty(window, "visualViewport", { value: viewport, configurable: true });
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const base = { left: 0, right: 100, x: 0, y: 0, width: 100, toJSON: () => ({}) };
      if (this.classList.contains("markup-note-editor")) return { ...base, top: 250 - lifted.top, bottom: 330 - lifted.top, height: 80 } as DOMRect;
      return { ...base, top: 0, bottom: 0, height: 0 } as DOMRect;
    });
    const { page, scroller } = await open();
    Object.defineProperty(scroller, "scrollTop", { get: () => lifted.top, set: (value: number) => { lifted.top = value; }, configurable: true });
    tap(page, [105, 105]);
    tap(page, [105, 105]);
    // The editor's bottom (330) is past the visible 300 − 8: scrolled up by the difference.
    await waitFor(() => expect(lifted.top).toBe(38));
    expect(viewport.addEventListener).toHaveBeenCalledWith("resize", expect.any(Function));
    rect.mockRestore();
  });
});

describe("noteMetrics", () => {
  it("measures a note's text, and falls back to a share of the estimate where it cannot", () => {
    // jsdom has no canvas: the estimate stands in.
    expect(noteWidth("hi", 20)).toBeGreaterThan(0);
    expect(noteWidth("hi", 20)).toBeLessThan(2 * 20 * 0.72);
    const [x, y, w, h] = noteOutline({ at: [10, 20], text: "a\nbb", size: 10 });
    expect([x, y, h]).toEqual([10, 20, 2 * 10 * 1.2]);
    expect(w).toBeGreaterThan(0);
  });

  it("steps a size by a seventh, within bounds", () => {
    expect(stepNoteSize(14, true)).toBe(16);
    expect(stepNoteSize(14, false)).toBe(12);
    expect(stepNoteSize(4, false)).toBe(4);
    expect(stepNoteSize(200, true)).toBe(200);
  });
});
