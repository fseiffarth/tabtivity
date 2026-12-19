// What a parsed model is made of, and the helpers every side of the parse
// shares: the neutral material, counts, disposal, and the gate that keeps the
// texture decoder from fetching anything. Imports `three` core and one
// texture loader, never a model loader (those live in `loaders.ts`, which only
// the worker bundle, or the no-Worker fallback, loads).

import {
  BufferGeometry,
  LoadingManager,
  Material,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  TextureLoader,
  type Texture,
} from "three";
import { ModelError } from "./errors";
import type { ModelFormat } from "./formats";

export interface ParsedModel {
  format: ModelFormat;
  /** The scene graph. Owned by the model until a stage `show`s it. */
  object: Object3D;
  triangles: number;
  vertices: number;
  /** Frees geometry, materials and textures. For a model that is never shown;
   *  `ModelStage.show` takes ownership (and frees it itself). */
  dispose(): void;
}

/** The neutral material the stage recolours (`userData.neutral`). */
export function neutralMaterial(color = "#b8bcc4"): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.05 });
  m.userData.neutral = true;
  return m;
}

export function triangleCount(geometry: BufferGeometry): number {
  const n = geometry.index ? geometry.index.count : (geometry.getAttribute("position")?.count ?? 0);
  return Math.floor(n / 3);
}

/** Triangles and vertices of everything drawable under `root`, an instanced
 *  mesh counted once per instance. Iterative: a hostile scene can be deep. */
export function countGeometry(root: Object3D): { triangles: number; vertices: number } {
  let triangles = 0;
  let vertices = 0;
  const stack: Object3D[] = [root];
  while (stack.length) {
    const o = stack.pop()!;
    const mesh = o as Mesh & { isInstancedMesh?: boolean; count?: number };
    if (mesh.isMesh) {
      const times = mesh.isInstancedMesh ? (mesh.count ?? 1) : 1;
      triangles += triangleCount(mesh.geometry) * times;
      vertices += (mesh.geometry.getAttribute("position")?.count ?? 0) * times;
    }
    for (const c of o.children) stack.push(c);
  }
  return { triangles, vertices };
}

/** Free every geometry, material and texture under `root`. */
export function disposeObject(root: Object3D): void {
  const seen = new Set<unknown>();
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (mesh.geometry && !seen.has(mesh.geometry)) {
      seen.add(mesh.geometry);
      mesh.geometry.dispose();
    }
    const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const m of mats) disposeMaterial(m, seen);
  });
}

export function disposeMaterial(m: Material, seen: Set<unknown> = new Set()): void {
  if (seen.has(m)) return;
  seen.add(m);
  for (const value of Object.values(m)) {
    const tex = value as Texture | null;
    if (tex && (tex as { isTexture?: boolean }).isTexture && !seen.has(tex)) {
      seen.add(tex);
      // A decoded image bitmap holds memory outside the GL context.
      (tex.image as { close?: () => void } | null)?.close?.();
      tex.dispose();
    }
  }
  m.dispose();
}

/** Where a GLB's embedded images may come from: only blob URLs the core's own
 *  texture loader registered. The manager is the backstop for everything the
 *  stock loader might still try (a buffer, a texture by name, an extension's
 *  own request): it throws, never returns a URL to fetch (and never ''). */
export class BlobGate {
  private readonly allowed = new Set<string>();
  readonly manager: LoadingManager;

  constructor() {
    this.manager = new LoadingManager();
    this.manager.setURLModifier((url) => {
      if (this.allowed.has(url)) return url;
      throw new ModelError("parse_failed", { detail: "the file asks for an external resource" });
    });
  }

  allow(url: string): void {
    this.allowed.add(url);
  }

  /** Revoke every blob URL the loader made (it revokes its own after a load;
   *  this covers a parse that stopped half way). */
  revokeAll(): void {
    if (typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
    for (const url of this.allowed) URL.revokeObjectURL(url);
    this.allowed.clear();
  }
}

/** A texture loader for the images GLTFLoader pulls out of a GLB's bufferViews
 *  as blob URLs. The stock one (an `ImageBitmapLoader`) `fetch()`es that URL,
 *  which the pages' `connect-src` does not allow; an `<img>` is covered by
 *  `img-src blob:`. Anything but a blob URL is refused. */
export class BlobTextureLoader {
  readonly isBlobTextureLoader = true;
  private readonly inner: TextureLoader;

  constructor(private readonly gate: BlobGate) {
    this.inner = new TextureLoader(gate.manager);
  }

  // GLTFLoader configures its loader through these; nothing to configure.
  setCrossOrigin(): this { return this; }
  setWithCredentials(): this { return this; }
  setRequestHeader(): this { return this; }
  setPriority(): this { return this; }
  setCache(): this { return this; }

  load(
    url: string,
    onLoad: (texture: Texture) => void,
    _onProgress?: unknown,
    onError?: (e: unknown) => void,
  ): void {
    if (!url.startsWith("blob:")) {
      onError?.(new ModelError("parse_failed", { detail: "the file asks for an external resource" }));
      return;
    }
    this.gate.allow(url);
    this.inner.load(url, onLoad, undefined, onError);
  }
}
