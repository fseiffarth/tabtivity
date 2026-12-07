/**
 * The shared markup core's usability additions (`docs/markup_usability_plan.md`
 * step 1): what a step changed (`describeStep`), the click's pick order
 * (`marksAt`), the marks list, paste, merged undo steps, a Submit that sends
 * only the marks its request held, the handwritten remark a stroke belongs
 * to, and the note's reach.
 */
import { describe, expect, it } from "vitest";

import {
  addMark, addMarks, approveMark, clearAll, clearPage, clipMarks, commit, describeStep, EMPTY_LAYER, eraseAt, forgetRoundInHistory, LIMITS,
  listMarks, markAt, markSent, markSentSnapshot, marksAt, moveMarks, noteAt, pasteMarks, redo, remarkAround, REMARK_MAX_STROKES,
  replaceMark, resizeMarks, restyleMarks, selectionBox, setComment, startHistory, STEP_VERBS, undo, clearSent,
  type BoxMark, type InkMark, type Layer, type Mark, type PageLayer, type TextMark,
} from "../../../mobile-web/src/markup/layer";

const SIZE: [number, number] = [600, 800];
const stroke = (x: number, y = 100, color: InkMark["color"] = "red", w = 2): InkMark => ({ kind: "ink", color, width: w, points: [[x, y, 0.5], [x + 10, y + 10, 0.5]] });
const box = (rect: BoxMark["rect"], color: BoxMark["color"] = "yellow"): BoxMark => ({ kind: "box", color, rect });
const note = (at: [number, number], text = "fix"): TextMark => ({ kind: "text", color: "blue", at, size: 12, text });

function layerOf(marks: readonly Mark[], n = 1, size: [number, number] = SIZE): Layer {
  return addMarks(EMPTY_LAYER, n, size, marks);
}

