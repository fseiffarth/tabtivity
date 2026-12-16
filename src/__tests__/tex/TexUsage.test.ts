import { beforeEach, describe, expect, it } from "vitest";
import {
  recordTexDocumentUsage,
  texGeneralUsage,
  texUsageDocKey,
  type TexUseCounts,
} from "../../lib/viewers/tex/texUsage";

const counts = (cmd: Record<string, number>, env: Record<string, number> = {}): TexUseCounts => ({
  cmd: new Map(Object.entries(cmd)),
  env: new Map(Object.entries(env)),
});

describe("texUsage — counts across the writer's documents", () => {
  beforeEach(() => localStorage.clear());

  it("sums other documents and leaves the current one out", () => {
    recordTexDocumentUsage("a", counts({ section: 3 }, { align: 1 }));
    recordTexDocumentUsage("b", counts({ section: 2, emph: 5 }));
    const g = texGeneralUsage("a");
    expect(g.cmd.get("section")).toBe(2);
    expect(g.cmd.get("emph")).toBe(5);
    expect(g.env.get("align")).toBeUndefined();
    expect(texGeneralUsage().cmd.get("section")).toBe(5);
  });

  it("replaces a document's snapshot rather than adding to it", () => {
    recordTexDocumentUsage("a", counts({ section: 3 }));
    recordTexDocumentUsage("a", counts({ section: 4 }));
    expect(texGeneralUsage().cmd.get("section")).toBe(4);
  });

  it("forgets the least recently gathered documents past the cap", () => {
    for (let i = 0; i < 45; i++) recordTexDocumentUsage(`d${i}`, counts({ [`c${i}`]: 1 }), i);
    const g = texGeneralUsage();
    expect(g.cmd.has("c0")).toBe(false);
    expect(g.cmd.has("c44")).toBe(true);
  });

  it("keeps the per-context counts across documents", () => {
    const withCtx = counts({ item: 3 });
    withCtx.ctx = new Map([["itemize", { cmd: new Map([["item", 3]]), env: new Map() }]]);
    recordTexDocumentUsage("a", withCtx);
    recordTexDocumentUsage("b", withCtx);
    expect(texGeneralUsage().ctx?.get("itemize")?.cmd.get("item")).toBe(6);
    expect(texGeneralUsage("a").ctx?.get("itemize")?.cmd.get("item")).toBe(3);
  });

  it("survives a corrupt store and never stores the path", () => {
    localStorage.setItem(Object.keys(localStorage)[0] ?? "x", "{");
    for (const k of Object.keys(localStorage)) localStorage.setItem(k, "not json");
    expect(texGeneralUsage().cmd.size).toBe(0);
    const key = texUsageDocKey("/home/someone/thesis/main.tex");
    expect(key).toMatch(/^[0-9a-f]{8}$/);
    recordTexDocumentUsage(key, counts({ section: 1 }));
    expect(JSON.stringify(localStorage)).not.toContain("thesis");
  });
});
