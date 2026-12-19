// Checks on a model file's headers, run BEFORE a loader allocates anything.
// A model file is attacker-controlled input: a few header bytes can declare
// billions of triangles, a PLY element nobody reads can spin the loader for
// minutes, and a GLB can name a 60000-pixel image or a zero-filled accessor.
// Everything here reads a header (or a GLB's JSON chunk) and either returns or
// throws a `ModelError`; nothing allocates in proportion to a declared number.

import { ModelError } from "./errors";

const fail = (detail: string): ModelError => new ModelError("parse_failed", { detail });
const tooLarge = (triangles: number, limit: number): ModelError => new ModelError("too_large", { triangles, limit });

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asRecord = (v: unknown): Record<string, unknown> => (isObj(v) ? v : {});
/** A non-negative integer, or undefined. */
const uint = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined;

// -- STL ----------------------------------------------------------------------

/** Binary STL: 80-byte header, a uint32 triangle count, 50 bytes a triangle.
 *  A file that starts `solid` and does not fit that arithmetic is ASCII (the
 *  loader's own rule); one that starts otherwise and does not fit is corrupt. */
export function checkStl(bytes: ArrayBuffer, maxTriangles: number): void {
  if (bytes.byteLength < 84) throw fail("STL is shorter than its header");
  const declared = new DataView(bytes).getUint32(80, true);
  if (84 + declared * 50 === bytes.byteLength) {
    if (declared > maxTriangles) throw tooLarge(declared, maxTriangles);
    return;
  }
  const head = String.fromCharCode(...new Uint8Array(bytes, 0, 5)).toLowerCase();
  if (head !== "solid") throw fail("STL triangle count does not match its size");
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

/** The whole PLY header, validated; what a loader would otherwise take on
 *  trust. Throws `parse_failed` / `too_large`. */
export function checkPly(bytes: ArrayBuffer, maxTriangles: number): void {
  const headBytes = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, PLY_HEADER_MAX));
  let text = "";
  for (let i = 0; i < headBytes.length; i++) text += String.fromCharCode(headBytes[i]);
  if (!text.startsWith("ply")) throw fail("not a PLY file");
  const endMatch = /(^|\n)end_header\r?\n/.exec(text);
  if (!endMatch) throw fail("PLY header is not terminated");
  const bodyStart = endMatch.index + endMatch[0].length;
  const lines = text.slice(0, endMatch.index + endMatch[1].length).split(/\r?\n/);
  if (lines[0].trim() !== "ply") throw fail("not a PLY file");

  let format: string | null = null;
  let vertices = 0;
  let faces = 0;
  let minBody = 0;
  let current: { count: number; props: number; bytes: number } | null = null;
  let elements = 0;
  let properties = 0;
  const closeElement = (): void => {
    if (!current) return;
    if (current.props === 0) throw fail("PLY element without properties");
    minBody += current.count * (format === "ascii" ? current.props : current.bytes);
  };
  for (const raw of lines.slice(1)) {
    const line = raw.trim();
    if (line === "") continue;
    const w = line.split(/\s+/);
    switch (w[0]) {
      case "comment":
      case "obj_info":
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
        current = { count, props: 0, bytes: 0 };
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
  // Every element needs at least these body bytes; a count that outruns the
  // file is a lie told to make the loader allocate (or loop).
  if (minBody > bytes.byteLength - bodyStart) throw fail("PLY element counts exceed the file size");
  if (faces > maxTriangles) throw tooLarge(faces, maxTriangles);
  if (vertices > maxTriangles * 3) throw tooLarge(Math.floor(vertices / 3), maxTriangles);
}

// -- GLB ----------------------------------------------------------------------

export interface GlbParts {
  bytes: ArrayBuffer;
  json: Record<string, unknown>;
  /** The BIN chunk's place in the file, or null without one. */
  bin: { offset: number; length: number } | null;
}

/** The GLB container: its JSON chunk parsed and its BIN chunk located. */
export function readGlb(bytes: ArrayBuffer): GlbParts {
  const view = new DataView(bytes);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 /* "glTF" */) throw fail("not a GLB file");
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
  if (next + 8 <= bytes.byteLength) {
    const length = view.getUint32(next, true);
    if (view.getUint32(next + 4, true) === 0x004e4942 /* "BIN\0" */) {
      if (next + 8 + length > bytes.byteLength) throw fail("GLB BIN chunk is cut short");
      bin = { offset: next + 8, length };
    }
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
export const GLB_MAX_DRAW_CALLS = 10_000;
export const GLB_MAX_NODE_DEPTH = 256;
const GLB_MAX_NODE_VISITS = 100_000;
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

const IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);

interface View { offset: number; length: number; stride?: number }

/** Everything about a GLB that decides what the loader allocates, checked from
 *  the JSON and the container alone: bufferViews inside the BIN chunk, accessors
 *  inside their views, images small enough and in a format we can read, and the
 *  triangles and draw calls the scene adds up to once nodes instance meshes. */
export function checkGlbBounds(parts: GlbParts, maxTriangles: number): void {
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
  const view = (i: unknown): View => {
    const idx = uint(i);
    const found = idx === undefined ? null : views[idx];
    if (!found) throw fail("GLB bufferView is missing or outside the BIN chunk");
    return found;
  };

  // Accessors.
  const accessors = asArray(json.accessors).map(asRecord);
  const maxElements = maxTriangles * 3;
  for (const a of accessors) {
    const count = uint(a.count);
    const comp = COMPONENT_BYTES[a.componentType as number];
    const items = TYPE_ITEMS[a.type as string];
    if (count === undefined || comp === undefined || items === undefined) throw fail("GLB accessor is malformed");
    if (count > maxElements) throw tooLarge(Math.floor(count / 3), maxTriangles);
    const elem = items * comp;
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
  let totalPixels = 0;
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
    totalPixels += pixels;
    if (totalPixels > GLB_MAX_TOTAL_PIXELS) throw fail("GLB images are too large together");
  }

  // Scene: triangles and draw calls with every node instance counted.
  const nodes = asArray(json.nodes).map(asRecord);
  const meshes = asArray(json.meshes).map(asRecord);
  if (nodes.length > GLB_MAX_DRAW_CALLS || meshes.length > GLB_MAX_DRAW_CALLS) throw fail("GLB has too many parts");
  const meshInfo = meshes.map((m) => {
    let triangles = 0;
    const prims = asArray(m.primitives);
    for (const prim of prims) {
      const p = asRecord(prim);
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
