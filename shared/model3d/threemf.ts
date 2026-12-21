// A 3MF file → plain triangle soup, for the Worker. A 3MF is a ZIP holding XML
// "model" parts; three's own 3MFLoader needs `DOMParser` (which a Worker does
// not have), builds a DOM node per vertex and unzips every entry at the size
// it declares. This reader does neither:
//
// - The ZIP's central directory is read here, with every offset checked
//   against the file. Only `.model` parts and the package's `_rels/.rels` are
//   inflated; their declared sizes are summed against the host's unpacked
//   budget before anything is inflated, and the inflate is streamed in small
//   chunks and stopped the moment a part produces more than it declared (a
//   deflate bomb behind a small declared size costs one chunk, not gigabytes).
// - Each part is scanned once, byte by byte: no string per tag or attribute,
//   no entity expansion, no DTD. Only the core elements the viewer draws are
//   read (vertices, triangles, components, build items, base material and
//   colour group colours); everything else is skipped.
// - Objects are expanded through components and build items with the
//   triangle count of every object worked out first (memoized, cycles and
//   depth refused), so a file that instances an object exponentially is
//   refused as too large before a vertex is copied.
//
// Three-free on purpose: `loaders.ts` turns the result into meshes.

import { Inflate } from "fflate";
import { ModelError } from "./errors";

const fail = (detail: string): ModelError => new ModelError("parse_failed", { detail });

// -- Limits ---------------------------------------------------------------------

/** Entries a real package never comes near. */
export const THREEMF_MAX_ENTRIES = 10_000;
/** `_rels/.rels` is a few hundred bytes in every real package. */
const RELS_MAX_BYTES = 1024 * 1024;
/** How deep components may nest. */
export const THREEMF_MAX_DEPTH = 64;
/** Placed copies of a mesh (build items × components) the expansion emits. */
export const THREEMF_MAX_INSTANCES = 100_000;
/** Distinct colours kept; past this the rest are drawn neutral. */
export const THREEMF_MAX_COLORS = 64;
/** Compressed bytes handed to the inflater at a time (see `inflateBounded`). */
const INFLATE_CHUNK = 64 * 1024;

export interface ThreeMfOptions {
  maxTriangles: number;
  /** Total bytes the `.model` parts may unpack to. */
  maxUnpacked: number;
}

/** One colour's triangles, 9 floats each (no index), already placed. `color`
 *  is sRGB in [0, 1], or null for "the file gives none". */
export interface ThreeMfBucket {
  color: [number, number, number] | null;
  positions: Float32Array;
}

// -- ZIP --------------------------------------------------------------------------

interface ZipEntry {
  /** Normalized part name (see `partKey`). */
  key: string;
  method: number;
  compressed: number;
  declared: number;
  start: number;
}

const b2 = (d: Uint8Array, at: number): number => d[at] | (d[at + 1] << 8);
const b4 = (d: Uint8Array, at: number): number => (d[at] | (d[at + 1] << 8) | (d[at + 2] << 16) | (d[at + 3] << 24)) >>> 0;
const b8 = (d: Uint8Array, at: number): number => b4(d, at) + b4(d, at + 4) * 0x1_0000_0000;

/** A part name as compared: no leading slash, percent escapes decoded, lower
 *  case (OPC part names are case-insensitive). */
export function partKey(name: string): string {
  let n = name.replace(/\\/g, "/").replace(/^\/+/, "");
  if (n.includes("%")) {
    try {
      n = decodeURIComponent(n);
    } catch {
      /* a stray % is kept as written */
    }
  }
  return n.toLowerCase();
}

