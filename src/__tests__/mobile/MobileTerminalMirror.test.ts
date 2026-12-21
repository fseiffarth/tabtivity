import { describe, expect, it } from "vitest";
import {
  EMPTY_MIRROR, MIRROR_FALLBACK_ROWS, cursorHidden, emptyMirror, mirrorFrame, mirrorRange, resetMirror,
  sameMirrorLines, shiftMirror, type MirrorView,
} from "../../../mobile-web/src/terminal/terminalMirror";
import { HISTORY_CHUNK } from "../../../mobile-web/src/terminal/readableHistory";
import type { ReadableBufferLike, ReadableCellLike } from "../../../mobile-web/src/terminal/readableScreen";

/** Marks a row xterm wrapped from the row above it. */
const WRAP = "↵";

/** A buffer of plain rows over a live array, so a test can append and trim
 * the way xterm does. */
function plainBuffer(rows: string[]): ReadableBufferLike {
  return {
    get length() { return rows.length; },
    getLine(row) {
      const source = rows[row];
      if (source === undefined) return undefined;
      const wrapped = source.startsWith(WRAP);
      const text = wrapped ? source.slice(1) : source;
      return { isWrapped: wrapped, translateToString: () => text };
    },
  };
}

interface Run { text: string; fg?: number; bold?: boolean }

/** One styled row, cell by cell, as xterm's `IBufferCell`. */
function styledBuffer(runs: Run[]): ReadableBufferLike {
  const cells: ReadableCellLike[] = [];
  for (const run of runs) {
    for (const char of run.text) {
      cells.push({
        getChars: () => char,
        getWidth: () => 1,
        isBold: () => (run.bold ? 1 : 0),
        isItalic: () => 0,
        isDim: () => 0,
        isUnderline: () => 0,
        isStrikethrough: () => 0,
        isInverse: () => 0,
        isInvisible: () => 0,
        isFgDefault: () => run.fg === undefined,
        isBgDefault: () => true,
        isFgPalette: () => run.fg !== undefined,
        isBgPalette: () => false,
        isFgRGB: () => false,
        isBgRGB: () => false,
        getFgColor: () => run.fg ?? 0,
        getBgColor: () => 0,
      });
    }
  }
  const text = runs.map((run) => run.text).join("");
  return {
    length: 1,
    getLine: (row) => (row === 0 ? { length: cells.length, translateToString: () => text, getCell: (x) => cells[x] } : undefined),
  };
}

const texts = (rows: string[]) => {
  const buffer = plainBuffer(rows);
  return mirrorRange(buffer, 0, buffer.length).map((line) => line.text);
};

/** Every line the view holds, oldest first. */
const shown = (view: MirrorView) => [
  ...view.chunks.flatMap((chunk) => chunk.lines.map((line) => line.text)),
  ...view.open.map((line) => line.text),
  ...view.tail.map((line) => line.text),
];

