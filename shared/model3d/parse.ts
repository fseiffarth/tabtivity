// Bytes → a three.js scene graph, for STL, OBJ, PLY and GLB. The loaders are
// the stock ones from `three/addons`; this file adds what they leave out: a
// neutral material for formats that carry none, normals where a file has none,
// the triangle and vertex counts, and the GLB extensions we cannot decode.

import {
  BufferGeometry,
  Group,
  LoadingManager,
  Material,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  TextureLoader,
  type Texture,
} from "three";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { PLYLoader } from "three/addons/loaders/PLYLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";
import { ModelError } from "./errors";
import type { ModelFormat } from "./formats";
import { isAsciiModel, modelByteCap, modelTriangleCap, type ModelHost } from "./limits";
import {
  checkGlbBounds,
  checkGlbSelfContained,
  checkPly,
  checkStl,
  glbExtensionNames,
  readGlb,
} from "./preflight";

export interface ParsedModel {
  format: ModelFormat;
  /** The scene graph. Owned by the model until a stage `show`s it. */
  object: Object3D;
  triangles: number;
  vertices: number;
  /** Frees geometry, materials and textures. For a model that is never shown;
   *  `ModelStage.show` takes ownership (and frees it itself). */
  dispose(): void;
}

/** Creased normals cost a hash of every vertex; past this many triangles a
 *  mesh keeps its face normals instead. */
const CREASE_MAX_TRIANGLES = 500_000;
/** Edges sharper than this stay sharp when smoothing STL/OBJ normals. */
const CREASE_ANGLE = Math.PI / 6;

/** GLB extensions that need a wasm or worker decoder we do not ship. */
const COMPRESSED_EXTENSIONS = [
  "KHR_draco_mesh_compression",
  "EXT_meshopt_compression",
  "KHR_texture_basisu",
];

/** The neutral material the stage recolours (`userData.neutral`). */
export function neutralMaterial(color = "#b8bcc4"): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.05 });
  m.userData.neutral = true;
  return m;
}

export function triangleCount(geometry: BufferGeometry): number {
  const n = geometry.index ? geometry.index.count : (geometry.getAttribute("position")?.count ?? 0);
  return Math.floor(n / 3);
}

/** Triangles and vertices of everything drawable under `root`, an instanced
 *  mesh counted once per instance. Iterative: a hostile scene can be deep. */
export function countGeometry(root: Object3D): { triangles: number; vertices: number } {
  let triangles = 0;
  let vertices = 0;
  const stack: Object3D[] = [root];
  while (stack.length) {
    const o = stack.pop()!;
    const mesh = o as Mesh & { isInstancedMesh?: boolean; count?: number };
    if (mesh.isMesh) {
      const times = mesh.isInstancedMesh ? (mesh.count ?? 1) : 1;
      triangles += triangleCount(mesh.geometry) * times;
      vertices += (mesh.geometry.getAttribute("position")?.count ?? 0) * times;
    }
    for (const c of o.children) stack.push(c);
  }
  return { triangles, vertices };
}

/** Free every geometry, material and texture under `root`. */
export function disposeObject(root: Object3D): void {
  const seen = new Set<unknown>();
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (mesh.geometry && !seen.has(mesh.geometry)) {
      seen.add(mesh.geometry);
      mesh.geometry.dispose();
    }
    const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const m of mats) disposeMaterial(m, seen);
  });
}

export function disposeMaterial(m: Material, seen: Set<unknown> = new Set()): void {
  if (seen.has(m)) return;
  seen.add(m);
  for (const value of Object.values(m)) {
    const tex = value as Texture | null;
    if (tex && (tex as { isTexture?: boolean }).isTexture && !seen.has(tex)) {
      seen.add(tex);
      // A decoded image bitmap holds memory outside the GL context.
      (tex.image as { close?: () => void } | null)?.close?.();
      tex.dispose();
    }
  }
  m.dispose();
}

/** Index values must point at a vertex that exists, and every coordinate be
 *  a number: a loader hands both through unchecked. */
function checkGeometry(root: Object3D): void {
  const stack: Object3D[] = [root];
  while (stack.length) {
    const o = stack.pop()!;
    const mesh = o as Mesh;
    if (mesh.isMesh) {
      const g = mesh.geometry;
      const pos = g.getAttribute("position");
      const vertexCount = pos?.count ?? 0;
      if (g.index) {
        const arr = g.index.array;
        for (let i = 0; i < arr.length; i++) {
          if (arr[i] >= vertexCount) throw new ModelError("parse_failed", { detail: "a face points at a missing vertex" });
        }
      }
      // Not `computeBoundingBox`: three logs a console error for NaN input.
      for (let i = 0; i < vertexCount; i++) {
        if (!Number.isFinite(pos.getX(i) + pos.getY(i) + pos.getZ(i))) {
          throw new ModelError("parse_failed", { detail: "the model has non-finite coordinates" });
        }
      }
    }
    for (const c of o.children) stack.push(c);
  }
}