describe("describeStep", () => {
  it("is null where nothing changed", () => {
    const layer = layerOf([stroke(10)]);
    expect(describeStep(layer, layer)).toBeNull();
    // Bookkeeping a reader cannot see: a page's size, an unchanged log.
    const resized: Layer = { pages: { 1: { ...layer.pages[1], size: [601, 800] } } };
    expect(describeStep(layer, resized)).toBeNull();
    expect(describeStep(EMPTY_LAYER, { pages: {} })).toBeNull();
  });

  it("names a draw and the marks only the later layer holds", () => {
    const before = layerOf([stroke(10)]);
    const after = addMark(before, 1, SIZE, stroke(50));
    expect(describeStep(before, after)).toEqual({ verb: "draw", count: 1, pages: [1], added: [{ page: 1, index: 1 }] });
    const two = addMarks(before, 2, SIZE, [stroke(1), stroke(2)]);
    expect(describeStep(before, two)).toEqual({ verb: "draw", count: 2, pages: [2], added: [{ page: 2, index: 0 }, { page: 2, index: 1 }] });
  });

  it("reads an undo's way round: what undo brought back is `added`, the step undone is the forward one", () => {
    const base = layerOf([stroke(10), box([100, 100, 50, 20])]);
    const drawn = addMark(base, 1, SIZE, stroke(300));
    const history = commit(startHistory(base), drawn);
    const undone = undo(history);
    expect(describeStep(history.past[0], history.present)?.verb).toBe("draw");
    const back = describeStep(history.present, undone.present);
    expect(back).toMatchObject({ verb: "erase", count: 1, pages: [1], added: [] });
    // Erase, then undo the erase: the erased mark returns, to be selected.
    const erased = eraseAt(base, 1, 105, 105, 3, { whole: true });
    const stepped = commit(startHistory(base), erased);
    expect(describeStep(stepped.past[0], stepped.present)).toMatchObject({ verb: "erase", count: 1 });
    const restored = describeStep(stepped.present, undo(stepped).present);
    expect(restored).toMatchObject({ verb: "draw", added: [{ page: 1, index: 1 }] });
  });

  it("calls a cut stroke an erase and everything gone from a page a clear", () => {
    const long: InkMark = { kind: "ink", color: "red", width: 2, points: [[10, 100, 0.5], [200, 100, 0.5]] };
    const layer = layerOf([long]);
    const cut = eraseAt(layer, 1, 100, 100, 5);
    expect(cut.pages[1].marks).toHaveLength(2);
    expect(describeStep(layer, cut)).toMatchObject({ verb: "erase", count: 1 });
    const many = layerOf([stroke(10), stroke(60), box([200, 200, 10, 10])]);
    expect(describeStep(many, clearPage(many, 1))).toEqual({ verb: "clear", count: 3, pages: [1], added: [] });
    const wide = addMark(many, 2, SIZE, stroke(5));
    expect(describeStep(wide, clearAll(wide))).toEqual({ verb: "clear", count: 4, pages: [1, 2], added: [] });
    // One mark taken from a page that keeps others, or its only one, is an erase.
    expect(describeStep(many, replaceMark(many, 1, 0, null))).toMatchObject({ verb: "erase", count: 1 });
    expect(describeStep(layerOf([stroke(1)]), EMPTY_LAYER)).toMatchObject({ verb: "erase", count: 1 });
  });

  it("tells moves, resizes, restyles, comments and note edits apart", () => {
    const layer = layerOf([stroke(100, 100), box([300, 300, 40, 20]), note([50, 500], "hello")]);
    const moved = moveMarks(layer, 1, [0, 1], 10, 12);
    expect(describeStep(layer, moved)).toEqual({ verb: "move", count: 2, pages: [1], added: [{ page: 1, index: 0 }, { page: 1, index: 1 }] });
    expect(describeStep(layer, restyleMarks(layer, 1, [0, 2], { color: "green" }))).toMatchObject({ verb: "restyle", count: 2 });
    expect(describeStep(layer, restyleMarks(layer, 1, [0], { style: "dashed" }))).toMatchObject({ verb: "restyle", count: 1 });
    const bigger = resizeMarks(layer, 1, [1], [300, 300], 1.5);
    expect(describeStep(layer, bigger)).toMatchObject({ verb: "resize", count: 1 });
    expect(describeStep(layer, setComment(layer, 1, 1, "why?"))).toMatchObject({ verb: "comment", count: 1 });
    const edited = replaceMark(layer, 1, 2, note([50, 500], "hello there"));
    expect(describeStep(layer, edited)).toMatchObject({ verb: "edit", count: 1 });
    // Several kinds of change at once.
    const both = restyleMarks(moveMarks(layer, 1, [0], 5, 5), 1, [1], { color: "green" });
    expect(describeStep(layer, both)).toMatchObject({ verb: "change", count: 2 });
  });

  it("names a Submit, its undo, an approval and clearing the sent marks", () => {
    const layer = layerOf([stroke(10), stroke(40)]);
    const sent = markSent(layer, undefined, "r1");
    expect(describeStep(layer, sent)).toEqual({ verb: "send", count: 2, pages: [1], added: [] });
    // The step the other way round: the marks come back unsent.
    expect(describeStep(sent, layer)).toMatchObject({ verb: "unsend", count: 2, added: [{ page: 1, index: 0 }, { page: 1, index: 1 }] });
    const approved = approveMark(sent, 1, 0);
    expect(describeStep(sent, approved)).toEqual({ verb: "approve", count: 1, pages: [1], added: [] });
    const gone = clearSent(sent);
    expect(describeStep(sent, gone)).toMatchObject({ verb: "clear", count: 2, pages: [1] });
    // Pending marks and the sent ones cleared together.
    const more = addMark(sent, 1, SIZE, stroke(90));
    expect(describeStep(more, clearAll(more, true))).toMatchObject({ verb: "clear", count: 3 });
  });

  it("has a word for every verb it can return", () => {
    expect(new Set(STEP_VERBS).size).toBe(STEP_VERBS.length);
    for (const verb of ["draw", "erase", "move", "resize", "restyle", "comment", "edit", "clear", "approve", "send", "unsend", "change"]) expect(STEP_VERBS).toContain(verb);
  });
});

