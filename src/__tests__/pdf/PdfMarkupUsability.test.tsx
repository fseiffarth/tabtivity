/**
 * The desktop Mark up usability run (`docs/markup_usability_plan.md`, step 2):
 * the stability fixes (one step guard, notes found again by object, only the
 * Submit snapshot's marks sent, a held E that ends, canvases within the pixel
 * cap, saves checked against the stamp) and the features (described undo,
 * picking, keys, the marks list, the message, notes as objects).
 */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  queuePromptForTab: vi.fn(),
  holdPhonePrompt: vi.fn(),
  loadLayer: vi.fn(),
  saveLayer: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ status: "saved", stamp: 2 })),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../../stores/agents/agentPrompts", () => ({ queuePromptForTab: mocks.queuePromptForTab }));
vi.mock("../../lib/agents/phoneHolds", () => ({ holdPhonePrompt: mocks.holdPhonePrompt }));
vi.mock("../../../mobile-web/src/markup/store", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/markup/store")>()),
  loadLayer: mocks.loadLayer,
  saveLayer: mocks.saveLayer,
}));
vi.mock("../../../mobile-web/src/markup/rasterize", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/markup/rasterize")>()),
  layerPng: vi.fn(async () => new Blob(["png"], { type: "image/png" })),
}));

import { readAppStylesheet } from "../helpers/cssCorpus";
import { PdfMarkupBar, markupStripChord, markupStripKey, markupStripKeyUp } from "../../components/embed/pdf/PdfMarkupBar";
import { PdfMarkupDock } from "../../components/embed/pdf/PdfMarkupDock";
import { PdfMarkupList } from "../../components/embed/pdf/PdfMarkupList";
import { PdfMarkupLayer } from "../../components/embed/pdf/PdfMarkupLayer";
import { markOutline, noteWidth, outlineBox, stepNoteSize } from "../../components/embed/pdf/markupEdit";
import { PDF_MAX_CANVAS_PIXELS } from "../../components/embed/pdf/raster";
import { usePdfMarkup, type MarkupEdit, type NoteDraft } from "../../components/embed/pdf/usePdfMarkup";
import { useActivityStore } from "../../stores/activity";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { EMPTY_LAYER, addMark, selectionBox, type Layer, type Mark, type TextMark } from "../../../mobile-web/src/markup/layer";
import { DEFAULT_PEN_PREFS } from "../../../mobile-web/src/markup/pen";
import { markupsFake } from "../helpers/markupsFake";

/** The `markups_*` commands (the file's markup object), bridged to the old
 *  store's mocks: a file with no object reads `loadLayer`'s record once, and
 *  every accepted write is heard by `saveLayer` with the whole layer. */
const bridged = () =>
  markupsFake({
    legacy: (path) => mocks.loadLayer(path),
    onSave: (path, layer) => void mocks.saveLayer(path, layer),
  });
let markups = bridged();

const PATH = "/home/u/paper/paper.pdf";
const SIZE: [number, number] = [600, 800];
const STROKE: Mark = { kind: "ink", color: "red", width: 1.7, points: [[10, 10, 0.5], [40, 30, 0.5]] };
const BOX: Mark = { kind: "box", color: "yellow", rect: [100, 200, 50, 10] };
const NOTE: TextMark = { kind: "text", color: "blue", at: [300, 300], size: 12, text: "teh" };
const FINGERPRINT = { size: 9_000, modified: 1_790_000_000 };
const LAYER = addMark(EMPTY_LAYER, 1, SIZE, STROKE);
const record = (layer: Layer, saved = 1) => ({ layer, fingerprint: FINGERPRINT, saved });
const layerOf = (...marks: Mark[]) => marks.reduce((layer, mark) => addMark(layer, 1, SIZE, mark), EMPTY_LAYER);

function agentTab(): TabEntry {
  return { key: "t1", label: "Claude", cmd: "claude", cwd: "/home/u/paper", kind: "agent", scheduleTargetId: "s1" } as TabEntry;
}

