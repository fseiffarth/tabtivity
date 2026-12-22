/**
 * `renderOffFrames` against the REAL pdf.js: a page too heavy for one slice
 * must finish while `requestAnimationFrame` never fires.
 *
 * pdf.js draws a display render in ~15 ms slices and waits for an animation
 * frame before each one. A popout WebKitGTK shows no frames for (Wayland,
 * after its placement) ran one slice per rare frame: a deck's plate took
 * seconds to draw, and only a hand resize (frames for as long as the drag)
 * made it fast. This stubs rAF to never call back, which is that window.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("pdfjs-dist", () => import("../helpers/realPdfjs"));

import type { PDFDocumentProxy } from "pdfjs-dist";
import { assemblePdf, stream } from "../helpers/pdfFixture";
import { loadPdf } from "../../lib/viewers/pdfLoad";
import { renderOffFrames } from "../../lib/viewers/pdfRender";

/** Enough fills that drawing them overruns pdf.js's 15 ms slice many times. */
const FILLS = 40_000;

/** One 400x400 page: FILLS tiny grey squares, then one blue square at the
 *  top-left, drawn last, so its pixels prove the render reached the end. */
function heavyPdf(): Uint8Array {
  const ops: string[] = ["0.5 g"];
  for (let i = 0; i < FILLS; i += 1) ops.push(`${(i * 7) % 380} ${(i * 13) % 300} 2 2 re f`);
  ops.push("0 0 1 rg 0 360 40 40 re f");
  return assemblePdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Contents 4 0 R >>",
    stream("", ops.join("\n")),
  ]);
}

interface Canvas2d {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
}

let doc: PDFDocumentProxy;
const raf = vi.fn((_cb: FrameRequestCallback) => 1);

beforeEach(async () => {
  doc = await loadPdf(heavyPdf());
  raf.mockClear();
  // A window no frame is presented for: the callback never runs.
  vi.stubGlobal("requestAnimationFrame", raf);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await doc.loadingTask.destroy();
});

async function canvasFor(): Promise<Canvas2d & { page: Awaited<ReturnType<PDFDocumentProxy["getPage"]>> }> {
  const page = await doc.getPage(1);
  const c = (doc.canvasFactory as { create(w: number, h: number): Canvas2d }).create(400, 400);
  c.context.fillStyle = "#ffffff";
  c.context.fillRect(0, 0, 400, 400);
  return { ...c, page };
}

describe("renderOffFrames (a window that shows no frames)", () => {
  it("draws a page heavier than one slice to the end without an animation frame", async () => {
    const { page, canvas, context } = await canvasFor();
    const viewport = page.getViewport({ scale: 1 });
    const task = renderOffFrames(page, { canvas, canvasContext: context, viewport });
    // A stalled render never ends, so the limit only has to sit under the test
    // timeout: a loaded macOS CI runner took over 4 s for a sound one.
    const outcome = await Promise.race([
      task.promise.then(() => "done"),
      new Promise((resolve) => setTimeout(() => resolve("stalled"), 15_000)),
    ]);
    if (outcome !== "done") task.cancel();
    expect(outcome).toBe("done");
    expect(raf).not.toHaveBeenCalled();
    // The blue square drawn last (PDF y up, canvas y down).
    expect(Array.from(context.getImageData(20, 20, 1, 1).data.slice(0, 3))).toEqual([0, 0, 255]);
  });

  it("gives the event loop a turn between slices", async () => {
    const { page, canvas, context } = await canvasFor();
    const viewport = page.getViewport({ scale: 1 });
    const task = renderOffFrames(page, { canvas, canvasContext: context, viewport });
    let finished = false;
    void task.promise.then(() => {
      finished = true;
    });
    // A macrotask queued once the render has started must run before it ends:
    // a slice chain of microtasks would block input and painting for the
    // whole page.
    await new Promise((resolve) => setTimeout(resolve, 30));
    const ranMidRender = !finished;
    await task.promise;
    expect(ranMidRender).toBe(true);
  });

  it("still stops on cancel", async () => {
    const { page, canvas, context } = await canvasFor();
    const viewport = page.getViewport({ scale: 1 });
    const task = renderOffFrames(page, { canvas, canvasContext: context, viewport });
    await new Promise((resolve) => setTimeout(resolve, 20));
    task.cancel();
    await expect(task.promise).rejects.toMatchObject({ name: "RenderingCancelledException" });
  });

  it("the page really needs more than one slice (plain render asks for a frame)", async () => {
    const { page, canvas, context } = await canvasFor();
    const viewport = page.getViewport({ scale: 1 });
    const task = page.render({ canvas, canvasContext: context, viewport });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(raf).toHaveBeenCalled();
    task.cancel();
    await task.promise.catch(() => {});
  });
});