/** The ZIP's central directory, every offset checked against the file. */
export function listZip(d: Uint8Array): ZipEntry[] {
  const len = d.length;
  if (len < 22) throw fail("the 3MF is not a ZIP package");
  let e = len - 22;
  const floor = Math.max(0, len - 22 - 65535);
  while (e >= floor && b4(d, e) !== 0x06054b50) e--;
  if (e < floor) throw fail("the 3MF is not a ZIP package");
  let count = b2(d, e + 10);
  let dir = b4(d, e + 16);
  let zip64 = false;
  if (e >= 20 && b4(d, e - 20) === 0x07064b50) {
    const z = b8(d, e - 12);
    if (z + 56 <= len && b4(d, z) === 0x06064b50) {
      zip64 = true;
      count = b8(d, z + 32);
      dir = b8(d, z + 48);
    }
  }
  if (count > THREEMF_MAX_ENTRIES) throw fail("the 3MF lists too many entries");
  const entries: ZipEntry[] = [];
  const names = new TextDecoder();
  let o = dir;
  for (let i = 0; i < count; i++) {
    if (o + 46 > len || b4(d, o) !== 0x02014b50) throw fail("the 3MF's ZIP directory is damaged");
    const flags = b2(d, o + 8);
    const method = b2(d, o + 10);
    let compressed = b4(d, o + 20);
    let declared = b4(d, o + 24);
    const nameLen = b2(d, o + 28);
    const extraLen = b2(d, o + 30);
    const commentLen = b2(d, o + 32);
    let local = b4(d, o + 42);
    const nameEnd = o + 46 + nameLen;
    const extraEnd = nameEnd + extraLen;
    if (extraEnd + commentLen > len) throw fail("the 3MF's ZIP directory is damaged");
    if (zip64 || declared === 0xffff_ffff || compressed === 0xffff_ffff || local === 0xffff_ffff) {
      // The zip64 extra field holds, in this order, only the values that are
      // 0xFFFFFFFF in the fixed record.
      for (let x = nameEnd; x + 4 <= extraEnd; x += 4 + b2(d, x + 2)) {
        if (b2(d, x) !== 1) continue;
        let at = x + 4;
        const end = x + 4 + b2(d, x + 2);
        const take = (): number => {
          if (at + 8 > end) throw fail("the 3MF's ZIP directory is damaged");
          const v = b8(d, at);
          at += 8;
          return v;
        };
        if (declared === 0xffff_ffff) declared = take();
        if (compressed === 0xffff_ffff) compressed = take();
        if (local === 0xffff_ffff) local = take();
        break;
      }
    }
    const name = names.decode(d.subarray(nameEnd - nameLen, nameEnd));
    o = extraEnd + commentLen;
    if (name.endsWith("/")) continue;
    if (local + 30 > len || b4(d, local) !== 0x04034b50) throw fail("the 3MF's ZIP entry is damaged");
    const start = local + 30 + b2(d, local + 26) + b2(d, local + 28);
    if (start + compressed > len) throw fail("the 3MF's ZIP entry runs past the file");
    // Bit 0: an encrypted entry (3MF's secure content); nothing here decrypts.
    if (flags & 1) throw fail("the 3MF is encrypted");
    entries.push({ key: partKey(name), method, compressed, declared, start });
  }
  return entries;
}

/** Bytes an entry costs once taken out. */
const costOf = (e: ZipEntry): number => (e.method === 0 ? e.compressed : e.declared);

/** The entry's bytes, at most its declared size: a stored entry is a view of
 *  the file, a deflated one is inflated in chunks and refused the moment it
 *  produces more than it declared (a real archive's declared size is the size). */
function inflateEntry(d: Uint8Array, e: ZipEntry): Uint8Array {
  const raw = d.subarray(e.start, e.start + e.compressed);
  if (e.method === 0) {
    if (e.compressed !== e.declared) throw fail("the 3MF's ZIP entry sizes disagree");
    return raw;
  }
  if (e.method !== 8) throw fail(`the 3MF uses ZIP compression method ${e.method}`);
  const out = new Uint8Array(e.declared);
  let pos = 0;
  const inflater = new Inflate((chunk) => {
    if (pos + chunk.length > e.declared) throw fail("a 3MF part unpacks to more than it declares");
    out.set(chunk, pos);
    pos += chunk.length;
  });
  if (raw.length === 0) return out.subarray(0, 0);
  try {
    for (let at = 0; at < raw.length; at += INFLATE_CHUNK) {
      inflater.push(raw.subarray(at, at + INFLATE_CHUNK), at + INFLATE_CHUNK >= raw.length);
    }
  } catch (err) {
    throw err instanceof ModelError ? err : fail("a 3MF part does not inflate");
  }
  return out.subarray(0, pos);
}

// -- XML scanning -------------------------------------------------------------

const enc = new TextEncoder();
const key = (s: string): Uint8Array => enc.encode(s);

const K = {
  vertex: key("vertex"),
  triangle: key("triangle"),
  object: key("object"),
  mesh: key("mesh"),
  component: key("component"),
  item: key("item"),
  build: key("build"),
  base: key("base"),
  basematerials: key("basematerials"),
  color: key("color"),
  colorgroup: key("colorgroup"),
  relationship: key("Relationship"),
  x: key("x"),
  y: key("y"),
  z: key("z"),
  v1: key("v1"),
  v2: key("v2"),
  v3: key("v3"),
  pid: key("pid"),
  p1: key("p1"),
  pindex: key("pindex"),
  id: key("id"),
  objectid: key("objectid"),
  transform: key("transform"),
  path: key("path"),
  displaycolor: key("displaycolor"),
  type: key("Type"),
  target: key("Target"),
};

