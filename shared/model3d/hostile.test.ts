// A model file is attacker-controlled input. These tests feed the core files
// built to make a loader allocate, spin, fetch or overflow, and check the
// refusal comes from our checks, before the loader and with a ModelError.
import { describe, expect, it, vi } from "vitest";
import { ModelError, cleanDetail } from "./errors";
import { isAsciiModel, modelByteCap, modelTriangleCap } from "./limits";
import { createGltfLoader } from "./loaders";
import { parseModel } from "./parse";
import { BlobGate, BlobTextureLoader } from "./scene";
import { sniffImageSize } from "./preflight";
import { asciiStl, binaryStl, cubeTriangles, glb, glbWithImage, objText, pngHeader, textBuffer } from "./testModels";

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof ModelError ? e.code : `other:${String(e)}`;
  }
  return "none";
}

const plyHead = (lines: string[]): string => ["ply", ...lines, "end_header", ""].join("\n");
const ply = (lines: string[], body = ""): ArrayBuffer => textBuffer(plyHead(lines) + body);

describe("PLY header", () => {
  const ok = ["format ascii 1.0", "element vertex 3", "property float x", "property float y", "property float z", "element face 1", "property list uchar int vertex_indices"];
  const body = "0 0 0\n1 0 0\n0 1 0\n3 0 1 2\n";

  it("reads a well-formed ASCII PLY", async () => {
    expect((await parseModel(ply(ok, body), "ply")).triangles).toBe(1);
  });

  it("refuses an element with no properties (it would spin the loader)", async () => {
    const t0 = Date.now();
    const bytes = ply(["format ascii 1.0", "element junk 300000000"]);
    expect(bytes.byteLength).toBeLessThan(100);
    expect(await codeOf(parseModel(bytes, "ply"))).toBe("parse_failed");
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("refuses counts the body cannot hold, ASCII and binary", async () => {
    const asciiLie = ply(["format ascii 1.0", "element vertex 1000", "property float x", "property float y", "property float z"], "0 0 0\n");
    expect(await codeOf(parseModel(asciiLie, "ply"))).toBe("parse_failed");
    const binLie = ply(["format binary_little_endian 1.0", "element vertex 100", "property float x", "property float y", "property float z"], "0123456789");
    expect(await codeOf(parseModel(binLie, "ply"))).toBe("parse_failed");
    // The same header with the bytes it declares is read as far as the checks go.
    const enough = ply(["format binary_little_endian 1.0", "element vertex 2", "property float x"], "01234567");
    expect(await codeOf(parseModel(enough, "ply"))).toBe("empty");
  });

  it("refuses an unknown format, a bad list count type and stray header lines", async () => {
    const lines = (format: string, prop: string) => [format, "element vertex 1", "property float x", "element face 1", prop];
    expect(await codeOf(parseModel(ply(lines("format ebcdic 1.0", "property list uchar int i"), "0\n3 0 0 0\n"), "ply"))).toBe("parse_failed");
    expect(await codeOf(parseModel(ply(lines("format ascii 2.0", "property list uchar int i"), "0\n3 0 0 0\n"), "ply"))).toBe("parse_failed");
    expect(await codeOf(parseModel(ply(lines("format ascii 1.0", "property list float int i"), "0\n3 0 0 0\n"), "ply"))).toBe("parse_failed");
    expect(await codeOf(parseModel(ply(lines("format ascii 1.0", "property list uchar widget i"), "0\n3 0 0 0\n"), "ply"))).toBe("parse_failed");
    expect(await codeOf(parseModel(ply(["format ascii 1.0", "frobnicate 1"], ""), "ply"))).toBe("parse_failed");
    expect(await codeOf(parseModel(ply(["element vertex 1", "property float x"], "0\n"), "ply"))).toBe("parse_failed");
  });

  it("refuses a face that points past the vertices", async () => {
    const bad = ply(ok, "0 0 0\n1 0 0\n0 1 0\n3 0 1 99\n");
    expect(await codeOf(parseModel(bad, "ply"))).toBe("parse_failed");
  });

  it("refuses coordinates that are not numbers", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const nan = ply(ok, "nan 0 0\n1 0 0\n0 1 0\n3 0 1 2\n");
    expect(await codeOf(parseModel(nan, "ply"))).toBe("parse_failed");
    const stl = binaryStl(cubeTriangles());
    new DataView(stl).setFloat32(84 + 12, Number.POSITIVE_INFINITY, true);
    expect(await codeOf(parseModel(stl, "stl"))).toBe("parse_failed");
    spy.mockRestore();
  });
});

describe("image sizes", () => {
  it("reads a PNG header", () => {
    expect(sniffImageSize(pngHeader(640, 480))).toEqual({ width: 640, height: 480 });
  });

  it("reads a JPEG start-of-frame after other segments", () => {
    const b = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, 0, 0, 0]);
    expect(sniffImageSize(b)).toEqual({ width: 640, height: 480 });
  });

  it("reads WebP lossy, lossless and extended headers", () => {
    const riff = (kind: string, size: number) => {
      const b = new Uint8Array(40);
      b.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
      b.set(new TextEncoder().encode(kind), 12);
      b[16] = size;
      return b;
    };
    const lossy = riff("VP8 ", 20);
    lossy.set([0x9d, 0x01, 0x2a, 0x80, 0x02, 0xe0, 0x01], 23);
    expect(sniffImageSize(lossy)).toEqual({ width: 640, height: 480 });
    const lossless = riff("VP8L", 20);
    lossless[20] = 0x2f;
    new DataView(lossless.buffer).setUint32(21, 639 | (479 << 14), true);
    expect(sniffImageSize(lossless)).toEqual({ width: 640, height: 480 });
    const ext = riff("VP8X", 10);
    ext.set([0x7f, 0x02, 0x00, 0xdf, 0x01, 0x00], 24);
    expect(sniffImageSize(ext)).toEqual({ width: 640, height: 480 });
  });

  it("returns null for anything else", () => {
    expect(sniffImageSize(new Uint8Array(64))).toBeNull();
    expect(sniffImageSize(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
  });
});

describe("GLB bounds", () => {
  it("accepts a small embedded PNG", async () => {
    expect((await parseModel(glbWithImage(pngHeader(256, 256)), "glb")).triangles).toBe(1);
  });

  it("refuses an image over 8192 on a side, 16 Mpx, or 64 Mpx in all", async () => {
    expect(await codeOf(parseModel(glbWithImage(pngHeader(9000, 10)), "glb"))).toBe("parse_failed");
    expect(await codeOf(parseModel(glbWithImage(pngHeader(5000, 5000)), "glb"))).toBe("parse_failed");
    const png = pngHeader(4000, 4000);
    const views = [0, 1, 2, 3, 4].map((i) => (i < 2 ? { buffer: 0, byteOffset: i * 36, byteLength: i ? 6 : 36 } : { buffer: 0, byteOffset: 44, byteLength: png.length }));
    const many = glb({ bufferViews: views, images: [2, 3, 4].map((bufferView) => ({ bufferView, mimeType: "image/png" })).concat([{ bufferView: 2, mimeType: "image/png" }, { bufferView: 3, mimeType: "image/png" }]) }, png);
    expect(await codeOf(parseModel(many, "glb"))).toBe("parse_failed");
  });

  it("refuses an image format it cannot read, or a header it cannot sniff", async () => {
    expect(await codeOf(parseModel(glbWithImage(pngHeader(8, 8), "image/ktx2"), "glb"))).toBe("parse_failed");
    expect(await codeOf(parseModel(glbWithImage(pngHeader(8, 8), "image/avif"), "glb"))).toBe("parse_failed");
    expect(await codeOf(parseModel(glbWithImage(new Uint8Array(40), "image/png"), "glb"))).toBe("parse_failed");
  });

  it("refuses an accessor with no data, or one that runs past its view", async () => {
    const accessors = (second: Record<string, unknown>) => [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
      second,
    ];
    expect(await codeOf(parseModel(glb({ accessors: accessors({ componentType: 5123, count: 3, type: "SCALAR" }) }), "glb"))).toBe("parse_failed");
    expect(await codeOf(parseModel(glb({ accessors: accessors({ bufferView: 1, componentType: 5123, count: 1000, type: "SCALAR" }) }), "glb"))).toBe("parse_failed");
    expect(await codeOf(parseModel(glb({ accessors: accessors({ bufferView: 1, componentType: 9999, count: 3, type: "SCALAR" }) }), "glb"))).toBe("parse_failed");
  });

  it("refuses a bufferView outside the BIN chunk", async () => {
    const bufferViews = [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 6000 },
    ];
    expect(await codeOf(parseModel(glb({ bufferViews }), "glb"))).toBe("parse_failed");
  });

  it("counts a node once per instance, and EXT_mesh_gpu_instancing counts", async () => {
    // One triangle, six nodes that all instance it.
    const six = glb({ nodes: [{ children: [1, 1, 1, 1, 1, 1] }, { mesh: 0 }] });
    expect(await codeOf(parseModel(six, "glb", { maxTriangles: 5 }))).toBe("too_large");
    // The loader itself keeps one parent per node, so the file really draws one
    // triangle; the preflight counts the path multiplicity (the safe side).
    expect((await parseModel(six, "glb", { maxTriangles: 6 })).triangles).toBe(1);
    // GPU instancing: an accessor of 100 translations.
    const tail = new Uint8Array(1200);
    const inst = glb(
      {
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 36 },
          { buffer: 0, byteOffset: 36, byteLength: 6 },
          { buffer: 0, byteOffset: 44, byteLength: 1200 },
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
          { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
          { bufferView: 2, componentType: 5126, count: 100, type: "VEC3" },
        ],
        nodes: [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 2 } } } }],
        extensionsUsed: ["EXT_mesh_gpu_instancing"],
      },
      tail,
    );
    expect(await codeOf(parseModel(inst, "glb", { maxTriangles: 50 }))).toBe("too_large");
  });

  it("refuses a scene with too many parts, a cycle, or a chain thousands deep", async () => {
    const many = glb({ nodes: Array.from({ length: 10001 }, () => ({ mesh: 0 })), scenes: [{ nodes: Array.from({ length: 10001 }, (_, i) => i) }] });
    expect(await codeOf(parseModel(many, "glb"))).toBe("parse_failed");
    const cycle = glb({ nodes: [{ children: [1] }, { children: [0], mesh: 0 }] });
    expect(await codeOf(parseModel(cycle, "glb"))).toBe("parse_failed");
    const chain = glb({ nodes: Array.from({ length: 3000 }, (_, i) => (i < 2999 ? { children: [i + 1] } : { mesh: 0 })) });
    expect(await codeOf(parseModel(chain, "glb"))).toBe("parse_failed");
  });

  it("keeps only the meshes: a camera in the file does not survive", async () => {
    const withCamera = glb({
      cameras: [{ type: "perspective", perspective: { yfov: 1, znear: 0.1 } }],
      nodes: [{ children: [1, 2] }, { mesh: 0 }, { camera: 0 }],
    });
    const model = await parseModel(withCamera, "glb");
    expect(model.object.children.length).toBe(1);
    expect(model.object.children.every((c) => (c as { isMesh?: boolean }).isMesh)).toBe(true);
    model.dispose();
  });
});

