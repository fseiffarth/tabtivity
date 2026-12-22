// 3MF: a ZIP of XML parts, read by the core's own reader (`threemf.ts`). The
// file is untrusted input, so half of these feed it packages built to make it
// allocate, spin or loop, and check the refusal is a ModelError, quickly.
import { strToU8, zipSync, type Zippable } from "fflate";
import { Box3, Mesh, MeshStandardMaterial, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { ModelError } from "./errors";
import { parseModel } from "./parse";
import { parseNumber, readThreeMf, THREEMF_MAX_DEPTH } from "./threemf";

const NS = "http://schemas.microsoft.com/3dmanufacturing/core/2015/02";
const PROD = "http://schemas.microsoft.com/3dmanufacturing/production/2015/06";

const RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`;

/** A unit cube's mesh element, `s` on a side, from the origin. */
function cubeMesh(s = 10, triAttrs = ""): string {
  const v = [
    [0, 0, 0], [s, 0, 0], [s, s, 0], [0, s, 0],
    [0, 0, s], [s, 0, s], [s, s, s], [0, s, s],
  ];
  const f = [
    [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4],
    [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
  ];
  return `<mesh><vertices>${v.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join("")}</vertices>` +
    `<triangles>${f.map(([a, b, c], i) => `<triangle v1="${a}" v2="${b}" v3="${c}"${triAttrs ? ` ${triAttrs.replace("{i}", String(i))}` : ""}/>`).join("")}</triangles></mesh>`;
}

const model = (resources: string, build: string, extra = ""): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="${NS}" xmlns:p="${PROD}" ${extra}>` +
  `<resources>${resources}</resources><build>${build}</build></model>`;

function pkg(files: Record<string, string | Uint8Array>, level: 0 | 6 = 6): ArrayBuffer {
  const z: Zippable = {};
  for (const [name, body] of Object.entries(files)) z[name] = [typeof body === "string" ? strToU8(body) : body, { level }];
  const out = zipSync(z);
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
}

const simple = (resources: string, build: string): ArrayBuffer =>
  pkg({ "_rels/.rels": RELS, "3D/3dmodel.model": model(resources, build) });

const opts = { maxTriangles: 1_000_000, maxUnpacked: 64 * 1024 * 1024 };

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    return e instanceof ModelError ? e.code : `other:${String(e)}`;
  }
  return "none";
}

async function codeOfAsync(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof ModelError ? e.code : `other:${String(e)}`;
  }
  return "none";
}

function boundsOf(positions: Float32Array): Box3 {
  const box = new Box3();
  for (let i = 0; i < positions.length; i += 3) box.expandByPoint(new Vector3(positions[i], positions[i + 1], positions[i + 2]));
  return box;
}

/** The outward-ness of a closed mesh: the signed volume (positive = faces out). */
function signedVolume(p: Float32Array): number {
  let v = 0;
  for (let i = 0; i < p.length; i += 9) {
    const a = new Vector3(p[i], p[i + 1], p[i + 2]);
    const b = new Vector3(p[i + 3], p[i + 4], p[i + 5]);
    const c = new Vector3(p[i + 6], p[i + 7], p[i + 8]);
    v += a.dot(b.cross(c)) / 6;
  }
  return v;
}

