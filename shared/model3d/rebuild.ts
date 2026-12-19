// The checked reply (`wire.ts`) → a three.js scene on the main thread, with
// the textures decoded here: an `<img>` from a blob URL is the one decode path
// the pages' CSP allows (no `blob:` in `connect-src`, so no `fetch` of a blob
// and no `createImageBitmap(blob)` in a worker either).

import {
  BufferAttribute,
  BufferGeometry,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Material,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Texture,
  type Object3D,
} from "three";
import { ModelError } from "./errors";
import { BlobGate, BlobTextureLoader, countGeometry, disposeMaterial, disposeObject, neutralMaterial, type ParsedModel } from "./scene";
import { sniffImageMime } from "./preflight";
import { MAP_SLOTS, type WireImage, type WireMaterial, type WireModel, type WireTexture } from "./wire";

/** Decode one encoded image to a texture. Rejects when it will not decode. The
 *  default goes through the gate's blob loader (`<img>`); tests pass their own.
 *  The blob's type is read from the bytes' magic, never from a field. */
export type ImageDecoder = (image: WireImage, gate: BlobGate) => Promise<Texture>;

const failed = (): ModelError => new ModelError("parse_failed", { detail: "a texture image could not be decoded" });

export const decodeWithImg: ImageDecoder = (image, gate) =>
  new Promise((resolve, reject) => {
    const mime = sniffImageMime(image.bytes);
    if (!mime || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      reject(failed());
      return;
    }
    let url: string;
    try {
      url = URL.createObjectURL(new Blob([image.bytes as BlobPart], { type: mime }));
    } catch {
      reject(failed());
      return;
    }
    // The URL is revoked as soon as the image has loaded or failed.
    const done = (settle: () => void): void => {
      try { URL.revokeObjectURL(url); } catch { /* nothing to free */ }
      settle();
    };
    new BlobTextureLoader(gate).load(url, (t) => done(() => resolve(t)), undefined, () => done(() => reject(failed())));
  });

export interface RebuildOptions {
  signal?: AbortSignal;
  decode?: ImageDecoder;
}

function abortError(): DOMException {
  return new DOMException("The model load was cancelled", "AbortError");
}

/** `work`, or a rejection the moment `signal` aborts (an image that never
 *  loads must not outlive the timeout). */
function untilAborted<T>(signal: AbortSignal | undefined, work: Promise<T>): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError());
    signal.addEventListener("abort", onAbort);
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

function configure(texture: Texture, t: WireTexture): Texture {
  texture.flipY = false;
  texture.channel = t.channel;
  texture.offset.fromArray(t.offset);
  texture.repeat.fromArray(t.repeat);
  texture.center.fromArray(t.center);
  texture.rotation = t.rotation;
  texture.matrix.fromArray(t.matrix);
  texture.matrixAutoUpdate = t.matrixAutoUpdate;
  texture.colorSpace = t.colorSpace;
  texture.wrapS = t.wrapS as Texture["wrapS"];
  texture.wrapT = t.wrapT as Texture["wrapT"];
  texture.magFilter = t.magFilter as Texture["magFilter"];
  texture.minFilter = t.minFilter as Texture["minFilter"];
  texture.generateMipmaps = t.generateMipmaps;
  texture.needsUpdate = true;
  return texture;
}

