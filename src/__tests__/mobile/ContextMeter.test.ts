import { describe, expect, it } from "vitest";
import { CONTEXT_LOW_PERCENT, contextMeterPercent, shownContextLeft } from "../../../mobile-web/src/terminal/contextMeter";

describe("the context left a chat shows", () => {
  it("is the share of Claude's whole window, not its status line's countdown to a compaction", () => {
    expect(shownContextLeft("claude", "48%", 79)).toBe("79%");
    expect(shownContextLeft("claude", "48%", undefined)).toBe("48%");
    expect(shownContextLeft("codex", "48%", 79)).toBe("48%");
    expect(shownContextLeft("codex", undefined, 0)).toBe("0%");
    expect(shownContextLeft("claude", undefined, undefined)).toBeUndefined();
  });
});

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
