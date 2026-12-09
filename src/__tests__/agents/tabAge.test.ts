import { describe, expect, it } from "vitest";
import {
  TAB_AGE_FULL_MS,
  TAB_AGE_MIN_FRACTION,
  TAB_AGE_STUB_MS,
  tabAgeFraction,
  tabAgeStyle,
} from "../../lib/agents/tabAge";

const NOW = 1_765_000_000_000;
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

describe("tabAgeFraction", () => {
  it("has no reading without a mark", () => {
    for (const at of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(tabAgeFraction(at, NOW)).toBeUndefined();
    }
  });

  it("is full within the hour, and for a mark ahead of the clock", () => {
    expect(tabAgeFraction(NOW, NOW)).toBe(1);
    expect(tabAgeFraction(NOW - TAB_AGE_FULL_MS, NOW)).toBe(1);
    expect(tabAgeFraction(NOW + 5 * 60_000, NOW)).toBe(1);
  });

  it("is a stub at a week and beyond", () => {
    expect(tabAgeFraction(NOW - TAB_AGE_STUB_MS, NOW)).toBe(TAB_AGE_MIN_FRACTION);
    expect(tabAgeFraction(NOW - 90 * DAY, NOW)).toBe(TAB_AGE_MIN_FRACTION);
  });

  it("shortens steadily in between, on a log scale", () => {
    const ages = [2 * HOUR, 6 * HOUR, DAY, 3 * DAY, 6 * DAY];
    const fractions = ages.map((age) => tabAgeFraction(NOW - age, NOW)!);
    for (let i = 1; i < fractions.length; i++) expect(fractions[i]).toBeLessThan(fractions[i - 1]);
    for (const f of fractions) {
      expect(f).toBeLessThan(1);
      expect(f).toBeGreaterThan(TAB_AGE_MIN_FRACTION);
    }
    // A day sits a little past the middle of the hour-to-week span.
    expect(tabAgeFraction(NOW - DAY, NOW)).toBeCloseTo(0.454, 2);
  });
});

describe("tabAgeStyle", () => {
  it("writes a unitless fraction rounded to whole percent", () => {
    expect(tabAgeStyle(0.4567)).toEqual({ "--tab-age": "0.46" });
    expect(tabAgeStyle(1)).toEqual({ "--tab-age": "1" });
  });
});
