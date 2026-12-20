import { describe, expect, it } from "vitest";
import { foldPills, orderFolded } from "../../lib/projects/pillFold";

const base = { gap: 2, moreWidth: 40 };

describe("foldPills", () => {
  it("folds nothing while every pill fits", () => {
    expect(foldPills({ ...base, ids: ["a", "b"], widths: [100, 100], activeId: "a", available: 202 })).toEqual(new Set());
  });

  it("folds from the right end once the strip is full, leaving room for +N", () => {
    // 4 × 100 + gaps = 406 > 300; budget = 300 - 40 - 2 = 258 → two pills (202).
    const folded = foldPills({ ...base, ids: ["a", "b", "c", "d"], widths: [100, 100, 100, 100], activeId: null, available: 300 });
    expect([...folded]).toEqual(["c", "d"]);
  });

  it("never folds the current project: pills ahead of it fold instead", () => {
    const folded = foldPills({ ...base, ids: ["a", "b", "c", "d"], widths: [100, 100, 100, 100], activeId: "d", available: 300 });
    expect([...folded]).toEqual(["b", "c"]);
  });

  it("keeps the shown run contiguous: a short pill further right does not jump in", () => {
    const folded = foldPills({ ...base, ids: ["a", "b", "c"], widths: [100, 200, 20], activeId: null, available: 260 });
    expect([...folded]).toEqual(["b", "c"]);
  });

  it("keeps a current pill wider than the strip and folds everything else", () => {
    const folded = foldPills({ ...base, ids: ["a", "b"], widths: [50, 400], activeId: "b", available: 300 });
    expect([...folded]).toEqual(["a"]);
  });

  it("folds nothing before the strip has a width", () => {
    expect(foldPills({ ...base, ids: ["a"], widths: [100], activeId: null, available: 0 })).toEqual(new Set());
  });
});

describe("orderFolded", () => {
  it("lists waiting first, then working, then the rest in strip order", () => {
    const items = [
      { id: "a", urgency: "idle" as const },
      { id: "b", urgency: "working" as const },
      { id: "c", urgency: "waiting" as const },
      { id: "d", urgency: "idle" as const },
      { id: "e", urgency: "waiting" as const },
    ];
    expect(orderFolded(items).map((i) => i.id)).toEqual(["c", "e", "b", "a", "d"]);
  });
});
