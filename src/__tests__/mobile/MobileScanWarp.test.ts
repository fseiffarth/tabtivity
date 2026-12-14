import { describe, expect, it } from "vitest";
import { outputSize, warpPerspective } from "../../../mobile-web/src/scan/warp";
import type { Quad, Raster } from "../../../mobile-web/src/scan/types";

const q = (...xy: number[]): Quad => [
  { x: xy[0], y: xy[1] }, { x: xy[2], y: xy[3] }, { x: xy[4], y: xy[5] }, { x: xy[6], y: xy[7] },
];

/** The unit square → quad homography, solved as a plain 8×8 system (not the
 *  closed form the warp uses), so the two can check each other. */
function squareToQuad(quad: Quad): (u: number, v: number) => [number, number] {
  const src = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = src[i];
    const { x, y } = quad[i];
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
  const m = b.map((v, i) => v / A[i][i]);
  return (u, v) => {
    const w = m[6] * u + m[7] * v + 1;
    return [(m[0] * u + m[1] * v + m[2]) / w, (m[3] * u + m[4] * v + m[5]) / w];
  };
}

/** Checkerboard of `cell`-px squares, black and white, opaque. */
function checker(width: number, height: number, cell: number): Raster {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = ((Math.floor(x / cell) + Math.floor(y / cell)) & 1) ? 255 : 0;
      const i = (y * width + x) * 4;
      data[i] = v; data[i + 1] = 255 - v; data[i + 2] = v; data[i + 3] = 255;
    }
  }
  return { data, width, height };
}

describe("Mobile scan output size", () => {
  it("takes the longer of each opposite pair of edges", () => {
    expect(outputSize(q(0, 0, 200, 0, 180, 300, 10, 290), 5000)).toEqual({ width: 200, height: 301 });
  });

  it("caps the long side and keeps the aspect, never upscaling", () => {
    const s = outputSize(q(0, 0, 4000, 0, 4000, 3000, 0, 3000), 2000);
    expect(s).toEqual({ width: 2000, height: 1500 });
    expect(outputSize(q(0, 0, 300, 0, 300, 200, 0, 200), 2000)).toEqual({ width: 300, height: 200 });
    const portrait = outputSize(q(0, 0, 1000, 0, 1000, 3000, 0, 3000), 1500);
    expect(portrait).toEqual({ width: 500, height: 1500 });
  });

  it("is at least 1×1", () => {
    expect(outputSize(q(5, 5, 5, 5, 5, 5, 5, 5), 1000)).toEqual({ width: 1, height: 1 });
  });
});

describe("Mobile scan perspective warp", () => {
  it("copies the raster for the frame's own corners", async () => {
    const src = checker(37, 23, 4);
    const out = await warpPerspective(src, q(0, 0, 37, 0, 37, 23, 0, 23), { width: 37, height: 23 });
    expect(out.width).toBe(37);
    expect(out.height).toBe(23);
    expect(Array.from(out.data)).toEqual(Array.from(src.data));
  });

  it("straightens a skewed checkerboard back to the original", async () => {
    // Draw a 160×120 checker into a 300×260 photo through a known quad, then warp it back.
    const W = 160, H = 120;
    const flat = checker(W, H, 20);
    const quad = q(40, 30, 250, 55, 270, 230, 20, 200);
    const fwd = squareToQuad(quad);
    // Inverse lookup by sampling the page densely (nearest page pixel per photo pixel).
    const photo = { data: new Uint8ClampedArray(300 * 260 * 4), width: 300, height: 260 };
    const STEPS = 4;
    for (let py = 0; py < H * STEPS; py++) {
      for (let px = 0; px < W * STEPS; px++) {
        const [x, y] = fwd((px + 0.5) / (W * STEPS), (py + 0.5) / (H * STEPS));
        const xi = Math.floor(x), yi = Math.floor(y);
        const si = ((Math.floor(py / STEPS)) * W + Math.floor(px / STEPS)) * 4;
        const di = (yi * 300 + xi) * 4;
        photo.data[di] = flat.data[si]; photo.data[di + 1] = flat.data[si + 1];
        photo.data[di + 2] = flat.data[si + 2]; photo.data[di + 3] = 255;
      }
    }
    const out = await warpPerspective(photo, quad, { width: W, height: H });
    // Away from the cell borders (where resampling blends), every pixel matches.
    let checked = 0, wrong = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (x % 20 < 4 || x % 20 > 15 || y % 20 < 4 || y % 20 > 15) continue;
        const i = (y * W + x) * 4;
        checked++;
        if (Math.abs(out.data[i] - flat.data[i]) > 40 || Math.abs(out.data[i + 1] - flat.data[i + 1]) > 40) wrong++;
        expect(out.data[i + 3]).toBe(255);
      }
    }
    expect(checked).toBeGreaterThan(5000);
    expect(wrong).toBe(0);
  });

  it("samples bilinearly between pixels", async () => {
    // Two pixels, 0 and 200: the middle of a 2× stretch lands between them.
    const src: Raster = { data: new Uint8ClampedArray([0, 0, 0, 255, 200, 200, 200, 255]), width: 2, height: 1 };
    const out = await warpPerspective(src, q(0, 0, 2, 0, 2, 1, 0, 1), { width: 4, height: 1 });
    expect(Array.from(out.data.filter((_, i) => i % 4 === 0))).toEqual([0, 50, 150, 200]);
  });

  it("yields between slices and still finishes", async () => {
    const src = checker(300, 200, 10);
    let ticks = 0;
    const timer = setInterval(() => ticks++, 0);
    const out = await warpPerspective(src, q(10, 10, 290, 20, 280, 190, 5, 180), { width: 600, height: 30 }, { sliceMs: 0 });
    clearInterval(timer);
    expect(out.width).toBe(600);
    expect(out.height).toBe(30);
    expect(ticks).toBeGreaterThan(0);
  });

  it("rejects with an AbortError when aborted, before or during the warp", async () => {
    const src = checker(200, 200, 10);
    const quad = q(0, 0, 200, 0, 200, 200, 0, 200);
    const before = new AbortController();
    before.abort();
    await expect(warpPerspective(src, quad, { width: 200, height: 200 }, { signal: before.signal }))
      .rejects.toMatchObject({ name: "AbortError" });

    const during = new AbortController();
    const run = warpPerspective(src, quad, { width: 400, height: 400 }, { signal: during.signal, sliceMs: 0 });
    during.abort();
    await expect(run).rejects.toBeInstanceOf(DOMException);
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
  });

  it("warps a full-size page in reasonable time", async () => {
    const src = checker(1500, 1100, 25);
    const t0 = performance.now();
    const out = await warpPerspective(src, q(60, 40, 1450, 80, 1420, 1060, 30, 1020), { width: 2200, height: 1600 });
    const ms = performance.now() - t0;
    expect(out.data.length).toBe(2200 * 1600 * 4);
    expect(ms).toBeLessThan(3000);
  });
});
