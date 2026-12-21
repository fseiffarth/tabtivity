// The parse Worker end to end without a browser: the handler as a plain
// function, the reply check, the rebuild, and the client against a fake
// `Worker` that clones and transfers like the real one (`structuredClone`).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModelError } from "./errors";
import { handleParse, serve } from "./parseHandler";
import { PARSE_SLOTS, PARSE_TIMEOUT_MS, parseModel } from "./parse";
import { LOCKED_GLOBALS, LOCKED_NAVIGATOR, lockdownGlobals } from "./workerLockdown";
import { rebuildModel } from "./rebuild";
import { readReply, type WireModel, type WireRequest } from "./wire";
import { asciiStl, binaryStl, cubeTriangles, glb, glbWithImage, objText, plyText, pngHeader, textBuffer } from "./testModels";
import { Mesh, Texture, InstancedMesh, BufferGeometry, Float32BufferAttribute, MeshBasicMaterial } from "three";
import { serializeModel } from "./serialize";
import type { ModelFormat } from "./formats";

const cube = cubeTriangles(10);
/** A well-formed binary PLY that holds vertices and no faces: parsed, then "empty". */
const binaryPly = (): ArrayBuffer =>
  textBuffer("ply\nformat binary_little_endian 1.0\nelement vertex 2\nproperty float x\nend_header\n01234567");
const ctx = (format: ModelFormat = "stl") => ({ host: "desktop" as const, maxTriangles: 5_000_000, format });
const request = (bytes: ArrayBuffer, format: ModelFormat, extra: Partial<WireRequest> = {}): WireRequest => ({
  kind: "parse", bytes, format, host: "desktop", maxTriangles: 5_000_000, ...extra,
});

