/**
 * The shared markup-object core (`docs/markup_objects_plan.md` §3):
 * `object.ts` (attention, sort, landing, rounds), `wire.ts` (layer ⇄ wire,
 * the three-way merge), `sync.ts` (the one save queue against a fake backend
 * that keeps the plan's page-level compare-and-swap, §1.2) and the `store.ts`
 * additions (undo cache, pending draft, legacy adoption, §7).
 */
import { describe, expect, it, vi } from "vitest";

import type { ModelViewState } from "../../../shared/model3d/view";
import {
  addMark, approveMark, EMPTY_LAYER, forgetRound, markSent, tickedMarks, type InkMark, type Layer, type Mark, type PageLayer,
} from "../../../mobile-web/src/markup/layer";
import {
  isConflict, landing, markupAttention, markupCallCode, needsYou, rememberCarry, rememberedPage, rememberPage, roundCarry, sortMarkups, viewRounds,
  type MarkupChange, type MarkupObject, type MarkupRound, type MarkupSaved, type MarkupSummary, type MarkupTransport, type WirePage,
} from "../../../mobile-web/src/markup/object";
import { decodeObject, encodeChange, foreignPieces, isEmptyChange, rebaseLayer, relinkLog } from "../../../mobile-web/src/markup/wire";
import { createMarkupSync } from "../../../mobile-web/src/markup/sync";
import {
  adoptLegacyLayer, clearUndo, legacyAdoption, loadPending, loadUndo, pendingKey, saveLayer, savePending, saveUndo, type LayerBackend,
} from "../../../mobile-web/src/markup/store";

const SIZE: [number, number] = [612, 792];
const ink = (x: number, color: InkMark["color"] = "red"): InkMark => ({ kind: "ink", color, width: 2, points: [[x, 2, 0.5]] });
const marksOf = (page: PageLayer | undefined) => (page?.marks ?? []).map((mark) => (mark as InkMark).points[0][0]);

// ── A fake backend with the plan's compare-and-swap (§1.2) ──────────────

type Stored = MarkupObject<{ files: string }>;

function emptyObject(id: string): Stored {
  return {
    v: 1, id, kind: "pdf", file: { files: "paper.pdf" }, created: "2026-12-16T10:00:00Z", updated: "2026-12-16T10:00:00Z",
    rev: 0, fingerprint: null, pages: {}, sent: { pages: {}, rounds: 0, log: [], logRev: 0 }, message: "", messageRev: 0, rounds: [], ticks: [],
  };
}

/** One project's objects, keyed by source; `save` accepts a write iff none
 *  of the pieces it names moved on since `base`. */
function fakeBackend() {
  const objects = new Map<string, Stored>();
  let seq = 0;
  const saves: { base: number | null; change: MarkupChange }[] = [];
  const write = (source: string, base: number | null, change: MarkupChange): MarkupSaved => {
    saves.push({ base, change: structuredClone(change) });
    let object = objects.get(source);
    if (!object) {
      if (base !== null) throw "conflict";
      object = emptyObject(`mk-${(++seq).toString(16).padStart(8, "0")}`);
    } else {
      if (base === null) throw "conflict";
      const moved = (rev: number | undefined) => rev !== undefined && rev > base;
      for (const key of Object.keys(change.pages ?? {})) if (moved(object.pages[Number(key)]?.rev)) throw "conflict";
      for (const key of Object.keys(change.sentPages ?? {})) if (moved(object.sent.pages[Number(key)]?.rev)) throw "conflict";
      if ((change.log || change.sentRounds !== undefined) && object.sent.logRev > base) throw "conflict";
      if (change.message !== undefined && object.messageRev > base) throw "conflict";
    }
    const rev = object.rev + 1;
    const next: Stored = structuredClone(object);
    next.rev = rev;
    const apply = (into: Record<number, WirePage>, pages: MarkupChange["pages"]) => {
      for (const [key, page] of Object.entries(pages ?? {})) {
        if (page) into[Number(key)] = { rev, size: page.size, marks: structuredClone(page.marks) };
        else delete into[Number(key)];
      }
    };
    apply(next.pages, change.pages);
    apply(next.sent.pages, change.sentPages);
    if (change.log) { next.sent.log = structuredClone(change.log); next.sent.logRev = rev; }
    if (change.sentRounds !== undefined) next.sent.rounds = change.sentRounds;
    if (change.message !== undefined) { next.message = change.message; next.messageRev = rev; }
    if (change.fingerprint) next.fingerprint = change.fingerprint;
    if (change.kind) next.kind = change.kind;
    if (change.view) next.view = change.view;
    const empty = !Object.keys(next.pages).length && !Object.keys(next.sent.pages).length && !next.rounds.some((r) => r.state === "out");
    if (empty) {
      objects.delete(source);
      return { id: next.id, rev, ended: true };
    }
    objects.set(source, next);
    return { id: next.id, rev, ended: false };
  };
  /** A foreign writer (another device) — the same rules, no queue. */
  const foreign = (source: string, change: MarkupChange) => write(source, objects.get(source)?.rev ?? null, change);
  /** A backend-only bump (an agent's tick). */
  const tick = (source: string, round: string, page: number, mark: number) => {
    const object = objects.get(source)!;
    object.rev += 1;
    object.ticks.push({ round, page, mark, by: "s1", at: "2026-12-16T10:05:00Z" });
  };
  let hold: Promise<void> | null = null;
  const transport: MarkupTransport<string, { files: string }> & { reads: number } = {
    reads: 0,
    list: async () => [],
    read: async (source) => {
      transport.reads += 1;
      const object = objects.get(source);
      return object ? structuredClone(object) : null;
    },
    save: async (source, base, change) => {
      if (hold) await hold;
      return write(source, base, change);
    },
    finish: async () => {},
    roundState: async () => ({ rev: 0, ended: false }),
  };
  return {
    objects, saves, transport, foreign, tick,
    /** Holds every save until the returned function is called. */
    pause() {
      let release!: () => void;
      hold = new Promise((resolve) => { release = resolve; });
      return () => { hold = null; release(); };
    },
  };
}

