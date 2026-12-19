// Checks on a model file's headers, run BEFORE a loader allocates anything.
// A model file is attacker-controlled input: a few header bytes can declare
// billions of triangles, a PLY element nobody reads can spin the loader for
// minutes, and a GLB can name a 60000-pixel image or a zero-filled accessor.
// Everything here reads a header (or a GLB's JSON chunk) and either returns or
// throws a `ModelError`; nothing allocates in proportion to a declared number.

import { ModelError } from "./errors";
import type { ModelHost } from "./limits";

const fail = (detail: string): ModelError => new ModelError("parse_failed", { detail });
const tooLarge = (triangles: number, limit: number): ModelError => new ModelError("too_large", { triangles, limit });

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asRecord = (v: unknown): Record<string, unknown> => (isObj(v) ? v : {});
/** A non-negative integer, or undefined. */
const uint = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined;

// -- STL ----------------------------------------------------------------------

/** STLLoader's own rule for binary versus ASCII, byte for byte: the exact size
 *  arithmetic makes it binary; otherwise "solid" within the first five bytes
 *  (case-sensitive, after a possible byte order mark) makes it ASCII. Every
 *  check here must use the loader's rule: any other lets a file read as one
 *  kind by the preflight and as the other by the loader. */
export function isBinaryStl(bytes: ArrayBuffer): boolean {
  if (bytes.byteLength < 84) return false;
  const declared = new DataView(bytes).getUint32(80, true);
  if (84 + declared * 50 === bytes.byteLength) return true;
  const b = new Uint8Array(bytes, 0, 10);
  const solid = [115, 111, 108, 105, 100];
  for (let off = 0; off < 5; off++) {
    if (solid.every((c, i) => b[off + i] === c)) return false;
  }
  return true;
}

/** Binary STL: 80-byte header, a uint32 triangle count, 50 bytes a triangle.
 *  An ASCII STL is read by the core's own linear tokenizer (`parseStl`), which
 *  counts triangles as it goes; there is nothing to check up front. */
export function checkStl(bytes: ArrayBuffer, maxTriangles: number): void {
  if (bytes.byteLength < 84) throw fail("STL is shorter than its header");
  if (!isBinaryStl(bytes)) return;
  const declared = new DataView(bytes).getUint32(80, true);
  if (84 + declared * 50 !== bytes.byteLength) throw fail("STL triangle count does not match its size");
  if (declared > maxTriangles) throw tooLarge(declared, maxTriangles);
}

// -- PLY ----------------------------------------------------------------------

const PLY_SIZES: Record<string, number> = {
  char: 1, int8: 1, uchar: 1, uint8: 1,
  short: 2, int16: 2, ushort: 2, uint16: 2,
  int: 4, int32: 4, uint: 4, uint32: 4,
  float: 4, float32: 4,
  double: 8, float64: 8,
};
const PLY_INT_TYPES = new Set([
  "char", "int8", "uchar", "uint8", "short", "int16", "ushort", "uint16", "int", "int32", "uint", "uint32",
]);
const PLY_FORMATS = new Set(["ascii", "binary_little_endian", "binary_big_endian"]);
const PLY_HEADER_MAX = 65536;
const PLY_MAX_ELEMENTS = 16;
const PLY_MAX_PROPERTIES = 256;

export interface PlyHeader {
  format: string;
  vertices: number;
  faces: number;
  /** Elements other than vertex and face: the loader walks each of them. */
  otherCount: number;
  /** Where the body starts, and the least bytes the declared elements need. */
  bodyStart: number;
  minBody: number;
}

/** The whole PLY header, split and read the way PLYLoader does (a line ends at
 *  CR, LF or CRLF; the header ends at the first line that is exactly
 *  `end_header`), validated. Throws `parse_failed`. */
