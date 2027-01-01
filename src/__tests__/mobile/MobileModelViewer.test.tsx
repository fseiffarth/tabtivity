/**
 * The phone's 3D model viewer (`OutboxViewer` -> lazy `ModelViewer`): which
 * names open it, what it fetches and when, how a failure becomes the
 * no-preview card, and that the stage is freed on every way out. The core's
 * parse and stage are mocked (no WebGL here); the file-name routing, the
 * byte caps and the error mapping are the real code.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetBackStackForTests } from "../../../mobile-web/src/backStack";
import { OutboxViewer } from "../../../mobile-web/src/components/OutboxViewer";
import * as store from "../../../mobile-web/src/offline/store";
import { noteProjectLabels } from "../../../mobile-web/src/offline/labels";
import { ModelError } from "../../../shared/model3d/errors";

const core = vi.hoisted(() => {
  const state = {
    stages: [] as Array<Record<string, unknown>>,
    parse: undefined as undefined | ((bytes: ArrayBuffer, format: string, options?: unknown) => Promise<unknown>),
    stageFails: null as null | { code: string },
  };
  return state;
});

vi.mock("../../../shared/model3d", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../shared/model3d")>();
  class MockStage {
    mode = "smooth";
    upAxis = "z";
    opts: unknown;
    show = vi.fn(() => ({ triangles: 1234, vertices: 600, size: [10, 20, 30] }));
    fit = vi.fn();
    setMode = vi.fn((mode: string) => { this.mode = mode; });
    setUpAxis = vi.fn((axis: string) => { this.upAxis = axis; });
    setCut = vi.fn();
    setMeasuring = vi.fn();
    clearMeasure = vi.fn();
    setActive = vi.fn();
    setInteractive = vi.fn();
    dispose = vi.fn();
    canvas: unknown;
    constructor(_canvas: unknown, opts: unknown) {
      this.canvas = _canvas;
      if (core.stageFails) throw new original.ModelError(core.stageFails.code as never);
      this.opts = opts;
      core.stages.push(this as unknown as Record<string, unknown>);
    }
  }
  return {
    ...original,
    ModelStage: MockStage,
    parseModel: vi.fn((bytes: ArrayBuffer, format: string, options?: unknown) => core.parse!(bytes, format, options)),
  };
});

const core3d = await import("../../../shared/model3d");
const parseModel = vi.mocked(core3d.parseModel);

const MIB = 1024 * 1024;
const bytes = () => new Uint8Array([1, 2, 3, 4]).buffer;
const response = () => new Response(bytes(), { status: 200 });
const file = (name: string, size = 4, kind = "application/octet-stream") => ({ name, kind, size, modified: 1 });
const scope = { tab: "t1" };
const parsedModel = () => ({ dispose: vi.fn() });

beforeEach(() => {
  resetBackStackForTests();
  core.stages.length = 0;
  core.stageFails = null;
  core.parse = async () => parsedModel();
  URL.createObjectURL ??= () => "blob:test";
  URL.revokeObjectURL ??= () => {};
  // No key pair: nothing is kept unless a test says so.
  vi.spyOn(store, "offlineStore").mockReturnValue({ ready: async () => false, keep: vi.fn(async () => true) } as unknown as store.OfflineStore);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  parseModel.mockClear();
});

describe("which files open the model viewer", () => {
  it.each([["part.stl", "stl"], ["Cube.OBJ", "obj"], ["scan.Ply", "ply"], ["scene.GLB", "glb"]])("%s opens as %s, fetched without the HTTP cache", async (name, format) => {
    const fetchSpy = vi.fn(async (_url: string, _init?: RequestInit) => response());
    vi.stubGlobal("fetch", fetchSpy);
    render(<OutboxViewer scope={scope} file={file(name)} onClose={() => {}} />);
    await waitFor(() => expect(core.stages.length).toBe(1));
    expect(parseModel).toHaveBeenCalledTimes(1);
    expect(parseModel.mock.calls[0][1]).toBe(format);
    expect(parseModel.mock.calls[0][2]).toMatchObject({ host: "phone" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][1]?.cache).toBe("no-store");
    expect(core.stages[0].opts).toMatchObject({ touch: true, maxTriangles: 1_500_000 });
  });

  it("hands the Worker an abort signal, never a transfer (the bytes are kept for the offline save), and aborts it on close", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response()));
    core.parse = () => new Promise(() => {});
    const { unmount } = render(<OutboxViewer scope={scope} file={file("part.stl")} onClose={() => {}} />);
    await waitFor(() => expect(parseModel).toHaveBeenCalledTimes(1));
    const options = parseModel.mock.calls[0][2] as { signal: AbortSignal; transfer?: boolean };
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(options.transfer).not.toBe(true);
    expect(options.signal.aborted).toBe(false);
    unmount();
    expect(options.signal.aborted).toBe(true);
  });

  it("picks by the name, not the kind: an .obj the host called text still opens", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response()));
    render(<OutboxViewer scope={scope} file={file("cube.obj", 4, "text/plain")} onClose={() => {}} />);
    await waitFor(() => expect(core.stages.length).toBe(1));
  });

  it.each([["notes.txt", "text/plain"], ["archive.zip", "application/zip"], ["part.stl.bak", "application/octet-stream"], ["stl", "application/octet-stream"], ["model.gltf", "model/gltf+json"]])("%s does not", async (name, kind) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("hello", { status: 200 })));
    render(<OutboxViewer scope={scope} file={file(name, 5, kind)} onClose={() => {}} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(parseModel).not.toHaveBeenCalled();
    expect(core.stages.length).toBe(0);
  });

  it("shows the size, the triangles and the bar once drawn", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response()));
    render(<OutboxViewer scope={scope} file={file("part.stl")} onClose={() => {}} />);
    expect(await screen.findByText(/10 × 20 × 30/)).toBeTruthy();
    expect(screen.getByText(new RegExp(`${(1234).toLocaleString()} triangles`))).toBeTruthy();
    const stage = core.stages[0] as { fit: ReturnType<typeof vi.fn>; setMode: ReturnType<typeof vi.fn>; setUpAxis: ReturnType<typeof vi.fn>; setCut: ReturnType<typeof vi.fn>; setMeasuring: ReturnType<typeof vi.fn> };
    fireEvent.click(screen.getByRole("button", { name: "Fit" }));
    expect(stage.fit).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Smooth" }));
    expect(stage.setMode).toHaveBeenCalledWith("flat");
    fireEvent.click(screen.getByRole("button", { name: "Up: Z" }));
    expect(stage.setUpAxis).toHaveBeenCalledWith("y");
    fireEvent.click(screen.getByRole("button", { name: "Measure" }));
    expect(stage.setMeasuring).toHaveBeenCalledWith(true);
    expect(screen.getByText("Tap two points on the model")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cut" }));
    fireEvent.change(screen.getByRole("slider"), { target: { value: "0.25" } });
    expect(stage.setCut).toHaveBeenLastCalledWith({ axis: "x", at: 0.25, flip: false });
    fireEvent.click(screen.getByRole("button", { name: "Cut off" }));
    expect(stage.setCut).toHaveBeenLastCalledWith(null);
  });
});

describe("the byte caps", () => {
  it.each([
    ["a binary STL past 48 MiB", "part.stl", 49 * MIB],
    ["a GLB past 48 MiB", "scene.glb", 49 * MIB],
    ["an OBJ past 24 MiB", "cube.obj", 25 * MIB],
  ])("%s is never fetched: the card names it, with Save", async (_label, name, size) => {
    const fetchSpy = vi.fn(async () => response());
    vi.stubGlobal("fetch", fetchSpy);
    render(<OutboxViewer scope={{ files: "p1" }} file={file(name, size)} onClose={() => {}} />);
    expect(await screen.findByText(/more than the viewer opens/)).toBeTruthy();
    expect(screen.getByText(/more than the viewer opens \((24|48)\.0 MB\)/)).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Save" }).length).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchSpy).not.toHaveBeenCalledWith(expect.stringContaining(name), expect.anything());
    expect(parseModel).not.toHaveBeenCalled();
  });

  it("a size at the cap still opens", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response()));
    render(<OutboxViewer scope={{ files: "p1" }} file={file("part.stl", 48 * MIB)} onClose={() => {}} />);
    await waitFor(() => expect(core.stages.length).toBe(1));
  });
});

describe("a failure is the no-preview card, never a blank", () => {
  const open = async (name = "part.stl") => {
    vi.stubGlobal("fetch", vi.fn(async () => response()));
    render(<OutboxViewer scope={scope} file={file(name)} onClose={() => {}} />);
  };

  it("too many triangles", async () => {
    core.parse = async () => { throw new ModelError("too_large", { triangles: 2_000_000, limit: 1_500_000 }); };
    await open();
    expect(await screen.findByText(`${(2_000_000).toLocaleString()} triangles is more than the viewer draws (${(1_500_000).toLocaleString()})`)).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Save" }).length).toBeGreaterThan(0);
    expect(document.querySelector("canvas")).toBeNull();
  });

  it("too large by file size, as the core reports it", async () => {
    core.parse = async () => { throw new ModelError("too_large", { bytes: 30 * MIB, byteLimit: 24 * MIB }); };
    await open("cube.obj");
    expect(await screen.findByText("This file is 30.0 MB, more than the viewer opens (24.0 MB)")).toBeTruthy();
  });

  it.each([
    ["parse_failed", "This file could not be read as a 3D model."],
    ["empty", "This model has no triangles to draw."],
    ["compressed_glb", /compressed geometry/],
    ["context_lost", /graphics context was lost/],
  ])("%s", async (code, text) => {
    core.parse = async () => { throw new ModelError(code as never); };
    await open("scene.glb");
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Save" }).length).toBeGreaterThan(0);
  });

  it("no WebGL, when the stage cannot start; the parsed model is freed", async () => {
    const model = parsedModel();
    core.parse = async () => model;
    core.stageFails = { code: "no_webgl" };
    await open();
    expect(await screen.findByText(/WebGL is not available/)).toBeTruthy();
    expect(model.dispose).toHaveBeenCalled();
  });

  it("the core's detail is plain text, never an attribute or markup", async () => {
    core.parse = async () => { throw new ModelError("compressed_glb", { detail: "<img src=x onerror=alert(1)> KHR_draco_mesh_compression" }); };
    await open("scene.glb");
    const detail = await screen.findByText(/KHR_draco_mesh_compression/);
    expect(detail.textContent).toContain("<img");
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector("[title*='draco' i]")).toBeNull();
  });

  it("bytes that never arrived say so, and Retry asks again", async () => {
    const fetchSpy = vi.fn()
      .mockResolvedValueOnce(new Response("", { status: 500 }))
      .mockImplementation(async () => response());
    vi.stubGlobal("fetch", fetchSpy);
    render(<OutboxViewer scope={scope} file={file("part.stl")} onClose={() => {}} />);
    expect(await screen.findByText("The file could not be loaded. Try again or save it.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(core.stages.length).toBe(1));
  });

  it("a GPU that took the context turns the viewer into the card", async () => {
    await open();
    await waitFor(() => expect(core.stages.length).toBe(1));
    const onError = (core.stages[0].opts as { onError: (e: ModelError) => void }).onError;
    act(() => onError(new ModelError("context_lost")));
    expect(await screen.findByText(/graphics context was lost/)).toBeTruthy();
    expect((core.stages[0].dispose as ReturnType<typeof vi.fn>)).toHaveBeenCalled();
  });
});

describe("the stage is freed on every way out", () => {
  const dispose = (index: number) => core.stages[index].dispose as ReturnType<typeof vi.fn>;

  it("on close (unmount)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response()));
    const view = render(<OutboxViewer scope={scope} file={file("part.stl")} onClose={() => {}} />);
    await waitFor(() => expect(core.stages.length).toBe(1));
    expect(dispose(0)).not.toHaveBeenCalled();
    view.unmount();
    expect(dispose(0)).toHaveBeenCalledTimes(1);
  });

  it("on stepping to another file, which gets its own stage", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response()));
    const view = render(<OutboxViewer scope={scope} file={file("a.stl")} onClose={() => {}} />);
    await waitFor(() => expect(core.stages.length).toBe(1));
    view.rerender(<OutboxViewer scope={scope} file={file("b.glb")} onClose={() => {}} />);
    await waitFor(() => expect(core.stages.length).toBe(2));
    expect(dispose(0)).toHaveBeenCalledTimes(1);
    expect(dispose(1)).not.toHaveBeenCalled();
  });

  it("a model that parsed after the viewer closed is freed, never shown", async () => {
    const model = parsedModel();
    let release: () => void = () => {};
    core.parse = () => new Promise((resolve) => { release = () => resolve(model); });
    vi.stubGlobal("fetch", vi.fn(async () => response()));
    const view = render(<OutboxViewer scope={scope} file={file("part.stl")} onClose={() => {}} />);
    await waitFor(() => expect(parseModel).toHaveBeenCalled());
    view.unmount();
    release();
    await waitFor(() => expect(model.dispose).toHaveBeenCalled());
    expect(core.stages.length).toBe(0);
  });

  it("draws nothing while the app is hidden", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response()));
    render(<OutboxViewer scope={scope} file={file("part.stl")} onClose={() => {}} />);
    await waitFor(() => expect(core.stages.length).toBe(1));
    const setActive = core.stages[0].setActive as ReturnType<typeof vi.fn>;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(setActive).toHaveBeenLastCalledWith(false);
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(setActive).toHaveBeenLastCalledWith(true);
  });
});

describe("offline", () => {
  it("a kept model is drawn from its bytes and the host is asked nothing", async () => {
    const fetchSpy = vi.fn(async () => { throw new Error("offline"); });
    vi.stubGlobal("fetch", fetchSpy);
    render(<OutboxViewer scope={scope} file={file("part.stl")} offline={{ bytes: bytes() }} onClose={() => {}} />);
    await waitFor(() => expect(core.stages.length).toBe(1));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("a re-render of the parent with a fresh offline object does not reload the model", async () => {
    let n = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:test-${++n}`);
    const kept = bytes();
    const view = (offline: { bytes: ArrayBuffer }) => <OutboxViewer scope={scope} file={file("part.stl")} offline={offline} onClose={() => {}} />;
    const { rerender } = render(view({ bytes: kept }));
    await waitFor(() => expect(core.stages.length).toBe(1));
    rerender(view({ bytes: kept }));
    rerender(view({ bytes: kept }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(n).toBeGreaterThan(1); // the blob URL did change
    expect(parseModel).toHaveBeenCalledTimes(1);
    expect(core.stages.length).toBe(1);
    expect((core.stages[0].dispose as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });

  it("a different file in the same viewer gets a fresh canvas (the old stage lost its context)", async () => {
    const view = (b: ArrayBuffer) => <OutboxViewer scope={scope} file={file("part.stl")} offline={{ bytes: b }} onClose={() => {}} />;
    const { rerender } = render(view(bytes()));
    await waitFor(() => expect(core.stages.length).toBe(1));
    rerender(view(bytes()));
    await waitFor(() => expect(core.stages.length).toBe(2));
    const [first, second] = core.stages.map((stage) => stage.canvas as HTMLCanvasElement);
    expect(first).not.toBe(second);
    expect(second.isConnected).toBe(true);
  });

  it("a model opened online is kept from the bytes it drew, read once", async () => {
    noteProjectLabels({ id: "p1", label: "Print" }, [{ id: "t1" }]);
    const keep = vi.fn(async () => true);
    vi.spyOn(store, "offlineStore").mockReturnValue({ ready: async () => true, keep } as unknown as store.OfflineStore);
    const fetchSpy = vi.fn(async (_url: string, _init?: RequestInit) => response());
    vi.stubGlobal("fetch", fetchSpy);
    render(<OutboxViewer scope={scope} file={file("part.stl")} onClose={() => {}} />);
    await waitFor(() => expect(keep).toHaveBeenCalled());
    const [identity, meta, kept] = keep.mock.calls[0] as unknown as [string, store.OfflineMeta, ArrayBuffer];
    expect(identity).toBe("outbox/tab/t1/part.stl");
    expect(meta.name).toBe("part.stl");
    expect(kept.byteLength).toBe(4);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchSpy.mock.calls.filter(([url]) => String(url).includes("part.stl")).length).toBe(1);
    expect(keep).toHaveBeenCalledTimes(1);
  });
});
