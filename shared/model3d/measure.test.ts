import { Box3, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { cutPlane, cutPosition } from "./cut";
import { Measurement, distanceBetween, isPick } from "./measure";

describe("Measurement", () => {
  it("measures the distance between two picks", () => {
    const m = new Measurement();
    expect(m.add([0, 0, 0])).toEqual({ points: 1, distance: null });
    expect(m.add([3, 4, 0])).toEqual({ points: 2, distance: 5 });
  });

  it("starts over on a third pick", () => {
    const m = new Measurement();
    m.add([0, 0, 0]);
    m.add([1, 0, 0]);
    expect(m.add([5, 5, 5])).toEqual({ points: 1, distance: null });
    expect(m.points).toEqual([[5, 5, 5]]);
  });

  it("clears", () => {
    const m = new Measurement();
    m.add([0, 0, 0]);
    expect(m.clear()).toEqual({ points: 0, distance: null });
  });

  it("distanceBetween is the euclidean distance", () => {
    expect(distanceBetween([1, 2, 3], [1, 2, 3])).toBe(0);
    expect(distanceBetween([0, 0, 0], [1, 2, 2])).toBe(3);
  });
});

describe("isPick", () => {
  it("is a pick under 6 px of movement, an orbit from there on", () => {
    expect(isPick(0, 0)).toBe(true);
    expect(isPick(3, 4)).toBe(true);
    expect(isPick(6, 0)).toBe(false);
    expect(isPick(5, 5)).toBe(false);
  });
});

describe("cut plane", () => {
  const bounds = new Box3(new Vector3(-2, 0, 10), new Vector3(2, 8, 30));

  it("places the slider across the box and clamps it", () => {
    expect(cutPosition(bounds, "x", 0.5)).toBe(0);
    expect(cutPosition(bounds, "y", 0.25)).toBe(2);
    expect(cutPosition(bounds, "z", 1)).toBe(30);
    expect(cutPosition(bounds, "z", 2)).toBe(30);
    expect(cutPosition(bounds, "z", -1)).toBe(10);
    expect(cutPosition(bounds, "z", Number.NaN)).toBe(10);
  });

  it("keeps the high side of the axis, three clipping what is negative", () => {
    const plane = cutPlane(bounds, { axis: "y", at: 0.5, flip: false });
    expect(plane.distanceToPoint(new Vector3(0, 6, 0))).toBeGreaterThan(0);
    expect(plane.distanceToPoint(new Vector3(0, 2, 0))).toBeLessThan(0);
    expect(plane.distanceToPoint(new Vector3(0, 4, 0))).toBeCloseTo(0);
  });

  it("flip keeps the low side", () => {
    const plane = cutPlane(bounds, { axis: "z", at: 0.5, flip: true });
    expect(plane.distanceToPoint(new Vector3(0, 0, 12))).toBeGreaterThan(0);
    expect(plane.distanceToPoint(new Vector3(0, 0, 28))).toBeLessThan(0);
    expect(plane.distanceToPoint(new Vector3(0, 0, 20))).toBeCloseTo(0);
  });
});
