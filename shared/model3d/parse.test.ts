import { describe, expect, it } from "vitest";
import { ModelError } from "./errors";
import { blobOnlyManager, parseModel } from "./parse";
import { binaryStl, asciiStl, cubeTriangles, glb, objText, plyText, textBuffer } from "./testModels";
import { Mesh, MeshStandardMaterial } from "three";

function meshesOf(root: { traverse(cb: (o: unknown) => void): void }): Mesh[] {
  const out: Mesh[] = [];
  root.traverse((o) => { if ((o as Mesh).isMesh) out.push(o as Mesh); });
  return out;
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof ModelError ? e.code : `other:${String(e)}`;
  }
  return "none";
}

describe("parseModel", () => {
  const cube = cubeTriangles(10);

  it("reads an ASCII STL", async () => {
    const m = await parseModel(asciiStl(cube), "stl");
    expect(m.format).toBe("stl");
    expect(m.triangles).toBe(12);
    // Creased normals split the cube's corners, so vertices = 3 per triangle.
    expect(m.vertices).toBe(36);
    const [mesh] = meshesOf(m.object);
    expect(mesh.geometry.getAttribute("normal")).toBeTruthy();
    expect((mesh.material as MeshStandardMaterial).userData.neutral).toBe(true);
  });

  it("reads a binary STL", async () => {
    const m = await parseModel(binaryStl(cube), "stl");
    expect(m.triangles).toBe(12);
  });

  it("reads an OBJ without normals and gives it some", async () => {
    const m = await parseModel(objText(cube), "obj");
    expect(m.triangles).toBe(12);
    const [mesh] = meshesOf(m.object);
    expect(mesh.geometry.getAttribute("normal")).toBeTruthy();
    expect((mesh.material as MeshStandardMaterial).userData.neutral).toBe(true);
  });

  it("keeps the vertex colours of an ASCII PLY", async () => {
    const m = await parseModel(plyText(cube, true), "ply");
    expect(m.triangles).toBe(12);
    const [mesh] = meshesOf(m.object);
    expect(mesh.geometry.getAttribute("color")).toBeTruthy();
    expect((mesh.material as MeshStandardMaterial).vertexColors).toBe(true);
    expect((mesh.material as MeshStandardMaterial).userData.neutral).toBeUndefined();
  });

  it("gives a colourless PLY the neutral material and normals", async () => {
    const m = await parseModel(plyText(cube, false), "ply");
    const [mesh] = meshesOf(m.object);
    expect(mesh.geometry.getAttribute("normal")).toBeTruthy();
    expect((mesh.material as MeshStandardMaterial).userData.neutral).toBe(true);
  });

  it("reads a GLB", async () => {
    const m = await parseModel(glb(), "glb");
    expect(m.format).toBe("glb");
    expect(m.triangles).toBe(1);
    expect(m.vertices).toBe(3);
  });

  it("refuses a GLB that needs a decoder", async () => {
    for (const ext of ["KHR_draco_mesh_compression", "EXT_meshopt_compression", "KHR_texture_basisu"]) {
      const bytes = glb({ extensionsUsed: [ext], extensionsRequired: [ext] });
      try {
        await parseModel(bytes, "glb");
        throw new Error("should have thrown");
      } catch (e) {
        expect(e).toBeInstanceOf(ModelError);
        expect((e as ModelError).code).toBe("compressed_glb");
        expect((e as ModelError).detail).toBe(ext);
      }
    }
  });

  it("refuses a GLB that merely lists the extension as used", async () => {
    expect(await codeOf(parseModel(glb({ extensionsUsed: ["KHR_draco_mesh_compression"] }), "glb"))).toBe(
      "compressed_glb",
    );
  });

  it("accepts a GLB with an extension it can read", async () => {
    const m = await parseModel(glb({ extensionsUsed: ["KHR_materials_unlit"] }), "glb");
    expect(m.triangles).toBe(1);
  });

  it("fails a GLB with a bad header as parse_failed", async () => {
    expect(await codeOf(parseModel(new ArrayBuffer(64), "glb"))).toBe("parse_failed");
    expect(await codeOf(parseModel(new ArrayBuffer(4), "glb"))).toBe("parse_failed");
  });

  it("calls a model without triangles empty", async () => {
    expect(await codeOf(parseModel(binaryStl([]), "stl"))).toBe("empty");
    expect(await codeOf(parseModel(textBuffer("# nothing\n"), "obj"))).toBe(
      "empty",
    );
    // A PLY of points only (no faces) has nothing to shade.
    const points = textBuffer(
      "ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n",
    );
    expect(await codeOf(parseModel(points, "ply"))).toBe("empty");
  });

  it("turns a loader failure into parse_failed", async () => {
    const junk = textBuffer("this is not a ply file");
    expect(await codeOf(parseModel(junk, "ply"))).toBe("parse_failed");
  });
});

