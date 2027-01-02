/**
 * The desktop markup strip's second round of tools (`docs/done/markup_tools_plan.md`):
 * text marks snapped to the page's words, stamps, shape snapping on a held
 * stroke, note colours, the select tool (move, recolour, delete, comment),
 * presets, the undo history kept with the stored layer, the words each mark
 * was on logged at Submit, and a ✓ group's before/after caption.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  queuePromptForTab: vi.fn(),
  holdPhonePrompt: vi.fn(),
  loadLayer: vi.fn(),
  saveLayer: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ status: "saved", stamp: 2 })),
  loadUndo: vi.fn(async (..._args: unknown[]): Promise<unknown[]> => []),
  saveUndo: vi.fn(async (..._args: unknown[]): Promise<void> => {}),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../../stores/agents/agentPrompts", () => ({ queuePromptForTab: mocks.queuePromptForTab }));
vi.mock("../../lib/agents/phoneHolds", () => ({ holdPhonePrompt: mocks.holdPhonePrompt }));
vi.mock("../../../mobile-web/src/markup/store", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/markup/store")>()),
  loadLayer: mocks.loadLayer,
  saveLayer: mocks.saveLayer,
  loadUndo: mocks.loadUndo,
  saveUndo: mocks.saveUndo,
}));
vi.mock("../../components/embed/pdf/markupPage", async (original) => {
  const real = await original<typeof import("../../components/embed/pdf/markupPage")>();
  return { ...real, markupPagePicture: vi.fn(async () => ({ png: new Blob(["png"], { type: "image/png" }), composed: false, anchors: [] })) };
});

import { markupStripKey, markupStripKeyUp, PdfMarkupBar, PdfMarkupUndoConfirm } from "../../components/embed/pdf/PdfMarkupBar";
import { PdfMarkupAgentPanel } from "../../components/embed/pdf/PdfMarkupAgentPanel";
import { PdfMarkupDock } from "../../components/embed/pdf/PdfMarkupDock";
/** The harness shows the agent panel open throughout. */
const PINNED: ReadonlySet<string> = new Set(["ask-1:0"]);
import { PdfMarkupLayer } from "../../components/embed/pdf/PdfMarkupLayer";
import { PdfTickBadges, tickBadgesByPage, tickCaption } from "../../components/embed/pdf/PdfMarkupTicks";
import { markupPagePicture } from "../../components/embed/pdf/markupPage";
import { usePdfMarkup, type MarkupEdit } from "../../components/embed/pdf/usePdfMarkup";
import { useActivityStore } from "../../stores/activity";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { textMarks } from "../../../mobile-web/src/markup/anchors";
import type { TextRun } from "../../../mobile-web/src/markup/findText";
import {
  addMark,
  EMPTY_LAYER,
  stampSize,
  type BoxMark,
  type InkMark,
  type Layer,
  type StampMark,
  type TickGroup,
} from "../../../mobile-web/src/markup/layer";
import { DEFAULT_PEN_PREFS, readPenPrefs, strokeWidth } from "../../../mobile-web/src/markup/pen";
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
const BOX: BoxMark = { kind: "box", color: "yellow", rect: [100, 100, 50, 50] };
const STROKE: InkMark = { kind: "ink", color: "red", width: 2, points: [[300, 400, 0.5], [400, 400, 0.5]] };
const LAYER = addMark(addMark(EMPTY_LAYER, 1, SIZE, BOX), 1, SIZE, STROKE);
/** One line of text: "Hello world" at y 100–112. */
const RUNS: TextRun[] = [{ str: "Hello world", x: 100, y: 100, w: 110, h: 12, eol: true }];

