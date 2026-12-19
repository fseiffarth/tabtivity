// A parsed scene → the plain data the Worker posts (`wire.ts`). Runs in the
// Worker (or in the no-Worker fallback). Meshes only: lines, points, names,
// groups, `userData` and everything else the viewer does not draw are left
// out, so what crosses is bounded by what the viewer would hold anyway.

import { Matrix4, type BufferAttribute, type InterleavedBufferAttribute, type Material, type Mesh, type Object3D, type Texture } from "three";
import type { ModelFormat } from "./formats";
import type { CapturedImage } from "./loaders";
import {
  MAP_SLOTS,
  WIRE_ATTRIBUTES,
  type MapSlot,
  type WireArray,
  type WireAttribute,
  type WireAttributeName,
  type WireImage,
  type WireMaterial,
  type WireMesh,
  type WireModel,
  type WireTexture,
} from "./wire";

type Anyish = Record<string, unknown>;

const finiteOr = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const tagOf = (v: unknown): string => Object.prototype.toString.call(v).slice(8, -1);
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** Largest value of an integer element type, to denormalize with. */
const INT_MAX: Record<string, number> = {
  Int8Array: 127, Uint8Array: 255, Int16Array: 32767, Uint16Array: 65535, Int32Array: 2147483647, Uint32Array: 4294967295,
};

/** What `tight` must not hand back: the buffer the page gave the Worker (a
 *  transferred input would otherwise be posted straight back). */
interface Context {
  input: ArrayBuffer | null;
  copies: Map<WireArray, WireArray>;
}

/** `array` itself when it owns exactly its buffer, else a copy that does. A
 *  view into a larger buffer (a GLB's BIN chunk holds every attribute) would
 *  otherwise carry the whole buffer across, and keep it alive on the page; one
 *  over the input buffer would send the input back. */
function tight<T extends WireArray>(array: T, ctx: Context): T {
  const known = ctx.copies.get(array);
  if (known) return known as T;
  const own =
    array.byteOffset === 0 &&
    array.buffer.byteLength === array.byteLength &&
    array.buffer !== ctx.input &&
    tagOf(array.buffer) === "ArrayBuffer";
  const out = (own ? array : array.slice()) as T;
  ctx.copies.set(array, out);
  return out;
}

/** The attribute as the plain array the wire allows: Float32, or a normalized
 *  Uint8/Uint16 colour. Anything else (a quantized GLB's Int16 positions) is
 *  denormalized to Float32; an interleaved attribute is de-interleaved. */
function attributeOf(name: WireAttributeName, attr: BufferAttribute | InterleavedBufferAttribute, ctx: Context): WireAttribute {
  const size = attr.itemSize;
  const count = attr.count;
  const inter = (attr as InterleavedBufferAttribute).isInterleavedBufferAttribute ? (attr as InterleavedBufferAttribute) : null;
  const src = (inter ? inter.data.array : (attr as BufferAttribute).array) as WireArray;
  const stride = inter ? inter.data.stride : size;
  const offset = inter ? inter.offset : 0;
  const tag = tagOf(src);
  const normalized = !!attr.normalized;
  const keepInt = name === "color" && normalized && (tag === "Uint8Array" || tag === "Uint16Array");
  if (tag === "Float32Array" || keepInt) {
    const array = inter ? new (src.constructor as new (n: number) => WireArray)(count * size) : null;
    if (array) {
      // Raw values, not `getX()`: those denormalize.
      for (let i = 0; i < count; i++) for (let c = 0; c < size; c++) array[i * size + c] = src[i * stride + offset + c];
    }
    return { name, array: array ?? tight(src, ctx), itemSize: size, normalized: keepInt };
  }
  const out = new Float32Array(count * size);
  const max = INT_MAX[tag];
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < size; c++) {
      const v = Number(src[i * stride + offset + c]);
      out[i * size + c] = normalized && max ? Math.max(v / max, -1) : v;
    }
  }
  return { name, array: out, itemSize: size, normalized: false };
}

function colorOf(c: unknown, fallback: number[]): number[] {
  const color = c as { r?: number; g?: number; b?: number } | undefined;
  return color && typeof color.r === "number"
    ? [clamp01(finiteOr(color.r, 1)), clamp01(finiteOr(color.g, 1)), clamp01(finiteOr(color.b, 1))]
    : fallback;
}

/** The slice of a texture a material needs, or null when it has no image the
 *  Worker captured (a texture the parse never had). */
