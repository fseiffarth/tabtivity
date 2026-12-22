/**
 * The laser line (left button held with the laser on) in the PDF present
 * window, and how it fades. The window turns a sheet on a click, so a press
 * that drew a line must swallow its click, and a plain click must still turn
 * the sheet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { DRAG_PX, PdfPresentLaser } from "../../components/embed/pdf/PdfPresentLaser";
import {
  LASER_LINE_FADE,
  LASER_LINE_HOLD,
  laserLineAlpha,
  liveLaserLines,
} from "../../components/embed/laserPaint";

beforeEach(() => {
  HTMLCanvasElement.prototype.getContext = vi.fn(
    () =>
      new Proxy({}, { get: (target, key) => (key in target ? Reflect.get(target, key) : () => {}), set: () => true }),
  ) as unknown as typeof HTMLCanvasElement.prototype.getContext;
});
afterEach(cleanup);

describe("laserLineAlpha", () => {
  it("stays lit while drawn and through the hold, then fades to nothing", () => {
    const pts = [{ x: 0, y: 0 }];
    expect(laserLineAlpha({ end: null }, 1e9)).toBe(1);
    const line = { pts, end: 1000 };
    expect(laserLineAlpha(line, 1000 + LASER_LINE_HOLD)).toBe(1);
    expect(laserLineAlpha(line, 1000 + LASER_LINE_HOLD + LASER_LINE_FADE / 2)).toBeCloseTo(0.5);
    expect(laserLineAlpha(line, 1000 + LASER_LINE_HOLD + LASER_LINE_FADE)).toBe(0);
    expect(liveLaserLines([line, { pts, end: null }], 1e9)).toEqual([{ pts, end: null }]);
  });
});

describe("PdfPresentLaser", () => {
  function setup() {
    const onClick = vi.fn();
    const r = render(
      <div className="pdf-present" onClick={onClick}>
        <div className="sheet" />
        <div className="pdf-present-bar">
          <button>bar</button>
        </div>
        <PdfPresentLaser />
      </div>,
    );
    const sheet = r.container.querySelector(".sheet")!;
    return { onClick, sheet, bar: r.getByText("bar") };
  }

  it("swallows the click that ends a drawn line", () => {
    const { onClick, sheet } = setup();
    fireEvent.pointerDown(sheet, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(sheet, { buttons: 1, clientX: 100 + DRAG_PX + 20, clientY: 100 });
    fireEvent.pointerUp(sheet, { button: 0 });
    fireEvent.click(sheet);
    expect(onClick).not.toHaveBeenCalled();
    // The next plain click turns the sheet again.
    fireEvent.pointerDown(sheet, { button: 0, clientX: 200, clientY: 200 });
    fireEvent.pointerUp(sheet, { button: 0 });
    fireEvent.click(sheet);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("lets a click that barely moved turn the sheet, and never draws from the bar", () => {
    const { onClick, sheet, bar } = setup();
    fireEvent.pointerDown(sheet, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(sheet, { buttons: 1, clientX: 100 + DRAG_PX - 2, clientY: 100 });
    fireEvent.pointerUp(sheet, { button: 0 });
    fireEvent.click(sheet);
    expect(onClick).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(bar, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(bar, { buttons: 1, clientX: 80, clientY: 10 });
    fireEvent.pointerUp(bar, { button: 0 });
    fireEvent.click(bar);
    expect(onClick).toHaveBeenCalledTimes(2);
  });
});