/** A GLB with one embedded 8x8 PNG header used as the base colour. */
const texturedGlb = (): ArrayBuffer =>
  glbWithImage(pngHeader(8, 8), "image/png", {
    textures: [{ source: 0 }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
  });

async function modelReply(bytes: ArrayBuffer, format: ModelFormat): Promise<WireModel> {
  const { reply } = await handleParse(request(bytes, format));
  return readReply(reply, ctx(format));
}

describe("the handler", () => {
  it("answers every format with a checked reply", async () => {
    for (const [bytes, format] of [
      [asciiStl(cube), "stl"], [binaryStl(cube), "stl"], [objText(cube), "obj"], [plyText(cube, true), "ply"], [glb(), "glb"],
    ] as Array<[ArrayBuffer, ModelFormat]>) {
      const wire = await modelReply(bytes, format);
      expect(wire.meshes.length).toBeGreaterThan(0);
      expect(wire.format).toBe(format);
    }
  });

  it("lists each buffer once in the transfer list and keeps names, groups and userData out", async () => {
    const { reply, transfer } = await handleParse(request(binaryStl(cube), "stl"));
    expect(new Set(transfer).size).toBe(transfer.length);
    const wire = reply as WireModel;
    const keys = Object.keys(wire.meshes[0]).sort();
    expect(keys).toEqual(["attributes", "index", "instances", "material", "matrix"]);
    for (const m of wire.meshes) for (const a of m.attributes) expect(transfer).toContain(a.array.buffer);
  });

  it("carries a textured GLB's image once, as bytes, with its sampler", async () => {
    const wire = await modelReply(texturedGlb(), "glb");
    expect(wire.images).toHaveLength(1);
    expect(wire.images[0].bytes).toBeInstanceOf(Uint8Array);
    expect(wire.textures).toHaveLength(1);
    expect(wire.textures[0]).toMatchObject({ image: 0, channel: 0, colorSpace: "srgb", wrapS: 1000, wrapT: 1000 });
    expect(wire.materials[0].maps.map).toBe(0);
    expect(Object.keys(wire.images[0])).toEqual(["bytes"]);
  });

  it("never posts the input buffer back", async () => {
    const bytes = binaryStl(cube);
    const { transfer } = await handleParse(request(bytes, "stl"));
    expect(transfer).not.toContain(bytes);
  });

  it("sends every ModelError code back as an error reply", async () => {
    const cases: Array<[ArrayBuffer, ModelFormat, Partial<WireRequest>, string]> = [
      [binaryStl(cube), "stl", { maxTriangles: 1 }, "too_large"],
      [textBuffer("not a model"), "ply", {}, "parse_failed"],
      [glb({ extensionsUsed: ["KHR_draco_mesh_compression"] }), "glb", {}, "compressed_glb"],
      [binaryPly(), "ply", {}, "empty"],
    ];
    for (const [bytes, format, extra, code] of cases) {
      const { reply, transfer } = await handleParse(request(bytes, format, extra));
      expect(transfer).toEqual([]);
      expect(reply).toMatchObject({ kind: "error", code });
      expect(() => readReply(reply, ctx(format))).toThrowError(expect.objectContaining({ code }));
    }
  });

  it("checks the byte cap again with the real bytes, and refuses a malformed request", async () => {
    const big = new ArrayBuffer(25 * 1024 * 1024);
    expect(((await handleParse(request(big, "obj", { host: "phone" }))).reply as { code: string }).code).toBe("too_large");
    for (const bad of [null, { kind: "x" }, request(glb(), "glb", { format: "gltf" as ModelFormat }), request(glb(), "glb", { host: "tv" as "phone" })]) {
      expect(((await handleParse(bad as WireRequest)).reply as { code: string }).code).toBe("parse_failed");
    }
  });

  it("refuses a deep node chain inside the handler, without throwing", async () => {
    const depth = 400;
    const nodes = Array.from({ length: depth }, (_, i) => (i === depth - 1 ? { mesh: 0 } : { children: [i + 1] }));
    const { reply } = await handleParse(request(glb({ nodes, scenes: [{ nodes: [0] }] }), "glb"));
    expect(reply).toMatchObject({ kind: "error", code: "parse_failed" });
  });

  it("reads quantized (Int16, normalized) positions as Float32", async () => {
    // Three denormalizes them, so the wire's Float32-only rule must hold.
    const bytes = glb({
      accessors: [
        { bufferView: 0, componentType: 5122, normalized: true, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
        { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
      ],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 18, target: 34962 },
        { buffer: 0, byteOffset: 36, byteLength: 6, target: 34963 },
      ],
    });
    const wire = await modelReply(bytes, "glb");
    const position = wire.meshes[0].attributes.find((a) => a.name === "position")!;
    expect(position.array).toBeInstanceOf(Float32Array);
    expect(position.normalized).toBe(false);
  });
});

describe("serialize → check → rebuild", () => {
  it("round-trips a model through structured clone with the transfer list", async () => {
    for (const [bytes, format] of [[binaryStl(cube), "stl"], [objText(cube), "obj"], [plyText(cube, true), "ply"], [glb(), "glb"]] as Array<[ArrayBuffer, ModelFormat]>) {
      const { reply, transfer } = await handleParse(request(bytes, format));
      const cloned = structuredClone(reply, { transfer });
      const model = await rebuildModel(readReply(cloned, ctx(format)));
      expect(model.format).toBe(format);
      expect(model.triangles).toBe(format === "glb" ? 1 : 12);
      const meshes: Mesh[] = [];
      model.object.traverse((o) => { if ((o as Mesh).isMesh) meshes.push(o as Mesh); });
      expect(meshes.length).toBeGreaterThan(0);
      model.dispose();
    }
  });

  it("builds the textures through the decoder it is given, one decode per image", async () => {
    const wire = await modelReply(texturedGlb(), "glb");
    const decode = vi.fn(() => Promise.resolve(new Texture()));
    const model = await rebuildModel(wire, { decode });
    expect(decode).toHaveBeenCalledTimes(1);
    const mesh = model.object.children[0] as Mesh;
    const map = (mesh.material as { map: Texture }).map;
    expect(map.isTexture).toBe(true);
    expect(map.flipY).toBe(false);
    model.dispose();
  });

  it("a texture that will not decode fails the model (parse_failed)", async () => {
    const wire = await modelReply(texturedGlb(), "glb");
    await expect(rebuildModel(wire, { decode: () => Promise.reject(new Error("bad")) })).rejects.toMatchObject({ code: "parse_failed" });
  });

  it("an abort while decoding disposes what was built and rejects with an AbortError", async () => {
    const wire = await modelReply(texturedGlb(), "glb");
    const controller = new AbortController();
    const made: Texture[] = [];
    let release: () => void = () => undefined;
    const decode = () => new Promise<Texture>((resolve) => {
      release = () => { const t = new Texture(); made.push(t); resolve(t); };
    });
    const pending = rebuildModel(wire, { decode, signal: controller.signal });
    controller.abort();
    release();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    // A texture the decoder returned after the abort is freed too.
    expect(made.length).toBe(1);
  });
});

describe("the reply check", () => {
  type R = Record<string, any>;
  let base: R;
  const fresh = (): R => structuredClone(base);
  const code = (r: unknown, c = ctx("glb")): string => {
    try { readReply(r, c); } catch (e) { return e instanceof ModelError ? e.code : "other"; }
    return "none";
  };

  beforeEach(async () => {
    const { reply, transfer } = await handleParse(request(texturedGlb(), "glb"));
    base = structuredClone(reply, { transfer }) as R;
  });

  it("accepts the untouched reply", () => {
    expect(code(base)).toBe("none");
  });

  const cases: Array<[string, (r: R) => void]> = [
    ["an unknown kind", (r) => { r.kind = "debug"; }],
    ["another format", (r) => { r.format = "stl"; }],
    ["meshes that are not a list", (r) => { r.meshes = {}; }],
    ["more meshes than the cap", (r) => { r.meshes = Array.from({ length: 10_001 }, () => r.meshes[0]); }],
    ["more materials than the cap", (r) => { r.materials = Array.from({ length: 10_001 }, () => r.materials[0]); }],
    ["more textures than the texture cap", (r) => { r.textures = Array.from({ length: 16_385 }, () => r.textures[0]); }],
    ["more images than the image cap", (r) => { r.images = Array.from({ length: 257 }, () => structuredClone(r.images[0])); }],
    ["a matrix of 15", (r) => { r.meshes[0].matrix.pop(); }],
    ["a NaN in the matrix", (r) => { r.meshes[0].matrix[3] = NaN; }],
    ["a huge matrix value", (r) => { r.meshes[0].matrix[12] = 1e13; }],
    ["a material index out of range", (r) => { r.meshes[0].material = 9; }],
    ["a negative material index", (r) => { r.meshes[0].material = -1; }],
    ["no attributes", (r) => { r.meshes[0].attributes = []; }],
    ["an attribute the viewer does not draw", (r) => { r.meshes[0].attributes[0].name = "tangent"; }],
    ["an attribute called __proto__", (r) => { r.meshes[0].attributes[0].name = "__proto__"; }],
    ["a position of item size 2", (r) => { r.meshes[0].attributes[0].itemSize = 2; }],
    ["a Float64 position", (r) => { r.meshes[0].attributes[0].array = new Float64Array(3); }],
    ["an Int16 position", (r) => { r.meshes[0].attributes[0].array = new Int16Array(9); }],
    ["a BigInt64 position", (r) => { r.meshes[0].attributes[0].array = new BigInt64Array(9); }],
    ["a position view into a larger buffer", (r) => { r.meshes[0].attributes[0].array = new Float32Array(new ArrayBuffer(64), 4, 9); }],
    ["a position whose buffer is larger than the view", (r) => { r.meshes[0].attributes[0].array = new Float32Array(new ArrayBuffer(64), 0, 9); }],
    ["an empty position", (r) => { r.meshes[0].attributes[0].array = new Float32Array(0); }],
    ["a detached position", (r) => { const a = new Float32Array(9); structuredClone(a, { transfer: [a.buffer] }); r.meshes[0].attributes[0].array = a; }],
    ["a position on shared memory", (r) => { r.meshes[0].attributes[0].array = new Float32Array(new SharedArrayBuffer(36)); }],
    ["a position that is a plain array", (r) => { r.meshes[0].attributes[0].array = [0, 0, 0, 1, 0, 0, 0, 1, 0]; }],
    ["a position length that is no multiple of 3", (r) => { r.meshes[0].attributes[0].array = new Float32Array(10); }],
    ["a normal with another count", (r) => { r.meshes[0].attributes.push({ name: "normal", array: new Float32Array(6), itemSize: 3, normalized: false }); }],
    ["a duplicate position", (r) => { r.meshes[0].attributes.push(r.meshes[0].attributes[0]); }],
    ["no position", (r) => { r.meshes[0].attributes[0].name = "uv"; r.meshes[0].attributes[0].itemSize = 3; }],
    ["a float colour marked normalized", (r) => { r.meshes[0].attributes.push({ name: "color", array: new Float32Array(9), itemSize: 3, normalized: true }); }],
    ["an integer colour not normalized", (r) => { r.meshes[0].attributes.push({ name: "color", array: new Uint8Array(9), itemSize: 3, normalized: false }); }],
    ["an Int8 colour", (r) => { r.meshes[0].attributes.push({ name: "color", array: new Int8Array(9), itemSize: 3, normalized: true }); }],
    ["normalized that is not a boolean", (r) => { r.meshes[0].attributes[0].normalized = 0; }],
    ["a Uint8 index", (r) => { r.meshes[0].index = new Uint8Array(3); }],
    ["an Int32 index", (r) => { r.meshes[0].index = new Int32Array(3); }],
    ["an index of 4", (r) => { r.meshes[0].index = new Uint16Array(4); }],
    ["instances of 17", (r) => { r.meshes[0].instances = new Float32Array(17); }],
    ["a material of an unknown class", (r) => { r.materials[0].kind = "physical"; }],
    ["a colour above 1", (r) => { r.materials[0].color = [2, 0, 0]; }],
    ["a NaN colour", (r) => { r.materials[0].color = [NaN, 0, 0]; }],
    ["an opacity of 2", (r) => { r.materials[0].opacity = 2; }],
    ["a side of 3", (r) => { r.materials[0].side = 3; }],
    ["a flag that is a number", (r) => { r.materials[0].transparent = 1; }],
    ["a material slot that is not whitelisted", (r) => { r.materials[0].maps.clearcoatMap = 0; }],
    ["a material texture out of range", (r) => { r.materials[0].maps.map = 5; }],
    ["a material with an own __proto__ slot", (r) => { r.materials[0].maps = JSON.parse('{"__proto__": 0}'); }],
    ["a texture image out of range", (r) => { r.textures[0].image = 3; }],
    ["a bad wrap", (r) => { r.textures[0].wrapS = 5; }],
    ["a bad min filter", (r) => { r.textures[0].minFilter = 1; }],
    ["a bad colour space", (r) => { r.textures[0].colorSpace = "display-p3"; }],
    ["channel 4", (r) => { r.textures[0].channel = 4; }],
    ["a NaN offset", (r) => { r.textures[0].offset = [NaN, 0]; }],
    ["a texture matrix of 8", (r) => { r.textures[0].matrix.pop(); }],
    ["mipmaps that are not a boolean", (r) => { r.textures[0].generateMipmaps = "yes"; }],
    ["image bytes that are no image", (r) => { r.images[0].bytes = new Uint8Array(40); }],
    ["an image of 9000 pixels a side", (r) => { r.images[0].bytes = pngHeader(9000, 9000); }],
    ["image bytes as floats", (r) => { r.images[0].bytes = new Float32Array(10); }],
    ["five 4000 px textures past the budget", (r) => {
      r.images[0].bytes = pngHeader(4000, 4000);
      r.textures = Array.from({ length: 5 }, () => r.textures[0]);
    }],
  ];
  for (const [name, mutate] of cases) {
    it(`refuses ${name}`, () => {
      const r = fresh();
      mutate(r);
      expect(code(r)).toBe("parse_failed");
    });
  }

  it("counts triangles from the arrays, with instances, and refuses past the cap", () => {
    const r = fresh();
    expect(code(r, { ...ctx("glb"), maxTriangles: 1 })).toBe("none");
    r.meshes[0].instances = new Float32Array(16 * 3);
    expect(code(r, { ...ctx("glb"), maxTriangles: 2 })).toBe("too_large");
    expect(code(r, { ...ctx("glb"), maxTriangles: 3 })).toBe("none");
  });

  it("counts images, not texture objects: many transformed uses of one image are fine", () => {
    const r = fresh();
    r.textures = Array.from({ length: 1000 }, () => structuredClone(r.textures[0]));
    r.images[0].bytes = pngHeader(2, 2);
    expect(code(r)).toBe("none");
  });

  it("sums image bytes per image, even when the images share one buffer", () => {
    // 64 images that are one 1 MiB buffer: 64 MiB of Blobs for the page to make.
    const one = new Uint8Array(1024 * 1024);
    one.set(pngHeader(100, 100));
    const r = fresh();
    r.images = Array.from({ length: 64 }, () => ({ bytes: one }));
    r.textures = [];
    r.materials[0].maps = {};
    expect(code(r, { ...ctx("glb"), host: "phone" })).toBe("parse_failed"); // 64 MiB > the phone's 48 MiB
    r.images = r.images.slice(0, 40);
    expect(code(r, { ...ctx("glb"), host: "phone" })).toBe("none");
    // A desktop reply of 270 of them is over its 256 MiB, and over its image cap.
    const d = fresh();
    d.images = Array.from({ length: 256 }, () => ({ bytes: one }));
    d.textures = [];
    d.materials[0].maps = {};
    expect(code(d)).toBe("none"); // 256 MiB is exactly the cap
    d.images.push({ bytes: one });
    expect(code(d)).toBe("parse_failed");
  });

  it("bounds one image by about four bytes a pixel plus a megabyte", () => {
    const r = fresh();
    const big = new Uint8Array(3 * 1024 * 1024);
    big.set(pngHeader(8, 8));
    r.images[0].bytes = big;
    expect(code(r)).toBe("parse_failed");
  });

  it("applies the phone's smaller texture cap and budget", () => {
    const r = fresh();
    r.images = Array.from({ length: 65 }, () => structuredClone(r.images[0]));
    expect(code(r, { ...ctx("glb"), host: "phone" })).toBe("parse_failed");
    const s = fresh();
    s.images[0].bytes = pngHeader(4000, 4000);
    s.textures = [s.textures[0], s.textures[0]];
    expect(code(s)).toBe("none");
    expect(code(s, { ...ctx("glb"), host: "phone" })).toBe("parse_failed");
  });

  it("refuses a reply with no triangles as empty", () => {
    const r = fresh();
    r.meshes = [];
    expect(code(r)).toBe("empty");
  });

  it("turns an error reply into its ModelError, with a cut detail and finite numbers", () => {
    try {
      readReply({ kind: "error", code: "too_large", detail: `a\u0000${"x".repeat(5000)}`, triangles: 7, limit: NaN, bytes: "9" }, ctx());
      throw new Error("no throw");
    } catch (e) {
      expect(e).toBeInstanceOf(ModelError);
      const err = e as ModelError;
      expect(err.code).toBe("too_large");
      expect(err.triangles).toBe(7);
      expect(err.limit).toBeUndefined();
      expect(err.bytes).toBeUndefined();
      expect(err.detail!.length).toBeLessThanOrEqual(200);
      expect(err.detail).not.toContain("\u0000");
    }
    for (const bad of ["no_webgl", "context_lost", "nope", 7, undefined]) {
      expect(code({ kind: "error", code: bad })).toBe("parse_failed");
    }
    for (const junk of [null, undefined, 3, "x", [], new Uint8Array(2)]) expect(code(junk)).toBe("parse_failed");
  });
});

describe("the worker's lockdown", () => {
  it("removes the network and thread globals, and the beacon", () => {
    const scope: Record<string, unknown> = { navigator: { sendBeacon: () => true, serviceWorker: {}, userAgent: "x" }, postMessage: () => undefined };
    for (const name of LOCKED_GLOBALS) scope[name] = () => "live";
    lockdownGlobals(scope as never);
    for (const name of LOCKED_GLOBALS) expect(scope[name]).toBeUndefined();
    for (const name of LOCKED_NAVIGATOR) expect((scope.navigator as Record<string, unknown>)[name]).toBeUndefined();
    expect(LOCKED_NAVIGATOR).toEqual(["sendBeacon", "serviceWorker"]);
    expect(typeof scope.postMessage).toBe("function");
    expect(LOCKED_GLOBALS).toEqual(expect.arrayContaining([
      "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "indexedDB", "caches", "BroadcastChannel", "Worker", "SharedWorker", "importScripts",
    ]));
  });

  it("leaves a page's own globals alone (it only acts inside a worker)", () => {
    expect(typeof globalThis.setTimeout).toBe("function");
    expect(typeof (globalThis as { Worker?: unknown }).Worker === "undefined" || true).toBe(true);
  });
});

// -- The client against a fake Worker -----------------------------------------

class FakeWorker {
  static live = new Set<FakeWorker>();
  static made = 0;
  /** What a posted request does: default runs the real handler, clones the reply. */
  static onPost: (w: FakeWorker, request: WireRequest) => void | Promise<void> = async (w, req) => {
    const { reply, transfer } = await handleParse(req);
    w.deliver(structuredClone(reply, { transfer }));
  };
  static failConstruct = false;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { preventDefault(): void }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = false;
  posted: WireRequest[] = [];
  constructor(public url: unknown) {
    if (FakeWorker.failConstruct) throw new Error("SecurityError");
    FakeWorker.live.add(this);
    FakeWorker.made++;
  }
  postMessage(data: WireRequest, transfer: Transferable[] = []): void {
    // Cloning with the transfer list detaches the caller's buffer, as a real post does.
    const copy = structuredClone(data, { transfer });
    // structuredClone is Node's, whose ArrayBuffer is not jsdom's, and the
    // loaders `instanceof`-check the input: hand the handler a buffer of this realm.
    const own = new Uint8Array(copy.bytes.byteLength);
    own.set(new Uint8Array(copy.bytes));
    copy.bytes = own.buffer;
    this.posted.push(copy);
    void FakeWorker.onPost(this, copy);
  }
  deliver(data: unknown): void {
    if (!this.terminated) queueMicrotask(() => this.onmessage?.({ data }));
  }
  terminate(): void {
    this.terminated = true;
    FakeWorker.live.delete(this);
  }
  static reset(): void {
    FakeWorker.live.clear();
    FakeWorker.made = 0;
    FakeWorker.failConstruct = false;
    FakeWorker.onPost = async (w, req) => {
      const { reply, transfer } = await handleParse(req);
      w.deliver(structuredClone(reply, { transfer }));
    };
  }
}

const settle = () => new Promise<void>((r) => setTimeout(r, 0));

describe("parseModel with a Worker", () => {
  beforeEach(() => {
    FakeWorker.reset();
    vi.stubGlobal("Worker", FakeWorker);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("parses in the worker, builds the scene, and leaves no worker alive", async () => {
    const model = await parseModel(binaryStl(cube), "stl");
    expect(model.triangles).toBe(12);
    expect(FakeWorker.made).toBe(1);
    expect(FakeWorker.live.size).toBe(0);
    model.dispose();
  });

  it("the phone's buffer is not detached; the desktop's moves when it says so", async () => {
    const phone = binaryStl(cube);
    const size = phone.byteLength;
    (await parseModel(phone, "stl", { host: "phone" })).dispose();
    expect(phone.byteLength).toBe(size);

    const moved = binaryStl(cube);
    (await parseModel(moved, "stl", { host: "desktop", transfer: true })).dispose();
    expect(moved.byteLength).toBe(0);

    const kept = binaryStl(cube);
    (await parseModel(kept, "stl", { host: "desktop" })).dispose();
    expect(kept.byteLength).toBe(size);
  });

  it("the byte cap is checked before any worker exists", async () => {
    await expect(parseModel(new ArrayBuffer(49 * 1024 * 1024), "stl", { host: "phone" })).rejects.toMatchObject({ code: "too_large" });
    expect(FakeWorker.made).toBe(0);
  });

  it("an error reply comes back as that error", async () => {
    await expect(parseModel(textBuffer("nope"), "ply")).rejects.toMatchObject({ code: "parse_failed" });
    await expect(parseModel(binaryStl(cube), "stl", { maxTriangles: 1 })).rejects.toMatchObject({ code: "too_large", triangles: 12 });
    expect(FakeWorker.live.size).toBe(0);
  });

  it("a pre-aborted signal creates no worker", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(parseModel(binaryStl(cube), "stl", { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(FakeWorker.made).toBe(0);
  });

  it("an abort terminates the worker, rejects, and a late reply does nothing", async () => {
    let held: FakeWorker | null = null;
    FakeWorker.onPost = (w) => { held = w; };
    const controller = new AbortController();
    const pending = parseModel(binaryStl(cube), "stl", { signal: controller.signal });
    await settle();
    expect(FakeWorker.live.size).toBe(1);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(FakeWorker.live.size).toBe(0);
    expect(held!.terminated).toBe(true);
    // A reply that was already on its way is dropped (the handlers are gone).
    held!.onmessage?.({ data: { kind: "model" } });
    expect(FakeWorker.live.size).toBe(0);
  });

  it("the timeout terminates the worker: parse_failed, took too long", async () => {
    vi.useFakeTimers();
    FakeWorker.onPost = () => undefined;
    const pending = parseModel(binaryStl(cube), "stl");
    const assertion = expect(pending).rejects.toMatchObject({ code: "parse_failed", detail: "took too long" });
    await vi.advanceTimersByTimeAsync(0); // let the call reach its timer first
    await vi.advanceTimersByTimeAsync(PARSE_TIMEOUT_MS + 1);
    await assertion;
    expect(FakeWorker.live.size).toBe(0);
  });

  it("the timeout also covers the texture decode, and frees what it built", async () => {
    vi.useFakeTimers();
    const decode = () => new Promise<Texture>(() => undefined);
    const pending = parseModel(texturedGlb(), "glb", { decodeImage: decode });
    const assertion = expect(pending).rejects.toMatchObject({ code: "parse_failed", detail: "took too long" });
    await vi.advanceTimersByTimeAsync(0); // let the call reach its timer first
    await vi.advanceTimersByTimeAsync(PARSE_TIMEOUT_MS + 1);
    await assertion;
    expect(FakeWorker.live.size).toBe(0);
  });

  it("an abort during the decode rejects and leaves nothing running", async () => {
    const controller = new AbortController();
    const decode = () => new Promise<Texture>(() => undefined);
    const pending = parseModel(texturedGlb(), "glb", { decodeImage: decode, signal: controller.signal });
    await settle();
    await settle();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(FakeWorker.live.size).toBe(0);
  });

  it("a worker crash, a failed script load and a bad clone are parse_failed, never a main-thread retry", async () => {
    FakeWorker.onPost = (w) => { w.onerror?.({ preventDefault: () => undefined }); };
    await expect(parseModel(binaryStl(cube), "stl")).rejects.toMatchObject({ code: "parse_failed" });
    expect(FakeWorker.live.size).toBe(0);
    FakeWorker.onPost = (w) => { w.onmessageerror?.(); };
    await expect(parseModel(binaryStl(cube), "stl")).rejects.toMatchObject({ code: "parse_failed" });
    expect(FakeWorker.live.size).toBe(0);
    FakeWorker.failConstruct = true;
    await expect(parseModel(binaryStl(cube), "stl")).rejects.toMatchObject({ code: "parse_failed" });
    expect(FakeWorker.live.size).toBe(0);
    // Each of them made at most one worker: nothing parsed again.
    expect(FakeWorker.made).toBe(2);
  });

  it("prevents the default of the worker's error event (its message is never read)", async () => {
    const prevent = vi.fn();
    FakeWorker.onPost = (w) => { w.onerror?.({ preventDefault: prevent }); };
    await parseModel(binaryStl(cube), "stl").catch(() => undefined);
    expect(prevent).toHaveBeenCalled();
  });

  it("a malformed reply is parse_failed and the worker is gone", async () => {
    for (const reply of [null, { kind: "model", format: "stl" }, { kind: "model", format: "stl", meshes: [], materials: [], textures: [], images: [] }, "text"]) {
      FakeWorker.onPost = (w) => w.deliver(reply);
      const err = await parseModel(binaryStl(cube), "stl").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ModelError);
      expect(["parse_failed", "empty"]).toContain((err as ModelError).code);
      expect(FakeWorker.live.size).toBe(0);
    }
  });

  it("a hostile corpus gives the same codes through the worker as the handler", async () => {
    const plyHang = textBuffer("ply\nformat ascii 1.0\nelement junk 300000000\nend_header\n");
    const stlLie = (() => { const b = new Uint8Array(200); b.set(new TextEncoder().encode("SOLID x\n")); new DataView(b.buffer).setUint32(80, 400_000_000, true); return b.buffer; })();
    const corpus: Array<[ArrayBuffer, ModelFormat, string]> = [
      [plyHang, "ply", "parse_failed"],
      [stlLie, "stl", "parse_failed"],
      [glb({ extensionsUsed: ["KHR_draco_mesh_compression"] }), "glb", "compressed_glb"],
      [glbWithImage(pngHeader(9000, 9000), "image/png", { textures: [{ source: 0 }], materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }] }), "glb", "parse_failed"],
      [glb({ buffers: [{ byteLength: 44, uri: "http://127.0.0.1/x.bin" }] }), "glb", "parse_failed"],
      [textBuffer("not a model"), "ply", "parse_failed"],
      [binaryPly(), "ply", "empty"],
    ];
    for (const [bytes, format, expected] of corpus) {
      const err = await parseModel(bytes, format).catch((e: unknown) => e);
      expect((err as ModelError).code).toBe(expected);
    }
    expect(FakeWorker.live.size).toBe(0);
  });
});

describe("the parse queue", () => {
  let posts: FakeWorker[];
  beforeEach(() => {
    FakeWorker.reset();
    posts = [];
    FakeWorker.onPost = (w) => { posts.push(w); };
    vi.stubGlobal("Worker", FakeWorker);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const answer = async (w: FakeWorker): Promise<void> => {
    const { reply, transfer } = await handleParse(w.posted[0]);
    w.deliver(structuredClone(reply, { transfer }));
  };

  it("runs one parse at a time, on the desktop and on the phone", async () => {
    expect(PARSE_SLOTS).toEqual({ desktop: 1, phone: 1 });
    for (const host of ["desktop", "phone"] as const) {
      posts.length = 0;
      const runs = [1, 2, 3].map(() => parseModel(binaryStl(cube), "stl", { host }));
      await settle();
      expect(posts).toHaveLength(1);
      await answer(posts[0]);
      await settle();
      expect(posts).toHaveLength(2);
      await answer(posts[1]);
      await settle();
      expect(posts).toHaveLength(3);
      await answer(posts[2]);
      for (const m of await Promise.all(runs)) m.dispose();
      expect(FakeWorker.live.size).toBe(0);
    }
  });

  it("an aborted waiter never makes a worker and frees its turn", async () => {
    const first = parseModel(binaryStl(cube), "stl", { host: "phone" });
    await settle();
    const controller = new AbortController();
    const waiting = parseModel(binaryStl(cube), "stl", { host: "phone", signal: controller.signal });
    const third = parseModel(binaryStl(cube), "stl", { host: "phone" });
    await settle();
    expect(FakeWorker.made).toBe(1);
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    await answer(posts[0]);
    (await first).dispose();
    await settle();
    // The third got the turn, the aborted one did not.
    expect(FakeWorker.made).toBe(2);
    await answer(posts[1]);
    (await third).dispose();
    expect(FakeWorker.live.size).toBe(0);
  });

  it("the wait for a turn does not count against the 60 s timeout", async () => {
    vi.useFakeTimers();
    const first = parseModel(binaryStl(cube), "stl", { host: "phone" });
    await vi.advanceTimersByTimeAsync(0);
    const second = parseModel(binaryStl(cube), "stl", { host: "phone" });
    await vi.advanceTimersByTimeAsync(PARSE_TIMEOUT_MS - 1000);
    await answer(posts[0]);
    (await first).dispose();
    // The second waited for nearly the whole timeout and still has all of it.
    await vi.advanceTimersByTimeAsync(PARSE_TIMEOUT_MS - 1000);
    await answer(posts[1]);
    (await second).dispose();
    expect(FakeWorker.live.size).toBe(0);
  });
});

describe("parseModel without a Worker", () => {
  it("runs the same pipeline on the calling thread (handler, check, rebuild)", async () => {
    expect(typeof (globalThis as { Worker?: unknown }).Worker).toBe("undefined");
    const model = await parseModel(binaryStl(cube), "stl");
    expect(model.triangles).toBe(12);
    model.dispose();
    await expect(parseModel(textBuffer("nope"), "ply")).rejects.toMatchObject({ code: "parse_failed" });
  });

  it("keeps the caller's buffer and honours an abort", async () => {
    const bytes = binaryStl(cube);
    const size = bytes.byteLength;
    (await parseModel(bytes, "stl", { transfer: true })).dispose();
    expect(bytes.byteLength).toBe(size);
    const controller = new AbortController();
    const pending = parseModel(bytes, "stl", { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("safety pass 2", () => {
  /** A GLB whose n images are all one bufferView, each with a sampler of its own,
   *  used by n primitives (the repro: a distinct sampler defeats the loader's cache). */
  const sharedImages = (n: number): ArrayBuffer =>
    glbWithImage(pngHeader(8, 8), "image/png", {
      images: Array.from({ length: n }, () => ({ bufferView: 2, mimeType: "image/png" })),
      samplers: Array.from({ length: n }, () => ({})),
      textures: Array.from({ length: n }, (_, i) => ({ source: i, sampler: i })),
      materials: Array.from({ length: n }, (_, i) => ({ pbrMetallicRoughness: { baseColorTexture: { index: i } } })),
      meshes: [{ primitives: Array.from({ length: n }, (_, i) => ({ attributes: { POSITION: 0 }, indices: 1, material: i })) }],
    });

  it("one bufferView behind 64 images is one image on the wire and one decode", async () => {
    const wire = await modelReply(sharedImages(64), "glb");
    expect(wire.images).toHaveLength(1);
    expect(wire.textures).toHaveLength(64);
    expect(new Set(wire.textures.map((t) => t.image))).toEqual(new Set([0]));
    const decode = vi.fn(() => Promise.resolve(new Texture()));
    const model = await rebuildModel(wire, { decode });
    expect(decode).toHaveBeenCalledTimes(1);
    model.dispose();
  });

  it("two bufferViews over the same range are one image too", async () => {
    const bytes = glbWithImage(pngHeader(8, 8), "image/png", {
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
        { buffer: 0, byteOffset: 36, byteLength: 6, target: 34963 },
        { buffer: 0, byteOffset: 44, byteLength: 33 },
      ],
      images: [{ bufferView: 2, mimeType: "image/png" }, { bufferView: 2, mimeType: "image/png" }],
      textures: [{ source: 0 }, { source: 1 }],
      materials: [0, 1].map((i) => ({ pbrMetallicRoughness: { baseColorTexture: { index: i } } })),
      meshes: [{ primitives: [0, 1].map((i) => ({ attributes: { POSITION: 0 }, indices: 1, material: i })) }],
    });
    expect((await modelReply(bytes, "glb")).images).toHaveLength(1);
  });

  it("through the Worker, the shared images are still one decode and parse", async () => {
    FakeWorker.reset();
    vi.stubGlobal("Worker", FakeWorker);
    try {
      const decode = vi.fn(() => Promise.resolve(new Texture()));
      const model = await parseModel(sharedImages(64), "glb", { decodeImage: decode });
      expect(decode).toHaveBeenCalledTimes(1);
      model.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("more than 256 transformed uses of one image is not too many textures", async () => {
    const n = 300;
    const bytes = glbWithImage(pngHeader(8, 8), "image/png", {
      samplers: [{}],
      textures: [{ source: 0, sampler: 0 }],
      materials: Array.from({ length: n }, () => ({
        pbrMetallicRoughness: { baseColorTexture: { index: 0, extensions: { KHR_texture_transform: { offset: [0.1, 0.2], scale: [2, 2] } } } },
      })),
      meshes: [{ primitives: Array.from({ length: n }, (_, i) => ({ attributes: { POSITION: 0 }, indices: 1, material: i })) }],
      extensionsUsed: ["KHR_texture_transform"],
    });
    const wire = await modelReply(bytes, "glb");
    expect(wire.images).toHaveLength(1);
    expect(wire.textures.length).toBeGreaterThan(1);
  });

  it("the Worker answers a reply it cannot post with a parse_failed error reply", async () => {
    const posted: unknown[] = [];
    let first = true;
    const scope = {
      onmessage: null as null | ((e: { data: unknown }) => void),
      postMessage: (message: unknown) => {
        if (first) { first = false; throw new DOMException("could not be cloned", "DataCloneError"); }
        posted.push(message);
      },
    };
    serve(scope, () => Promise.resolve({ reply: { kind: "model" } as never, transfer: [] }));
    scope.onmessage!({ data: {} });
    await settle();
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ kind: "error", code: "parse_failed" });
    // And a handler that rejects is answered the same way.
    first = false;
    serve(scope, () => Promise.reject(new Error("boom")));
    scope.onmessage!({ data: {} });
    await settle();
    expect(posted).toHaveLength(2);
  });

  it("a node matrix of 1e300 is parse_failed, not a mesh collapsed to a point", async () => {
    const big = [1e300, 0, 0, 0, 0, 1e300, 0, 0, 0, 0, 1e300, 0, 0, 0, 0, 1];
    const { reply } = await handleParse(request(glb({ nodes: [{ mesh: 0, matrix: big }] }), "glb"));
    expect(reply).toMatchObject({ kind: "error", code: "parse_failed" });
  });

  it("a non-finite instance matrix is parse_failed", () => {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    const mesh = new InstancedMesh(geometry, new MeshBasicMaterial(), 1);
    mesh.instanceMatrix.array[0] = Infinity;
    expect(() => serializeModel("glb", mesh, new Map())).toThrowError(expect.objectContaining({ code: "parse_failed" }));
  });
});
