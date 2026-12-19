// Bytes → a three.js scene graph, for STL, OBJ, PLY and GLB. The loaders are
// the stock ones from `three/addons`; this file adds what they leave out: a
// neutral material for formats that carry none, normals where a file has none,
// the triangle and vertex counts, and the GLB extensions we cannot decode.

import {
  BufferGeometry,
  LoadingManager,
  Group,
  Material,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  type Texture,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { PLYLoader } from "three/addons/loaders/PLYLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";
import { ModelError } from "./errors";
import type { ModelFormat } from "./formats";
import {
  checkGlbCounts,
  checkGlbSelfContained,
  checkPly,
  checkStl,
  glbExtensionNames,
  readGlbJson,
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

function finish(format: ModelFormat, object: Object3D, maxTriangles: number): ParsedModel {
  let triangles = 0;
  let vertices = 0;
  object.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    triangles += triangleCount(mesh.geometry);
    vertices += mesh.geometry.getAttribute("position")?.count ?? 0;
  });
  const model: ParsedModel = {
    format,
    object,
    triangles,
    vertices,
    dispose: () => disposeObject(object),
  };
  if (triangles === 0) {
    model.dispose();
    throw new ModelError("empty");
  }
  // After the header checks: what they cannot see (OBJ and ASCII STL sizes, a
  // GLB node that instances a mesh many times).
  if (triangles > maxTriangles) {
    model.dispose();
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

/** A loading manager that lets nothing but `blob:` URLs through. GLTFLoader
 *  turns embedded images into blob URLs itself; a URL of any other kind is the
 *  file asking us to fetch something, which a viewer must never do. */
export function blobOnlyManager(): LoadingManager {
  const manager = new LoadingManager();
  manager.setURLModifier((url) => {
    if (url.startsWith("blob:")) return url;
    throw new ModelError("parse_failed", { detail: "the file asks for an external resource" });
  });
  return manager;
}

function parseGlb(bytes: ArrayBuffer, maxTriangles: number): Promise<Object3D> {
  const json = readGlbJson(bytes);
  const blocked = glbExtensionNames(json).find((e) => COMPRESSED_EXTENSIONS.includes(e));
  if (blocked) return Promise.reject(new ModelError("compressed_glb", { detail: blocked }));
  checkGlbSelfContained(json);
  checkGlbCounts(json, maxTriangles);
  return new Promise((resolve, reject) => {
    new GLTFLoader(blobOnlyManager()).parse(
      bytes,
      "",
      (gltf) => resolve(gltf.scene),
      (e) => reject(failed(e)),
    );
  });
}

/** Most triangles `parseModel` accepts when the host passes no limit of its
 *  own (the desktop's; the phone passes less). */
export const DEFAULT_MAX_TRIANGLES = 5_000_000;

/** Parse a model file. Throws `ModelError` (`parse_failed`, `compressed_glb`,
 *  `empty`, `too_large`); on success the caller owns the result and must either
 *  show it in a stage or call `dispose()`. `maxTriangles` is checked against
 *  the file's headers before any loader allocates (binary STL, PLY and GLB
 *  declare their counts up front) and against the result.
 *
 *  A model file is untrusted input: nothing is fetched (a GLB with an external
 *  `uri` is refused, and the loader's manager passes only `blob:` URLs). */
export async function parseModel(
  bytes: ArrayBuffer,
  format: ModelFormat,
  maxTriangles: number = DEFAULT_MAX_TRIANGLES,
): Promise<ParsedModel> {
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
