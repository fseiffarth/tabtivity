/**
 * The phone terminal's own fit: how many cells of the rendered font fit the
 * box Terminal view gives the emulator, and how tall one row is on glass.
 *
 * FitAddon measures the box with `getComputedStyle(parent).width/height`, and
 * under the phone's `* { box-sizing:border-box }` those are the border box: the
 * host's padding was counted as room, so a fitted screen came out up to one
 * row and one column larger than the box and its last row — the live prompt —
 * sat cut off under the composer. `clientWidth`/`clientHeight` minus the
 * computed padding is the content box whatever the sizing model.
 */

export interface CellSize {
  width: number;
  height: number;
}

/** The private renderer path FitAddon itself reads; xterm has no public
 * accessor for the cell it draws. */
interface RenderedCore {
  _core?: { _renderService?: { dimensions?: { css?: { cell?: Partial<CellSize> } } } };
}

/** The cell xterm renders, in CSS pixels, or `undefined` before its renderer
 * has measured the font (or when a future xterm moves the field). */
export function renderedCell(term: object): CellSize | undefined {
  const cell = (term as RenderedCore)._core?._renderService?.dimensions?.css?.cell;
  const width = cell?.width;
  const height = cell?.height;
  if (typeof width !== "number" || typeof height !== "number" || !(width > 0) || !(height > 0)) return undefined;
  return { width, height };
}

/** Columns and rows of `cell` that fit `box`'s content box, `reserve` pixels
 * kept clear on the right for xterm's own vertical scrollbar (as FitAddon
 * keeps it). `undefined` while the box has no layout (hidden with
 * `display:none`, not yet attached). */
export function fitCells(box: HTMLElement, cell: CellSize, reserve: number): { cols: number; rows: number } | undefined {
  if (box.clientWidth <= 0 || box.clientHeight <= 0) return undefined;
  const style = getComputedStyle(box);
  const px = (value: string) => Number.parseFloat(value) || 0;
  const width = box.clientWidth - px(style.paddingLeft) - px(style.paddingRight) - reserve;
  const height = box.clientHeight - px(style.paddingTop) - px(style.paddingBottom);
  return {
    cols: Math.max(2, Math.floor(width / cell.width)),
    rows: Math.max(1, Math.floor(height / cell.height)),
  };
}
