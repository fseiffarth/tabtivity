import { describe, expect, it } from "vitest";
import { defaultQuad, detectDocument, isUsableQuad, orderQuad } from "../../../mobile-web/src/scan/detect";
import type { Point, Quad, Raster } from "../../../mobile-web/src/scan/types";

/** Small seeded PRNG (mulberry32) so every synthetic photo is the same each run. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The 3×3 homography taking the unit square onto `q` (tl,tr,br,bl), solved
 *  as a plain 8×8 linear system, then inverted: image → page coordinates. */
function imageToPage(q: Quad): (x: number, y: number) => [number, number] {
  const src = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = src[i];
    const { x, y } = q[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); b.push(y);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  const h = b.map((v, i) => v / A[i][i]);
  const m = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  // Inverse via the adjugate.
  const [a, bb, c, d, e, f, g, hh, ii] = m;
  const inv = [
    e * ii - f * hh, c * hh - bb * ii, bb * f - c * e,
    f * g - d * ii, a * ii - c * g, c * d - a * f,
    d * hh - e * g, bb * g - a * hh, a * e - bb * d,
  ];
  return (x, y) => {
    const w = inv[6] * x + inv[7] * y + inv[8];
    return [(inv[0] * x + inv[1] * y + inv[2]) / w, (inv[3] * x + inv[4] * y + inv[5]) / w];
  };
}

type Background = "dark" | "wood" | "grey";

interface Scene {
  width: number; height: number; quad: Quad; background: Background; seed: number;
  /** Multiplicative light falloff across the frame: 1 at the left, `1 - gradient` at the right. */
  gradient?: number;
  /** A soft diagonal shadow band (a hand or the phone) darkening by this much. */
  shadow?: number;
  /** Grey desk level (default 186): closer to the paper is harder. */
  greyLevel?: number;
  supersample?: number;
}

/** A synthetic photo: a bright page with dark text bars, perspective-mapped
 *  onto `quad`, over a textured background, under a lighting gradient. */
