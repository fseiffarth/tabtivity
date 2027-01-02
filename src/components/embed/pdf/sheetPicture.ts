/**
 * The picture of a marked sheet Submit sends: its words at their places, its
 * pictures and table cells as outlines, and the marks drawn on.
 *
 * It is drawn from the measured layout (`measureSheets`), not from the page:
 * a browser gives no pixels of a DOM, and a canvas that took an SVG
 * `foreignObject` is tainted in WebKit. The agent reads the exact words from
 * the anchors; this only shows where each mark is among them.
 */
import type { PageLayer } from "../../../../mobile-web/src/markup/layer";
import { LAYER_WIDTH, pagePng } from "../../../../mobile-web/src/markup/rasterize";
import { SHEET_WIDTH, type MarkupSheet } from "./markupSheets";

const WORDS = "#222";
const OUTLINE = "#b4b4b4";
/** A line box's share that is the font's size: the rest is above and below. */
const FONT_SHARE = 0.82;

function drawSheet(ctx: CanvasRenderingContext2D, sheet: MarkupSheet): void {
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, sheet.size[0], sheet.size[1]);
  ctx.strokeStyle = OUTLINE;
  ctx.lineWidth = 1;
  for (const [x, y, w, h] of sheet.boxes) ctx.strokeRect(x, y, w, h);
  ctx.fillStyle = WORDS;
  ctx.textBaseline = "middle";
  for (const run of sheet.runs) {
    const str = run.str.trimEnd();
    if (!str || run.w <= 0 || run.h <= 0) continue;
    // Much taller than wide: a line set upright.
    const upright = run.h > 1.5 * run.w && [...str].length > 2;
    const along = upright ? run.h : run.w;
    const across = upright ? run.w : run.h;
    ctx.font = `${Math.max(1, across * FONT_SHARE)}px sans-serif`;
    // The run's width covers a space at its end, so that is measured too.
    const measured = ctx.measureText(run.str).width;
    if (!(measured > 0)) continue;
    ctx.save();
    ctx.translate(run.x + run.w / 2, run.y + run.h / 2);
    if (upright) ctx.rotate(Math.PI / 2);
    // Stretched or squeezed to the width it has on the page, so the words
    // under a mark are the ones it is on.
    ctx.scale(along / measured, 1);
    ctx.fillText(str, -measured / 2, 0);
    ctx.restore();
  }
}

/** `sheet` with `page`'s marks, as a PNG `LAYER_WIDTH` wide: two million
 *  pixels at most, so below the desktop's 8 MiB even uncompressed. */
export async function sheetPicture(sheet: MarkupSheet, page: PageLayer): Promise<Blob> {
  const ground = document.createElement("canvas");
  const scale = LAYER_WIDTH / SHEET_WIDTH;
  ground.width = LAYER_WIDTH;
  ground.height = Math.max(1, Math.round(sheet.size[1] * scale));
  const ctx = ground.getContext("2d");
  if (!ctx) throw new Error("no_canvas");
  ctx.scale(scale, scale);
  drawSheet(ctx, sheet);
  try {
    return await pagePng(ground, page);
  } finally {
    ground.width = 0;
    ground.height = 0;
  }
}