describe("readThreeMf", () => {
  it("reads a cube placed by its build item", () => {
    const buckets = readThreeMf(simple(`<object id="1" type="model">${cubeMesh()}</object>`, `<item objectid="1" transform="1 0 0 0 1 0 0 0 1 5 0 0"/>`), opts);
    expect(buckets).toHaveLength(1);
    expect(buckets[0].color).toBeNull();
    expect(buckets[0].positions.length).toBe(12 * 9);
    const box = boundsOf(buckets[0].positions);
    expect(box.min.toArray()).toEqual([5, 0, 0]);
    expect(box.max.toArray()).toEqual([15, 10, 10]);
    expect(signedVolume(buckets[0].positions)).toBeCloseTo(1000);
  });

  it("finds the root part through _rels/.rels, stored or deflated", () => {
    const rels = RELS.replace("/3D/3dmodel.model", "/3D/Plate%201.model");
    for (const level of [0, 6] as const) {
      const bytes = pkg({ "_rels/.rels": rels, "3D/Plate 1.model": model(`<object id="1">${cubeMesh()}</object>`, `<item objectid="1"/>`) }, level);
      expect(readThreeMf(bytes, opts)[0].positions.length).toBe(12 * 9);
    }
  });

  it("follows components into other parts (the production extension slicers write)", () => {
    const root = model(
      `<object id="2" type="model"><components>` +
        `<component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>` +
        `<component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 20 0 0"/>` +
      `</components></object>`,
      `<item objectid="2" p:UUID="x"/>`,
    );
    const part = model(`<object id="1" type="model">${cubeMesh()}</object>`, "");
    const bytes = pkg({ "_rels/.rels": RELS, "3D/3dmodel.model": root, "3D/Objects/object_1.model": part });
    const [b] = readThreeMf(bytes, opts);
    expect(b.positions.length).toBe(24 * 9);
    expect(boundsOf(b.positions).max.x).toBe(30);
  });

  it("keeps a mirrored copy's faces pointing out", () => {
    const bytes = simple(`<object id="1">${cubeMesh()}</object>`, `<item objectid="1" transform="-1 0 0 0 1 0 0 0 1 0 0 0"/>`);
    const [b] = readThreeMf(bytes, opts);
    expect(boundsOf(b.positions).min.x).toBe(-10);
    expect(signedVolume(b.positions)).toBeCloseTo(1000);
  });

  it("splits by base material and colour group colours, object default and per triangle", () => {
    const res =
      `<basematerials id="5"><base name="red" displaycolor="#FF0000"/><base name="blue" displaycolor="#0000FFFF"/></basematerials>` +
      `<object id="1" pid="5" pindex="0">${cubeMesh(10, "")}</object>` +
      `<object id="2" pid="5" pindex="0">${cubeMesh(10, 'pid="5" p1="{i}"').replace(/p1="(\d+)"/g, (_, i) => `p1="${Number(i) % 2}"`)}</object>`;
    const buckets = readThreeMf(simple(res, `<item objectid="1"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 20 0 0"/>`), opts);
    const byColor = new Map(buckets.map((b) => [JSON.stringify(b.color), b.positions.length / 9]));
    expect(byColor.get(JSON.stringify([1, 0, 0]))).toBe(12 + 6);
    expect(byColor.get(JSON.stringify([0, 0, 1]))).toBe(6);
  });

  it("skips comments, CDATA, metadata and prefixed elements", () => {
    const res = `<!-- <object id="9"><mesh><vertices><vertex x="nope"/></vertices></mesh></object> -->` +
      `<![CDATA[ <triangle v1="99"/> ]]><m:object xmlns:m="${NS}" id="1"><m:mesh>${cubeMesh().slice(6, -7)}</m:mesh></m:object>`;
    const bytes = pkg({ "_rels/.rels": RELS, "3D/3dmodel.model": model(res, `<item objectid="1"/>`).replace("<resources>", `<metadata name="Title">a &amp; b</metadata><resources>`) });
    expect(readThreeMf(bytes, opts)[0].positions.length).toBe(12 * 9);
  });

  it("returns nothing for an empty build (the caller's 'empty')", () => {
    expect(readThreeMf(simple(`<object id="1">${cubeMesh()}</object>`, ""), opts)).toEqual([]);
  });

  it("parses decimal numbers from bytes", () => {
    const n = (s: string): number => {
      const b = new TextEncoder().encode(s);
      return parseNumber(b, 0, b.length);
    };
    expect(n("12.5")).toBe(12.5);
    expect(n(" -0.001 ")).toBeCloseTo(-0.001, 12);
    expect(n("1e3")).toBe(1000);
    expect(n("2.5E-2")).toBeCloseTo(0.025, 12);
    expect(n(".5")).toBe(0.5);
    expect(n("+7")).toBe(7);
    expect(n("123456.789012")).toBeCloseTo(123456.789012, 6);
    for (const bad of ["", "-", "1e", "1.2.3", "nan", "inf", "0x10", "1 2"]) expect(n(bad)).toBeNaN();
  });
});

