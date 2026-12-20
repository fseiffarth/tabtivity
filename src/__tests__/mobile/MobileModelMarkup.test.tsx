/**
 * Mark up on a 3D model on the phone (`docs/model_markup_plan.md`): the model
 * viewer's **Mark up** freezes the stage's view as a picture, `MarkupView` draws
 * on it and keeps the object as a `model` markup with that view, and a stored
 * view comes back through the stage at the stored page size. The stage is a
 * mock (no WebGL here); the viewer, the markup view and the sync are real.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { phoneMarkups, resetPhoneMarkups } from "../helpers/phoneMarkupsFake";

import { resetBackStackForTests } from "../../../mobile-web/src/backStack";
import { EMPTY_LAYER, addMark } from "../../../mobile-web/src/markup/layer";
import { markupOpenOf } from "../../../mobile-web/src/markup/openTarget";
import { shotAsk, type ModelShooter } from "../../../mobile-web/src/markup/modelSnapshot";
import type { ModelViewState } from "../../../shared/model3d/view";

const core = vi.hoisted(() => ({ stages: [] as Array<Record<string, ReturnType<typeof vi.fn>>>, view: null as unknown }));

vi.mock("../../../shared/model3d", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../shared/model3d")>();
  class MockStage {
    mode = "smooth";
    upAxis = "y";
    show = vi.fn(() => ({ triangles: 12, vertices: 8, size: [10, 20, 30] }));
    fit = vi.fn();
    setMode = vi.fn();
    setUpAxis = vi.fn();
    setCut = vi.fn();
    setMeasuring = vi.fn();
    clearMeasure = vi.fn();
    setActive = vi.fn();
    dispose = vi.fn();
    view = vi.fn(() => core.view);
    setView = vi.fn();
    setInteractive = vi.fn();
    snapshot = vi.fn((width: number, height: number) => ({ width, height, toBlob: (done: (blob: Blob) => void) => done(new Blob(["png"], { type: "image/png" })) }));
    constructor() {
      core.stages.push(this as unknown as Record<string, ReturnType<typeof vi.fn>>);
    }
  }
  return { ...original, ModelStage: MockStage, parseModel: vi.fn(async () => ({ dispose: vi.fn() })) };
});

const store = vi.hoisted(() => ({
  loadLayer: vi.fn(async () => null),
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
import { OutboxViewer, type MarkupSend } from "../../../mobile-web/src/components/OutboxViewer";
import { composedPng } from "../../../mobile-web/src/markup/rasterize";
import * as offline from "../../../mobile-web/src/offline/store";
import { NAMES } from "../../lib/brand";

const MODEL = { name: "part.stl", kind: "application/octet-stream", size: 4, modified: 1_790_000_000 };
const SOURCE = "outbox:part.stl";
const VIEW: ModelViewState = { v: 1, position: [10, 20, 30], target: [0, 0, 0], up: "y", mode: "smooth", cut: null };
const STORED: ModelViewState = { v: 1, position: [1, 2, 3], target: [0, 1, 0], up: "z", mode: "wireframe", cut: { axis: "x", at: 0.5, flip: false } };
const MARKS = addMark(EMPTY_LAYER, 1, [640, 480], { kind: "ink", color: "red", width: 2, points: [[10, 10, 0.5], [40, 30, 0.5]] });
const px = (units: number) => units * 336 / 640;

type Call = { url: string; method: string; body?: BodyInit | null };
function desktop() {
  const calls: Call[] = [];
  let uploads = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET", body: init?.body });
    if (url.includes("/inbox?name=")) {
      uploads += 1;
      const name = decodeURIComponent(url.split("name=")[1]);
      return new Response(JSON.stringify({ attachment: { name, reference: `${NAMES.inboxDir}/2026-${uploads}-${name}`, size: 6 } }), { status: 201 });
    }
    if (url.endsWith("/markup")) return new Response(JSON.stringify({ prompt: "Look at the marked view of `part.stl`.", marked: null }), { status: 200 });
    if (init?.method && init.method !== "GET") return new Response("{}", { status: 404 });
    return new Response(new Uint8Array([1, 2, 3, 4]).buffer, { status: 200 });
  }));
  return calls;
}

/** The snapshot picture, loaded at the page's size. */
function showSnapshot(width = 640, height = 480) {
  const image = screen.getByAltText("part.stl") as HTMLImageElement;
  Object.defineProperty(image, "naturalWidth", { configurable: true, value: width });
  Object.defineProperty(image, "naturalHeight", { configurable: true, value: height });
  fireEvent.load(image);
  return image;
}