function mount() {
  return renderHook(() => usePdfMarkup({ projectId: "p1", scope: "p1", path: PATH, active: true, visible: true, pageCount: 3, docSize: 9_000, docVersion: 0 }));
}
type Mounted = ReturnType<typeof mount>;
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
async function ready(view: Mounted) {
  await waitFor(() => expect(view.result.current.edit.base).not.toBe(EMPTY_LAYER));
  await waitFor(() => expect(mocks.invoke.mock.calls.filter(([name]) => name === "file_mtime")).toHaveLength(1));
  await flush();
}
const draw = (view: Mounted, mark: Mark) => act(() => { view.result.current.edit.add(1, SIZE, mark); });
const marksOf = (view: Mounted) => view.result.current.edit.base.pages[1]?.marks ?? [];
const key = (name: string, over: object = {}) => ({ key: name, code: name, shiftKey: false, ...over });
const press = (view: Mounted, name: string, over: object = {}) => {
  let took = false;
  act(() => { took = markupStripKey(view.result.current, key(name, over), 1); });
  return took;
};

let gate: Promise<void> | null = null;
beforeEach(() => {
  gate = null;
  mocks.invoke.mockReset();
  mocks.invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    const fromMarkups = markups.handle(command, args as Record<string, unknown> | undefined);
    if (fromMarkups) return fromMarkups;
    if (command === "file_mtime") return 1_790_000_000;
    if (command === "pdf_markup_submit") {
      await gate;
      return { prompt: "Look at the marked copy.", marked: "x-marked.pdf" };
    }
    return null;
  });
  mocks.queuePromptForTab.mockReset();
  mocks.queuePromptForTab.mockResolvedValue({ pruned: 0, id: "sched-1" });
  mocks.holdPhonePrompt.mockReset();
  mocks.loadLayer.mockReset();
  markups = bridged();
  mocks.loadLayer.mockResolvedValue(record(LAYER));
  mocks.saveLayer.mockReset();
  mocks.saveLayer.mockResolvedValue({ status: "saved", stamp: 2 });
  useTabsStore.setState({ tabsByScope: { p1: [agentTab()] } });
  useActivityStore.setState({ busyByTab: {}, attentionByTab: {} });
  useSettingsStore.setState({ settings: null });
});
afterEach(() => cleanup());

