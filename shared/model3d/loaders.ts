// Bytes → a three.js scene graph, for STL, OBJ, PLY, GLB and 3MF. The loaders are
// the stock ones from `three/addons`; this file adds what they leave out: a
// neutral material for formats that carry none, normals where a file has none,
// the triangle and vertex counts, and the GLB extensions we cannot decode.
// 3MF is the exception: three's loader needs `DOMParser`, so `threemf.ts`
// reads it.
//
// This is the half of the parse that runs in the Worker (`parseWorker.ts`,
// through `parseHandler.ts`); only the no-Worker fallback of `parse.ts` ever
// imports it on the main thread. Nothing here decodes an image: a GLB's
// textures stay encoded bytes (`CapturedImage`), decoded later on the main
// thread where the pages' CSP already allows `<img>` from a blob URL.

import {
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  SRGBColorSpace,
  Texture,
} from "three";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { PLYLoader } from "three/addons/loaders/PLYLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";
import { ModelError } from "./errors";
import type { ModelFormat } from "./formats";
import { isAsciiModel, modelByteCap, modelUnpackedCap, type ModelHost } from "./limits";
import {
  checkGlbBounds,
  checkGlbSelfContained,
  checkObj,
  checkPly,
  checkStl,
  glbExtensionNames,
  isBinaryStl,
  readGlb,
} from "./preflight";
import {
  BlobGate,
  BlobTextureLoader,
  countGeometry,
  disposeObject,
  neutralMaterial,
  triangleCount,
  type ParsedModel,
} from "./scene";
import { readThreeMf } from "./threemf";

/** Creased normals cost a hash of every vertex; past this many triangles a
 *  mesh keeps its face normals instead. */
const CREASE_MAX_TRIANGLES = 500_000;
/** Edges sharper than this stay sharp when smoothing STL/OBJ normals. */
const CREASE_ANGLE = Math.PI / 6;

/** GLB extensions that need a wasm or worker decoder we do not ship. */
const COMPRESSED_EXTENSIONS = [
  "KHR_draco_mesh_compression",
  "EXT_meshopt_compression",
  "KHR_meshopt_compression",
  "KHR_texture_basisu",
];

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

/** An ASCII STL in one pass over its text: every `vertex x y z` adds a vertex,
 *  three make a triangle, anything else is skipped. STLLoader's own ASCII
 *  parser runs lazy regexes that go quadratic on a file of repeated keywords
 *  (half a megabyte takes ten seconds), so this core never calls it. */
export function parseAsciiStl(bytes: ArrayBuffer, maxTriangles: number): BufferGeometry {
  const text = new TextDecoder().decode(bytes);
  const n = text.length;
  let out = new Float32Array(3 * 3 * 1024);
  let used = 0;
  let i = 0;
  const isSpace = (c: number): boolean => c <= 32;
  /** The next whitespace-separated token's [start, end), or null at the end. */
  let start = 0;
  let end = 0;
  const next = (): boolean => {
    while (i < n && isSpace(text.charCodeAt(i))) i++;
    if (i >= n) return false;
    start = i;
    while (i < n && !isSpace(text.charCodeAt(i))) i++;
    end = i;
    return true;
  };
  const number = (): number => {
    if (!next()) throw new ModelError("parse_failed", { detail: "STL ends inside a vertex" });
    const v = Number(text.slice(start, end));
    if (!Number.isFinite(v)) throw new ModelError("parse_failed", { detail: "the model has non-finite coordinates" });
    return v;
  };
  while (next()) {
    // "vertex", compared without making a string of every token.
    if (end - start !== 6 || !text.startsWith("vertex", start)) continue;
    if (used + 3 > out.length) {
      const bigger = new Float32Array(out.length * 2);
      bigger.set(out);
      out = bigger;
    }
    out[used++] = number();
    out[used++] = number();
    out[used++] = number();
    if (used / 9 > maxTriangles) throw new ModelError("too_large", { triangles: Math.floor(used / 9), limit: maxTriangles });
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(out.slice(0, Math.floor(used / 9) * 9), 3));
  return geometry;
}