function stubEdit(over: Partial<MarkupEdit> = {}, base: Layer = EMPTY_LAYER): MarkupEdit {
  return {
    layer: base,
    base,
    showSent: true,
    tool: "ink",
    color: "red",
    pen: DEFAULT_PEN_PREFS,
    busy: false,
    note: null,
    add: vi.fn(() => true),
    addAll: vi.fn(() => true),
    scratch: vi.fn(),
    commit: vi.fn(),
    erased: vi.fn(),
    openNote: vi.fn(),
    editNote: vi.fn(),
    editNoteColor: vi.fn(),
    saveNote: vi.fn(),
    cancelNote: vi.fn(),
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

function mount(edit: MarkupEdit) {
  const { container } = render(<PdfMarkupLayer n={1} size={SIZE} scale={1} edit={edit} />);
  return container.querySelector(".file-viewer-pdf-markup-layer") as HTMLDivElement;
}

const down = (el: Element, x: number, y: number, extra: object = {}) =>
  fireEvent.pointerDown(el, { pointerId: 1, pointerType: "mouse", button: 0, clientX: x, clientY: y, ...extra });
const move = (el: Element, x: number, y: number) => fireEvent.pointerMove(el, { pointerId: 1, pointerType: "mouse", clientX: x, clientY: y });
const up = (el: Element, x: number, y: number) => fireEvent.pointerUp(el, { pointerId: 1, pointerType: "mouse", clientX: x, clientY: y });
const called = <T,>(fn: unknown, call = 0, arg = 0) => (fn as ReturnType<typeof vi.fn>).mock.calls[call][arg] as T;

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  // Every layer laid out at the page's own size, at the origin.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    left: 0, top: 0, width: SIZE[0], height: SIZE[1], right: SIZE[0], bottom: SIZE[1], x: 0, y: 0, toJSON() {},
  } as DOMRect);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("the layer's new gestures", () => {
  it("marks the words a text-mark drag crosses, as one undo step", () => {
    const edit = stubEdit({ tool: "textmark", color: "yellow", text: () => RUNS });
    const layer = mount(edit);
    down(layer, 102, 106);
    expect(edit.wantText).toHaveBeenCalledWith(1);
    move(layer, 150, 106);
    up(layer, 205, 106);
    const width = strokeWidth(SIZE[0], { size: DEFAULT_PEN_PREFS.size, style: "pen" });
    const expected = textMarks(RUNS, [102, 106], [205, 106], "highlight", "yellow", width);
    expect(expected.length).toBeGreaterThan(0);
    expect(edit.addAll).toHaveBeenCalledWith(SIZE, new Map([[1, expected]]));
    expect(expected[0].kind).toBe("box");
  });

  it("adds nothing for a text-mark drag on a page whose words are not read yet", () => {
    const edit = stubEdit({ tool: "textmark" });
    const layer = mount(edit);
    down(layer, 102, 106);
    up(layer, 205, 106);
    expect(edit.addAll).toHaveBeenCalledWith(SIZE, new Map([[1, []]]));
  });

  it("places a stamp where the click lands, sized to the page", () => {
    const edit = stubEdit({ tool: "stamp", color: "blue", pen: { ...DEFAULT_PEN_PREFS, tool: "stamp", stamp: "paragraph" } });
    const layer = mount(edit);
    down(layer, 200, 300);
    up(layer, 210, 305);
    expect(called<StampMark>(edit.add, 0, 2)).toEqual({ kind: "stamp", color: "blue", at: [210, 305], size: stampSize(SIZE[0]), symbol: "paragraph" });
  });

  it("straightens a stroke held still at its end", () => {
    vi.useFakeTimers();
    const edit = stubEdit();
    const layer = mount(edit);
    down(layer, 100, 100);
    for (let x = 110; x <= 300; x += 10) move(layer, x, 100 + (x % 20 === 0 ? 1.5 : -1.5));
    act(() => vi.advanceTimersByTime(600));
    up(layer, 300, 101);
    const mark = called<InkMark>(edit.add, 0, 2);
    expect(mark.points).toHaveLength(2);
    expect(mark.points[0].slice(0, 2)).toEqual([100, 100]);
  });

  it("keeps a stroke as drawn when it is not held, or snapping is off", () => {
    vi.useFakeTimers();
    for (const snap of [true, false]) {
      const edit = stubEdit({ pen: { ...DEFAULT_PEN_PREFS, snap } });
      const layer = mount(edit);
      down(layer, 100, 100);
      for (let x = 110; x <= 300; x += 10) move(layer, x, 100 + (x % 20 === 0 ? 8 : -8));
      if (!snap) act(() => vi.advanceTimersByTime(600));
      up(layer, 300, 108);
      expect(called<InkMark>(edit.add, 0, 2).points.length).toBeGreaterThan(2);
      cleanup();
    }
  });

  it("bends only a real pen's pressure by the curve", () => {
    const edit = stubEdit({ pen: { ...DEFAULT_PEN_PREFS, pressure: "light" } });
    const layer = mount(edit);
    down(layer, 100, 100, { pointerType: "pen", pressure: 0.25 });
    fireEvent.pointerUp(layer, { pointerId: 1, pointerType: "pen", clientX: 100, clientY: 100 });
    expect(called<InkMark>(edit.add, 0, 2).points[0][2]).toBeCloseTo(0.25 ** 0.6, 1);
    down(layer, 100, 100);
    up(layer, 100, 100);
    // A mouse draws at the even base width, whatever the curve.
    expect(called<InkMark>(edit.add, 1, 2).points[0][2]).toBe(0.5);
  });

  it("selects the mark under a click, a box of marks, and moves a selection in one step", () => {
    const edit = stubEdit({ tool: "select", pen: { ...DEFAULT_PEN_PREFS, lasso: "rect" } }, LAYER);
    const layer = mount(edit);
    down(layer, 120, 120);
    up(layer, 120, 120);
    expect(edit.select).toHaveBeenLastCalledWith(1, [0]);
    down(layer, 50, 50);
    move(layer, 450, 450);
    up(layer, 450, 450);
    expect(edit.select).toHaveBeenLastCalledWith(1, [0, 1]);
    down(layer, 500, 50);
    up(layer, 500, 50);
    expect(edit.clearSelection).toHaveBeenCalled();
    cleanup();

    const selected = stubEdit({ tool: "select", selection: { n: 1, indices: [0] } }, LAYER);
    const again = mount(selected);
    down(again, 120, 120);
    move(again, 150, 130);
    up(again, 170, 140);
    expect(selected.scratch).toHaveBeenCalled();
    const next = called<Layer>(selected.commitSelection);
    expect(next.pages[1].marks[0]).toEqual({ ...BOX, rect: [150, 120, 50, 50] });
    expect(next.pages[1].marks[1]).toBe(STROKE);
  });

  it("catches the marks a freehand lasso loop runs around", () => {
    const edit = stubEdit({ tool: "select" }, LAYER);
    const layer = mount(edit);
    // A loop around the box only.
    down(layer, 80, 80);
    move(layer, 180, 80);
    move(layer, 180, 180);
    move(layer, 80, 180);
    up(layer, 80, 90);
    expect(edit.select).toHaveBeenLastCalledWith(1, [0]);
  });

  it("resizes the selection from its corner handle and copies it from its bar", () => {
    const selected = stubEdit({ tool: "select", selection: { n: 1, indices: [0] } }, LAYER);
    const layer = mount(selected);
    // The box spans 100–150; its handle sits just past the corner.
    down(layer, 153, 153);
    move(layer, 203, 203);
    up(layer, 203, 203);
    expect(selected.scratch).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(selected.copySelection).toHaveBeenCalledWith(16);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(selected.deleteSelection).toHaveBeenCalled();
  });

  it("erases whole strokes by default and only highlights when asked", () => {
    const edit = stubEdit({ tool: "eraser" }, LAYER);
    const layer = mount(edit);
    down(layer, 350, 400);
    up(layer, 350, 400);
    const erased = called<Layer>(edit.commit);
    expect(erased.pages[1].marks).toEqual([BOX]);
    cleanup();
    const only = stubEdit({ tool: "eraser", pen: { ...DEFAULT_PEN_PREFS, eraseHighlights: true } }, LAYER);
    const again = mount(only);
    down(again, 350, 400);
    up(again, 350, 400);
    expect(only.commit).not.toHaveBeenCalled();
  });

  it("changes a note's colour from its card", () => {
    const edit = stubEdit({
      tool: "text",
      note: { n: 1, pageSize: SIZE, at: [50, 50], mark: null, text: "teh", color: "red", size: 15 },
    });
    mount(edit);
    expect(screen.getByRole("button", { name: "Colour: Red" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Colour: Yellow" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Colour: Blue" }));
    expect(edit.editNoteColor).toHaveBeenCalledWith("blue");
  });
});

