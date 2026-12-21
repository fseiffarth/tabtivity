import { describe, expect, it } from "vitest";
import { MODEL_EXTENSIONS, formatLength, modelFormatOf } from "./formats";

describe("modelFormatOf", () => {
  it("reads the format from the extension, any case", () => {
    expect(modelFormatOf("part.stl")).toBe("stl");
    expect(modelFormatOf("PART.STL")).toBe("stl");
    expect(modelFormatOf("a.b.Obj")).toBe("obj");
    expect(modelFormatOf("scan.ply")).toBe("ply");
    expect(modelFormatOf("scene.GLB")).toBe("glb");
    expect(modelFormatOf("plate.3MF")).toBe("3mf");
  });

  it("refuses everything else, gltf included", () => {
    expect(modelFormatOf("scene.gltf")).toBeNull();
    expect(modelFormatOf("part.amf")).toBeNull();
    expect(modelFormatOf("stl")).toBeNull();
    expect(modelFormatOf("notes.txt")).toBeNull();
    expect(modelFormatOf("")).toBeNull();
  });

  it("agrees with MODEL_EXTENSIONS", () => {
    expect(MODEL_EXTENSIONS).toEqual([".stl", ".obj", ".ply", ".glb", ".3mf"]);
    for (const ext of MODEL_EXTENSIONS) expect(modelFormatOf(`x${ext}`)).not.toBeNull();
  });
});

describe("formatLength", () => {
  it("keeps at most four significant digits", () => {
    expect(formatLength(12.3456)).toBe("12.35");
    expect(formatLength(0.00123456)).toBe("0.001235");
    expect(formatLength(12345.6)).toBe("12350");
    expect(formatLength(100)).toBe("100");
    expect(formatLength(2.5)).toBe("2.5");
    expect(formatLength(-3.14159)).toBe("-3.142");
  });

  it("writes zero as 0 and a non-number as a dash, never a fake 0", () => {
    expect(formatLength(0)).toBe("0");
    expect(formatLength(-0)).toBe("0");
    expect(formatLength(Number.NaN)).toBe("—");
    expect(formatLength(Number.POSITIVE_INFINITY)).toBe("—");
  });
});
