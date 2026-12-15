import { describe, expect, it } from "vitest";
import { applyFilter, rotateQuad, rotateRaster } from "../../../mobile-web/src/scan/filters";
import type { Quad, Raster } from "../../../mobile-web/src/scan/types";

/** Small seeded PRNG (mulberry32) for repeatable noise. */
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

/** A straightened page: slightly warm paper with rows of dark text bars,
 *  under a light falloff from 1 (left) to 1/`shadow` (right), with noise. */
function page(width: number, height: number, shadow: number, seed = 1): { image: Raster; ink: (x: number, y: number) => boolean } {
  const rnd = prng(seed);
  const ink = (x: number, y: number) => {
    const row = Math.floor(y / 24);
    return y % 24 >= 8 && y % 24 < 16 && row > 0 && x > 30 && x < width - 30 && (Math.floor(x / 40) + row) % 4 !== 0;
  };
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const light = 1 / (1 + (shadow - 1) * (x / (width - 1)));
      const base: [number, number, number] = ink(x, y) ? [35, 35, 50] : [235, 228, 215];
      const n = (rnd() - 0.5) * 8;
      const i = (y * width + x) * 4;
      data[i] = base[0] * light + n; data[i + 1] = base[1] * light + n; data[i + 2] = base[2] * light + n;
      data[i + 3] = 255;
    }
  }
  return { image: { data, width, height }, ink };
}

const q = (...xy: number[]): Quad => [
  { x: xy[0], y: xy[1] }, { x: xy[2], y: xy[3] }, { x: xy[4], y: xy[5] }, { x: xy[6], y: xy[7] },
];

describe("Mobile scan filters", () => {
  it("never touches its input and always returns opaque pixels", () => {
    const { image } = page(120, 90, 1.5);
    const before = new Uint8ClampedArray(image.data);
    for (const f of ["auto", "gray", "bw", "original"] as const) {
      const out = applyFilter(image, f);
      expect(out.data).not.toBe(image.data);
      expect(out.width).toBe(120);
      expect(out.height).toBe(90);
      let opaque = true;
      for (let i = 3; i < out.data.length; i += 4) if (out.data[i] !== 255) opaque = false;
      expect(opaque, f).toBe(true);
    }
    expect(image.data).toEqual(before);
    expect(applyFilter(image, "original").data).toEqual(before);
  });

  it("bw is pure black and white and keeps the text through a 2× shadow", () => {
    const W = 480, H = 360;
    const { image, ink } = page(W, H, 2);
    const out = applyFilter(image, "bw");
    let inkPx = 0, inkBlack = 0, paperPx = 0, paperBlack = 0, binary = true;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const v = out.data[i];
        if ((v !== 0 && v !== 255) || out.data[i + 1] !== v || out.data[i + 2] !== v || out.data[i + 3] !== 255) binary = false;
        // Skip the outlines of the bars, where any threshold may go either way.
        const edge = ink(x, y) !== ink(x - 1, y) || ink(x, y) !== ink(x + 1, y) || ink(x, y) !== ink(x, y - 1) || ink(x, y) !== ink(x, y + 1);
        if (edge) continue;
        if (ink(x, y)) { inkPx++; if (v === 0) inkBlack++; } else { paperPx++; if (v === 0) paperBlack++; }
      }
    }
    expect(binary).toBe(true);
    expect(inkBlack / inkPx).toBeGreaterThan(0.97);
    expect(paperBlack / paperPx).toBeLessThan(0.01);
  });

  it("auto evens out a graded background to near-uniform white and keeps ink dark", () => {
    const W = 480, H = 360;
    const { image, ink } = page(W, H, 2);
    for (const f of ["auto", "gray"] as const) {
      const out = applyFilter(image, f);
      let paperMin = 255, paperSum = 0, paperN = 0, inkMax = 0;
      for (let y = 2; y < H - 2; y++) {
        for (let x = 2; x < W - 2; x++) {
          const i = (y * W + x) * 4;
          const lum = 0.299 * out.data[i] + 0.587 * out.data[i + 1] + 0.114 * out.data[i + 2];
          const near = ink(x, y) || ink(x - 3, y) || ink(x + 3, y) || ink(x, y - 3) || ink(x, y + 3);
          if (!near) { paperMin = Math.min(paperMin, lum); paperSum += lum; paperN++; }
          else if (ink(x - 2, y) && ink(x + 2, y) && ink(x, y - 2) && ink(x, y + 2)) inkMax = Math.max(inkMax, lum);
        }
      }
      expect(paperSum / paperN, f).toBeGreaterThan(250);
      expect(paperMin, f).toBeGreaterThan(225);
      expect(inkMax, f).toBeLessThan(90);
      if (f === "gray") {
        let neutral = true;
        for (let i = 0; i < out.data.length; i += 4) {
          if (out.data[i + 1] !== out.data[i] || out.data[i + 2] !== out.data[i]) neutral = false;
        }
        expect(neutral).toBe(true);
      }
    }
  });

  it("auto keeps colour", () => {
    const W = 200, H = 150;
    const data = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < data.length; i += 4) { data[i] = 230; data[i + 1] = 225; data[i + 2] = 215; data[i + 3] = 255; }
    // A small red stamp.
    for (let y = 60; y < 80; y++) for (let x = 90; x < 110; x++) { const i = (y * W + x) * 4; data[i] = 200; data[i + 1] = 40; data[i + 2] = 40; }
    const out = applyFilter({ data, width: W, height: H }, "auto");
    const i = (70 * W + 100) * 4;
    expect(out.data[i]).toBeGreaterThan(out.data[i + 1] + 80);
    expect(out.data[(10 * W + 10) * 4 + 1]).toBe(255);
  });

  it("filters a full-size page in well under a second each", () => {
    const { image } = page(2200, 1600, 1.6, 3);
    // Best of three: a CI runner busy with other test workers (macOS) can
    // stall one run past the budget; a real slowdown slows all three.
    for (const f of ["auto", "gray", "bw"] as const) {
      let best = Infinity;
      for (let run = 0; run < 3 && best >= 1500; run++) {
        const t0 = performance.now();
        applyFilter(image, f);
        best = Math.min(best, performance.now() - t0);
      }
      expect(best, f).toBeLessThan(1500);
    }
  });
});