function agentTab(key: string, scheduleTargetId: string, label: string): TabEntry {
  return { key, label, cmd: "claude", cwd: "/home/u/paper", kind: "agent", scheduleTargetId } as TabEntry;
}

/** The real hook under the strip and page 1's layer. */
function Harness() {
  const markup = usePdfMarkup({
    projectId: "p1",
    scope: "p1",
    path: PATH,
    active: true,
    visible: true,
    pageCount: 3,
    docSize: 9_000,
    docVersion: 0,
  });
  return (
    // The viewer's markup keys, as `PdfViewer` and `ImageView` bind them.
    <div
      data-testid="host"
      onKeyDown={(event) => {
        if (markupStripKey(markup, event)) event.preventDefault();
      }}
      onKeyUp={(event) => {
        if (markupStripKeyUp(markup, event)) event.preventDefault();
      }}
    >
      <><PdfMarkupBar markup={markup} onDone={() => {}} /><PdfMarkupAgentPanel markup={markup} pinned={PINNED} onReload={() => {}} /><PdfMarkupDock markup={markup} page={1} /><PdfMarkupUndoConfirm markup={markup} onReload={() => {}} /></>
      <PdfMarkupLayer n={1} size={SIZE} scale={1} edit={markup.edit} />
    </div>
  );
}