describe("marksAt", () => {
  it("picks pen ink first, then the smallest box, then the topmost", () => {
    const wide = box([0, 0, 400, 400]);
    const small = box([90, 90, 40, 40], "green");
    const pen: InkMark = { kind: "ink", color: "red", width: 4, points: [[100, 100, 0.5], [120, 120, 0.5]] };
    const remark = note([95, 95], "x");
    const page: PageLayer = { size: SIZE, marks: [pen, wide, small, remark] };
    expect(marksAt(page, 105, 105, 2)).toEqual([0, 3, 2, 1]);
    // `markAt` keeps its meaning: the topmost mark touched.
    expect(markAt(page, 105, 105, 2)).toBe(3);
    // Away from the ink only the boxes answer; a point on the page's far side only the big one.
    expect(marksAt(page, 125, 90, 1)).toEqual([2, 1]);
    expect(marksAt(page, 300, 300, 1)).toEqual([1]);
  });

  it("takes the topmost of equal boxes and of ink, and nothing where nothing is", () => {
    const a = box([10, 10, 50, 50]);
    const b = box([10, 10, 50, 50], "pink");
    expect(marksAt({ size: SIZE, marks: [a, b] }, 20, 20, 0)).toEqual([1, 0]);
    const crossing: PageLayer = { size: SIZE, marks: [stroke(100), { kind: "ink", color: "blue", width: 2, points: [[100, 110, 0.5], [110, 100, 0.5]] }] };
    expect(marksAt(crossing, 105, 105, 3)).toEqual([1, 0]);
    expect(marksAt(crossing, 500, 500, 3)).toEqual([]);
    expect(marksAt(undefined, 1, 1, 1)).toEqual([]);
  });
});

describe("noteAt reach", () => {
  const page: PageLayer = { size: SIZE, marks: [note([100, 100], "abcd")] };
  it("keeps the box itself without a pad and grabs a near miss with one", () => {
    // The box is 4 × 12 × 0.72 wide, 14.4 high.
    expect(noteAt(page, 100 + 40, 105)).toBe(-1);
    expect(noteAt(page, 100 + 40, 105, 0)).toBe(-1);
    expect(noteAt(page, 100 + 40, 105, 10)).toBe(0);
    expect(noteAt(page, 95, 95, 6)).toBe(0);
    expect(noteAt(page, 95, 95, 4)).toBe(-1);
    expect(noteAt(page, 110, 105)).toBe(0);
  });
});

describe("listMarks", () => {
  it("lists unsent marks, then sent ones by round (newest first), then the sent ones no round holds", () => {
    const comment = setComment(layerOf([stroke(10), { ...box([5, 5, 10, 10]) }]), 1, 1, "check");
    expect(listMarks(EMPTY_LAYER)).toEqual([]);
    const first = markSent(comment, undefined, "r1");
    const second = markSent(addMarks(first, 2, SIZE, [note([1, 1], "typed")]), undefined, "r2");
    const third = addMarks(second, 1, SIZE, [{ kind: "stamp", color: "red", at: [50, 50], size: 20, symbol: "swap" }, { kind: "ink", color: "yellow", width: 9, style: "marker", points: [[1, 1, 0.5], [9, 9, 0.5]] }]);
    const rows = listMarks(third);
    expect(rows.map((r) => [r.page, r.index, r.kind, r.sent, r.round, r.roundNumber, r.position])).toEqual([
      [1, 0, "stamp", false, null, null, null],
      [1, 1, "ink", false, null, null, null],
      [2, 0, "text", true, "r2", 2, 1],
      [1, 0, "ink", true, "r1", 1, 1],
      [1, 1, "box", true, "r1", 1, 2],
    ]);
    expect(rows[0].symbol).toBe("swap");
    expect(rows[1].style).toBe("marker");
    expect(rows[2].text).toBe("typed");
    expect(rows[4].comment).toBe("check");
    // A sent mark no logged round holds ("Sent earlier"): last, with no round.
    const earlier: Layer = { pages: {}, sent: { pages: { 3: { size: SIZE, marks: [stroke(5)] }, 1: { size: SIZE, marks: [stroke(7)] } }, rounds: 9, log: [] } };
    expect(listMarks(earlier).map((r) => [r.page, r.round, r.roundNumber])).toEqual([[1, null, null], [3, null, null]]);
  });

  it("numbers rounds past the log's length by how many were sent", () => {
    let layer = EMPTY_LAYER;
    for (let i = 1; i <= 8; i++) layer = markSent(addMark(layer, 1, SIZE, stroke(i * 20)), undefined, `r${i}`);
    const rows = listMarks(layer);
    expect(rows.filter((r) => r.round === null).map((r) => r.index)).toEqual([0, 1]);
    expect(rows.filter((r) => r.round).map((r) => [r.round, r.roundNumber])).toEqual([["r8", 8], ["r7", 7], ["r6", 6], ["r5", 5], ["r4", 4], ["r3", 3]]);
  });
});

