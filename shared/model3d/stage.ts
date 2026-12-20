// The model stage: one WebGL renderer on a canvas, a camera with orbit
// controls, the loaded model, and the viewer's tools (render modes, cut,
// measure). Plain TypeScript: a host supplies the canvas, the colours and the
// buttons, and gets numbers and error codes back.
//
// Draws happen on demand only. There is no animation loop: a frame is drawn
// when the controls move, on a resize, on a mode/cut/measure/colour change and
// on a load, coalesced to one per animation frame. OrbitControls damping is
// off because damping needs a loop.

import {
  Box3,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  Float32BufferAttribute,
  GridHelper,
  Group,
  HemisphereLight,
  Line,
  LineBasicMaterial,
  Material,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Plane,
  Raycaster,
  Scene,
  SphereGeometry,
  Sphere,
  Vector2,
  Vector3,
  WebGLRenderer,
  BackSide,
  type ColorRepresentation,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { cutPlane, type CutState } from "./cut";
import { ModelError } from "./errors";
import type { ModelFormat } from "./formats";
import { Measurement, TAP_MAX_MS, isPick, type Vec3 } from "./measure";
import { countGeometry, disposeMaterial, disposeObject, type ParsedModel } from "./scene";
import type { MeasureEvent, ModelStats, RenderMode, StageColors } from "./types";
import type { ModelViewState } from "./view";

/** The slice of `THREE.WebGLRenderer` the stage uses. A test (or any host that
 *  wants one) can supply its own through `StageOptions.createRenderer`. */
export interface StageRenderer {
  readonly domElement: HTMLCanvasElement;
  localClippingEnabled: boolean;
  setPixelRatio(ratio: number): void;
  setSize(width: number, height: number, updateStyle?: boolean): void;
  setClearColor(color: ColorRepresentation, alpha?: number): void;
  render(scene: Scene, camera: PerspectiveCamera): void;
  dispose(): void;
  forceContextLoss(): void;
}

export type RendererFactory = (canvas: HTMLCanvasElement, opts: { antialias: boolean }) => StageRenderer;

/** The real renderer. Throws `no_webgl` when the browser gives no context. */
export const createWebGLRenderer: RendererFactory = (canvas, opts) => {
  try {
    return new WebGLRenderer({ canvas, antialias: opts.antialias, powerPreference: "default" });
  } catch (e) {
    throw new ModelError("no_webgl", { detail: e instanceof Error ? e.message : String(e) });
  }
};

export interface StageOptions {
  colors: StageColors;
  /** Triangles above this make `show` refuse with `too_large`. */
  maxTriangles: number;
  /** Software paint: no antialiasing, pixel ratio 1, and at most 1 M triangles. */
  lowPower?: boolean;
  /** A touch host: a pick is a short tap (under 600 ms) as well as a still one. */
  touch?: boolean;
  /** Fires on every pick, on clear and when measuring is switched off. */
  onMeasure?: (m: MeasureEvent) => void;
  /** The GPU took the WebGL context away (`context_lost`). The stage stops
   *  drawing; the host shows the error and may create a new stage. */
  onError?: (e: ModelError) => void;
  /** Test seam; defaults to `createWebGLRenderer`. */
  createRenderer?: RendererFactory;
}

const FOV = 45;
const VIEW_DIR = new Vector3(1, 0.8, 1).normalize();

export class ModelStage {
  private readonly canvas: HTMLCanvasElement;
  private readonly opts: StageOptions;
  private readonly renderer: StageRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(FOV, 1, 0.1, 1000);
  private readonly controls: OrbitControls;
  private readonly light = new DirectionalLight(0xffffff, 2.4);
  private readonly raycaster = new Raycaster();
  private readonly observer: ResizeObserver | null;
  // `pivot` carries the up-axis rotation about the model's centre; `centered`
  // moves the model's centre to the origin; the model's own scene sits in it.
  private readonly pivot = new Group();
  private readonly centered = new Group();

  private colors: StageColors;
  private model: ParsedModel | null = null;
  private meshes: Mesh[] = [];
  private materials = new Set<Material>();
  private localBounds = new Box3();
  private stats: ModelStats | null = null;
  private radius = 1;
  private grid: GridHelper | null = null;

  private modeValue: RenderMode = "smooth";
  private upValue: "y" | "z" = "y";
  private cutValue: CutState | null = null;
  private readonly clipPlane = new Plane();
  private backs: Mesh[] = [];
  private backMaterial: MeshBasicMaterial | null = null;

  private measuring = false;
  private readonly measurement = new Measurement();
  private measureGroup = new Group();
  private measureDots: Mesh[] = [];
  private measureLine: Line | null = null;
  private dotGeometry: SphereGeometry | null = null;
  private dotMaterial: MeshBasicMaterial | null = null;
  private lineMaterial: LineBasicMaterial | null = null;

  private readonly maxTriangles: number;
  private lost = false;
  private active = true;
  private dirty = true;
  private frame = 0;
  private disposed = false;
  private width = 0;
  private height = 0;
  private pixelRatio = 1;
  private interactive = true;

  private down: { id: number; x: number; y: number; at: number } | null = null;
  private pointers = new Set<number>();

  constructor(canvas: HTMLCanvasElement, options: StageOptions) {
    this.canvas = canvas;
    this.opts = options;
    this.colors = options.colors;
    this.maxTriangles = options.lowPower ? Math.min(options.maxTriangles, 1_000_000) : options.maxTriangles;
    const factory = options.createRenderer ?? createWebGLRenderer;
    this.renderer = factory(canvas, { antialias: !options.lowPower });
    const dpr = typeof window !== "undefined" ? (window.devicePixelRatio || 1) : 1;
    this.pixelRatio = options.lowPower ? 1 : Math.min(dpr, 2);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.localClippingEnabled = true;
    this.renderer.setClearColor(this.colors.background);

    this.scene.add(new HemisphereLight(0xffffff, 0x555566, 1.2));
    this.scene.add(this.light);
    this.scene.add(this.pivot);
    this.pivot.add(this.centered);
    this.centered.add(this.measureGroup);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = false;
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener("change", this.requestDraw);

    canvas.addEventListener("webglcontextlost", this.onContextLost);
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerCancel);

    this.observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => this.resize()) : null;
    this.observer?.observe(canvas);
    this.resize();
    this.camera.position.copy(VIEW_DIR).multiplyScalar(3);
    this.controls.update();
    this.requestDraw();
  }

  // -- loading ---------------------------------------------------------------

  /** The default up axis for a format: STL and PLY are Z-up (printing and scan
   *  convention), OBJ and GLB are Y-up. */
  defaultUpAxis(format: ModelFormat): "y" | "z" {
    return format === "stl" || format === "ply" || format === "3mf" ? "z" : "y";
  }

  get upAxis(): "y" | "z" {
    return this.upValue;
  }

  get mode(): RenderMode {
    return this.modeValue;
  }

  /** Show a parsed model. The stage takes ownership of `model`, also when this
   *  throws (`empty`, `too_large`, `parse_failed`): it is freed, the caller must not reuse it.
   *  `keepView` (a reload of the same file) keeps camera, mode, up axis and
   *  cut; otherwise they reset (smooth, the format's up axis, no cut). A
   *  measurement is always cleared. */
  show(model: ParsedModel, keepView = false): ModelStats {
    if (this.disposed) {
      model.dispose();
      throw new ModelError("no_webgl", { detail: "stage disposed" });
    }
    let bounds: Box3;
    let counts: { triangles: number; vertices: number };
    try {
      // Counted again from the scene: a node may instance a mesh many times.
      counts = countGeometry(model.object);
      if (counts.triangles === 0) throw new ModelError("empty");
      if (counts.triangles > this.maxTriangles) {
        throw new ModelError("too_large", { triangles: counts.triangles, limit: this.maxTriangles });
      }
      model.object.updateMatrixWorld(true);
      bounds = new Box3().setFromObject(model.object);
      const sum = bounds.min.x + bounds.max.x + bounds.min.y + bounds.max.y + bounds.min.z + bounds.max.z;
      if (bounds.isEmpty() || !Number.isFinite(sum)) throw new ModelError("empty");
    } catch (e) {
      model.dispose();
      // A RangeError is a hostile file's depth or size hitting the stack.
      throw e instanceof ModelError
        ? e
        : new ModelError("parse_failed", { detail: e instanceof Error ? e.message : String(e) });
    }

    const hadModel = this.model !== null;
    this.removeModel();
    this.model = model;
    this.localBounds = bounds;
    const size = bounds.getSize(new Vector3());
    this.stats = { triangles: counts.triangles, vertices: counts.vertices, size: [size.x, size.y, size.z] };
    this.centered.position.copy(bounds.getCenter(new Vector3())).negate();
    this.centered.add(model.object);
    this.meshes = [];
    this.materials = new Set();
    model.object.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      this.meshes.push(mesh);
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) this.materials.add(m);
    });
    this.recolorNeutral();

    const reset = !(keepView && hadModel);
    if (reset) {
      this.modeValue = "smooth";
      this.upValue = this.defaultUpAxis(model.format);
      this.cutValue = null;
    }
    this.pivot.rotation.x = this.upValue === "z" ? -Math.PI / 2 : 0;
    this.clearMeasureInternal();
    this.applyMode();
    this.applyCut();
    this.updateWorldFrame(reset);
    this.requestDraw();
    return this.stats;
  }

  // -- view ------------------------------------------------------------------

  /** Frame the whole model from the default angle. */
  fit(): void {
    if (this.disposed || !this.model) return;
    this.pivot.updateMatrixWorld(true);
    const sphere = new Box3().setFromObject(this.pivot).getBoundingSphere(new Sphere());
    this.radius = Math.max(sphere.radius, 1e-6);
    const dist = (this.radius / Math.sin((FOV * Math.PI) / 360)) * 1.1;
    this.camera.position.copy(VIEW_DIR).multiplyScalar(dist);
    this.controls.target.set(0, 0, 0);
    this.applyClipRange();
    this.camera.lookAt(0, 0, 0);
    this.controls.update();
    this.requestDraw();
  }

  setMode(mode: RenderMode): void {
    if (this.disposed) return;
    this.modeValue = mode;
    this.applyMode();
    this.requestDraw();
  }

  /** Rotate the model so `axis` points up. Refits the camera and clears a
   *  measurement (its points were picked in the old pose). */
  setUpAxis(axis: "y" | "z"): void {
    if (this.disposed || axis === this.upValue) return;
    this.upValue = axis;
    this.pivot.rotation.x = axis === "z" ? -Math.PI / 2 : 0;
    this.clearMeasureInternal();
    this.updateWorldFrame(true);
    this.requestDraw();
  }

  /** One clipping plane along a model axis; `at` is 0..1 across the bounding
   *  box. `null` removes it. While it is on, back faces draw in `backFace`. */
  setCut(cut: CutState | null): void {
    if (this.disposed) return;
    this.cutValue = cut ? { ...cut } : null;
    this.applyCut();
    this.requestDraw();
  }

  /** The camera, orbit target, up axis, mode and cut as they are now (what a
   *  markup of the model is drawn on). Positions are in the stage's world
   *  frame: the model centred on the origin and turned to the up axis. */
  view(): ModelViewState {
    const p = this.camera.position;
    const t = this.controls.target;
    return {
      v: 1,
      position: [p.x, p.y, p.z],
      target: [t.x, t.y, t.z],
      up: this.upValue,
      mode: this.modeValue,
      cut: this.cutValue ? { axis: this.cutValue.axis, at: this.cutValue.at, flip: this.cutValue.flip } : null,
    };
  }

  /** Apply a saved view: the up axis (without refitting), the mode, the cut,
   *  then the camera and its target. The clip range and the orbit limits are
   *  widened to hold the saved camera, so a view from another device lands
   *  exactly. A measurement is cleared when the up axis changes. */
  setView(view: ModelViewState): void {
    if (this.disposed || !this.model) return;
    if (view.up !== this.upValue) {
      this.upValue = view.up;
      this.pivot.rotation.x = view.up === "z" ? -Math.PI / 2 : 0;
      this.clearMeasureInternal();
      this.updateWorldFrame(false);
    }
    this.modeValue = view.mode;
    this.cutValue = view.cut ? { axis: view.cut.axis, at: view.cut.at, flip: view.cut.flip } : null;
    this.applyMode();
    this.applyCut();
    this.camera.position.set(view.position[0], view.position[1], view.position[2]);
    this.controls.target.set(view.target[0], view.target[1], view.target[2]);
    this.camera.lookAt(this.controls.target);
    this.applyClipRange();
    const dist = this.camera.position.distanceTo(this.controls.target);
    this.controls.minDistance = Math.min(this.controls.minDistance, dist);
    this.controls.maxDistance = Math.max(this.controls.maxDistance, dist);
    this.camera.far = Math.max(this.camera.far, this.camera.position.length() + this.radius * 4);
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.requestDraw();
  }

  /** Orbit, pan, zoom and measure picks on or off (off while a markup is being
   *  drawn over a frozen view). */
  setInteractive(on: boolean): void {
    if (this.disposed || on === this.interactive) return;
    this.interactive = on;
    this.controls.enabled = on;
    this.down = null;
    this.pointers.clear();
  }

  /** One frame of the current view at exactly `width` × `height` pixels
   *  (pixel ratio 1, camera aspect = width / height), copied at once into a new
   *  2D canvas: the WebGL buffer is not kept after the task. Measure marks are
   *  hidden for the shot. The renderer's size, ratio and aspect are restored
   *  and the stage redraws. Works while the pane is hidden. `null` when
   *  disposed, the context is lost, there is no model or the size is not
   *  usable. */
  snapshot(width: number, height: number): HTMLCanvasElement | null {
    if (this.disposed || this.lost || !this.model) return null;
    const w = Math.floor(width);
    const h = Math.floor(height);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) return null;
    const out = document.createElement("canvas");
    out.width = w;
    out.height = h;
    const ctx = out.getContext("2d");
    if (!ctx) return null;
    const hadMeasure = this.measureGroup.visible;
    const aspect = this.camera.aspect;
    let ok = false;
    try {
      this.measureGroup.visible = false;
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.light.position.copy(this.camera.position);
      this.renderer.render(this.scene, this.camera);
      ctx.drawImage(this.renderer.domElement, 0, 0);
      ok = true;
    } catch {
      ok = false;
    } finally {
      this.measureGroup.visible = hadMeasure;
      this.renderer.setPixelRatio(this.pixelRatio);
      if (this.width > 0 && this.height > 0) this.renderer.setSize(this.width, this.height, false);
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
      this.requestDraw();
    }
    return ok ? out : null;
  }

  setMeasuring(on: boolean): void {
    if (this.disposed || on === this.measuring) return;
    this.measuring = on;
    this.canvas.style.cursor = on ? "crosshair" : "";
    if (!on) this.clearMeasure();
  }

  clearMeasure(): void {
    if (this.disposed) return;
    this.clearMeasureInternal();
    this.requestDraw();
  }

  setColors(colors: StageColors): void {
    if (this.disposed) return;
    this.colors = colors;
    this.renderer.setClearColor(colors.background);
    this.recolorNeutral();
    this.backMaterial?.color.set(colors.backFace);
    this.dotMaterial?.color.set(colors.measure);
    this.lineMaterial?.color.set(colors.measure);
    this.rebuildGrid();
    this.requestDraw();
  }

  /** A hidden pane draws nothing; showing it again catches up. */
  setActive(visible: boolean): void {
    if (this.disposed || visible === this.active) return;
    this.active = visible;
    if (visible) {
      this.resize();
      if (this.dirty) this.requestDraw();
    } else if (this.frame) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.dirty = true;
    }
  }

  /** Match the renderer to the canvas' CSS box. The stage observes the canvas
   *  itself, so hosts only need this when they size it outside a layout pass. */
  resize(): void {
    if (this.disposed) return;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w <= 0 || h <= 0 || (w === this.width && h === this.height)) return;
    this.width = w;
    this.height = h;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestDraw();
  }

  /** Free the model, every GL resource, the listeners, and the WebGL context. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.observer?.disconnect();
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.canvas.removeEventListener("pointerdown", this.onPointerDown);
    this.canvas.removeEventListener("pointerup", this.onPointerUp);
    this.canvas.removeEventListener("pointercancel", this.onPointerCancel);
    this.canvas.style.cursor = "";
    this.controls.removeEventListener("change", this.requestDraw);
    this.controls.dispose();
    this.removeModel();
    this.clearMeasureVisuals();
    this.dotGeometry?.dispose();
    this.dotMaterial?.dispose();
    this.lineMaterial?.dispose();
    this.dropGrid();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }

  // -- drawing ---------------------------------------------------------------

  private readonly requestDraw = (): void => {
    if (this.disposed || this.lost) return;
    this.dirty = true;
    if (!this.active || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  };

  private readonly onContextLost = (e: Event): void => {
    // Without this the browser never restores the context; we do not restore
    // either: the host shows the error and can mount a fresh stage.
    e.preventDefault();
    if (this.disposed || this.lost) return;
    this.lost = true;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.opts.onError?.(new ModelError("context_lost"));
  };

  private draw(): void {
    if (this.disposed || this.lost || !this.active) return;
    this.dirty = false;
    // The light rides on the camera, so the lit side is always the visible one.
    this.light.position.copy(this.camera.position);
    this.renderer.render(this.scene, this.camera);
  }

  // -- model state -----------------------------------------------------------

  private removeModel(): void {
    this.removeBacks();
    if (this.model) {
      this.centered.remove(this.model.object);
      disposeObject(this.model.object);
    }
    this.model = null;
    this.meshes = [];
    this.materials = new Set();
    this.stats = null;
  }

  /** After the pose or the model changed: refresh the cut plane, the grid and
   *  (when `refit`) the camera. */
  private updateWorldFrame(refit: boolean): void {
    this.pivot.updateMatrixWorld(true);
    this.updateCutPlane();
    this.rebuildGrid();
    if (refit) this.fit();
    else {
      const sphere = new Box3().setFromObject(this.pivot).getBoundingSphere(new Sphere());
      this.radius = Math.max(sphere.radius, 1e-6);
      this.applyClipRange();
    }
  }

  private applyClipRange(): void {
    this.camera.near = this.radius / 200;
    this.camera.far = this.radius * 200;
    this.camera.updateProjectionMatrix();
    this.controls.minDistance = this.radius * 0.05;
    this.controls.maxDistance = this.radius * 30;
  }

  private recolorNeutral(): void {
    for (const m of this.materials) {
      if (m.userData.neutral) (m as MeshBasicMaterial).color.set(this.colors.model);
    }
  }

  private applyMode(): void {
    const wire = this.modeValue === "wireframe";
    const flat = this.modeValue === "flat";
    for (const m of this.materials) {
      const mat = m as Material & { wireframe?: boolean; flatShading?: boolean };
      if ("wireframe" in mat) mat.wireframe = wire;
      if ("flatShading" in mat && mat.flatShading !== flat) {
        mat.flatShading = flat;
        mat.needsUpdate = true;
      }
    }
    for (const back of this.backs) back.visible = !wire;
  }

  // -- cut -------------------------------------------------------------------

  private updateCutPlane(): void {
    if (!this.cutValue) return;
    this.pivot.updateMatrixWorld(true);
    this.clipPlane.copy(cutPlane(this.localBounds, this.cutValue)).applyMatrix4(this.centered.matrixWorld);
  }

  private applyCut(): void {
    const on = this.cutValue !== null;
    this.updateCutPlane();
    for (const m of this.materials) {
      const want = on ? [this.clipPlane] : null;
      if ((m.clippingPlanes === null) !== (want === null)) m.needsUpdate = true;
      m.clippingPlanes = want;
    }
    this.removeBacks();
    if (on) this.addBacks();
  }

  private addBacks(): void {
    if (!this.backMaterial) {
      this.backMaterial = new MeshBasicMaterial({ color: this.colors.backFace, side: BackSide });
    }
    this.backMaterial.clippingPlanes = [this.clipPlane];
    for (const mesh of this.meshes) {
      const m = mesh as Mesh & { isInstancedMesh?: boolean; isSkinnedMesh?: boolean };
      if (m.isInstancedMesh || m.isSkinnedMesh) continue;
      const back = new Mesh(mesh.geometry, this.backMaterial);
      back.userData.back = true;
      back.visible = this.modeValue !== "wireframe";
      mesh.add(back);
      this.backs.push(back);
    }
  }

  private removeBacks(): void {
    for (const back of this.backs) back.parent?.remove(back);
    this.backs = [];
  }

  // -- measure ---------------------------------------------------------------

  private emitMeasure(): void {
    this.opts.onMeasure?.(this.measurement.reading());
  }

  private clearMeasureInternal(): void {
    const had = this.measurement.points.length > 0;
    this.measurement.clear();
    this.clearMeasureVisuals();
    if (had || this.measuring) this.emitMeasure();
  }

  private clearMeasureVisuals(): void {
    for (const dot of this.measureDots) this.measureGroup.remove(dot);
    this.measureDots = [];
    if (this.measureLine) {
      this.measureGroup.remove(this.measureLine);
      this.measureLine.geometry.dispose();
      this.measureLine = null;
    }
  }

  private updateMeasureVisuals(): void {
    this.clearMeasureVisuals();
    const pts = this.measurement.points;
    if (pts.length === 0) return;
    this.dotGeometry ??= new SphereGeometry(1, 16, 12);
    this.dotMaterial ??= new MeshBasicMaterial({ color: this.colors.measure, depthTest: false, transparent: true });
    this.lineMaterial ??= new LineBasicMaterial({ color: this.colors.measure, depthTest: false, transparent: true });
    const r = this.radius * 0.012;
    for (const p of pts) {
      const dot = new Mesh(this.dotGeometry, this.dotMaterial);
      dot.position.set(p[0], p[1], p[2]);
      dot.scale.setScalar(r);
      dot.renderOrder = 10;
      this.measureGroup.add(dot);
      this.measureDots.push(dot);
    }
    if (pts.length === 2) {
      const geo = new BufferGeometry();
      geo.setAttribute("position", new Float32BufferAttribute([...pts[0], ...pts[1]], 3));
      this.measureLine = new Line(geo, this.lineMaterial);
      this.measureLine.renderOrder = 9;
      this.measureLine.frustumCulled = false;
      this.measureGroup.add(this.measureLine);
    }
  }

  /** Raycast at client coordinates; returns the first visible surface point in
   *  the model's centred space, or null. A point the cut removed is skipped. */
  private pickAt(clientX: number, clientY: number): Vec3 | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const ndc = new Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -(((clientY - rect.top) / rect.height) * 2 - 1),
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    this.scene.updateMatrixWorld(true);
    const targets: Mesh[] = [...this.meshes, ...this.backs.filter((b) => b.visible)];
    // A visible back face is part of what the user sees, so it can be picked;
    // the raycaster honours each material's `side`, so a front-only mesh
    // ignores a ray that hits its inside.
    for (const hit of this.raycaster.intersectObjects(targets, false)) {
      if (this.cutValue && this.clipPlane.distanceToPoint(hit.point) < 0) continue;
      const local = this.centered.worldToLocal(hit.point.clone());
      return [local.x, local.y, local.z];
    }
    return null;
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    this.pointers.add(e.pointerId);
    // A second finger is a pinch: whatever was pending is no pick.
    this.down =
      this.pointers.size === 1 && e.button === 0
        ? { id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now() }
        : null;
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    const down = this.down;
    this.pointers.delete(e.pointerId);
    this.down = null;
    if (!down || down.id !== e.pointerId || !this.measuring || !this.interactive || !this.model) return;
    if (!isPick(e.clientX - down.x, e.clientY - down.y)) return;
    if (this.opts.touch && performance.now() - down.at > TAP_MAX_MS) return;
    const point = this.pickAt(e.clientX, e.clientY);
    if (!point) return;
    this.measurement.add(point);
    this.updateMeasureVisuals();
    this.emitMeasure();
    this.requestDraw();
  };

  private readonly onPointerCancel = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
    this.down = null;
  };

  // -- grid ------------------------------------------------------------------

  private dropGrid(): void {
    if (!this.grid) return;
    this.scene.remove(this.grid);
    this.grid.geometry.dispose();
    for (const m of Array.isArray(this.grid.material) ? this.grid.material : [this.grid.material]) {
      disposeMaterial(m);
    }
    this.grid = null;
  }

  /** A floor grid under the model, in the colour the host passes. */
  private rebuildGrid(): void {
    this.dropGrid();
    if (!this.model) return;
    const box = new Box3().setFromObject(this.pivot);
    const size = box.getSize(new Vector3());
    const extent = Math.max(size.x, size.z, 1e-6) * 2;
    const grid = new GridHelper(extent, 20, new Color(this.colors.grid), new Color(this.colors.grid));
    grid.position.y = box.min.y;
    const mat = grid.material as LineBasicMaterial;
    mat.transparent = true;
    mat.opacity = 0.6;
    mat.side = DoubleSide;
    this.grid = grid;
    this.scene.add(grid);
  }
}
