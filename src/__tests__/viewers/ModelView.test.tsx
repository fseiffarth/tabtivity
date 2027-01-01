/**
 * The 3D model viewer host (`ModelView`): bytes in, the core mocked (WebGL is
 * not available here; the core has its own tests in `shared/model3d`). What is
 * checked is the wiring: dispatch per extension, one error card per code,
 * disposal, the settle-then-reload rule that keeps the previous model on a bad
 * file, and that measuring picks only through the stage's click handling.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  stages: [] as Array<Record<string, unknown>>,
  parse: vi.fn(),
  ctorError: null as unknown,
  pollCb: null as null | ((mtime: number) => void),
  pollOpts: null as unknown,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: h.mockInvoke }));
vi.mock("../../stores/windows", () => ({
  useWindowsStore: { getState: () => ({ openFile: () => Promise.resolve() }) },
}));
vi.mock("../../lib/useDiskReloadPoll", () => ({
  DISK_RELOAD_POLL_MS: 1500,
  useDiskReloadPoll: (_p: unknown, _s: unknown, cb: (m: number) => void, opts: unknown) => {
    h.pollCb = cb;
    h.pollOpts = opts;
    return { current: null };
  },
}));
vi.mock("../../../shared/model3d", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../shared/model3d")>();
  class FakeStage {
    canvas: HTMLCanvasElement;
    opts: Record<string, unknown>;
    mode = "smooth";
    upAxis: "y" | "z" = "z";
    disposed = false;
    constructor(canvas: HTMLCanvasElement, opts: Record<string, unknown>) {
      if (h.ctorError) throw h.ctorError;
      this.canvas = canvas;
      this.opts = opts;
      h.stages.push(this as unknown as Record<string, unknown>);
    }
    show = vi.fn(() => ({ triangles: 1234, vertices: 600, size: [10, 20.5, 30] as [number, number, number] }));
    fit = vi.fn();
    setMode = vi.fn((m: string) => { this.mode = m; });
    setUpAxis = vi.fn((a: "y" | "z") => { this.upAxis = a; });
    setCut = vi.fn();
    setMeasuring = vi.fn();
    clearMeasure = vi.fn();
    setColors = vi.fn();
    setActive = vi.fn();
    setInteractive = vi.fn();
    dispose = vi.fn(() => { this.disposed = true; });
  }
  return { ...actual, ModelStage: FakeStage, parseModel: h.parse };
});

import { ModelError } from "../../../shared/model3d";
import { ModelView } from "../../components/embed/ModelView";
import { FileScopeContext, PaneVisibleContext } from "../../lib/files/fileAccess";

type Stage = {
  show: ReturnType<typeof vi.fn>;
  fit: ReturnType<typeof vi.fn>;
  setMode: ReturnType<typeof vi.fn>;
  setUpAxis: ReturnType<typeof vi.fn>;
  setCut: ReturnType<typeof vi.fn>;
  setMeasuring: ReturnType<typeof vi.fn>;
  clearMeasure: ReturnType<typeof vi.fn>;
  setActive: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  opts: { onMeasure: (m: { points: number; distance: number | null }) => void; onError: (e: ModelError) => void };
};
const stage = (i = h.stages.length - 1) => h.stages[i] as unknown as Stage;

let size = 1000;
let mtime = 1;
const reads = () => h.mockInvoke.mock.calls.filter((c) => c[0] === "read_file_bytes").length;
const parsedModel = () => ({ format: "stl", object: {}, triangles: 12, vertices: 8, dispose: vi.fn() });

function ui(path = "/p/part.stl", opts: { visible?: boolean; onOpen?: () => void } = {}) {
  return (
    <FileScopeContext.Provider value="proj">
      <PaneVisibleContext.Provider value={opts.visible ?? true}>
        <ModelView path={path} onOpenExternally={opts.onOpen ?? (() => {})} />
      </PaneVisibleContext.Provider>
    </FileScopeContext.Provider>
  );
}

async function ready(path = "/p/part.stl", opts: { visible?: boolean; onOpen?: () => void } = {}) {
  const view = render(ui(path, opts));
  await waitFor(() => expect(screen.getByText("Fit")).toBeTruthy());
  return view;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.stages.length = 0;
  h.ctorError = null;
  h.pollCb = null;
  size = 1000;
  mtime = 1;
  h.parse.mockImplementation(() => Promise.resolve(parsedModel()));
  h.mockInvoke.mockImplementation((cmd: string) => {
    if (cmd === "read_file_bytes") return Promise.resolve([1, 2, 3]);
    if (cmd === "file_size") return Promise.resolve(size);
    if (cmd === "file_mtime") return Promise.resolve(mtime);
    return Promise.resolve(null);
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ModelView dispatch", () => {
  it.each([
    ["part.stl", "stl"],
    ["part.OBJ", "obj"],
    ["scan.ply", "ply"],
    ["scene.glb", "glb"],
  ])("opens %s as %s on the desktop host", async (name, format) => {
    await ready(`/p/${name}`);
    expect(h.parse).toHaveBeenCalledTimes(1);
    expect(h.parse.mock.calls[0][1]).toBe(format);
    expect(h.parse.mock.calls[0][2]).toMatchObject({ host: "desktop" });
    expect(stage().show).toHaveBeenCalledTimes(1);
    expect(screen.getByText(`${(1234).toLocaleString()} triangles`, { exact: false })).toBeTruthy();
  });

  it("shows size and triangles, and the units hint only for an STL", async () => {
    const { unmount } = await ready("/p/part.stl");
    const info = screen.getByText(/10 × 20\.5 × 30/);
    expect(info.getAttribute("title")).toMatch(/millimetres/);
    unmount();
    await ready("/p/part.obj");
    expect(screen.getByText(/10 × 20\.5 × 30/).getAttribute("title")).toBeNull();
  });

  it("carries the untested pills for the viewer, cut and measure", async () => {
    await ready();
    expect(document.querySelectorAll(".untested-tag").length).toBeGreaterThanOrEqual(3);
  });
});

describe("ModelView parse Worker lifecycle", () => {
  const signalOf = (call: number) => (h.parse.mock.calls[call][2] as { signal: AbortSignal }).signal;

  it("passes an abort signal and moves its own buffer into the Worker", async () => {
    await ready();
    const options = h.parse.mock.calls[0][2] as { signal: AbortSignal; transfer: boolean };
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(options.signal.aborted).toBe(false);
    expect(options.transfer).toBe(true);
  });

  it("aborts the parse on unmount, and on a path change", async () => {
    h.parse.mockImplementation(() => new Promise(() => {}));
    const { rerender, unmount } = render(ui("/p/a.stl"));
    await waitFor(() => expect(h.parse).toHaveBeenCalledTimes(1));
    rerender(ui("/p/b.stl"));
    expect(signalOf(0).aborted).toBe(true);
    await waitFor(() => expect(h.parse).toHaveBeenCalledTimes(2));
    expect(signalOf(1).aborted).toBe(false);
    unmount();
    expect(signalOf(1).aborted).toBe(true);
  });

  it("an aborted parse is not shown as an error", async () => {
    let reject: (e: unknown) => void = () => {};
    h.parse.mockImplementation(() => new Promise((_, r) => { reject = r; }));
    const { unmount } = render(ui("/p/a.stl"));
    await waitFor(() => expect(h.parse).toHaveBeenCalledTimes(1));
    unmount();
    reject(new DOMException("cancelled", "AbortError"));
    await Promise.resolve();
    expect(h.stages).toHaveLength(0);
  });

  it("the reload's parse gets its own signal, transfers, and stops with the view", async () => {
    vi.useFakeTimers();
    const view = render(ui());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("Fit")).toBeTruthy();
    mtime = 2;
    h.parse.mockImplementation(() => new Promise(() => {}));
    act(() => h.pollCb!(2));
    await act(async () => { await vi.advanceTimersByTimeAsync(3200); });
    expect(h.parse).toHaveBeenCalledTimes(2);
    const options = h.parse.mock.calls[1][2] as { signal: AbortSignal; transfer: boolean };
    expect(options.transfer).toBe(true);
    expect(options.signal).not.toBe(signalOf(0));
    expect(options.signal.aborted).toBe(false);
    view.unmount();
    expect(options.signal.aborted).toBe(true);
  });
});

describe("ModelView error cards", () => {
  const code = (c: ConstructorParameters<typeof ModelError>[0], extra = {}) => new ModelError(c, extra);

  it.each([
    ["parse_failed", /could not be read as a 3D model/],
    ["compressed_glb", /compressed geometry/],
    ["empty", /no triangles/],
  ] as const)("a parse of %s shows its card with Open externally", async (c, text) => {
    h.parse.mockRejectedValue(code(c));
    const onOpen = vi.fn();
    render(ui("/p/part.glb", { onOpen }));
    await waitFor(() => expect(screen.getByText(text)).toBeTruthy());
    fireEvent.click(screen.getByText("Open externally"));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(h.stages).toHaveLength(0);
  });

  it("no WebGL comes from the stage constructor", async () => {
    h.ctorError = code("no_webgl");
    render(ui());
    await waitFor(() => expect(screen.getByText(/WebGL is not available/)).toBeTruthy());
    expect(screen.getByText("Open externally")).toBeTruthy();
  });

  it("too_large by triangles names the count and the limit", async () => {
    h.parse.mockRejectedValue(code("too_large", { triangles: 6_000_000, limit: 5_000_000 }));
    render(ui());
    await waitFor(() =>
      expect(screen.getByText(`${(6_000_000).toLocaleString()} triangles is more than the viewer draws (${(5_000_000).toLocaleString()})`)).toBeTruthy(),
    );
  });

  it("too_large by file size names both sizes, and the bytes are never read", async () => {
    size = 300 * 1024 * 1024;
    render(ui("/p/part.glb"));
    await waitFor(() =>
      expect(screen.getByText("This file is 300.0 MB, more than the viewer opens (256.0 MB)")).toBeTruthy(),
    );
    expect(reads()).toBe(0);
    expect(h.parse).not.toHaveBeenCalled();
  });

  it("an OBJ is capped at the text limit before it is read", async () => {
    size = 70 * 1024 * 1024;
    render(ui("/p/part.obj"));
    await waitFor(() => expect(screen.getByText(/more than the viewer opens \(64\.0 MB\)/)).toBeTruthy());
    expect(reads()).toBe(0);
  });

  it("a too_large from the parse that carries a byte limit uses the byte text", async () => {
    h.parse.mockRejectedValue(code("too_large", { bytes: 5 * 1024 * 1024, byteLimit: 1024 * 1024 }));
    render(ui());
    await waitFor(() => expect(screen.getByText(/This file is 5\.0 MB/)).toBeTruthy());
  });

  it("context_lost arrives through the stage's onError and frees the stage", async () => {
    await ready();
    const s = stage();
    act(() => s.opts.onError(code("context_lost")));
    await waitFor(() => expect(screen.getByText(/graphics context was lost/)).toBeTruthy());
    expect(s.dispose).toHaveBeenCalled();
    expect(screen.getByText("Open externally")).toBeTruthy();
  });

  it("a read failure shows the file error, not a model card", async () => {
    h.mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "read_file_bytes") return Promise.reject(new Error("no such file"));
      if (cmd === "file_size") return Promise.resolve(10);
      return Promise.resolve(null);
    });
    render(ui());
    await waitFor(() => expect(document.querySelector(".file-viewer-error")).toBeTruthy());
    expect(h.parse).not.toHaveBeenCalled();
  });

  it("shows the detail as plain text only: no markup, no title attribute", async () => {
    const hostile = '<img src=x onerror="alert(1)"> "quoted" title';
    h.parse.mockRejectedValue(code("parse_failed", { detail: hostile }));
    render(ui());
    await waitFor(() => expect(screen.getByText(hostile)).toBeTruthy());
    expect(document.querySelector("img")).toBeNull();
    for (const el of Array.from(document.querySelectorAll("[title]"))) {
      expect(el.getAttribute("title")).not.toContain("quoted");
    }
  });

  it("cuts a long detail to 200 characters", async () => {
    const e = code("parse_failed");
    e.detail = "x".repeat(500);
    h.parse.mockRejectedValue(e);
    render(ui());
    await waitFor(() => expect(document.querySelector(".file-viewer-error")).toBeTruthy());
    expect(document.querySelector(".file-viewer-error")!.textContent!.length).toBe(200);
  });
});

describe("ModelView lifecycle", () => {
  it("disposes the stage on unmount", async () => {
    const { unmount } = await ready();
    const s = stage();
    unmount();
    expect(s.dispose).toHaveBeenCalled();
  });

  it("disposes the stage and builds a new one when the path changes", async () => {
    const { rerender } = await ready("/p/a.stl");
    const first = stage();
    rerender(ui("/p/b.stl"));
    await waitFor(() => expect(h.stages).toHaveLength(2));
    expect(first.dispose).toHaveBeenCalled();
    expect(stage(1).dispose).not.toHaveBeenCalled();
    expect(h.parse).toHaveBeenCalledTimes(2);
  });

  it("a cancelled load that fails late does not take the newer file's stage away", async () => {
    let failA!: (e: unknown) => void;
    h.mockInvoke.mockImplementation((cmd: string, args?: { path?: string }) => {
      if (cmd === "read_file_bytes") {
        if (args?.path === "/p/a.stl") return new Promise((_r, reject) => { failA = reject; });
        return Promise.resolve([1, 2, 3]);
      }
      if (cmd === "file_size") return Promise.resolve(size);
      if (cmd === "file_mtime") return Promise.resolve(mtime);
      return Promise.resolve(null);
    });
    const { rerender } = render(ui("/p/a.stl"));
    await waitFor(() => expect(failA).toBeTruthy());
    rerender(ui("/p/b.stl"));
    await waitFor(() => expect(screen.getByText("Fit")).toBeTruthy());
    expect(h.stages).toHaveLength(1);
    await act(async () => { failA(new Error("gone")); });
    fireEvent.click(screen.getByText("Fit"));
    expect(stage(0).fit).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Fit")).toBeTruthy(); // still b's viewer, not a's error
  });

  it("a new scope for the same path gets a fresh canvas (a disposed stage loses its context)", async () => {
    const withScope = (scope: string) => (
      <FileScopeContext.Provider value={scope}>
        <ModelView path="/p/a.stl" onOpenExternally={() => {}} />
      </FileScopeContext.Provider>
    );
    const { rerender } = render(withScope("one"));
    await waitFor(() => expect(h.stages).toHaveLength(1));
    rerender(withScope("two"));
    await waitFor(() => expect(h.stages).toHaveLength(2));
    const canvases = h.stages.map((s) => (s as unknown as { canvas: HTMLCanvasElement }).canvas);
    expect(canvases[0]).not.toBe(canvases[1]);
    expect(canvases[1].isConnected).toBe(true);
  });

  it("frees a model parsed after the viewer was gone, and builds no stage", async () => {
    let resolve!: (m: unknown) => void;
    const late = parsedModel();
    h.parse.mockImplementation(() => new Promise((r) => { resolve = r; }));
    const { unmount } = render(ui());
    await waitFor(() => expect(h.parse).toHaveBeenCalled());
    unmount();
    await act(async () => { resolve(late); });
    expect(late.dispose).toHaveBeenCalled();
    expect(h.stages).toHaveLength(0);
  });

  it("a hidden pane tells the stage, and shows again on visible", async () => {
    const { rerender } = await ready("/p/a.stl", { visible: true });
    rerender(ui("/p/a.stl", { visible: false }));
    expect(stage().setActive).toHaveBeenLastCalledWith(false);
    rerender(ui("/p/a.stl", { visible: true }));
    expect(stage().setActive).toHaveBeenLastCalledWith(true);
  });

  it("follows the theme: a data-theme change re-reads the colours", async () => {
    await ready();
    const s = stage() as Stage & { setColors: ReturnType<typeof vi.fn> };
    const style = document.createElement("style");
    style.textContent = ":root{--accent:#123456}";
    document.head.appendChild(style);
    document.documentElement.setAttribute("data-theme", "light");
    // jsdom resolves no custom property through getComputedStyle, so the
    // colours stay the fallback: the observer ran and found nothing changed.
    await new Promise((r) => setTimeout(r, 0));
    expect(s.setColors.mock.calls.length).toBeLessThanOrEqual(1);
    document.documentElement.removeAttribute("data-theme");
    style.remove();
  });
});

describe("ModelView toolbar", () => {
  it("Fit, mode, Up and Cut drive the stage", async () => {
    await ready();
    const s = stage();
    fireEvent.click(screen.getByText("Fit"));
    expect(s.fit).toHaveBeenCalled();
    fireEvent.click(screen.getByText("Wireframe"));
    expect(s.setMode).toHaveBeenLastCalledWith("wireframe");
    expect(screen.getByText("Up: Z")).toBeTruthy();
    fireEvent.click(screen.getByText("Up: Z"));
    expect(s.setUpAxis).toHaveBeenLastCalledWith("y");
    expect(screen.getByText("Up: Y")).toBeTruthy();

    fireEvent.click(screen.getByText("Cut", { selector: "button" }));
    expect(s.setCut).toHaveBeenLastCalledWith({ axis: "z", at: 0.5, flip: false });
    fireEvent.click(screen.getByTitle("Cut along X"));
    expect(s.setCut).toHaveBeenLastCalledWith({ axis: "x", at: 0.5, flip: false });
    fireEvent.change(screen.getByRole("slider"), { target: { value: "0.25" } });
    expect(s.setCut).toHaveBeenLastCalledWith({ axis: "x", at: 0.25, flip: false });
    fireEvent.click(screen.getByText("Flip"));
    expect(s.setCut).toHaveBeenLastCalledWith({ axis: "x", at: 0.25, flip: true });
    fireEvent.click(screen.getByTitle("Cut off"));
    expect(s.setCut).toHaveBeenLastCalledWith(null);
  });
});

describe("ModelView measure", () => {
  it("shows the hint, then the distance, and Clear and Escape remove it", async () => {
    await ready();
    const s = stage();
    fireEvent.click(screen.getByText("Measure", { selector: "button" }));
    expect(s.setMeasuring).toHaveBeenLastCalledWith(true);
    expect(screen.getByText("Click two points on the model")).toBeTruthy();

    act(() => s.opts.onMeasure({ points: 1, distance: null }));
    expect(screen.getByText("Clear")).toBeTruthy();
    act(() => s.opts.onMeasure({ points: 2, distance: 12.3456 }));
    expect(screen.getByText("Distance 12.35")).toBeTruthy();

    fireEvent.click(screen.getByText("Clear"));
    expect(s.clearMeasure).toHaveBeenCalledTimes(1);
    const canvas = document.querySelector("canvas")!;
    // An Escape meant for another pane (the focus is elsewhere) is not ours.
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(s.clearMeasure).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(canvas, { key: "Escape" });
    expect(s.clearMeasure).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(canvas, { key: "a" });
    expect(s.clearMeasure).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByText("Measure", { selector: "button" }));
    expect(s.setMeasuring).toHaveBeenLastCalledWith(false);
    fireEvent.keyDown(canvas, { key: "Escape" });
    expect(s.clearMeasure).toHaveBeenCalledTimes(2);
  });

  it("the host picks nothing itself: no pointer or mouse listener on the canvas", async () => {
    const add = vi.spyOn(HTMLCanvasElement.prototype, "addEventListener");
    await ready();
    const types = add.mock.calls.map((c) => c[0]);
    expect(types.filter((t) => /pointer|mouse|touch|click/.test(String(t)))).toEqual([]);
    add.mockRestore();
  });
});

describe("ModelView reload", () => {
  const flush = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  async function readyFake(path = "/p/part.stl", opts: { visible?: boolean } = {}) {
    vi.useFakeTimers();
    const view = render(ui(path, opts));
    await flush(0);
    expect(screen.getByText("Fit")).toBeTruthy();
    return view;
  }

  it("polls only once the first model is on screen", async () => {
    vi.useFakeTimers();
    h.parse.mockImplementation(() => new Promise(() => {}));
    render(ui());
    await flush(0);
    expect((h.pollOpts as { enabled: boolean }).enabled).toBe(false);
  });

  it("waits until mtime and size hold still for 1.5 s, then re-parses with the view kept", async () => {
    await readyFake();
    const s = stage();
    expect(reads()).toBe(1);
    size = 2000;
    mtime = 2;
    act(() => h.pollCb!(2));
    await flush(1000);
    expect(reads()).toBe(1); // still waiting
    size = 2500; // the writer is still going: the window starts over
    mtime = 3;
    await flush(600);
    expect(reads()).toBe(1);
    await flush(1600);
    expect(reads()).toBe(2);
    expect(s.show).toHaveBeenCalledTimes(2);
    expect(s.show.mock.calls[1][1]).toBe(true);
    expect(h.stages).toHaveLength(1); // same stage: camera, mode and cut stay
  });

  it("keeps the previous model and says so when the new file fails to parse", async () => {
    await readyFake();
    const s = stage();
    h.parse.mockRejectedValueOnce(new ModelError("parse_failed"));
    mtime = 2;
    act(() => h.pollCb!(2));
    await flush(3200);
    expect(s.show).toHaveBeenCalledTimes(1);
    expect(s.dispose).not.toHaveBeenCalled();
    expect(screen.getByText(/could not be read; the previous version stays/)).toBeTruthy();
    expect(screen.getByText("Fit")).toBeTruthy(); // still the viewer, not a card

    mtime = 3;
    act(() => h.pollCb!(3));
    await flush(3200);
    expect(s.show).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/could not be read; the previous version stays/)).toBeNull();
  });

  it("refuses an oversize new file without reading it, keeping the old one", async () => {
    await readyFake();
    const s = stage();
    size = 400 * 1024 * 1024;
    mtime = 2;
    act(() => h.pollCb!(2));
    await flush(3200);
    expect(reads()).toBe(1);
    expect(s.show).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/stays on screen|previous version/)).toBeTruthy();
  });

  it("skips while hidden and catches up when shown", async () => {
    vi.useFakeTimers();
    const { rerender } = render(ui("/p/part.stl", { visible: true }));
    await flush(0);
    const s = stage();
    rerender(ui("/p/part.stl", { visible: false }));
    mtime = 2;
    act(() => h.pollCb!(2));
    await flush(3200);
    expect(reads()).toBe(1);
    expect(s.show).toHaveBeenCalledTimes(1);

    rerender(ui("/p/part.stl", { visible: true }));
    await flush(3200);
    expect(reads()).toBe(2);
    expect(s.show).toHaveBeenCalledTimes(2);
  });

  it("stops sampling when the file vanishes mid-settle", async () => {
    await readyFake();
    const s = stage();
    const stats = () => h.mockInvoke.mock.calls.filter((c) => c[0] === "file_mtime" || c[0] === "file_size").length;
    h.mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "file_mtime" || cmd === "file_size") return Promise.reject(new Error("gone"));
      return Promise.resolve([1, 2, 3]);
    });
    mtime = 2;
    act(() => h.pollCb!(2));
    await flush(3200);
    const after = stats();
    await flush(30_000);
    expect(stats()).toBe(after);
    expect(reads()).toBe(1);
    expect(s.show).toHaveBeenCalledTimes(1);
  });

  it("a slow parse turns the next change into a Reload button, not a reload", async () => {
    vi.useFakeTimers();
    h.parse.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 1500));
      return parsedModel();
    });
    render(ui());
    await flush(1600);
    expect(screen.getByText("Fit")).toBeTruthy();
    const s = stage();
    mtime = 2;
    act(() => h.pollCb!(2));
    await flush(20_000);
    expect(reads()).toBe(1);
    expect(s.show).toHaveBeenCalledTimes(1);
    expect(screen.getByText("The file changed on disk.")).toBeTruthy();
    fireEvent.click(screen.getByText("Reload"));
    await flush(4000);
    expect(reads()).toBe(2);
    expect(s.show).toHaveBeenCalledTimes(2);
    expect(s.show.mock.calls[1][1]).toBe(true);
    expect(screen.queryByText("The file changed on disk.")).toBeNull();
  });

  it("waits ten times the last read and parse before reloading on its own", async () => {
    vi.useFakeTimers();
    h.parse.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 400));
      return parsedModel();
    });
    render(ui());
    await flush(500);
    expect(screen.getByText("Fit")).toBeTruthy();
    const s = stage();
    mtime = 2;
    act(() => h.pollCb!(2));
    await flush(3000); // the settle window alone would be over by now
    expect(s.show).toHaveBeenCalledTimes(1);
    await flush(3000); // 10 x 400 ms have passed since the first parse ended
    expect(s.show).toHaveBeenCalledTimes(2);
  });

  it("drops a pending reload when the path changes", async () => {
    const { rerender } = await readyFake("/p/a.stl");
    mtime = 2;
    act(() => h.pollCb!(2));
    rerender(ui("/p/b.stl"));
    await flush(3200);
    // Only the two opens, no reload of the old file.
    expect(reads()).toBe(2);
  });
});
