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

import { ModelError, type ModelErrorCode } from "./errors";
import type { ModelFormat } from "./formats";
import { modelByteCap, type ModelHost } from "./limits";
import {
  GLB_MAX_IMAGE_PIXELS,
  GLB_MAX_MATERIALS,
  GLB_MAX_SIDE,
  GLB_MAX_TOTAL_PIXELS,
  GLB_MAX_TOTAL_PIXELS_PHONE,
  glbMaxTextures,
  sniffImageMime,
  sniffImageSize,
} from "./preflight";

// -- Shapes ---------------------------------------------------------------------

export type WireArray = Float32Array | Uint8Array | Uint16Array | Uint32Array;

/** The only attributes that cross, each with one item size and element type
 *  (`color` may also be normalized Uint8/Uint16). */
export const WIRE_ATTRIBUTES = ["position", "normal", "uv", "color"] as const;
export type WireAttributeName = (typeof WIRE_ATTRIBUTES)[number];

export interface WireAttribute {
  name: WireAttributeName;
  array: WireArray;
  itemSize: number;
  normalized: boolean;
}

/** A mesh, and nothing else: no name, no groups, no `userData` (structured
 *  clone copies a repeated string once per mesh, so any text a file can put
 *  here would be multiplied by the draw-call count). */
export interface WireMesh {
  /** The world matrix, column-major (`Matrix4.elements`). */
  matrix: number[];
  attributes: WireAttribute[];
  index: Uint16Array | Uint32Array | null;
  /** Index into `WireModel.materials`. */
  material: number;
  /** An instanced mesh's per-instance matrices (16 floats each), else null. */
  instances: Float32Array | null;
}

/** The texture slots a material may use; everything else is dropped. */
export const MAP_SLOTS = ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "emissiveMap", "alphaMap"] as const;
export type MapSlot = (typeof MAP_SLOTS)[number];

export interface WireMaterial {
  /** `neutral`: the stage's recolourable grey (the other fields are ignored). */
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

/** An embedded image as the file carries it: encoded bytes, once each, to be
 *  decoded on the main thread (the pages' CSP allows `<img>` from a blob URL,
 *  nothing else). Its type is read from the bytes, never from a field. */
export interface WireImage {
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

export const WIRE_MAX_MESHES = 10_000;
export const WIRE_MAX_MATERIALS = GLB_MAX_MATERIALS;
/** Texture objects (an image with one sampler and mapping each): a transform
 *  makes one per use, so more than there are images; the pixel budget bounds
 *  what they cost. */
export const WIRE_MAX_TEXTURES = 16_384;
const MAX_ATTRIBUTES = WIRE_ATTRIBUTES.length;
const MAX_DETAIL = 2000;
/** Bounds for numbers a file can steer: far past any real model, still finite. */
const MAX_MATRIX = 1e12;
const MAX_TRANSFORM = 1e6;

const ATTRIBUTE_SIZES: Record<string, readonly number[]> = { position: [3], normal: [3], uv: [2], color: [3, 4] };

const COLOR_SPACES = new Set(["", "srgb", "srgb-linear"]);
const WRAPS = new Set([1000, 1001, 1002]);
const MAG_FILTERS = new Set([1003, 1006]);
const MIN_FILTERS = new Set([1003, 1004, 1005, 1006, 1007, 1008]);
const REPLY_ERROR_CODES = new Set<ModelErrorCode>(["too_large", "parse_failed", "compressed_glb", "empty"]);
const FORMATS = new Set<string>(["stl", "obj", "ply", "glb", "3mf"]);
const MATERIAL_KINDS = new Set<string>(["neutral", "standard", "basic"]);

// -- The check ------------------------------------------------------------------

const bad = (what: string): ModelError => new ModelError("parse_failed", { detail: `the parser sent a malformed reply: ${what}` });

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !ArrayBuffer.isView(v);
/** The realm-independent type tag (`instanceof` fails across realms). */
const tagOf = (v: unknown): string => Object.prototype.toString.call(v).slice(8, -1);
const isUint = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isFinite_ = (v: unknown, max = Infinity): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= max;
const isNumbers = (v: unknown, n: number, max = Infinity): v is number[] =>
  Array.isArray(v) && v.length === n && v.every((x) => isFinite_(x, max));
const inRange = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && v >= lo && v <= hi;

const T_F32 = new Set(["Float32Array"]);
const T_COLOR = new Set(["Float32Array", "Uint8Array", "Uint16Array"]);
const T_INDEX = new Set(["Uint16Array", "Uint32Array"]);
const T_BYTES = new Set(["Uint8Array"]);

/** A typed array of one of `tags` that owns exactly its buffer: an undetached,
 *  non-shared `ArrayBuffer` the view fills. Nothing else is retained or shared
 *  with another message part. */
function isTight(v: unknown, tags: ReadonlySet<string>): v is WireArray {
  if (!ArrayBuffer.isView(v) || !tags.has(tagOf(v))) return false;
  const view = v as ArrayBufferView;
  return view.byteOffset === 0 && tagOf(view.buffer) === "ArrayBuffer" && view.byteLength > 0 && view.buffer.byteLength === view.byteLength;
}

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