// ── wire.ts ──────────────────────────────────────────────────────────────

describe("encodeChange", () => {
  it("names only the pages whose object changed, a removed one as null", () => {
    const a = addMark(addMark(EMPTY_LAYER, 1, SIZE, ink(1)), 2, SIZE, ink(2));
    const b = addMark(a, 2, SIZE, ink(3));
    expect(encodeChange(a, b)).toEqual({ pages: { 2: { size: SIZE, marks: [ink(2), ink(3)] } } });
    const cleared: Layer = { pages: { 2: b.pages[2] } };
    expect(encodeChange(b, cleared)).toEqual({ pages: { 1: null } });
    expect(isEmptyChange(encodeChange(b, b))).toBe(true);
  });

  it("sends the sent side with its log as indices, a lost mark as itself", () => {
    const drawn = addMark(addMark(EMPTY_LAYER, 1, SIZE, ink(1)), 1, SIZE, ink(2));
    const sent = markSent(drawn, undefined, "r1");
    const change = encodeChange(drawn, sent);
    expect(change.pages).toEqual({ 1: null });
    expect(change.sentPages).toEqual({ 1: { size: SIZE, marks: [ink(1), ink(2)] } });
    expect(change.sentRounds).toBe(1);
    expect(change.log).toEqual([{ id: "r1", pages: { 1: [{ at: 0 }, { at: 1 }] } }]);
    // The first mark approved: the log still names it, now by value.
    const approved = approveMark(sent, 1, 0);
    expect(encodeChange(sent, approved).log).toEqual([{ id: "r1", pages: { 1: [{ mark: ink(1) }, { at: 0 }] } }]);
  });
});

/** The object a layer becomes after one write from nothing. */
function objectOf(layer: Layer, extra: Partial<Stored> = {}): Stored {
  const change = encodeChange(EMPTY_LAYER, layer);
  const object = emptyObject("mk-0000000a");
  for (const [key, page] of Object.entries(change.pages ?? {})) if (page) object.pages[Number(key)] = { rev: 1, ...page };
  for (const [key, page] of Object.entries(change.sentPages ?? {})) if (page) object.sent.pages[Number(key)] = { rev: 1, ...page };
  object.sent.log = change.log ?? [];
  object.sent.rounds = change.sentRounds ?? 0;
  object.rev = 1;
  return structuredClone({ ...object, ...extra });
}

