// A model file is attacker-controlled input. These tests feed the core files
// built to make a loader allocate, spin, fetch or overflow, and check the
// refusal comes from our checks, before the loader and with a ModelError.
import { describe, expect, it, vi } from "vitest";
import { ModelError, cleanDetail } from "./errors";
import { isAsciiModel, modelByteCap, modelTriangleCap } from "./limits";
import { BlobGate, BlobTextureLoader, createGltfLoader, parseModel } from "./parse";
import { sniffImageSize } from "./preflight";
import { binaryStl, cubeTriangles, glb, glbWithImage, objText, pngHeader, textBuffer } from "./testModels";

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
    const many = glb({ nodes: Array.from({ length: 10001 }, () => ({ mesh: 0 })) });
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
