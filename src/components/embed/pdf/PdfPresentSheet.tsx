/**
 * The PDF present window's one sheet: page `page` of `doc`, fit whole into the
 * window and centred by the window's flex box.
 *
 * Painted OFF SCREEN and blitted in, the way `PdfPageCanvas` does: sizing a
 * canvas clears it, so rendering straight onto the visible one would show a
 * blank rectangle for as long as the render takes (a whole second on a dense
 * sheet, on the projector, on every page turn). The same holds across a
 * recompile: the old sheet stays up until the new document's is ready.
 */

import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { clampPage } from "../../../lib/viewers/pdfPresent";
import { renderOffFrames } from "../../../lib/viewers/pdfRender";

function useWindowSize() {
  const [size, setSize] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const onResize = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return size;
}

export function PdfPresentSheet({
  doc,
  page,
  onPainted,
}: {
  doc: PDFDocumentProxy | null;
  page: number;
  /** After every blit; the window counts the first one as "the talk is up". */
  onPainted: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const size = useWindowSize();
  const onPaintedRef = useRef(onPainted);
  onPaintedRef.current = onPainted;

  useEffect(() => {
    if (!doc || size.w <= 0 || size.h <= 0) return;
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<void> } | null = null;
    const off = document.createElement("canvas");
    const dropOff = () => {
      off.width = 0;
      off.height = 0;
    };
    void (async () => {
      // A recompile's swap destroys the old document under a page fetch still
      // in flight; that fetch's sheet is no longer wanted.
      const sheet = await doc.getPage(clampPage(page, doc.numPages)).catch(() => null);
      if (cancelled || !sheet) return;
      // The page's own `/Rotate` is what `getViewport` applies by default; a
      // projected sheet is shown the way the document says. Whole-sheet fit,
      // never fit-width: a sheet that has to be scrolled is not a presentation.
      const base = sheet.getViewport({ scale: 1 });
      const fit = Math.min(size.w / base.width, size.h / base.height);
      const dpr = window.devicePixelRatio || 1;
      const viewport = sheet.getViewport({ scale: fit * dpr });
      const w = Math.floor(viewport.width);
      const h = Math.floor(viewport.height);
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      const offCtx = off.getContext("2d");
      if (!canvas || !ctx || !offCtx) return;
      off.width = w;
      off.height = h;
      task = renderOffFrames(sheet, { canvas: off, canvasContext: offCtx, viewport });
      try {
        await task.promise;
      } catch {
        // Cancelled by a newer page or size: the sheet already up stays.
        dropOff();
        return;
      }
      if (cancelled) {
        dropOff();
        return;
      }
      canvas.width = w;
      canvas.height = h;
      canvas.style.width = `${viewport.width / dpr}px`;
      canvas.style.height = `${viewport.height / dpr}px`;
      ctx.drawImage(off, 0, 0);
      dropOff();
      onPaintedRef.current();
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, page, size.w, size.h]);

  return <canvas ref={canvasRef} className="pdf-present-sheet" />;
}