function finish(format: ModelFormat, object: Object3D, maxTriangles: number): ParsedModel {
  const dispose = (): void => disposeObject(object);
  try {
    checkGeometry(object);
  } catch (e) {
    dispose();
    throw e;
  }
  const { triangles, vertices } = countGeometry(object);
  const model: ParsedModel = { format, object, triangles, vertices, dispose };
  if (triangles === 0) {
    dispose();
    throw new ModelError("empty");
  }
  // After the header checks: what they cannot see (OBJ and ASCII STL sizes, a
  // GLB node that instances a mesh many times).
  if (triangles > maxTriangles) {
    dispose();
    throw new ModelError("too_large", { triangles, limit: maxTriangles });
  }
  return model;
}

/** Give a geometry the normals its shading needs: a file without them (most
 *  ASCII OBJ, many PLY) would otherwise light as a black blob. */
function ensureNormals(geometry: BufferGeometry): BufferGeometry {
  if (geometry.getAttribute("normal")) return geometry;
  const n = triangleCount(geometry);
  if (n === 0) return geometry;
  if (!geometry.index && n <= CREASE_MAX_TRIANGLES) return creasedOf(geometry);
  geometry.computeVertexNormals();
  return geometry;
}

function failed(e: unknown): ModelError {
  if (e instanceof ModelError) return e;
  // A RangeError is a stack or size limit hit on a hostile file.
  return new ModelError("parse_failed", { detail: e instanceof Error ? e.message : String(e) });
}

function parseStl(bytes: ArrayBuffer, maxTriangles: number): Object3D {
  checkStl(bytes, maxTriangles);
  // STL carries per-face normals; smoothing them where the surface is gentle
  // keeps curved parts round while a cube's edges stay crisp.
  const geometry = new STLLoader().parse(bytes);
  const n = triangleCount(geometry);
  const g = n > 0 && n <= CREASE_MAX_TRIANGLES ? creasedOf(geometry) : geometry;
  return new Group().add(new Mesh(g, neutralMaterial()));
}

function creasedOf(geometry: BufferGeometry): BufferGeometry {
  const creased = toCreasedNormals(geometry, CREASE_ANGLE);
  geometry.dispose();
  return creased;
}

function parseObj(bytes: ArrayBuffer): Object3D {
  const text = new TextDecoder().decode(bytes);
  const group = new OBJLoader().parse(text);
  const material = neutralMaterial();
  group.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry = ensureNormals(mesh.geometry);
    // No `.mtl` is loaded, so the loader's default material is not the file's.
    const old = mesh.material;
    mesh.material = material;
    for (const m of Array.isArray(old) ? old : [old]) m.dispose();
  });
  return group;
}

function parsePly(bytes: ArrayBuffer, maxTriangles: number): Object3D {
  // Header counts first (and the "ply" magic: the loader returns an empty
  // geometry for any text, and "empty" would blame the model for a wrong file).
  checkPly(bytes, maxTriangles);
  const geometry = ensureNormals(new PLYLoader().parse(bytes));
  const colored = !!geometry.getAttribute("color");
  const material = colored
    ? new MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0 })
    : neutralMaterial();
  // A PLY without faces is a point cloud: no index, so no triangles ("empty").
  return new Group().add(new Mesh(geometry, material));
}

/** Where a GLB's embedded images may come from: only blob URLs the core's own
 *  texture loader registered. The manager is the backstop for everything the
 *  stock loader might still try (a buffer, a texture by name, an extension's
 *  own request): it throws, never returns a URL to fetch (and never ''). */
export class BlobGate {
  private readonly allowed = new Set<string>();
  readonly manager: LoadingManager;

  constructor() {
    this.manager = new LoadingManager();
    this.manager.setURLModifier((url) => {
      if (this.allowed.has(url)) return url;
      throw new ModelError("parse_failed", { detail: "the file asks for an external resource" });
    });
  }

  allow(url: string): void {
    this.allowed.add(url);
  }

  /** Revoke every blob URL the loader made (it revokes its own after a load;
   *  this covers a parse that stopped half way). */
  revokeAll(): void {
    if (typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
    for (const url of this.allowed) URL.revokeObjectURL(url);
    this.allowed.clear();
  }
}

/** A texture loader for the images GLTFLoader pulls out of a GLB's bufferViews
 *  as blob URLs. The stock one (an `ImageBitmapLoader`) `fetch()`es that URL,
 *  which the pages' `connect-src` does not allow; an `<img>` is covered by
 *  `img-src blob:`. Anything but a blob URL is refused. */
export class BlobTextureLoader {
  readonly isBlobTextureLoader = true;
  private readonly inner: TextureLoader;

  constructor(private readonly gate: BlobGate) {
    this.inner = new TextureLoader(gate.manager);
  }

  // GLTFLoader configures its loader through these; nothing to configure.
  setCrossOrigin(): this { return this; }
  setWithCredentials(): this { return this; }
  setRequestHeader(): this { return this; }
  setPriority(): this { return this; }
  setCache(): this { return this; }