function textureOf(
  tex: Texture,
  images: Map<number, CapturedImage>,
  imageIndex: Map<number, number>,
  wireImages: WireImage[],
  ctx: Context,
): WireTexture | null {
  const source = tex.userData?.modelImage;
  if (typeof source !== "number") return null;
  const captured = images.get(source);
  if (!captured) return null;
  let image = imageIndex.get(source);
  if (image === undefined) {
    image = wireImages.length;
    imageIndex.set(source, image);
    wireImages.push({ bytes: tight(captured.bytes, ctx) });
  }
  return {
    image,
    channel: Math.min(3, Math.max(0, Math.trunc(finiteOr(tex.channel, 0)))),
    offset: [finiteOr(tex.offset.x, 0), finiteOr(tex.offset.y, 0)],
    repeat: [finiteOr(tex.repeat.x, 1), finiteOr(tex.repeat.y, 1)],
    center: [finiteOr(tex.center.x, 0), finiteOr(tex.center.y, 0)],
    rotation: finiteOr(tex.rotation, 0),
    matrix: tex.matrix.elements.map((v) => finiteOr(v, 0)),
    matrixAutoUpdate: !!tex.matrixAutoUpdate,
    colorSpace: tex.colorSpace === "srgb" || tex.colorSpace === "srgb-linear" ? tex.colorSpace : "",
    wrapS: tex.wrapS,
    wrapT: tex.wrapT,
    magFilter: tex.magFilter,
    minFilter: tex.minFilter,
    generateMipmaps: !!tex.generateMipmaps,
  };
}

/** Meshes of the same material, attributes and matrix, with no index and no
 *  instances, as one mesh. An OBJ makes one mesh per object it names; a model
 *  with tens of thousands of them would otherwise be refused for its draw
 *  calls, and it draws the same merged. */
function mergeFlat(meshes: WireMesh[]): WireMesh[] {
  const buckets = new Map<string, WireMesh[]>();
  const keep: WireMesh[] = [];
  for (const m of meshes) {
    if (m.index || m.instances) { keep.push(m); continue; }
    const key = `${m.material}|${m.matrix.join(",")}|${m.attributes.map((a) => `${a.name}:${a.itemSize}:${tagOf(a.array)}:${a.normalized}`).join(";")}`;
    const list = buckets.get(key);
    if (list) list.push(m);
    else buckets.set(key, [m]);
  }
  for (const list of buckets.values()) {
    if (list.length === 1) { keep.push(list[0]); continue; }
    const attributes: WireAttribute[] = list[0].attributes.map((a, k) => {
      const total = list.reduce((n, m) => n + m.attributes[k].array.length, 0);
      const array = new (a.array.constructor as new (n: number) => WireArray)(total);
      let at = 0;
      for (const m of list) { array.set(m.attributes[k].array as never, at); at += m.attributes[k].array.length; }
      return { ...a, array };
    });
    keep.push({ ...list[0], attributes });
  }
  return keep;
}

/** What the scene is made of, as data. `transfer` lists every buffer once, for
 *  `postMessage`. `input` is the buffer the file came in (never part of the
 *  reply, so it is never posted back). */