function render(s: Scene): Raster {
  const rnd = prng(s.seed);
  const { width: w, height: h } = s;
  const toPage = imageToPage(s.quad);
  // Text: rows of word bars in page coordinates.
  const ROW0 = 0.12, PITCH = 0.055, ROWS = 14;
  const rows: [number, number][][] = [];
  for (let r = 0; r < ROWS; r++) {
    const words: [number, number][] = [];
    let u = 0.1;
    const end = 0.6 + 0.3 * rnd();
    while (u < end) {
      const len = 0.03 + 0.08 * rnd();
      words.push([u, Math.min(end, u + len)]);
      u += len + 0.02;
    }
    rows.push(words);
  }
  const inBar = (u: number, v: number) => {
    const r = Math.floor((v - ROW0) / PITCH);
    if (r < 0 || r >= ROWS || v - ROW0 - r * PITCH > 0.02) return false;
    for (const [u0, u1] of rows[r]) if (u >= u0 && u <= u1) return true;
    return false;
  };
  const bg = (x: number, y: number): [number, number, number] => {
    if (s.background === "dark") return [55, 52, 50];
    if (s.background === "grey") { const l = s.greyLevel ?? 186; return [l, l, l + 2]; }
    const stripe = 18 * Math.sin((x * 0.25 + y * 0.9) / 7 + 2 * Math.sin(y / 40));
    return [150 + stripe, 100 + stripe * 0.7, 58 + stripe * 0.4];
  };
  const ss = s.supersample ?? 2;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const px = x + (sx + 0.5) / ss, py = y + (sy + 0.5) / ss;
          const [u, v] = toPage(px, py);
          let c: [number, number, number];
          if (u >= 0 && u <= 1 && v >= 0 && v <= 1) c = inBar(u, v) ? [40, 40, 45] : [238, 236, 230];
          else c = bg(px, py);
          r += c[0]; g += c[1]; b += c[2];
        }
      }
      let light = 1 - (s.gradient ?? 0.25) * (x / w);
      if (s.shadow) {
        const d = (x / w + y / h - 0.9) / 0.25;
        light *= 1 - s.shadow * Math.exp(-d * d);
      }
      const noise = (rnd() - 0.5) * (s.background === "dark" ? 30 : 14);
      const n = ss * ss;
      const i = (y * w + x) * 4;
      data[i] = (r / n) * light + noise;
      data[i + 1] = (g / n) * light + noise;
      data[i + 2] = (b / n) * light + noise;
      data[i + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

function expectCorners(found: Quad, want: Quad, longSide: number, tolerance = 0.03): void {
  for (let i = 0; i < 4; i++) {
    const d = Math.hypot(found[i].x - want[i].x, found[i].y - want[i].y);
    expect(d, `corner ${i}: found (${found[i].x.toFixed(1)}, ${found[i].y.toFixed(1)}) want (${want[i].x}, ${want[i].y})`)
      .toBeLessThanOrEqual(tolerance * longSide);
  }
}

const q = (...xy: number[]): Quad => [
  { x: xy[0], y: xy[1] }, { x: xy[2], y: xy[3] }, { x: xy[4], y: xy[5] }, { x: xy[6], y: xy[7] },
];

describe("Mobile scan page detection", () => {
  const cases: { name: string; scene: Scene }[] = [
    { name: "dark desk, mild perspective", scene: { width: 400, height: 300, background: "dark", seed: 1, quad: q(92, 42, 308, 58, 330, 268, 66, 252) } },
    { name: "wood desk, rotated page", scene: { width: 400, height: 300, background: "wood", seed: 2, quad: q(140, 30, 330, 80, 280, 280, 80, 225) } },
    { name: "light grey desk, lighting gradient", scene: { width: 400, height: 300, background: "grey", seed: 3, gradient: 0.4, quad: q(100, 50, 300, 40, 320, 270, 85, 260) } },
    { name: "portrait, strong keystone", scene: { width: 300, height: 400, background: "dark", seed: 4, quad: q(90, 70, 210, 70, 270, 370, 30, 370) } },
    { name: "a soft shadow across page and desk", scene: { width: 400, height: 300, background: "dark", seed: 13, shadow: 0.45, quad: q(105, 45, 315, 55, 305, 265, 80, 255) } },
    { name: "pale desk barely darker than the paper", scene: { width: 400, height: 300, background: "grey", seed: 14, greyLevel: 208, gradient: 0.2, quad: q(95, 40, 300, 52, 318, 262, 72, 250) } },
    { name: "wood desk, steep tilt the other way", scene: { width: 400, height: 300, background: "wood", seed: 5, gradient: 0.35, quad: q(60, 20, 345, 35, 300, 285, 105, 270) } },
  ];
  for (const { name, scene } of cases) {
    it(`finds the page: ${name}`, () => {
      const t0 = performance.now();
      const found = detectDocument(render(scene));
      const ms = performance.now() - t0;
      expect(found, name).not.toBeNull();
      expectCorners(found!.quad, scene.quad, Math.max(scene.width, scene.height));
      expect(found!.confidence).toBeGreaterThan(0.3);
      expect(found!.confidence).toBeLessThanOrEqual(1);
      expect(ms).toBeLessThan(1500);
    });
  }

  it("maps back to the input's coordinates for a large photo", () => {
    const k = 3;
    const quad = q(92 * k, 42 * k, 308 * k, 58 * k, 330 * k, 268 * k, 66 * k, 252 * k);
    const found = detectDocument(render({ width: 400 * k, height: 300 * k, background: "wood", seed: 7, quad, supersample: 1 }));
    expect(found).not.toBeNull();
    expectCorners(found!.quad, quad, 400 * k);
  });

  it("follows a page that runs off one edge of the frame to that edge", () => {
    // The bottom edge is below the photo: the side lines meet the frame's bottom.
    const scene: Scene = { width: 400, height: 300, background: "dark", seed: 8, quad: q(110, 40, 300, 50, 320, 380, 85, 370) };
    const found = detectDocument(render(scene));
    if (found) {
      const at = (a: Point, b: Point, y: number) => a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y);
      const want = q(110, 40, 300, 50, at(scene.quad[1], scene.quad[2], 300), 300, at(scene.quad[0], scene.quad[3], 300), 300);
      expectCorners(found.quad, want, 400, 0.04);
    }
  });

  it("does not invent a page from a sheet that fills the whole frame", () => {
    const scene: Scene = { width: 400, height: 300, background: "dark", seed: 9, quad: q(-30, -25, 430, -20, 425, 330, -35, 325) };
    const found = detectDocument(render(scene));
    if (found) expectCorners(found.quad, q(0, 0, 400, 0, 400, 300, 0, 300), 400, 0.06);
  });

  it("returns null for a blank frame and for noise", () => {
    const rnd = prng(11);
    const blank = new Uint8ClampedArray(400 * 300 * 4);
    const noise = new Uint8ClampedArray(400 * 300 * 4);
    for (let i = 0; i < blank.length; i += 4) {
      const b = 200 + (rnd() - 0.5) * 6;
      blank[i] = blank[i + 1] = blank[i + 2] = b;
      noise[i] = rnd() * 255; noise[i + 1] = rnd() * 255; noise[i + 2] = rnd() * 255;
      blank[i + 3] = noise[i + 3] = 255;
    }
    expect(detectDocument({ data: blank, width: 400, height: 300 })).toBeNull();
    expect(detectDocument({ data: noise, width: 400, height: 300 })).toBeNull();
  });

  it("returns null for an empty textured desk", () => {
    // A page quad entirely outside the frame leaves only the background.
    const desk = render({ width: 400, height: 300, background: "wood", seed: 12, quad: q(-900, -900, -800, -900, -800, -800, -900, -800) });
    expect(detectDocument(desk)).toBeNull();
  });
});

