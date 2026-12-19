// The messages between the main thread and the parse Worker, and the check the
// main thread puts every reply through. Plain data only: typed arrays, numbers,
// strings, booleans. No `three` import, so the main thread can name the shapes
// without loading a loader.
//
// The reply is not trusted. A Worker runs the same code as the page, but a
// parse that went wrong (or a file that made it go wrong) must not be able to
// hand the renderer a shape it did not expect: `readReply` checks kinds,
// counts and ranges once, without walking per element, and anything else is
// `parse_failed`.

import { ModelError, cleanDetail, type ModelErrorCode } from "./errors";
import type { ModelFormat } from "./formats";
import type { ModelHost } from "./limits";
import {
  GLB_MAX_IMAGE_PIXELS,
  GLB_MAX_SIDE,
  GLB_MAX_TOTAL_PIXELS,
  GLB_MAX_TOTAL_PIXELS_PHONE,
  sniffImageMime,
  sniffImageSize,
} from "./preflight";

// -- Shapes ---------------------------------------------------------------------

export type WireArray = Float32Array | Int8Array | Uint8Array | Int16Array | Uint16Array | Int32Array | Uint32Array;

export interface WireAttribute {
  name: string;
  array: WireArray;
  itemSize: number;
  normalized: boolean;
}

export interface WireGroup {
  start: number;
  count: number;
  materialIndex: number;
}

export interface WireMesh {
  name: string;
  /** The world matrix, column-major (`Matrix4.elements`). */
  matrix: number[];
  attributes: WireAttribute[];
  index: Uint16Array | Uint32Array | null;
  /** Only for a mesh with several materials (`multi`). */
  groups: WireGroup[];
  /** Indices into `WireModel.materials`; one entry unless `multi`. */
  materials: number[];
  multi: boolean;
  /** An instanced mesh's per-instance matrices (16 floats each), else null. */
  instances: Float32Array | null;
}

/** The texture slots a material may use; everything else is dropped. */
export const MAP_SLOTS = ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "emissiveMap", "alphaMap"] as const;
export type MapSlot = (typeof MAP_SLOTS)[number];

export interface WireMaterial {
  /** `neutral`: the stage's recolourable grey (the colour fields are ignored). */
  kind: "neutral" | "standard" | "basic";
  color: number[];
  emissive: number[];
  emissiveIntensity: number;
  roughness: number;
  metalness: number;
  opacity: number;
  transparent: boolean;
  alphaTest: number;
  /** three's `Side`: 0 front, 1 back, 2 double. */
  side: number;
  vertexColors: boolean;
  flatShading: boolean;
  depthWrite: boolean;
  normalScale: number[];
  aoMapIntensity: number;
  /** Slot name → index into `WireModel.textures`. */
  maps: Partial<Record<MapSlot, number>>;
}

export interface WireTexture {
  /** Index into `WireModel.images`. */
  image: number;
  channel: number;
  offset: number[];
  repeat: number[];
  center: number[];
  rotation: number;
  /** `Matrix3.elements`. */
  matrix: number[];
  matrixAutoUpdate: boolean;
  colorSpace: "" | "srgb" | "srgb-linear";
  wrapS: number;
  wrapT: number;
  magFilter: number;
  minFilter: number;
  generateMipmaps: boolean;
}

/** An embedded image as the file carries it: encoded, to be decoded on the
 *  main thread (the pages' CSP allows `<img>` from a blob URL, nothing else). */
export interface WireImage {
  mime: "image/png" | "image/jpeg" | "image/webp";
  bytes: Uint8Array;
}

export interface WireRequest {
  kind: "parse";
  bytes: ArrayBuffer;
  format: ModelFormat;
  host: ModelHost;
  maxTriangles: number;
}

export interface WireModel {
  kind: "model";
  format: ModelFormat;
  meshes: WireMesh[];
  materials: WireMaterial[];
  textures: WireTexture[];
  images: WireImage[];
}

