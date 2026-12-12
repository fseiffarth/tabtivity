import { describe, expect, it } from "vitest";
import { CONTEXT_LOW_PERCENT, contextMeterPercent } from "../../../mobile-web/src/terminal/contextMeter";

describe("the context meter's fill", () => {
  it("reads the percentage the facts row prints, and nothing else", () => {
    expect(contextMeterPercent("63%")).toBe(63);
    expect(contextMeterPercent(" 12.5 % ")).toBe(12.5);
    expect(contextMeterPercent("0%")).toBe(0);
    // A missing or odd reading draws no bar: never a zero.
    for (const text of [undefined, "", "n/a", "63", "140%", "-3%", "63% left"]) expect(contextMeterPercent(text)).toBeNull();
    expect(CONTEXT_LOW_PERCENT).toBe(10);
  });
});
