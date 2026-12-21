/**
 * The Beamer frame behind one slide: find it in its source by a SyncTeX line,
 * and splice an edited copy back in.
 *
 * Pure. The deck's TeX mode (`DeckSlideTex`) asks SyncTeX which source line a
 * point of the slide's base page came from, reads that file, and hands both to
 * {@link frameAt}; the frame it returns is what the author edits, and
 * {@link replaceFrame} writes the edit back only if the file still holds the
 * frame exactly as it was read — a source edited in its own tab meanwhile is
 * refused rather than overwritten.
 *
 * Deliberately shallow like the TeX helpers it builds on: frames are
 * `\begin{frame} … \end{frame}` pairs outside comments (`blankTexComments`), and
 * frames do not nest. A `\frame{…}` macro frame is not recognised; such a slide
 * simply has no editable source here, and "Open in editor" still reaches it.
 */

import { blankTexComments, lineStartOffset } from "../tex/tex";

export interface FrameSpan {
  /** Offsets into the source: `\begin{frame}` … the end of `\end{frame}`. */
  start: number;
  end: number;
  /** 1-based lines of the two ends. */
  line: number;
  endLine: number;
  /** `source.slice(start, end)` as read — what {@link replaceFrame} checks. */
  text: string;
}

const FRAME_TOKEN = /\\(begin|end)\s*\{frame\}/g;

function lineAt(source: string, offset: number): number {
  let n = 1;
  for (let i = source.indexOf("\n"); i !== -1 && i < offset; i = source.indexOf("\n", i + 1)) n += 1;
  return n;
}

/** Every frame of `source`, in order. An unclosed `\begin{frame}` is dropped. */
export function framesIn(source: string): FrameSpan[] {
  const scan = blankTexComments(source);
  const out: FrameSpan[] = [];
  let open: number | null = null;
  FRAME_TOKEN.lastIndex = 0;
  for (let m = FRAME_TOKEN.exec(scan); m; m = FRAME_TOKEN.exec(scan)) {
    if (m[1] === "begin") {
      // A second begin before an end: the first was unclosed. Start over here.
      open = m.index;
    } else if (open != null) {
      const end = m.index + m[0].length;
      out.push({
        start: open,
        end,
        line: lineAt(source, open),
        endLine: lineAt(source, end),
        text: source.slice(open, end),
      });
      open = null;
    }
  }
  return out;
}

/** The frame that 1-based `line` of `source` lies in (its `\begin`/`\end` lines
 *  included), or null when the line is outside every frame — the preamble, a
 *  theme file, an `\input` figure. */
export function frameAt(source: string, line: number): FrameSpan | null {
  if (!Number.isFinite(line) || line < 1) return null;
  const from = lineStartOffset(source, line);
  const nl = source.indexOf("\n", from);
  const to = nl === -1 ? source.length : nl;
  return framesIn(source).find((f) => f.start <= to && from <= f.end) ?? null;
}

/** The frame as the editor shows it: `\r\n` folded to `\n`, since a textarea
 *  does the same to anything it holds. {@link replaceFrame} restores them. */
export function frameDraft(span: FrameSpan): string {
  return span.text.replace(/\r\n/g, "\n");
}

/**
 * `source` with `span` replaced by `draft`, or null when the file no longer
 * holds `span` where it was read. A frame read with CRLF line endings is
 * written back with them.
 */
export function replaceFrame(source: string, span: FrameSpan, draft: string): string | null {
  if (source.slice(span.start, span.end) !== span.text) return null;
  const body = span.text.includes("\r\n") ? draft.replace(/\r?\n/g, "\r\n") : draft;
  return source.slice(0, span.start) + body + source.slice(span.end);
}

/**
 * Where on a page to ask SyncTeX, as fractions of the page box, best first.
 *
 * The body's middle is the frame's own text far more often than anything else;
 * the top band is the frame title, also the frame's. The edges are where a
 * Beamer theme draws its headline and footline, which SyncTeX attributes to the
 * theme or the preamble — those are asked last, and {@link frameAt} rejects
 * them anyway.
 */
export const PROBE_POINTS: ReadonlyArray<readonly [number, number]> = [
  [0.5, 0.5],
  [0.4, 0.4],
  [0.5, 0.65],
  [0.3, 0.55],
  [0.25, 0.3],
  [0.2, 0.15],
  [0.5, 0.15],
  [0.5, 0.8],
];
