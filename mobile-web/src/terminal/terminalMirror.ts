/**
 * Terminal view's mirror: the xterm buffer re-wrapped to the phone's width,
 * decoration and all.
 *
 * The phone's emulator adopts the desktop tmux window's geometry (180×50, say)
 * so the session is never cropped, and panned across, that screen is unreadable
 * on a phone. The reading view (`readableScreen.ts`) re-wraps it too, but it
 * strips frames and rules and reads like a document. This keeps what the
 * terminal shows — every glyph, the indentation, the colours — and changes only
 * where a line breaks: the rows xterm wrapped are joined into the line the
 * program printed, and the phone wraps that at its own width.
 *
 * Three things a phone width would otherwise turn into noise are folded:
 * - the blank cells a row is padded to the window's width with (and a box's
 *   right edge drawn after them, which would sit alone on a phone row);
 * - runs of blank rows, at most one kept, as the reading view does;
 * - a row drawn only of rule glyphs is flagged (`rule`), so the view clips it
 *   to one phone row instead of wrapping a 180-column `────` into four; a
 *   labelled rule keeps its label in reach by shortening its leading stroke.
 *
 * Only the normal buffer is mirrored; a full-screen program (the alternate
 * buffer) is drawn for its own geometry and stays on the panned xterm.
 */

import { translateNow } from "../../../src/lib/i18n";
import {
  BORDER_ONLY, LABELLED_RULE, rowSpans, spanText, startsOwnRow, pushSpan, trimSpansRight,
  type ReadableBufferLike, type ReadableCellLike, type ReadableLine, type ReadableLineLike,
  type ReadableSpan,
} from "./readableScreen";
import {
  absorbRows, emptyHistory, lastHistoryText, shiftHistory, type HistoryChunk, type ReadableHistory,
} from "./readableHistory";

export interface MirrorLine extends ReadableLine {
  /** Drawn only of rule/frame glyphs: shown clipped to one row, never wrapped. */
  rule?: boolean;
  /** The terminal cursor's position in `text` (characters), on its own line
   * only. `text` is padded with blanks up to it when it sits past the end. */
  cursor?: number;
}

/** The cursor, in current buffer coordinates. */
export interface MirrorCursor {
  row: number;
  col: number;
}

/** The mirror's append-only log: the reading view's history shape with
 * mirror lines, plus the rows trimmed so far, which turns a buffer row into
 * a key that does not shift when xterm trims its scrollback. */
export interface MirrorHistory extends ReadableHistory<MirrorLine> {
  trimmed: number;
}

/** What the view renders. `chunks` and `open` keep their references while
 * nothing is absorbed, so the memoized blocks above the live tail never
 * re-render per frame. */
export interface MirrorView {
  chunks: readonly HistoryChunk<MirrorLine>[];
  open: readonly MirrorLine[];
  tail: readonly MirrorLine[];
  /** Earlier output is gone: trimmed out of the buffer before it was read, or
   * dropped from the log by its cap. */
  dropped: boolean;
}

export const EMPTY_MIRROR: MirrorView = { chunks: [], open: [], tail: [], dropped: false };

/** Rows read in one frame when the trim event is unavailable (no log). */
export const MIRROR_FALLBACK_ROWS = 1_200;

/** A single logical line longer than this is clipped, with a marker: a
 * minified bundle printed as one line is not something to lay out on a phone. */
const MAX_MIRROR_LINE = 8_000;

/** How many strokes of a labelled rule's leading run are kept. */
const RULE_LEAD = 3;

/** A box's right edge after the row's padding: `│ text            │`. Kept, the
 * edge wrapped onto a phone row of its own; the left edge stays. */
const PADDED_RIGHT_EDGE = / {2,}[│┃┆┇┊┋║]\s*$/u;

/** The leading stroke run of a labelled rule (`╭──────── Title ───╮`). */
const RULE_LEAD_RUN = /^(\s*[╭┌┏╔]?)([─━═]+)\s/u;

export function emptyMirror(): MirrorHistory {
  return { ...emptyHistory<MirrorLine>(), trimmed: 0 };
}