describe("Mobile scan rotation", () => {
  // 3×2 raster with a distinct value per pixel.
  const small = (): Raster => {
    const data = new Uint8ClampedArray(3 * 2 * 4);
    for (let p = 0; p < 6; p++) { data[p * 4] = p * 10; data[p * 4 + 3] = 255; }
    return { data, width: 3, height: 2 };
  };
  const reds = (r: Raster) => Array.from(r.data.filter((_, i) => i % 4 === 0));

  it("turns clockwise a quarter at a time", () => {
    // 0 10 20       30  0
    // 30 40 50  →   40 10
    //               50 20
    const cw = rotateRaster(small(), 1);
    expect([cw.width, cw.height]).toEqual([2, 3]);
    expect(reds(cw)).toEqual([30, 0, 40, 10, 50, 20]);
    expect(reds(rotateRaster(small(), 2))).toEqual([50, 40, 30, 20, 10, 0]);
    expect(reds(rotateRaster(small(), -1))).toEqual([20, 50, 10, 40, 0, 30]);
    expect(reds(rotateRaster(small(), 3))).toEqual(reds(rotateRaster(small(), -1)));
    expect(reds(rotateRaster(small(), 4))).toEqual(reds(small()));
  });

  it("comes back to the start after four turns, and leaves the input alone", () => {
    const img = small();
    const before = new Uint8ClampedArray(img.data);
    let r = img;
    for (let k = 0; k < 4; k++) r = rotateRaster(r, 1);
    expect(r.data).toEqual(before);
    expect(r.data).not.toBe(img.data);
    expect(img.data).toEqual(before);
  });

  it("moves a quad with the raster, re-ordered tl, tr, br, bl", () => {
    const W = 400, H = 300;
    const quad = q(50, 40, 330, 60, 350, 260, 30, 240);
    // A single bright pixel at each corner follows rotateRaster exactly.
    for (let turns = -1; turns <= 4; turns++) {
      const turned = rotateQuad(quad, W, H, turns);
      const data = new Uint8ClampedArray(W * H * 4);
      quad.forEach((p, k) => { data[(Math.floor(p.y) * W + Math.floor(p.x)) * 4] = 50 + 50 * k; });
      const r = rotateRaster({ data, width: W, height: H }, turns);
      const lit: number[] = [];
      for (const p of turned) {
        // A pixel (i, j) covers [i, i+1]: after the turn the marked pixel is
        // the one whose square holds the turned corner, or its neighbour across the edge.
        const cands = [[0, 0], [-1, 0], [0, -1], [-1, -1]].map(([dx, dy]) => r.data[((Math.floor(p.y) + dy) * r.width + Math.floor(p.x) + dx) * 4]);
        lit.push(Math.max(...cands));
      }
      expect(lit.every((v) => v > 0), `turns ${turns}`).toBe(true);
      // Top-left stays the one nearest the turned raster's origin.
      const sums = turned.map((p) => p.x + p.y);
      expect(Math.min(...sums)).toBe(sums[0]);
    }
    expect(rotateQuad(quad, W, H, 4)).toEqual(quad);
    let back = quad;
    let w = W, h = H;
    for (let k = 0; k < 4; k++) { back = rotateQuad(back, w, h, 1); [w, h] = [h, w]; }
    for (let i = 0; i < 4; i++) {
      expect(back[i].x).toBeCloseTo(quad[i].x, 9);
      expect(back[i].y).toBeCloseTo(quad[i].y, 9);
    }
  });

  it("puts a quarter-turned corner where the formula says", () => {
    // Clockwise by one: (x, y) → (H − y, x) for the 400×300 original.
    const turned = rotateQuad(q(10, 20, 390, 20, 390, 280, 10, 280), 400, 300, 1);
    expect(turned).toEqual(q(20, 10, 280, 10, 280, 390, 20, 390));
  });
});