export function parsePlyHeader(bytes: ArrayBuffer): PlyHeader {
  const head = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, PLY_HEADER_MAX));
  const lines: string[] = [];
  let line = "";
  let bodyStart = -1;
  for (let i = 0; i < head.length; i++) {
    const c = head[i];
    if (c !== 10 && c !== 13) {
      line += String.fromCharCode(c);
      continue;
    }
    if (line === "end_header") {
      bodyStart = c === 13 && head[i + 1] === 10 ? i + 2 : i + 1;
      break;
    }
    if (line !== "") lines.push(line);
    line = "";
  }
  if (bodyStart < 0) throw fail("PLY header is not terminated");
  if (lines.length === 0 || lines[0].trim() !== "ply") throw fail("not a PLY file");

  let format: string | null = null;
  let vertices = 0;
  let faces = 0;
  let otherCount = 0;
  let minBody = 0;
  let current: { name: string; count: number; props: number; bytes: number } | null = null;
  let elements = 0;
  let properties = 0;
  const closeElement = (): void => {
    if (!current) return;
    if (current.props === 0) throw fail("PLY element without properties");
    minBody += current.count * (format === "ascii" ? current.props : current.bytes);
    if (current.name !== "vertex" && current.name !== "face") otherCount += current.count;
  };
  for (const raw of lines.slice(1)) {
    const text = raw.trim();
    if (text === "") continue;
    const w = text.split(/\s+/);
    switch (w[0]) {
      case "comment":
      case "obj_info":
        // The loader looks for the header's end in raw text too.
        if (text.includes("end_header")) throw fail("PLY comment names the end of the header");
        break;
      case "format":
        if (format !== null || elements > 0) throw fail("PLY format line misplaced");
        if (w.length !== 3 || !PLY_FORMATS.has(w[1]) || w[2] !== "1.0") throw fail("PLY format is not supported");
        format = w[1];
        break;
      case "element": {
        if (format === null) throw fail("PLY element before its format");
        closeElement();
        if (w.length !== 3 || !/^\w+$/.test(w[1]) || !/^\d{1,15}$/.test(w[2])) throw fail("PLY element line is malformed");
        if (++elements > PLY_MAX_ELEMENTS) throw fail("PLY has too many elements");
        const count = Number(w[2]);
        current = { name: w[1], count, props: 0, bytes: 0 };
        if (w[1] === "vertex") vertices = count;
        else if (w[1] === "face") faces = count;
        break;
      }
      case "property": {
        if (!current) throw fail("PLY property outside an element");
        if (++properties > PLY_MAX_PROPERTIES) throw fail("PLY has too many properties");
        if (w[1] === "list") {
          if (w.length !== 5 || !PLY_INT_TYPES.has(w[2]) || PLY_SIZES[w[3]] === undefined) {
            throw fail("PLY list property has a bad type");
          }
          current.bytes += PLY_SIZES[w[2]]; // an empty list still has its count
        } else {
          if (w.length !== 3 || PLY_SIZES[w[1]] === undefined) throw fail("PLY property has a bad type");
          current.bytes += PLY_SIZES[w[1]];
        }
        current.props += 1;
        break;
      }
      default:
        throw fail("PLY header has an unknown line");
    }
  }
  closeElement();
  if (format === null) throw fail("PLY has no format line");
  return { format, vertices, faces, otherCount, bodyStart, minBody };
}

/** What a loader would otherwise take on trust. Throws `parse_failed` /
 *  `too_large`. */
export function checkPly(bytes: ArrayBuffer, maxTriangles: number): void {
  const h = parsePlyHeader(bytes);
  // Every element needs at least these body bytes; a count that outruns the
  // file is a lie told to make the loader allocate (or loop).
  if (h.minBody > bytes.byteLength - h.bodyStart) throw fail("PLY element counts exceed the file size");
  if (h.faces > maxTriangles) throw tooLarge(h.faces, maxTriangles);
  if (h.vertices > maxTriangles * 3) throw tooLarge(Math.floor(h.vertices / 3), maxTriangles);
  // The loader walks every other element too (edges, ranges, junk).
  if (h.otherCount > maxTriangles * 3) throw fail("PLY has too many entries in its other elements");
}