  load(
    url: string,
    onLoad: (texture: Texture) => void,
    _onProgress?: unknown,
    onError?: (e: unknown) => void,
  ): void {
    if (!url.startsWith("blob:")) {
      onError?.(new ModelError("parse_failed", { detail: "the file asks for an external resource" }));
      return;
    }
    this.gate.allow(url);
    this.inner.load(url, onLoad, undefined, onError);
  }
}

/** A GLTFLoader that reads only what the GLB carries inside itself. */
export function createGltfLoader(gate: BlobGate): GLTFLoader {
  const loader = new GLTFLoader(gate.manager);
  loader.register((parser) => {
    (parser as unknown as { textureLoader: unknown }).textureLoader = new BlobTextureLoader(gate);
    return { name: "model3d_blob_textures" };
  });
  return loader;
}

/** Keep the meshes of a loaded glTF scene and drop the rest (lights, cameras,
 *  lines, points; animations are never read). A skinned mesh becomes a plain
 *  mesh at its world pose. The result is one flat group, so nothing downstream
 *  recurses through a deep node tree. */
function flattenMeshes(gltf: GLTF): Group {
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const found: Array<Mesh & { isSkinnedMesh?: boolean }> = [];
  const stack: Object3D[] = [scene];
  while (stack.length) {
    const o = stack.pop()!;
    if ((o as Mesh).isMesh) found.push(o as Mesh);
    for (const c of o.children) stack.push(c);
  }
  const flat = new Group();
  for (const mesh of found) {
    const world = mesh.matrixWorld.clone();
    mesh.removeFromParent();
    const out = mesh.isSkinnedMesh ? new Mesh(mesh.geometry, mesh.material) : mesh;
    out.name = mesh.name;
    world.decompose(out.position, out.quaternion, out.scale);
    out.updateMatrix();
    flat.add(out);
  }
  // What is left holds no meshes; free any geometry of lines and points, and
  // the scenes the file had besides the default one.
  disposeObject(scene);
  for (const other of gltf.scenes) if (other !== scene) disposeObject(other);
  return flat;
}

async function parseGlb(bytes: ArrayBuffer, maxTriangles: number): Promise<Object3D> {
  const parts = readGlb(bytes);
  const blocked = glbExtensionNames(parts.json).find((e) => COMPRESSED_EXTENSIONS.includes(e));
  if (blocked) throw new ModelError("compressed_glb", { detail: blocked });
  checkGlbSelfContained(parts.json);
  checkGlbBounds(parts, maxTriangles);
  const gate = new BlobGate();
  try {
    // The Promise wraps a loader that can also throw synchronously.
    const gltf = await new Promise<GLTF>((resolve, reject) => {
      try {
        createGltfLoader(gate).parse(bytes, "", resolve, (e) => reject(failed(e)));
      } catch (e) {
        reject(failed(e));
      }
    });
    return flattenMeshes(gltf);
  } finally {
    gate.revokeAll();
  }
}

export interface ParseOptions {
  /** Which host's caps apply (file size and triangles). Default `desktop`. */
  host?: ModelHost;
  /** Software paint: the triangle cap drops to 1 M. */
  lowPower?: boolean;
  /** Overrides the triangle cap (tests; hosts use `host`/`lowPower`). */
  maxTriangles?: number;
}

/** Parse a model file. Throws `ModelError`: `too_large` (by file size, before
 *  anything is read; or by triangles), `parse_failed`, `compressed_glb`,
 *  `empty`. On success the caller owns the result and must either show it in a
 *  stage or call `dispose()`.
 *
 *  A model file is untrusted input. The file-size cap and the headers' declared
 *  counts are checked before a loader allocates; nothing is ever fetched (a GLB
 *  with an external `uri` is refused, embedded images are decoded through the
 *  core's own blob loader); and the result is re-counted and bounds-checked. */
export async function parseModel(
  bytes: ArrayBuffer,
  format: ModelFormat,
  options: ParseOptions = {},
): Promise<ParsedModel> {
  const host = options.host ?? "desktop";
  const maxTriangles = options.maxTriangles ?? modelTriangleCap(host, options.lowPower);
  const byteLimit = modelByteCap(format, host, isAsciiModel(format, bytes));
  if (bytes.byteLength > byteLimit) {
    throw new ModelError("too_large", { bytes: bytes.byteLength, byteLimit });
  }
  let object: Object3D;
  try {
    switch (format) {
      case "stl":
        object = parseStl(bytes, maxTriangles);
        break;
      case "obj":
        object = parseObj(bytes);
        break;
      case "ply":
        object = parsePly(bytes, maxTriangles);
        break;
      case "glb":
        object = await parseGlb(bytes, maxTriangles);
        break;
    }
  } catch (e) {
    throw failed(e);
  }
  return finish(format, object, maxTriangles);
}