let urls = 0;
let revoked: string[] = [];
beforeEach(() => {
  resetPhoneMarkups();
  resetBackStackForTests();
  localStorage.clear();
  core.stages.length = 0;
  core.view = VIEW;
  urls = 0;
  revoked = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:shot-${++urls}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => { revoked.push(url); });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 300, height: 200, top: 0, left: 0, right: 300, bottom: 200, x: 0, y: 0, toJSON: () => ({}) });
  vi.spyOn(offline, "offlineStore").mockReturnValue({ ready: async () => false, keep: vi.fn(async () => true) } as unknown as offline.OfflineStore);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("MarkupView on a model's snapshot", () => {
  const shooter = (view: ModelViewState = VIEW, size: [number, number] = [640, 480]) =>
    vi.fn<ModelShooter>(async () => ({ url: `blob:shot-${++urls}`, view, size }));
  const render3d = (shoot: ModelShooter | null) => render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={MODEL}
    onSend={(): MarkupSend => "sent"} onClose={() => {}} modelMarkup={{ shoot }} />);

  it("shoots the stage's view as it is for a new markup, and draws on that picture", async () => {
    desktop();
    const shoot = shooter();
    const { container } = render3d(shoot);
    await waitFor(() => expect(shoot).toHaveBeenCalledWith(null, null));
    const image = await screen.findByAltText("part.stl") as HTMLImageElement;
    expect(image.getAttribute("src")).toBe("blob:shot-1");
    showSnapshot();
    const canvas = await waitFor(() => {
      const found = container.querySelector(".markup-page-layer");
      if (!found) throw new Error("no layer yet");
      return found;
    });
    fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: "mouse", clientX: px(100), clientY: px(100) });
    fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: "mouse", clientX: px(200), clientY: px(150) });
    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: "mouse", clientX: px(200), clientY: px(150) });
    // The first save writes the kind and the view the marks were drawn on.
    await waitFor(() => expect(phoneMarkups.current.saves.length).toBeGreaterThan(0));
    const first = phoneMarkups.current.saves[0];
    expect(first.change.kind).toBe("model");
    expect(first.change.view).toEqual(VIEW);
    expect(phoneMarkups.current.only()?.view).toEqual(VIEW);
  });

  it("waits for the stage, then shoots; nothing is drawn on meanwhile", async () => {
    desktop();
    const { rerender } = render3d(null);
    await act(async () => {});
    expect(screen.queryByAltText("part.stl")).toBeNull();
    const shoot = shooter();
    rerender(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={MODEL} onSend={(): MarkupSend => "sent"} onClose={() => {}} modelMarkup={{ shoot }} />);
    expect(await screen.findByAltText("part.stl")).toBeTruthy();
    expect(shoot).toHaveBeenCalledTimes(1);
  });

  it("restores the stored view at the stored page size while the object holds marks", async () => {
    phoneMarkups.current.seed(SOURCE, MARKS, { kind: "model", view: STORED });
    desktop();
    const shoot = shooter(STORED);
    render3d(shoot);
    await waitFor(() => expect(shoot).toHaveBeenCalledWith(STORED, [640, 480]));
    expect(shoot).toHaveBeenCalledTimes(1);
  });

  it("takes the current view again once the object holds no marks", async () => {
    phoneMarkups.current.seed(SOURCE, EMPTY_LAYER, { kind: "model", view: STORED, message: "a note" });
    desktop();
    const shoot = shooter();
    render3d(shoot);
    await waitFor(() => expect(shoot).toHaveBeenCalledWith(null, null));
  });

  it("Submit is the picture's: the snapshot with the marks drawn on goes up, with the model as the source", async () => {
    phoneMarkups.current.seed(SOURCE, MARKS, { kind: "model", view: STORED });
    const calls = desktop();
    const onSend = vi.fn((): MarkupSend => "sent");
    render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={MODEL} onSend={onSend} onClose={() => {}} modelMarkup={{ shoot: shooter(STORED) }} />);
    await screen.findByAltText("part.stl");
    showSnapshot();
    const submit = await screen.findByRole("button", { name: "Send to agent" }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("Look at the marked view of `part.stl`."));
    const posts = calls.filter((call) => call.method === "POST").map((call) => call.url);
    expect(posts).toEqual([
      "/api/v1/tabs/t1/inbox?name=part-p1-layer.png",
      "/api/v1/tabs/t1/inbox?name=part-marked.png",
      "/api/v1/tabs/t1/markup",
    ]);
    expect(vi.mocked(composedPng).mock.calls[0][0]).toBe(screen.getByAltText("part.stl"));
    const body = JSON.parse(String(calls.find((call) => call.url.endsWith("/markup"))!.body));
    expect(body.source).toEqual({ outbox: "part.stl" });
    expect(body.picture).toBe(`${NAMES.inboxDir}/2026-2-part-marked.png`);
    expect(body.pages).toEqual([expect.objectContaining({ n: 1, size: [640, 480] })]);
  });

  it("says so when the stage cannot draw the view, and gives each picture's URL back", async () => {
    desktop();
    const failing = vi.fn<ModelShooter>(async () => null);
    const first = render3d(failing);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "The view of the model could not be drawn.");
    first.unmount();
    cleanup();
    const shoot = shooter();
    const second = render3d(shoot);
    await screen.findByAltText("part.stl");
    const url = (screen.getByAltText("part.stl") as HTMLImageElement).getAttribute("src");
    second.unmount();
    expect(revoked).toContain(url);
  });
});