// -- OBJ ----------------------------------------------------------------------

/** Objects and groups, and materials: each starts a mesh the loader builds. */
const OBJ_MAX_OBJECTS = 10_000;

/** A linear count of what OBJLoader will build, over the text it will be given
 *  (CRLF and `\` continuations already folded): faces fan into `n - 2`
 *  triangles, so one line can carry a million; every `o`/`g`/`usemtl` starts a
 *  mesh. Throws `too_large` / `parse_failed`. */
export function checkObj(text: string, maxTriangles: number): void {
  let triangles = 0;
  let vertices = 0;
  let uvs = 0;
  let normals = 0;
  let objects = 0;
  let materials = 0;
  const maxVertices = maxTriangles * 3;
  let pos = 0;
  const n = text.length;
  while (pos < n) {
    let end = text.indexOf("\n", pos);
    if (end < 0) end = n;
    // Leading whitespace, as `trimStart` takes it.
    let i = pos;
    while (i < end && text.charCodeAt(i) <= 32) i++;
    const first = i < end ? text.charCodeAt(i) : 0;
    if (first === 102 /* f */) {
      // The loader treats any line starting with `f` as a face.
      let tokens = 0;
      let j = i + 1;
      while (j < end) {
        while (j < end && text.charCodeAt(j) <= 32) j++;
        if (j >= end) break;
        tokens++;
        while (j < end && text.charCodeAt(j) > 32) j++;
      }
      if (tokens > 2) triangles += tokens - 2;
      if (triangles > maxTriangles) throw tooLarge(triangles, maxTriangles);
    } else if (first === 118 /* v */) {
      const second = i + 1 < end ? text.charCodeAt(i + 1) : 0;
      if (second === 110 /* n */) normals++;
      else if (second === 116 /* t */) uvs++;
      else vertices++;
      if (vertices > maxVertices || uvs > maxVertices || normals > maxVertices) {
        throw tooLarge(Math.floor(Math.max(vertices, uvs, normals) / 3), maxTriangles);
      }
    } else if (first === 111 /* o */ || first === 103 /* g */) {
      if (++objects > OBJ_MAX_OBJECTS) throw fail("OBJ has too many objects");
    } else if (first === 117 /* u */ && text.startsWith("usemtl ", i)) {
      if (++materials > OBJ_MAX_OBJECTS) throw fail("OBJ has too many materials");
    }
    pos = end + 1;
  }
}

// -- GLB ----------------------------------------------------------------------

export interface GlbParts {
  bytes: ArrayBuffer;
  json: Record<string, unknown>;
  /** The BIN chunk's place in the file, or null without one. */
  bin: { offset: number; length: number } | null;
}

/** The GLB container, strictly: version 2, the header length equal to the
 *  file's, a JSON chunk first, then at most one BIN chunk, then nothing.
 *  GLTFLoader reads the LAST chunk of each kind it meets while this reads the
 *  first, so any other layout would let a second JSON chunk hide from every
 *  check here. */
export function readGlb(bytes: ArrayBuffer): GlbParts {
  const view = new DataView(bytes);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 /* "glTF" */) throw fail("not a GLB file");
  if (view.getUint32(4, true) !== 2) throw fail("GLB is not version 2");
  if (view.getUint32(8, true) !== bytes.byteLength) throw fail("GLB length does not match the file");
  const jsonLength = view.getUint32(12, true);
  if (view.getUint32(16, true) !== 0x4e4f534a /* "JSON" */ || 20 + jsonLength > bytes.byteLength) {
    throw fail("GLB has no JSON chunk");
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, jsonLength)));
  } catch (e) {
    throw fail(e instanceof Error ? e.message : String(e));
  }
  if (!isObj(json)) throw fail("GLB JSON is not an object");
  let bin: GlbParts["bin"] = null;
  const next = 20 + jsonLength;
  if (next !== bytes.byteLength) {
    if (next + 8 > bytes.byteLength) throw fail("GLB has stray bytes after its JSON chunk");
    const length = view.getUint32(next, true);
    if (view.getUint32(next + 4, true) !== 0x004e4942 /* "BIN\0" */) throw fail("GLB has a chunk that is not BIN");
    if (next + 8 + length !== bytes.byteLength) throw fail("GLB has bytes after its BIN chunk");
    bin = { offset: next + 8, length };
  }
  return { bytes, json, bin };
}