const isSpace = (c: number): boolean => c === 32 || c === 9 || c === 10 || c === 13;

/** A start or end tag: its local name (after any `prefix:`) and its attributes
 *  as byte ranges, reused from tag to tag. */
interface Tag {
  end: boolean;
  selfClosing: boolean;
  nameStart: number;
  nameEnd: number;
  /** [localNameStart, localNameEnd, valueStart, valueEnd] per attribute. */
  attrs: number[];
  attrCount: number;
}

function indexOfSeq(d: Uint8Array, seq: number[], from: number): number {
  const last = d.length - seq.length;
  outer: for (let i = from; i <= last; i++) {
    for (let j = 0; j < seq.length; j++) if (d[i + j] !== seq[j]) continue outer;
    return i;
  }
  return -1;
}

const COMMENT_END = [45, 45, 62]; // -->
const CDATA_END = [93, 93, 62]; // ]]>
const PI_END = [63, 62]; // ?>

/** Call `onTag` for every start and end tag of `d`, in order. Comments, CDATA,
 *  processing instructions and declarations are skipped; text is ignored. */
function scanXml(d: Uint8Array, onTag: (tag: Tag) => void): void {
  const n = d.length;
  const tag: Tag = { end: false, selfClosing: false, nameStart: 0, nameEnd: 0, attrs: [], attrCount: 0 };
  let i = 0;
  while (i < n) {
    const lt = d.indexOf(60, i); // <
    if (lt < 0) return;
    i = lt + 1;
    const c = d[i];
    if (c === 33) {
      // <!-- … -->, <![CDATA[ … ]]>, <!DOCTYPE …>
      if (d[i + 1] === 45 && d[i + 2] === 45) {
        const e = indexOfSeq(d, COMMENT_END, i + 3);
        if (e < 0) return;
        i = e + 3;
      } else if (d[i + 1] === 91) {
        const e = indexOfSeq(d, CDATA_END, i);
        if (e < 0) return;
        i = e + 3;
      } else {
        const e = d.indexOf(62, i);
        if (e < 0) return;
        i = e + 1;
      }
      continue;
    }
    if (c === 63) {
      const e = indexOfSeq(d, PI_END, i);
      if (e < 0) return;
      i = e + 2;
      continue;
    }
    tag.end = c === 47; // /
    if (tag.end) i++;
    let s = i;
    while (i < n && !isSpace(d[i]) && d[i] !== 62 && d[i] !== 47) {
      if (d[i] === 58) s = i + 1; // the local name follows the last ':'
      i++;
    }
    tag.nameStart = s;
    tag.nameEnd = i;
    tag.attrCount = 0;
    tag.selfClosing = false;
    // Attributes: name = "value" | 'value', until > or />.
    for (;;) {
      while (i < n && isSpace(d[i])) i++;
      if (i >= n) return;
      if (d[i] === 62) {
        i++;
        break;
      }
      if (d[i] === 47) {
        tag.selfClosing = true;
        i++;
        continue;
      }
      let ns = i;
      while (i < n && d[i] !== 61 && d[i] !== 62 && !isSpace(d[i]) && d[i] !== 47) {
        if (d[i] === 58) ns = i + 1;
        i++;
      }
      const ne = i;
      while (i < n && isSpace(d[i])) i++;
      if (d[i] !== 61) continue; // a bare word: skipped
      i++;
      while (i < n && isSpace(d[i])) i++;
      const q = d[i];
      if (q !== 34 && q !== 39) continue;
      const vs = i + 1;
      const ve = d.indexOf(q, vs);
      if (ve < 0) return;
      i = ve + 1;
      const k = tag.attrCount * 4;
      tag.attrs[k] = ns;
      tag.attrs[k + 1] = ne;
      tag.attrs[k + 2] = vs;
      tag.attrs[k + 3] = ve;
      tag.attrCount++;
    }
    onTag(tag);
  }
}

function sameBytes(d: Uint8Array, s: number, e: number, k: Uint8Array): boolean {
  if (e - s !== k.length) return false;
  for (let j = 0; j < k.length; j++) if (d[s + j] !== k[j]) return false;
  return true;
}

