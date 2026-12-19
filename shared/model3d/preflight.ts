// Checks on the headers of a model file, run BEFORE a loader allocates
// anything. A model file is attacker-controlled input: a few header bytes can
// declare billions of triangles, and the stock loaders size their arrays from
// those numbers. Everything here reads at most a header (or a GLB's JSON chunk)
// and either returns or throws a `ModelError`.

import { ModelError } from "./errors";

/** The GLB's JSON chunk, parsed. Throws `parse_failed` on a bad container. */
export function readGlbJson(bytes: ArrayBuffer): Record<string, unknown> {
  const view = new DataView(bytes);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 /* "glTF" */) {
    throw new ModelError("parse_failed", { detail: "not a GLB file" });
  }
  const chunkLength = view.getUint32(12, true);
  const chunkType = view.getUint32(16, true);
  if (chunkType !== 0x4e4f534a /* "JSON" */ || 20 + chunkLength > bytes.byteLength) {
    throw new ModelError("parse_failed", { detail: "GLB has no JSON chunk" });
  }
  try {
    const json: unknown = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, chunkLength)));
    if (json && typeof json === "object" && !Array.isArray(json)) return json as Record<string, unknown>;
  } catch (e) {
    throw new ModelError("parse_failed", { detail: e instanceof Error ? e.message : String(e) });
  }
  throw new ModelError("parse_failed", { detail: "GLB JSON is not an object" });
}

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};

/** The extensions a GLB's JSON declares, used or required. */
export function glbExtensionNames(json: Record<string, unknown>): string[] {
  const names = (v: unknown) => asArray(v).filter((x): x is string => typeof x === "string");
  return [...new Set([...names(json.extensionsUsed), ...names(json.extensionsRequired)])];
}

function tooLarge(triangles: number, limit: number): ModelError {
  return new ModelError("too_large", { triangles, limit });
}

/** A GLB may carry everything itself (BIN chunk, bufferViews); a `uri` on a
 *  buffer or an image points at a file, a URL or a data: blob. We fetch none
 *  of them, so such a file is refused outright. */
export function checkGlbSelfContained(json: Record<string, unknown>): void {
  for (const kind of ["buffers", "images"] as const) {
    for (const item of asArray(json[kind])) {
      if (typeof asRecord(item).uri === "string") {
        throw new ModelError("parse_failed", { detail: `GLB ${kind} reference an external uri` });
      }
    }
  }
}

/** Accessor counts bound what the loader allocates (an accessor without a
 *  bufferView is allocated as zeros, however few bytes the file has), so check
 *  each, and the triangles the mesh primitives add up to. */
export function checkGlbCounts(json: Record<string, unknown>, maxTriangles: number): void {
  const accessors = asArray(json.accessors).map(asRecord);
  const maxElements = maxTriangles * 3;
  for (const a of accessors) {
    const count = a.count;
    if (typeof count !== "number" || !Number.isFinite(count) || count < 0) {
      throw new ModelError("parse_failed", { detail: "GLB accessor without a valid count" });
    }
    if (count > maxElements) throw tooLarge(Math.floor(count / 3), maxTriangles);
  }
  let triangles = 0;
  for (const mesh of asArray(json.meshes)) {
    for (const prim of asArray(asRecord(mesh).primitives)) {
      const p = asRecord(prim);
      const mode = typeof p.mode === "number" ? p.mode : 4;
      if (mode !== 4 && mode !== 5 && mode !== 6) continue; // not a triangle mode
      const idx = typeof p.indices === "number" ? accessors[p.indices] : undefined;
      const pos = typeof asRecord(p.attributes).POSITION === "number" ? accessors[asRecord(p.attributes).POSITION as number] : undefined;
      const n = (idx ?? pos)?.count;
      if (typeof n === "number") triangles += mode === 4 ? Math.floor(n / 3) : Math.max(0, n - 2);
    }
  }
  if (triangles > maxTriangles) throw tooLarge(triangles, maxTriangles);
}

/** Binary STL: 80-byte header, a uint32 triangle count, 50 bytes a triangle.
 *  A file that starts `solid` and does not fit that arithmetic is ASCII (the
 *  loader's own rule); one that starts otherwise and does not fit is corrupt. */
export function checkStl(bytes: ArrayBuffer, maxTriangles: number): void {
  if (bytes.byteLength < 84) throw new ModelError("parse_failed", { detail: "STL is shorter than its header" });
  const declared = new DataView(bytes).getUint32(80, true);
  const fits = 84 + declared * 50 === bytes.byteLength;
  if (fits) {
    if (declared > maxTriangles) throw tooLarge(declared, maxTriangles);
    return;
  }
  const head = String.fromCharCode(...new Uint8Array(bytes, 0, 5)).toLowerCase();
  if (head !== "solid") {
    throw new ModelError("parse_failed", { detail: "STL triangle count does not match its size" });
  }
}

/** PLY: element counts from the header (ASCII or binary). */
export function checkPly(bytes: ArrayBuffer, maxTriangles: number): void {
  const headBytes = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 65536));
  let text = "";
  for (let i = 0; i < headBytes.length; i++) text += String.fromCharCode(headBytes[i]);
  if (!text.startsWith("ply")) throw new ModelError("parse_failed", { detail: "not a PLY file" });
  const end = text.indexOf("end_header");
  if (end < 0) throw new ModelError("parse_failed", { detail: "PLY header is not terminated" });
  let vertices = 0;
  let faces = 0;
  for (const line of text.slice(0, end).split(/\r?\n/)) {
    const m = /^element\s+(\w+)\s+(\d+)\s*$/.exec(line.trim());
    if (!m) continue;
    const n = Number(m[2]);
    if (m[1] === "vertex") vertices = n;
    else if (m[1] === "face") faces = n;
  }
  // Every element takes at least one byte of body: a count beyond the file's
  // size is a lie told to make the loader allocate.
  if (vertices > bytes.byteLength || faces > bytes.byteLength) {
    throw new ModelError("parse_failed", { detail: "PLY element count exceeds the file size" });
  }
  if (faces > maxTriangles) throw tooLarge(faces, maxTriangles);
  if (vertices > maxTriangles * 3) throw tooLarge(Math.floor(vertices / 3), maxTriangles);
}