describe("decodeObject", () => {
  it("brings the log's marks back as the sent side's own objects, so ticks find them", () => {
    const sent = markSent(addMark(addMark(EMPTY_LAYER, 1, SIZE, ink(1)), 1, SIZE, ink(2)), undefined, "r1");
    const decoded = decodeObject(objectOf(sent, { ticks: [{ round: "r1", page: 1, mark: 2, by: "s1", at: "x" }] }));
    expect(decoded.layer.sent?.log?.[0].pages[1][0]).toBe(decoded.layer.sent?.pages[1].marks[0]);
    expect(tickedMarks(decoded.layer, decoded.ticks)).toEqual([{ page: 1, index: 1, round: "r1" }]);
    expect(decoded.layer.sent?.rounds).toBe(1);
  });

  it("keeps a logged mark's place when its index is out of range, matching nothing", () => {
    const object = objectOf(markSent(addMark(EMPTY_LAYER, 1, SIZE, ink(1)), undefined, "r1"));
    object.sent.log = [{ id: "r1", pages: { 1: [{ at: 9 }, { at: 0 }] } }];
    const decoded = decodeObject(object);
    expect(decoded.layer.sent?.log?.[0].pages[1]).toHaveLength(2);
    expect(tickedMarks(decoded.layer, [{ round: "r1", page: 1, mark: 1 }, { round: "r1", page: 1, mark: 2 }])).toEqual([{ page: 1, index: 0, round: "r1" }]);
  });

  it("drops an unreadable log before the sent side, and the sent side before the unsent marks", () => {
    const object = objectOf(markSent(addMark(EMPTY_LAYER, 1, SIZE, ink(1)), undefined, "r1"));
    object.pages[2] = { rev: 1, size: SIZE, marks: [ink(5)] };
    object.sent.log = [{ id: "NOT VALID", pages: { 1: [{ at: 0 }] } }];
    expect(decodeObject(object).layer.sent?.log).toBeUndefined();
    expect(decodeObject(object).layer.sent?.pages[1].marks).toHaveLength(1);
    (object.sent.pages[1].marks as unknown[]) = [{ kind: "nonsense" }];
    expect(decodeObject(object).layer).toEqual({ pages: { 2: { size: SIZE, marks: [ink(5)] } } });
  });

  it("round-trips a layer: encode from nothing, decode, nothing left to send", () => {
    const layer = markSent(addMark(addMark(EMPTY_LAYER, 1, SIZE, ink(1)), 3, SIZE, ink(2)), [1], "r1");
    const decoded = decodeObject(objectOf(layer));
    expect(decoded.layer).toEqual(layer);
    expect(encodeChange(decoded.layer, decoded.layer)).toEqual({});
    expect(decoded.revs.pages[3]).toBe(1);
  });
});

const VIEW: ModelViewState = { v: 1, position: [3, 2, 1], target: [0, 0, 0], up: "z", mode: "smooth", cut: null };

describe("a model markup (docs/model_markup_plan.md)", () => {
  it("decodeObject keeps kind model and its view, and drops a malformed view to null", () => {
    const layer = addMark(EMPTY_LAYER, 1, SIZE, ink(1));
    const decoded = decodeObject(objectOf(layer, { kind: "model", view: VIEW }));
    expect(decoded.kind).toBe("model");
    expect(decoded.view).toEqual(VIEW);
    expect(decodeObject(objectOf(layer, { kind: "model", view: { ...VIEW, position: [0, 0, 0] } })).view).toBeNull();
    expect(decodeObject(objectOf(layer, { kind: "model", view: { ...VIEW, up: "x" as never } })).view).toBeNull();
    expect(decodeObject(objectOf(layer, { kind: "model" })).view).toBeNull();
    // Not a model: a view on the wire is ignored.
    expect(decodeObject(objectOf(layer, { kind: "image", view: VIEW })).view).toBeNull();
    expect(decodeObject(objectOf(layer)).kind).toBe("pdf");
  });

  it("the first save writes kind and view; later writes send neither; a changed view is sent again", async () => {
    const backend = fakeBackend();
    const sync = createMarkupSync(backend.transport, "m");
    await sync.load();
    const one = addMark(EMPTY_LAYER, 1, SIZE, ink(1));
    sync.save({ layer: one, kind: "model", view: VIEW });
    await sync.flush();
    expect(backend.saves[0].change).toMatchObject({ kind: "model", view: VIEW });
    expect(sync.current()).toMatchObject({ kind: "model", view: VIEW });
    sync.save({ layer: addMark(one, 1, SIZE, ink(2)), kind: "model", view: VIEW });
    await sync.flush();
    expect(backend.saves[1].change.view).toBeUndefined();
    expect(backend.saves[1].change.kind).toBeUndefined();
    const turned: ModelViewState = { ...VIEW, position: [5, 5, 5] };
    sync.save({ layer: addMark(one, 1, SIZE, ink(3)), kind: "model", view: turned });
    await sync.flush();
    expect(backend.saves[2].change.view).toEqual(turned);
    expect(sync.current()?.view).toEqual(turned);
  });

  it("a draft without a view never sends one, and a view alone writes nothing", async () => {
    const backend = fakeBackend();
    const sync = createMarkupSync(backend.transport, "m");
    await sync.load();
    sync.save({ layer: EMPTY_LAYER, kind: "model", view: VIEW });
    await sync.flush();
    expect(backend.saves).toHaveLength(0);
    sync.save({ layer: addMark(EMPTY_LAYER, 1, SIZE, ink(1)), kind: "model" });
    await sync.flush();
    expect(backend.saves[0].change.view).toBeUndefined();
  });
});

