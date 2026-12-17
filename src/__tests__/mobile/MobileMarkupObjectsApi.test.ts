/**
 * The phone's markup-object calls (`mobile-web/src/api.ts`) over the routes of
 * `docs/markup_objects_plan.md` §2.5, against an in-memory host behind a
 * stubbed `fetch`: the exact requests, the answers read, and the shared save
 * queue (`createMarkupSync`) running over the phone's transport.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { phoneMarkupsFake, type PhoneMarkupsFake } from "../helpers/phoneMarkupsFake";
import {
  answerMarkupAsk, dismissMarkupAsk, finishMarkup, listMarkups, markupSourceParam, markupsTransport, readMarkupAsks,
  readMarkupAt, readMarkupAttention, saveMarkupAt, setMarkupRoundState,
} from "../../../mobile-web/src/api";
import { addMark, EMPTY_LAYER, markSent } from "../../../mobile-web/src/markup/layer";
import { createMarkupSync } from "../../../mobile-web/src/markup/sync";
import { encodeChange } from "../../../mobile-web/src/markup/wire";

const INK = { kind: "ink" as const, color: "red" as const, width: 2, points: [[10, 10, 0.5], [40, 30, 0.5]] as [number, number, number][] };
const BOX = { kind: "box" as const, color: "yellow" as const, rect: [100, 200, 80, 40] as [number, number, number, number] };
const ONE = addMark(EMPTY_LAYER, 1, [600, 800], INK);
const SOURCE = "files:tok-paper";

type Seen = { method: string; url: string; body: unknown };
const last = <T,>(list: readonly T[]): T => list[list.length - 1];
let host: PhoneMarkupsFake;
let seen: Seen[];
let extra: (url: string) => Response | undefined;

beforeEach(() => {
  host = phoneMarkupsFake();
  seen = [];
  extra = () => undefined;
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push({ method: init?.method ?? "GET", url, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    return extra(url) ?? host.handle(url, init) ?? new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("markupSourceParam", () => {
  it("names a project file by its token and an outbox copy by its leaf", () => {
    expect(markupSourceParam({ files: "tok-1" })).toBe("files:tok-1");
    expect(markupSourceParam({ outbox: "20261001-120000-plot.png" })).toBe("outbox:20261001-120000-plot.png");
  });
});

describe("the markup routes", () => {
  it("reads and writes a file's object at its source, base null for a new one", async () => {
    expect(await readMarkupAt("p 1", SOURCE)).toBeNull();
    expect(seen[0]).toMatchObject({ method: "GET", url: `/api/v1/projects/p%201/markups/at?source=${encodeURIComponent(SOURCE)}` });
    const change = encodeChange(EMPTY_LAYER, ONE);
    const saved = await saveMarkupAt("p1", SOURCE, null, change);
    expect(saved).toEqual({ id: expect.stringMatching(/^mk-/), rev: 1, ended: false });
    expect(seen[1]).toEqual({ method: "PUT", url: `/api/v1/projects/p1/markups/at?source=${encodeURIComponent(SOURCE)}`, body: { base: null, change } });
    const object = await readMarkupAt("p1", SOURCE);
    expect(object).toMatchObject({ id: saved.id, rev: 1 });
    // A stale base is refused as a conflict.
    await expect(saveMarkupAt("p1", SOURCE, 0, change)).rejects.toMatchObject({ status: 409, code: "conflict" });
  });

  it("lists the open markups, dropping rows it cannot read", async () => {
    host.seed(SOURCE, ONE, { file: { token: "tok-paper", name: "paper.pdf", kind: "application/pdf", size: 9, modified: 1, place: "docs" } });
    host.round(SOURCE, { id: "r1", tab: "tab-7" });
    extra = (url) => (url === "/api/v1/projects/p2/markups"
      ? new Response(JSON.stringify({ markups: [{ id: "nope", fileName: "x", rev: 1 }, { id: "mk-0000000a", fileName: "a.pdf", rev: 2, rounds: [{ id: "r", at: "t", state: "weird" }] }, null] }))
      : undefined);
    const [row] = await listMarkups("p1");
    expect(row).toMatchObject({ fileName: "paper.pdf", unsent: 1, sent: 0, asks: 0, outbox: null, rounds: [{ id: "r1", state: "out", tab: "tab-7" }] });
    expect(await listMarkups("p2")).toEqual([expect.objectContaining({ id: "mk-0000000a", unsent: 0, rounds: [], file: null, outbox: null, kind: "pdf" })]);
    // An outbox copy's markup names its leaf, the source it opens by.
    host.seed("outbox:20261001-120000-plot.png", ONE);
    expect((await listMarkups("p1")).find((markup) => markup.fileName === "20261001-120000-plot.png")?.outbox).toBe("20261001-120000-plot.png");
  });

  it("finishes, sets a round's state, and answers or dismisses an ask by the markup's routes", async () => {
    const object = host.seed(SOURCE, ONE);
    host.round(SOURCE, { id: "r1", tab: "tab-7" });
    host.ask(SOURCE, { id: "ask-1", questions: [] }, "tab-7");
    host.ask(SOURCE, { id: "ask-2", questions: [] }, "tab-8");
    expect((await readMarkupAsks("p1", object.id)).map((ask) => [ask.id, ask.tab])).toEqual([["ask-1", "tab-7"], ["ask-2", "tab-8"]]);
    await answerMarkupAsk("p1", object.id, "ask-1", [{ options: [0] }]);
    await dismissMarkupAsk("p1", object.id, "ask-2");
    expect(seen.filter((call) => call.method === "POST").map((call) => [call.url, call.body])).toEqual([
      [`/api/v1/projects/p1/markups/${object.id}/answer`, { ask_id: "ask-1", answers: [{ options: [0] }] }],
      [`/api/v1/projects/p1/markups/${object.id}/dismiss`, { ask_id: "ask-2" }],
    ]);
    expect(await setMarkupRoundState("p1", object.id, "r1", "done")).toEqual({ rev: expect.any(Number), ended: false });
    expect(last(seen)).toMatchObject({ url: `/api/v1/projects/p1/markups/${object.id}/rounds/r1`, body: { state: "done" } });
    await finishMarkup("p1", object.id);
    expect(last(seen)).toMatchObject({ method: "POST", url: `/api/v1/projects/p1/markups/${object.id}/finish` });
    expect(await readMarkupAt("p1", SOURCE)).toBeNull();
  });

  it("reads Home's counts per project, keeping only the ones that wait", async () => {
    extra = (url) => (url === "/api/v1/markups/attention"
      ? new Response(JSON.stringify({ projects: { a: { asks: 2, ticked: 0 }, b: { asks: 0, ticked: 0 }, c: { ticked: 3 }, d: "x" } }))
      : undefined);
    expect(await readMarkupAttention()).toEqual({ a: { asks: 2, ticked: 0 }, c: { asks: 0, ticked: 3 } });
  });
});

describe("createMarkupSync over the phone's transport", () => {
  it("writes each change against the revision it knows, and merges another device's write on a conflict", async () => {
    const sync = createMarkupSync(markupsTransport("p1"), SOURCE);
    expect(await sync.load()).toBeNull();
    sync.save({ layer: ONE, message: "", fingerprint: { size: 9, modified: 1 }, kind: "pdf" });
    await sync.flush();
    expect(host.saves.map((save) => save.base)).toEqual([null]);
    // Another device draws a box on page 2 meanwhile.
    host.foreign(SOURCE, encodeChange(EMPTY_LAYER, addMark(EMPTY_LAYER, 2, [600, 800], BOX)));
    const mine = addMark(ONE, 1, [600, 800], BOX);
    sync.save({ layer: mine, message: "" });
    await sync.flush();
    // Page 1 alone was written: page 2 never moved under it, so no conflict.
    expect(last(host.saves)).toMatchObject({ base: 1, change: { pages: { 1: expect.anything() } } });
    expect(host.layer(SOURCE)?.pages[1].marks).toHaveLength(2);
    expect(host.layer(SOURCE)?.pages[2].marks).toHaveLength(1);
    sync.dispose();
  });

  it("takes a Submit's write as the object, and does not write the view's older layer back before the view drew it", async () => {
    let shown = ONE;
    const sync = createMarkupSync(markupsTransport("p1"), SOURCE, { view: () => ({ layer: shown, message: "" }) });
    await sync.load();
    sync.save({ layer: ONE, message: "", kind: "pdf" });
    await sync.flush();
    // The host writes the object after the Submit, with the round.
    const after = markSent(ONE, [1], "abcd1234");
    const recorded = host.foreign(SOURCE, encodeChange(ONE, after));
    host.round(SOURCE, { id: "abcd1234", tab: "t1" });
    const writes = host.saves.length;
    // The view still shows `ONE` (its next render brings `after`).
    sync.acknowledge({ layer: after, message: "" }, recorded);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await sync.flush();
    expect(host.saves.length).toBe(writes);
    expect(host.layer(SOURCE)).toEqual(after);
    expect(sync.current()?.rounds.map((round) => round.id)).toEqual(["abcd1234"]);
    shown = after;
    sync.dispose();
  });
});