export interface WireError {
  kind: "error";
  code: ModelErrorCode;
  detail?: string;
  triangles?: number;
  limit?: number;
  bytes?: number;
  byteLimit?: number;
}

export type WireReply = WireModel | WireError;

// -- Limits ---------------------------------------------------------------------

/** More than any real file holds, and still a bound: a mesh costs a few
 *  objects, however small. */
export const WIRE_MAX_MESHES = 200_000;
export const WIRE_MAX_MATERIALS = 200_000;
export const WIRE_MAX_TEXTURES = 4096;
export const WIRE_MAX_IMAGES = 4096;
const MAX_ATTRIBUTES = 8;
const MAX_GROUPS = 4096;
const MAX_SLOTS_PER_MESH = 64;
const MAX_NAME = 200;

/** The attributes the viewer draws and the item size each must have. */
const ATTRIBUTE_SIZES: Record<string, readonly number[]> = {
  position: [3],
  normal: [3],
  uv: [2],
  uv1: [2],
  uv2: [2],
  uv3: [2],
  color: [3, 4],
};

const ARRAY_TAGS = new Set(["Float32Array", "Int8Array", "Uint8Array", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array"]);
const COLOR_SPACES = new Set(["", "srgb", "srgb-linear"]);
const WRAPS = new Set([1000, 1001, 1002]);
const MAG_FILTERS = new Set([1003, 1006]);
const MIN_FILTERS = new Set([1003, 1004, 1005, 1006, 1007, 1008]);
const REPLY_ERROR_CODES = new Set<ModelErrorCode>(["too_large", "parse_failed", "compressed_glb", "empty"]);
const FORMATS = new Set<string>(["stl", "obj", "ply", "glb"]);

// -- The check ------------------------------------------------------------------

const bad = (what: string): ModelError => new ModelError("parse_failed", { detail: `the parser sent a malformed reply: ${what}` });

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !ArrayBuffer.isView(v);
/** The realm-independent type tag: a typed array from a Worker is this
 *  realm's, but a test's fake Worker may hand over another's. */
const tagOf = (v: unknown): string => Object.prototype.toString.call(v).slice(8, -1);
const isUint = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isNumbers = (v: unknown, n: number): v is number[] =>
  Array.isArray(v) && v.length === n && v.every((x) => typeof x === "number" && Number.isFinite(x));

/** A typed array that owns exactly its buffer: nothing else is retained or
 *  shared with another message part, and the buffer is not shared memory. */
function isTight(v: unknown, tags: ReadonlySet<string>): v is WireArray {
  if (!ArrayBuffer.isView(v) || !tags.has(tagOf(v))) return false;
  const view = v as ArrayBufferView;
  return view.byteOffset === 0 && tagOf(view.buffer) === "ArrayBuffer" && view.buffer.byteLength === view.byteLength;
}

const INDEX_TAGS = new Set(["Uint16Array", "Uint32Array"]);
const INSTANCE_TAGS = new Set(["Float32Array"]);
const BYTE_TAGS = new Set(["Uint8Array"]);

/** The pixel budget for one model's textures (see `preflight.ts`). */
function pixelBudget(host: ModelHost): number {
  return host === "phone" ? GLB_MAX_TOTAL_PIXELS_PHONE : GLB_MAX_TOTAL_PIXELS;
}

export interface ReplyContext {
  host: ModelHost;
  maxTriangles: number;
  format: ModelFormat;
}

/** The Worker's reply, checked. Returns the model; throws the `ModelError` a
 *  well-formed error reply carries, or `parse_failed` for anything malformed.
 *  Never walks a typed array element by element. */
export function readReply(raw: unknown, ctx: ReplyContext): WireModel {
  if (!isRecord(raw)) throw bad("not an object");
  if (raw.kind === "error") throw readError(raw);
  if (raw.kind !== "model") throw bad("unknown kind");
  if (raw.format !== ctx.format || !FORMATS.has(String(raw.format))) throw bad("wrong format");

  const { meshes, materials, textures, images } = raw;
  if (!Array.isArray(meshes) || meshes.length > WIRE_MAX_MESHES) throw bad("meshes");
  if (!Array.isArray(materials) || materials.length > WIRE_MAX_MATERIALS) throw bad("materials");
  if (!Array.isArray(textures) || textures.length > WIRE_MAX_TEXTURES) throw bad("textures");
  if (!Array.isArray(images) || images.length > WIRE_MAX_IMAGES) throw bad("images");

  // Images first: each one's type, header and size, and the budget they add up to.
  const budget = pixelBudget(ctx.host);
  const imagePixels: number[] = [];
  let imageTotal = 0;
  for (const img of images) {
    if (!isRecord(img) || !isTight(img.bytes, BYTE_TAGS)) throw bad("image");
    const bytes = img.bytes as Uint8Array;
    const kind = sniffImageMime(bytes);
    if (!kind || kind !== img.mime) throw bad("image type");
    const size = sniffImageSize(bytes);
    if (!size || size.width < 1 || size.height < 1) throw bad("image header");
    const pixels = size.width * size.height;
    if (size.width > GLB_MAX_SIDE || size.height > GLB_MAX_SIDE || pixels > GLB_MAX_IMAGE_PIXELS) throw bad("image size");
    imageTotal += pixels;
    if (imageTotal > budget) throw bad("images are too large together");
    imagePixels.push(pixels);
  }

  // Each texture is one GPU upload of its image.
  let uploaded = 0;
  for (const t of textures) {
    if (!isRecord(t)) throw bad("texture");
    if (!isUint(t.image) || t.image >= images.length) throw bad("texture image");
    if (!isUint(t.channel) || t.channel > 3) throw bad("texture channel");
    if (!isNumbers(t.offset, 2) || !isNumbers(t.repeat, 2) || !isNumbers(t.center, 2)) throw bad("texture transform");
    if (typeof t.rotation !== "number" || !Number.isFinite(t.rotation)) throw bad("texture rotation");
    if (!isNumbers(t.matrix, 9) || typeof t.matrixAutoUpdate !== "boolean") throw bad("texture matrix");
    if (typeof t.colorSpace !== "string" || !COLOR_SPACES.has(t.colorSpace)) throw bad("texture colour space");
    if (!WRAPS.has(t.wrapS as number) || !WRAPS.has(t.wrapT as number)) throw bad("texture wrap");
    if (!MAG_FILTERS.has(t.magFilter as number) || !MIN_FILTERS.has(t.minFilter as number)) throw bad("texture filter");
    if (typeof t.generateMipmaps !== "boolean") throw bad("texture mipmaps");
    uploaded += imagePixels[t.image];
    if (uploaded > budget) throw bad("textures are too large together");
  }

  for (const m of materials) readMaterial(m, textures.length);

  let triangles = 0;
  for (const m of meshes) {
    const own = readMesh(m, materials.length);
    triangles += own;
    if (triangles > ctx.maxTriangles) throw new ModelError("too_large", { triangles, limit: ctx.maxTriangles });
  }
  if (triangles === 0) throw new ModelError("empty");
  return raw as unknown as WireModel;
}

/** Triangles of the mesh counted with its instances; throws when malformed. */
function readMesh(m: unknown, materialCount: number): number {
  if (!isRecord(m)) throw bad("mesh");
  if (typeof m.name !== "string" || m.name.length > MAX_NAME) throw bad("mesh name");
  if (!isNumbers(m.matrix, 16)) throw bad("mesh matrix");
  const { attributes } = m;
  if (!Array.isArray(attributes) || attributes.length === 0 || attributes.length > MAX_ATTRIBUTES) throw bad("attributes");
  const seen = new Set<string>();
  let vertices = -1;
  for (const a of attributes) {
    if (!isRecord(a) || typeof a.name !== "string") throw bad("attribute");
    const sizes = ATTRIBUTE_SIZES[a.name];
    if (!sizes || seen.has(a.name)) throw bad("attribute name");
    seen.add(a.name);
    if (!isUint(a.itemSize) || !sizes.includes(a.itemSize)) throw bad("attribute item size");
    if (typeof a.normalized !== "boolean") throw bad("attribute normalized");
    if (!isTight(a.array, ARRAY_TAGS)) throw bad("attribute array");
    const arr = a.array as WireArray;
    if (arr.length === 0 || arr.length % a.itemSize !== 0) throw bad("attribute length");
    const count = arr.length / a.itemSize;
    if (vertices >= 0 && count !== vertices) throw bad("attribute counts differ");
    vertices = count;
  }
  if (!seen.has("position")) throw bad("no position");

  let drawn = vertices;
  if (m.index !== null) {
    if (!isTight(m.index, INDEX_TAGS)) throw bad("index");
    const idx = m.index as Uint16Array | Uint32Array;
    if (idx.length % 3 !== 0) throw bad("index length");
    drawn = idx.length;
  }

  const { materials, multi, groups } = m;
  if (typeof multi !== "boolean") throw bad("multi");
  if (!Array.isArray(materials) || materials.length === 0 || materials.length > MAX_SLOTS_PER_MESH) throw bad("mesh materials");
  if (!multi && materials.length !== 1) throw bad("mesh materials");
  for (const i of materials) if (!isUint(i) || i >= materialCount) throw bad("material index");
  if (!Array.isArray(groups) || groups.length > MAX_GROUPS || (multi ? groups.length === 0 : groups.length !== 0)) throw bad("groups");
  for (const g of groups) {
    if (!isRecord(g) || !isUint(g.start) || !isUint(g.count) || !isUint(g.materialIndex)) throw bad("group");
    if (g.start + g.count > drawn || g.materialIndex >= materials.length) throw bad("group range");
  }

  let instances = 1;
  if (m.instances !== null) {
    if (!isTight(m.instances, INSTANCE_TAGS)) throw bad("instances");
    const arr = m.instances as Float32Array;
    if (arr.length === 0 || arr.length % 16 !== 0) throw bad("instances length");
    instances = arr.length / 16;
  }
  return Math.floor(drawn / 3) * instances;
}

function readMaterial(m: unknown, textureCount: number): void {
  if (!isRecord(m)) throw bad("material");
  if (m.kind !== "neutral" && m.kind !== "standard" && m.kind !== "basic") throw bad("material kind");
  if (!isNumbers(m.color, 3) || !isNumbers(m.emissive, 3) || !isNumbers(m.normalScale, 2)) throw bad("material colours");
  for (const key of ["emissiveIntensity", "roughness", "metalness", "opacity", "alphaTest", "aoMapIntensity"]) {
    const v = m[key];
    if (typeof v !== "number" || !Number.isFinite(v)) throw bad("material number");
  }
  if (m.side !== 0 && m.side !== 1 && m.side !== 2) throw bad("material side");
  for (const key of ["transparent", "vertexColors", "flatShading", "depthWrite"]) {
    if (typeof m[key] !== "boolean") throw bad("material flag");
  }
  if (!isRecord(m.maps)) throw bad("material maps");
  for (const [slot, index] of Object.entries(m.maps)) {
    if (!(MAP_SLOTS as readonly string[]).includes(slot)) throw bad("material slot");
    if (!isUint(index) || index >= textureCount) throw bad("material texture");
  }
}

function readError(raw: Record<string, unknown>): ModelError {
  const code = raw.code as ModelErrorCode;
  if (!REPLY_ERROR_CODES.has(code)) return bad("unknown error code");
  const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  return new ModelError(code, {
    detail: typeof raw.detail === "string" ? cleanDetail(raw.detail) : undefined,
    triangles: num(raw.triangles),
    limit: num(raw.limit),
    bytes: num(raw.bytes),
    byteLimit: num(raw.byteLimit),
  });
}

/** A `ModelError` as the plain error reply the Worker posts. */
export function errorReply(e: ModelError): WireError {
  return { kind: "error", code: e.code, detail: e.detail, triangles: e.triangles, limit: e.limit, bytes: e.bytes, byteLimit: e.byteLimit };
}
