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
import { MAP_SLOTS, type WireImage, type WireMaterial, type WireModel, type WireTexture } from "./wire";

/** Decode one encoded image to a texture, or null when it will not decode.
 *  The default goes through the gate's blob loader (`<img>`); tests pass their own. */
export type ImageDecoder = (image: WireImage, gate: BlobGate) => Promise<Texture | null>;

export const decodeWithImg: ImageDecoder = (image, gate) => {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return Promise.resolve(null);
  return new Promise((resolve) => {
    let url: string;
    try {
      url = URL.createObjectURL(new Blob([image.bytes as BlobPart], { type: image.mime }));
    } catch {
      resolve(null);
      return;
    }
    new BlobTextureLoader(gate).load(url, resolve, undefined, () => resolve(null));
  });
};

export interface RebuildOptions {
  signal?: AbortSignal;
  decode?: ImageDecoder;
}

function abortError(): DOMException {
  return new DOMException("The model load was cancelled", "AbortError");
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
  const materials: Material[] = [];
  let group: Group | null = null;
  const cleanup = (): void => {
    if (group) disposeObject(group);
    for (const m of materials) disposeMaterial(m);
    for (const t of textures) t?.dispose();
  };
  try {
    if (signal?.aborted) throw abortError();
    // Decode each image once, then one texture per (image, sampler) entry.
    const used = new Set(wire.textures.map((t) => t.image));
    const decoded = new Map<number, Texture | null>();
    await Promise.all([...used].map(async (i) => {
      decoded.set(i, await decode(wire.images[i], gate).catch(() => null));
    }));
    const taken = new Set<number>();
    for (const t of wire.textures) {
      const base = decoded.get(t.image) ?? null;
      if (!base) { textures.push(null); continue; }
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
      for (const g of w.groups) geometry.addGroup(g.start, g.count, g.materialIndex);
      const own = w.materials.map((i) => materials[i]);
      const material = w.multi ? own : own[0];
      let mesh: Mesh;
      if (w.instances) {
        const instanced = new InstancedMesh(geometry, material, w.instances.length / 16);
        instanced.instanceMatrix = new InstancedBufferAttribute(w.instances, 16);
        mesh = instanced;
      } else {
        mesh = new Mesh(geometry, material);
      }
      mesh.name = w.name;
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