/** The extensions a GLB's JSON declares, used or required. */
export function glbExtensionNames(json: Record<string, unknown>): string[] {
  const names = (v: unknown) => asArray(v).filter((x): x is string => typeof x === "string");
  return [...new Set([...names(json.extensionsUsed), ...names(json.extensionsRequired)])];
}

/** A GLB carries everything itself (BIN chunk, bufferViews); a `uri` on a
 *  buffer or an image points at a file, a URL or a data: blob. We fetch none
 *  of them, so such a file is refused outright. */
export function checkGlbSelfContained(json: Record<string, unknown>): void {
  for (const kind of ["buffers", "images"] as const) {
    for (const item of asArray(json[kind])) {
      if (typeof asRecord(item).uri === "string") throw fail(`GLB ${kind} reference an external uri`);
    }
  }
}

const COMPONENT_BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_ITEMS: Record<string, number> = {
  SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16,
};

export const GLB_MAX_SIDE = 8192;
export const GLB_MAX_IMAGE_PIXELS = 16 * 1024 * 1024;
export const GLB_MAX_TOTAL_PIXELS = 64 * 1024 * 1024;
/** The phone's budget for decoded texture pixels (each GPU upload counts). */
export const GLB_MAX_TOTAL_PIXELS_PHONE = 16 * 1024 * 1024;
/** Attributes on one primitive (position, normal, tangent, uv sets, colour, skin). */
export const GLB_MAX_ATTRIBUTES = 8;
/** What morph targets may add up to, in vertex bytes over all primitives. */
const GLB_MAX_MORPH_BYTES = 128 * 1024 * 1024;
export const GLB_MAX_DRAW_CALLS = 10_000;
export const GLB_MAX_NODE_DEPTH = 256;
/** Distinct images a material uses (each is one decode), per host, and the
 *  materials a file may declare. The main thread checks the same numbers
 *  on the Worker's reply (`wire.ts`). */
export const GLB_MAX_TEXTURES = 256;
export const GLB_MAX_TEXTURES_PHONE = 64;
export const GLB_MAX_MATERIALS = 10_000;
export function glbMaxTextures(host: ModelHost): number {
  return host === "phone" ? GLB_MAX_TEXTURES_PHONE : GLB_MAX_TEXTURES;
}
/** Nodes the file declares, and node visits with every path counted. A node
 *  without a mesh costs next to nothing; the draw-call cap is what bounds work. */
const GLB_MAX_NODES = 200_000;
const GLB_MAX_NODE_VISITS = 400_000;
/** What an accessor with no bufferView may make the loader zero-fill. */
const GLB_MAX_ZERO_FILL = 32 * 1024 * 1024;

/** Width and height from an encoded image's own header, without decoding it.
 *  PNG, JPEG and WebP only; null for anything else (or a damaged header). */
