import { describe, expect, it } from "vitest";
import { SNAPSHOT_MAX_SIDE, SNAPSHOT_MIN_SIDE, parseModelView, sameModelView, snapshotSize, type ModelViewState } from "./view";

const VIEW: ModelViewState = {
  v: 1,
  position: [30, 20, 25],
  target: [0, 0, 0],
  up: "z",
  mode: "flat",
  cut: { axis: "x", at: 0.5, flip: true },
};

describe("parseModelView", () => {
  it("accepts a stored view and drops any extra field", () => {
    expect(parseModelView(JSON.parse(JSON.stringify({ ...VIEW, extra: 1 })))).toEqual(VIEW);
    expect(parseModelView({ ...VIEW, cut: null })).toEqual({ ...VIEW, cut: null });
    expect(parseModelView({ ...VIEW, cut: undefined })).toEqual({ ...VIEW, cut: null });
  });

  it("refuses anything malformed", () => {
    for (const bad of [
      null,
      "view",
      { ...VIEW, v: 2 },
      { ...VIEW, position: [1, 2] },
      { ...VIEW, position: [1, 2, Number.NaN] },
      { ...VIEW, position: [2e9, 0, 0] },
      { ...VIEW, target: [0, 0, 0], position: [0, 0, 0] },
      { ...VIEW, up: "x" },
      { ...VIEW, mode: "shaded" },
      { ...VIEW, cut: { axis: "w", at: 0.5, flip: false } },
      { ...VIEW, cut: { axis: "x", at: 1.5, flip: false } },
      { ...VIEW, cut: { axis: "x", at: 0.5, flip: "yes" } },
    ]) {
      expect(parseModelView(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("sameModelView", () => {
  it("compares every field", () => {
    expect(sameModelView(VIEW, structuredClone(VIEW))).toBe(true);
    expect(sameModelView(null, undefined)).toBe(true);
    expect(sameModelView(VIEW, null)).toBe(false);
    expect(sameModelView({ ...VIEW, position: [30, 20, 26] }, VIEW)).toBe(false);
    expect(sameModelView({ ...VIEW, mode: "smooth" }, VIEW)).toBe(false);
    expect(sameModelView({ ...VIEW, cut: null }, VIEW)).toBe(false);
    expect(sameModelView({ ...VIEW, cut: { axis: "x", at: 0.5, flip: false } }, VIEW)).toBe(false);
  });
});

describe("snapshotSize", () => {
  it("is the box at the pixel ratio, at most 2, whole pixels", () => {
    expect(snapshotSize(400, 300)).toEqual([400, 300]);
    expect(snapshotSize(400, 300, 2)).toEqual([800, 600]);
    expect(snapshotSize(400, 300, 3)).toEqual([800, 600]);
    expect(snapshotSize(400.4, 300.6, 1)).toEqual([400, 301]);
    expect(snapshotSize(400, 300, Number.NaN)).toEqual([400, 300]);
  });

  it("keeps the longest side within the cap and the aspect", () => {
    const [w, h] = snapshotSize(4000, 1000, 2);
    expect(w).toBe(SNAPSHOT_MAX_SIDE);
    expect(h).toBe(SNAPSHOT_MAX_SIDE / 4);
  });

  it("never goes below the minimum side", () => {
    expect(snapshotSize(0, 0)).toEqual([SNAPSHOT_MIN_SIDE, SNAPSHOT_MIN_SIDE]);
    expect(snapshotSize(10, 500)[0]).toBe(SNAPSHOT_MIN_SIDE);
  });
});
