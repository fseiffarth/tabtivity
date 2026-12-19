// Model files built in code for the tests: no fixtures on disk. Not imported by
// the app.

/** Text → an ArrayBuffer of the test realm. (jsdom's `ArrayBuffer` is not the
 *  one `TextEncoder` returns, and the loaders `instanceof`-check it.) */
export function textBuffer(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  const out = new Uint8Array(bytes.length);
  out.set(bytes);
  return out.buffer;
}

type Tri = [[number, number, number], [number, number, number], [number, number, number]];

/** A cube [0,s]³ as 12 triangles, counter-clockwise seen from outside. */
export function cubeTriangles(s = 10): Tri[] {
  const v = (x: number, y: number, z: number): [number, number, number] => [x * s, y * s, z * s];
  const quad = (a: number[], b: number[], c: number[], d: number[]): Tri[] => [
    [a, b, c] as unknown as Tri,
    [a, c, d] as unknown as Tri,
  ];
  return [
    ...quad(v(0, 0, 0), v(0, 1, 0), v(1, 1, 0), v(1, 0, 0)), // bottom (-z)
    ...quad(v(0, 0, 1), v(1, 0, 1), v(1, 1, 1), v(0, 1, 1)), // top (+z)
    ...quad(v(0, 0, 0), v(1, 0, 0), v(1, 0, 1), v(0, 0, 1)), // -y
    ...quad(v(0, 1, 0), v(0, 1, 1), v(1, 1, 1), v(1, 1, 0)), // +y
    ...quad(v(0, 0, 0), v(0, 0, 1), v(0, 1, 1), v(0, 1, 0)), // -x
    ...quad(v(1, 0, 0), v(1, 1, 0), v(1, 1, 1), v(1, 0, 1)), // +x
  ];
}

function normalOf(t: Tri): [number, number, number] {
  const [a, b, c] = t;
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
  const len = Math.hypot(n[0], n[1], n[2]) || 1;
  return [n[0] / len, n[1] / len, n[2] / len];
}

export function asciiStl(tris: Tri[]): ArrayBuffer {
  const lines = ["solid test"];
  for (const t of tris) {
    const n = normalOf(t);
    lines.push(`facet normal ${n.join(" ")}`, "outer loop");
    for (const p of t) lines.push(`vertex ${p.join(" ")}`);
    lines.push("endloop", "endfacet");
  }
  lines.push("endsolid test");
  return textBuffer(lines.join("\n"));
}

export function binaryStl(tris: Tri[]): ArrayBuffer {
  const buf = new ArrayBuffer(84 + tris.length * 50);
  const view = new DataView(buf);
  view.setUint32(80, tris.length, true);
  tris.forEach((t, i) => {
    let o = 84 + i * 50;
    for (const c of normalOf(t)) { view.setFloat32(o, c, true); o += 4; }
    for (const p of t) for (const c of p) { view.setFloat32(o, c, true); o += 4; }
  });
  return buf;
}

export function objText(tris: Tri[]): ArrayBuffer {
  const lines: string[] = [];
  let i = 1;
  for (const t of tris) {
    for (const p of t) lines.push(`v ${p.join(" ")}`);
    lines.push(`f ${i} ${i + 1} ${i + 2}`);
    i += 3;
  }
  return textBuffer(lines.join("\n"));
}

/** ASCII PLY, one red/green/blue vertex colour per corner, faces indexed. */
export function plyText(tris: Tri[], colours = true): ArrayBuffer {
  const verts = tris.flat();
  const head = [
    "ply",
    "format ascii 1.0",
    `element vertex ${verts.length}`,
    "property float x",
    "property float y",
    "property float z",
    ...(colours ? ["property uchar red", "property uchar green", "property uchar blue"] : []),
    `element face ${tris.length}`,
    "property list uchar int vertex_indices",
    "end_header",
  ];
  const body = verts.map((p, i) => `${p.join(" ")}${colours ? ` ${(i * 40) % 256} 128 ${255 - ((i * 40) % 256)}` : ""}`);
  const faces = tris.map((_, i) => `3 ${i * 3} ${i * 3 + 1} ${i * 3 + 2}`);
  return textBuffer([...head, ...body, ...faces].join("\n"));
}

/** A one-triangle GLB. `extra` keys replace the JSON's own (`images`,
 *  `nodes`, `accessors`, ...). `tail` bytes follow the triangle in the BIN
 *  chunk (reachable as byte offset 44, e.g. an embedded image); the buffer's
 *  byteLength follows them unless `extra` gives `buffers`. */
export function glb(extra: Record<string, unknown> = {}, tail: Uint8Array = new Uint8Array(0)): ArrayBuffer {
  const binLength = 44 + Math.ceil(tail.length / 4) * 4;
  const bin = new ArrayBuffer(binLength);
  const dv = new DataView(bin);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((c, i) => dv.setFloat32(i * 4, c, true));
  [0, 1, 2].forEach((c, i) => dv.setUint16(36 + i * 2, c, true));
  new Uint8Array(bin).set(tail, 44);
  const json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: binLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
      { buffer: 0, byteOffset: 36, byteLength: 6, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
    ],
    ...extra,
  };
  let text = JSON.stringify(json);
  while (text.length % 4) text += " ";
  const jsonBytes = new TextEncoder().encode(text);
  const total = 12 + 8 + jsonBytes.length + 8 + bin.byteLength;
  const out = new ArrayBuffer(total);
  const v = new DataView(out);
  v.setUint32(0, 0x46546c67, true);
  v.setUint32(4, 2, true);
  v.setUint32(8, total, true);
  v.setUint32(12, jsonBytes.length, true);
  v.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(out, 20, jsonBytes.length).set(jsonBytes);
  const o = 20 + jsonBytes.length;
  v.setUint32(o, bin.byteLength, true);
  v.setUint32(o + 4, 0x004e4942, true);
  new Uint8Array(out, o + 8).set(new Uint8Array(bin));
  return out;
}

/** The first bytes of a PNG: signature and an IHDR of the given size. */
export function pngHeader(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33);
  const dv = new DataView(b.buffer);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  dv.setUint32(8, 13);
  b.set([0x49, 0x48, 0x44, 0x52], 12);
  dv.setUint32(16, width);
  dv.setUint32(20, height);
  return b;
}

/** A GLB whose BIN chunk also holds `image` as a bufferView (index 2) that
 *  `images[0]` points at, declared as `mimeType`. */
export function glbWithImage(image: Uint8Array, mimeType = "image/png", extra: Record<string, unknown> = {}): ArrayBuffer {
  return glb(
    {
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
        { buffer: 0, byteOffset: 36, byteLength: 6, target: 34963 },
        { buffer: 0, byteOffset: 44, byteLength: image.length },
      ],
      images: [{ bufferView: 2, mimeType }],
      ...extra,
    },
    image,
  );
}