function parseStl(bytes: ArrayBuffer, maxTriangles: number): Object3D {
  checkStl(bytes, maxTriangles);
  // The binary layout carries per-face normals; smoothing them where the surface
  // is gentle keeps curved parts round while a cube's edges stay crisp.
  const geometry = isBinaryStl(bytes) ? new STLLoader().parse(bytes) : parseAsciiStl(bytes, maxTriangles);
  const n = triangleCount(geometry);
  const g = n > 0 && n <= CREASE_MAX_TRIANGLES ? creasedOf(geometry) : geometry;
  if (!g.getAttribute("normal") && n > 0) g.computeVertexNormals();
  return new Group().add(new Mesh(g, neutralMaterial()));
}

function creasedOf(geometry: BufferGeometry): BufferGeometry {
  const creased = toCreasedNormals(geometry, CREASE_ANGLE);
  geometry.dispose();
  return creased;
}

function parseObj(bytes: ArrayBuffer, maxTriangles: number): Object3D {
  // The loader's own line handling first (CRLF, `\` continuations), then a
  // linear count of what it will build, before it builds anything.
  let text = new TextDecoder().decode(bytes);
  if (text.includes("\r\n")) text = text.replace(/\r\n/g, "\n");
  if (text.includes("\\\n")) text = text.replace(/\\\n/g, "");
  checkObj(text, maxTriangles);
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

/** A 3MF: one mesh per colour, its triangles already placed by the build.
 *  Faces only, so normals are creased like an STL's. */
function parseThreeMf(bytes: ArrayBuffer, maxTriangles: number, host: ModelHost): Object3D {
  const buckets = readThreeMf(bytes, { maxTriangles, maxUnpacked: modelUnpackedCap(host) });
  const total = buckets.reduce((n, b) => n + b.positions.length / 9, 0);
  const group = new Group();
  for (const b of buckets) {
    const raw = new BufferGeometry();
    raw.setAttribute("position", new Float32BufferAttribute(b.positions, 3));
    const g = total <= CREASE_MAX_TRIANGLES ? creasedOf(raw) : raw;
    if (!g.getAttribute("normal")) g.computeVertexNormals();
    const material = b.color
      ? new MeshStandardMaterial({ color: new Color().setRGB(b.color[0], b.color[1], b.color[2], SRGBColorSpace), roughness: 0.6, metalness: 0 })
      : neutralMaterial();
    group.add(new Mesh(g, material));
  }
  return group;
}

/** An embedded image as the file carries it: encoded, never decoded here. */
export interface CapturedImage {
  mime: string;
  bytes: Uint8Array;
}

/** A GLTFLoader that reads only what the GLB carries inside itself, and never
 *  decodes an image: its `loadImageSource` hands back an empty texture tagged
 *  with the image's index (`userData.modelImage`) and records the encoded
 *  bytes in `captured`. The texture's sampler, wrap, transform and colour space
 *  are set by the stock code around it, unchanged. (The blob texture loader
 *  stays wired as the backstop for anything that still reaches `textureLoader`.) */
export function createGltfLoader(gate: BlobGate, captured: Map<number, CapturedImage> = new Map()): GLTFLoader {
  const loader = new GLTFLoader(gate.manager);
  loader.register((parser) => {
    const p = parser as unknown as {
      textureLoader: unknown;
      json: {
        images?: Array<{ bufferView?: number; mimeType?: string }>;
        bufferViews?: Array<{ buffer?: number; byteOffset?: number; byteLength?: number }>;
      };
      getDependency(type: "bufferView", index: number): Promise<ArrayBuffer>;
      loadImageSource(sourceIndex: number): Promise<Texture>;
    };
    p.textureLoader = new BlobTextureLoader(gate);
    // Several glTF images may name the same bytes (one bufferView, or two views
    // of the same range); a sampler apiece defeats the loader's own cache. They
    // are captured, and later decoded, once: the first image index owns the bytes.
    const owner = new Map<string, number>();
    p.loadImageSource = async (sourceIndex: number): Promise<Texture> => {
      const def = p.json.images?.[sourceIndex];
      if (!def || typeof def.bufferView !== "number") {
        throw new ModelError("parse_failed", { detail: "the file asks for an external resource" });
      }
      const view = p.json.bufferViews?.[def.bufferView];
      const range = `${view?.buffer ?? 0}:${view?.byteOffset ?? 0}:${view?.byteLength ?? -1}`;
      let canonical = owner.get(range);
      if (canonical === undefined) {
        canonical = sourceIndex;
        owner.set(range, sourceIndex);
        const bytes = await p.getDependency("bufferView", def.bufferView);
        captured.set(sourceIndex, { mime: String(def.mimeType ?? ""), bytes: new Uint8Array(bytes) });
      }
      const texture = new Texture();
      texture.userData.modelImage = canonical;
      return texture;
    };
    return { name: "model3d_capture_images" };
  });
  return loader;
}

/** Attributes the viewer draws; everything else (morph targets, skin weights,
 *  tangents, custom attributes) is dropped so a file cannot make it hold more. */
const KEPT_ATTRIBUTES = ["position", "normal", "uv", "uv1", "uv2", "uv3", "color"];

function slimGeometry(source: BufferGeometry): BufferGeometry {
  const slim = new BufferGeometry();
  for (const name of KEPT_ATTRIBUTES) {
    const a = source.getAttribute(name);
    if (a) slim.setAttribute(name, a);
  }
  if (source.index) slim.setIndex(source.index);
  for (const g of source.groups) slim.addGroup(g.start, g.count, g.materialIndex);
  // The attributes now belong to `slim`; nothing is uploaded yet, so the old
  // geometry has nothing on the GPU to free.
  return slim;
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
    mesh.geometry = slimGeometry(mesh.geometry);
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

async function parseGlb(
  bytes: ArrayBuffer,
  maxTriangles: number,
  host: ModelHost,
  captured: Map<number, CapturedImage>,
): Promise<Object3D> {
  const parts = readGlb(bytes);
  const blocked = glbExtensionNames(parts.json).find((e) => COMPRESSED_EXTENSIONS.includes(e));
  if (blocked) throw new ModelError("compressed_glb", { detail: blocked });
  checkGlbSelfContained(parts.json);
  checkGlbBounds(parts, maxTriangles, host);
  const gate = new BlobGate();
  try {
    // The Promise wraps a loader that can also throw synchronously.
    const gltf = await new Promise<GLTF>((resolve, reject) => {
      try {
        createGltfLoader(gate, captured).parse(bytes, "", resolve, (e) => reject(failed(e)));
      } catch (e) {
        reject(failed(e));
      }
    });
    return flattenMeshes(gltf);
  } finally {
    gate.revokeAll();
  }
}

export interface ObjectOptions {
  host: ModelHost;
  maxTriangles: number;
}

/** What `parseObject` returns: the model, and the encoded images of a GLB's
 *  textures by glTF image index (`texture.userData.modelImage`). */
export interface ParsedObject {
  model: ParsedModel;
  images: Map<number, CapturedImage>;
}

/** Bytes → a counted, bounds-checked scene, for the Worker's handler (and the
 *  no-Worker fallback). Throws `ModelError`: `too_large` (by file size, before
 *  anything is read; or by triangles), `parse_failed`, `compressed_glb`,
 *  `empty`.
 *
 *  A model file is untrusted input. The file-size cap and the headers' declared
 *  counts are checked before a loader allocates; nothing is ever fetched (a GLB
 *  with an external `uri` is refused, embedded images are only carried along);
 *  and the result is re-counted and bounds-checked. */
export async function parseObject(
  bytes: ArrayBuffer,
  format: ModelFormat,
  options: ObjectOptions,
): Promise<ParsedObject> {
  const { host, maxTriangles } = options;
  const byteLimit = modelByteCap(format, host, isAsciiModel(format, bytes));
  if (bytes.byteLength > byteLimit) {
    throw new ModelError("too_large", { bytes: bytes.byteLength, byteLimit });
  }
  const images = new Map<number, CapturedImage>();
  let object: Object3D;
  try {
    switch (format) {
      case "stl":
        object = parseStl(bytes, maxTriangles);
        break;
      case "obj":
        object = parseObj(bytes, maxTriangles);
        break;
      case "ply":
        object = parsePly(bytes, maxTriangles);
        break;
      case "glb":
        object = await parseGlb(bytes, maxTriangles, host, images);
        break;
      case "3mf":
        object = parseThreeMf(bytes, maxTriangles, host);
        break;
    }
  } catch (e) {
    throw failed(e);
  }
  return { model: finish(format, object, maxTriangles), images };
}