  const maxTextures = glbMaxTextures(ctx.host);
  const { meshes, materials, textures, images } = raw;
  if (!Array.isArray(meshes) || meshes.length > WIRE_MAX_MESHES) throw bad("meshes");
  if (!Array.isArray(materials) || materials.length > WIRE_MAX_MATERIALS) throw bad("materials");
  if (!Array.isArray(textures) || textures.length > WIRE_MAX_TEXTURES) throw bad("textures");
  if (!Array.isArray(images) || images.length > maxTextures) throw bad("images");

  // Distinct buffers, counted once each against a bound from the host's caps.
  const buffers = new Set<unknown>();
  let heldBytes = 0;
  const hold = (view: ArrayBufferView): void => {
    if (buffers.has(view.buffer)) return;
    buffers.add(view.buffer);
    heldBytes += view.byteLength;
  };
  const maxBytes = ctx.maxTriangles * 3 * 64 + modelByteCap("glb", ctx.host) + 16 * 1024 * 1024;

  // Images: each one's header and size, re-read from its own bytes, and the
  // budget they add up to. The type comes from the magic bytes only. Their
  // bytes are summed per image, never deduped by buffer: each one becomes its
  // own Blob and `<img>` decode, however many share a buffer in this message.
  const budget = pixelBudget(ctx.host);
  const imageBudget = modelByteCap("glb", ctx.host);
  const imagePixels: number[] = [];
  let imageTotal = 0;
  let imageBytes = 0;
  for (const img of images) {
    if (!isRecord(img) || !isTight(img.bytes, T_BYTES)) throw bad("image");
    const bytes = img.bytes as Uint8Array;
    if (!sniffImageMime(bytes)) throw bad("image type");
    const size = sniffImageSize(bytes);
    if (!size || size.width < 1 || size.height < 1) throw bad("image header");
    const pixels = size.width * size.height;
    if (size.width > GLB_MAX_SIDE || size.height > GLB_MAX_SIDE || pixels > GLB_MAX_IMAGE_PIXELS) throw bad("image size");
    // An encoded image is not larger than its raw pixels plus a header's worth.
    if (bytes.byteLength > 4 * pixels + 1024 * 1024) throw bad("image bytes");
    imageBytes += bytes.byteLength;
    if (imageBytes > imageBudget) throw bad("image bytes add up to more than the file may hold");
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
    if (!isNumbers(t.offset, 2, MAX_TRANSFORM) || !isNumbers(t.repeat, 2, MAX_TRANSFORM) || !isNumbers(t.center, 2, MAX_TRANSFORM)) {
      throw bad("texture transform");
    }
    if (!isFinite_(t.rotation, MAX_TRANSFORM)) throw bad("texture rotation");
    if (!isNumbers(t.matrix, 9, MAX_TRANSFORM) || typeof t.matrixAutoUpdate !== "boolean") throw bad("texture matrix");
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
    triangles += readMesh(m, materials.length, ctx.maxTriangles, hold);
    if (triangles > ctx.maxTriangles) throw new ModelError("too_large", { triangles, limit: ctx.maxTriangles });
    if (heldBytes > maxBytes) throw bad("more data than the caps allow");
  }
  if (triangles === 0) throw new ModelError("empty");
  return raw as unknown as WireModel;
}

/** Triangles of the mesh counted with its instances; throws when malformed. */
function readMesh(m: unknown, materialCount: number, maxTriangles: number, hold: (v: ArrayBufferView) => void): number {
  if (!isRecord(m)) throw bad("mesh");
  if (!isNumbers(m.matrix, 16, MAX_MATRIX)) throw bad("mesh matrix");
  if (!isUint(m.material) || m.material >= materialCount) throw bad("material index");
  const { attributes } = m;
  if (!Array.isArray(attributes) || attributes.length === 0 || attributes.length > MAX_ATTRIBUTES) throw bad("attributes");
  const seen = new Set<string>();
  let vertices = -1;
  for (const a of attributes) {
    if (!isRecord(a) || typeof a.name !== "string") throw bad("attribute");
    const sizes = ATTRIBUTE_SIZES[a.name];
    // `ATTRIBUTE_SIZES` has no inherited names we would accept: `__proto__` etc.
    if (!sizes || !Object.prototype.hasOwnProperty.call(ATTRIBUTE_SIZES, a.name) || seen.has(a.name)) throw bad("attribute name");
    seen.add(a.name);
    if (!isUint(a.itemSize) || !sizes.includes(a.itemSize)) throw bad("attribute item size");
    if (typeof a.normalized !== "boolean") throw bad("attribute normalized");
    if (!isTight(a.array, a.name === "color" ? T_COLOR : T_F32)) throw bad("attribute array");
    const arr = a.array as WireArray;
    // Integer colours are the normalized ones; floats never are.
    if ((tagOf(arr) === "Float32Array") === a.normalized) throw bad("attribute normalization");
    if (arr.length % a.itemSize !== 0) throw bad("attribute length");
    const count = arr.length / a.itemSize;
    if (vertices >= 0 && count !== vertices) throw bad("attribute counts differ");
    vertices = count;
    hold(arr);
  }
  if (!seen.has("position")) throw bad("no position");
  if (vertices > 3 * maxTriangles && !(maxTriangles === 0 && vertices <= 3)) throw bad("too many vertices");

  let drawn = vertices;
  if (m.index !== null) {
    if (!isTight(m.index, T_INDEX)) throw bad("index");
    const idx = m.index as Uint16Array | Uint32Array;
    if (idx.length % 3 !== 0) throw bad("index length");
    drawn = idx.length;
    hold(idx);
  }

  let instances = 1;
  if (m.instances !== null) {
    if (!isTight(m.instances, T_F32)) throw bad("instances");
    const arr = m.instances as Float32Array;
    if (arr.length % 16 !== 0) throw bad("instances length");
    instances = arr.length / 16;
    hold(arr);
  }
  return Math.floor(drawn / 3) * instances;
}

function readMaterial(m: unknown, textureCount: number): void {
  if (!isRecord(m)) throw bad("material");
  if (typeof m.kind !== "string" || !MATERIAL_KINDS.has(m.kind)) throw bad("material kind");
  for (const key of ["color", "emissive"]) {
    const c = m[key];
    if (!isNumbers(c, 3) || !c.every((v) => inRange(v, 0, 1))) throw bad("material colour");
  }
  if (!isNumbers(m.normalScale, 2, 100)) throw bad("material normal scale");
  for (const key of ["roughness", "metalness", "opacity", "alphaTest"]) {
    if (!inRange(m[key], 0, 1)) throw bad("material number");
  }
  if (!inRange(m.emissiveIntensity, 0, 1000) || !inRange(m.aoMapIntensity, 0, 100)) throw bad("material number");
  if (m.side !== 0 && m.side !== 1 && m.side !== 2) throw bad("material side");
  for (const key of ["transparent", "vertexColors", "flatShading", "depthWrite"]) {
    if (typeof m[key] !== "boolean") throw bad("material flag");
  }
  if (!isRecord(m.maps)) throw bad("material maps");
  // Own keys only, each one named in the whitelist: a clone can carry an own
  // `__proto__`, which this refuses and the rebuild never reads.
  for (const slot of Object.keys(m.maps)) {
    if (!(MAP_SLOTS as readonly string[]).includes(slot)) throw bad("material slot");
    const index = (m.maps as Record<string, unknown>)[slot];
    if (!isUint(index) || index >= textureCount) throw bad("material texture");
  }
}

function readError(raw: Record<string, unknown>): ModelError {
  const code = raw.code as ModelErrorCode;
  if (typeof code !== "string" || !REPLY_ERROR_CODES.has(code)) return bad("unknown error code");
  const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  return new ModelError(code, {
    detail: typeof raw.detail === "string" ? raw.detail.slice(0, MAX_DETAIL) : undefined,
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
