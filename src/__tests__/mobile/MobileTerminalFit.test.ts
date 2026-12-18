import { describe, expect, it } from "vitest";
import { fitCells, renderedCell } from "../../../mobile-web/src/terminal/terminalFit";
import { BRAND } from "../../lib/brand";

/** jsdom lays nothing out: the box reports the sizes a phone would. */
function box(clientWidth: number, clientHeight: number, padding = "5px") {
  const element = document.createElement("div");
  element.style.boxSizing = "border-box";
  element.style.padding = padding;
  Object.defineProperty(element, "clientWidth", { get: () => clientWidth });
  Object.defineProperty(element, "clientHeight", { get: () => clientHeight });
  document.body.appendChild(element);
  return element;
}

describe(`${BRAND.display} Mobile terminal fit`, () => {
  it("fits the content box, not the padded border box", () => {
    // 380×346 with 5px padding: 370×336 of room. With 8.4×17 cells and 14px
    // kept for xterm's scrollbar that is 42 columns and 19 rows — FitAddon,
    // reading the border box, made it 20 rows: the last one under the edge.
    const cell = { width: 8.4, height: 17 };
    expect(fitCells(box(380, 346), cell, 14)).toEqual({ cols: 42, rows: 19 });
    expect(fitCells(box(380, 346, "0px"), cell, 14)).toEqual({ cols: 43, rows: 20 });
  });

  it("fits nothing while the box has no layout", () => {
    expect(fitCells(box(0, 0), { width: 8, height: 17 }, 14)).toBeUndefined();
  });

  it("reads the rendered cell where xterm keeps it, and nothing before it measured", () => {
    const measured = { _core: { _renderService: { dimensions: { css: { cell: { width: 8.4, height: 17 } } } } } };
    expect(renderedCell(measured)).toEqual({ width: 8.4, height: 17 });
    const unmeasured = { _core: { _renderService: { dimensions: { css: { cell: { width: 0, height: 0 } } } } } };
    expect(renderedCell(unmeasured)).toBeUndefined();
    expect(renderedCell({})).toBeUndefined();
  });
});