describe("pasteMarks", () => {
  const clipOf = (marks: Mark[], size: [number, number] = SIZE) => ({ size, marks });

  it("copies marks onto a page, comments dropped, and says where they went", () => {
    const source = setComment(layerOf([stroke(10), box([50, 50, 20, 20])]), 1, 1, "why");
    const clip = clipMarks(source, 1, [1, 0])!;
    expect(clip.marks).toEqual([source.pages[1].marks[0], source.pages[1].marks[1]]);
    expect(clipMarks(source, 1, [])).toBeNull();
    expect(clipMarks(source, 7, [0])).toBeNull();
    const target = layerOf([stroke(300)], 2);
    const pasted = pasteMarks(target, 2, SIZE, clip)!;
    expect(pasted.indices).toEqual([1, 2]);
    expect(pasted.layer.pages[2].marks).toHaveLength(3);
    expect("comment" in pasted.layer.pages[2].marks[2]).toBe(false);
    // A page that has no marks yet is made.
    const fresh = pasteMarks(EMPTY_LAYER, 5, SIZE, clip)!;
    expect(fresh.layer.pages[5].size).toEqual(SIZE);
    expect(target.pages[2].marks).toHaveLength(1);
  });

  it("scales to a page of another size and places the box at `at`, kept on the page", () => {
    const clip = clipOf([box([100, 100, 60, 40])], [600, 800]);
    const half = pasteMarks(EMPTY_LAYER, 1, [300, 400], clip)!;
    expect((half.layer.pages[1].marks[0] as BoxMark).rect).toEqual([50, 50, 30, 20]);
    const placed = pasteMarks(EMPTY_LAYER, 1, SIZE, clip, [200, 300])!;
    expect((placed.layer.pages[1].marks[0] as BoxMark).rect).toEqual([200, 300, 60, 40]);
    const edge = pasteMarks(EMPTY_LAYER, 1, SIZE, clip, [590, 790])!;
    expect((edge.layer.pages[1].marks[0] as BoxMark).rect).toEqual([540, 760, 60, 40]);
    const negative = pasteMarks(EMPTY_LAYER, 1, SIZE, clip, [-30, -5])!;
    expect((negative.layer.pages[1].marks[0] as BoxMark).rect).toEqual([0, 0, 60, 40]);
    const two = pasteMarks(EMPTY_LAYER, 1, SIZE, clipOf([box([100, 100, 10, 10]), box([150, 140, 10, 10])]), [0, 0])!;
    expect(selectionBox(two.layer.pages[1], two.indices)).toEqual([0, 0, 60, 50]);
  });

  it("refuses an empty clip and a paste past the ceilings", () => {
    expect(pasteMarks(EMPTY_LAYER, 1, SIZE, clipOf([]))).toBeNull();
    const full = addMarks(EMPTY_LAYER, 1, SIZE, Array.from({ length: LIMITS.marks }, () => box([1, 1, 1, 1])));
    expect(pasteMarks(full, 1, SIZE, clipOf([box([2, 2, 2, 2])]))).toBeNull();
    const nearly = addMarks(EMPTY_LAYER, 1, SIZE, Array.from({ length: LIMITS.marks - 1 }, () => box([1, 1, 1, 1])));
    expect(pasteMarks(nearly, 1, SIZE, clipOf([box([2, 2, 2, 2])]))?.indices).toEqual([LIMITS.marks - 1]);
  });
});