describe("rebaseLayer", () => {
  const base = addMark(addMark(EMPTY_LAYER, 1, SIZE, ink(1)), 2, SIZE, ink(2));
  /** `theirs` as a read with every page of `changed` written at rev 5. */
  const read = (layer: Layer, changed: { pages?: number[]; sent?: number[]; log?: boolean } = {}) => {
    const decoded = decodeObject(objectOf(layer));
    for (const n of changed.pages ?? []) decoded.revs.pages[n] = 5;
    for (const n of changed.sent ?? []) decoded.revs.sent[n] = 5;
    if (changed.log) decoded.revs.log = 5;
    decoded.rev = 5;
    return decoded;
  };

  it("takes their pages, keeps mine, and keeps both inks on a page both changed", () => {
    const mine = addMark(addMark(base, 2, SIZE, ink(20)), 3, SIZE, ink(30));
    const theirs = read(addMark(addMark(base, 1, SIZE, ink(10)), 2, SIZE, ink(21)), { pages: [1, 2] });
    const merged = rebaseLayer(base, mine, theirs, foreignPieces(base, 1, theirs));
    expect(marksOf(merged.pages[1])).toEqual([1, 10]);
    expect(marksOf(merged.pages[2])).toEqual([2, 21, 20]);
    expect(marksOf(merged.pages[3])).toEqual([30]);
    // What is left to send: only my own additions.
    const change = encodeChange(theirs.layer, merged);
    expect(Object.keys(change.pages ?? {}).sort()).toEqual(["2", "3"]);
    expect(merged.pages[1]).toBe(theirs.layer.pages[1]);
  });

  it("does not bring back a mark they erased that I did not touch", () => {
    const mine = addMark(base, 2, SIZE, ink(20));
    const theirs = read({ pages: { 1: base.pages[1] } }, { pages: [2] });
    const merged = rebaseLayer(base, mine, theirs, foreignPieces(base, 1, theirs));
    expect(marksOf(merged.pages[2])).toEqual([20]);
  });

  it("merges the sent side and relinks the log to the merged marks", () => {
    const sent = markSent(base, [1], "r1");
    const mine = addMark(sent, 2, SIZE, ink(22));
    const theirs = read(approveMark(sent, 1, 0), { sent: [1], log: true });
    const merged = rebaseLayer(sent, mine, theirs, foreignPieces(sent, 1, theirs));
    expect(merged.sent?.pages[1]).toBeUndefined();
    expect(marksOf(merged.pages[2])).toEqual([2, 22]);
    const relinked = relinkLog([{ id: "r1", pages: { 1: [{ ...ink(1) }] } }], { 1: { size: SIZE, marks: [ink(1)] } });
    expect(relinked[0].pages[1][0]).not.toBe(ink(1));
  });
});

// ── object.ts ────────────────────────────────────────────────────────────

const summary = (over: Partial<MarkupSummary>): MarkupSummary => ({
  id: "mk-00000001", kind: "pdf", file: "a.pdf", fileName: "a.pdf", missing: false, rev: 1, updated: "2026-12-16T10:00:00Z",
  unsent: 0, sent: 0, ticked: 0, asks: 0, rounds: [], ...over,
});

describe("attention and order", () => {
  it("says what a markup needs, most urgent first", () => {
    expect(markupAttention(summary({ asks: 1, ticked: 2 }))).toBe("asks");
    expect(markupAttention(summary({ ticked: 2, unsent: 1 }))).toBe("ticked");
    const out = summary({ sent: 3, rounds: [{ id: "r1", at: "x", state: "out", target: "s1" }] });
    expect(markupAttention(out, () => "working")).toBe("working");
    expect(markupAttention(out, () => "idle")).toBe("sent");
    expect(markupAttention(summary({ unsent: 1, sent: 3 }))).toBe("unsent");
    expect(markupAttention(summary({ missing: true }))).toBe("missing");
    expect(needsYou(summary({ ticked: 1 }))).toBe(true);
    expect(needsYou(summary({ unsent: 4 }))).toBe(false);
  });

  it("sorts by attention, then newest first", () => {
    const a = summary({ id: "mk-a", unsent: 1, updated: "2026-12-16T09:00:00Z" });
    const b = summary({ id: "mk-b", unsent: 1, updated: "2026-12-16T11:00:00Z" });
    const c = summary({ id: "mk-c", asks: 1, updated: "2026-12-15T11:00:00Z" });
    expect(sortMarkups([a, b, c]).map((s) => s.id)).toEqual(["mk-c", "mk-b", "mk-a"]);
  });

  it("reads every shape a conflict arrives in", () => {
    expect(isConflict("conflict")).toBe(true);
    expect(isConflict(new Error("conflict"))).toBe(true);
    expect(isConflict({ code: "conflict" })).toBe(true);
    expect(isConflict({ status: 409 })).toBe(true);
    expect(isConflict("markups_full")).toBe(false);
    expect(markupCallCode("Some sentence")).toBe("other");
  });
});