const isName = (d: Uint8Array, tag: Tag, k: Uint8Array): boolean => sameBytes(d, tag.nameStart, tag.nameEnd, k);

/** The attribute's value range as [start, end], or null when absent. */
function attr(d: Uint8Array, tag: Tag, k: Uint8Array): [number, number] | null {
  for (let a = 0; a < tag.attrCount; a++) {
    const o = a * 4;
    if (sameBytes(d, tag.attrs[o], tag.attrs[o + 1], k)) return [tag.attrs[o + 2], tag.attrs[o + 3]];
  }
  return null;
}

const POW10 = [1, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20, 1e21, 1e22];

/** A decimal number (`-12.5`, `1e-3`, `.5`) from bytes [s, e), surrounding
 *  space allowed; NaN for anything else. */
export function parseNumber(d: Uint8Array, s: number, e: number): number {
  while (s < e && isSpace(d[s])) s++;
  while (e > s && isSpace(d[e - 1])) e--;
  if (s >= e) return Number.NaN;
  let i = s;
  let neg = false;
  if (d[i] === 45 || d[i] === 43) {
    neg = d[i] === 45;
    i++;
  }
  let mantissa = 0;
  let digits = 0;
  let scale = 0;
  let any = false;
  while (i < e && d[i] >= 48 && d[i] <= 57) {
    if (digits < 17) {
      mantissa = mantissa * 10 + (d[i] - 48);
      if (mantissa > 0) digits++;
    } else scale++;
    any = true;
    i++;
  }
  if (i < e && d[i] === 46) {
    i++;
    while (i < e && d[i] >= 48 && d[i] <= 57) {
      if (digits < 17) {
        mantissa = mantissa * 10 + (d[i] - 48);
        if (mantissa > 0) digits++;
        scale--;
      }
      any = true;
      i++;
    }
  }
  if (!any) return Number.NaN;
  if (i < e && (d[i] === 101 || d[i] === 69)) {
    i++;
    let eneg = false;
    if (d[i] === 45 || d[i] === 43) {
      eneg = d[i] === 45;
      i++;
    }
    let exp = 0;
    let expDigits = false;
    while (i < e && d[i] >= 48 && d[i] <= 57) {
      if (exp < 100_000) exp = exp * 10 + (d[i] - 48);
      expDigits = true;
      i++;
    }
    if (!expDigits) return Number.NaN;
    scale += eneg ? -exp : exp;
  }
  if (i !== e) return Number.NaN;
  let v: number;
  if (scale === 0 || mantissa === 0) v = mantissa;
  else if (scale > 0) v = scale <= 22 ? mantissa * POW10[scale] : mantissa * 10 ** scale;
  else v = -scale <= 22 ? mantissa / POW10[-scale] : mantissa / 10 ** -scale;
  return neg ? -v : v;
}

/** A non-negative integer below 2^31 from bytes, or -1. */
function parseIndex(d: Uint8Array, s: number, e: number): number {
  while (s < e && isSpace(d[s])) s++;
  while (e > s && isSpace(d[e - 1])) e--;
  if (s >= e) return -1;
  let v = 0;
  for (let i = s; i < e; i++) {
    const c = d[i] - 48;
    if (c < 0 || c > 9) return -1;
    v = v * 10 + c;
    if (v > 0x7fff_ffff) return -1;
  }
  return v;
}