describe("parseModel on a 3MF", () => {
  it("draws the build with creased normals and file colours, Z up", async () => {
    const res = `<colorgroup id="3"><color color="#00FF00"/></colorgroup><object id="1" pid="3" pindex="0">${cubeMesh()}</object>`;
    const m = await parseModel(simple(res, `<item objectid="1"/>`), "3mf");
    expect(m.format).toBe("3mf");
    expect(m.triangles).toBe(12);
    const meshes: Mesh[] = [];
    m.object.traverse((o) => { if ((o as Mesh).isMesh) meshes.push(o as Mesh); });
    expect(meshes).toHaveLength(1);
    expect(meshes[0].geometry.getAttribute("normal")).toBeTruthy();
    const mat = meshes[0].material as MeshStandardMaterial;
    expect(mat.userData.neutral).not.toBe(true);
    expect(mat.color.g).toBeCloseTo(1);
    expect(mat.color.r).toBeCloseTo(0);
  });

  it("reports a file without a model part as parse_failed", async () => {
    expect(await codeOfAsync(parseModel(pkg({ "readme.txt": "hi" }), "3mf"))).toBe("parse_failed");
    expect(await codeOfAsync(parseModel(new TextEncoder().encode("solid x").buffer as ArrayBuffer, "3mf"))).toBe("parse_failed");
  });
});