describe("commit with a merge key", () => {
  const a = layerOf([box([10, 10, 10, 10])]);
  const nudge = (layer: Layer, dx: number) => moveMarks(layer, 1, [0], dx, 0);

  it("folds a run of one key into one undo step", () => {
    let h = startHistory(a);
    h = commit(h, nudge(h.present, 1), "nudge");
    h = commit(h, nudge(h.present, 1), "nudge");
    h = commit(h, nudge(h.present, 1), "nudge");
    expect(h.past).toHaveLength(1);
    expect((h.present.pages[1].marks[0] as BoxMark).rect[0]).toBe(13);
    expect(undo(h).present).toBe(a);
  });

  it("starts a new step after a keyless commit, another key, an undo or a redo", () => {
    let h = commit(startHistory(a), nudge(a, 1), "k");
    h = commit(h, nudge(h.present, 1));
    h = commit(h, nudge(h.present, 1), "k");
    expect(h.past).toHaveLength(3);
    h = commit(h, nudge(h.present, 1), "other");
    expect(h.past).toHaveLength(4);
    // A run ended by undo: the same key opens a new step, and redo is gone.
    let run = commit(startHistory(a), nudge(a, 1), "k");
    run = commit(run, nudge(run.present, 1), "k");
    const undone = undo(run);
    expect(undone.present).toBe(a);
    expect(undone.run).toBeUndefined();
    const again = commit(undone, nudge(undone.present, 5), "k");
    expect(again.past).toEqual([a]);
    const redone = redo(undo(again));
    expect(redone.run).toBeUndefined();
    expect(commit(redone, nudge(redone.present, 1), "k").past).toHaveLength(2);
  });

  it("behaves as before without a key, and a no-op commit changes nothing", () => {
    const h = startHistory(a);
    expect(commit(h, a, "k")).toBe(h);
    expect(commit(h, a)).toBe(h);
    const plain = commit(h, nudge(a, 1));
    expect(plain).toEqual({ past: [a], present: nudge(a, 1), future: [] });
    expect("run" in plain).toBe(false);
    // A merged commit clears redo, as any commit does.
    let run = commit(h, nudge(a, 1), "k");
    run = commit(run, nudge(run.present, 1), "k");
    const withFuture = undo(commit(run, nudge(run.present, 1)));
    expect(commit(withFuture, nudge(withFuture.present, 3), "z").future).toEqual([]);
    expect(forgetRoundInHistory(run, "none").run).toBe("k");
  });
});

describe("markSentSnapshot", () => {
  const SNAP_MARKS = [stroke(10), stroke(60), box([200, 200, 30, 10])];

  it("sends only the marks the request held and leaves later ones unsent", () => {
    const snapshot = layerOf(SNAP_MARKS);
    // While the request was in flight: a stroke was added, one changed (a new object).
    const later = moveMarks(addMark(snapshot, 1, SIZE, stroke(400)), 1, [1], 5, 5);
    const done = markSentSnapshot(later, snapshot, undefined, "r1");
    const sent = done.sent!.pages[1].marks;
    expect(sent).toEqual([SNAP_MARKS[0], SNAP_MARKS[2]]);
    expect(sent[0]).toBe(SNAP_MARKS[0]);
    expect(done.pages[1].marks).toEqual([later.pages[1].marks[1], later.pages[1].marks[3]]);
    expect(done.pages[1].marks[1]).toBe(later.pages[1].marks[3]);
    // The log names the request's marks in the request's order, the changed one included.
    expect(done.sent!.log![0].pages[1]).toEqual(SNAP_MARKS);
    expect(done.sent!.rounds).toBe(1);
  });

  it("is `markSent` when nothing changed, and leaves marks an undo restored unsent", () => {
    const snapshot = layerOf(SNAP_MARKS);
    expect(markSentSnapshot(snapshot, snapshot, undefined, "r1")).toEqual(markSent(snapshot, undefined, "r1"));
    // An erased mark is not resurrected; one restored by an undo is a different object only if rebuilt, a
    // restored snapshot object was in the request and is sent, a mark the request never held is not.
    const erased = eraseAt(snapshot, 1, 205, 205, 2, { whole: true });
    const done = markSentSnapshot(erased, snapshot, undefined, "r1");
    expect(done.sent!.pages[1].marks).toEqual([SNAP_MARKS[0], SNAP_MARKS[1]]);
    expect(done.pages).toEqual({});
    expect(done.sent!.log![0].pages[1]).toHaveLength(3);
    const foreign = layerOf([stroke(300)]);
    const none = markSentSnapshot(foreign, snapshot, undefined, "r2");
    expect(none.pages[1].marks).toEqual([foreign.pages[1].marks[0]]);
    expect(none.sent!.pages[1] ?? { marks: [] }).toEqual({ marks: [] });
  });

  it("honours `only`, merges with earlier sent marks and the layer itself for an empty snapshot", () => {
    const base = addMarks(layerOf([stroke(10)], 1), 2, SIZE, [stroke(20)]);
    const first = markSentSnapshot(base, base, [2], "r1");
    expect(Object.keys(first.pages)).toEqual(["1"]);
    expect(Object.keys(first.sent!.pages)).toEqual(["2"]);
    const next = addMark(first, 2, SIZE, stroke(70));
    const snap = layerOf([stroke(70)], 2);
    expect(markSentSnapshot(EMPTY_LAYER, EMPTY_LAYER)).toBe(EMPTY_LAYER);
    expect(markSentSnapshot(next, snap, undefined, "r2").sent!.pages[2].marks).toHaveLength(1);
    // Marks no longer there and a page that vanished.
    const lone = markSentSnapshot(EMPTY_LAYER, base, undefined, "r3");
    expect(lone.sent!.rounds).toBe(1);
    expect(lone.sent!.pages).toEqual({});
  });
});