describe("landing", () => {
  const sent = markSent(addMark(EMPTY_LAYER, 4, SIZE, ink(1)), undefined, "r1");
  const both = addMark(sent, 6, SIZE, ink(2));

  it("opens on the first question's page, then a ticked group, then an unsent mark", () => {
    expect(landing(both, [{ questions: [{ page: null }, { page: 3 }] }], [{ round: "r1", page: 4, mark: 1 }])).toEqual({ page: 3, why: "question" });
    expect(landing(both, [], [{ round: "r1", page: 4, mark: 1 }])).toEqual({ page: 4, why: "ticked" });
    expect(landing(both, [], [])).toEqual({ page: 6, why: "unsent" });
  });

  it("falls back to the page last looked at, and only then to page 1", () => {
    expect(landing(sent, [], [], 9)).toEqual({ page: 9, why: "remembered" });
    expect(landing(sent, [], [])).toEqual({ page: 1, why: "start" });
  });

  it("remembers the last page per markup, quietly without storage", () => {
    const map = new Map<string, string>();
    const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
    rememberPage("mk-00000001", 5, storage);
    rememberPage("mk-00000002", 2, storage);
    rememberPage("mk-00000001", 7, storage);
    expect(rememberedPage("mk-00000001", storage)).toBe(7);
    expect(rememberedPage("mk-00000003", storage)).toBeNull();
    expect(rememberedPage("mk-00000001", null)).toBeNull();
    const refusing = { getItem: () => "{broken", setItem: () => { throw new Error("full"); } };
    expect(() => rememberPage("mk-00000001", 1, refusing)).not.toThrow();
  });
});

describe("viewRounds", () => {
  const round = (id: string, state: MarkupRound["state"], undo: string | null, at: string): MarkupRound => ({
    id, at, target: "s1", origin: "desktop", mode: undo ? "apply" : "list", undo, noUndo: null, state,
  });

  it("makes the newest round live and the rest the rounds list, newest first", () => {
    const rounds = [round("r1", "done", "u1", "2026-12-16T09:00:00Z"), round("r2", "undone", "u2", "2026-12-16T10:00:00Z"), round("r3", "out", "u3", "2026-12-16T11:00:00Z")];
    const view = viewRounds(rounds);
    expect(view.live?.id).toBe("r3");
    expect(view.liveUndo).toEqual({ id: "u3", state: "ready", logId: "r3" });
    expect(view.past.map((row) => [row.logId, row.finished, row.undo?.state])).toEqual([["r2", true, "done"], ["r1", true, "ready"]]);
  });

  it("follows a carry: the joined round gives up its undo, the newer one carries it", () => {
    const rounds = [round("r1", "done", "u1", "2026-12-16T09:00:00Z"), round("r2", "out", "u2", "2026-12-16T10:00:00Z")];
    const view = viewRounds(rounds, { r2: { undo: "u1", also: ["r1"] } });
    expect(view.liveUndo).toEqual({ id: "u1", state: "ready", logId: "r2", also: ["r1"] });
    expect(view.past[0]).toMatchObject({ logId: "r1", joined: true });
    expect(view.past[0].undo).toBeUndefined();
  });

  it("keeps carries per markup in storage", () => {
    const map = new Map<string, string>();
    const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
    rememberCarry("mk-00000001", "r2", { undo: "u1", also: ["r1"] }, storage);
    expect(roundCarry("mk-00000001", storage)).toEqual({ r2: { undo: "u1", also: ["r1"] } });
    expect(roundCarry("mk-00000002", storage)).toEqual({});
  });
});

// ── sync.ts ──────────────────────────────────────────────────────────────