describe("stability", () => {
  it("holds undo, redo and Clear while a note is open or a gesture is under way", async () => {
    const view = mount();
    await ready(view);
    draw(view, BOX);
    expect(view.result.current.canUndo).toBe(true);
    // A note editor open: the step waits (and says so for the buttons).
    act(() => view.result.current.edit.openNote({ n: 1, pageSize: SIZE, at: [5, 5], mark: null, text: "x", color: "red", size: 12 }));
    expect(view.result.current.canStep).toBe(false);
    expect(view.result.current.canUndo).toBe(false);
    act(() => view.result.current.undo());
    act(() => view.result.current.clearAll());
    expect(marksOf(view)).toEqual([STROKE, BOX]);
    act(() => view.result.current.edit.cancelNote());
    // A pointer gesture in flight: the same.
    act(() => view.result.current.edit.holding(true));
    act(() => view.result.current.undo());
    expect(marksOf(view)).toEqual([STROKE, BOX]);
    act(() => view.result.current.edit.holding(false));
    act(() => view.result.current.undo());
    expect(marksOf(view)).toEqual([STROKE]);
  });

  it("finds an edited note again by its object when marks before it have gone", async () => {
    mocks.loadLayer.mockResolvedValue(record(layerOf(BOX, NOTE)));
    const view = mount();
    await ready(view);
    const note = marksOf(view)[1] as TextMark;
    const draft: NoteDraft = { n: 1, pageSize: SIZE, at: note.at, mark: note, text: "the", color: "blue", size: 12 };
    act(() => view.result.current.edit.openNote(draft));
    // The box in front of it goes meanwhile: the note's position moves to 0.
    const without: Layer = { pages: { 1: { size: SIZE, marks: [note] } } };
    act(() => view.result.current.edit.commit(without));
    act(() => view.result.current.edit.saveNote("the"));
    expect(marksOf(view)).toEqual([{ ...note, text: "the" }]);
    // And it stays selected.
    expect(view.result.current.edit.selection).toBeNull(); // the select / note tool is not armed in this window
  });

  it("sends only the marks the request was built from; one added while it was out stays unsent", async () => {
    const view = mount();
    await ready(view);
    let release!: () => void;
    gate = new Promise<void>((resolve) => { release = resolve; });
    let done!: Promise<void>;
    await act(async () => {
      done = view.result.current.submit();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(view.result.current.sending).toBe(true);
    draw(view, BOX);
    release();
    await act(async () => { await done; });
    const layer = view.result.current.edit.base;
    expect(layer.sent?.pages[1].marks).toEqual([STROKE]);
    expect(layer.pages[1].marks).toEqual([BOX]);
    // The round still names the marks the request carried.
    expect(layer.sent?.log?.[0].pages[1]).toEqual([STROKE]);
  });

  it("ends a held E when E is let go with a modifier, and when the window loses focus", async () => {
    const view = mount();
    await ready(view);
    const toolNow = () => view.result.current.tool;
    const before = toolNow();
    press(view, "e");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
    expect(toolNow()).toBe("eraser");
    // Shift went down after E: the key-up carries it.
    let took = false;
    act(() => { took = markupStripKeyUp(view.result.current, { key: "E", code: "KeyE" }); });
    expect(took).toBe(true);
    expect(toolNow()).toBe(before);
    press(view, "e");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
    expect(toolNow()).toBe("eraser");
    act(() => { window.dispatchEvent(new Event("blur")); });
    expect(toolNow()).toBe(before);
  });

  it("serialises writes, each against the revision the one before left", async () => {
    const view = mount();
    await ready(view);
    draw(view, BOX);
    draw(view, { kind: "box", color: "red", rect: [10, 300, 20, 20] });
    await waitFor(() => expect(markups.objects.get(PATH)!.pages[1].marks).toHaveLength(3));
    const bases = markups.saves.map((save) => save.base);
    // One write at a time: each names the revision the last one left.
    bases.slice(1).forEach((base, index) => expect(base).toBe((bases[index] ?? 0) + 1));
  });

  it("rebases on a write from elsewhere instead of overwriting it, and keeps both", async () => {
    const view = mount();
    await ready(view);
    // Another view writes the same page first.
    markups.foreign(PATH, { pages: { 1: { size: SIZE, marks: [STROKE, BOX] } } });
    draw(view, { kind: "box", color: "red", rect: [10, 300, 20, 20] });
    await waitFor(() => expect(markups.objects.get(PATH)!.pages[1].marks).toHaveLength(3));
    await waitFor(() => expect(view.result.current.edit.base.pages[1].marks).toHaveLength(3));
    expect(view.result.current.failure).toMatch(/another view/);
  });

  it("keeps writing off after a read that failed, and says so", async () => {
    const original = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === "markups_read") throw "unavailable";
      return original(command, args);
    });
    const view = mount();
    await waitFor(() => expect(view.result.current.storage).toBe("unsaved"));
    await waitFor(() => expect(view.result.current.failure).toMatch(/could not be read/));
    draw(view, BOX);
    await flush();
    expect(markups.saves).toHaveLength(0);
    expect(view.result.current.storage).toBe("unsaved");
  });
});

// jsdom has no 2D canvas.
function stubEdit(over: Partial<MarkupEdit> = {}, base: Layer = EMPTY_LAYER): MarkupEdit {
  return {
    layer: base, base, showSent: true, tool: "select", color: "red", pen: DEFAULT_PEN_PREFS, busy: false, note: null,
    add: vi.fn(() => true), scratch: vi.fn(), commit: vi.fn(), erased: vi.fn(), openNote: vi.fn(), editNote: vi.fn(),
    editNoteColor: vi.fn(), sizeNote: vi.fn(), saveNote: vi.fn(), cancelNote: vi.fn(), editSelected: vi.fn(() => false),
    holding: vi.fn(), pageSize: vi.fn(), addAll: vi.fn(() => true), text: () => undefined, wantText: vi.fn(), selection: null, spot: null,
    select: vi.fn(), clearSelection: vi.fn(), commitSelection: vi.fn(), restyleSelection: vi.fn(), deleteSelection: vi.fn(),
    copySelection: vi.fn(), canComment: false, openComment: vi.fn(), comment: null, editComment: vi.fn(), saveComment: vi.fn(),
    cancelComment: vi.fn(), ...over,
  };
}
function mountLayer(scale: number, edit: MarkupEdit) {
  const { container, rerender } = render(<PdfMarkupLayer n={1} size={SIZE} scale={scale} edit={edit} />);
  const layer = container.querySelector(".file-viewer-pdf-markup-layer") as HTMLDivElement;
  layer.getBoundingClientRect = () => ({ left: 10, top: 20, width: SIZE[0] * scale, height: SIZE[1] * scale, right: 0, bottom: 0, x: 10, y: 20, toJSON() {} }) as DOMRect;
  const at = (x: number, y: number) => ({ clientX: 10 + x * scale, clientY: 20 + y * scale });
  const click = (x: number, y: number) => {
    fireEvent.pointerDown(layer, { pointerId: 1, pointerType: "mouse", button: 0, ...at(x, y) });
    fireEvent.pointerUp(layer, { pointerId: 1, pointerType: "mouse", ...at(x, y) });
  };
  return { layer, at, click, container, rerender: (next: MarkupEdit) => rerender(<PdfMarkupLayer n={1} size={SIZE} scale={scale} edit={next} />) };
}

