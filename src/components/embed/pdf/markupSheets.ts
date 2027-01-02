/**
 * What a rendered text document (Markdown, HTML) hands **Mark up** in place of
 * a PDF: its rendered page, laid out at one fixed width and cut into sheets.
 *
 * The document stays one continuous page on screen; a sheet is only the slice
 * of it one markup layer covers, so a mark has a page number, a layer stays a
 * bounded size and a long document is not one endless picture. Coordinates are
 * CSS pixels of the unscaled layout, from the sheet's top left corner.
 *
 * The width never follows the pane: marks are stored as positions, and text
 * that reflowed would leave them on other words.
 */
import type { TextRun } from "../../../../mobile-web/src/markup/findText";

/** The layout width while marking, in CSS pixels. */
export const SHEET_WIDTH = 800;
/** The height of every sheet but the last. */
export const SHEET_HEIGHT = 1100;

export interface MarkupSheet {
  /** `[SHEET_WIDTH, height]`. */
  size: [number, number];
  /** The words on the sheet, in reading order: what a mark is anchored to. A
   *  line over an edge is on both sheets, reaching past each. */
  runs: readonly TextRun[];
  /** Places of pictures, tables' borders and rules, drawn as outlines on the
   *  page picture (`sheetPicture`), which has no pixels of the page itself. */
  boxes: readonly [x: number, y: number, w: number, h: number][];
}

/** One measured layout. A new object for every layout: identity says "the
 *  words may have moved". */
export interface MarkupSheets {
  sheets: readonly MarkupSheet[];
}