describe("createMarkupSync", () => {
  it("creates the object on the first save and writes only what changed after", async () => {
    const backend = fakeBackend();
    const sync = createMarkupSync(backend.transport, "a");
    expect(await sync.load()).toBeNull();
    const one = addMark(EMPTY_LAYER, 1, SIZE, ink(1));
    sync.save({ layer: one, fingerprint: { size: 3, modified: 4 }, kind: "pdf" });
    await sync.flush();
    expect(backend.saves[0].base).toBeNull();
    expect(backend.saves[0].change).toMatchObject({ kind: "pdf", fingerprint: { size: 3, modified: 4 } });
    const two = addMark(one, 2, SIZE, ink(2));
    sync.save({ layer: two, fingerprint: { size: 3, modified: 4 } });
    await sync.flush();
    expect(backend.saves[1]).toEqual({ base: 1, change: { pages: { 2: { size: SIZE, marks: [ink(2)] } } } });
    expect(sync.current()?.rev).toBe(2);
  });

  it("keeps one write in flight; the newest waiting state replaces the one before", async () => {
    const backend = fakeBackend();
    const sync = createMarkupSync(backend.transport, "a");
    await sync.load();
    const release = backend.pause();
    let layer = EMPTY_LAYER;
    for (let i = 1; i <= 5; i++) {
      layer = addMark(layer, 1, SIZE, ink(i));
      sync.save({ layer });
    }
    release();
    await sync.flush();
    expect(backend.saves).toHaveLength(2);
    expect(marksOf(decodeObject(backend.objects.get("a")!).layer.pages[1])).toEqual([1, 2, 3, 4, 5]);
  });

  it("on a conflict reads again, rebases without dropping ink, tells the view and writes again", async () => {
    const backend = fakeBackend();
    const onForeign = vi.fn();
    const sync = createMarkupSync(backend.transport, "a", { onForeign });
    await sync.load();
    const one = addMark(EMPTY_LAYER, 1, SIZE, ink(1));
    sync.save({ layer: one });
    await sync.flush();
    // The phone draws on page 1 meanwhile.
    backend.foreign("a", { pages: { 1: { size: SIZE, marks: [ink(1), ink(50)] } } });
    sync.save({ layer: addMark(one, 1, SIZE, ink(2)) });
    await sync.flush();
    expect(marksOf(decodeObject(backend.objects.get("a")!).layer.pages[1])).toEqual([1, 50, 2]);
    expect(onForeign).toHaveBeenCalledTimes(1);
    expect(marksOf((onForeign.mock.calls[0][0] as Layer).pages[1])).toEqual([1, 50, 2]);
  });

  it("finds a write someone made on another page between its own, and hands it to the view", async () => {
    const backend = fakeBackend();
    const onForeign = vi.fn();
    let shown = EMPTY_LAYER;
    const sync = createMarkupSync(backend.transport, "a", { onForeign: (layer) => { shown = layer; onForeign(layer); }, view: () => ({ layer: shown }) });
    await sync.load();
    shown = addMark(EMPTY_LAYER, 1, SIZE, ink(1));
    sync.save({ layer: shown });
    await sync.flush();
    backend.foreign("a", { pages: { 3: { size: SIZE, marks: [ink(30)] } } });
    shown = addMark(shown, 2, SIZE, ink(2));
    sync.save({ layer: shown });
    await sync.flush();
    // Accepted (page 2 did not conflict), but rev skipped: page 3 is read in.
    expect(onForeign).toHaveBeenCalled();
    expect(marksOf(shown.pages[3])).toEqual([30]);
    expect(marksOf(shown.pages[2])).toEqual([2]);
  });

  it("adopts a newer revision when nothing waits, and only then", async () => {
    const backend = fakeBackend();
    const onForeign = vi.fn();
    const onState = vi.fn();
    const sync = createMarkupSync(backend.transport, "a", { onForeign, onState });
    await sync.load();
    sync.save({ layer: addMark(EMPTY_LAYER, 1, SIZE, ink(1)) });
    await sync.flush();
    const reads = backend.transport.reads;
    await sync.adopt(1);
    expect(backend.transport.reads).toBe(reads);
    backend.tick("a", "r1", 1, 1);
    await sync.adopt(2);
    // A tick alone: the state is read (ticks, rev), the view's marks are not replaced.
    expect(onForeign).not.toHaveBeenCalled();
    expect(sync.current()?.ticks).toEqual([{ round: "r1", page: 1, mark: 1 }]);
    backend.foreign("a", { pages: { 2: { size: SIZE, marks: [ink(9)] } } });
    await sync.adopt();
    expect(marksOf((onForeign.mock.calls[0][0] as Layer).pages[2])).toEqual([9]);
  });

  it("says the object ended when a write empties it, and when it was finished elsewhere", async () => {
    const backend = fakeBackend();
    const onState = vi.fn();
    const onForeign = vi.fn();
    const sync = createMarkupSync(backend.transport, "a", { onState, onForeign });
    await sync.load();
    const one = addMark(EMPTY_LAYER, 1, SIZE, ink(1));
    sync.save({ layer: one });
    await sync.flush();
    sync.save({ layer: EMPTY_LAYER });
    await sync.flush();
    expect(onState).toHaveBeenLastCalledWith(null, "ended");
    expect(backend.objects.size).toBe(0);
    // A new mark starts a new object.
    sync.save({ layer: one });
    await sync.flush();
    expect(backend.saves[backend.saves.length - 1].base).toBeNull();
    backend.objects.delete("a");
    await sync.adopt();
    expect(onForeign).toHaveBeenLastCalledWith(EMPTY_LAYER, "", null);
  });

  it("keeps a failed draft for retry and the pending store, and says unsaved", async () => {
    const backend = fakeBackend();
    const statuses: string[] = [];
    const sync = createMarkupSync(backend.transport, "a", { onStatus: (status, code) => statuses.push(code ? `${status}:${code}` : status) });
    await sync.load();
    const save = backend.transport.save;
    backend.transport.save = async () => { throw "desktop_unavailable"; };
    const one = addMark(EMPTY_LAYER, 1, SIZE, ink(1));
    sync.save({ layer: one, message: "hi" });
    await sync.flush();
    expect(statuses).toEqual(["saving", "unsaved:desktop_unavailable"]);
    expect(sync.unsaved()).toMatchObject({ layer: one, message: "hi", rev: null, base: EMPTY_LAYER });
    backend.transport.save = save;
    sync.retry();
    await sync.flush();
    expect(sync.unsaved()).toBeNull();
    expect(statuses[statuses.length - 1]).toBe("saved");
    expect(backend.objects.get("a")?.message).toBe("hi");
  });

  it("replays a pending draft made on an older revision through a rebase", async () => {
    const backend = fakeBackend();
    backend.foreign("a", { pages: { 1: { size: SIZE, marks: [ink(1)] } } });
    const base = decodeObject(backend.objects.get("a")!).layer;
    backend.foreign("a", { pages: { 2: { size: SIZE, marks: [ink(2)] } } });
    const sync = createMarkupSync(backend.transport, "a");
    await sync.load();
    sync.replay({ layer: addMark(base, 1, SIZE, ink(11)), base, baseMessage: "", rev: 1 });
    await sync.flush();
    const stored = decodeObject(backend.objects.get("a")!).layer;
    expect(marksOf(stored.pages[1])).toEqual([1, 11]);
    expect(marksOf(stored.pages[2])).toEqual([2]);
  });

  it("takes a Submit's own write as the state, then reads the object for its round", async () => {
    const backend = fakeBackend();
    const onState = vi.fn();
    const sync = createMarkupSync(backend.transport, "a", { onState });
    await sync.load();
    const one = addMark(EMPTY_LAYER, 1, SIZE, ink(1));
    sync.save({ layer: one });
    await sync.flush();
    const after = markSent(one, undefined, "r1");
    // What the backend's Submit does: the change, then the round.
    const saved = backend.foreign("a", encodeChange(one, after));
    backend.objects.get("a")!.rounds.push({ id: "r1", at: "2026-12-16T10:00:00Z", target: "s1", origin: "desktop", mode: "list", undo: null, noUndo: null, state: "out" });
    sync.acknowledge({ layer: after }, saved);
    await vi.waitFor(() => expect(sync.current()?.rounds.map((round) => round.id)).toEqual(["r1"]));
    expect(sync.current()?.layer).toBe(after);
    // Nothing more to write.
    const count = backend.saves.length;
    sync.save({ layer: after });
    await sync.flush();
    expect(backend.saves.length).toBe(count);
  });

  it("does not rebase without end: a conflict that keeps coming is unsaved", async () => {
    const backend = fakeBackend();
    const statuses: string[] = [];
    const sync = createMarkupSync(backend.transport, "a", { onStatus: (status, code) => statuses.push(code ? `${status}:${code}` : status), maxRebases: 2 });
    await sync.load();
    backend.transport.save = async () => { throw "conflict"; };
    sync.save({ layer: addMark(EMPTY_LAYER, 1, SIZE, ink(1)) });
    await sync.flush();
    expect(statuses[statuses.length - 1]).toBe("unsaved:conflict");
  });
});