/** The buffer trimmed `amount` rows off its top. */
export function shiftMirror(history: MirrorHistory, amount: number) {
  shiftHistory(history, amount);
  history.trimmed += amount;
}

/** Forgets everything (a replay re-delivers the session). */
export function resetMirror(history: MirrorHistory) {
  history.chunks = [];
  history.open = [];
  history.end = 0;
  history.droppedLines = 0;
  history.lost = false;
}

/** Characters `rowSpans` produces for the cells left of `col`. */
function charsBefore(line: ReadableLineLike, col: number): number {
  if (typeof line.getCell !== "function") return col;
  let count = 0;
  let cell: ReadableCellLike | undefined;
  for (let x = 0; x < col; x += 1) {
    cell = line.getCell(x, cell);
    if (!cell) return count + (col - x);
    if (cell.getWidth() === 0) continue;
    count += cell.getChars().length || 1;
  }
  return count;
}

/** The spans for characters [start, end) of a run, copied. */
function sliceSpans(spans: readonly ReadableSpan[], start: number, end: number): ReadableSpan[] {
  const out: ReadableSpan[] = [];
  let at = 0;
  for (const span of spans) {
    const from = Math.max(start, at);
    const to = Math.min(end, at + span.text.length);
    if (to > from) out.push({ ...span, text: span.text.slice(from - at, to - at) });
    at += span.text.length;
    if (at >= end) break;
  }
  return out;
}

function capMirrorLine(line: MirrorLine): MirrorLine {
  if (line.text.length <= MAX_MIRROR_LINE) return line;
  const spans = sliceSpans(line.spans, 0, MAX_MIRROR_LINE);
  const marker = `… ${translateNow("mobile.focus.lineTruncated")}`;
  spans.push({ text: marker, className: "d" });
  const cursor = line.cursor !== undefined && line.cursor < MAX_MIRROR_LINE ? line.cursor : undefined;
  return { ...line, text: `${line.text.slice(0, MAX_MIRROR_LINE)}${marker}`, spans, cursor };
}

/** Folds one joined line's width padding and marks its rules. */
function finishLine(key: string, spans: ReadableSpan[], cursor: number | undefined): MirrorLine {
  let text = spanText(spans);
  const trailing = text.length - text.replace(/\s+$/u, "").length;
  if (trailing > 0) {
    trimSpansRight(spans, trailing);
    text = text.slice(0, text.length - trailing);
  }
  const edge = PADDED_RIGHT_EDGE.exec(text);
  if (edge) {
    trimSpansRight(spans, edge[0].length);
    text = text.slice(0, edge.index);
  }
  const line: MirrorLine = { key, text, spans };
  if (text.trim() !== "" && (BORDER_ONLY.test(text) || LABELLED_RULE.test(text))) {
    line.rule = true;
    const lead = LABELLED_RULE.test(text) ? RULE_LEAD_RUN.exec(text) : null;
    if (lead && lead[2].length > RULE_LEAD) {
      const cut = lead[1].length + RULE_LEAD;
      const rest = lead[1].length + lead[2].length;
      line.spans = [...sliceSpans(spans, 0, cut), ...sliceSpans(spans, rest, text.length)];
      line.text = text.slice(0, cut) + text.slice(rest);
    }
    // A rule clipped to one row has no place to show a cursor.
    return line;
  }
  if (cursor !== undefined) {
    const at = Math.max(0, cursor);
    if (at > line.text.length) {
      line.spans = [...line.spans, { text: " ".repeat(at - line.text.length) }];
      line.text = line.text.padEnd(at, " ");
    }
    line.cursor = at;
  }
  return capMirrorLine(line);
}

/**
 * Mirror lines for buffer rows [first, end). `afterText` is the text of the
 * line directly above the range (the log's newest), so a blank run is folded
 * the same across the seam between the log and the live tail; absent, leading
 * blanks are dropped. `keyOffset` is added to the row in each key (`a<row>`).
 */