describe("Phone Terminal view mirror: rows", () => {
  it("joins the rows xterm wrapped into the line the program printed", () => {
    expect(texts(["$ echo hello wor", `${WRAP}ld and more`, "next"])).toEqual(["$ echo hello world and more", "next"]);
  });

  it("keeps leading indentation and box drawing", () => {
    expect(texts(["    indented", "│ a │ b │", "╰─╯"])).toEqual(["    indented", "│ a │ b │", "╰─╯"]);
  });

  it("trims the padding a row is filled to the window's width with", () => {
    expect(texts([`abc${" ".repeat(170)}`])).toEqual(["abc"]);
  });

  it("does not join a padded row to the row after it, even when marked wrapped", () => {
    expect(texts([`footer${" ".repeat(30)}`, `${WRAP}next row`])).toEqual(["footer", "next row"]);
  });

  it("drops a box's right edge drawn after the padding, keeping the left", () => {
    expect(texts([`│ > hello${" ".repeat(60)}│`])).toEqual(["│ > hello"]);
  });

  it("flags a desktop-width rule so the view clips it to one row", () => {
    const buffer = plainBuffer(["─".repeat(180), "text"]);
    const [rule, text] = mirrorRange(buffer, 0, 2);
    expect(rule.rule).toBe(true);
    expect(rule.text).toBe("─".repeat(180));
    expect(text.rule).toBeUndefined();
  });

  it("shortens a labelled rule's leading strokes so the label stays in reach", () => {
    const buffer = plainBuffer([`╭${"─".repeat(60)} Worked for 2m ${"─".repeat(100)}╮`]);
    const [line] = mirrorRange(buffer, 0, 1);
    expect(line.rule).toBe(true);
    expect(line.text.startsWith("╭─── Worked for 2m ─")).toBe(true);
    expect(line.spans.map((span) => span.text).join("")).toBe(line.text);
  });

  it("collapses a run of blank rows to one and drops leading blanks", () => {
    expect(texts(["", "", "a", "", "", "", "b"])).toEqual(["a", "", "b"]);
  });

  it("keeps the colours and emphasis the program wrote", () => {
    const [line] = mirrorRange(styledBuffer([{ text: "ok ", fg: 2, bold: true }, { text: "done" }]), 0, 1);
    expect(line.text).toBe("ok done");
    expect(line.spans[0]).toMatchObject({ text: "ok ", className: "b", color: "#55d187" });
    expect(line.spans[1]).toEqual({ text: "done", className: undefined, color: undefined, background: undefined });
  });

  it("walks only the cells the program wrote, padding the rest", () => {
    const base = styledBuffer([{ text: "hi", fg: 1 }]).getLine(0)!;
    let reads = 0;
    const row = {
      length: 180,
      isWrapped: false,
      translateToString: (trimRight?: boolean) => (trimRight ? "hi" : `hi${" ".repeat(178)}`),
      getCell: (x: number) => {
        reads += 1;
        return base.getCell!(Math.min(x, 1));
      },
    };
    const buffer: ReadableBufferLike = { length: 2, getLine: (index) => (index === 0 ? row : { isWrapped: true, translateToString: () => "next" }) };
    const lines = mirrorRange(buffer, 0, 2);
    expect(reads).toBe(2);
    // The padding still reads as padding: the wrapped row after it starts its own line.
    expect(lines.map((line) => line.text)).toEqual(["hi", "next"]);
    expect(lines[0].spans).toEqual([{ text: "hi", className: undefined, color: "#ed7180", background: undefined }]);
  });

  it("marks the cursor at a shell prompt, past the trimmed blank", () => {
    const buffer = plainBuffer(["output", `$ ${" ".repeat(40)}`]);
    const lines = mirrorRange(buffer, 0, 2, undefined, { row: 1, col: 2 });
    expect(lines[1]).toMatchObject({ text: "$ ", cursor: 2 });
  });

  it("counts the cursor from the start of its logical line on a wrapped row", () => {
    const buffer = plainBuffer(["abcd", `${WRAP}efgh`]);
    const [line] = mirrorRange(buffer, 0, 2, undefined, { row: 1, col: 1 });
    expect(line).toMatchObject({ text: "abcdefgh", cursor: 5 });
  });

  it("keeps a blank line the cursor stands on", () => {
    const buffer = plainBuffer(["done", ""]);
    const lines = mirrorRange(buffer, 0, 2, undefined, { row: 1, col: 0 });
    expect(lines.map((line) => [line.text, line.cursor])).toEqual([["done", undefined], ["", 0]]);
  });
});