/** An attribute's text, the five XML entities and numeric references decoded. */
function attrText(d: Uint8Array, r: [number, number]): string {
  const raw = new TextDecoder().decode(d.subarray(r[0], r[1]));
  if (!raw.includes("&")) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/g, (_, ent: string) => {
    switch (ent) {
      case "amp": return "&";
      case "lt": return "<";
      case "gt": return ">";
      case "quot": return '"';
      case "apos": return "'";
    }
    const code = ent[1] === "x" ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

/** `#RRGGBB` or `#RRGGBBAA` as sRGB in [0, 1] (alpha ignored), or null. */
function parseColor(d: Uint8Array, r: [number, number]): [number, number, number] | null {
  let s = r[0];
  let e = r[1];
  while (s < e && isSpace(d[s])) s++;
  while (e > s && isSpace(d[e - 1])) e--;
  if (d[s] !== 35 || (e - s !== 7 && e - s !== 9)) return null;
  const hex = (at: number): number => {
    const h = (c: number): number => (c >= 48 && c <= 57 ? c - 48 : c >= 97 && c <= 102 ? c - 87 : c >= 65 && c <= 70 ? c - 55 : -1);
    const hi = h(d[at]);
    const lo = h(d[at + 1]);
    return hi < 0 || lo < 0 ? -1 : hi * 16 + lo;
  };
  const rr = hex(s + 1);
  const gg = hex(s + 3);
  const bb = hex(s + 5);
  if (rr < 0 || gg < 0 || bb < 0) return null;
  return [rr / 255, gg / 255, bb / 255];
}

// -- Affine transforms --------------------------------------------------------------

/** A 3×4 affine map, rows of [r0 r1 r2 t]: p' = R·p + t. */
type Affine = Float64Array;

const IDENTITY: Affine = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);

/** 3MF's `transform` (12 numbers, row-vector convention: p' = p·M) as an
 *  `Affine`, or null when it is not 12 finite numbers. */
function parseTransform(d: Uint8Array, r: [number, number]): Affine | null {
  const m: number[] = [];
  let i = r[0];
  const e = r[1];
  while (i < e) {
    while (i < e && isSpace(d[i])) i++;
    if (i >= e) break;
    const s = i;
    while (i < e && !isSpace(d[i])) i++;
    const v = parseNumber(d, s, i);
    if (!Number.isFinite(v) || m.length >= 12) return null;
    m.push(v);
  }
  if (m.length !== 12) return null;
  return new Float64Array([m[0], m[3], m[6], m[9], m[1], m[4], m[7], m[10], m[2], m[5], m[8], m[11]]);
}

/** a∘b: apply b, then a. */
function compose(a: Affine, b: Affine): Affine {
  const out = new Float64Array(12);
  for (let r = 0; r < 3; r++) {
    const a0 = a[r * 4];
    const a1 = a[r * 4 + 1];
    const a2 = a[r * 4 + 2];
    out[r * 4] = a0 * b[0] + a1 * b[4] + a2 * b[8];
    out[r * 4 + 1] = a0 * b[1] + a1 * b[5] + a2 * b[9];
    out[r * 4 + 2] = a0 * b[2] + a1 * b[6] + a2 * b[10];
    out[r * 4 + 3] = a0 * b[3] + a1 * b[7] + a2 * b[11] + a[r * 4 + 3];
  }
  return out;
}

const determinant = (m: Affine): number =>
  m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8]);

// -- The model ----------------------------------------------------------------------

/** A growable typed array. */
class Grow<T extends Float32Array | Uint32Array | Int16Array> {
  array: T;
  length = 0;
  constructor(private readonly make: (n: number) => T, initial = 3 * 256) {
    this.array = make(initial);
  }
  ensure(extra: number): void {
    if (this.length + extra <= this.array.length) return;
    const bigger = this.make(Math.max(this.array.length * 2, this.length + extra));
    bigger.set(this.array.subarray(0, this.length));
    this.array = bigger;
  }
  push3(a: number, b: number, c: number): void {
    this.ensure(3);
    this.array[this.length++] = a;
    this.array[this.length++] = b;
    this.array[this.length++] = c;
  }
}

interface Component {
  /** Object key (`partKey#id`) the component places. */
  ref: string;
  transform: Affine;
}

interface ModelObject {
  vertices: Float32Array;
  vertexCount: number;
  /** v1 v2 v3 per triangle. */
  triangles: Uint32Array;
  triangleCount: number;
  /** Colour (index into the palette, -1 neutral) per triangle, or null when
   *  every triangle takes `color`. */
  triangleColors: Int16Array | null;
  color: number;
  components: Component[];
}

interface BuildItem {
  ref: string;
  transform: Affine;
}

/** Colours across the whole file, each once. */
class Palette {
  readonly colors: Array<[number, number, number]> = [];
  private readonly index = new Map<number, number>();
  /** The colour's palette index, or -1 when the palette is full. */
  add(c: [number, number, number]): number {
    const k = Math.round(c[0] * 255) * 65536 + Math.round(c[1] * 255) * 256 + Math.round(c[2] * 255);
    const known = this.index.get(k);
    if (known !== undefined) return known;
    if (this.colors.length >= THREEMF_MAX_COLORS) return -1;
    this.colors.push(c);
    this.index.set(k, this.colors.length - 1);
    return this.colors.length - 1;
  }
}

interface ParseState {
  objects: Map<string, ModelObject>;
  items: BuildItem[];
  palette: Palette;
  /** Triangles and vertices read so far, across every part. */
  triangles: number;
  vertices: number;
  maxTriangles: number;
}

/** Read one model part into `state`. `isRoot`: only the root part's build
 *  items are drawn. */
