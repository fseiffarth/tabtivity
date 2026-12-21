// deckBase.loadBase: a 200-page plate must not cost one worker round trip after
// another on every open. Pages are read several at a time, an unchanged PDF is
// described once per window, a talk window reads no text at all, and a load the
// view gave up on stops and frees its document.
import { beforeEach, describe, expect, it, vi } from "vitest";

const fileMtime = vi.fn(async () => 1000);
const readFileBytes = vi.fn(async () => new Uint8Array([1, 2, 3, 4]));
vi.mock("../../lib/files/fileAccess", () => ({
  fileMtime: (...a: unknown[]) => fileMtime(...(a as [])),
  readFileBytes: (...a: unknown[]) => readFileBytes(...(a as [])),
  readFileText: vi.fn(async () => {
    throw new Error("no nav");
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));

let inFlight = 0;
let maxInFlight = 0;
const textCalls = vi.fn();
const destroy = vi.fn(async () => {});
function fakeDoc(numPages: number) {
  return {
    numPages,
    loadingTask: { destroy },
    getPage: async (n: number) => ({
      getViewport: () => ({ width: 100, height: 50 }),
      getTextContent: async () => {
        textCalls(n);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 1));
        inFlight -= 1;
        return { items: [{ str: `page ${n}` }] };
      },
    }),
  };
}
const loadPdf = vi.fn(async () => fakeDoc(40));
vi.mock("../../lib/viewers/pdfLoad", () => ({ loadPdf: (...a: unknown[]) => loadPdf(...(a as [])) }));

import { loadBase } from "../../components/embed/deck/deckBase";

beforeEach(() => {
  inFlight = 0;
  maxInFlight = 0;
  textCalls.mockClear();
  destroy.mockClear();
  fileMtime.mockClear();
  readFileBytes.mockClear();
});

describe("deckBase.loadBase", () => {
  it("reads several pages at once and reports progress", async () => {
    const seen: number[] = [];
    const base = await loadBase("/p/a.pdf", null, { onProgress: (done) => seen.push(done) });
    expect(base.pages).toHaveLength(40);
    expect(base.pages[39]).toMatchObject({ page: 40, text: "page 40", items: 1 });
    expect(maxInFlight).toBeGreaterThan(1);
    expect(seen[seen.length - 1]).toBe(40);
  });

  it("describes an unchanged plate once: a reopen reads no page text", async () => {
    await loadBase("/p/b.pdf", null);
    textCalls.mockClear();
    const again = await loadBase("/p/b.pdf", null);
    expect(textCalls).not.toHaveBeenCalled();
    expect(again.pages[0]).toMatchObject({ page: 1, text: "page 1" });
  });

  it("reads the text again once the plate is rebuilt", async () => {
    await loadBase("/p/c.pdf", null);
    textCalls.mockClear();
    fileMtime.mockResolvedValueOnce(2000);
    await loadBase("/p/c.pdf", null);
    expect(textCalls).toHaveBeenCalledTimes(40);
  });

  it("a talk window reads no page text", async () => {
    const base = await loadBase("/p/d.pdf", null, { describe: false });
    expect(textCalls).not.toHaveBeenCalled();
    expect(base.pages).toEqual([]);
  });

  it("a load the view gave up on stops reading and frees its document", async () => {
    const ctl = new AbortController();
    const p = loadBase("/p/e.pdf", null, {
      signal: ctl.signal,
      onProgress: (done) => {
        if (done === 3) ctl.abort();
      },
    });
    await expect(p).rejects.toThrow();
    expect(textCalls.mock.calls.length).toBeLessThan(40);
    expect(destroy).toHaveBeenCalled();
  });
});