export function mirrorRange(
  buffer: ReadableBufferLike,
  first: number,
  end: number,
  afterText?: string,
  cursor?: MirrorCursor,
  keyOffset = 0,
): MirrorLine[] {
  const joined: { key: string; spans: ReadableSpan[]; cursor?: number }[] = [];
  let previousRow: ReadableSpan[] | undefined;
  for (let row = first; row < end; row += 1) {
    const bufferLine = buffer.getLine(row);
    if (!bufferLine) {
      previousRow = undefined;
      continue;
    }
    const spans = rowSpans(bufferLine, false, true);
    const previous = joined[joined.length - 1];
    const continues = bufferLine.isWrapped === true && previous !== undefined && previousRow !== undefined
      && !startsOwnRow(previousRow, spans);
    // Copied before the join: `pushSpan` merges into the run it appends to.
    const ownSpans = spans.map((span) => ({ ...span }));
    const target = continues ? previous : { key: `a${row + keyOffset}`, spans: [] as ReadableSpan[] };
    if (cursor && cursor.row === row) target.cursor = spanText(target.spans).length + charsBefore(bufferLine, cursor.col);
    for (const span of ownSpans) pushSpan(target.spans, span);
    if (!continues) joined.push(target);
    previousRow = spans;
  }

  const lines: MirrorLine[] = [];
  for (const entry of joined) {
    const line = finishLine(entry.key, entry.spans, entry.cursor);
    if (line.text === "" && line.cursor === undefined) {
      const previousText = lines.length > 0 ? lines[lines.length - 1].text : afterText ?? "";
      if (previousText !== "") lines.push({ key: `${line.key}b`, text: "", spans: [] });
      continue;
    }
    lines.push(line);
  }
  return lines;
}

const buildMirror = (buffer: ReadableBufferLike, first: number, end: number, afterText?: string) =>
  mirrorRange(buffer, first, end, afterText);

function sameSpans(a: readonly ReadableSpan[], b: readonly ReadableSpan[]) {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index];
    const y = b[index];
    if (x.text !== y.text || x.className !== y.className || x.color !== y.color || x.background !== y.background) return false;
  }
  return true;
}

/** Whether two tails draw the same — what lets an unchanged frame skip a render. */
export function sameMirrorLines(a: readonly MirrorLine[], b: readonly MirrorLine[]) {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index];
    const y = b[index];
    if (x.key !== y.key || x.text !== y.text || x.cursor !== y.cursor || x.rule !== y.rule || !sameSpans(x.spans, y.spans)) return false;
  }
  return true;
}

/**
 * One frame of the mirror. Rows older than the tail window (`tailRows`: the
 * live screen plus a margin) are converted once into the log; only the tail is
 * re-read. Returns `previous` itself when nothing it draws changed.
 *
 * `history` is null when the scrollback's trim event is unavailable: then the
 * last MIRROR_FALLBACK_ROWS rows are read whole each frame, and the view says
 * earlier output is not shown.
 */
export function mirrorFrame(
  buffer: ReadableBufferLike,
  history: MirrorHistory | null,
  tailRows: number,
  cursor: MirrorCursor | undefined,
  previous: MirrorView,
): MirrorView {
  let grew = false;
  let tail: MirrorLine[];
  let dropped: boolean;
  if (history) {
    grew = absorbRows(buffer, history, tailRows, buildMirror);
    tail = mirrorRange(buffer, history.end, buffer.length, lastHistoryText(history), cursor, history.trimmed);
    dropped = history.droppedLines > 0 || history.lost;
  } else {
    const first = Math.max(0, buffer.length - MIRROR_FALLBACK_ROWS);
    tail = mirrorRange(buffer, first, buffer.length, undefined, cursor);
    dropped = first > 0;
  }
  while (tail.length > 0 && tail[tail.length - 1].text === "" && tail[tail.length - 1].cursor === undefined) tail.pop();
  if (!grew && dropped === previous.dropped && sameMirrorLines(tail, previous.tail)) return previous;
  return {
    chunks: grew && history ? [...history.chunks] : previous.chunks,
    open: grew && history ? history.open : previous.open,
    tail,
    dropped,
  };
}

/** Whether the terminal hides its cursor (DECTCEM), read off xterm's internal
 * core service — there is no public API for it. Unknown reads as shown. */
export function cursorHidden(term: object): boolean {
  const hidden = (term as { _core?: { coreService?: { isCursorHidden?: unknown } } })._core?.coreService?.isCursorHidden;
  return hidden === true;
}