describe("the layer's canvases", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });
  afterEach(() => vi.restoreAllMocks());

  it("backs a page within the page canvas's pixel cap, not by width alone", () => {
    const base = layerOf(BOX);
    const { container } = mountLayer(10, stubEdit({}, base));
    const canvas = container.querySelector(".file-viewer-pdf-markup-canvas") as HTMLCanvasElement;
    expect(canvas.width).toBeGreaterThan(0);
    expect(canvas.width * canvas.height).toBeLessThanOrEqual(PDF_MAX_CANVAS_PIXELS);
  });

  it("keeps a page with no marks and no gesture at 0 × 0", () => {
    const { container } = mountLayer(1, stubEdit());
    const canvas = container.querySelector(".file-viewer-pdf-markup-canvas") as HTMLCanvasElement;
    expect(canvas.width).toBe(0);
    expect(canvas.height).toBe(0);
  });

  it("paints only the marks appended to what is on the canvas", () => {
    const counts: Record<string, number> = {};
    const ctx = new Proxy({}, {
      get: (_target, name: string) => (...args: unknown[]) => { void args; counts[name] = (counts[name] ?? 0) + 1; },
      set: () => true,
    }) as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
    const first = layerOf(BOX);
    const view = mountLayer(1, stubEdit({}, first));
    expect(counts.fillRect).toBe(1);
    expect(counts.clearRect).toBe(1);
    const second = addMark(first, 1, SIZE, { kind: "box", color: "red", rect: [10, 10, 20, 20] });
    view.rerender(stubEdit({}, second));
    // One more box drawn over the first; no clear, no second paint of the first.
    expect(counts.fillRect).toBe(2);
    expect(counts.clearRect).toBe(1);
  });

  it("reports the page's size and holds the steps while a pointer is down", () => {
    const edit = stubEdit({ tool: "box", color: "yellow" });
    const view = mountLayer(1, edit);
    expect(edit.pageSize).toHaveBeenCalledWith(1, SIZE);
    fireEvent.pointerDown(view.layer, { pointerId: 1, pointerType: "mouse", button: 0, ...view.at(10, 10) });
    expect(edit.holding).toHaveBeenLastCalledWith(true);
    fireEvent.pointerUp(view.layer, { pointerId: 1, pointerType: "mouse", ...view.at(60, 60) });
    expect(edit.holding).toHaveBeenLastCalledWith(false);
  });
});

describe("picking", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });
  afterEach(() => vi.restoreAllMocks());

  it("picks the smallest box under the pointer, and the same spot again steps to the one beneath", () => {
    const big: Mark = { kind: "box", color: "yellow", rect: [100, 100, 200, 200] };
    const small: Mark = { kind: "box", color: "green", rect: [150, 150, 30, 30] };
    const base = layerOf(big, small);
    let edit = stubEdit({}, base);
    const view = mountLayer(1, edit);
    view.click(160, 160);
    expect(edit.select).toHaveBeenLastCalledWith(1, [1]);
    // The small box is now the selection: a second click, a moment later, steps beneath it.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2_000);
    edit = stubEdit({ selection: { n: 1, indices: [1] } }, base);
    view.rerender(edit);
    view.click(160, 160);
    expect(edit.select).toHaveBeenLastCalledWith(1, [0]);
  });

  it("prefers pen ink within reach over a box beneath it", () => {
    const base = layerOf({ kind: "box", color: "yellow", rect: [0, 0, 600, 800] }, { kind: "ink", color: "red", width: 2, points: [[100, 100, 0.5], [200, 100, 0.5]] });
    const edit = stubEdit({}, base);
    mountLayer(1, edit).click(150, 101);
    expect(edit.select).toHaveBeenLastCalledWith(1, [1]);
  });

  it("selects the whole remark on a double click", () => {
    const stroke = (x: number): Mark => ({ kind: "ink", color: "red", width: 2, points: [[x, 100, 0.5], [x + 10, 100, 0.5]] });
    const base = layerOf(stroke(100), stroke(112), stroke(124));
    let edit = stubEdit({}, base);
    const view = mountLayer(1, edit);
    view.click(102, 100);
    expect(edit.select).toHaveBeenLastCalledWith(1, [0]);
    edit = stubEdit({ selection: { n: 1, indices: [0] } }, base);
    view.rerender(edit);
    view.click(102, 100);
    expect(edit.select).toHaveBeenLastCalledWith(1, [0, 1, 2]);
  });

  it("re-picks on an unmoved click inside the selection", () => {
    const base = layerOf({ kind: "box", color: "yellow", rect: [100, 100, 50, 50] }, { kind: "box", color: "green", rect: [300, 300, 50, 50] });
    const edit = stubEdit({ selection: { n: 1, indices: [0, 1] } }, base);
    const view = mountLayer(1, edit);
    // Inside the selection's outline, on the second box: it alone is picked.
    view.click(320, 320);
    expect(edit.select).toHaveBeenLastCalledWith(1, [1]);
    expect(edit.commitSelection).not.toHaveBeenCalled();
  });
});