describe("hostile 3MF", () => {
  it("refuses parts that declare more than the unpacked budget, before inflating", () => {
    const bytes = simple(`<object id="1">${cubeMesh()}</object>`, `<item objectid="1"/>`);
    let e: unknown;
    try {
      readThreeMf(bytes, { maxTriangles: 1e6, maxUnpacked: 100 });
    } catch (x) {
      e = x;
    }
    expect(e).toBeInstanceOf(ModelError);
    expect((e as ModelError).code).toBe("too_large");
    expect((e as ModelError).byteLimit).toBe(100);
  });

  it("stops a deflate bomb that declares a small size", () => {
    const big = new Uint8Array(64 * 1024 * 1024).fill(32); // 64 MiB of spaces
    const bytes = new Uint8Array(pkg({ "_rels/.rels": RELS, "3D/3dmodel.model": big }));
    expect(bytes.byteLength).toBeLessThan(200_000);
    // Rewrite the model entry's declared size (central directory) to 1 KiB.
    const view = new DataView(bytes.buffer);
    for (let o = bytes.length - 22; o > 0; o--) {
      if (view.getUint32(o, true) !== 0x02014b50) continue;
      const nameLen = view.getUint16(o + 28, true);
      const name = new TextDecoder().decode(bytes.subarray(o + 46, o + 46 + nameLen));
      if (name === "3D/3dmodel.model") view.setUint32(o + 24, 1024, true);
    }
    const t0 = Date.now();
    expect(codeOf(() => readThreeMf(bytes.buffer as ArrayBuffer, opts))).toBe("parse_failed");
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("refuses components that refer to themselves", () => {
    const res = `<object id="1"><components><component objectid="2"/></components></object>` +
      `<object id="2"><components><component objectid="1"/></components></object>`;
    expect(codeOf(() => readThreeMf(simple(res, `<item objectid="1"/>`), opts))).toBe("parse_failed");
  });

  it("refuses exponential instancing as too large, without placing it", () => {
    // Each level places the one below twice: 2^40 cubes from a few KiB.
    let res = `<object id="0">${cubeMesh()}</object>`;
    for (let i = 1; i <= 40; i++) res += `<object id="${i}"><components><component objectid="${i - 1}"/><component objectid="${i - 1}"/></components></object>`;
    const t0 = Date.now();
    expect(codeOf(() => readThreeMf(simple(res, `<item objectid="40"/>`), opts))).toBe("too_large");
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("does not walk an exponential tree of empty objects", () => {
    let res = `<object id="0"><mesh><vertices/><triangles/></mesh></object>`;
    for (let i = 1; i <= 60; i++) res += `<object id="${i}"><components><component objectid="${i - 1}"/><component objectid="${i - 1}"/></components></object>`;
    const t0 = Date.now();
    expect(readThreeMf(simple(res, `<item objectid="60"/>`), opts)).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("refuses nesting past the depth limit", () => {
    let res = `<object id="0">${cubeMesh()}</object>`;
    const n = THREEMF_MAX_DEPTH + 2;
    for (let i = 1; i <= n; i++) res += `<object id="${i}"><components><component objectid="${i - 1}"/></components></object>`;
    expect(codeOf(() => readThreeMf(simple(res, `<item objectid="${n}"/>`), opts))).toBe("parse_failed");
  });

  it("refuses more triangles than the cap while reading, not after", () => {
    const bytes = simple(`<object id="1">${cubeMesh()}</object>`, `<item objectid="1"/>`);
    expect(codeOf(() => readThreeMf(bytes, { maxTriangles: 11, maxUnpacked: 1e8 }))).toBe("too_large");
  });

  it("refuses a face pointing at a missing vertex, a bad coordinate, a bad transform", () => {
    const missing = `<object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>`;
    expect(codeOf(() => readThreeMf(simple(missing, `<item objectid="1"/>`), opts))).toBe("parse_failed");
    const nan = `<object id="1"><mesh><vertices><vertex x="NaN" y="0" z="0"/></vertices></mesh></object>`;
    expect(codeOf(() => readThreeMf(simple(nan, `<item objectid="1"/>`), opts))).toBe("parse_failed");
    const huge = `<object id="1"><mesh><vertices><vertex x="1e400" y="0" z="0"/></vertices></mesh></object>`;
    expect(codeOf(() => readThreeMf(simple(huge, `<item objectid="1"/>`), opts))).toBe("parse_failed");
    const t = simple(`<object id="1">${cubeMesh()}</object>`, `<item objectid="1" transform="1 0 0"/>`);
    expect(codeOf(() => readThreeMf(t, opts))).toBe("parse_failed");
  });

  it("refuses a build item naming a missing object", () => {
    expect(codeOf(() => readThreeMf(simple(`<object id="1">${cubeMesh()}</object>`, `<item objectid="7"/>`), opts))).toBe("parse_failed");
  });

  it("refuses an encrypted entry and an entry running past the file", () => {
    const bytes = new Uint8Array(simple(`<object id="1">${cubeMesh()}</object>`, `<item objectid="1"/>`));
    const view = new DataView(bytes.buffer);
    const flagged = bytes.slice();
    const fv = new DataView(flagged.buffer);
    const past = bytes.slice();
    const pv = new DataView(past.buffer);
    for (let o = bytes.length - 22; o > 0; o--) {
      if (view.getUint32(o, true) !== 0x02014b50) continue;
      fv.setUint16(o + 8, view.getUint16(o + 8, true) | 1, true);
      pv.setUint32(o + 20, 0x7fff_0000, true);
    }
    expect(codeOf(() => readThreeMf(flagged.buffer, opts))).toBe("parse_failed");
    expect(codeOf(() => readThreeMf(past.buffer, opts))).toBe("parse_failed");
  });

  it("survives truncated and garbled packages with a ModelError", () => {
    const bytes = new Uint8Array(simple(`<object id="1">${cubeMesh()}</object>`, `<item objectid="1"/>`));
    for (const cut of [10, 100, bytes.length - 30, bytes.length - 1]) {
      const code = codeOf(() => readThreeMf(bytes.slice(0, cut).buffer, opts));
      expect(code === "parse_failed" || code === "none").toBe(true);
    }
    let seed = 7;
    for (let round = 0; round < 50; round++) {
      const g = bytes.slice();
      for (let k = 0; k < 8; k++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        g[seed % g.length] ^= 0xff;
      }
      const code = codeOf(() => readThreeMf(g.buffer, opts));
      expect(code.startsWith("other:"), code).toBe(false);
    }
  });
});
