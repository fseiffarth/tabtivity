/**
 * `measureSheets`. jsdom lays nothing out, so a small stand-in does: every
 * character is 10 px wide and 20 tall, and the element around a text says
 * where it starts and how many characters fit a line (`data-at`, `data-cols`).
 * The real layout engines are not covered here.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { measureSheets } from "../../components/embed/pdf/measureSheets";
import { SHEET_HEIGHT, SHEET_WIDTH } from "../../components/embed/pdf/markupSheets";
import { findQuote } from "../../../mobile-web/src/markup/findText";
import { anchorsFor, textMarks, type TextMarkMode } from "../../../mobile-web/src/markup/anchors";
import { onSheets } from "../../components/embed/pdf/markupEdges";

/** The stand-in's CSS scale and the page's corner. */
let scale = 1;
const CORNER = { x: 30, y: 50 };

const rect = (x: number, y: number, w: number, h: number) => {
  const [left, top] = [CORNER.x + x * scale, CORNER.y + y * scale];
  return { left, top, width: w * scale, height: h * scale, right: left + w * scale, bottom: top + h * scale, x: left, y: top } as DOMRect;
};
const numbers = (value: string | null | undefined) => (value ?? "0 0").split(" ").map(Number);

function textRects(this: Range): DOMRect[] {
  const node = this.startContainer.nodeType === 3 ? (this.startContainer as Text) : (this.startContainer.childNodes[this.startOffset] as Text);
  const around = node.parentElement!;
  const [x, y] = numbers(around.dataset.at);
  const cols = Number(around.dataset.cols ?? 1000);
  const from = this.startContainer === node ? this.startOffset : 0;
  const to = this.endContainer === node ? this.endOffset : node.length;
  const lines = new Map<number, [number, number]>();
  for (let i = from; i < to; i++) {
    const line = Math.floor(i / cols);
    const span = lines.get(line);
    lines.set(line, span ? [span[0], i % cols] : [i % cols, i % cols]);
  }
  return [...lines].map(([line, [a, b]]) => rect(x + a * 10, y + line * 20, (b + 1 - a) * 10, 20));
}

const range = Range.prototype as unknown as Record<string, unknown>;
const before = { range: range.getClientRects, box: Element.prototype.getBoundingClientRect };
let height = 400;
beforeEach(() => {
  scale = 1;
  height = 400;
  range.getClientRects = textRects;
  Element.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.id === "page") return rect(0, 0, SHEET_WIDTH, height);
    const [x, y, w, h] = numbers(this.dataset.box ?? "0 0 0 0");
    return rect(x, y, w, h);
  };
});
afterEach(() => {
  range.getClientRects = before.range;
  Element.prototype.getBoundingClientRect = before.box;
  document.body.innerHTML = "";
});

function page(html: string, tall = 400): HTMLElement {
  height = tall;
  document.body.innerHTML = `<div id="page">${html}</div>`;
  return document.getElementById("page")!;
}
const words = (root: HTMLElement) => measureSheets(root).sheets.map((sheet) => sheet.runs.map((run) => run.str));

