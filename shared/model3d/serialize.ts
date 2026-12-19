// A parsed scene → the plain data the Worker posts (`wire.ts`). Runs in the
// Worker (or in the no-Worker fallback). Meshes only: lines, points and
// everything the viewer does not draw are dropped, so what crosses is bounded
// by what the viewer would hold anyway.

import { Matrix4, type BufferAttribute, type BufferGeometry, type InterleavedBufferAttribute, type Material, type Mesh, type Object3D, type Texture } from "three";
import type { CapturedImage } from "./loaders";
import {
  MAP_SLOTS,
  type MapSlot,
  type WireArray,
  type WireAttribute,
  type WireImage,
  type WireMaterial,
  type WireMesh,
  type WireModel,
  type WireTexture,
} from "./wire";
import type { ModelFormat } from "./formats";

/** The attributes the viewer draws (the same list the GLB flattening keeps). */
const KEPT = ["position", "normal", "uv", "uv1", "uv2", "uv3", "color"];

type Anyish = Record<string, unknown>;

const finiteOr = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

/** `array` itself when it owns exactly its buffer, else a copy that does. A
 *  view into a larger buffer (a GLB's BIN chunk holds every attribute) would
 *  otherwise carry the whole buffer across, and keep it alive on the page. */
function tight<T extends WireArray>(array: T, copies: Map<WireArray, WireArray>): T {
  const known = copies.get(array);
  if (known) return known as T;
  const own = array.byteOffset === 0 && array.buffer.byteLength === array.byteLength && Object.prototype.toString.call(array.buffer) === "[object ArrayBuffer]";
  const out = (own ? array : array.slice()) as T;
  copies.set(array, out);
  return out;
}

