/**
 * The markup view's Submit (`MarkupView`): each marked page's layer goes up
 * through the inbox first, then the marks to `/markup`, and only the prompt
 * the desktop answers goes into the chat — a step that fails sends nothing
 * and keeps the layer; one that succeeds keeps the view open, the round's
 * marks kept as sent. A note dragged with the note tool moves. And the
 * viewer offers Mark up only where there is a chat to send to — on a PDF
 * switched on and off in the same view, by the pen without a tap, and opened
 * in the mode this phone chose. ⋯ Clear all marks is one undoable step, ↑ ↓
 * step from mark to mark, and an outbox copy of a project file opens that
 * file's own layer (`docs/done/mobile_markup_shared_layer_plan.md`).
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { phoneMarkups, resetPhoneMarkups } from "../helpers/phoneMarkupsFake";

import { EMPTY_LAYER, addMark, stampSize, type Layer } from "../../../mobile-web/src/markup/layer";
import { DEFAULT_PRESETS, readPenPrefs, strokeWidth } from "../../../mobile-web/src/markup/pen";

const store = vi.hoisted(() => ({
  loadLayer: vi.fn(),
  saveLayer: vi.fn(async (..._args: unknown[]) => ({ status: "saved", stamp: 2 })),
  clearLayer: vi.fn(async () => true),
  moveLayer: vi.fn(async () => true),
  saveUndo: vi.fn(async (..._args: unknown[]) => true),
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
import { DEFAULT_MARKUP_INSTRUCTION, readMarkupAsk, readMarkupInstruction, writeMarkupAsk, writeMarkupInstruction } from "../../../mobile-web/src/markupInstruction";
import { writeMarkupOpen } from "../../../mobile-web/src/markupOpen";
import { OutboxViewer, type MarkupSend } from "../../../mobile-web/src/components/OutboxViewer";
import { NAMES, storageDashKey } from "../../lib/brand";

const PICTURE = { name: "20261001-120000-plot.png", original: "plot.png", kind: "image/png", size: 4_000, modified: 1_790_000_000 };
const LAYER = addMark(EMPTY_LAYER, 1, [800, 600], { kind: "ink", color: "red", width: 2, points: [[10, 10, 0.5], [40, 30, 0.5]] });

type Call = { url: string; method: string; body?: BodyInit | null };

function desktop(failUpload = false) {
  const calls: Call[] = [];
  let uploads = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET", body: init?.body });
    if (url.includes("/inbox?name=")) {
      if (failUpload) return new Response(JSON.stringify({ error: "inbox_full" }), { status: 507 });
      uploads += 1;
      const name = decodeURIComponent(url.split("name=")[1]);
      return new Response(JSON.stringify({ attachment: { name, reference: `${NAMES.inboxDir}/2026-${uploads}-${name}`, size: 6 } }), { status: 201 });
    }
    if (url.endsWith("/markup")) return new Response(JSON.stringify({ prompt: "Apply the changes I marked by hand on `plot.png`.", marked: null }), { status: 200 });
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  }));
  return calls;
}

function showPicture() {
  const image = screen.getByAltText("plot.png") as HTMLImageElement;
  Object.defineProperty(image, "naturalWidth", { value: 800 });
  Object.defineProperty(image, "naturalHeight", { value: 600 });
  fireEvent.load(image);
}

beforeEach(() => {
  resetPhoneMarkups();
  localStorage.clear();
  store.loadLayer.mockResolvedValue({ layer: LAYER, fingerprint: { size: PICTURE.size, modified: PICTURE.modified }, saved: 1 });
  store.clearLayer.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MarkupView", () => {
  it("uploads the layer and the marked picture, then sends the desktop's prompt", async () => {
    const calls = desktop();
    const onSend = vi.fn((): MarkupSend => "sent");
    const onClose = vi.fn();
    store.saveLayer.mockClear();
    render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={onSend} onClose={onClose} />);
    showPicture();
    const submit = await screen.findByRole("button", { name: "Send to agent" }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("Apply the changes I marked by hand on `plot.png`."));
    const posts = calls.filter((call) => call.method === "POST").map((call) => call.url);
    expect(posts).toEqual([
      "/api/v1/tabs/t1/inbox?name=plot-p1-layer.png",
      "/api/v1/tabs/t1/inbox?name=plot-marked.png",
      "/api/v1/tabs/t1/markup",
    ]);
    const body = JSON.parse(String(calls.find((call) => call.url.endsWith("/markup"))!.body));
    expect(body).toEqual({
      source: { outbox: PICTURE.name },
      pages: [{ n: 1, size: [800, 600], marks: LAYER.pages[1].marks, layer: `${NAMES.inboxDir}/2026-1-plot-p1-layer.png` }],
      picture: `${NAMES.inboxDir}/2026-2-plot-marked.png`,
      // Apply marks directly is on unset.
      mode: "apply",
      // The round the agent's ticks come back under (`mintRound`).
      round: expect.stringMatching(/^[a-z0-9]{8}$/),
      // From the chat (`onSend`): no `origin`, so the prompt's asking line is
      // the chat's own.
      // The markup object after the Submit, written by the host with the
      // round (`docs/markup_objects_plan.md` §2.3): the marks on the sent side.
      markup: { base: 1, change: expect.objectContaining({ pages: { 1: null }, sentPages: { 1: expect.objectContaining({ marks: LAYER.pages[1].marks }) } }) },
    });
    // The view stays open; the marks are kept as sent, not cleared.
    await waitFor(() => {
      const calls = store.saveLayer.mock.calls as unknown as [string, Layer][];
      const saved = calls[calls.length - 1];
      expect(saved?.[0]).toBe("p1:outbox:20261001-120000-plot.png");
      expect(saved?.[1]).toEqual({ pages: {}, sent: { pages: LAYER.pages, rounds: 1, log: [{ id: body.round, pages: { 1: LAYER.pages[1].marks } }] } });
    });
    expect(store.clearLayer).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("toolbar", { name: "Markup tools" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send to agent" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("sends the instruction worded in the phone's settings, and only once it differs from the default", async () => {
    writeMarkupInstruction(`  ${DEFAULT_MARKUP_INSTRUCTION}  `);
    expect(readMarkupInstruction()).toBeNull();
    writeMarkupInstruction("Fix only the typos.\u0007\nAsk me first.");
    expect(readMarkupInstruction()).toBe("Fix only the typos.\nAsk me first.");
    const calls = desktop();
    const onSend = vi.fn((): MarkupSend => "sent");
    render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={onSend} onClose={() => {}} />);
    showPicture();
    const submit = await screen.findByRole("button", { name: "Send to agent" }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(onSend).toHaveBeenCalled());
    const body = JSON.parse(String(calls.find((call) => call.url.endsWith("/markup"))!.body));
    expect(body.instruction).toBe("Fix only the typos.\nAsk me first.");
    expect(body).not.toHaveProperty("ask");
  });

  it("sends the asking dial's stop once it is off the default", async () => {
    writeMarkupAsk(9);
    expect(readMarkupAsk()).toBe(4);
    const calls = desktop();
    const onSend = vi.fn((): MarkupSend => "sent");
    render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={onSend} onClose={() => {}} />);
    showPicture();
    const submit = await screen.findByRole("button", { name: "Send to agent" }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(onSend).toHaveBeenCalled());
    const body = JSON.parse(String(calls.find((call) => call.url.endsWith("/markup"))!.body));
    expect(body.ask).toBe(4);
  });

  it("sends nothing and keeps the layer when an upload fails", async () => {
    const calls = desktop(true);
    const onSend = vi.fn((): MarkupSend => "sent");
    render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={onSend} onClose={() => {}} />);
    showPicture();
    const submit = await screen.findByRole("button", { name: "Send to agent" }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    expect(await screen.findByText(/page 1 could not be uploaded \(the project's inbox is full\)/)).toBeTruthy();
    expect(onSend).not.toHaveBeenCalled();
    expect(calls.some((call) => call.url.endsWith("/markup"))).toBe(false);
    expect(store.clearLayer).not.toHaveBeenCalled();
  });

  it("moves a note dragged with the note tool, and Done leaves the markup", async () => {
    desktop();
    const note = { kind: "text" as const, color: "black" as const, at: [100, 100] as [number, number], size: 20, text: "hi" };
    store.loadLayer.mockResolvedValue({ layer: addMark(EMPTY_LAYER, 1, [800, 600], note), fingerprint: { size: PICTURE.size, modified: PICTURE.modified }, saved: 1 });
    store.saveLayer.mockClear();
    const onClose = vi.fn();
    const { container } = render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={() => "sent"} onClose={onClose} />);
    showPicture();
    await waitFor(() => expect((screen.getByRole("button", { name: "Send to agent" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Text note" }));
    // The page is 336 CSS pixels wide here: 800 / 336 page units a pixel.
    const px = (units: number) => units * 336 / 800;
    const canvas = container.querySelector(".markup-page-layer")!;
    fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: "mouse", clientX: px(110), clientY: px(110) });
    fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: "mouse", clientX: px(210), clientY: px(160) });
    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: "mouse", clientX: px(210), clientY: px(160) });
    await waitFor(() => {
      const calls = store.saveLayer.mock.calls as unknown as [string, Layer][];
      const saved = calls[calls.length - 1];
      expect(saved?.[1].pages[1].marks).toEqual([{ ...note, at: [200, 150] }]);
    });
    // A drag is not a tap: no note editor opened.
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("draws in the pen style, size and colour picked from the well, and erases a dragged area", async () => {
    desktop();
    store.saveLayer.mockClear();
    const { container } = render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={() => "sent"} onClose={() => {}} />);
    showPicture();
    await waitFor(() => expect((screen.getByRole("button", { name: "Send to agent" }) as HTMLButtonElement).disabled).toBe(false));
    const lastSaved = () => {
      const calls = store.saveLayer.mock.calls as unknown as [string, Layer][];
      return calls[calls.length - 1]?.[1];
    };
    // The highlighter is a tool; tapped again, its sheet opens.
    fireEvent.click(screen.getByRole("button", { name: "Highlighter" }));
    fireEvent.click(screen.getByRole("button", { name: "Highlighter" }));
    const options = () => within(screen.getByRole("group", { name: "Highlighter: options" }));
    // Red is ink's, not the highlighter's.
    expect(options().queryByRole("button", { name: "Red" })).toBeNull();
    fireEvent.change(options().getByRole("slider", { name: "Size" }), { target: { value: "6" } });
    // Colours are plain colours: no meaning is shown beside them.
    expect(options().queryByText(/delete or fix/)).toBeNull();
    fireEvent.click(options().getByRole("button", { name: "Yellow" }));
    const px = (units: number) => units * 336 / 800;
    const canvas = container.querySelector(".markup-page-layer")!;
    fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: "mouse", clientX: px(100), clientY: px(200) });
    fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: "mouse", clientX: px(200), clientY: px(210) });
    fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: "mouse", clientX: px(300), clientY: px(200) });
    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: "mouse", clientX: px(300), clientY: px(200) });
    await waitFor(() => expect(lastSaved()?.pages[1].marks).toHaveLength(2));
    // Straight lines (on by default): the stroke's start and end only.
    expect(lastSaved()!.pages[1].marks[1]).toMatchObject({
      kind: "ink", color: "yellow", style: "marker", width: strokeWidth(800, { size: 6, style: "marker" }), points: [[100, 200, 0.5], [300, 200, 0.5]],
    });
    // The eraser's sheet offers its modes; Area drags a rectangle.
    fireEvent.click(screen.getByRole("button", { name: "Eraser" }));
    fireEvent.click(screen.getByRole("button", { name: "Eraser" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Eraser: options" })).getByRole("button", { name: "Area" }));
    fireEvent.click(screen.getByRole("button", { name: "Eraser" }));
    expect(screen.getByText(/Drag a rectangle/)).toBeTruthy();
    fireEvent.pointerDown(canvas, { pointerId: 2, pointerType: "mouse", clientX: px(0), clientY: px(0) });
    fireEvent.pointerMove(canvas, { pointerId: 2, pointerType: "mouse", clientX: px(800), clientY: px(600) });
    expect(container.querySelector(".markup-area")).toBeTruthy();
    fireEvent.pointerUp(canvas, { pointerId: 2, pointerType: "mouse", clientX: px(800), clientY: px(600) });
    expect(container.querySelector(".markup-area")).toBeNull();
    await waitFor(() => expect(lastSaved()?.pages).toEqual({}));
    // The choices are this phone's, kept for the next view.
    expect(readPenPrefs()).toMatchObject({ tool: "eraser", eraser: "area", size: 6, colors: { highlight: "yellow" } });
  });

  it("clears every page from ⋯ in one step that Undo brings back", async () => {
    desktop();
    const both = addMark(LAYER, 2, [800, 600], { kind: "box", color: "yellow", rect: [5, 5, 50, 10] });
    store.loadLayer.mockResolvedValue({ layer: both, fingerprint: { size: PICTURE.size, modified: PICTURE.modified }, saved: 1 });
    store.saveLayer.mockClear();
    render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={() => "sent"} onClose={() => {}} />);
    showPicture();
    await waitFor(() => expect((screen.getByRole("button", { name: "Send to agent" }) as HTMLButtonElement).disabled).toBe(false));
    const lastSaved = () => {
      const calls = store.saveLayer.mock.calls as unknown as [string, Layer][];
      return calls[calls.length - 1]?.[1];
    };
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: /Clear all marks/ }));
    // The menu closes; every page is empty, saved as such.
    expect(screen.queryByRole("button", { name: /Clear all marks/ })).toBeNull();
    await waitFor(() => expect(lastSaved()?.pages).toEqual({}));
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect((screen.getByRole("button", { name: /Clear all marks/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(lastSaved()).toEqual(both));
  });

  it("steps from mark to mark down and up a PDF's pages", async () => {
    const PDF = { name: "paper.pdf", kind: "application/pdf", size: 9_000, modified: 1_790_000_000 };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 })));
    const scrollTo = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: scrollTo });
    // Two tall pages (600 × 1800): 336 CSS pixels wide here, 1008 high, the
    // second from 1020. A stroke low on page 1, a box high on page 2.
    let layer = addMark(EMPTY_LAYER, 1, [600, 1800], { kind: "ink", color: "red", width: 2, points: [[10, 900, 0.5], [40, 950, 0.5]] });
    layer = addMark(layer, 2, [600, 1800], { kind: "box", color: "yellow", rect: [5, 300, 50, 10] });
    store.loadLayer.mockResolvedValue({ layer, fingerprint: { size: PDF.size, modified: PDF.modified }, saved: 1 });
    const { container } = render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PDF} onSend={() => "sent"} onClose={() => {}} reader={{ actions: null }} />);
    const frame = (container.querySelector("iframe.markup-frame") as HTMLIFrameElement).contentWindow!;
    const say = (data: unknown) => window.dispatchEvent(new MessageEvent("message", { data, origin: "null", source: frame }));
    vi.spyOn(frame, "postMessage").mockImplementation(() => {});
    act(() => { say({ type: "ready" }); say({ type: "meta", pages: [{ w: 600, h: 1800 }, { w: 600, h: 1800 }] }); });
    const previous = await screen.findByRole("button", { name: "Previous mark" }) as HTMLButtonElement;
    const next = screen.getByRole("button", { name: "Next mark" }) as HTMLButtonElement;
    const scroller = container.querySelector(".markup-scroller") as HTMLDivElement;
    const scrollAt = (top: number) => {
      Object.defineProperty(scroller, "scrollTop", { configurable: true, writable: true, value: top });
      fireEvent.scroll(scroller);
    };
    // Each mark goes to a third of the way down the 640 pixel view.
    const first = 900 * 336 / 600 - 640 / 3;
    const second = 1020 + 300 * 336 / 600 - 640 / 3;
    expect(previous.disabled).toBe(true);
    fireEvent.click(next);
    expect(scrollTo).toHaveBeenLastCalledWith({ top: first });
    scrollAt(first);
    expect(previous.disabled).toBe(true);
    fireEvent.click(next);
    expect(scrollTo).toHaveBeenLastCalledWith({ top: second });
    scrollAt(second);
    expect(next.disabled).toBe(true);
    fireEvent.click(previous);
    expect(scrollTo).toHaveBeenLastCalledWith({ top: first });
    Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
  });

  it("shows a slow PDF's download as it comes in and gives up only when it stalls", async () => {
    vi.useFakeTimers();
    try {
      const PDF = { name: "paper.pdf", kind: "application/pdf", size: 6, modified: 1_790_000_000 };
      // The PDF's latest fetch is the one fed.
      let feed!: ReadableStreamDefaultController<Uint8Array>;
      vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => (String(input).includes("/outbox/paper.pdf?")
        ? new Response(new ReadableStream<Uint8Array>({ start: (controller) => { feed = controller; } }), { status: 200, headers: { "content-length": "6" } })
        : new Response(JSON.stringify({ error: "not_found" }), { status: 404 }))));
      store.loadLayer.mockResolvedValue(null);
      const { container } = render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PDF} onSend={() => "sent"} onClose={() => {}} reader={{ actions: null }} />);
      const frame = (container.querySelector("iframe.markup-frame") as HTMLIFrameElement).contentWindow!;
      const posted = vi.spyOn(frame, "postMessage").mockImplementation(() => {});
      await act(async () => { window.dispatchEvent(new MessageEvent("message", { data: { type: "ready" }, origin: "null", source: frame })); await vi.advanceTimersByTimeAsync(0); });
      // A minute of bytes trickling in, one piece every 20 s: never too long.
      for (const piece of [[37, 80], [68, 70]]) {
        await act(async () => { feed.enqueue(new Uint8Array(piece)); await vi.advanceTimersByTimeAsync(20_000); });
      }
      expect(screen.getByText("Loading the file… 4 B of 6 B")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      await act(async () => { feed.enqueue(new Uint8Array([45, 49])); feed.close(); await vi.advanceTimersByTimeAsync(0); });
      const open = posted.mock.calls.find(([message]) => (message as { type?: string }).type === "open");
      expect([...new Uint8Array((open![0] as { bytes: ArrayBuffer }).bytes)]).toEqual([37, 80, 68, 70, 45, 49]);
      expect(screen.getByText("Opening the pages…")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives a PDF up once its download has stalled", async () => {
    vi.useFakeTimers();
    try {
      const PDF = { name: "paper.pdf", kind: "application/pdf", size: 6, modified: 1_790_000_000 };
      vi.stubGlobal("fetch", vi.fn(async (_input: unknown, init?: RequestInit) => new Response(new ReadableStream<Uint8Array>({
        start: (controller) => {
          controller.enqueue(new Uint8Array([37, 80]));
          init?.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
        },
      }), { status: 200 })));
      store.loadLayer.mockResolvedValue(null);
      render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PDF} onSend={() => "sent"} onClose={() => {}} reader={{ actions: null }} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(29_000); });
      expect(screen.queryByRole("alert")).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
      expect(screen.getByRole("alert").textContent).toBe("The file could not be loaded from the desktop.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps Submit off while nothing is marked", async () => {
    desktop();
    store.loadLayer.mockResolvedValue(null);
    render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={() => "sent"} onClose={() => {}} />);
    showPicture();
    await waitFor(() => expect(store.loadLayer).toHaveBeenCalled());
    expect((screen.getByRole("button", { name: "Send to agent" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("OutboxViewer · Mark up", () => {
  const PDF = { name: "paper.pdf", kind: "application/pdf", size: 9_000, modified: 1_790_000_000 };
  const TEXT = { name: "notes.md", kind: "text/plain; charset=utf-8", size: 9, modified: 1_790_000_000 };

  it("offers Mark up on a PDF or picture only where a chat can take it", () => {
    desktop();
    const markup = { tabId: "t1", projectId: "p1", onSend: (): MarkupSend => "sent" };
    const { rerender } = render(<OutboxViewer scope={{ tab: "t1" }} file={PDF} onClose={() => {}} markup={markup} />);
    expect(screen.getByRole("button", { name: "Mark up paper.pdf" })).toBeTruthy();
    rerender(<OutboxViewer scope={{ tab: "t1" }} file={PDF} onClose={() => {}} />);
    expect(screen.queryByRole("button", { name: "Mark up paper.pdf" })).toBeNull();
    rerender(<OutboxViewer scope={{ tab: "t1" }} file={TEXT} onClose={() => {}} markup={markup} />);
    expect(screen.queryByRole("button", { name: /Mark up/ })).toBeNull();
  });

  it("switches a PDF's markup on and off in the same view", async () => {
    desktop();
    writeMarkupOpen("reading");
    store.loadLayer.mockResolvedValue({ layer: LAYER, fingerprint: { size: PDF.size, modified: PDF.modified }, saved: 1 });
    const onClose = vi.fn();
    render(<OutboxViewer scope={{ tab: "t1" }} file={PDF} onClose={onClose} markup={{ tabId: "t1", projectId: "p1", onSend: (): MarkupSend => "sent" }} />);
    const view = screen.getByRole("dialog");
    expect(screen.queryByRole("toolbar")).toBeNull();
    // The marks already made are loaded to be on show, and Mark up says so.
    await waitFor(() => expect(screen.getByRole("button", { name: "Mark up paper.pdf" }).classList.contains("has-marks")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Mark up paper.pdf" }));
    expect(screen.getByRole("toolbar", { name: "Markup tools" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send to agent" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Save" })).toBeNull();
    // The same view, not a second one: the pages and their place stay.
    expect(screen.getByRole("dialog")).toBe(view);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("toolbar")).toBeNull();
    expect(screen.getByRole("link", { name: "Save" })).toBeTruthy();
    expect(screen.getByRole("dialog")).toBe(view);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("offers Share… in ⋯ while marking, where the head's Share gives way to Submit", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => (String(input).includes("/outbox/")
      ? new Response(new Uint8Array([1, 2, 3]))
      : new Response(JSON.stringify({ error: "not_found" }), { status: 404 }))));
    const share = vi.fn((_data: { files: File[] }) => Promise.resolve());
    Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
    Object.defineProperty(navigator, "share", { configurable: true, value: share });
    try {
      writeMarkupOpen("reading");
      render(<OutboxViewer scope={{ tab: "t1" }} file={PDF} onClose={() => {}} markup={{ tabId: "t1", projectId: "p1", onSend: (): MarkupSend => "sent" }} />);
      expect(screen.getByRole("button", { name: "Share…" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Mark up paper.pdf" }));
      expect(screen.queryByRole("button", { name: "Share…" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "More" }));
      fireEvent.click(screen.getByRole("button", { name: /Share…/ }));
      await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
      expect(share.mock.calls[0][0].files[0].name).toBe("paper.pdf");
      // Titled by the name, for share extensions that skip bare files.
      expect(share).toHaveBeenCalledWith(expect.objectContaining({ title: "paper.pdf" }));
      // Still marking: sharing does not leave the marks.
      expect(screen.getByRole("button", { name: "Send to agent" })).toBeTruthy();
    } finally {
      Reflect.deleteProperty(navigator, "canShare");
      Reflect.deleteProperty(navigator, "share");
    }
  });

  it("opens an outbox copy's project file, with its layer, and moves the copy's marks over once", async () => {
    const calls = desktop();
    writeMarkupOpen("reading");
    const copy = { name: "20261004-120000-paper.pdf", original: "paper.pdf", kind: "application/pdf", size: 9_000, modified: 1_790_000_000,
      file_row: { token: "sealed-file", name: "paper.pdf", kind: "application/pdf", size: 9_000, modified: 1_780_000_000, folder: "sealed-folder", place: "docs" } };
    const filesKey = "p1:files:docs/paper.pdf";
    const copyKey = "p1:outbox:20261004-120000-paper.pdf";
    store.loadLayer.mockImplementation(async (key: string) => (key === copyKey ? { layer: LAYER, fingerprint: { size: 9_000, modified: 1_790_000_000 }, saved: 1 } : null));
    store.moveLayer.mockClear();
    store.saveLayer.mockClear();
    const markup = { tabId: "t1", projectId: "p1", onSend: (): MarkupSend => "sent" };
    render(<OutboxViewer scope={{ tab: "t1" }} file={copy} onClose={() => {}} markup={markup} />);
    // The project file's bytes, through the drawer's door — not the copy's.
    await waitFor(() => expect(calls.some((call) => call.url === "/api/v1/projects/p1/files/raw?f=sealed-file")).toBe(true));
    expect(calls.some((call) => call.url.includes("/outbox/"))).toBe(false);
    // The copy's record is adopted into the project file's markup object.
    await waitFor(() => expect(store.loadLayer).toHaveBeenCalledWith(copyKey));
    await waitFor(() => expect(screen.getByRole("button", { name: "Mark up paper.pdf" }).classList.contains("has-marks")).toBe(true));
    expect(phoneMarkups.current.layer("files:sealed-file")).toEqual(LAYER);
    // Stamped with the project file, so it is not called changed.
    expect(phoneMarkups.current.object("files:sealed-file")!.fingerprint).toEqual({ size: 9_000, modified: 1_780_000_000 });
    expect(screen.queryByText(/changed since/)).toBeNull();
    // Save still hands over the copy.
    expect(screen.getByRole("link", { name: "Save" }).getAttribute("href")).toBe("/api/v1/tabs/t1/outbox/20261004-120000-paper.pdf?v=1790000000-9000&download=1");
    cleanup();

    // Opened again: the object holds the marks; the same marks in a record
    // add nothing (never doubled).
    store.loadLayer.mockImplementation(async () => ({ layer: LAYER, fingerprint: { size: 9_000, modified: 1_780_000_000 }, saved: 1 }));
    render(<OutboxViewer scope={{ tab: "t1" }} file={copy} onClose={() => {}} markup={markup} />);
    await waitFor(() => expect(store.loadLayer).toHaveBeenCalledWith(filesKey));
    await waitFor(() => expect(screen.getByRole("button", { name: "Mark up paper.pdf" }).classList.contains("has-marks")).toBe(true));
    expect(phoneMarkups.current.layer("files:sealed-file")).toEqual(LAYER);
    expect(store.moveLayer).not.toHaveBeenCalled();
    cleanup();

    // No project behind the tab: the copy as before.
    store.loadLayer.mockClear();
    render(<OutboxViewer scope={{ tab: "t1" }} file={copy} onClose={() => {}} markup={{ ...markup, projectId: "tab:t1" }} />);
    await waitFor(() => expect(store.loadLayer).toHaveBeenCalledWith("tab:t1:outbox:20261004-120000-paper.pdf"));
    store.loadLayer.mockReset();
  });

  it("draws a PDF inside the app, read only, with ✕ closing back to it", () => {
    desktop();
    store.loadLayer.mockClear();
    store.saveLayer.mockClear();
    const onClose = vi.fn();
    render(<OutboxViewer scope={{ tab: "t1" }} file={PDF} onClose={onClose} />);
    // The pages come from the sealed frame, not the phone's own PDF viewer.
    expect(screen.getByTitle("pdf").getAttribute("src")).toBe("/pdf-frame.html");
    expect(screen.queryByRole("button", { name: /Open paper\.pdf/ })).toBeNull();
    expect(screen.queryByRole("toolbar")).toBeNull();
    expect(screen.getByRole("link", { name: "Save" })).toBeTruthy();
    expect(store.loadLayer).not.toHaveBeenCalled();
    expect(store.saveLayer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("MarkupView · reading", () => {
  const reader = { actions: null };
  const renderReader = () => render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={() => "sent"} onClose={() => {}} reader={reader} />);

  it("lets the pen switch the markup on and keeps the stroke it began", async () => {
    desktop();
    store.loadLayer.mockResolvedValue(null);
    store.saveLayer.mockClear();
    const { container } = renderReader();
    showPicture();
    await waitFor(() => expect(store.loadLayer).toHaveBeenCalled());
    const canvas = container.querySelector(".markup-page-layer")!;
    await waitFor(() => expect(screen.getByRole("button", { name: /^Mark up/ })).toBeTruthy());
    // A finger reads: it scrolls and draws nothing.
    expect(fireEvent.touchStart(canvas, { touches: [{}], changedTouches: [{}] })).toBe(true);
    fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: "touch", clientX: 20, clientY: 20 });
    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: "touch", clientX: 20, clientY: 20 });
    expect(screen.queryByRole("toolbar")).toBeNull();
    // The pen on a page does not scroll it: it marks.
    expect(fireEvent.touchStart(canvas, { touches: [{ touchType: "stylus" }], changedTouches: [{ touchType: "stylus" }] })).toBe(false);
    fireEvent.pointerDown(canvas, { pointerId: 2, pointerType: "pen", pressure: 0.5, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(canvas, { pointerId: 2, pointerType: "pen", pressure: 0.5, clientX: 60, clientY: 40 });
    fireEvent.pointerUp(canvas, { pointerId: 2, pointerType: "pen", pressure: 0.5, clientX: 60, clientY: 40 });
    expect(screen.getByRole("toolbar", { name: "Markup tools" })).toBeTruthy();
    await waitFor(() => {
      const calls = store.saveLayer.mock.calls as unknown as [string, Layer][];
      const marks = calls[calls.length - 1]?.[1].pages[1]?.marks ?? [];
      expect(marks.map((mark) => mark.kind)).toEqual(["ink"]);
    });
    // The first pen here leaves fingers to scroll.
    expect(localStorage.getItem(storageDashKey("markup-pen"))).toBe("1");
  });

  it("opens reading, or marking when this phone asks for it", async () => {
    desktop();
    store.loadLayer.mockResolvedValue(null);
    renderReader();
    showPicture();
    await waitFor(() => expect(store.loadLayer).toHaveBeenCalled());
    expect(screen.queryByRole("toolbar")).toBeNull();
    cleanup();
    writeMarkupOpen("markup");
    renderReader();
    expect(screen.getByRole("toolbar", { name: "Markup tools" })).toBeTruthy();
  });

  it("opens marking on Automatic once only the pen draws here", () => {
    desktop();
    store.loadLayer.mockResolvedValue(null);
    localStorage.setItem(storageDashKey("markup-pen"), "1");
    renderReader();
    expect(screen.getByRole("toolbar", { name: "Markup tools" })).toBeTruthy();
  });

  it("opens marking on Automatic while marks wait to be submitted, and not on Reading", async () => {
    desktop();
    renderReader();
    await waitFor(() => expect(screen.getByRole("toolbar", { name: "Markup tools" })).toBeTruthy());
    cleanup();
    writeMarkupOpen("reading");
    renderReader();
    await waitFor(() => expect(screen.getByRole("button", { name: /^Mark up/ }).classList.contains("has-marks")).toBe(true));
    expect(screen.queryByRole("toolbar")).toBeNull();
  });
});

describe("MarkupView · tools round 2", () => {
  /** The picture is 336 CSS pixels wide here: 800 / 336 page units a pixel. */
  const px = (units: number) => units * 336 / 800;
  const lastSaved = () => {
    const calls = store.saveLayer.mock.calls as unknown as [string, Layer, unknown, unknown, Layer[] | undefined][];
    return calls[calls.length - 1];
  };
  const lastMarks = () => lastSaved()?.[1].pages[1]?.marks ?? [];
  async function open(layer: Layer | null = null) {
    desktop();
    store.loadLayer.mockResolvedValue(layer && { layer, fingerprint: { size: PICTURE.size, modified: PICTURE.modified }, saved: 1 });
    store.saveLayer.mockClear();
    const view = render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={() => "sent"} onClose={() => {}} />);
    showPicture();
    await waitFor(() => expect(store.loadLayer).toHaveBeenCalled());
    await act(async () => {});
    return view.container.querySelector(".markup-page-layer")!;
  }
  type Point = { pointerType?: string; width?: number; height?: number; pressure?: number };
  const stroke = (canvas: Element, points: [number, number][], id = 1, extra: Point = {}) => {
    const init = { pointerId: id, pointerType: "mouse", ...extra };
    fireEvent.pointerDown(canvas, { ...init, clientX: px(points[0][0]), clientY: px(points[0][1]) });
    for (const [x, y] of points.slice(1)) fireEvent.pointerMove(canvas, { ...init, clientX: px(x), clientY: px(y) });
    const [x, y] = points[points.length - 1];
    fireEvent.pointerUp(canvas, { ...init, clientX: px(x), clientY: px(y) });
  };

  /** A Proof mark picked from the slot's grid, the sheet closed again. */
  const proof = (name: RegExp) => {
    fireEvent.click(screen.getByRole("button", { name: "Proofreading marks" }));
    if (!screen.queryByRole("group", { name: "Proofreading marks: options" })) fireEvent.click(screen.getByRole("button", { name: "Proofreading marks" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Proofreading marks: options" })).getByRole("button", { name }));
  };
  const closeSheet = (slot: string) => {
    if (screen.queryByRole("group", { name: `${slot}: options` })) fireEvent.click(screen.getByRole("button", { name: slot }));
  };

  it("says a picture has no text to mark, and marks nothing", async () => {
    const canvas = await open();
    proof(/Highlight/);
    closeSheet("Proofreading marks");
    expect(screen.getByText("No text on this page — draw instead")).toBeTruthy();
    stroke(canvas, [[100, 100], [300, 100]]);
    expect(lastMarks()).toEqual([]);
  });

  it("places the stamp picked in the well with one tap", async () => {
    const canvas = await open(LAYER);
    proof(/Swap/);
    fireEvent.click(within(screen.getByRole("group", { name: "Proofreading marks: options" })).getByRole("button", { name: "Red" }));
    closeSheet("Proofreading marks");
    expect(screen.getByText("Tap where the stamp goes")).toBeTruthy();
    stroke(canvas, [[100, 120]]);
    await waitFor(() => expect(lastMarks()).toHaveLength(2));
    expect(lastMarks()[1]).toEqual({ kind: "stamp", color: "red", at: [100, 120], size: stampSize(800), symbol: "swap" });
  });

  it("selects a mark with a tap, moves it, comments on it and deletes it", async () => {
    const canvas = await open(LAYER);
    fireEvent.click(screen.getByRole("button", { name: "Lasso" }));
    // On the stroke from (10, 10) to (40, 30): dragged 100 units right and down.
    stroke(canvas, [[25, 20], [75, 70], [125, 120]]);
    await waitFor(() => expect(lastMarks()[0]).toMatchObject({ points: [[110, 110, 0.5], [140, 130, 0.5]] }));
    expect(document.querySelector(".markup-selection")).toBeTruthy();
    expect(screen.getByText("1 selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Lasso" }));
    const options = () => within(screen.getByRole("group", { name: "Lasso: options" }));
    fireEvent.click(options().getByRole("button", { name: "Blue" }));
    await waitFor(() => expect(lastMarks()[0]).toMatchObject({ color: "blue" }));
    fireEvent.change(options().getByRole("textbox", { name: "Comment" }), { target: { value: "  too\nlong " } });
    fireEvent.click(options().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(lastMarks()[0]).toMatchObject({ comment: "too long" }));
    fireEvent.click(options().getByRole("button", { name: "Remove comment" }));
    await waitFor(() => expect(lastMarks()[0]).not.toHaveProperty("comment"));
    fireEvent.click(options().getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(lastSaved()?.[1].pages).toEqual({}));
    expect(document.querySelector(".markup-selection")).toBeNull();
  });

  it("selects the marks a dragged rectangle reaches, and a tap on nothing lets them go", async () => {
    const both = addMark(LAYER, 1, [800, 600], { kind: "box", color: "yellow", rect: [200, 200, 50, 20] });
    // Only the pen draws here, yet a finger selects, as it edits notes.
    localStorage.setItem(storageDashKey("markup-pen"), "1");
    const canvas = await open(both);
    fireEvent.click(screen.getByRole("button", { name: "Lasso" }));
    fireEvent.click(screen.getByRole("button", { name: "Lasso" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Lasso: options" })).getByRole("button", { name: "Rectangle" }));
    closeSheet("Lasso");
    // From clear page (a press on a mark would grab it) around both marks.
    stroke(canvas, [[500, 400], [300, 300], [0, 0]]);
    expect(screen.getByText("2 selected")).toBeTruthy();
    stroke(canvas, [[600, 500]], 2, { pointerType: "touch" });
    expect(screen.queryByText("2 selected")).toBeNull();
    expect(document.querySelector(".markup-selection")).toBeNull();
    stroke(canvas, [[225, 210]], 3, { pointerType: "touch" });
    expect(screen.getByText("1 selected")).toBeTruthy();
    // Nothing was drawn or moved: no save.
    expect(store.saveLayer).not.toHaveBeenCalled();
  });

  it("catches the marks a freehand lasso loop runs around, and copies them", async () => {
    const both = addMark(LAYER, 1, [800, 600], { kind: "box", color: "yellow", rect: [200, 200, 50, 20] });
    const canvas = await open(both);
    fireEvent.click(screen.getByRole("button", { name: "Lasso" }));
    // A loop around the box only, begun on clear page.
    stroke(canvas, [[150, 150], [300, 150], [300, 260], [150, 260], [150, 160]]);
    expect(screen.getByText("1 selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Lasso" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Lasso: options" })).getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(lastMarks()).toHaveLength(3));
    expect(lastMarks()[2]).toMatchObject({ kind: "box", color: "yellow", rect: [238.1, 238.1, 50, 20] });
  });

  it("straightens a stroke held still at its end, unless switched off in ⋯", async () => {
    const canvas = await open();
    const wobble: [number, number][] = [[100, 100], [150, 108], [200, 100], [250, 92], [300, 100]];
    vi.useFakeTimers();
    try {
      const init = { pointerId: 1, pointerType: "mouse" };
      fireEvent.pointerDown(canvas, { ...init, clientX: px(100), clientY: px(100) });
      for (const [x, y] of wobble.slice(1)) fireEvent.pointerMove(canvas, { ...init, clientX: px(x), clientY: px(y) });
      act(() => { vi.advanceTimersByTime(500); });
      fireEvent.pointerUp(canvas, { ...init, clientX: px(300), clientY: px(100) });
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(lastMarks()).toHaveLength(1));
    // The line from the stroke's first sample to its last, at one even
    // width: the fountain pen's mean pressure for a mouse's speed (`stroke.ts`).
    const line = (lastMarks()[0] as { points: [number, number, number][] }).points;
    expect(line.map(([x, y]) => [x, y])).toEqual([[100, 100], [300, 100]]);
    expect(line[0][2]).toBe(line[1][2]);
    expect(line[0][2]).toBeGreaterThanOrEqual(0.35);
    expect(line[0][2]).toBeLessThanOrEqual(0.65);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("switch", { name: /Straighten a held stroke/ }));
    expect(readPenPrefs().snap).toBe(false);
    vi.useFakeTimers();
    try {
      const init = { pointerId: 2, pointerType: "mouse" };
      fireEvent.pointerDown(canvas, { ...init, clientX: px(100), clientY: px(300) });
      for (const [x, y] of wobble.slice(1)) fireEvent.pointerMove(canvas, { ...init, clientX: px(x), clientY: px(y + 200) });
      act(() => { vi.advanceTimersByTime(500); });
      fireEvent.pointerUp(canvas, { ...init, clientX: px(300), clientY: px(300) });
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(lastMarks()).toHaveLength(2));
    expect((lastMarks()[1] as { points: unknown[] }).points.length).toBeGreaterThan(2);
  });

  it("writes a note in the colour picked in its editor", async () => {
    const canvas = await open();
    fireEvent.click(screen.getByRole("button", { name: "Text note" }));
    stroke(canvas, [[300, 300]]);
    fireEvent.click(within(screen.getByRole("group", { name: "Note colour" })).getByRole("button", { name: "Blue" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "fix" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(lastMarks()).toEqual([expect.objectContaining({ kind: "text", color: "blue", text: "fix" })]));
  });

  it("arms a favourite with a tap, saves the pen as one and resets them", async () => {
    await open();
    // The pen is armed: tapped again, its sheet opens with the favourites.
    fireEvent.click(screen.getByRole("button", { name: "Pen" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Favourites" })).getByRole("button", { name: "Favourite 4" }));
    expect(screen.queryByRole("group", { name: "Favourites" })).toBeNull();
    expect(readPenPrefs()).toMatchObject({ tool: "highlight", colors: { highlight: "yellow" } });
    fireEvent.click(screen.getByRole("button", { name: "Highlighter" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Highlighter: options" })).getByRole("button", { name: "Pink" }));
    fireEvent.click(screen.getByRole("button", { name: "Save as favourite" }));
    expect(readPenPrefs().presets).toHaveLength(5);
    expect(readPenPrefs().presets[4]).toMatchObject({ tool: "highlight", color: "pink" });
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: /Reset favourites/ }));
    expect(readPenPrefs().presets).toEqual(DEFAULT_PRESETS);
  });

  it("ignores a touch as wide as a palm, and still draws with a fingertip", async () => {
    const canvas = await open();
    stroke(canvas, [[100, 100], [300, 200]], 1, { pointerType: "touch", width: 40, height: 40 });
    expect(lastMarks()).toEqual([]);
    stroke(canvas, [[100, 100], [300, 200]], 2, { pointerType: "touch", width: 10, height: 10 });
    await waitFor(() => expect(lastMarks()).toHaveLength(1));
    // ⋯ steps the palm rejection on: Normal → Strict → Off.
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: /Palm rejection/ }));
    expect(readPenPrefs().palm).toBe("strict");
  });

  it("brings the undo steps the record kept back, and saves them with each change", async () => {
    desktop();
    store.loadLayer.mockResolvedValue({ layer: LAYER, fingerprint: { size: PICTURE.size, modified: PICTURE.modified }, saved: 1, past: [EMPTY_LAYER] });
    store.saveLayer.mockClear();
    render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={() => "sent"} onClose={() => {}} />);
    showPicture();
    const undoButton = screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement;
    await waitFor(() => expect(undoButton.disabled).toBe(false));
    fireEvent.click(undoButton);
    await waitFor(() => expect(lastSaved()?.[1]).toEqual(EMPTY_LAYER));
    store.saveUndo.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    await waitFor(() => expect(lastSaved()?.[1]).toEqual(LAYER));
    // The steps go to this phone's undo cache of the object's revision.
    await waitFor(() => expect(store.saveUndo).toHaveBeenCalled());
    const [id, rev, steps] = store.saveUndo.mock.calls[store.saveUndo.mock.calls.length - 1] as [string, number, Layer[]];
    expect(id).toMatch(/^mk-/);
    expect(rev).toBe(phoneMarkups.current.only()!.rev);
    expect(steps).toEqual([EMPTY_LAYER]);
  });

  it("marks the words a drag runs across, snapped to their line", async () => {
    const PDF = { name: "paper.pdf", kind: "application/pdf", size: 9_000, modified: 1_790_000_000 };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 })));
    store.loadLayer.mockResolvedValue(null);
    store.saveLayer.mockClear();
    const { container } = render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PDF} onSend={() => "sent"} onClose={() => {}} />);
    const frame = (container.querySelector("iframe.markup-frame") as HTMLIFrameElement).contentWindow!;
    const say = (data: unknown) => window.dispatchEvent(new MessageEvent("message", { data, origin: "null", source: frame }));
    const asked: { type: string; id?: number; page?: number }[] = [];
    vi.spyOn(frame, "postMessage").mockImplementation((message: unknown) => { asked.push(message as { type: string }); });
    act(() => { say({ type: "ready" }); say({ type: "meta", pages: [{ w: 800, h: 600 }] }); });
    await waitFor(() => expect(store.loadLayer).toHaveBeenCalled());
    proof(/Highlight/);
    closeSheet("Proofreading marks");
    await waitFor(() => expect(asked.some((message) => message.type === "text" && message.page === 1)).toBe(true));
    const request = asked.find((message) => message.type === "text")!;
    await act(async () => say({ type: "text", id: request.id, page: 1, runs: [{ str: "Hello brave world", x: 100, y: 100, w: 340, h: 20 }] }));
    expect(screen.getByText("Drag across words — the marks snap to the lines")).toBeTruthy();
    const canvas = container.querySelector(".markup-page-layer")!;
    stroke(canvas, [[110, 110], [200, 112], [300, 110]]);
    await waitFor(() => expect(lastMarks()).toHaveLength(1));
    // A highlight over the whole words "Hello brave", the line's own height.
    expect(lastMarks()[0]).toEqual({ kind: "box", color: "yellow", rect: [100, 100, 220, 20] });
  });
});