function readModelPart(d: Uint8Array, part: string, isRoot: boolean, state: ParseState): void {
  /** Property groups of this part: id → palette index per entry. */
  const groups = new Map<number, number[]>();
  let group: number[] | null = null;
  let groupId = -1;
  let object: ModelObject | null = null;
  let objectKey = "";
  let objectPid = -1;
  let objectPindex = -1;
  let inMesh = false;
  let inBuild = false;
  let verts: Grow<Float32Array> | null = null;
  let tris: Grow<Uint32Array> | null = null;
  let triColors: Grow<Int16Array> | null = null;

  const colorOf = (pid: number, index: number): number => {
    const g = groups.get(pid);
    if (!g || index < 0 || index >= g.length) return -1;
    return g[index];
  };
  const refOf = (tag: Tag): string | null => {
    const id = attr(d, tag, K.objectid);
    if (!id) return null;
    const n = parseIndex(d, id[0], id[1]);
    if (n < 0) return null;
    const p = attr(d, tag, K.path);
    return `${p ? partKey(attrText(d, p)) : part}#${n}`;
  };
  const transformOf = (tag: Tag): Affine => {
    const t = attr(d, tag, K.transform);
    if (!t) return IDENTITY;
    const m = parseTransform(d, t);
    if (!m) throw fail("a 3MF transform is not twelve numbers");
    return m;
  };
  const finishObject = (): void => {
    if (!object) return;
    if (verts) {
      object.vertices = verts.array.subarray(0, verts.length);
      object.vertexCount = verts.length / 3;
    }
    if (tris) {
      object.triangles = tris.array.subarray(0, tris.length);
      object.triangleCount = tris.length / 3;
      for (let i = 0; i < tris.length; i++) {
        if (object.triangles[i] >= object.vertexCount) throw fail("a face points at a missing vertex");
      }
    }
    if (triColors) object.triangleColors = triColors.array.subarray(0, object.triangleCount);
    state.objects.set(objectKey, object);
    object = null;
    verts = tris = triColors = null;
    inMesh = false;
  };

  scanXml(d, (tag) => {
    if (tag.end) {
      if (isName(d, tag, K.object)) finishObject();
      else if (isName(d, tag, K.mesh)) inMesh = false;
      else if (isName(d, tag, K.build)) inBuild = false;
      else if (isName(d, tag, K.basematerials) || isName(d, tag, K.colorgroup)) {
        if (group && groupId >= 0) groups.set(groupId, group);
        group = null;
      }
      return;
    }
    if (object && inMesh && isName(d, tag, K.vertex)) {
      const x = attr(d, tag, K.x);
      const y = attr(d, tag, K.y);
      const z = attr(d, tag, K.z);
      if (!x || !y || !z) throw fail("a 3MF vertex lacks a coordinate");
      const vx = parseNumber(d, x[0], x[1]);
      const vy = parseNumber(d, y[0], y[1]);
      const vz = parseNumber(d, z[0], z[1]);
      if (!Number.isFinite(vx + vy + vz)) throw fail("the model has non-finite coordinates");
      if (++state.vertices > state.maxTriangles * 3) {
        throw new ModelError("too_large", { triangles: Math.floor(state.vertices / 3), limit: state.maxTriangles });
      }
      verts!.push3(vx, vy, vz);
      return;
    }
    if (object && inMesh && isName(d, tag, K.triangle)) {
      const a = attr(d, tag, K.v1);
      const b = attr(d, tag, K.v2);
      const c = attr(d, tag, K.v3);
      const v1 = a ? parseIndex(d, a[0], a[1]) : -1;
      const v2 = b ? parseIndex(d, b[0], b[1]) : -1;
      const v3 = c ? parseIndex(d, c[0], c[1]) : -1;
      if (v1 < 0 || v2 < 0 || v3 < 0) throw fail("a 3MF triangle lacks a vertex index");
      if (++state.triangles > state.maxTriangles) {
        throw new ModelError("too_large", { triangles: state.triangles, limit: state.maxTriangles });
      }
      tris!.push3(v1, v2, v3);
      const pidAt = attr(d, tag, K.pid);
      const p1At = attr(d, tag, K.p1);
      if (pidAt || p1At) {
        const pid = pidAt ? parseIndex(d, pidAt[0], pidAt[1]) : objectPid;
        const p1 = p1At ? parseIndex(d, p1At[0], p1At[1]) : objectPindex;
        const color = colorOf(pid, p1);
        if (!triColors && color !== object.color) {
          // From here on triangles differ: give every earlier one the default.
          const before = tris!.length / 3 - 1;
          triColors = new Grow((n) => new Int16Array(n), before + 256);
          triColors.array.fill(object.color, 0, before);
          triColors.length = before;
        }
        if (triColors) {
          triColors.ensure(1);
          triColors.array[triColors.length++] = color;
        }
      } else if (triColors) {
        triColors.ensure(1);
        triColors.array[triColors.length++] = object.color;
      }
      return;
    }
    if (isName(d, tag, K.object)) {
      finishObject();
      const id = attr(d, tag, K.id);
      const n = id ? parseIndex(d, id[0], id[1]) : -1;
      if (n < 0) throw fail("a 3MF object has no id");
      const pid = attr(d, tag, K.pid);
      const pindex = attr(d, tag, K.pindex);
      objectPid = pid ? parseIndex(d, pid[0], pid[1]) : -1;
      objectPindex = pindex ? parseIndex(d, pindex[0], pindex[1]) : pid ? 0 : -1;
      objectKey = `${part}#${n}`;
      object = {
        vertices: new Float32Array(0),
        vertexCount: 0,
        triangles: new Uint32Array(0),
        triangleCount: 0,
        triangleColors: null,
        color: colorOf(objectPid, objectPindex),
        components: [],
      };
      if (tag.selfClosing) finishObject();
      return;
    }
    if (object && isName(d, tag, K.mesh)) {
      inMesh = !tag.selfClosing;
      verts ??= new Grow((n) => new Float32Array(n));
      tris ??= new Grow((n) => new Uint32Array(n));
      return;
    }
    if (object && isName(d, tag, K.component)) {
      const ref = refOf(tag);
      if (!ref) throw fail("a 3MF component names no object");
      object.components.push({ ref, transform: transformOf(tag) });
      return;
    }
    if (isName(d, tag, K.build)) {
      inBuild = !tag.selfClosing;
      return;
    }
    if (inBuild && isName(d, tag, K.item)) {
      if (!isRoot) return;
      const ref = refOf(tag);
      if (!ref) throw fail("a 3MF build item names no object");
      state.items.push({ ref, transform: transformOf(tag) });
      return;
    }
    if (isName(d, tag, K.basematerials) || isName(d, tag, K.colorgroup)) {
      const id = attr(d, tag, K.id);
      groupId = id ? parseIndex(d, id[0], id[1]) : -1;
      group = [];
      if (tag.selfClosing) {
        if (groupId >= 0) groups.set(groupId, group);
        group = null;
      }
      return;
    }
    if (group && (isName(d, tag, K.base) || isName(d, tag, K.color))) {
      const at = attr(d, tag, isName(d, tag, K.base) ? K.displaycolor : K.color);
      const c = at ? parseColor(d, at) : null;
      if (group.length < 65_536) group.push(c ? state.palette.add(c) : -1);
    }
  });
  finishObject();
}

