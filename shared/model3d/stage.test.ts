import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BufferAttribute, BufferGeometry, InstancedMesh, Mesh, MeshStandardMaterial, Object3D, type Scene, type PerspectiveCamera } from "three";
import { ModelError } from "./errors";
import { parseModel } from "./parse";
import { ModelStage, type StageRenderer, type StageOptions } from "./stage";
import { asciiStl, cubeTriangles } from "./testModels";
import type { ModelViewState } from "./view";
import type { MeasureEvent, StageColors } from "./types";

const COLORS: StageColors = {
  background: "#101010",
  model: "#b0b0b0",
  backFace: "#404040",
  measure: "#ff8800",
  grid: "#303030",
};

let frames: Array<{ id: number; cb: FrameRequestCallback }> = [];
let nextFrame = 1;

function last<T>(a: T[]): T | undefined {
  return a[a.length - 1];
}

function flushFrames(): void {
  const run = frames;
  frames = [];
  for (const f of run) f.cb(0);
}

beforeEach(() => {
  frames = [];
  nextFrame = 1;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.push({ id, cb });
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames = frames.filter((f) => f.id !== id);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

interface Rig {
  stage: ModelStage;
  canvas: HTMLCanvasElement;
  renderer: StageRenderer & { events: string[]; render: ReturnType<typeof vi.fn> };
  measures: MeasureEvent[];
}

function rig(extra: Partial<StageOptions> = {}): Rig {
  const canvas = document.createElement("canvas");
  Object.defineProperty(canvas, "clientWidth", { value: 200, configurable: true });
  Object.defineProperty(canvas, "clientHeight", { value: 200, configurable: true });
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200, x: 0, y: 0, toJSON() {} });
  canvas.setPointerCapture = vi.fn();
  canvas.releasePointerCapture = vi.fn();
  canvas.hasPointerCapture = vi.fn(() => false);
  const events: string[] = [];
  const renderer = {
    domElement: canvas,
    localClippingEnabled: false,
    events,
    setPixelRatio: vi.fn(),
    setSize: vi.fn(),
    setClearColor: vi.fn(),
    render: vi.fn((_s: Scene, _c: PerspectiveCamera) => { events.push("render"); }),
    dispose: vi.fn(() => { events.push("renderer.dispose"); }),
    forceContextLoss: vi.fn(() => { events.push("forceContextLoss"); }),
  };
  const measures: MeasureEvent[] = [];
  const stage = new ModelStage(canvas, {
    colors: COLORS,
    maxTriangles: 1000,
    onMeasure: (m) => measures.push(m),
    createRenderer: () => renderer,
    ...extra,
  });
  flushFrames();
  renderer.render.mockClear();
  events.length = 0;
  return { stage, canvas, renderer, measures };
}

async function cube(size = 10) {
  return parseModel(asciiStl(cubeTriangles(size)), "stl");
}

function pointer(canvas: HTMLCanvasElement, type: string, x: number, y: number, id = 1): void {
  const e = new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true });
  Object.defineProperty(e, "pointerId", { value: id });
  Object.defineProperty(e, "pointerType", { value: "mouse" });
  canvas.dispatchEvent(e);
}

function click(canvas: HTMLCanvasElement, x: number, y: number): void {
  pointer(canvas, "pointerdown", x, y);
  pointer(canvas, "pointerup", x, y);
}

function meshOf(stage: ModelStage): Mesh {
  const found: Mesh[] = [];
  (stage as unknown as { meshes: Mesh[] }).meshes.forEach((m) => found.push(m));
  return found[0];
}