describe("Phone Terminal view mirror: the log", () => {
  it("converts rows above the tail once and re-reads only the tail", () => {
    const rows = Array.from({ length: 20 }, (_, index) => `line ${index}`);
    const buffer = plainBuffer(rows);
    const history = emptyMirror();
    const view = mirrorFrame(buffer, history, 5, undefined, EMPTY_MIRROR);
    expect(history.end).toBe(15);
    expect(view.open.map((line) => line.text)).toEqual(rows.slice(0, 15));
    expect(view.tail.map((line) => line.text)).toEqual(rows.slice(15));
    // Absorbed lines carry the log's monotonic keys, the tail its row keys.
    expect(view.open[0].key).toMatch(/^h\d+$/u);
    expect(view.tail[0].key).toBe("a15");
  });

  it("returns the same view when nothing it draws changed", () => {
    const rows = ["a", "b", "c"];
    const buffer = plainBuffer(rows);
    const history = emptyMirror();
    const first = mirrorFrame(buffer, history, 5, undefined, EMPTY_MIRROR);
    expect(mirrorFrame(buffer, history, 5, undefined, first)).toBe(first);
    rows[2] = "c changed";
    const next = mirrorFrame(buffer, history, 5, undefined, first);
    expect(next).not.toBe(first);
    expect(next.open).toBe(first.open);
    expect(next.tail.map((line) => line.text)).toEqual(["a", "b", "c changed"]);
  });

  it("stays on the same lines through scrollback trims", () => {
    const rows = Array.from({ length: 12 }, (_, index) => `line ${index}`);
    const buffer = plainBuffer(rows);
    const history = emptyMirror();
    let view = mirrorFrame(buffer, history, 4, undefined, EMPTY_MIRROR);
    expect(view.tail[view.tail.length - 1]).toMatchObject({ text: "line 11", key: "a11" });
    // xterm trims three rows off the top and appends three at the bottom.
    rows.splice(0, 3);
    shiftMirror(history, 3);
    rows.push("line 12", "line 13", "line 14");
    view = mirrorFrame(buffer, history, 4, undefined, view);
    expect(shown(view)).toEqual(Array.from({ length: 15 }, (_, index) => `line ${index}`));
    // A tail key names the line, not the shifted row it now sits on: "line 11"
    // is row 8 now and keeps its key.
    expect(view.tail[0]).toMatchObject({ text: "line 11", key: "a11" });
    expect(view.tail.map((line) => line.key)).toEqual(["a11", "a12", "a13", "a14"]);
    expect(view.dropped).toBe(false);
  });

  it("says earlier output is gone when rows were trimmed before they were read", () => {
    const rows = Array.from({ length: 10 }, (_, index) => `line ${index}`);
    const buffer = plainBuffer(rows);
    const history = emptyMirror();
    rows.splice(0, 4);
    shiftMirror(history, 4);
    const view = mirrorFrame(buffer, history, 3, undefined, EMPTY_MIRROR);
    expect(view.dropped).toBe(true);
    expect(shown(view)[0]).toBe("line 4");
  });

  it("freezes full chunks the view can keep out of the DOM", () => {
    const rows = Array.from({ length: HISTORY_CHUNK * 2 + 50 }, (_, index) => `line ${index}`);
    const view = mirrorFrame(plainBuffer(rows), emptyMirror(), 10, undefined, EMPTY_MIRROR);
    expect(view.chunks).toHaveLength(2);
    expect(view.chunks[0].lines).toHaveLength(HISTORY_CHUNK);
    expect(shown(view)).toEqual(rows);
  });

  it("folds a blank run across the seam between the log and the tail", () => {
    const rows = ["a", "", "", "", "", "b"];
    const view = mirrorFrame(plainBuffer(rows), emptyMirror(), 3, undefined, EMPTY_MIRROR);
    expect(shown(view)).toEqual(["a", "", "b"]);
  });

  it("starts over after a reset", () => {
    const rows = Array.from({ length: 10 }, (_, index) => `line ${index}`);
    const history = emptyMirror();
    mirrorFrame(plainBuffer(rows), history, 3, undefined, EMPTY_MIRROR);
    resetMirror(history);
    const view = mirrorFrame(plainBuffer(["fresh"]), history, 3, undefined, EMPTY_MIRROR);
    expect(shown(view)).toEqual(["fresh"]);
  });

  it("reads a bounded window without a log, and says what it left out", () => {
    const rows = Array.from({ length: MIRROR_FALLBACK_ROWS + 5 }, (_, index) => `line ${index}`);
    const view = mirrorFrame(plainBuffer(rows), null, 10, undefined, EMPTY_MIRROR);
    expect(view.dropped).toBe(true);
    expect(view.tail).toHaveLength(MIRROR_FALLBACK_ROWS);
    expect(view.tail[0].text).toBe("line 5");
  });

  it("drops trailing blank rows below the output", () => {
    const view = mirrorFrame(plainBuffer(["$ ls", "a b", "", "", ""]), emptyMirror(), 10, undefined, EMPTY_MIRROR);
    expect(view.tail.map((line) => line.text)).toEqual(["$ ls", "a b"]);
  });

  it("compares tails by what they draw", () => {
    const a = mirrorRange(plainBuffer(["x", "y"]), 0, 2);
    const b = mirrorRange(plainBuffer(["x", "y"]), 0, 2);
    expect(sameMirrorLines(a, b)).toBe(true);
    expect(sameMirrorLines(a, mirrorRange(plainBuffer(["x", "z"]), 0, 2))).toBe(false);
  });

  it("reads the cursor as hidden only when xterm says so", () => {
    expect(cursorHidden({})).toBe(false);
    expect(cursorHidden({ _core: { coreService: { isCursorHidden: false } } })).toBe(false);
    expect(cursorHidden({ _core: { coreService: { isCursorHidden: true } } })).toBe(true);
  });
});