/** The root model part's name from `_rels/.rels`, or null. */
function rootFromRels(d: Uint8Array): string | null {
  let found: string | null = null;
  scanXml(d, (tag) => {
    if (found || tag.end || !isName(d, tag, K.relationship)) return;
    const type = attr(d, tag, K.type);
    const target = attr(d, tag, K.target);
    if (type && target && attrText(d, type).trim().endsWith("/3dmodel")) found = partKey(attrText(d, target).trim());
  });
  return found;
}

// -- Expansion ------------------------------------------------------------------------

/** Triangles each object contributes once its components are placed, worked
 *  out without placing anything; refuses a cycle or too deep a nesting. */
function countTriangles(objects: Map<string, ModelObject>): (ref: string) => number {
  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  const count = (ref: string, depth: number): number => {
    const known = memo.get(ref);
    if (known !== undefined) return known;
    const o = objects.get(ref);
    if (!o) throw fail("a 3MF component or build item names a missing object");
    if (visiting.has(ref)) throw fail("3MF components refer to themselves");
    if (depth > THREEMF_MAX_DEPTH) throw fail("3MF components nest too deep");
    visiting.add(ref);
    let total = o.triangleCount;
    // A double: an exponential file overflows past any cap, not into a wrap.
    for (const c of o.components) total += count(c.ref, depth + 1);
    visiting.delete(ref);
    memo.set(ref, total);
    return total;
  };
  return (ref) => count(ref, 0);
}