export function serializeModel(
  format: ModelFormat,
  root: Object3D,
  captured: Map<number, CapturedImage>,
  input: ArrayBuffer | null = null,
): { model: WireModel; transfer: ArrayBuffer[] } {
  const ctx: Context = { input, copies: new Map() };
  const materials: WireMaterial[] = [];
  const materialIndex = new Map<Material, number>();
  const textures: WireTexture[] = [];
  const textureIndex = new Map<Texture, number>();
  const imageIndex = new Map<number, number>();
  const images: WireImage[] = [];
  let meshes: WireMesh[] = [];

  const textureAt = (tex: Texture): number | null => {
    const known = textureIndex.get(tex);
    if (known !== undefined) return known;
    const wire = textureOf(tex, captured, imageIndex, images, ctx);
    if (!wire) return null;
    textures.push(wire);
    textureIndex.set(tex, textures.length - 1);
    return textures.length - 1;
  };

  const materialAt = (m: Material): number => {
    const known = materialIndex.get(m);
    if (known !== undefined) return known;
    const a = m as unknown as Anyish;
    // A closed set: the neutral grey, an unlit material, or a standard one.
    // Physical extensions (clearcoat, transmission, ...) are not carried.
    const kind: WireMaterial["kind"] = m.userData?.neutral ? "neutral" : a.isMeshBasicMaterial ? "basic" : "standard";
    const maps: Partial<Record<MapSlot, number>> = {};
    if (kind !== "neutral") {
      for (const slot of MAP_SLOTS) {
        const tex = a[slot] as Texture | null | undefined;
        if (tex && tex.isTexture) {
          const at = textureAt(tex);
          if (at !== null) maps[slot] = at;
        }
      }
    }
    const scale = a.normalScale as { x: number; y: number } | undefined;
    materials.push({
      kind,
      color: colorOf(a.color, [1, 1, 1]),
      emissive: colorOf(a.emissive, [0, 0, 0]),
      emissiveIntensity: Math.min(1000, Math.max(0, finiteOr(a.emissiveIntensity, 1))),
      roughness: clamp01(finiteOr(a.roughness, 1)),
      metalness: clamp01(finiteOr(a.metalness, 0)),
      opacity: clamp01(finiteOr(m.opacity, 1)),
      transparent: !!m.transparent,
      alphaTest: clamp01(finiteOr(m.alphaTest, 0)),
      side: m.side === 1 || m.side === 2 ? m.side : 0,
      vertexColors: !!m.vertexColors,
      flatShading: !!a.flatShading,
      depthWrite: m.depthWrite !== false,
      normalScale: scale ? [finiteOr(scale.x, 1), finiteOr(scale.y, 1)] : [1, 1],
      aoMapIntensity: Math.min(100, Math.max(0, finiteOr(a.aoMapIntensity, 1))),
      maps,
    });
    materialIndex.set(m, materials.length - 1);
    return materials.length - 1;
  };

  // One shared neutral entry for a mesh that has no material at all.
  let neutralAt = -1;
  const neutral = (): number => {
    if (neutralAt >= 0) return neutralAt;
    materials.push({
      kind: "neutral", color: [0.72, 0.74, 0.77], emissive: [0, 0, 0], emissiveIntensity: 1, roughness: 0.55, metalness: 0.05,
      opacity: 1, transparent: false, alphaTest: 0, side: 0, vertexColors: false, flatShading: false, depthWrite: true,
      normalScale: [1, 1], aoMapIntensity: 1, maps: {},
    });
    neutralAt = materials.length - 1;
    return neutralAt;
  };

  // Iterative walk with each object's world matrix (a hostile scene can be deep).
  const stack: Array<{ o: Object3D; parent: Matrix4 }> = [{ o: root, parent: new Matrix4() }];
  while (stack.length) {
    const { o, parent } = stack.pop()!;
    if (o.matrixAutoUpdate) o.updateMatrix();
    const world = parent.clone().multiply(o.matrix);
    const mesh = o as Mesh & { isInstancedMesh?: boolean; count?: number; instanceMatrix?: { array: Float32Array } };
    if (mesh.isMesh) {
      const geometry = mesh.geometry;
      const position = geometry.getAttribute("position");
      if (position && position.count > 0) {
        const attributes: WireAttribute[] = [];
        for (const name of WIRE_ATTRIBUTES) {
          const a = geometry.getAttribute(name);
          if (a) attributes.push(attributeOf(name, a, ctx));
        }
        // One material per mesh: a mesh with several draws with its first.
        const first = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
        let instances: Float32Array | null = null;
        let drawn = true;
        if (mesh.isInstancedMesh && mesh.instanceMatrix) {
          const n = Math.max(0, Math.min(mesh.count ?? 0, mesh.instanceMatrix.array.length / 16));
          // A copy of the used part: the instance buffer is the loader's own.
          instances = n > 0 ? mesh.instanceMatrix.array.slice(0, n * 16) : null;
          // An instanced mesh with no instances draws nothing.
          drawn = instances !== null;
        }
        if (drawn) {
          const idx = geometry.index?.array as WireArray | undefined;
          meshes.push({
            matrix: world.elements.map((v) => finiteOr(v, 0)),
            attributes,
            index: idx ? (tagOf(idx) === "Uint32Array" || tagOf(idx) === "Uint16Array" ? tight(idx as Uint16Array | Uint32Array, ctx) : Uint16Array.from(idx as ArrayLike<number>)) : null,
            material: first ? materialAt(first) : neutral(),
            instances,
          });
        }
      }
    }
    for (const c of o.children) stack.push({ o: c, parent: world });
  }
  if (format !== "glb" && meshes.length > 1) meshes = mergeFlat(meshes);

  const buffers = new Set<ArrayBuffer>();
  for (const m of meshes) {
    for (const a of m.attributes) buffers.add(a.array.buffer as ArrayBuffer);
    if (m.index) buffers.add(m.index.buffer as ArrayBuffer);
    if (m.instances) buffers.add(m.instances.buffer as ArrayBuffer);
  }
  for (const img of images) buffers.add(img.bytes.buffer as ArrayBuffer);
  return { model: { kind: "model", format, meshes, materials, textures, images }, transfer: [...buffers] };
}
