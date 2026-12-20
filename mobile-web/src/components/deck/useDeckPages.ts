/**
 * The deck's base plate on the phone: the same sealed pdf.js frame the PDF
 * reader uses (`useSealedPdfFrame`), asked for the page on the stage (and its
 * neighbours) at the stage's width, and, one at a time, for small pictures of
 * pages for the rail. Nothing is parsed here: the frame answers bitmaps.
 */
import { useCallback, useMemo, useRef, type RefObject } from "react";
import { viewerFileUrl, type ProjectFileEntry } from "../../api";
import { useSealedPdfFrame, type Failure, type Picture, type Size } from "../../markup/useSealedPdfFrame";
import { useFrameRenderQueue } from "../../markup/useFrameRenderQueue";
import { MAX_RENDER_WIDTH } from "../../markup/frameProtocol";

/** The width a rail picture is drawn at, device pixels. */
export const THUMB_WIDTH = 220;

export interface DeckPages {
  frame: RefObject<HTMLIFrameElement>;
  /** Whether a plate is being drawn (there is a base and it is a PDF). */
  hasBase: boolean;
  /** Page sizes in PDF points once the frame opened the document. */
  sizes: Size[] | null;
  pictures: Record<number, Picture>;
  failed: Set<number>;
  failure: Failure | null;
  /** A page's small picture; the caller owns (and closes) the bitmap. Serial. */
  thumb: (page: number) => Promise<ImageBitmap | null>;
}

const noop = () => {};

export function useDeckPages({ projectId, base, generation, page, pixelWidth }: {
  projectId: string;
  base: ProjectFileEntry | null;
  generation: number;
  /** The 1-based page on the stage; null when none. */
  page: number | null;
  /** Device pixels the stage's page is drawn at. */
  pixelWidth: number;
}): DeckPages {
  const frame = useRef<HTMLIFrameElement>(null);
  const url = useMemo(() => base ? viewerFileUrl({ files: projectId }, { name: base.name, kind: base.kind, size: base.size, modified: base.modified, ref: base.token }) : "", [projectId, base]);
  const sealed = useSealedPdfFrame({ isPdf: !!base, url, size: base?.size ?? 0, generation, frame, setReopening: noop });
  const { sizes, pictures, pageFailures, failure, askFrame, nextCallId, ready } = sealed;

  const alive = useMemo(() => {
    if (!sizes || page === null || pixelWidth <= 0) return [];
    return [page, page + 1, page - 1].filter((n) => n >= 1 && n <= sizes.length);
  }, [sizes, page, pixelWidth]);
  useFrameRenderQueue({ sealed, isPdf: !!base, reopening: false, alive, pixelWidth: Math.min(MAX_RENDER_WIDTH, Math.max(1, pixelWidth)), asks: [] });

  // One picture at a time: the frame draws a page before it takes the next
  // question, and a rail of fifty must not queue fifty at once.
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const thumb = useCallback((n: number): Promise<ImageBitmap | null> => {
    const run = line.current.then(async () => {
      if (!ready()) return null;
      const answer = await askFrame({ type: "snapshot", id: nextCallId(), n, width: THUMB_WIDTH });
      return answer?.type === "snapshot" ? answer.bitmap ?? null : null;
    });
    line.current = run.catch(() => null);
    return run;
  }, [askFrame, nextCallId, ready]);

  return { frame, hasBase: !!base, sizes, pictures, failed: pageFailures, failure, thumb };
}