function materialOf(w: WireMaterial, textures: Array<Texture | null>): Material {
  if (w.kind === "neutral") return neutralMaterial();
  const params = {
    opacity: w.opacity,
    transparent: w.transparent,
    alphaTest: w.alphaTest,
    side: w.side as 0 | 1 | 2,
    vertexColors: w.vertexColors,
    depthWrite: w.depthWrite,
  };
  const m = w.kind === "basic" ? new MeshBasicMaterial(params) : new MeshStandardMaterial(params);
  m.color.setRGB(w.color[0], w.color[1], w.color[2]);
  if (m instanceof MeshStandardMaterial) {
    m.emissive.setRGB(w.emissive[0], w.emissive[1], w.emissive[2]);
    m.emissiveIntensity = w.emissiveIntensity;
    m.roughness = w.roughness;
    m.metalness = w.metalness;
    m.flatShading = w.flatShading;
    m.normalScale.set(w.normalScale[0], w.normalScale[1]);
    m.aoMapIntensity = w.aoMapIntensity;
  }
  for (const slot of MAP_SLOTS) {
    const index = w.maps[slot];
    const tex = index === undefined ? null : textures[index];
    if (!tex) continue;
    // A basic material has no PBR slots; only its colour map and alpha map apply.
    if (m instanceof MeshBasicMaterial && slot !== "map" && slot !== "alphaMap") continue;
    (m as unknown as Record<string, Texture>)[slot] = tex;
  }
  return m;
}

/** Build the scene. Owns what it makes: on failure or abort everything built is
 *  freed. Rejects with an `AbortError` when `signal` aborts, a `ModelError`
 *  (`parse_failed`) for anything the data cannot make. */
export async function rebuildModel(wire: WireModel, options: RebuildOptions = {}): Promise<ParsedModel> {
  const { signal } = options;
  const decode = options.decode ?? decodeWithImg;
  const gate = new BlobGate();
  const textures: Array<Texture | null> = [];
  const decoded = new Map<number, Texture>();
  const materials: Material[] = [];
  let group: Group | null = null;
  let abandoned = false;
  const cleanup = (): void => {
    abandoned = true;
    if (group) disposeObject(group);
    for (const m of materials) disposeMaterial(m);
    for (const t of textures) t?.dispose();
    for (const t of decoded.values()) t.dispose();
  };
  try {
    if (signal?.aborted) throw abortError();
    // Decode each image once, then one texture per (image, sampler) entry.
    const used = new Set(wire.textures.map((t) => t.image));
    await untilAborted(signal, Promise.all([...used].map(async (i) => {
      // A texture that will not decode fails the model (the file is damaged).
      const texture = await decode(wire.images[i], gate).catch(() => { throw failed(); });
      // Late: the build was abandoned (abort, timeout) while this one decoded.
      if (abandoned) texture.dispose();
      else decoded.set(i, texture);
    })));
    const taken = new Set<number>();
    for (const t of wire.textures) {
      const base = decoded.get(t.image);
      if (!base) throw failed();
      // The first user takes the decoded texture, later ones share its image.
      const own = taken.has(t.image) ? base.clone() : base;
      taken.add(t.image);
      textures.push(configure(own, t));
    }
    if (signal?.aborted) throw abortError();

    for (const w of wire.materials) materials.push(materialOf(w, textures));
    group = new Group();
    for (const w of wire.meshes) {
      const geometry = new BufferGeometry();
      for (const a of w.attributes) geometry.setAttribute(a.name, new BufferAttribute(a.array, a.itemSize, a.normalized));
      if (w.index) geometry.setIndex(new BufferAttribute(w.index, 1));
      const material = materials[w.material];
      let mesh: Mesh;
      if (w.instances) {
        const instanced = new InstancedMesh(geometry, material, w.instances.length / 16);
        instanced.instanceMatrix = new InstancedBufferAttribute(w.instances, 16);
        mesh = instanced;
      } else {
        mesh = new Mesh(geometry, material);
      }
      mesh.matrix.fromArray(w.matrix);
      mesh.matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
      group.add(mesh);
    }
    const object: Object3D = group;
    const { triangles, vertices } = countGeometry(object);
    return { format: wire.format, object, triangles, vertices, dispose: () => disposeObject(object) };
  } catch (e) {
    cleanup();
    if (e instanceof DOMException || e instanceof ModelError) throw e;
    throw new ModelError("parse_failed", { detail: e instanceof Error ? e.message : String(e) });
  } finally {
    gate.revokeAll();
  }
}