describe("remarkAround", () => {
  const write = (marks: Mark[]): PageLayer => ({ size: SIZE, marks });

  it("joins the strokes drawn one after another in one colour that sit together", () => {
    const page = write([stroke(300, 300, "blue"), stroke(100), stroke(112), stroke(126), stroke(138), stroke(400, 400)]);
    expect(remarkAround(page, 2)).toEqual([1, 2, 3, 4]);
    expect(remarkAround(page, 1)).toEqual([1, 2, 3, 4]);
    expect(remarkAround(page, 0)).toEqual([0]);
  });

  it("stops at a colour, a far stroke, a mark that is not handwriting and a stroke drawn between", () => {
    expect(remarkAround(write([stroke(100), stroke(112), stroke(124, 100, "green"), stroke(136)]), 0)).toEqual([0, 1]);
    expect(remarkAround(write([stroke(100), stroke(112), stroke(300)]), 1)).toEqual([0, 1]);
    expect(remarkAround(write([stroke(100), box([100, 100, 30, 30]), stroke(112)]), 0)).toEqual([0]);
    expect(remarkAround(write([stroke(100), { ...stroke(112), style: "arrow" }]), 0)).toEqual([0]);
    // A box, a note or a stamp is its own remark; nothing at a bad index.
    expect(remarkAround(write([box([1, 1, 5, 5])]), 0)).toEqual([0]);
    expect(remarkAround(write([]), 0)).toEqual([]);
    expect(remarkAround(undefined, 0)).toEqual([]);
    expect(remarkAround(write([stroke(1)]), 5)).toEqual([]);
  });

  it("does not chain across a dense page of writing", () => {
    // A hundred strokes along one line, each overlapping the last: all one "remark" without a bound.
    const dense = write(Array.from({ length: 100 }, (_, i) => stroke(5 + i * 5, 100)));
    const picked = remarkAround(dense, 50);
    expect(picked).toHaveLength(REMARK_MAX_STROKES);
    expect(picked).toEqual(Array.from({ length: picked.length }, (_, i) => picked[0] + i));
    // The seed stays in the middle of what it takes.
    expect(Math.abs(picked[0] + picked[picked.length - 1] - 100)).toBeLessThanOrEqual(1);
    // Many rows of writing: each remark stays within its row.
    const rows = write(Array.from({ length: 200 }, (_, i) => stroke(5 + (i % 20) * 12, 100 + Math.floor(i / 20) * 14)));
    const row = remarkAround(rows, 105);
    expect(row.every((i) => i >= 100 && i < 120)).toBe(true);
    // A long line of writing is bounded by its span even under the stroke cap.
    const line = write(Array.from({ length: 30 }, (_, i) => stroke(10 + i * 20, 50)));
    const part = remarkAround(line, 15);
    expect(part.length).toBeLessThan(30);
    expect(part).toContain(15);
  });
});