export function sniffImageSize(b: Uint8Array): { width: number; height: number } | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  // PNG: signature, then the IHDR chunk with big-endian width and height.
  if (b.length >= 24 && dv.getUint32(0) === 0x89504e47 && dv.getUint32(4) === 0x0d0a1a0a && dv.getUint32(12) === 0x49484452) {
    return { width: dv.getUint32(16), height: dv.getUint32(20) };
  }
  // JPEG: walk the markers to the first start-of-frame.
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 4 <= b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1];
      if (marker === 0xff) { i += 1; continue; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = dv.getUint16(i + 2);
      const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (sof) {
        if (i + 9 > b.length) return null;
        return { height: dv.getUint16(i + 5), width: dv.getUint16(i + 7) };
      }
      if (len < 2) return null;
      i += 2 + len;
    }
    return null;
  }
  // WebP: RIFF container; lossy (VP8 ), lossless (VP8L) or extended (VP8X).
  if (b.length >= 30 && dv.getUint32(0) === 0x52494646 && dv.getUint32(8) === 0x57454250) {
    const kind = dv.getUint32(12);
    if (kind === 0x56503820 /* "VP8 " */) {
      if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
      return { width: dv.getUint16(26, true) & 0x3fff, height: dv.getUint16(28, true) & 0x3fff };
    }
    if (kind === 0x5650384c /* "VP8L" */) {
      if (b[20] !== 0x2f) return null;
      const bits = dv.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (kind === 0x56503858 /* "VP8X" */) {
      const w = b[24] | (b[25] << 8) | (b[26] << 16);
      const h = b[27] | (b[28] << 8) | (b[29] << 16);
      return { width: w + 1, height: h + 1 };
    }
  }
  return null;
}

/** The image type an encoded image's first bytes say it is (PNG, JPEG or
 *  WebP), or null. The main thread checks it against the mime a worker's reply
 *  names before it hands the bytes to an `<img>`. */
export function sniffImageMime(b: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    return "image/webp";
  }
  return null;
}

const IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);

interface View { offset: number; length: number; stride?: number }

/** Everything about a GLB that decides what the loader allocates, checked from
 *  the JSON and the container alone: bufferViews inside the BIN chunk, accessors
 *  inside their views, images small enough and in a format we can read, and the
 *  triangles and draw calls the scene adds up to once nodes instance meshes. */