// ── store.ts ─────────────────────────────────────────────────────────────

function memory(): LayerBackend & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return {
    map,
    get: async (k) => structuredClone(map.get(k)),
    put: async (k, v) => { map.set(k, structuredClone(v)); },
    delete: async (k) => { map.delete(k); },
  };
}
const broken: LayerBackend = {
  get: async () => { throw new Error("gone"); },
  put: async () => { throw new Error("gone"); },
  delete: async () => { throw new Error("gone"); },
};

describe("undo cache and pending draft", () => {
  it("keeps undo steps per markup, used only at the revision they were saved at", async () => {
    const store = memory();
    const steps = [addMark(EMPTY_LAYER, 1, SIZE, ink(1))];
    expect(await saveUndo("mk-00000001", 4, steps, store)).toBe(true);
    expect(await loadUndo("mk-00000001", 4, store)).toEqual(steps);
    expect(await loadUndo("mk-00000001", 5, store)).toEqual([]);
    expect(await loadUndo("mk-00000001", 4, broken)).toEqual([]);
    await clearUndo("mk-00000001", store);
    expect(store.map.size).toBe(0);
    await saveUndo("mk-00000001", 4, [], store);
    expect(store.map.size).toBe(0);
  });

  it("keeps a pending draft and reads it back; unreadable storage says so", async () => {
    const store = memory();
    const key = pendingKey("p1", "files:abc");
    const draft = { layer: addMark(EMPTY_LAYER, 1, SIZE, ink(1)), base: EMPTY_LAYER, baseMessage: "", rev: null, message: "m" };
    expect(await savePending(key, draft, store)).toBe(true);
    expect(await loadPending(key, store)).toEqual(draft);
    expect(await loadPending("pending:none", store)).toBeNull();
    expect(await loadPending(key, broken)).toBe("unavailable");
  });
});

