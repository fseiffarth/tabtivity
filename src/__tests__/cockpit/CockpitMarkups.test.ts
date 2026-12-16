/**
 * The desktop's list of project-wide markup objects (`docs/markup_objects_plan.md`
 * §4): the cockpit's Markups group (`buildDecisions`: every open markup listed,
 * those that wait on the reader first and counted), the Files tree's pen
 * markers (`markupMarks`), an agent tab's way back (`markupsForTab`) and the
 * pending "enter Mark up" request a viewer takes once shown.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { buildDecisions } from "../../lib/cockpit/decisions";
import type { DesktopMarkupSummary } from "../../lib/viewers/markups";
import { markupForFile, markupMarks, markupsForTab, useMarkupsStore } from "../../stores/viewers/markups";

const row = (id: string, over: Partial<DesktopMarkupSummary> = {}): DesktopMarkupSummary => ({
  id,
  kind: "pdf",
  file: `paper/${id}.pdf`,
  fileName: `${id}.pdf`,
  missing: false,
  rev: 1,
  updated: "2026-12-16T10:00:00Z",
  unsent: 1,
  sent: 0,
  ticked: 0,
  asks: 0,
  rounds: [],
  ...over,
});

afterEach(() => {
  vi.useRealTimers();
  useMarkupsStore.setState({ byProject: {}, stale: {}, enter: null });
});

describe("the Markups group", () => {
  it("lists every open markup, those waiting on the reader first, and counts only those", () => {
    const quiet = row("mk-00000001", { updated: "2026-12-16T12:00:00Z" });
    const asking = row("mk-00000002", { asks: 1 });
    const ticked = row("mk-00000003", { ticked: 2, sent: 2, unsent: 0 });
    const d = buildDecisions({
      rows: [],
      push: [],
      schedules: [],
      markup: [quiet, asking, ticked].map((markup) => ({ projectId: "p1", markup })),
      alerts: [],
      names: {},
    });
    expect(d.items.markup.map((ref) => ref.markup.id)).toEqual(["mk-00000002", "mk-00000003", "mk-00000001"]);
    expect(d.items.markup.map((ref) => ref.needs)).toEqual([true, true, false]);
    expect(d.groups).toEqual([{ id: "markup", count: 2 }]);
    expect(d.total).toBe(2);
  });

  it("is drawn, uncounted, while open markups wait on nobody", () => {
    const d = buildDecisions({ rows: [], push: [], schedules: [], markup: [{ projectId: "p1", markup: row("mk-00000001") }], alerts: [], names: {} });
    expect(d.groups).toEqual([{ id: "markup", count: 0 }]);
    expect(d.total).toBe(0);
  });
});

describe("markers and the way back", () => {
  it("marks each file with an open markup, `needs` while it waits on the reader; a missing file gets none", () => {
    const rows = [row("a"), row("b", { asks: 1 }), row("c", { missing: true })];
    expect(markupMarks(rows)).toEqual({ "paper/a.pdf": "open", "paper/b.pdf": "needs" });
    expect(markupForFile(rows, "paper\\b.pdf")?.id).toBe("b");
  });

  it("leads an agent tab back to the markup whose newest round went there and is out — or waits on the reader", () => {
    const at = (minute: number) => `2026-12-16T10:0${minute}:00Z`;
    const out = row("out", { rounds: [{ id: "r1", at: at(1), state: "done", target: "s2" }, { id: "r2", at: at(2), state: "out", target: "s1" }] });
    const elsewhere = row("elsewhere", { rounds: [{ id: "r1", at: at(1), state: "out", target: "s1" }, { id: "r2", at: at(2), state: "out", target: "s2" }] });
    const done = row("done", { rounds: [{ id: "r1", at: at(1), state: "done", target: "s1" }] });
    const doneAsking = row("asking", { asks: 1, rounds: [{ id: "r1", at: at(1), state: "done", target: "s1" }] });
    expect(markupsForTab([out, elsewhere, done, doneAsking], "s1").map((one) => one.id)).toEqual(["out", "asking"]);
    expect(markupsForTab([out], null)).toEqual([]);
  });
});

describe("the enter request", () => {
  it("is taken once, by the viewer of that file, while fresh", () => {
    vi.useFakeTimers();
    const store = useMarkupsStore.getState();
    store.requestEnter("p1", "/home/u/paper/a.pdf");
    expect(useMarkupsStore.getState().takeEnter("p1", "/home/u/paper/b.pdf")).toBe(false);
    expect(useMarkupsStore.getState().takeEnter("p1", "/home/u/paper/a.pdf")).toBe(true);
    expect(useMarkupsStore.getState().takeEnter("p1", "/home/u/paper/a.pdf")).toBe(false);
    store.requestEnter("p1", "/home/u/paper/a.pdf");
    vi.advanceTimersByTime(31_000);
    expect(useMarkupsStore.getState().takeEnter("p1", "/home/u/paper/a.pdf")).toBe(false);
  });

  it("a finished markup leaves the list at once", () => {
    useMarkupsStore.setState({ byProject: { p1: [row("a"), row("b")] } });
    useMarkupsStore.getState().drop("p1", "a");
    expect(useMarkupsStore.getState().byProject.p1.map((one) => one.id)).toEqual(["b"]);
  });
});