const submitButton = () => screen.getByRole("button", { name: "Send to agent" }) as HTMLButtonElement;
const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");
const lastSaved = (): Layer | undefined => {
  const calls = mocks.saveLayer.mock.calls as unknown as [string, Layer][];
  return calls[calls.length - 1]?.[1];
};
const pageLayer = () => document.querySelector(".file-viewer-pdf-markup-layer") as HTMLDivElement;

describe("the strip's new tools over the real hook", () => {
  beforeEach(() => {
    mocks.invoke.mockReset();
    mocks.invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      const fromMarkups = markups.handle(command, args as Record<string, unknown> | undefined);
      if (fromMarkups) return fromMarkups;
      if (command === "file_mtime") return 1_790_000_000;
      if (command === "pdf_markup_submit") return { prompt: "Look at the marked copy." };
      return null;
    });
    mocks.queuePromptForTab.mockReset();
    mocks.queuePromptForTab.mockResolvedValue({ pruned: 0, id: "sched-1" });
    mocks.holdPhonePrompt.mockReset();
    mocks.loadLayer.mockReset();
  markups = bridged();
    mocks.loadLayer.mockResolvedValue({ layer: LAYER, fingerprint: { size: 9_000, modified: 1_790_000_000 }, saved: 1 });
    mocks.saveLayer.mockClear();
    useTabsStore.setState({ tabsByScope: { p1: [agentTab("t1", "s1", "Claude")] } });
    useActivityStore.setState({ busyByTab: {}, attentionByTab: {} });
    useSettingsStore.setState({ settings: null });
  });

  it("selects, recolours, moves and deletes marks — each one undo step", async () => {
    render(<Harness />);
    await waitFor(() => expect(submitButton().disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Lasso" }));
    down(pageLayer(), 120, 120);
    up(pageLayer(), 120, 120);
    const bar = await screen.findByRole("toolbar", { name: "1 selected" });
    // A box may wear the highlighter's colours, its own pressed.
    expect(pressed("Colour: Yellow")).toBe("true");
    fireEvent.click(within(bar).getByRole("button", { name: "Colour: Blue" }));
    await waitFor(() => expect(lastSaved()?.pages[1].marks[0]).toEqual({ ...BOX, color: "blue" }));
    expect(screen.getByRole("toolbar", { name: "1 selected" })).toBeTruthy();
    // Dragged by its outline.
    down(pageLayer(), 120, 120);
    move(pageLayer(), 140, 130);
    up(pageLayer(), 160, 140);
    await waitFor(() => expect(lastSaved()?.pages[1].marks[0]).toEqual({ ...BOX, color: "blue", rect: [140, 120, 50, 50] }));
    fireEvent.click(within(screen.getByRole("toolbar", { name: "1 selected" })).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(lastSaved()?.pages[1].marks).toEqual([STROKE]));
    expect(screen.queryByRole("toolbar", { name: "1 selected" })).toBeNull();
    // Undo walks back one step at a time; with the lasso armed, the mark it
    // brought back is selected again.
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(lastSaved()?.pages[1].marks[0]).toEqual({ ...BOX, color: "blue", rect: [140, 120, 50, 50] }));
    expect(screen.getByRole("toolbar", { name: "1 selected" })).toBeTruthy();
  });

  it("restyles a selected stroke, comments on it and copies it", async () => {
    render(<Harness />);
    await waitFor(() => expect(submitButton().disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Lasso" }));
    down(pageLayer(), 350, 400);
    up(pageLayer(), 350, 400);
    const bar = await screen.findByRole("toolbar", { name: "1 selected" });
    fireEvent.change(within(bar).getByRole("combobox", { name: "Pen style" }), { target: { value: "dashed" } });
    await waitFor(() => expect(lastSaved()?.pages[1].marks[1]).toEqual({ ...STROKE, style: "dashed" }));
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    const box = screen.getByPlaceholderText("What should change here?");
    fireEvent.change(box, { target: { value: "  make this\nbold  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(lastSaved()?.pages[1].marks[1]).toEqual({ ...STROKE, style: "dashed", comment: "make this bold" }));
    // Still selected: the comment opens again with its words, and goes.
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    expect((screen.getByPlaceholderText("What should change here?") as HTMLTextAreaElement).value).toBe("make this bold");
    fireEvent.click(screen.getByRole("button", { name: "Remove comment" }));
    await waitFor(() => expect(lastSaved()?.pages[1].marks[1]).toEqual({ ...STROKE, style: "dashed" }));
    // A copy lands beside it, without the comment, and is what is selected.
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(lastSaved()?.pages[1].marks).toHaveLength(3));
    expect(lastSaved()?.pages[1].marks[2]).toMatchObject({ kind: "ink", style: "dashed" });
  });

  it("opens the armed tool's options on a second press, and only then", async () => {
    render(<Harness />);
    await waitFor(() => expect(submitButton().disabled).toBe(false));
    expect(screen.queryByRole("group", { name: "Pen: options" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pen" }));
    const options = screen.getByRole("group", { name: "Pen: options" });
    expect(within(options).getAllByRole("button", { name: /^Colour: / }).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Colour: Red", "Colour: Blue", "Colour: Black", "Colour: Green", "Colour: Orange", "Colour: Purple",
    ]);
    fireEvent.click(within(options).getByRole("button", { name: "Arrow" }));
    expect(pressed("Arrow")).toBe("true");
    fireEvent.change(within(options).getByRole("slider", { name: "Size" }), { target: { value: "7" } });
    expect((within(options).getByRole("slider", { name: "Size" }) as HTMLInputElement).value).toBe("7");
    // Pressed again it closes; another tool arms with its options shut.
    fireEvent.click(screen.getByRole("button", { name: "Pen" }));
    expect(screen.queryByRole("group", { name: "Pen: options" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Highlighter" }));
    expect(screen.queryByRole("group", { name: "Highlighter: options" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Highlighter" }));
    const hl = screen.getByRole("group", { name: "Highlighter: options" });
    expect(within(hl).getAllByRole("button", { name: /^Colour: / }).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Colour: Yellow", "Colour: Green", "Colour: Pink", "Colour: Blue",
    ]);
    expect((within(hl).getByRole("checkbox", { name: "Straight lines" }) as HTMLInputElement).checked).toBe(true);
  });

  it("arms a favourite from its dot, saves one and resets them", async () => {
    render(<Harness />);
    await waitFor(() => expect(submitButton().disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Favourite 4" }));
    expect(pressed("Highlighter")).toBe("true");
    expect(pressed("Favourite 4")).toBe("true");
    // A fifth favourite: the highlighter in pink.
    fireEvent.click(screen.getByRole("button", { name: "Highlighter" }));
    fireEvent.click(screen.getByRole("button", { name: "Colour: Pink" }));
    fireEvent.click(screen.getByRole("button", { name: "Save as favourite" }));
    expect(pressed("Favourite 5")).toBe("true");
    // Right-click takes one out.
    fireEvent.contextMenu(screen.getByRole("button", { name: "Favourite 1" }));
    expect(screen.queryByRole("button", { name: "Favourite 5" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Reset favourites/ }));
    expect(screen.getAllByRole("button", { name: /^Favourite \d$/ })).toHaveLength(4);
  });

  it("switches snapping and steps the pressure curve in the ⋯ menu", async () => {
    render(<Harness />);
    await waitFor(() => expect(submitButton().disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    const snap = screen.getByRole("menuitemcheckbox", { name: /Straighten a held stroke/ });
    expect(snap.getAttribute("aria-checked")).toBe("true");
    const pressure = screen.getByRole("menuitem", { name: /Pen pressure/ });
    expect(pressure.textContent).toContain("Normal");
    fireEvent.click(pressure);
    expect(screen.getByRole("menuitem", { name: /Pen pressure/ }).textContent).toContain("Firm");
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /Straighten a held stroke/ }));
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("menuitemcheckbox", { name: /Straighten a held stroke/ }).getAttribute("aria-checked")).toBe("false");
  });

  it("arms a tip or a style from the pen's kind row, and P walks the five kinds while it is open", async () => {
    render(<Harness />);
    await waitFor(() => expect(submitButton().disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Pen" }));
    const options = screen.getByRole("group", { name: "Pen: options" });
    const row = within(options).getByRole("group", { name: "Pen" });
    expect(within(row).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Ballpoint", "Fountain pen", "Brush pen", "Dashed", "Arrow"]);
    expect(pressed("Fountain pen")).toBe("true");
    fireEvent.click(within(row).getByRole("button", { name: "Brush pen" }));
    expect(readPenPrefs()).toMatchObject({ tool: "ink", style: "pen", tip: "brush" });
    // The dock's pen names its kind.
    expect(screen.getByRole("button", { name: "Pen" }).title).toContain("Pen: Brush pen");
    fireEvent.click(within(row).getByRole("button", { name: "Dashed" }));
    expect(readPenPrefs()).toMatchObject({ style: "dashed", tip: "brush" });
    // P, the options open: arrow, ballpoint, fountain pen, brush pen, dashed.
    const host = screen.getByTestId("host");
    const walked: string[] = [];
    for (let i = 0; i < 5; i++) {
      fireEvent.keyDown(host, { key: "p" });
      walked.push(within(row).getAllByRole("button").find((b) => b.getAttribute("aria-pressed") === "true")!.getAttribute("aria-label")!);
    }
    expect(walked).toEqual(["Arrow", "Ballpoint", "Fountain pen", "Brush pen", "Dashed"]);
    expect(screen.getByRole("group", { name: "Pen: options" })).toBeTruthy();
    // With the options shut, P opens them as before.
    fireEvent.keyDown(host, { key: "Escape" });
    fireEvent.keyDown(host, { key: "p" });
    expect(screen.getByRole("group", { name: "Pen: options" })).toBeTruthy();
    expect(readPenPrefs().style).toBe("dashed");
  });

  it("keeps a pen's tip in its favourite: saved, named, armed by click and by Shift+digit", async () => {
    render(<Harness />);
    await waitFor(() => expect(submitButton().disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Pen" }));
    fireEvent.click(screen.getByRole("button", { name: "Brush pen" }));
    fireEvent.click(screen.getByRole("button", { name: "Colour: Green" }));
    fireEvent.click(screen.getByRole("button", { name: "Save as favourite" }));
    const saved = screen.getByRole("button", { name: "Favourite 5" });
    expect(saved.title).toContain("Favourite 5 (Brush pen)");
    expect(readPenPrefs().presets[4]).toEqual({ tool: "ink", color: "green", style: "pen", size: DEFAULT_PEN_PREFS.size, tip: "brush" });
    // The favourites saved before tips name none.
    expect(screen.getByRole("button", { name: "Favourite 1" }).title).toMatch(/^Favourite 1: click/);
    fireEvent.click(screen.getByRole("button", { name: "Ballpoint" }));
    expect(saved.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(saved);
    expect(readPenPrefs().tip).toBe("brush");
    fireEvent.click(screen.getByRole("button", { name: "Pen" }));
    fireEvent.click(screen.getByRole("button", { name: "Ballpoint" }));
    fireEvent.keyDown(screen.getByTestId("host"), { key: "%", code: "Digit5", shiftKey: true });
    expect(readPenPrefs().tip).toBe("brush");
  });

  it("gives the tool back after one erasing gesture with Eraser returns on — not while E is held", async () => {
    render(<Harness />);
    await waitFor(() => expect(submitButton().disabled).toBe(false));
    // Off (the default), the eraser stays after a gesture.
    fireEvent.click(screen.getByRole("button", { name: "Eraser" }));
    down(pageLayer(), 20, 20);
    up(pageLayer(), 30, 20);
    expect(pressed("Eraser")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Eraser" }));
    const returns = screen.getByRole("checkbox", { name: "Return to the pen after erasing" });
    expect(returns.closest("label")!.title).toBe("After one erasing stroke, the tool you had before comes back.");
    fireEvent.click(returns);
    expect(readPenPrefs().eraserReturns).toBe(true);
    // The tool armed before the eraser comes back: here the lasso.
    fireEvent.click(screen.getByRole("button", { name: "Lasso" }));
    fireEvent.click(screen.getByRole("button", { name: "Eraser" }));
    down(pageLayer(), 350, 400);
    up(pageLayer(), 350, 400);
    await waitFor(() => expect(lastSaved()?.pages[1].marks).toEqual([BOX]));
    expect(pressed("Lasso")).toBe("true");
    // The area eraser too.
    fireEvent.click(screen.getByRole("button", { name: "Pen" }));
    fireEvent.click(screen.getByRole("button", { name: "Eraser" }));
    fireEvent.click(screen.getByRole("button", { name: "Eraser" }));
    fireEvent.click(screen.getByRole("button", { name: "Area" }));
    down(pageLayer(), 10, 10);
    move(pageLayer(), 50, 50);
    up(pageLayer(), 50, 50);
    expect(pressed("Pen")).toBe("true");
    // A held E erases until it is let go, gesture or not.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const host = screen.getByTestId("host");
    fireEvent.keyDown(host, { key: "e" });
    act(() => { vi.advanceTimersByTime(400); });
    expect(pressed("Eraser")).toBe("true");
    down(pageLayer(), 20, 20);
    up(pageLayer(), 30, 20);
    expect(pressed("Eraser")).toBe("true");
    fireEvent.keyUp(host, { key: "e" });
    expect(pressed("Pen")).toBe("true");
  });

  it("keeps the box, the stamps and the text marks in the Proof slot", async () => {
    render(<Harness />);
    await waitFor(() => expect(submitButton().disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Proofreading marks" }));
    expect(pressed("Proofreading marks")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Proofreading marks" }));
    const grid = screen.getByRole("group", { name: "Proofreading marks: options" });
    expect(within(grid).getByRole("button", { name: /Box/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(grid).getByRole("button", { name: /Swap/ }));
    expect(within(grid).getByRole("button", { name: /Swap/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(grid).getByRole("button", { name: /Underline/ }));
    expect(within(grid).getByRole("button", { name: /Underline/ }).getAttribute("aria-pressed")).toBe("true");
    // Underlining draws in ink: no yellow.
    expect(screen.queryByRole("button", { name: "Colour: Yellow" })).toBeNull();
  });

  it("brings the cached undo steps of the revision read back, and caches them with each write", async () => {
    mocks.loadUndo.mockResolvedValueOnce([EMPTY_LAYER]);
    render(<Harness />);
    await waitFor(() => expect(submitButton().disabled).toBe(false));
    // Asked for the revision the object was read at.
    expect(mocks.loadUndo).toHaveBeenCalledWith(expect.stringMatching(/^mk-/), 1);
    const undo = screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement;
    expect(undo.disabled).toBe(false);
    fireEvent.click(undo);
    await waitFor(() => expect(lastSaved()).toEqual(EMPTY_LAYER));
    // Redo puts the layer back, cached with the step before it.
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    await waitFor(() => expect(lastSaved()).toEqual(LAYER));
    await waitFor(() => expect(mocks.saveUndo).toHaveBeenCalled());
    const calls = mocks.saveUndo.mock.calls as unknown as [string, number, Layer[]][];
    expect(calls[calls.length - 1][2]).toEqual([EMPTY_LAYER]);
  });

  it("logs the words each mark was on with the round", async () => {
    vi.mocked(markupPagePicture).mockResolvedValueOnce({
      png: new Blob(["png"], { type: "image/png" }),
      composed: true,
      anchors: [],
      words: ["teh", null],
    });
    render(<Harness />);
    await waitFor(() => expect(submitButton().disabled).toBe(false));
    fireEvent.click(submitButton());
    await waitFor(() => expect(mocks.holdPhonePrompt).toHaveBeenCalled());
    await waitFor(() => expect(lastSaved()?.sent?.log?.[0].words).toEqual({ 1: ["teh", null] }));
  });
});

describe("a ✓ group's before/after caption", () => {
  const word = (str: string): TextRun[] => [{ str, x: 100, y: 100, w: 30, h: 12, eol: true }];
  const mark: BoxMark = { kind: "box", color: "yellow", rect: [98, 99, 34, 14] };
  const sentLayer = (words?: (string | null)[]): Layer => ({
    pages: {},
    sent: { pages: { 1: { size: SIZE, marks: [mark] } }, rounds: 1, log: [{ id: "r1", pages: { 1: [mark] }, ...(words ? { words: { 1: words } } : {}) }] },
  });
  const group: TickGroup = { page: 1, marks: [{ page: 1, index: 0, round: "r1" }], box: [98, 99, 34, 14] };

  it("says what the words were and are, only when both are read and differ", () => {
    expect(tickCaption(sentLayer(["teh"]), group, word("the"))).toEqual({ before: "teh", after: "the" });
    expect(tickCaption(sentLayer(["teh"]), group, word("teh"))).toBeNull();
    expect(tickCaption(sentLayer(["teh"]), group, undefined)).toBeNull();
    expect(tickCaption(sentLayer([null]), group, word("the"))).toBeNull();
    expect(tickCaption(sentLayer(), group, word("the"))).toBeNull();
  });

  it("shows the caption beside the badge", () => {
    const layer = sentLayer(["teh"]);
    const caption = tickCaption(layer, group, word("the"))!;
    const badges = tickBadgesByPage(layer, [group], new Map([[group, caption]])).get(1)!;
    render(<PdfTickBadges badges={badges} size={SIZE} scale={1} disabled={false} onApprove={() => {}} />);
    expect(screen.getByText("Was “teh” · now “the”")).toBeTruthy();
    expect(screen.getByRole("button", { name: /approve/ })).toBeTruthy();
  });
});