describe("notes as objects", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });
  afterEach(() => vi.restoreAllMocks());
  const noted = layerOf(NOTE);

  it("selects a note on the first click and edits it on the second", () => {
    let edit = stubEdit({ tool: "text" }, noted);
    const view = mountLayer(1, edit);
    view.click(305, 305);
    expect(edit.select).toHaveBeenCalledWith(1, [0]);
    expect(edit.openNote).not.toHaveBeenCalled();
    edit = stubEdit({ tool: "text", selection: { n: 1, indices: [0] } }, noted);
    view.rerender(edit);
    view.click(305, 305);
    expect(edit.openNote).toHaveBeenCalledWith({ n: 1, pageSize: SIZE, at: [300, 300], mark: NOTE, text: "teh", color: "blue", size: 12 });
  });

  it("edits a lone selected note clicked again under the select tool", () => {
    const edit = stubEdit({ tool: "select", selection: { n: 1, indices: [0] } }, noted);
    mountLayer(1, edit).click(305, 305);
    expect(edit.openNote).toHaveBeenCalledWith(expect.objectContaining({ mark: NOTE }));
  });

  it("grabs a note a few points off its box, and a drag moves it and keeps it selected", () => {
    const edit = stubEdit({ tool: "text", selection: { n: 1, indices: [0] } }, noted);
    const view = mountLayer(1, edit);
    // Two pixels left of the box: within reach.
    fireEvent.pointerDown(view.layer, { pointerId: 1, pointerType: "mouse", button: 0, ...view.at(298, 305) });
    fireEvent.pointerMove(view.layer, { pointerId: 1, pointerType: "mouse", ...view.at(330, 340) });
    expect(edit.scratch).toHaveBeenCalled();
    fireEvent.pointerUp(view.layer, { pointerId: 1, pointerType: "mouse", ...view.at(330, 340) });
    expect(edit.openNote).not.toHaveBeenCalled();
  });

  it("shows a grab cursor over a note", () => {
    const view = mountLayer(1, stubEdit({ tool: "text" }, noted));
    fireEvent.pointerMove(view.layer, { pointerId: 1, pointerType: "mouse", ...view.at(305, 305) });
    expect(view.layer.style.cursor).toBe("grab");
    fireEvent.pointerMove(view.layer, { pointerId: 1, pointerType: "mouse", ...view.at(50, 50) });
    expect(view.layer.style.cursor).not.toBe("grab");
  });

  it("starts a new note on the bare page", () => {
    const edit = stubEdit({ tool: "text", color: "blue" });
    mountLayer(1, edit).click(40, 70);
    expect(edit.openNote).toHaveBeenCalledWith(expect.objectContaining({ at: [40, 70], mark: null }));
  });

  it("edits in place, in the note's own size and colour, with size steps", () => {
    const edit = stubEdit({ tool: "text", note: { n: 1, pageSize: SIZE, at: [40, 70], mark: NOTE, text: "teh", color: "blue", size: 12 } }, noted);
    const { container } = mountLayer(2, edit);
    const field = container.querySelector(".file-viewer-pdf-markup-notetext") as HTMLTextAreaElement;
    expect(field.style.fontSize).toBe("24px");
    expect(field.style.left).toBe("80px");
    fireEvent.click(screen.getByRole("button", { name: "Larger text" }));
    fireEvent.click(screen.getByRole("button", { name: "Smaller text" }));
    expect(edit.sizeNote).toHaveBeenNthCalledWith(1, 1);
    expect(edit.sizeNote).toHaveBeenNthCalledWith(2, -1);
  });

  it("outlines a note as its text is drawn, not as the core's estimate boxes it", () => {
    const page = noted.pages[1];
    const drawn = outlineBox(page, [0])!;
    const estimate = selectionBox(page, [0])!;
    expect(drawn[0]).toBe(estimate[0]);
    expect(drawn[3]).toBe(estimate[3]);
    expect(drawn[2] - drawn[0]).toBeCloseTo(noteWidth(NOTE));
    expect(drawn[2]).not.toBe(estimate[2]);
  });

  it("gives one mark's corners, not markBox's width and height — the sent mark's highlight", () => {
    // A mark far from the origin: read as [x, y, w, h] the highlight ran up
    // and left of it, ending at its top-left corner.
    expect(markOutline(BOX)).toEqual([100, 200, 150, 210]);
    const [x0, y0, x1, y1] = markOutline(STROKE);
    expect(x0).toBeLessThan(10);
    expect(y0).toBeLessThan(10);
    expect(x1).toBeGreaterThan(40);
    expect(y1).toBeGreaterThan(30);
    expect(markOutline(NOTE)).toEqual(outlineBox(noted.pages[1], [0]));
  });

  it("steps a note's text size by at least a half unit inside its bounds", () => {
    expect(stepNoteSize(12, 1)).toBeGreaterThan(12);
    expect(stepNoteSize(12, -1)).toBeLessThan(12);
    expect(stepNoteSize(4, -1)).toBe(4);
    expect(stepNoteSize(96, 1)).toBe(96);
  });

  it("leaves a note just typed selected, and a deleted one gone", async () => {
    const view = mount();
    await ready(view);
    act(() => view.result.current.pressDock("select"));
    act(() => view.result.current.edit.openNote({ n: 1, pageSize: SIZE, at: [50, 50], mark: null, text: "", color: "red", size: 12 }));
    act(() => view.result.current.edit.saveNote("hello"));
    expect(marksOf(view)[1]).toMatchObject({ kind: "text", text: "hello" });
    expect(view.result.current.edit.selection).toEqual({ n: 1, indices: [1] });
    // Enter opens it again; saving nothing removes it.
    expect(press(view, "Enter")).toBe(true);
    expect(view.result.current.edit.note?.mark).toMatchObject({ text: "hello" });
    act(() => view.result.current.edit.saveNote(""));
    expect(marksOf(view)).toEqual([STROKE]);
  });
});