export function checkGlbBounds(parts: GlbParts, maxTriangles: number, host: ModelHost = "desktop"): void {
  const { json, bin } = parts;
  const binLength = bin?.length ?? 0;

  // Buffers: only the BIN chunk (no uri, refused above), and never larger than it.
  const buffers = asArray(json.buffers).map(asRecord);
  if (buffers.length > 1) throw fail("GLB has more than one buffer");
  if (buffers[0] && (uint(buffers[0].byteLength) ?? Infinity) > binLength) throw fail("GLB buffer is larger than its BIN chunk");

  const views: Array<View | null> = asArray(json.bufferViews).map((raw) => {
    const v = asRecord(raw);
    const offset = uint(v.byteOffset ?? 0);
    const length = uint(v.byteLength);
    if (offset === undefined || length === undefined || (v.buffer ?? 0) !== 0) return null;
    if (offset + length > binLength) return null;
    const stride = uint(v.byteStride);
    return { offset, length, stride };
  });
  // Views may not overlap: N views over the same bytes would let N accessors
  // each claim the whole chunk.
  let viewTotal = 0;
  for (const raw of asArray(json.bufferViews)) viewTotal += uint(asRecord(raw).byteLength) ?? 0;
  if (viewTotal > binLength) throw fail("GLB bufferViews add up to more than the BIN chunk");
  const view = (i: unknown): View => {
    const idx = uint(i);
    const found = idx === undefined ? null : views[idx];
    if (!found) throw fail("GLB bufferView is missing or outside the BIN chunk");
    return found;
  };

  // Accessors.
  const accessors = asArray(json.accessors).map(asRecord);
  const maxElements = maxTriangles * 3;
  // All accessor data together may not exceed the BIN chunk plus what the
  // loader may zero-fill; each accessor is read once, however often it is used.
  let accessorBytes = 0;
  for (const a of accessors) {
    const count = uint(a.count);
    const comp = COMPONENT_BYTES[a.componentType as number];
    const items = TYPE_ITEMS[a.type as string];
    if (count === undefined || comp === undefined || items === undefined) throw fail("GLB accessor is malformed");
    if (count > maxElements) throw tooLarge(Math.floor(count / 3), maxTriangles);
    const elem = items * comp;
    accessorBytes += count * elem;
    if (accessorBytes > binLength + GLB_MAX_ZERO_FILL) throw fail("GLB accessors add up to more than the file holds");
    const sparse = isObj(a.sparse) ? a.sparse : null;
    if (a.bufferView === undefined) {
      // The loader zero-fills such an accessor: count x items x bytes of memory
      // from a few header bytes. Only a (bounded) sparse accessor may do it.
      if (!sparse || count * elem > GLB_MAX_ZERO_FILL) throw fail("GLB accessor without data");
    } else {
      const v = view(a.bufferView);
      const stride = v.stride !== undefined && v.stride >= elem ? v.stride : elem;
      const need = count > 0 ? (count - 1) * stride + elem : 0;
      if ((uint(a.byteOffset ?? 0) ?? Infinity) + need > v.length) throw fail("GLB accessor runs past its bufferView");
    }
    if (sparse) {
      const sc = uint(sparse.count);
      if (sc === undefined || sc > count) throw fail("GLB sparse accessor is malformed");
      view(asRecord(sparse.indices).bufferView);
      view(asRecord(sparse.values).bufferView);
    }
  }

  // Images: embedded, in a format we decode, and small once decoded.
  const budget = host === "phone" ? GLB_MAX_TOTAL_PIXELS_PHONE : GLB_MAX_TOTAL_PIXELS;
  let totalPixels = 0;
  const imagePixels: number[] = [];
  for (const raw of asArray(json.images)) {
    const img = asRecord(raw);
    const mime = img.mimeType;
    if (typeof mime !== "string" || !IMAGE_MIME.has(mime)) throw fail("GLB image has a format the viewer cannot read");
    if (!bin) throw fail("GLB image without a BIN chunk");
    const v = view(img.bufferView);
    const data = new Uint8Array(parts.bytes, bin.offset + v.offset, v.length);
    const size = sniffImageSize(data);
    if (!size || size.width < 1 || size.height < 1) throw fail("GLB image header is unreadable");
    const pixels = size.width * size.height;
    if (size.width > GLB_MAX_SIDE || size.height > GLB_MAX_SIDE || pixels > GLB_MAX_IMAGE_PIXELS) {
      throw fail("GLB image is too large");
    }
    imagePixels.push(pixels);
    totalPixels += pixels;
    if (totalPixels > budget) throw fail("GLB images are too large together");
  }
  // Every (image, sampler) pair a material uses is its own GPU upload.
  const textures = asArray(json.textures).map(asRecord);
  const used = new Set<string>();
  const usedImages = new Set<number>();
  let uploaded = 0;
  const countTexture = (index: unknown): void => {
    const t = textures[uint(index) ?? -1];
    if (!t) return;
    const ext = asRecord(t.extensions);
    const source = uint(t.source) ?? uint(asRecord(ext.EXT_texture_webp).source) ?? uint(asRecord(ext.KHR_texture_basisu).source);
    if (source === undefined || imagePixels[source] === undefined) return;
    const key = `${source}:${uint(t.sampler) ?? -1}`;
    if (used.has(key)) return;
    used.add(key);
    // The cap counts images (decodes and uploads), not the texture objects a
    // transform makes of one: those are cheap, the pixel budget below bounds them.
    usedImages.add(source);
    if (usedImages.size > glbMaxTextures(host)) throw fail("GLB has too many textures");
    uploaded += imagePixels[source];
    if (uploaded > budget) throw fail("GLB textures are too large together");
  };
  // Material JSON: any `...Texture` member with an `index`, extensions included.
  const walkMaterial = (value: unknown, depth: number): void => {
    if (depth > 6 || !isObj(value)) return;
    for (const [key, v] of Object.entries(value)) {
      if (isObj(v) && /texture$/i.test(key) && uint(v.index) !== undefined) countTexture(v.index);
      else if (isObj(v)) walkMaterial(v, depth + 1);
    }
  };
  if (asArray(json.materials).length > GLB_MAX_MATERIALS) throw fail("GLB has too many materials");
  for (const m of asArray(json.materials)) walkMaterial(m, 0);

  // Scene: triangles and draw calls with every node instance counted.
  const nodes = asArray(json.nodes).map(asRecord);
  const meshes = asArray(json.meshes).map(asRecord);
  if (nodes.length > GLB_MAX_NODES || meshes.length > GLB_MAX_DRAW_CALLS) throw fail("GLB has too many parts");
  let morphBytes = 0;
  const meshInfo = meshes.map((m) => {
    let triangles = 0;
    const prims = asArray(m.primitives);
    for (const prim of prims) {
      const p = asRecord(prim);
      if (Object.keys(asRecord(p.attributes)).length > GLB_MAX_ATTRIBUTES) throw fail("GLB primitive has too many attributes");
      // Morph targets are loaded per primitive, each as full vertex data.
      for (const target of asArray(p.targets)) {
        for (const idx of Object.values(asRecord(target))) {
          const a = typeof idx === "number" ? accessors[idx] : undefined;
          const count = uint(a?.count);
          const elem = a ? (TYPE_ITEMS[a.type as string] ?? 16) * (COMPONENT_BYTES[a.componentType as number] ?? 4) : 0;
          if (count !== undefined) morphBytes += count * elem;
        }
        if (morphBytes > GLB_MAX_MORPH_BYTES) throw fail("GLB morph targets are too large");
      }
      const mode = typeof p.mode === "number" ? p.mode : 4;
      if (mode !== 4 && mode !== 5 && mode !== 6) continue; // not a triangle mode
      const idxAcc = typeof p.indices === "number" ? accessors[p.indices] : undefined;
      const posIdx = asRecord(p.attributes).POSITION;
      const posAcc = typeof posIdx === "number" ? accessors[posIdx] : undefined;
      const n = uint((idxAcc ?? posAcc)?.count);
      if (n !== undefined) triangles += mode === 4 ? Math.floor(n / 3) : Math.max(0, n - 2);
    }
    return { triangles, prims: prims.length };
  });
  const roots = new Set<number>();
  for (const s of asArray(json.scenes)) for (const n of asArray(asRecord(s).nodes)) if (uint(n) !== undefined) roots.add(n as number);
  const stack: Array<{ node: number; depth: number }> = [...roots].map((node) => ({ node, depth: 1 }));
  let visits = 0;
  let drawCalls = 0;
  let triangles = 0;
  while (stack.length) {
    const { node, depth } = stack.pop()!;
    if (++visits > GLB_MAX_NODE_VISITS) throw fail("GLB scene is too large");
    if (depth > GLB_MAX_NODE_DEPTH) throw fail("GLB scene is nested too deeply");
    const n = nodes[node];
    if (!n) continue;
    if (typeof n.mesh === "number" && meshInfo[n.mesh]) {
      const info = meshInfo[n.mesh];
      const gpu = asRecord(asRecord(n.extensions).EXT_mesh_gpu_instancing);
      let instances = 1;
      if (isObj(gpu.attributes)) {
        for (const idx of Object.values(gpu.attributes)) {
          const c = typeof idx === "number" ? uint(accessors[idx]?.count) : undefined;
          if (c !== undefined) instances = Math.max(instances, c);
        }
      }
      drawCalls += info.prims; // one instanced draw per primitive
      triangles += info.triangles * instances;
      if (drawCalls > GLB_MAX_DRAW_CALLS) throw fail("GLB has too many parts");
      if (triangles > maxTriangles) throw tooLarge(triangles, maxTriangles);
    }
    for (const child of asArray(n.children)) {
      if (uint(child) !== undefined) stack.push({ node: child as number, depth: depth + 1 });
    }
  }
}