describe("ModelStage construction", () => {
  it("setup: the renderer is sized, cleared with the theme and clips locally", () => {
    const { renderer } = rig();
    expect(renderer.setSize).toHaveBeenCalledWith(200, 200, false);
    expect(renderer.setClearColor).toHaveBeenCalledWith(COLORS.background);
    expect(renderer.localClippingEnabled).toBe(true);
  });

  it("lowPower asks for no antialiasing and pixel ratio 1", () => {
    const seen: Array<{ antialias: boolean }> = [];
    const r = rig({
      lowPower: true,
      createRenderer: (_c, o) => {
        seen.push(o);
        return rig().renderer;
      },
    });
    expect(seen).toEqual([{ antialias: false }]);
    expect(r.stage).toBeTruthy();
  });

  it("a normal stage antialiases", () => {
    const seen: Array<{ antialias: boolean }> = [];
    rig({ createRenderer: (_c, o) => (seen.push(o), rig().renderer) });
    expect(seen).toEqual([{ antialias: true }]);
  });

  it("reports no_webgl when the browser gives no context", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const canvas = document.createElement("canvas");
    try {
      new ModelStage(canvas, { colors: COLORS, maxTriangles: 10 });
      throw new Error("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(ModelError);
      expect((e as ModelError).code).toBe("no_webgl");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("ModelStage.show", () => {
  it("returns the size and the counts of the model", async () => {
    const { stage } = rig();
    const stats = stage.show(await cube(10));
    expect(stats.triangles).toBe(12);
    expect(stats.vertices).toBe(36);
    expect(stats.size.map((n) => Math.round(n))).toEqual([10, 10, 10]);
  });

  it("uses the format's up axis, and refuses to draw nothing", async () => {
    const { stage } = rig();
    expect(stage.defaultUpAxis("stl")).toBe("z");
    expect(stage.defaultUpAxis("ply")).toBe("z");
    expect(stage.defaultUpAxis("obj")).toBe("y");
    expect(stage.defaultUpAxis("glb")).toBe("y");
    stage.show(await cube());
    expect(stage.upAxis).toBe("z");
  });

  it("refuses a model over the triangle limit and frees it", async () => {
    const { stage } = rig({ maxTriangles: 5 });
    const model = await cube();
    const dispose = vi.spyOn(model, "dispose");
    try {
      stage.show(model);
      throw new Error("should have thrown");
    } catch (e) {
      expect((e as ModelError).code).toBe("too_large");
      expect((e as ModelError).triangles).toBe(12);
      expect((e as ModelError).limit).toBe(5);
    }
    expect(dispose).toHaveBeenCalled();
  });

  it("refuses an empty model", () => {
    const { stage } = rig();
    const dispose = vi.fn();
    expect(() =>
      stage.show({ format: "stl", object: new Mesh(), triangles: 0, vertices: 0, dispose }),
    ).toThrow(ModelError);
    expect(dispose).toHaveBeenCalled();
  });

  it("recolours the neutral material with the theme", async () => {
    const { stage } = rig();
    stage.show(await cube());
    const mat = meshOf(stage).material as MeshStandardMaterial;
    expect(mat.color.getHexString()).toBe("b0b0b0");
    stage.setColors({ ...COLORS, model: "#ff0000" });
    expect(mat.color.getHexString()).toBe("ff0000");
  });

  it("frees the previous model when another is shown", async () => {
    const { stage } = rig();
    stage.show(await cube());
    const first = meshOf(stage);
    const geoDispose = vi.spyOn(first.geometry, "dispose");
    stage.show(await cube(20));
    expect(geoDispose).toHaveBeenCalled();
  });

  it("keepView keeps mode, up axis and cut across a reload; a new file resets them", async () => {
    const { stage } = rig();
    stage.show(await cube());
    stage.setMode("wireframe");
    stage.setUpAxis("y");
    stage.setCut({ axis: "x", at: 0.5, flip: false });
    stage.show(await cube(), true);
    expect(stage.mode).toBe("wireframe");
    expect(stage.upAxis).toBe("y");
    expect((meshOf(stage).material as MeshStandardMaterial).clippingPlanes).toHaveLength(1);
    stage.show(await cube(), false);
    expect(stage.mode).toBe("smooth");
    expect(stage.upAxis).toBe("z");
    expect((meshOf(stage).material as MeshStandardMaterial).clippingPlanes).toBeNull();
  });
});

describe("render modes", () => {
  it("smooth, flat and wireframe set the material flags", async () => {
    const { stage } = rig();
    stage.show(await cube());
    const mat = meshOf(stage).material as MeshStandardMaterial;
    expect([mat.flatShading, mat.wireframe]).toEqual([false, false]);
    stage.setMode("flat");
    expect([mat.flatShading, mat.wireframe]).toEqual([true, false]);
    stage.setMode("wireframe");
    expect([mat.flatShading, mat.wireframe]).toEqual([false, true]);
    stage.setMode("smooth");
    expect([mat.flatShading, mat.wireframe]).toEqual([false, false]);
  });
});

describe("drawing on demand", () => {
  it("coalesces any number of changes into one draw per frame", async () => {
    const { stage, renderer } = rig();
    stage.show(await cube());
    stage.setMode("flat");
    stage.setMode("wireframe");
    stage.setCut({ axis: "z", at: 0.3, flip: false });
    stage.fit();
    expect(renderer.render).not.toHaveBeenCalled();
    flushFrames();
    expect(renderer.render).toHaveBeenCalledTimes(1);
    flushFrames();
    expect(renderer.render).toHaveBeenCalledTimes(1);
  });

  it("draws nothing without a change, and never schedules a loop", async () => {
    const { stage, renderer } = rig();
    stage.show(await cube());
    flushFrames();
    renderer.render.mockClear();
    flushFrames();
    flushFrames();
    expect(renderer.render).not.toHaveBeenCalled();
    expect(frames).toHaveLength(0);
  });

  it("a hidden stage draws nothing and catches up once on show", async () => {
    const { stage, renderer } = rig();
    stage.show(await cube());
    flushFrames();
    renderer.render.mockClear();
    stage.setActive(false);
    stage.setMode("flat");
    stage.setCut({ axis: "x", at: 0.5, flip: false });
    flushFrames();
    expect(renderer.render).not.toHaveBeenCalled();
    stage.setActive(true);
    flushFrames();
    expect(renderer.render).toHaveBeenCalledTimes(1);
  });

  it("a resize redraws", () => {
    const { stage, canvas, renderer } = rig();
    Object.defineProperty(canvas, "clientWidth", { value: 300, configurable: true });
    stage.resize();
    expect(renderer.setSize).toHaveBeenLastCalledWith(300, 200, false);
    flushFrames();
    expect(renderer.render).toHaveBeenCalledTimes(1);
  });

  it("the light follows the camera", async () => {
    const { stage, renderer } = rig();
    stage.show(await cube());
    flushFrames();
    const [scene, camera] = renderer.render.mock.calls[renderer.render.mock.calls.length - 1] as [Scene, PerspectiveCamera];
    const light = scene.children.find((c) => (c as { isDirectionalLight?: boolean }).isDirectionalLight)!;
    expect(light.position.toArray()).toEqual(camera.position.toArray());
  });
});

describe("cut", () => {
  it("clips the model with one plane and draws back faces darker while on", async () => {
    const { stage } = rig();
    stage.show(await cube(10));
    const mesh = meshOf(stage);
    const mat = mesh.material as MeshStandardMaterial;
    expect(mat.clippingPlanes).toBeNull();
    stage.setCut({ axis: "x", at: 0.5, flip: false });
    expect(mat.clippingPlanes).toHaveLength(1);
    const backs = mesh.children.filter((c) => c.userData.back) as Mesh[];
    expect(backs).toHaveLength(1);
    expect((backs[0].material as unknown as { color: { getHexString(): string } }).color.getHexString()).toBe("404040");
    // Z-up STL: the model's X axis stays the world's X, and 0.5 is the middle.
    const plane = mat.clippingPlanes![0];
    expect(plane.distanceToPoint({ x: 1, y: 0, z: 0 } as never)).toBeCloseTo(1);
    expect(plane.distanceToPoint({ x: -1, y: 0, z: 0 } as never)).toBeCloseTo(-1);
    stage.setCut({ axis: "x", at: 0.5, flip: true });
    expect(mat.clippingPlanes![0].distanceToPoint({ x: 1, y: 0, z: 0 } as never)).toBeCloseTo(-1);
    stage.setCut(null);
    expect(mat.clippingPlanes).toBeNull();
    expect(mesh.children.filter((c) => c.userData.back)).toHaveLength(0);
  });

  it("the slider moves the plane without rebuilding the materials", async () => {
    const { stage } = rig();
    stage.show(await cube(10));
    const mat = meshOf(stage).material as MeshStandardMaterial;
    stage.setCut({ axis: "z", at: 0.25, flip: false });
    const plane = mat.clippingPlanes![0];
    const before = plane.constant;
    stage.setCut({ axis: "z", at: 0.75, flip: false });
    expect(mat.clippingPlanes![0]).toBe(plane);
    expect(plane.constant).not.toBe(before);
  });

  it("follows the up axis: cutting Z of a Z-up model cuts along the world's Y", async () => {
    const { stage } = rig();
    stage.show(await cube(10));
    const mat = meshOf(stage).material as MeshStandardMaterial;
    stage.setCut({ axis: "z", at: 0.5, flip: false });
    const n = mat.clippingPlanes![0].normal;
    expect([Math.round(n.x), Math.round(n.y), Math.round(n.z)]).toEqual([0, 1, 0]);
    stage.setUpAxis("y");
    const n2 = mat.clippingPlanes![0].normal;
    expect([Math.round(n2.x), Math.round(n2.y), Math.round(n2.z)]).toEqual([0, 0, 1]);
  });
});

describe("measure", () => {
  async function ready(extra: Partial<StageOptions> = {}) {
    const r = rig(extra);
    r.stage.show(await cube(10));
    flushFrames();
    r.measures.length = 0;
    return r;
  }

  it("two picks give a distance, a third starts over", async () => {
    const { stage, canvas, measures } = await ready();
    stage.setMeasuring(true);
    click(canvas, 100, 100);
    expect(last(measures)).toEqual({ points: 1, distance: null });
    click(canvas, 120, 100);
    const two = last(measures)!;
    expect(two.points).toBe(2);
    expect(two.distance).toBeGreaterThan(0);
    expect(two.distance).toBeLessThan(20);
    click(canvas, 100, 110);
    expect(last(measures)).toEqual({ points: 1, distance: null });
  });

  it("measures in model units, whatever the camera does", async () => {
    const { stage, canvas, measures } = await ready();
    stage.setMeasuring(true);
    // Pick the same spot twice: the distance is zero (and not NaN or a pixel count).
    click(canvas, 100, 100);
    click(canvas, 100, 100);
    expect(last(measures)!.distance).toBeCloseTo(0, 5);
  });

  it("a press that moved is an orbit, not a pick", async () => {
    const { stage, canvas, measures } = await ready();
    stage.setMeasuring(true);
    pointer(canvas, "pointerdown", 100, 100);
    pointer(canvas, "pointerup", 110, 100);
    expect(measures).toHaveLength(0);
    pointer(canvas, "pointerdown", 100, 100);
    pointer(canvas, "pointerup", 103, 102);
    expect(last(measures)!.points).toBe(1);
  });

  it("a second finger turns the gesture into a pinch", async () => {
    const { stage, canvas, measures } = await ready();
    stage.setMeasuring(true);
    pointer(canvas, "pointerdown", 100, 100, 1);
    pointer(canvas, "pointerdown", 120, 100, 2);
    pointer(canvas, "pointerup", 100, 100, 1);
    pointer(canvas, "pointerup", 120, 100, 2);
    expect(measures).toHaveLength(0);
  });

  it("a miss picks nothing", async () => {
    const { stage, canvas, measures } = await ready();
    stage.setMeasuring(true);
    click(canvas, 2, 2);
    expect(measures).toHaveLength(0);
  });

  it("does nothing unless measuring is on", async () => {
    const { canvas, measures } = await ready();
    click(canvas, 100, 100);
    expect(measures).toHaveLength(0);
  });

  it("clear and switching off remove the measurement", async () => {
    const { stage, canvas, measures } = await ready();
    stage.setMeasuring(true);
    click(canvas, 100, 100);
    click(canvas, 120, 100);
    stage.clearMeasure();
    expect(last(measures)).toEqual({ points: 0, distance: null });
    click(canvas, 100, 100);
    stage.setMeasuring(false);
    expect(last(measures)).toEqual({ points: 0, distance: null });
    click(canvas, 100, 100);
    expect(last(measures)).toEqual({ points: 0, distance: null });
  });

  it("a point the cut removed cannot be picked", async () => {
    const { stage, canvas, measures } = await ready();
    stage.setMeasuring(true);
    stage.setCut({ axis: "x", at: 1, flip: false }); // clips everything
    click(canvas, 100, 100);
    expect(measures).toHaveLength(0);
  });

  it("changing the up axis clears a measurement", async () => {
    const { stage, canvas, measures } = await ready();
    stage.setMeasuring(true);
    click(canvas, 100, 100);
    stage.setUpAxis("y");
    expect(last(measures)).toEqual({ points: 0, distance: null });
  });
});

describe("dispose", () => {
  it("frees geometry and materials first, then the renderer, then the GL context", async () => {
    const { stage, renderer } = rig();
    stage.show(await cube());
    stage.setCut({ axis: "x", at: 0.5, flip: false });
    const mesh = meshOf(stage);
    const order = renderer.events;
    mesh.geometry.addEventListener("dispose", () => order.push("geometry.dispose"));
    (mesh.material as MeshStandardMaterial).addEventListener("dispose", () => order.push("material.dispose"));
    stage.dispose();
    expect(order).toContain("geometry.dispose");
    expect(order).toContain("material.dispose");
    expect(order.indexOf("geometry.dispose")).toBeLessThan(order.indexOf("renderer.dispose"));
    expect(order.indexOf("material.dispose")).toBeLessThan(order.indexOf("renderer.dispose"));
    expect(order.indexOf("renderer.dispose")).toBeLessThan(order.indexOf("forceContextLoss"));
  });

  it("cancels the pending frame, stops listening, and ignores later calls", async () => {
    const { stage, canvas, renderer, measures } = rig();
    stage.show(await cube());
    stage.setMeasuring(true);
    measures.length = 0;
    stage.dispose();
    expect(frames).toHaveLength(0);
    stage.setMode("flat");
    stage.fit();
    stage.setCut({ axis: "x", at: 0.5, flip: false });
    click(canvas, 100, 100);
    flushFrames();
    expect(renderer.render).not.toHaveBeenCalled();
    expect(measures).toHaveLength(0);
    stage.dispose();
    expect(renderer.forceContextLoss).toHaveBeenCalledTimes(1);
  });

  it("frees a model handed to a disposed stage", async () => {
    const { stage } = rig();
    stage.dispose();
    const model = await cube();
    const dispose = vi.spyOn(model, "dispose");
    expect(() => stage.show(model)).toThrow(ModelError);
    expect(dispose).toHaveBeenCalled();
  });
});

describe("hostile models at show()", () => {
  it("counts instances again from the scene, not from the parser's number", async () => {
    const { stage } = rig({ maxTriangles: 1000 });
    const source = await cube();
    const geometry = (source.object.children[0] as Mesh).geometry;
    const instanced = new InstancedMesh(geometry, new MeshStandardMaterial(), 100); // 12 x 100
    const dispose = vi.fn();
    expect(() =>
      stage.show({ format: "stl", object: instanced, triangles: 12, vertices: 36, dispose }),
    ).toThrow(expect.objectContaining({ code: "too_large", triangles: 1200, limit: 1000 }));
    expect(dispose).toHaveBeenCalled();
  });

  it("software paint caps the triangles at 1 M, whatever the host asked", () => {
    const heavy = (): Mesh => {
      const g = new BufferGeometry();
      g.setAttribute("position", new BufferAttribute(new Float32Array(9), 3));
      g.setIndex(new BufferAttribute(new Uint32Array(3_300_000), 1)); // 1.1 M triangles
      return new Mesh(g, new MeshStandardMaterial());
    };
    const model = () => ({ format: "stl" as const, object: heavy(), triangles: 1, vertices: 3, dispose: vi.fn() });
    expect(() => rig({ maxTriangles: 5_000_000, lowPower: true }).stage.show(model())).toThrow(
      expect.objectContaining({ code: "too_large", limit: 1_000_000 }),
    );
    // Without software paint the same model is within the host's 5 M.
    const ok = rig({ maxTriangles: 5_000_000 });
    expect(ok.stage.show(model()).triangles).toBe(1_100_000);
  });

  it("a scene nested past the stack is parse_failed, and freed", () => {
    const { stage } = rig();
    const root = new Object3D();
    let tip = root;
    for (let i = 0; i < 60_000; i++) {
      const child = new Object3D();
      tip.children.push(child); // add() would recurse nowhere, but skip its bookkeeping
      child.parent = tip;
      tip = child;
    }
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(9), 3));
    tip.children.push(new Mesh(g, new MeshStandardMaterial()));
    const dispose = vi.fn();
    expect(() =>
      stage.show({ format: "glb", object: root, triangles: 1, vertices: 3, dispose }),
    ).toThrow(expect.objectContaining({ code: "parse_failed" }));
    expect(dispose).toHaveBeenCalled();
  });
});

describe("context loss", () => {
  it("prevents the default, reports context_lost once and stops drawing", async () => {
    const onError = vi.fn();
    const { stage, canvas, renderer } = rig({ onError });
    stage.show(await cube());
    flushFrames();
    renderer.render.mockClear();
    const event = new Event("webglcontextlost", { cancelable: true });
    canvas.dispatchEvent(event);
    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    expect(event.defaultPrevented).toBe(true);
    expect(onError).toHaveBeenCalledTimes(1);
    expect((onError.mock.calls[0][0] as ModelError).code).toBe("context_lost");
    stage.setMode("flat");
    flushFrames();
    expect(renderer.render).not.toHaveBeenCalled();
    stage.dispose();
  });

  it("dispose stops listening, so the loss it causes itself reports nothing", () => {
    const onError = vi.fn();
    const { stage, canvas } = rig({ onError });
    stage.dispose();
    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("view, setView and setInteractive", () => {
  function viewOf(extra: Partial<ModelViewState> = {}): ModelViewState {
    return { v: 1, position: [30, 20, 25], target: [1, 2, 3], up: "y", mode: "smooth", cut: null, ...extra };
  }

  it("view() reads the camera, the target, the up axis, the mode and the cut", async () => {
    const { stage } = rig();
    stage.show(await cube());
    const v = stage.view();
    expect(v.v).toBe(1);
    expect(v.up).toBe("z");
    expect(v.mode).toBe("smooth");
    expect(v.cut).toBeNull();
    expect(v.target).toEqual([0, 0, 0]);
    expect(v.position.every((n) => Number.isFinite(n))).toBe(true);
    stage.setMode("wireframe");
    stage.setCut({ axis: "x", at: 0.25, flip: true });
    expect(stage.view()).toMatchObject({ mode: "wireframe", cut: { axis: "x", at: 0.25, flip: true } });
  });

  it("setView then view round-trips exactly, also far outside the default orbit range", async () => {
    const { stage } = rig();
    stage.show(await cube());
    const want = viewOf({ position: [900, 700, 800], up: "y", mode: "flat", cut: { axis: "z", at: 0.4, flip: false } });
    stage.setView(want);
    expect(stage.view()).toEqual({ ...want, position: expect.any(Array), target: expect.any(Array) });
    const got = stage.view();
    got.position.forEach((n, i) => expect(n).toBeCloseTo(want.position[i], 3));
    got.target.forEach((n, i) => expect(n).toBeCloseTo(want.target[i], 3));
  });

  it("setView applies the up axis without a refit, the mode and the cut", async () => {
    const { stage, renderer } = rig();
    stage.show(await cube());
    expect(stage.upAxis).toBe("z");
    stage.setView(viewOf({ up: "y", mode: "wireframe", cut: { axis: "y", at: 0.5, flip: false } }));
    expect(stage.upAxis).toBe("y");
    expect(stage.mode).toBe("wireframe");
    const mat = meshOf(stage).material as { wireframe: boolean; clippingPlanes: unknown[] | null };
    expect(mat.wireframe).toBe(true);
    expect(mat.clippingPlanes).not.toBeNull();
    // No refit: the camera is where the view put it, not at the default angle.
    expect(stage.view().position[0]).toBeCloseTo(30, 3);
    flushFrames();
    expect(renderer.render).toHaveBeenCalled();
    stage.setView(viewOf({ up: "z", cut: null }));
    expect(stage.upAxis).toBe("z");
    expect(stage.view().cut).toBeNull();
    expect((meshOf(stage).material as { clippingPlanes: unknown[] | null }).clippingPlanes).toBeNull();
  });

  it("setView clears a measurement when the up axis changes, and does nothing without a model or once disposed", async () => {
    const empty = rig();
    empty.stage.setView(viewOf());
    expect(empty.stage.upAxis).toBe("y");
    expect(empty.stage.mode).toBe("smooth");
    const { stage, canvas, measures } = rig();
    stage.show(await cube());
    flushFrames();
    stage.setMeasuring(true);
    click(canvas, 100, 100);
    expect(last(measures)).toEqual({ points: 1, distance: null });
    stage.setView(viewOf({ up: "y" }));
    expect(last(measures)).toEqual({ points: 0, distance: null });
    stage.dispose();
    stage.setView(viewOf({ mode: "flat" }));
    expect(stage.mode).toBe("smooth");
  });

  it("setInteractive(false) turns the controls and measure picks off", async () => {
    const { stage, canvas, measures } = rig();
    stage.show(await cube());
    const controls = (stage as unknown as { controls: { enabled: boolean } }).controls;
    stage.setMeasuring(true);
    stage.setInteractive(false);
    expect(controls.enabled).toBe(false);
    click(canvas, 100, 100);
    expect(measures.filter((m) => m.points > 0)).toEqual([]);
    stage.setInteractive(true);
    expect(controls.enabled).toBe(true);
    click(canvas, 100, 100);
    expect(measures.some((m) => m.points === 1)).toBe(true);
  });
});

describe("snapshot", () => {
  let draws: Array<{ source: unknown; x: number; y: number }>;
  let sizes: Array<[number, number]>;

  beforeEach(() => {
    draws = [];
    sizes = [];
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      sizes.push([this.width, this.height]);
      return {
        drawImage: (source: unknown, x: number, y: number) => draws.push({ source, x, y }),
      } as unknown as CanvasRenderingContext2D;
    } as never);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders at exactly the asked size and ratio 1, copies the frame at once, then restores", async () => {
    const { stage, canvas, renderer } = rig();
    stage.show(await cube());
    flushFrames();
    renderer.render.mockClear();
    renderer.setSize.mockClear();
    renderer.setPixelRatio.mockClear();
    const camera = (stage as unknown as { camera: PerspectiveCamera }).camera;
    const aspect = camera.aspect;
    const out = stage.snapshot(640, 320);
    expect(out).not.toBeNull();
    expect([out!.width, out!.height]).toEqual([640, 320]);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(renderer.setSize.mock.calls[0]).toEqual([640, 320, false]);
    expect(renderer.setPixelRatio.mock.calls[0]).toEqual([1]);
    // The copy happens in the same task as the render.
    expect(draws).toEqual([{ source: canvas, x: 0, y: 0 }]);
    // Restored: the CSS-box size, the stage's ratio and the camera aspect.
    expect(last(renderer.setSize.mock.calls)).toEqual([200, 200, false]);
    expect(last(renderer.setPixelRatio.mock.calls)).toEqual([window.devicePixelRatio ? Math.min(window.devicePixelRatio, 2) : 1]);
    expect(camera.aspect).toBe(aspect);
    // And it redraws for the screen.
    renderer.render.mockClear();
    flushFrames();
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(sizes[0]).toEqual([640, 320]);
  });

  it("the camera aspect is width / height while shooting", async () => {
    const { stage, renderer } = rig();
    stage.show(await cube());
    const camera = (stage as unknown as { camera: PerspectiveCamera }).camera;
    let seen = 0;
    renderer.render.mockImplementationOnce(() => {
      seen = camera.aspect;
    });
    stage.snapshot(400, 100);
    expect(seen).toBe(4);
  });

  it("hides the measure marks for the shot and shows them again", async () => {
    const { stage, renderer } = rig();
    stage.show(await cube());
    const group = (stage as unknown as { measureGroup: { visible: boolean } }).measureGroup;
    let during: boolean | null = null;
    renderer.render.mockImplementationOnce(() => {
      during = group.visible;
    });
    stage.snapshot(100, 100);
    expect(during).toBe(false);
    expect(group.visible).toBe(true);
  });

  it("works while the pane is hidden, and still redraws on show", async () => {
    const { stage, renderer } = rig();
    stage.show(await cube());
    stage.setActive(false);
    renderer.render.mockClear();
    expect(stage.snapshot(100, 80)).not.toBeNull();
    expect(renderer.render).toHaveBeenCalledTimes(1);
    flushFrames();
    expect(renderer.render).toHaveBeenCalledTimes(1);
    stage.setActive(true);
    flushFrames();
    expect(renderer.render).toHaveBeenCalledTimes(2);
  });

  it("restores the sizes even when the render throws, and returns null", async () => {
    const { stage, renderer } = rig();
    stage.show(await cube());
    renderer.render.mockImplementationOnce(() => {
      throw new Error("gl");
    });
    expect(stage.snapshot(100, 100)).toBeNull();
    expect(last(renderer.setSize.mock.calls)).toEqual([200, 200, false]);
  });

  it("is null without a model, with a bad size, once the context is lost and once disposed", async () => {
    const empty = rig();
    expect(empty.stage.snapshot(100, 100)).toBeNull();
    const { stage, canvas } = rig();
    stage.show(await cube());
    expect(stage.snapshot(0, 100)).toBeNull();
    expect(stage.snapshot(Number.NaN, 100)).toBeNull();
    expect(stage.snapshot(100, -3)).toBeNull();
    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    expect(stage.snapshot(100, 100)).toBeNull();
    const other = rig();
    other.stage.show(await cube());
    other.stage.dispose();
    expect(other.stage.snapshot(100, 100)).toBeNull();
  });

  it("is null when no 2D context can be made", async () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation((() => null) as never);
    const { stage, renderer } = rig();
    stage.show(await cube());
    renderer.render.mockClear();
    expect(stage.snapshot(100, 100)).toBeNull();
    expect(renderer.render).not.toHaveBeenCalled();
  });
});