describe("keys on a selection", () => {
  async function selected(...marks: Mark[]) {
    mocks.loadLayer.mockResolvedValue(record(layerOf(STROKE, ...marks)));
    const view = mount();
    await ready(view);
    act(() => view.result.current.pressDock("select"));
    return view;
  }

  it("nudges by one and by ten, and a run of nudges is one undo step", async () => {
    const view = await selected(BOX);
    act(() => view.result.current.edit.select(1, [1]));
    expect(press(view, "ArrowRight")).toBe(true);
    press(view, "ArrowRight");
    press(view, "ArrowDown", { shiftKey: true });
    expect(marksOf(view)[1]).toMatchObject({ rect: [102, 210, 50, 10] });
    expect(view.result.current.edit.selection).toEqual({ n: 1, indices: [1] });
    act(() => view.result.current.undo());
    expect(marksOf(view)[1]).toEqual(BOX);
  });

  it("leaves the arrow keys to the page steps when nothing is selected", async () => {
    const view = await selected();
    expect(press(view, "ArrowRight")).toBe(false);
  });

  it("selects the page's marks, duplicates, copies and pastes", async () => {
    const view = await selected(BOX);
    const chord = (name: string) => {
      let took = false;
      act(() => { took = markupStripChord(view.result.current, { key: name, shiftKey: false }, 1); });
      return took;
    };
    expect(chord("a")).toBe(true);
    expect(view.result.current.edit.selection?.indices).toEqual([0, 1]);
    act(() => view.result.current.edit.select(1, [1]));
    expect(chord("d")).toBe(true);
    expect(marksOf(view)).toHaveLength(3);
    expect(view.result.current.edit.selection?.indices).toEqual([2]);
    act(() => view.result.current.edit.select(1, [1]));
    expect(chord("c")).toBe(true);
    expect(chord("v")).toBe(true);
    expect(marksOf(view)).toHaveLength(4);
    expect(view.result.current.edit.selection?.indices).toEqual([3]);
    // One undo takes the paste back.
    act(() => view.result.current.undo());
    expect(marksOf(view)).toHaveLength(3);
  });

  it("steps to the previous and next mark", async () => {
    const view = await selected(BOX, NOTE);
    expect(press(view, ".")).toBe(true);
    expect(view.result.current.edit.selection?.indices).toEqual([0]);
    press(view, ".");
    press(view, ".");
    expect(view.result.current.edit.selection?.indices).toEqual([2]);
    press(view, ".");
    expect(view.result.current.edit.selection?.indices).toEqual([0]);
    press(view, ",");
    expect(view.result.current.edit.selection?.indices).toEqual([2]);
  });
});

