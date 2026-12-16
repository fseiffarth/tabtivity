/**
 * Undo that says what it undoes, a dock that fits a narrow window, Back that
 * closes one thing at a time, and an iPad's hardware keys (`MarkupView`,
 * `docs/markup_usability_plan.md` Step 3 items 7, 8, 9 and 13).
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetPhoneMarkups } from "../helpers/phoneMarkupsFake";

import { EMPTY_LAYER, addMark, type Layer } from "../../../mobile-web/src/markup/layer";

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
import { resetBackStackForTests } from "../../../mobile-web/src/backStack";

const PICTURE = { name: "20261001-120000-plot.png", original: "plot.png", kind: "image/png", size: 4_000, modified: 1_790_000_000 };
const LAYER = addMark(EMPTY_LAYER, 1, [800, 600], { kind: "ink", color: "red", width: 2, points: [[100, 100, 0.5], [140, 130, 0.5]] });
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

async function open(layer: Layer | null = LAYER, past: Layer[] = [EMPTY_LAYER], onClose: () => void = () => {}) {
  store.loadLayer.mockResolvedValue(layer && { layer, fingerprint: { size: PICTURE.size, modified: PICTURE.modified }, saved: 1, past });
  store.saveLayer.mockClear();
  const view = render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={() => "sent"} onClose={onClose} />);
  showPicture();
  await waitFor(() => expect(store.loadLayer).toHaveBeenCalled());
  await act(async () => {});
  return { page: view.container.querySelector(".markup-page-layer") as HTMLCanvasElement, view };
}
const popstate = () => act(() => { window.dispatchEvent(new PopStateEvent("popstate")); });
const tapAt = (page: Element, at: [number, number]) => {
  const init = { pointerId: 1, pointerType: "mouse", clientX: px(at[0]), clientY: px(at[1]) };
  fireEvent.pointerDown(page, init);
  fireEvent.pointerUp(page, init);
};
const key = (init: KeyboardEventInit, target: Element | Window = window) => fireEvent.keyDown(target, init);

beforeEach(() => {
  resetPhoneMarkups();
  resetBackStackForTests();
  // The history stays put; the test delivers each Back's popstate itself.
  vi.spyOn(window.history, "pushState").mockImplementation(() => {});
  vi.spyOn(window.history, "back").mockImplementation(() => {});
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 })));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("MarkupView · undo says what it undoes", () => {
  it("titles the buttons with the step, and a toast says it after", async () => {
    await open();
    const undo = screen.getByRole("button", { name: "Undo" });
    const redo = screen.getByRole("button", { name: "Redo" });
    expect(undo.getAttribute("title")).toBe("Undo draw · page 1");
    fireEvent.click(undo);
    await waitFor(() => expect(lastSaved()).toEqual(EMPTY_LAYER));
    expect(screen.getByRole("button", { name: "Undo draw · page 1" })).toBeTruthy();
    expect(redo.getAttribute("title")).toBe("Redo draw · page 1");
    fireEvent.click(redo);
    await waitFor(() => expect(lastSaved()).toEqual(LAYER));
    expect(screen.getByRole("button", { name: "Redo draw · page 1" })).toBeTruthy();
    // Tapping the toast goes to the change (nothing to scroll to here, but it is a control).
    fireEvent.click(screen.getByRole("button", { name: "Redo draw · page 1" }));
  });

  it("says a clear of several marks with its count", async () => {
    const two = addMark(LAYER, 1, [800, 600], { kind: "box", color: "yellow", rect: [300, 300, 40, 20] });
    await open(two, [LAYER]);
    expect(screen.getByRole("button", { name: "Undo" }).getAttribute("title")).toBe("Undo draw · page 1");
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: /^Clear page/ }));
    expect(screen.getByRole("button", { name: "Undo" }).getAttribute("title")).toBe("Undo clear · page 1");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByRole("button", { name: "Undo clear · page 1 · 2 marks" })).toBeTruthy();
  });

  it("selects the marks an undo brought back while the select tool is armed", async () => {
    const { view } = await open();
    fireEvent.click(screen.getByRole("button", { name: "Lasso" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(lastSaved()).toEqual(EMPTY_LAYER));
    expect(view.container.querySelector(".markup-selection")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    await waitFor(() => expect(view.container.querySelector(".markup-selection")).toBeTruthy());
  });
});

describe("MarkupView · the dock fits a narrow window", () => {
  const media = (narrow: boolean) => vi.stubGlobal("matchMedia", (query: string) => ({
    matches: narrow && query.includes("440"), media: query, addEventListener: () => {}, removeEventListener: () => {},
  }));

  it("keeps Undo and Redo in the dock when the window is wide", async () => {
    media(false);
    await open();
    const toolbar = within(screen.getByRole("toolbar", { name: "Markup tools" }));
    expect(toolbar.getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(toolbar.getByRole("button", { name: "Redo" })).toBeTruthy();
  });

  it("moves them into the head beside Done below 440 px", async () => {
    media(true);
    const { view } = await open();
    const toolbar = within(screen.getByRole("toolbar", { name: "Markup tools" }));
    expect(toolbar.queryByRole("button", { name: "Undo" })).toBeNull();
    const head = within(view.container.querySelector(".outbox-viewer-head") as HTMLElement);
    expect(head.getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(head.getByRole("button", { name: "Redo" })).toBeTruthy();
    fireEvent.click(head.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(lastSaved()).toEqual(EMPTY_LAYER));
  });
});

describe("MarkupView · Back closes one thing at a time", () => {
  it("closes the options, then the selection, then marking", async () => {
    const onClose = vi.fn();
    const { page, view } = await open(LAYER, [], onClose);
    fireEvent.click(screen.getByRole("button", { name: "Lasso" }));
    tapAt(page, [120, 115]);
    expect(view.container.querySelector(".markup-selection")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: /^Clear all marks/ })).toBeTruthy();
    popstate();
    expect(screen.queryByRole("button", { name: /^Clear all marks/ })).toBeNull();
    expect(view.container.querySelector(".markup-selection")).toBeTruthy();
    popstate();
    expect(view.container.querySelector(".markup-selection")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    popstate();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("MarkupView · a hardware keyboard", () => {
  it("undoes with ⌘/Ctrl+Z and redoes with ⇧⌘Z or Ctrl+Y", async () => {
    await open();
    key({ key: "z", ctrlKey: true });
    await waitFor(() => expect(lastSaved()).toEqual(EMPTY_LAYER));
    key({ key: "z", metaKey: true, shiftKey: true });
    await waitFor(() => expect(lastSaved()).toEqual(LAYER));
    key({ key: "z", metaKey: true });
    await waitFor(() => expect(lastSaved()).toEqual(EMPTY_LAYER));
    key({ key: "y", ctrlKey: true });
    await waitFor(() => expect(lastSaved()).toEqual(LAYER));
  });

  it("deletes the selection with Delete", async () => {
    const { page } = await open();
    fireEvent.click(screen.getByRole("button", { name: "Lasso" }));
    tapAt(page, [120, 115]);
    key({ key: "Delete" });
    await waitFor(() => expect(lastSaved()?.pages[1]).toBeUndefined());
  });

  it("closes the options, then the selection, then marking with Escape", async () => {
    const onClose = vi.fn();
    const { page, view } = await open(LAYER, [], onClose);
    fireEvent.click(screen.getByRole("button", { name: "Lasso" }));
    tapAt(page, [120, 115]);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    key({ key: "Escape" });
    expect(screen.queryByRole("button", { name: /^Clear all marks/ })).toBeNull();
    expect(view.container.querySelector(".markup-selection")).toBeTruthy();
    key({ key: "Escape" });
    expect(view.container.querySelector(".markup-selection")).toBeNull();
    key({ key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("edits a selected note with Enter", async () => {
    const note = addMark(EMPTY_LAYER, 1, [800, 600], { kind: "text", color: "black", at: [100, 100], size: 20, text: "hi" });
    const { page } = await open(note, []);
    fireEvent.click(screen.getByRole("button", { name: "Text note" }));
    tapAt(page, [105, 105]);
    expect(screen.queryByRole("textbox")).toBeNull();
    key({ key: "Enter" });
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("hi");
  });

  it("never fires while the reader types in a note, a comment or the message field", async () => {
    const { page } = await open(LAYER, [EMPTY_LAYER]);
    fireEvent.click(screen.getByRole("button", { name: "Text note" }));
    tapAt(page, [300, 300]);
    const field = screen.getByRole("textbox");
    fireEvent.change(field, { target: { value: "typing" } });
    key({ key: "z", ctrlKey: true }, field);
    key({ key: "Backspace" }, field);
    key({ key: "Escape" }, field);
    await act(async () => {});
    // Escape in a note cancels the note (its own key), nothing else moved.
    expect(store.saveLayer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Message for the agent" }));
    const message = within(screen.getByRole("dialog", { name: "Message for the agent" })).getByRole("textbox");
    key({ key: "z", ctrlKey: true }, message);
    await act(async () => {});
    expect(store.saveLayer).not.toHaveBeenCalled();
  });
});