const SUPPORTED = new Set(["Float32Array", "Int8Array", "Uint8Array", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array"]);

/** The attribute as a plain array, de-interleaved when the file shares one
 *  buffer between attributes. */
function attributeOf(name: string, attr: BufferAttribute | InterleavedBufferAttribute, copies: Map<WireArray, WireArray>): WireAttribute {
  const size = attr.itemSize;
  let array: WireArray;
  if ((attr as InterleavedBufferAttribute).isInterleavedBufferAttribute) {
    const inter = attr as InterleavedBufferAttribute;
    const src = inter.data.array as WireArray;
    const Ctor = src.constructor as new (n: number) => WireArray;
    array = new Ctor(inter.count * size);
    // Raw values, not `getX()`: those denormalise a normalized attribute.
    for (let i = 0; i < inter.count; i++) {
      for (let c = 0; c < size; c++) array[i * size + c] = src[i * inter.data.stride + inter.offset + c];
    }
  } else {
    array = (attr as BufferAttribute).array as WireArray;
  }
  if (!SUPPORTED.has(Object.prototype.toString.call(array).slice(8, -1))) {
    array = Float32Array.from(array as ArrayLike<number>);
  }
  return { name, array: tight(array, copies), itemSize: size, normalized: !!attr.normalized };
}

function indexOf(geometry: BufferGeometry, copies: Map<WireArray, WireArray>): Uint16Array | Uint32Array | null {
  const idx = geometry.index;
  if (!idx) return null;
  const arr = idx.array as WireArray;
  if (arr instanceof Uint16Array || arr instanceof Uint32Array) return tight(arr, copies);
  // An 8-bit index (a GLB may carry one): widen, so WebGL always gets a type it takes.
  return Uint16Array.from(arr as ArrayLike<number>);
}

function colorOf(c: unknown, fallback: number[]): number[] {
  const color = c as { r?: number; g?: number; b?: number } | undefined;
  return color && typeof color.r === "number" ? [finiteOr(color.r, 1), finiteOr(color.g, 1), finiteOr(color.b, 1)] : fallback;
}

/** The slice of a texture a material needs, or null when it has no image the
 *  worker captured (a failed load, or a texture the parse never had). */
function textureOf(tex: Texture, images: Map<number, CapturedImage>, imageIndex: Map<number, number>, wireImages: WireImage[]): WireTexture | null {
  const source = tex.userData?.modelImage;
  if (typeof source !== "number") return null;
  const captured = images.get(source);
  if (!captured) return null;
  let image = imageIndex.get(source);
  if (image === undefined) {
    image = wireImages.length;
    imageIndex.set(source, image);
    wireImages.push({ mime: captured.mime as WireImage["mime"], bytes: captured.bytes });
  }
  return {
    image,
    channel: finiteOr(tex.channel, 0),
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

/** What the scene is made of, as data. `transfer` lists every buffer once, for
 *  `postMessage`. */
export function serializeModel(
  format: ModelFormat,
  root: Object3D,
  captured: Map<number, CapturedImage>,
): { model: WireModel; transfer: ArrayBuffer[] } {
  const copies = new Map<WireArray, WireArray>();
  const materials: WireMaterial[] = [];
  const materialIndex = new Map<Material, number>();
  const textures: WireTexture[] = [];
  const textureIndex = new Map<Texture, number>();
  const imageIndex = new Map<number, number>();
  const images: WireImage[] = [];
  const meshes: WireMesh[] = [];

  const textureAt = (tex: Texture): number | null => {
    const known = textureIndex.get(tex);
    if (known !== undefined) return known;
    const wire = textureOf(tex, captured, imageIndex, images);
    if (!wire) return null;
    textures.push(wire);
    textureIndex.set(tex, textures.length - 1);
    return textures.length - 1;
  };

  const materialAt = (m: Material): number => {
    const known = materialIndex.get(m);
    if (known !== undefined) return known;
    const a = m as unknown as Anyish;
    const kind: WireMaterial["kind"] = m.userData?.neutral ? "neutral" : a.isMeshBasicMaterial ? "basic" : "standard";
    const maps: Partial<Record<MapSlot, number>> = {};
    for (const slot of MAP_SLOTS) {
      const tex = a[slot] as Texture | null | undefined;
      if (tex && tex.isTexture) {
        const at = textureAt(tex);
        if (at !== null) maps[slot] = at;
      }
    }
    const scale = a.normalScale as { x: number; y: number } | undefined;
    materials.push({
      kind,
      color: colorOf(a.color, [1, 1, 1]),
      emissive: colorOf(a.emissive, [0, 0, 0]),
      emissiveIntensity: finiteOr(a.emissiveIntensity, 1),
      roughness: finiteOr(a.roughness, 1),
      metalness: finiteOr(a.metalness, 0),
      opacity: finiteOr(m.opacity, 1),
      transparent: !!m.transparent,
      alphaTest: finiteOr(m.alphaTest, 0),
      side: m.side === 1 || m.side === 2 ? m.side : 0,
      vertexColors: !!m.vertexColors,
      flatShading: !!a.flatShading,
      depthWrite: m.depthWrite !== false,
      normalScale: scale ? [finiteOr(scale.x, 1), finiteOr(scale.y, 1)] : [1, 1],
      aoMapIntensity: finiteOr(a.aoMapIntensity, 1),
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
        for (const name of KEPT) {
          const a = geometry.getAttribute(name);
          if (a) attributes.push(attributeOf(name, a, copies));
        }
        const list = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
        const multi = Array.isArray(mesh.material) && list.length > 1 && geometry.groups.length > 0;
        const slots = (multi ? list : list.slice(0, 1)).map(materialAt);
        if (slots.length === 0) slots.push(neutral());
        let instances: Float32Array | null = null;
        let drawn = true;
        if (mesh.isInstancedMesh && mesh.instanceMatrix) {
          const n = Math.max(0, Math.min(mesh.count ?? 0, mesh.instanceMatrix.array.length / 16));
          instances = n > 0 ? mesh.instanceMatrix.array.slice(0, n * 16) : null;
          // An instanced mesh with no instances draws nothing.
          drawn = instances !== null;
        }
        if (drawn) meshes.push({
          name: String(mesh.name ?? "").slice(0, 200),
          matrix: world.elements.map((v) => finiteOr(v, 0)),
          attributes,
          index: indexOf(geometry, copies),
          groups: multi ? geometry.groups.map((g) => ({ start: g.start, count: g.count, materialIndex: g.materialIndex ?? 0 })) : [],
          materials: slots,
          multi,
          instances,
        });
      }
    }
    for (const c of o.children) stack.push({ o: c, parent: world });
  }

  const buffers = new Set<ArrayBuffer>();
  for (const m of meshes) {
    for (const a of m.attributes) buffers.add(a.array.buffer as ArrayBuffer);
    if (m.index) buffers.add(m.index.buffer as ArrayBuffer);
    if (m.instances) buffers.add(m.instances.buffer as ArrayBuffer);
  }
  for (const img of images) buffers.add(img.bytes.buffer as ArrayBuffer);
  return { model: { kind: "model", format, meshes, materials, textures, images }, transfer: [...buffers] };
}