/** Every placed mesh: the object and its world transform. */
function placements(state: ParseState, trianglesOf: (ref: string) => number): Array<{ o: ModelObject; m: Affine }> {
  const out: Array<{ o: ModelObject; m: Affine }> = [];
  const walk = (ref: string, m: Affine): void => {
    // Subtrees without a triangle are never walked: they place nothing.
    if (trianglesOf(ref) === 0) return;
    const o = state.objects.get(ref)!;
    if (o.triangleCount > 0) {
      if (out.length >= THREEMF_MAX_INSTANCES) throw fail("the 3MF places too many copies of its objects");
      out.push({ o, m });
    }
    for (const c of o.components) walk(c.ref, compose(m, c.transform));
  };
  for (const item of state.items) walk(item.ref, item.transform);
  return out;
}

/** The 3MF's build, placed and split by colour. Throws `ModelError`:
 *  `too_large` (unpacked size or triangles), `parse_failed`. An empty build
 *  comes back as no buckets (the caller's "empty"). */
export function readThreeMf(bytes: ArrayBuffer, options: ThreeMfOptions): ThreeMfBucket[] {
  const d = new Uint8Array(bytes);
  const entries = listZip(d);
  const byKey = new Map<string, ZipEntry>();
  for (const e of entries) if (!byKey.has(e.key)) byKey.set(e.key, e);

  let rootKey = "3d/3dmodel.model";
  const rels = byKey.get("_rels/.rels");
  if (rels && costOf(rels) <= RELS_MAX_BYTES) rootKey = rootFromRels(inflateEntry(d, rels)) ?? rootKey;
  const root = byKey.get(rootKey);
  if (!root) throw fail("the 3MF has no 3D model part");

  // Every model part (the production extension keeps objects in parts of
  // their own), the root first; the budget is checked before any inflates.
  const parts = [root, ...[...byKey.values()].filter((e) => e !== root && e.key.endsWith(".model"))];
  const unpacked = parts.reduce((sum, e) => sum + costOf(e), 0);
  if (unpacked > options.maxUnpacked) throw new ModelError("too_large", { bytes: unpacked, byteLimit: options.maxUnpacked });

  const state: ParseState = {
    objects: new Map(),
    items: [],
    palette: new Palette(),
    triangles: 0,
    vertices: 0,
    maxTriangles: options.maxTriangles,
  };
  for (const part of parts) readModelPart(inflateEntry(d, part), part.key, part === root, state);

  const trianglesOf = countTriangles(state.objects);
  let total = 0;
  for (const item of state.items) total += trianglesOf(item.ref);
  if (total > options.maxTriangles) {
    throw new ModelError("too_large", { triangles: Math.min(total, Number.MAX_SAFE_INTEGER), limit: options.maxTriangles });
  }

  const placed = placements(state, trianglesOf);
  // Count per colour first, so each bucket is allocated once at its size.
  const sizes = new Map<number, number>();
  for (const { o } of placed) {
    if (!o.triangleColors) sizes.set(o.color, (sizes.get(o.color) ?? 0) + o.triangleCount);
    else for (let t = 0; t < o.triangleCount; t++) sizes.set(o.triangleColors[t], (sizes.get(o.triangleColors[t]) ?? 0) + 1);
  }
  const out = new Map<number, { positions: Float32Array; used: number }>();
  for (const [color, n] of sizes) out.set(color, { positions: new Float32Array(n * 9), used: 0 });

  for (const { o, m } of placed) {
    // A mirroring transform turns the faces inside out; swapping two corners
    // keeps them facing out.
    const flip = determinant(m) < 0;
    const v = o.vertices;
    for (let t = 0; t < o.triangleCount; t++) {
      const bucket = out.get(o.triangleColors ? o.triangleColors[t] : o.color)!;
      const p = bucket.positions;
      for (let corner = 0; corner < 3; corner++) {
        const which = flip && corner > 0 ? 3 - corner : corner;
        const vi = o.triangles[t * 3 + which] * 3;
        const x = v[vi];
        const y = v[vi + 1];
        const z = v[vi + 2];
        p[bucket.used++] = m[0] * x + m[1] * y + m[2] * z + m[3];
        p[bucket.used++] = m[4] * x + m[5] * y + m[6] * z + m[7];
        p[bucket.used++] = m[8] * x + m[9] * y + m[10] * z + m[11];
      }
    }
  }
  const buckets: ThreeMfBucket[] = [];
  for (const [color, b] of out) {
    buckets.push({ color: color >= 0 ? state.palette.colors[color] : null, positions: b.positions });
  }
  return buckets;
}
