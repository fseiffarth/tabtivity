import type { PDFPageProxy } from "pdfjs-dist";

type RenderParams = Parameters<PDFPageProxy["render"]>[0];
type RenderTask = ReturnType<PDFPageProxy["render"]>;

/** The part of pdf.js's internal render task this module reaches into (6.x;
 *  `PdfRenderOffFrames.test.ts` runs it against the real library). */
interface InternalRenderTask {
  _useRequestAnimationFrame?: unknown;
}

/** Run `fn` as its own task, after whatever input, rendering and messages are
 *  waiting. A `MessageChannel` post, not `setTimeout(0)`: WebKit clamps nested
 *  timers and throttles them hard in a page it thinks is hidden. */
function nextTask(fn: () => void): void {
  if (typeof MessageChannel === "undefined") {
    setTimeout(fn, 0);
    return;
  }
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    channel.port1.close();
    fn();
  };
  channel.port2.postMessage(null);
}

/**
 * `page.render(params)`, paced by the event loop, not by animation frames.
 *
 * pdf.js draws a display render in ~15 ms slices and waits for an animation
 * frame before each one. A window WebKitGTK presents no frames for gets no
 * animation frames: a popout after its Wayland placement hop ran one slice per
 * rare frame, so a deck's plate took seconds to appear and only a hand resize
 * (frames for as long as the drag lasts) made it fast (2026-12-21). Here each
 * slice is queued as its own task, which yields to input and painting just the
 * same but needs no frame. Print renders already run this way in pdf.js.
 *
 * Falls back to the plain render if pdf.js's internals ever change shape.
 */
export function renderOffFrames(page: PDFPageProxy, params: RenderParams): RenderTask {
  const task = page.render(params);
  // The first slice is scheduled once the operator list is ready, never inside
  // `render()`, so switching here covers every slice.
  const internal = (task as unknown as { _internalRenderTask?: InternalRenderTask })._internalRenderTask;
  if (internal && typeof internal._useRequestAnimationFrame === "boolean") {
    internal._useRequestAnimationFrame = false;
    // Without a frame to wait for, pdf.js would chain the slices as microtasks:
    // the whole page as one long block. `onContinue` is its pause hook.
    task.onContinue = (cont: () => void) => nextTask(cont);
  }
  return task;
}
