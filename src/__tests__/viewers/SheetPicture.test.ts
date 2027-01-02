/** `sheetPicture`: what it draws, on a recording canvas (jsdom has none). */
import { afterEach, expect, it, vi } from "vitest";
import { sheetPicture } from "../../components/embed/pdf/sheetPicture";

afterEach(() => vi.restoreAllMocks());

it("draws the words into their places, the boxes, then the marks over them", async () => {
  const log: string[] = [];
  const sizes: [number, number][] = [];
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    sizes.push([this.width, this.height]);
    return new Proxy({} as Record<string, unknown>, {
      get: (own, key: string) =>
        key in own ? own[key] : key === "measureText" ? (str: string) => ({ width: str.length * 5 }) : (...args: unknown[]) => void log.push(`${key} ${args.filter((a) => typeof a !== "object").join(",")}`),
      set: (own, key: string, value) => { own[key] = value; return true; },
    }) as unknown as CanvasRenderingContext2D;
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => done(new Blob(["png"], { type: "image/png" })));

  const blob = await sheetPicture(
    { size: [800, 1100], runs: [{ str: "word ", x: 100, y: 40, w: 50, h: 20 }], boxes: [[10, 20, 30, 40]] },
    { size: [800, 1100], marks: [{ kind: "ink", color: "red", width: 2, points: [[100, 50, 0.5], [140, 50, 0.5]] }] },
  );
  expect(blob.type).toBe("image/png");
  // Both canvases at the layer's own size: under the desktop's bounds.
  expect(sizes).toEqual([[1200, 1650], [1200, 1650]]);
  expect(log).toContain("strokeRect 10,20,30,40");
  // "word " measures 25 and has 50 to fill.
  expect(log).toContain("translate 125,50");
  expect(log).toContain("scale 2,1");
  expect(log).toContain("fillText word,-12.5,0");
  expect(log.findIndex((line) => line.startsWith("drawImage"))).toBeLessThan(log.lastIndexOf("stroke "));
});