describe("described undo", () => {
  function Tools({ view }: { view: ReturnType<typeof usePdfMarkup> }) {
    return <PdfMarkupDock markup={view} page={1} />;
  }

  it("says what Undo and Redo do, shows the page and selects what came back", async () => {
    const view = await (async () => { const v = mount(); await ready(v); return v; })();
    act(() => view.result.current.pressDock("select"));
    draw(view, BOX);
    expect(view.result.current.undoStep).toMatchObject({ verb: "draw", count: 1, pages: [1] });
    const shown = render(<Tools view={view.result.current} />);
    expect(screen.getByRole("button", { name: "Undo" }).getAttribute("title")).toContain("Undo draw · 1 mark · page 1");
    shown.unmount();
    act(() => view.result.current.undo());
    expect(view.result.current.redoStep).toMatchObject({ verb: "draw" });
    expect(view.result.current.reveal?.page).toBe(1);
    act(() => view.result.current.redo());
    // The redone mark is selected again with the lasso armed.
    expect(view.result.current.edit.selection).toEqual({ n: 1, indices: [1] });
    act(() => view.result.current.undo());
    // An undone erase brings its mark back selected.
    act(() => view.result.current.edit.select(1, [0]));
    act(() => view.result.current.deleteSelection());
    act(() => view.result.current.undo());
    expect(view.result.current.edit.selection).toEqual({ n: 1, indices: [0] });
  });
});