describe("nothing is fetched", () => {
  it("the gate lets through only the blob URLs the core registered, and never returns ''", () => {
    const gate = new BlobGate();
    const m = gate.manager;
    expect(() => m.resolveURL("blob:http://localhost/abc")).toThrow(ModelError);
    gate.allow("blob:http://localhost/abc");
    expect(m.resolveURL("blob:http://localhost/abc")).toBe("blob:http://localhost/abc");
    for (const url of ["https://example.test/a.png", "http://127.0.0.1/x", "file:///etc/passwd", "data:text/plain,hi", "tex.png", ""]) {
      expect(() => m.resolveURL(url)).toThrow(ModelError);
    }
  });

  it("the texture loader refuses a URL that is not a blob, and revokes what it was given", () => {
    const gate = new BlobGate();
    const loader = new BlobTextureLoader(gate);
    const onLoad = vi.fn();
    const onError = vi.fn();
    loader.load("https://example.test/a.png", onLoad, undefined, onError);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toBeInstanceOf(ModelError);
    expect(onLoad).not.toHaveBeenCalled();
    const revoke = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { revokeObjectURL: revoke }));
    try {
      gate.allow("blob:http://localhost/one");
      gate.revokeAll();
      expect(revoke).toHaveBeenCalledWith("blob:http://localhost/one");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("the GLTF loader is wired to the blob texture loader, not the stock one", () => {
    const loader = createGltfLoader(new BlobGate()) as unknown as {
      pluginCallbacks: Array<(parser: { textureLoader: unknown }) => unknown>;
    };
    const parser: { textureLoader: unknown } = { textureLoader: null };
    loader.pluginCallbacks[loader.pluginCallbacks.length - 1](parser);
    expect(parser.textureLoader).toBeInstanceOf(BlobTextureLoader);
  });
});

describe("caps", () => {
  const MIB = 1024 * 1024;

  it("byte caps per format and host", () => {
    expect(modelByteCap("obj", "desktop")).toBe(64 * MIB);
    expect(modelByteCap("stl", "desktop", true)).toBe(64 * MIB);
    expect(modelByteCap("ply", "desktop", true)).toBe(64 * MIB);
    expect(modelByteCap("stl", "desktop", false)).toBe(256 * MIB);
    expect(modelByteCap("ply", "desktop")).toBe(256 * MIB);
    expect(modelByteCap("glb", "desktop")).toBe(256 * MIB);
    expect(modelByteCap("glb", "phone")).toBe(48 * MIB);
    expect(modelByteCap("stl", "phone", false)).toBe(48 * MIB);
    expect(modelByteCap("obj", "phone")).toBe(24 * MIB);
    expect(modelByteCap("ply", "phone", true)).toBe(24 * MIB);
  });

  it("triangle caps per host, and 1 M under software paint", () => {
    expect(modelTriangleCap("desktop")).toBe(5_000_000);
    expect(modelTriangleCap("phone")).toBe(1_500_000);
    expect(modelTriangleCap("desktop", true)).toBe(1_000_000);
    expect(modelTriangleCap("phone", true)).toBe(1_000_000);
  });

  it("tells text from binary by the bytes", () => {
    expect(isAsciiModel("obj", new ArrayBuffer(10))).toBe(true);
    expect(isAsciiModel("glb", new ArrayBuffer(10))).toBe(false);
    expect(isAsciiModel("stl", binaryStl(cubeTriangles()))).toBe(false);
    expect(isAsciiModel("stl", textBuffer("solid x\nendsolid x\n".repeat(10)))).toBe(true);
    expect(isAsciiModel("ply", ply(["format ascii 1.0"]))).toBe(true);
    expect(isAsciiModel("ply", ply(["format binary_little_endian 1.0"]))).toBe(false);
    // The format line may sit far into the header, behind comments.
    const comments = Array.from({ length: 40 }, (_, i) => `comment ${"x".repeat(60)} ${i}`);
    expect(isAsciiModel("ply", ply([...comments, "format ascii 1.0"]))).toBe(true);
    expect(isAsciiModel("ply", ply([...comments, "format binary_little_endian 1.0"]))).toBe(false);
  });

  it("parseModel refuses a file over its cap before reading it", async () => {
    // A 25 MiB OBJ on the phone: text, so the cap is 24 MiB.
    const err = (await parseModel(new ArrayBuffer(25 * MIB), "obj", { host: "phone" }).catch((e) => e)) as ModelError;
    expect(err).toBeInstanceOf(ModelError);
    expect(err.code).toBe("too_large");
    expect(err.bytes).toBe(25 * MIB);
    expect(err.byteLimit).toBe(24 * MIB);
    expect(await codeOf(parseModel(new ArrayBuffer(49 * MIB), "glb", { host: "phone" }))).toBe("too_large");
    // The same OBJ is fine on the desktop (and then just not an OBJ).
    expect(await codeOf(parseModel(objText(cubeTriangles()), "obj", { host: "phone" }))).toBe("none");
  });
});

describe("error text", () => {
  it("keeps detail plain and short", () => {
    const e = new ModelError("parse_failed", { detail: `<b>bad</b>\n\u0007${"x".repeat(500)}` });
    expect(e.detail!.length).toBeLessThanOrEqual(200);
    expect(e.detail).not.toMatch(/[\u0000-\u001f]/);
    expect(e.message.length).toBeLessThanOrEqual(230);
    expect(cleanDetail("a\r\nb")).toBe("a b");
    expect(new ModelError("empty").detail).toBeUndefined();
  });
});

// The second safety review: files built to be slow or large, each from a repro
// the evaluator ran against the first version.
describe("linear-time and amplification checks", () => {
  const timed = async (bytes: ArrayBuffer, format: "stl" | "obj" | "ply" | "glb", options = {}) => {
    const t0 = performance.now();
    const code = await codeOf(parseModel(bytes, format, options));
    return { code, ms: performance.now() - t0 };
  };

  it("an ASCII STL of repeated keywords is read in linear time", async () => {
    const solids = await timed(textBuffer("solid ".repeat(80_000)), "stl");
    expect(solids.ms).toBeLessThan(200);
    expect(solids.code).toBe("empty");
    const facets = await timed(textBuffer(`solid a\n${"facet ".repeat(40_000)}endsolid a`), "stl");
    expect(facets.ms).toBeLessThan(200);
    expect(facets.code).toBe("empty");
  });

  it("an ASCII STL still reads, and counts against the triangle limit as it goes", async () => {
    expect((await parseModel(asciiStl(cubeTriangles()), "stl")).triangles).toBe(12);
    expect(await codeOf(parseModel(asciiStl(cubeTriangles()), "stl", { maxTriangles: 5 }))).toBe("too_large");
  });

  it("a GLB with a second JSON chunk, or bytes after the BIN chunk, is refused", async () => {
    const good = new Uint8Array(glb());
    // A clean first JSON chunk (what the checks read), the BIN chunk, then a
    // second JSON chunk that says "no meshes" (the one the loader reads).
    const clean = good;
    const other = new Uint8Array(glb({ nodes: [{}] }));
    const chunkLength = (b: Uint8Array) => new DataView(b.buffer).getUint32(12, true);
    const jsonOf = (b: Uint8Array) => b.slice(12, 20 + chunkLength(b));
    const binOf = (b: Uint8Array) => b.slice(20 + chunkLength(b));
    const parts = [clean.slice(0, 12), jsonOf(clean), binOf(clean), jsonOf(other)];
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const part of parts) { out.set(part, at); at += part.length; }
    new DataView(out.buffer).setUint32(8, out.length, true);
    expect(await codeOf(parseModel(out.buffer, "glb"))).toBe("parse_failed");
    // The header length must be the file's.
    const wrong = new Uint8Array(good);
    new DataView(wrong.buffer).setUint32(8, good.length + 4, true);
    expect(await codeOf(parseModel(wrong.buffer, "glb"))).toBe("parse_failed");
    expect(await codeOf(parseModel(good.buffer, "glb"))).toBe("none");
  });

  it("a lone CR in a PLY header cannot hide an element from the check", async () => {
    const bytes = textBuffer("ply\nformat ascii 1.0\ncomment x\relement junk 100000000\nend_header\n");
    const r = await timed(bytes, "ply");
    expect(r.code).toBe("parse_failed");
    expect(r.ms).toBeLessThan(1000);
    // A comment that names the header's end is refused outright.
    expect(await codeOf(parseModel(ply(["format ascii 1.0", "comment end_header x"]), "ply"))).toBe("parse_failed");
  });

  it("an OBJ is counted before the loader builds it", async () => {
    const verts = "v 0 0 0\nv 1 0 0\nv 0 1 0\n";
    const fan = textBuffer(`${verts}f ${"1 2 3 ".repeat(5000)}\n`);
    const r = await timed(fan, "obj", { maxTriangles: 1000 });
    expect(r.code).toBe("too_large");
    const groups = textBuffer(`${verts}${"g a\nf 1 2 3\n".repeat(10_050)}`);
    expect(await codeOf(parseModel(groups, "obj"))).toBe("parse_failed");
    const manyVerts = textBuffer("v 0 0 0\n".repeat(40));
    expect(await codeOf(parseModel(manyVerts, "obj", { maxTriangles: 10 }))).toBe("too_large");
  });

  it("bufferViews that overlap, or an accessor total past the file, are refused", async () => {
    const views = Array.from({ length: 50 }, () => ({ buffer: 0, byteOffset: 0, byteLength: 44 }));
    expect(await codeOf(parseModel(glb({ bufferViews: views }), "glb"))).toBe("parse_failed");
    // Two zero-filled (sparse) accessors of 21 MB each: either alone is under the
    // 32 MiB allowance, together they are not.
    const sparse = () => ({
      componentType: 5126, count: 1_800_000, type: "VEC3",
      sparse: { count: 1, indices: { bufferView: 1, componentType: 5123 }, values: { bufferView: 0 } },
    });
    const base = [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
    ];
    expect(await codeOf(parseModel(glb({ accessors: [...base, sparse()] }), "glb"))).toBe("none");
    expect(await codeOf(parseModel(glb({ accessors: [...base, sparse(), sparse()] }), "glb"))).toBe("parse_failed");
  });

  it("morph targets are budgeted, and a primitive with too many attributes is refused", async () => {
    const sparse = (count: number) => ({
      componentType: 5126, count, type: "VEC3",
      sparse: { count: 1, indices: { bufferView: 1, componentType: 5123 }, values: { bufferView: 0 } },
    });
    const accessors = [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
      sparse(2_500_000),
    ];
    const targets = Array.from({ length: 6 }, () => ({ POSITION: 2 }));
    const heavy = glb({ accessors, meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, targets }] }] });
    const r = await timed(heavy, "glb");
    expect(r.code).toBe("parse_failed");
    expect(r.ms).toBeLessThan(500);
    const attrs = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`TEXCOORD_${i}`, 0]));
    const wide = glb({ meshes: [{ primitives: [{ attributes: { POSITION: 0, ...attrs }, indices: 1 }] }] });
    expect(await codeOf(parseModel(wide, "glb"))).toBe("parse_failed");
  });

  it("a small morph target is read, and the model keeps only what it draws", async () => {
    const morphed = glb({ meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, targets: [{ POSITION: 0 }] }] }] });
    const model = await parseModel(morphed, "glb");
    const mesh = model.object.children[0] as { geometry: { morphAttributes: Record<string, unknown>; attributes: Record<string, unknown> } };
    expect(Object.keys(mesh.geometry.morphAttributes)).toEqual([]);
    expect(Object.keys(mesh.geometry.attributes)).toEqual(["position"]);
    model.dispose();
  });

  it("PLY elements the loader would walk are bounded by the triangle limit", async () => {
    const body = "0\n".repeat(40);
    const extra = ply(["format ascii 1.0", "element vertex 3", "property float x", "element junk 40", "property float a"], `0\n0\n0\n${body}`);
    expect(await codeOf(parseModel(extra, "ply", { maxTriangles: 10 }))).toBe("parse_failed");
  });

  it("an STL that says SOLID in capitals is read by the loader's own rule: binary", async () => {
    const bytes = new Uint8Array(200);
    bytes.set(new TextEncoder().encode("SOLID x\n"));
    new DataView(bytes.buffer).setUint32(80, 400_000_000, true);
    const r = await timed(bytes.buffer, "stl");
    expect(r.code).toBe("parse_failed");
    expect(isAsciiModel("stl", bytes.buffer)).toBe(false);
  });

  it("textures count once per image and sampler, and the phone's budget is smaller", async () => {
    const png = pngHeader(4000, 4000);
    const material = (n: number) => ({
      samplers: Array.from({ length: n }, () => ({})),
      textures: Array.from({ length: n }, (_, i) => ({ source: 0, sampler: i })),
      materials: [{
        pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicRoughnessTexture: { index: 1 } },
        normalTexture: { index: 2 }, occlusionTexture: { index: 3 }, emissiveTexture: { index: 4 },
      }],
    });
    // Five uploads of 16 Mpx are 80 Mpx on the desktop (budget 64).
    expect(await codeOf(parseModel(glbWithImage(png, "image/png", material(5)), "glb"))).toBe("parse_failed");
    // Two are 32 Mpx: fine on the desktop's budget, past the phone's 16.
    expect(await codeOf(parseModel(glbWithImage(png, "image/png", material(2)), "glb", { host: "phone" }))).toBe("parse_failed");
  });

  it("caps the images a model decodes (256 on the desktop, 64 on the phone) and its materials (10 000)", async () => {
    const png = pngHeader(8, 8);
    // n images over one bufferView, one texture and material each.
    const imaged = (n: number) => ({
      images: Array.from({ length: n }, () => ({ bufferView: 2, mimeType: "image/png" })),
      textures: Array.from({ length: n }, (_, i) => ({ source: i })),
      materials: Array.from({ length: n }, (_, i) => ({ pbrMetallicRoughness: { baseColorTexture: { index: i } } })),
    });
    expect(await codeOf(parseModel(glbWithImage(png, "image/png", imaged(256)), "glb"))).toBe("none");
    expect(await codeOf(parseModel(glbWithImage(png, "image/png", imaged(257)), "glb"))).toBe("parse_failed");
    expect(await codeOf(parseModel(glbWithImage(png, "image/png", imaged(64)), "glb", { host: "phone" }))).toBe("none");
    expect(await codeOf(parseModel(glbWithImage(png, "image/png", imaged(65)), "glb", { host: "phone" }))).toBe("parse_failed");
    // Many uses of ONE image (a transform makes a texture per use) are not many images.
    const samplers = {
      samplers: Array.from({ length: 300 }, () => ({})),
      textures: Array.from({ length: 300 }, (_, i) => ({ source: 0, sampler: i })),
      materials: Array.from({ length: 300 }, (_, i) => ({ pbrMetallicRoughness: { baseColorTexture: { index: i } } })),
    };
    expect(await codeOf(parseModel(glbWithImage(png, "image/png", samplers), "glb"))).toBe("none");
    const many = glb({ materials: Array.from({ length: 10_001 }, () => ({})) });
    expect(await codeOf(parseModel(many, "glb"))).toBe("parse_failed");
    expect(await codeOf(parseModel(glb({ materials: Array.from({ length: 10_000 }, () => ({})) }), "glb"))).toBe("none");
  });

  it("KHR_meshopt_compression is a compressed GLB", async () => {
    const bytes = glb({ extensionsUsed: ["KHR_meshopt_compression"] });
    expect(await codeOf(parseModel(bytes, "glb"))).toBe("compressed_glb");
  });

  it("a big assembly of empty nodes is not refused, only a draw-call flood", async () => {
    const nodes = [{ mesh: 0 }, ...Array.from({ length: 20_000 }, () => ({}))];
    const bytes = glb({ nodes, scenes: [{ nodes: nodes.map((_, i) => i) }] });
    expect(await codeOf(parseModel(bytes, "glb"))).toBe("none");
  });
});
