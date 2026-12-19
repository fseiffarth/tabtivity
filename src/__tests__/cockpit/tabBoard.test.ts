/**
 * The Board's pure readings: path overlap by whole components, the warnings
 * where two tabs claim or changed the same path, and the timeline's order.
 */
import { describe, expect, it } from "vitest";

import { boardWarnings, pathsOverlap, timeline } from "../../lib/cockpit/tabBoard";
import type { TabMessage, TabMessagesClaim } from "../../lib/window/tabsMcp";

const claim = (tab: string, ...paths: string[]): TabMessagesClaim => ({ tab, class: "cloud", paths, atMs: 1 });
const message = (id: string, sentAtMs: number): TabMessage => ({ id, fromTab: "a", toTab: "b", sentAt: "", text: id, read: false, sentAtMs });

describe("pathsOverlap", () => {
  it("is equality or a prefix by whole components, never by characters", () => {
    expect(pathsOverlap("src/a.ts", "src/a.ts")).toBe(true);
    expect(pathsOverlap("src/", "src/a.ts")).toBe(true);
    expect(pathsOverlap("src/a.ts", "src")).toBe(true);
    expect(pathsOverlap("src", "srcx/a.ts")).toBe(false);
    expect(pathsOverlap("src/a.ts", "src/b.ts")).toBe(false);
    expect(pathsOverlap("docs/", "src/")).toBe(false);
  });
});

describe("boardWarnings", () => {
  it("names the deeper path when two tabs claim overlapping ones", () => {
    const w = boardWarnings([claim("b", "src/a.ts"), claim("a", "src/")], null);
    expect(w).toEqual([{ kind: "claimed", path: "src/a.ts", tabs: ["a", "b"] }]);
  });

  it("says nothing for disjoint claims or one tab's own overlapping paths", () => {
    expect(boardWarnings([claim("a", "src/", "src/a.ts"), claim("b", "docs/")], null)).toEqual([]);
  });

  it("flags a file two tabs changed, and one a tab changed that another claims", () => {
    const changed = { partial: false, tabs: [{ tab: "a", files: ["x.rs", "y.rs"] }, { tab: "b", files: ["y.rs"] }] };
    const w = boardWarnings([claim("c", "x.rs")], changed);
    expect(w).toContainEqual({ kind: "changed", path: "y.rs", tabs: ["a", "b"] });
    expect(w).toContainEqual({ kind: "claimedChanged", path: "x.rs", tabs: ["c", "a"] });
    expect(w).toHaveLength(2);
  });

  it("does not warn a tab about its own claim over its own change", () => {
    expect(boardWarnings([claim("a", "x.rs")], { partial: false, tabs: [{ tab: "a", files: ["x.rs"] }] })).toEqual([]);
  });
});

describe("timeline", () => {
  it("is oldest first and stable for equal times", () => {
    const rows = timeline([message("m3", 30), message("m2", 10), message("m1", 10)]);
    expect(rows.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
  });
});