async function errorOf(p: Promise<unknown>): Promise<ModelError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ModelError) return e;
    throw e;
  }
  throw new Error("expected a ModelError");
}

describe("parseModel refuses hostile headers before allocating", () => {
  const cube = cubeTriangles(10);

  it("a binary STL over the limit is too_large, by its declared count", async () => {
    const err = await errorOf(parseModel(binaryStl(cube), "stl", 5));
    expect(err.code).toBe("too_large");
    expect(err.triangles).toBe(12);
    expect(err.limit).toBe(5);
  });

  it("a binary STL whose count does not match its size is parse_failed, not read", async () => {
    const bytes = binaryStl(cube);
    new DataView(bytes).setUint32(80, 4_000_000_000, true);
    expect((await errorOf(parseModel(bytes, "stl"))).code).toBe("parse_failed");
    const off = binaryStl(cube);
    new DataView(off).setUint32(80, 13, true);
    expect((await errorOf(parseModel(off, "stl"))).code).toBe("parse_failed");
  });

  it("an STL shorter than its header is parse_failed", async () => {
    expect((await errorOf(parseModel(new ArrayBuffer(40), "stl"))).code).toBe("parse_failed");
  });

  it("a PLY declaring more faces than the limit is too_large", async () => {
    const err = await errorOf(parseModel(plyText(cube, true), "ply", 5));
    expect(err.code).toBe("too_large");
    expect(err.triangles).toBe(12);
  });

  it("a PLY declaring more elements than it has bytes is parse_failed", async () => {
    const bytes = textBuffer(
      "ply\nformat binary_little_endian 1.0\nelement vertex 4000000000\nproperty float x\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n",
    );
    expect((await errorOf(parseModel(bytes, "ply"))).code).toBe("parse_failed");
    const noEnd = textBuffer("ply\nformat ascii 1.0\nelement vertex 1\n");
    expect((await errorOf(parseModel(noEnd, "ply"))).code).toBe("parse_failed");
  });

  it("a GLB with a buffer or image uri is parse_failed, never fetched", async () => {
    const buffer = glb({ buffers: [{ byteLength: 44, uri: "https://example.test/part.bin" }] });
    const e1 = await errorOf(parseModel(buffer, "glb"));
    expect(e1.code).toBe("parse_failed");
    const image = glb({ images: [{ uri: "https://example.test/tex.png" }] });
    expect((await errorOf(parseModel(image, "glb"))).code).toBe("parse_failed");
    const data = glb({ images: [{ uri: "data:image/png;base64,AAAA" }] });
    expect((await errorOf(parseModel(data, "glb"))).code).toBe("parse_failed");
  });

  it("a GLB accessor count over the limit is too_large", async () => {
    const accessors = [
      { componentType: 5126, count: 4_000_000_000, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
    ];
    const err = await errorOf(parseModel(glb({ accessors }), "glb"));
    expect(err.code).toBe("too_large");
  });

  it("a GLB whose primitives add up past the limit is too_large", async () => {
    const err = await errorOf(parseModel(glb(), "glb", 0));
    expect(err.code).toBe("too_large");
    expect(err.triangles).toBe(1);
  });

  it("the result is checked against the limit too (an OBJ has no header)", async () => {
    const err = await errorOf(parseModel(objText(cube), "obj", 5));
    expect(err.code).toBe("too_large");
    expect(err.triangles).toBe(12);
  });
});

describe("blobOnlyManager", () => {
  it("lets blob URLs through and throws for anything else", () => {
    const m = blobOnlyManager();
    expect(m.resolveURL("blob:http://localhost/abc")).toBe("blob:http://localhost/abc");
    for (const url of ["https://example.test/a.png", "http://127.0.0.1/x", "file:///etc/passwd", "data:text/plain,hi", "tex.png"]) {
      expect(() => m.resolveURL(url)).toThrow(ModelError);
    }
  });
});