describe("shotAsk", () => {
  const rounds = (state: "out" | "done") => [{ id: "r1", at: "", origin: "phone" as const, mode: "list" as const, undo: null, noUndo: null, state }];
  it("asks for nothing without an object, a stored view or marks", () => {
    expect(shotAsk(null)).toEqual({ view: null, size: null });
    expect(shotAsk({ view: null, layer: MARKS, rounds: [] })).toEqual({ view: null, size: null });
    expect(shotAsk({ view: STORED, layer: EMPTY_LAYER, rounds: rounds("done") })).toEqual({ view: null, size: null });
  });
  it("locks the stored view and page size while marks (unsent or sent) or a round hold it", () => {
    expect(shotAsk({ view: STORED, layer: MARKS, rounds: [] })).toEqual({ view: STORED, size: [640, 480] });
    const sent = { pages: {}, sent: { pages: MARKS.pages, rounds: 1 } };
    expect(shotAsk({ view: STORED, layer: sent, rounds: [] })).toEqual({ view: STORED, size: [640, 480] });
    expect(shotAsk({ view: STORED, layer: EMPTY_LAYER, rounds: rounds("out") })).toEqual({ view: STORED, size: null });
  });
});

describe("OutboxViewer · Mark up on a model", () => {
  const markup = { tabId: "t1", projectId: "p1", onSend: (): MarkupSend => "sent" };
  const open = (props: Partial<Parameters<typeof OutboxViewer>[0]> = {}) => render(<OutboxViewer scope={{ tab: "t1" }} file={MODEL} onClose={() => {}} markup={markup} {...props} />);
  const stage = () => core.stages[0];

  it("offers Mark up beside the picture's own conditions, once the model is drawn", async () => {
    desktop();
    const view = open();
    const button = await screen.findByRole("button", { name: "Mark up part.stl" }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    view.rerender(<OutboxViewer scope={{ tab: "t1" }} file={MODEL} onClose={() => {}} />);
    expect(screen.queryByRole("button", { name: "Mark up part.stl" })).toBeNull();
    // A new agent tab can take it too.
    view.rerender(<OutboxViewer scope={{ tab: "t1" }} file={MODEL} onClose={() => {}} newTab={{ projectId: "p1", show: () => {} }} />);
    expect(screen.getByRole("button", { name: "Mark up part.stl" })).toBeTruthy();
  });

  it("freezes the stage's view at the stage box's size and marks that picture", async () => {
    desktop();
    open();
    const button = await screen.findByRole("button", { name: "Mark up part.stl" }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    expect(await screen.findByAltText("part.stl")).toBeTruthy();
    expect(stage().snapshot).toHaveBeenCalledWith(300, 200);
    expect(stage().setView).not.toHaveBeenCalled();
    expect(stage().setInteractive).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole("toolbar", { name: "Markup tools" })).toBeTruthy();
    // The viewer stays mounted beneath it, for the stage.
    expect(stage().dispose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(stage().setInteractive).toHaveBeenLastCalledWith(true));
    expect(screen.queryByRole("toolbar", { name: "Markup tools" })).toBeNull();
    expect(stage().dispose).not.toHaveBeenCalled();
  });

  it("opens straight into marking, restoring the stored view and page size", async () => {
    phoneMarkups.current.seed(SOURCE, MARKS, { kind: "model", view: STORED });
    desktop();
    open({ startMarking: true });
    await waitFor(() => expect(core.stages.length).toBe(1));
    await waitFor(() => expect(stage().setView).toHaveBeenCalledWith(STORED));
    expect(stage().snapshot).toHaveBeenCalledWith(640, 480);
    expect(await screen.findByRole("toolbar", { name: "Markup tools" })).toBeTruthy();
  });

  it("a model's markup row opens the model by its name", () => {
    const open = markupOpenOf("p1", { id: "mk-1", kind: "model", file: null, outbox: "part.stl" });
    expect(open).toMatchObject({ scope: { project: "p1" }, file: { name: "part.stl" } });
    expect(open?.file.kind).not.toBe("application/pdf");
    expect(open?.file.kind.startsWith("image/")).toBe(false);
  });
});