describe("adopting a legacy record (§7)", () => {
  const legacy = markSent(addMark(addMark(EMPTY_LAYER, 1, SIZE, ink(1)), 2, SIZE, ink(2)), [1], "r0");

  it("legacyAdoption: the whole record without an object; only new unsent marks with one", () => {
    expect(legacyAdoption(legacy, null)).toBe(legacy);
    const object = addMark(EMPTY_LAYER, 2, SIZE, ink(2));
    expect(legacyAdoption(legacy, object)).toBeNull();
    const merged = legacyAdoption(addMark(legacy, 3, SIZE, ink(3)), object)!;
    expect(marksOf(merged.pages[3])).toEqual([3]);
    expect(merged.sent).toBeUndefined();
  });

  it("no object: the record becomes the object (one base-null write) and is deleted", async () => {
    const store = memory();
    const backend = fakeBackend();
    await saveLayer("p1:files:/p/paper.pdf", legacy, { size: 1, modified: 2 }, store);
    const sync = createMarkupSync(backend.transport, "a");
    await sync.load();
    const done = await adoptLegacyLayer("p1:files:/p/paper.pdf", sync, { kind: "pdf" }, store);
    expect(done.result).toBe("adopted");
    expect(backend.saves[0].base).toBeNull();
    const object = decodeObject(backend.objects.get("a")!);
    expect(object.layer).toEqual(legacy);
    expect(object.fingerprint).toEqual({ size: 1, modified: 2 });
    expect(store.map.size).toBe(0);
  });

  it("an object exists: the record's new unsent marks are appended, its sent side dropped", async () => {
    const store = memory();
    const backend = fakeBackend();
    backend.foreign("a", { pages: { 2: { size: SIZE, marks: [ink(2), ink(7)] } } });
    await saveLayer("k", addMark(legacy, 2, SIZE, ink(8)), { size: 1, modified: 2 }, store);
    const sync = createMarkupSync(backend.transport, "a");
    await sync.load();
    expect((await adoptLegacyLayer("k", sync, {}, store)).result).toBe("adopted");
    const object = decodeObject(backend.objects.get("a")!).layer;
    expect(marksOf(object.pages[2])).toEqual([2, 7, 8]);
    expect(object.sent).toBeUndefined();
    expect(store.map.has("k")).toBe(false);
  });

  it("keeps the record when the storage cannot be read or the write fails", async () => {
    const backend = fakeBackend();
    const sync = createMarkupSync(backend.transport, "a");
    await sync.load();
    expect((await adoptLegacyLayer("k", sync, {}, broken)).result).toBe("kept");
    const store = memory();
    await saveLayer("k", legacy, { size: 1, modified: 2 }, store);
    backend.transport.save = async () => { throw "outside_project"; };
    expect((await adoptLegacyLayer("k", sync, {}, store)).result).toBe("kept");
    expect(store.map.has("k")).toBe(true);
    expect((await adoptLegacyLayer("none", sync, {}, store)).result).toBe("none");
  });

  it("a forgotten round's log entry goes with it (layer helper still used by views)", () => {
    expect(forgetRound(legacy, "r0").sent?.log).toBeUndefined();
  });
});

// Keep the type import used by the fake.
export type { Mark };