describe("measureSheets", () => {
  it("places each word, line by line", () => {
    const [sheet] = measureSheets(page(`<p data-at="100 40" data-cols="8">one two three four</p>`)).sheets;
    expect(sheet.runs).toEqual([
      { str: "one ", x: 100, y: 40, w: 40, h: 20 },
      { str: "two", x: 140, y: 40, w: 30, h: 20 },
      { str: "three ", x: 100, y: 60, w: 60, h: 20 },
      { str: "fo", x: 160, y: 60, w: 20, h: 20 },
      { str: "ur", x: 100, y: 80, w: 20, h: 20 },
    ]);
  });

  it("answers the same at any scale", () => {
    const root = page(`<p data-at="100 40" data-cols="8">one two three four</p><hr data-box="0 100 800 1">`, 1500);
    const plain = measureSheets(root);
    scale = 0.5;
    expect(measureSheets(root)).toEqual(plain);
  });

  it("cuts the document into sheets and gives a line over the edge to both", () => {
    const { sheets } = measureSheets(page(
      `<p data-at="0 1060">over</p><p data-at="0 1085">above</p><p data-at="200 1095">below</p><p data-at="0 1120">under</p><img data-box="10 1000 100 200">`, 2 * SHEET_HEIGHT + 150));
    expect(sheets.map((sheet) => sheet.size)).toEqual([[800, 1100], [800, 1100], [800, 150]]);
    expect(sheets[0].runs).toMatchObject([{ str: "over", y: 1060 }, { str: "above", y: 1085 }, { str: "below", y: 1095 }]);
    expect(sheets[1].runs).toMatchObject([{ str: "above", y: -15 }, { str: "below", y: -5 }, { str: "under", y: 20 }]);
    expect(sheets[2].runs).toEqual([]);
    // A picture is drawn on both, each its part.
    expect(sheets[0].boxes).toEqual([[10, 1000, 100, 100]]);
    expect(sheets[1].boxes).toEqual([[10, 0, 100, 100]]);
  });

  describe("a line over a sheet's edge", () => {
    const SIZE: [number, number] = [SHEET_WIDTH, SHEET_HEIGHT];
    const WANTED = { strike: "through", underline: "under", highlight: "on" } as const;
    /** The line's top: barely over the edge, half over it, just above it. */
    for (const top of [1081, 1090, 1099, 1080]) {
      for (const mode of ["strike", "underline", "highlight"] as TextMarkMode[]) {
        for (const from of [1, 2]) {
          it(`keeps a ${mode} drawn on sheet ${from} on the page and on its words, line at ${top}`, () => {
            const { sheets } = measureSheets(page(`<p data-at="0 ${top}">target words</p><p data-at="0 ${top + 24}">next line</p>`, 2000));
            const y = from === 1 ? Math.min(top + 10, SHEET_HEIGHT) : Math.max(0, top + 10 - SHEET_HEIGHT);
            const made = textMarks(sheets[from - 1].runs, [5, y], [55, y], mode, "red", 2);
            const placed = onSheets(made, from, SIZE, { above: from === 2 ? 1 : undefined, below: from === 1 ? 2 : undefined });
            const all = [...placed].flatMap(([n, marks]) => marks.map((mark) => ({ n, mark })));
            expect(all.length).toBeGreaterThan(0);
            for (const { n, mark } of all) {
              const ys = mark.kind === "box" ? [mark.rect[1], mark.rect[1] + mark.rect[3]] : mark.kind === "ink" ? mark.points.map((p) => p[1]) : [];
              expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
              expect(Math.max(...ys)).toBeLessThanOrEqual(SHEET_HEIGHT);
              expect(anchorsFor({ size: SIZE, marks: [mark] }, sheets[n - 1].runs)).toMatchObject([{ how: WANTED[mode], words: "target" }]);
            }
          });
        }
      }
    }

    it("stays on the page where no sheet goes on", () => {
      const placed = onSheets([
        { kind: "box", color: "red", rect: [0, -5, 50, 20] },
        { kind: "ink", color: "red", width: 2, points: [[0, 1104, 0.5], [50, 1104, 0.5]] },
      ], 1, SIZE, {});
      expect([...placed]).toEqual([[1, [
        { kind: "box", color: "red", rect: [0, 0, 50, 15] },
        { kind: "ink", color: "red", width: 2, points: [[0, 1100, 0.5], [50, 1100, 0.5]] },
      ]]]);
    });
  });

  it("leaves out what is not seen", () => {
    expect(words(page(
      `<style>p{}</style><script>var a</script><p style="display:none">a</p><p style="visibility:hidden">b<b style="visibility:visible">c</b></p>
       <p style="opacity:0">d</p><span class="katex-mathml">e</span><textarea>f</textarea><p data-at="0 -400">g</p>
       <div style="overflow-x:hidden" data-box="0 0 100 30"><p data-at="0 5">in</p><p data-at="0 200">out</p></div><!-- h -->`,
    ))).toEqual([["c", "in"]]);
  });

  it("does not clip a positioned element by a box that does not hold it", () => {
    expect(words(page(
      `<div style="overflow-x:hidden" data-box="0 0 100 30"><p style="position:absolute" data-at="0 200">free</p></div>
       <div style="overflow-x:hidden;position:relative" data-box="0 0 100 30"><p style="position:absolute" data-at="0 200">cut</p></div>`,
    ))).toEqual([["free"]]);
  });

  it("walks a form whose fields take its properties' names", () => {
    expect(words(page(`<form><input name="parentNode"><input name="nextSibling"><input name="localName"><p>inside</p></form><p>after</p>`))).toEqual([["inside", "after"]]);
  });

  it("feeds the anchors and the quote search", () => {
    const [sheet] = measureSheets(page(`<p data-at="0 0" data-cols="20">The team is a well-known group of people.</p>`)).sheets;
    // A hyphen that ends a line is the word's own.
    expect(findQuote(sheet.runs, "a well-known group")).not.toHaveLength(0);
    const team = sheet.runs.find((run) => run.str === "team ")!;
    const y = team.y + 11;
    expect(anchorsFor({ size: sheet.size, marks: [{ kind: "ink", color: "red", width: 2, points: [[team.x, y, 0.5], [team.x + 40, y, 0.5]] }] }, sheet.runs))
      .toMatchObject([{ how: "through", words: "team" }]);
  });

  it("gives one sheet and no words for a page without a layout", () => {
    Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }) as DOMRect;
    expect(measureSheets(page("<p>x</p>")).sheets).toEqual([{ size: [800, 1], runs: [], boxes: [] }]);
  });
});