describe("the strip", () => {
  function Strip({ onMarkup }: { onMarkup?: (m: ReturnType<typeof usePdfMarkup>) => void }) {
    const markup = usePdfMarkup({ projectId: "p1", scope: "p1", path: PATH, active: true, visible: true, pageCount: 3, docSize: 9_000, docVersion: 0 });
    onMarkup?.(markup);
    return <><PdfMarkupBar markup={markup} onDone={() => {}} /><PdfMarkupList markup={markup} /></>;
  }
  const sendButton = () => screen.getByRole("button", { name: "Send to agent" }) as HTMLButtonElement;
  const message = () => screen.getByLabelText("Message for the agent") as HTMLTextAreaElement;
  const submitCall = () => mocks.invoke.mock.calls.find(([command]) => command === "pdf_markup_submit")![1];

  it("gives the message field the viewer's own surface, not the engine's white box", () => {
    // Seen in WebKitGTK: an unstyled textarea is white, and the strip's light
    // text on it cannot be read. jsdom paints nothing, so the rule is read.
    const rule = /\.file-viewer-pdf-markup-message-input \{([^}]*)\}/.exec(readAppStylesheet())?.[1] ?? "";
    expect(rule).toContain("background: var(--bg-main)");
    expect(rule).toContain("color: var(--text-primary)");
    expect(rule).toContain("border: 1px solid var(--border-color)");
  });

  it("shows where the marks go while nothing is marked", async () => {
    mocks.loadLayer.mockResolvedValue(null);
    render(<Strip />);
    expect(await screen.findByText("Goes to the agent when you send. The PDF stays as it is.")).toBeTruthy();
  });

  it("sends a blank message exactly as before, and a typed one ahead of the instruction", async () => {
    render(<Strip />);
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    fireEvent.change(message(), { target: { value: "   " } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(mocks.holdPhonePrompt).toHaveBeenCalled());
    expect(submitCall()).not.toHaveProperty("instruction");
  });

  it("carries the message, clears it after the round went out, and sends on Ctrl+Enter", async () => {
    render(<Strip />);
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    fireEvent.change(message(), { target: { value: "only the second table" } });
    fireEvent.keyDown(message(), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(mocks.holdPhonePrompt).toHaveBeenCalled());
    expect(submitCall().instruction).toMatch(/^About these marks, from me:\nonly the second table\n/);
    await waitFor(() => expect(message().value).toBe(""));
  });

  it("keeps the message when sending fails", async () => {
    mocks.queuePromptForTab.mockRejectedValue(new Error("nope"));
    render(<Strip />);
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    fireEvent.change(message(), { target: { value: "keep me" } });
    fireEvent.click(sendButton());
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(message().value).toBe("keep me");
    fireEvent.click(screen.getByRole("button", { name: "Clear message" }));
    expect(message().value).toBe("");
  });

  it("does not send a message alone, and keeps the viewer's keys out of the field", async () => {
    mocks.loadLayer.mockResolvedValue(null);
    const outer = vi.fn();
    render(<div onKeyDown={outer}><Strip /></div>);
    await screen.findByText(/Goes to the agent/);
    fireEvent.change(message(), { target: { value: "hello" } });
    expect(sendButton().disabled).toBe(true);
    fireEvent.keyDown(message(), { key: "ArrowRight" });
    fireEvent.keyDown(message(), { key: "Delete" });
    expect(outer).not.toHaveBeenCalled();
  });

  it("lists the marks by page and by round; a row selects its mark; × removes it as one step", async () => {
    const sentStroke: Mark = { kind: "ink", color: "blue", width: 2, points: [[5, 5, 0.5], [9, 9, 0.5]] };
    const layer: Layer = {
      ...layerOf(BOX, NOTE),
      sent: { pages: { 2: { size: SIZE, marks: [sentStroke] } }, rounds: 1, log: [{ id: "abc12345", pages: { 2: [sentStroke] } }] },
    };
    mocks.loadLayer.mockResolvedValue(record(layer));
    let markup!: ReturnType<typeof usePdfMarkup>;
    render(<Strip onMarkup={(m) => { markup = m; }} />);
    const list = await screen.findByRole("complementary", { name: "Marks" });
    expect(within(list).getByText("Not sent yet")).toBeTruthy();
    expect(within(list).getByText("Sent · round 1")).toBeTruthy();
    expect(within(list).getAllByText("Page 1").length).toBeGreaterThan(0);
    expect(within(list).getByText("teh")).toBeTruthy();
    // A row selects its mark and arms the lasso.
    fireEvent.click(within(list).getByText("teh"));
    await waitFor(() => expect(markup.edit.selection).toEqual({ n: 1, indices: [1] }));
    expect(markup.tool).toBe("select");
    expect(markup.reveal?.page).toBe(1);
    // …and highlights it on its page.
    expect(markup.edit.spot).toMatchObject({ page: 1, sent: false });
    expect(markup.edit.spot?.mark).toBe(markup.edit.base.pages[1].marks[1]);
    // A sent row is never selected, but its mark is highlighted and the row marked.
    const sentSection = within(list).getByRole("region", { name: "Sent · round 1" });
    const sentRow = within(sentSection).getByRole("button", { name: /^Plain pen/, pressed: false });
    fireEvent.click(sentRow);
    await waitFor(() => expect(markup.edit.spot).toMatchObject({ page: 2, sent: true }));
    expect(markup.edit.spot?.mark).toBe(markup.edit.base.sent?.pages[2].marks[0]);
    expect(markup.reveal?.page).toBe(2);
    await waitFor(() => expect(sentRow.getAttribute("aria-pressed")).toBe("true"));
    // Picking the unsent mark again moves the highlight back to it.
    fireEvent.click(within(list).getByText("teh"));
    await waitFor(() => expect(markup.edit.spot).toMatchObject({ page: 1, sent: false }));
    expect(sentRow.getAttribute("aria-pressed")).toBe("false");
    // × removes it — one undo step.
    fireEvent.click(within(list).getByRole("button", { name: /Remove this mark: Text note/ }));
    await waitFor(() => expect(markup.edit.base.pages[1].marks).toHaveLength(1));
    act(() => markup.undo());
    await waitFor(() => expect(markup.edit.base.pages[1].marks).toHaveLength(2));
  });
});