describe("Mobile scan quad helpers", () => {
  it("orders any four points as tl, tr, br, bl", () => {
    const want = q(10, 10, 90, 12, 95, 80, 8, 78);
    const shuffled = [want[2], want[0], want[3], want[1]];
    expect(orderQuad(shuffled)).toEqual(want);
    expect(orderQuad([want[3], want[2], want[1], want[0]])).toEqual(want);
  });

  it("keeps a usable quad usable and rejects bad ones", () => {
    expect(isUsableQuad(q(10, 10, 90, 12, 95, 80, 8, 78), 100, 100)).toBe(true);
    // Concave: one corner pushed inside.
    expect(isUsableQuad(q(10, 10, 90, 10, 40, 40, 10, 90), 100, 100)).toBe(false);
    // Self-crossing bow tie.
    expect(isUsableQuad(q(10, 10, 90, 90, 90, 10, 10, 90), 100, 100)).toBe(false);
    // Tiny.
    expect(isUsableQuad(q(10, 10, 20, 10, 20, 20, 10, 20), 100, 100)).toBe(false);
    // Far outside the frame; a hair outside is fine.
    expect(isUsableQuad(q(-30, 10, 90, 10, 90, 90, 10, 90), 100, 100)).toBe(false);
    expect(isUsableQuad(q(-1, -1, 101, -1, 101, 101, -1, 101), 100, 100)).toBe(true);
    // Degenerate: three corners on one line.
    expect(isUsableQuad(q(10, 10, 50, 10, 90, 10, 50, 90), 100, 100)).toBe(false);
    expect(isUsableQuad(q(NaN, 10, 90, 10, 90, 90, 10, 90), 100, 100)).toBe(false);
  });

  it("insets the default quad by about 6 % and keeps it usable", () => {
    const d = defaultQuad(1000, 500);
    expect(d[0]).toEqual({ x: 60, y: 30 });
    expect(d[2]).toEqual({ x: 940, y: 470 });
    expect(isUsableQuad(d, 1000, 500)).toBe(true);
    expect(orderQuad(d)).toEqual(d);
  });
});
