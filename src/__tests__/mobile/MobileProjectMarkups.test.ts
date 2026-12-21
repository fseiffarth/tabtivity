/**
 * A project's open markups, read once for every surface that shows them
 * (`mobile-web/src/markup/projectMarkups.ts`): a failed read keeps the last
 * list and says so, a read that finds nothing new changes nothing, the tabs
 * a row names are read with the project's detail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { phoneMarkupsFake, type PhoneMarkupsFake } from "../helpers/phoneMarkupsFake";
import { noteTabs, projectMarkups, readProjectMarkups, resetProjectMarkupsForTests } from "../../../mobile-web/src/markup/projectMarkups";
import { addMark, EMPTY_LAYER } from "../../../mobile-web/src/markup/layer";

const LAYER = addMark(EMPTY_LAYER, 1, [600, 800], { kind: "box", color: "yellow", rect: [1, 2, 3, 4] });
let host: PhoneMarkupsFake;
let down = false;
let details = 0;

beforeEach(() => {
  resetProjectMarkupsForTests();
  host = phoneMarkupsFake();
  down = false;
  details = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (down) return new Response(JSON.stringify({ error: "desktop_unavailable" }), { status: 503 });
    if (url === "/api/v1/projects/p1") {
      details += 1;
      return new Response(JSON.stringify({ project: { id: "p1", name: "P" }, tabs: [{ id: "tab-7", label: "Review", kind: "agent" }], agents: [] }));
    }
    return host.handle(url, init) ?? new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  }));
});
afterEach(() => {
  resetProjectMarkupsForTests();
  vi.unstubAllGlobals();
});

describe("projectMarkups", () => {
  it("keeps the last list when a read fails, and the same list when nothing changed", async () => {
    expect(projectMarkups("p1").markups).toBeNull();
    host.seed("files:tok", LAYER);
    await readProjectMarkups("p1");
    const first = projectMarkups("p1").markups;
    expect(first).toHaveLength(1);
    await readProjectMarkups("p1");
    expect(projectMarkups("p1").markups).toBe(first);
    down = true;
    await readProjectMarkups("p1");
    expect(projectMarkups("p1")).toMatchObject({ markups: first, unreachable: true });
    down = false;
    await readProjectMarkups("p1");
    expect(projectMarkups("p1").unreachable).toBe(false);
  });

  it("reads the project's tabs on the first read, and takes a screen's own list", async () => {
    host.seed("files:tok", LAYER);
    host.round("files:tok", { id: "r1", tab: "tab-7" });
    await readProjectMarkups("p1");
    await vi.waitFor(() => expect(projectMarkups("p1").tabs.map((tab) => tab.id)).toEqual(["tab-7"]));
    expect(details).toBe(1);
    // Known now: the next read asks nothing more.
    await readProjectMarkups("p1");
    expect(details).toBe(1);
    noteTabs("p1", []);
    expect(projectMarkups("p1").tabs).toEqual([]);
  });
});
