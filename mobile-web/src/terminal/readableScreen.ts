/**
 * Turns xterm's emulated screen into a readable, phone-width rendering of the
 * *same* session — colours, emphasis and all.
 *
 * This deliberately replaces the earlier semantic parser, which classified each
 * line by regex into prompt/tool/success/warning/error cards. That parser was
 * guessing: it turned a numbered list inside an ordinary answer into an
 * "approval dialog" with buttons that injected keystrokes, split a tool call
 * from its own result, and threw away the colour the program had already sent.
 *
 * Here nothing is inferred. Style comes from the cells the program actually
 * wrote, and the only thing dropped is box-drawing decoration — announced
 * whenever earlier output is left out.
 */

import { translateNow } from "../../../src/lib/i18n";

export interface ReadableSpan {
  text: string;
  /** Space-separated attribute classes (`b`, `i`, `u`, `d`, `s`). */
  className?: string;
  color?: string;
  background?: string;
}

export interface ReadableLine {
  /** Stable across frames: the absolute buffer row the logical line starts at. */
  key: string;
  text: string;
  spans: ReadableSpan[];
  /** Original labelled rule, for detecting the input frame after stripping it. */
  frameText?: string;
  /** Columns the left frame edge (`LEFT_EDGE`) took off the front of `text`.
   * A reader that goes by screen column — a dialog drawn over a box whose `┃`
   * sits a few columns in — puts them back; everything else reads the text. */
  edge?: number;
  /** A frame-only row was dropped right above this line. No paragraph break
   * stands in for it, so this is what still says the program drew a divider
   * here (`selectPrompt`'s heading stops at one). */
  afterRule?: boolean;
  /** …and that row was a dashed rule (`╌╌╌`): Claude Code fences the thing a
   * permission dialog asks about with those, inside the dialog's solid top
   * rule, so a block under one is the dialog's own, not the output above it. */
  afterFence?: boolean;
}

export interface ReadableScreen {
  lines: ReadableLine[];
  /** Whether output above the first rendered line exists but is not shown. */
  clipped: boolean;
}

export interface ReadableCellLike {
  getChars(): string;
  getWidth(): number;
  isBold(): number;
  isItalic(): number;
  isDim(): number;
  isUnderline(): number;
  isStrikethrough(): number;
  isInverse(): number;
  isInvisible(): number;
  isFgDefault(): boolean;
  isBgDefault(): boolean;
  isFgPalette(): boolean;
  isBgPalette(): boolean;
  isFgRGB(): boolean;
  isBgRGB(): boolean;
  getFgColor(): number;
  getBgColor(): number;
}

export interface ReadableLineLike {
  readonly isWrapped?: boolean;
  readonly length?: number;
  translateToString(trimRight?: boolean): string;
  getCell?(x: number, cell?: ReadableCellLike): ReadableCellLike | undefined;
}

export interface ReadableBufferLike {
  readonly length: number;
  readonly baseY?: number;
  readonly cursorX?: number;
  readonly cursorY?: number;
  getLine(row: number): ReadableLineLike | undefined;
}

/** Rows read off the end of the buffer. Bounds the per-frame cost on a phone. */
export const MAX_ROWS = 1_200;
/** Logical lines kept after joining and blank-collapsing. */
export const MAX_LINES = 400;
/** A single logical line longer than this is clipped, with a marker. */
const MAX_LINE = 4_000;

/** The default foreground/background of the phone terminal theme. Needed to
 * resolve `inverse` on a cell that is otherwise using terminal defaults. */
const DEFAULT_FG = "#e7e9f2";
const DEFAULT_BG = "#0b0d13";

/** The 16 ANSI colours, tuned for the dark reading background rather than for
 * a white terminal: the dim variants of blue and black stay legible. */
const BASE_16 = [
  "#3f4453", "#ed7180", "#55d187", "#f4c95d", "#7aa9f7", "#c39bf5", "#62d0d4", "#c8cdda",
  "#5b6273", "#ff97a2", "#7ce4a8", "#ffdd8a", "#9dc2ff", "#d9bbff", "#8fe6e8", "#f2f4fb",
];

const CUBE = [0, 95, 135, 175, 215, 255];

/** xterm's 256-colour palette: 16 base colours, a 6×6×6 cube, a 24-step ramp. */
function paletteColor(index: number) {
  if (index < 16) return BASE_16[index];
  if (index < 232) {
    const offset = index - 16;
    const r = CUBE[Math.floor(offset / 36) % 6];
    const g = CUBE[Math.floor(offset / 6) % 6];
    const b = CUBE[offset % 6];
    return `rgb(${r},${g},${b})`;
  }
  const level = 8 + (index - 232) * 10;
  return `rgb(${level},${level},${level})`;
}

function rgbColor(packed: number) {
  return `rgb(${(packed >> 16) & 0xff},${(packed >> 8) & 0xff},${packed & 0xff})`;
}

function cellColor(cell: ReadableCellLike, layer: "fg" | "bg") {
  const isDefault = layer === "fg" ? cell.isFgDefault() : cell.isBgDefault();
  if (isDefault) return undefined;
  const isPalette = layer === "fg" ? cell.isFgPalette() : cell.isBgPalette();
  const value = layer === "fg" ? cell.getFgColor() : cell.getBgColor();
  if (isPalette) return paletteColor(value);
  const isRGB = layer === "fg" ? cell.isFgRGB() : cell.isBgRGB();
  return isRGB ? rgbColor(value) : undefined;
}

function styleOf(cell: ReadableCellLike): Omit<ReadableSpan, "text"> {
  let color = cellColor(cell, "fg");
  let background = cellColor(cell, "bg");
  if (cell.isInverse()) {
    const fg = color ?? DEFAULT_FG;
    const bg = background ?? DEFAULT_BG;
    color = bg;
    background = fg;
  }
  const classes: string[] = [];
  if (cell.isBold()) classes.push("b");
  if (cell.isItalic()) classes.push("i");
  if (cell.isUnderline()) classes.push("u");
  if (cell.isDim()) classes.push("d");
  if (cell.isStrikethrough()) classes.push("s");
  return {
    className: classes.length ? classes.join(" ") : undefined,
    color,
    background,
  };
}

function sameStyle(a: Omit<ReadableSpan, "text">, b: Omit<ReadableSpan, "text">) {
  return a.className === b.className && a.color === b.color && a.background === b.background;
}

/** Everything an agent draws its frames with. A line made only of these is
 * decoration, and on a phone it reflows into nonsense. */
export const BORDER_ONLY = /^[\s─-╿▀-▟―—]+$/u;
/** A leading/trailing frame edge around real content on the same row.
 *
 * The left edge is bounded to the first few columns on purpose. A bar deeper
 * than that is not this row's frame: it is one drawn beside or behind the
 * content — OpenCode's full TUI paints its centred dialogs over the composer
 * box, so each dialog row carries the box's `┃` at column 70 with the dialog's
 * own text 12 columns further right. Stripping `^\s*┃\s?` there took the whole
 * indent with it, which dropped those rows out of column with the rest of the
 * dialog (and glued the box's own bleed-through onto them). Left in place the
 * bar costs one glyph and every column downstream still lines up. */
const LEFT_EDGE = /^ {0,7}[│┃┆┇┊┋]\s?/u;
const RIGHT_EDGE = /\s*[│┃┆┇┊┋]\s*$/u;
/** Labelled horizontal rules (e.g. `─ Worked for 2m ─────`). Keeping their
 * desktop-width strokes makes one divider wrap into many bright phone rows.
 * Require strokes on both sides; ordinary dashes in prose/code stay intact. */
export const LABELLED_RULE = /^\s*[╭┌┏╔]?[─━═]+\s+\S.*?\s+[─━═]+[╮┐┓╗]?\s*$/u;
const RULE_LEFT = /^\s*[╭┌┏╔]?[─━═]+\s+/u;
const RULE_RIGHT = /\s+[─━═]+[╮┐┓╗]?\s*$/u;
/** Claude Code's dialog edge (`▔`) with a session notice drawn into it —
 * `▔▔▔ ● high · /effort ▔`, `▔▔▔ tmux detected · … ▔` (2.1.322, more often
 * from 2.1.323). The edge is still the dialog's top: kept as text it glued the
 * heading under it onto the notice and the `/model` sheet went untitled. It
 * reads as the bare edge does, the notice dropped with it. A notice too long
 * for the pane takes the whole row, cut with `…`, and leaves the edge its last
 * stroke only (80 columns, 2.1.323 and 2.1.325):
 * ` tmux focus-events off · add … and rea… ▔`. */
const LABELLED_DIALOG_EDGE = /^\s*(?:▔{3,}\s+)?\S.*?\s+▔+\s*$/u;
/** How a rule goes on when it really did wrap: more of its strokes. */
const RULE_CONTINUES = /^[─━═▔]/u;
/** A rule drawn in dashes (`╌`, `┄`, `┈`, light or heavy), not a solid one. */
const DASHED_RULE = /^\s*[╌╍┄┅┈┉]{3,}\s*$/u;
/** How a row ends that its program filled with blanks: text that really ran
 * over the edge leaves one blank there at most. */
const PADDED_END = / {2,}$/u;

/** Whether a wrapped row is a row of its own all the same: one that does not go
 * on with the rule filling the row above. A rule drawn to the last column leaves
 * the next row to the terminal's own wrap when no line break is sent, so xterm
 * marks that row wrapped; joined, Claude Code's input line and mode row vanished
 * into its frame, and the Reader took the idle box for a screen it cannot read
 * (`ReaderLive.stray`). Windows' ConPTY does the same to every row of a TUI's
 * footer, sending each padded to the last column with no line break between
 * them (OpenCode 2.2.0): a padded row was finished, whatever follows it. */
export function startsOwnRow(above: ReadableSpan[], spans: ReadableSpan[]) {
  const text = spanText(above);
  if (PADDED_END.test(text)) return true;
  return text.trim() !== ""
    && (BORDER_ONLY.test(text) || LABELLED_RULE.test(text) || LABELLED_DIALOG_EDGE.test(text))
    && !RULE_CONTINUES.test(spanText(spans));
}

/** Drops `count` characters from the front of a span run, in place. */
export function trimSpansLeft(spans: ReadableSpan[], count: number) {
  let remaining = count;
  while (remaining > 0 && spans.length > 0) {
    const span = spans[0];
    if (span.text.length <= remaining) {
      remaining -= span.text.length;
      spans.shift();
    } else {
      span.text = span.text.slice(remaining);
      remaining = 0;
    }
  }
}

/** Drops `count` characters from the end of a span run, in place. */
export function trimSpansRight(spans: ReadableSpan[], count: number) {
  let remaining = count;
  while (remaining > 0 && spans.length > 0) {
    const span = spans[spans.length - 1];
    if (span.text.length <= remaining) {
      remaining -= span.text.length;
      spans.pop();
    } else {
      span.text = span.text.slice(0, span.text.length - remaining);
      remaining = 0;
    }
  }
}

export function pushSpan(spans: ReadableSpan[], span: ReadableSpan) {
  const previous = spans[spans.length - 1];
  if (previous && sameStyle(previous, span)) previous.text += span.text;
  else spans.push(span);
}

/** The eight one-dot braille cells. Codex (0.155) scatters them around its
 * composer as an animated sparkle, a new pattern every repaint — over the
 * blank rows, and on the input line itself (`›⠁Ask Codex…`), where one next to
 * the marker hid the input box from `statusLine`, so the frame cut and the
 * facts flipped with every frame. No spinner or text is made of lone dots, so
 * each is read as the blank cell it decorates; denser braille (spinners,
 * plots) is kept. */
const SPARKLE = /[\u2801\u2802\u2804\u2808\u2810\u2820\u2840\u2880]/gu;
const SPARKLE_CELL = /^[\u2801\u2802\u2804\u2808\u2810\u2820\u2840\u2880]$/u;

/** How a screen is read. `plain` skips the per-cell style walk and reads each
 * row as one unstyled span off `translateToString` — for a caller that only
 * wants the words (the status line, a `/status` card, the mode marks), where
 * walking every cell of every row several times a second was the cost. A
 * reader that tells a highlighted row from a plain one (a select prompt's
 * current option, a prompt echo's painted background) must keep the styles. */
export interface ReadableOptions {
  plain?: boolean;
}

/** One buffer row as styled spans, padding included.
 *
 * Trailing blanks are *not* dropped here: a row that continues on the next one
 * can legitimately end in a space, and trimming it per row glued the last word
 * of one row to the first of the next ("come from" + "the session" read as
 * "come fromthe session"). The trim happens once the logical line is complete.
 */
export function rowSpans(line: ReadableLineLike, plain: boolean, writtenOnly = false): ReadableSpan[] {
  if (plain || typeof line.getCell !== "function") {
    const plain = line.translateToString().replace(SPARKLE, " ");
    return plain ? [{ text: plain }] : [];
  }
  const spans: ReadableSpan[] = [];
  const width = line.length ?? line.translateToString().length;
  // `writtenOnly` walks the cells only as far as the program wrote and pads
  // the rest as plain blanks (the same text): a desktop-width row is mostly
  // padding, and Terminal view's mirror converts a whole scrollback the first
  // time it opens. `translateToString(true)` stops at the last written cell
  // and gives one character per cell this walk would.
  const written = writtenOnly ? line.translateToString(true).length : Number.POSITIVE_INFINITY;
  let produced = 0;
  let cell: ReadableCellLike | undefined;
  let x = 0;
  for (; x < width && produced < written; x += 1) {
    cell = line.getCell(x, cell);
    if (!cell) break;
    // Width 0 is the trailing half of a wide glyph, already carried by the
    // cell before it.
    if (cell.getWidth() === 0) continue;
    const chars = cell.isInvisible() ? " ".repeat(cell.getChars().length || 1) : cell.getChars() || " ";
    produced += chars.length;
    // A sparkle takes no style either: a coloured blank would still be a span.
    if (SPARKLE_CELL.test(chars)) {
      pushSpan(spans, { text: " " });
      continue;
    }
    pushSpan(spans, { text: chars, ...styleOf(cell) });
  }
  if (writtenOnly && x < width) pushSpan(spans, { text: " ".repeat(width - x) });
  return spans;
}

/** Drops the blank cells a row is padded to the window width with. A styled
 * background would otherwise stretch a highlight across the whole screen. */
function trimTrailing(spans: ReadableSpan[]) {
  const text = spanText(spans);
  const trailing = text.length - text.replace(/\s+$/u, "").length;
  if (trailing > 0) trimSpansRight(spans, trailing);
  return spans;
}

export function spanText(spans: ReadableSpan[]) {
  return spans.map((span) => span.text).join("");
}

/** Strips the frame an agent draws around its input box and dialogs. This is
 * decoration removal, not content filtering: a row that also carries text keeps
 * the text, a row made only of frame is `"border"`, and an empty row is
 * `"blank"` — the two are not the same, because a dropped border must not open
 * a paragraph break where the program drew none. */
function undecorate(spans: ReadableSpan[]): { spans: ReadableSpan[]; edge: number } | "blank" | "border" {
  const text = spanText(spans);
  if (!text.trim()) return "blank";
  if (BORDER_ONLY.test(text) || LABELLED_DIALOG_EDGE.test(text)) return "border";
  const left = LEFT_EDGE.exec(text);
  if (left) trimSpansLeft(spans, left[0].length);
  const right = RIGHT_EDGE.exec(spanText(spans));
  if (right) trimSpansRight(spans, right[0].length);
  return spans.length ? { spans, edge: left ? left[0].length : 0 } : "blank";
}

/** A rule that runs to the end of its row, with a gutter of blanks before it —
 * the edge of a panel drawn beside the conversation rather than across it. */
const SIDE_RULE = /(?:^|\s{2})[─━]{12,}$/u;
/** A rule starting left of this is the screen's own, not a side panel's. */
const MIN_SIDE_COLUMN = 24;
/** Fewer rows than this are too few to tell a panel's divider from a table's
 * column. */
const MIN_DIVIDER_ROWS = 8;
/** How far from its column a row's divider may sit: each wide glyph left of it
 * is one character on two cells (earlier), each astral one two characters on
 * one cell (later). */
const DIVIDER_SLACK = 4;
/** Consecutive rows the divider may be missing from before the pane is taken
 * to end there: a row caught mid-repaint lacks it. */
const DIVIDER_GAP = 3;

/** Where `text` carries the divider found at `column`: the index of its `│`
 * nearest that column, or -1. */
function dividerAt(text: string, column: number): number {
  for (let offset = 0; offset <= DIVIDER_SLACK; offset += 1) {
    if (text[column - offset] === "│") return column - offset;
    if (offset > 0 && text[column + offset] === "│") return column + offset;
  }
  return -1;
}

/** A stroke a full-width rule is drawn with at the divider's column: the
 * input box's top edge (`─`), a dialog's (`▔`). A junction (`┴`) there is a
 * table's bottom, whose column the bar was. */
const RULE_STROKE = /^[─━═▔]$/u;

/** Whether `below` is a rule drawn across the divider at `column` — the top
 * edge of something the screen draws under the pane at full width, so it
 * starts where the screen's own rules do (`MIN_SIDE_COLUMN`). A box's bottom
 * edge only spans the box: Claude Code's question previews are framed in a
 * panel beside the answers, and a preview that draws boxes of its own put its
 * inner `│` on the panel's `└──┘` — read as the pane's divider, it cut the
 * panel off every row, the wrapped label beside it no longer read as one, and
 * the question stayed a read-only card. */
function ruleAcross(below: string | undefined, column: number): boolean {
  return below !== undefined && BORDER_ONLY.test(below) && below.length > column + 1 && RULE_STROKE.test(below[column])
    && below.search(/\S/u) < MIN_SIDE_COLUMN;
}

/**
 * The divider drawn down the screen beside the conversation — its column and
 * the rows it runs from and to — or null. Claude Code's fullscreen renderer
 * opens its diff panel (`/diff`) as a pane right of a `│`, with no gutter
 * before it — a dialog's question can run up to the divider itself. 2.1.292
 * ran it through every row, the input box and the footer included; 2.1.318
 * stops it on the row above the input box's top edge (or a dialog's `▔`),
 * and draws the box, footer and dialogs under it across the whole screen. A
 * table's columns end in a junction, never on a rule running past them, and
 * never cross the input frame, so a bar that reaches the last row or such a
 * rule is the pane's.
 *
 * Read upwards from that bottom, not over every row read: the rows above the
 * screen (the phone's replayed tmux history) were printed before the pane
 * opened, and a row caught mid-repaint lacks the bar — either one left the
 * whole pane uncut, its diff glued into an agent's question.
 */
function dividerColumn(texts: readonly string[]): { column: number; top: number; bottom: number } | null {
  let last = texts.length - 1;
  while (last >= 0 && texts[last].trim() === "") last -= 1;
  if (last + 1 < MIN_DIVIDER_ROWS) return null;
  for (let bottom = last; bottom + 1 >= MIN_DIVIDER_ROWS; bottom -= 1) {
    const row = texts[bottom];
    let best: { column: number; top: number; hits: number } | null = null;
    for (let column = row.indexOf("│", MIN_SIDE_COLUMN); column >= 0; column = row.indexOf("│", column + 1)) {
      if (bottom < last && !ruleAcross(texts[bottom + 1], column)) continue;
      let hits = 0;
      let top = bottom;
      for (let above = bottom, gap = 0; above >= 0 && gap <= DIVIDER_GAP; above -= 1) {
        if (dividerAt(texts[above], column) >= 0) {
          hits += 1;
          top = above;
          gap = 0;
        } else gap += 1;
      }
      if (hits >= MIN_DIVIDER_ROWS && (!best || hits > best.hits)) best = { column, top, hits };
    }
    if (best) return { column: best.column, top: best.top, bottom };
  }
  return null;
}

/**
 * Cuts a side panel off the rows it shares with the conversation, in place.
 * Claude Code can draw a diff view to the right of its transcript in the same
 * terminal rows; read whole, each such row was a line of the answer glued to a
 * line of the diff, and the chat layout put the diff into the prompt bubble
 * beside it. The panel is found by its own rules — at least two that start at
 * the same column and run to the end of the row — and cut from the block of
 * rows around them that keep a blank gutter before that column, so the input
 * frame and a full-width row printed before the panel opened stay whole.
 * Columns are counted in characters: a wide glyph left of the panel shifts
 * that row's cut by one.
 *
 * The fullscreen renderer's pane is fenced by a divider instead
 * (`dividerColumn`), and every row it runs through is cut at it — a row
 * missing the bar at its column too: read whole, the pane's file header, rules
 * and "New file not yet staged" ran into an agent's question, and cut off its
 * options' notes.
 */
function cutSidePanel(rows: ReadableSpan[][]) {
  const texts = rows.map((spans) => spanText(spans).replace(/\s+$/u, ""));
  const divider = dividerColumn(texts);
  if (divider) {
    for (let index = divider.top; index <= divider.bottom; index += 1) {
      const at = dividerAt(texts[index], divider.column);
      const cut = at >= 0 ? at : Math.min(divider.column, texts[index].length);
      trimSpansRight(rows[index], spanText(rows[index]).length - cut);
    }
    return;
  }
  const byColumn = new Map<number, number[]>();
  texts.forEach((text, index) => {
    const match = SIDE_RULE.exec(text);
    if (!match) return;
    const column = match.index + match[0].length - match[0].trimStart().length;
    if (column >= MIN_SIDE_COLUMN) byColumn.set(column, [...(byColumn.get(column) ?? []), index]);
  });
  let column = -1;
  let ruleRows: number[] = [];
  byColumn.forEach((indexes, candidate) => {
    if (indexes.length >= 2 && indexes.length > ruleRows.length) {
      column = candidate;
      ruleRows = indexes;
    }
  });
  if (column < 0) return;
  const gutter = (text: string) => text.length <= column - 2 || text.slice(column - 2, column) === "  ";
  let top = ruleRows[0];
  while (top > 0 && gutter(texts[top - 1])) top -= 1;
  let bottom = ruleRows[ruleRows.length - 1];
  while (bottom < texts.length - 1 && gutter(texts[bottom + 1])) bottom += 1;
  for (let index = top; index <= bottom; index += 1) {
    const width = spanText(rows[index]).length;
    if (width > column) trimSpansRight(rows[index], width - column);
  }
}

function capLine(line: ReadableLine): ReadableLine {
  if (line.text.length <= MAX_LINE) return line;
  const spans = line.spans.slice();
  trimSpansRight(spans, line.text.length - MAX_LINE);
  const marker = `… ${translateNow("mobile.focus.lineTruncated")}`;
  spans.push({ text: marker, className: "d" });
  return { ...line, text: `${line.text.slice(0, MAX_LINE)}${marker}`, spans };
}

/**
 * Builds readable lines for buffer rows [first, end). Physical rows that xterm
 * wrapped are rejoined into the logical line the program emitted, so the phone
 * re-wraps at *its* width instead of showing the desktop tmux window's column
 * count as hard breaks.
 *
 * `afterText` is the text of the rendered line directly above this range. Blank
 * collapsing needs it at the seam: when the ranges above and below are built in
 * separate passes (the lazy history and the live tail), a paragraph break at
 * the start of this range survives exactly when the line above it holds text —
 * the same result one pass over both would produce. Absent or blank, leading
 * blanks are dropped, which is also how the whole-screen build never opens
 * with one.
 */
export function readableRange(
  buffer: ReadableBufferLike,
  first: number,
  end: number,
  afterText?: string,
  options: ReadableOptions = {},
): ReadableLine[] {
  const plain = options.plain === true;
  const joined: ReadableLine[] = [];
  const physical: { row: number; wrapped: boolean; spans: ReadableSpan[] }[] = [];
  for (let row = first; row < end; row += 1) {
    const bufferLine = buffer.getLine(row);
    if (bufferLine) physical.push({ row, wrapped: bufferLine.isWrapped === true, spans: rowSpans(bufferLine, plain) });
  }
  cutSidePanel(physical.map((entry) => entry.spans));

  physical.forEach(({ row, wrapped, spans }, index) => {
    const previous = joined[joined.length - 1];
    if (wrapped && previous && !startsOwnRow(physical[index - 1].spans, spans)) {
      // A wrapped continuation belongs to the line above it: join first, and
      // let the trim and the frame stripping run over the completed line.
      spans.forEach((span) => pushSpan(previous.spans, span));
      return;
    }
    joined.push({ key: `r${row}`, text: "", spans });
  });
  joined.forEach((line) => { line.text = spanText(trimTrailing(line.spans)); });

  const lines: ReadableLine[] = [];
  let ruled = false;
  let fenced = false;
  for (const line of joined) {
    const undecorated = undecorate(line.spans);
    if (undecorated === "border") {
      ruled = true;
      fenced = DASHED_RULE.test(line.text);
      continue;
    }
    const afterRule = ruled;
    const afterFence = fenced;
    ruled = false;
    fenced = false;
    if (undecorated === "blank") {
      // Collapse a run of blank rows — a repainting TUI leaves plenty — into a
      // single paragraph break, and never open the range with one unless the
      // caller says real text stands directly above it.
      const previousText = lines.length > 0 ? lines[lines.length - 1].text : afterText ?? "";
      if (previousText !== "") {
        lines.push({ key: `${line.key}b`, text: "", spans: [] });
      }
      continue;
    }
    const { spans, edge } = undecorated;
    const text = spanText(spans);
    if (LABELLED_RULE.test(text)) {
      trimSpansRight(spans, RULE_RIGHT.exec(text)![0].length);
      trimSpansLeft(spans, RULE_LEFT.exec(text)![0].length);
      lines.push(capLine({ key: line.key, text: spanText(spans), spans, frameText: text, ...(afterRule && { afterRule }), ...(afterFence && { afterFence }) }));
    } else {
      lines.push(capLine({ key: line.key, text, spans, ...(afterRule && { afterRule }), ...(afterFence && { afterFence }), ...(edge > 0 && { edge }) }));
    }
  }
  return lines;
}

/**
 * Builds the bounded reading view: the last `maxRows` rows of the buffer,
 * capped to MAX_LINES logical lines. The fallback shape — the lazy history in
 * `readableHistory.ts` extends the same rendering backwards without the caps.
 */
export function readableScreen(buffer: ReadableBufferLike, maxRows = MAX_ROWS, options: ReadableOptions = {}): ReadableScreen {
  const first = Math.max(0, buffer.length - maxRows);
  let clipped = first > 0;
  const lines = readableRange(buffer, first, buffer.length, undefined, options);
  while (lines.length > 0 && lines[lines.length - 1].text === "") lines.pop();

  if (lines.length > MAX_LINES) clipped = true;
  return { lines: lines.slice(-MAX_LINES), clipped };
}

/**
 * The same lines without the indent they all share. A TUI draws a dialog's
 * question two or four columns in, under its frame; a caller that shows that
 * text as its own — the phone's question heading, where the rows below it are
 * already a list of its own — wants it flush against the rest of its layout.
 * Blank lines neither count towards the shared indent nor lose anything.
 */
export function dedentLines(lines: readonly ReadableLine[]): ReadableLine[] {
  let indent = Number.POSITIVE_INFINITY;
  for (const line of lines) {
    if (!line.text.trim()) continue;
    indent = Math.min(indent, line.text.length - line.text.trimStart().length);
  }
  if (!Number.isFinite(indent) || indent <= 0) return [...lines];
  return lines.map((line) => {
    if (!line.text.trim()) return line;
    const spans = line.spans.map((span) => ({ ...span }));
    trimSpansLeft(spans, indent);
    return { ...line, text: line.text.slice(indent), spans };
  });
}

/** A row that opens something of its own rather than continuing a sentence: a
 * list item, an agent's message or tool marker, a quote, a frame. */
const BLOCK_OPENER = /^\s*(?:(?:[-*+•●⏺⎿>›❯☐☒☑✔✓]|\d{1,3}[.)])\s|[│┃┆┌┏╭╔└┗╰╚├┣─━═])/u;

/**
 * The same lines with a TUI's own word wrap undone, so the phone re-wraps the
 * prose at *its* width. Claude Code lays its text out itself and prints every
 * row as a line of its own, so xterm never marks one as a continuation
 * (`readableRange` rejoins only those) and a dialog's question arrived as the
 * pane's column count in hard breaks — re-wrapped again at phone width into
 * ragged half-lines.
 *
 * The wrap width is not printed anywhere, so it is read off the block: no row
 * is wider than it, and a greedy wrap breaks a row only when the next word
 * would not have fitted after it. A row that ends with room to spare for that
 * word, measured against the widest row, was broken on purpose and stays
 * broken. Blank rows and rows that open a block of their own never join. Only
 * for text known to be prose — a diff or a table would be read as wrapped.
 */
export function joinProseWraps(lines: readonly ReadableLine[]): ReadableLine[] {
  let width = 0;
  for (const line of lines) width = Math.max(width, line.text.trimEnd().length);
  const out: ReadableLine[] = [];
  /** The last *physical* row appended — what the wrap measured — not the line
   * it has been joined onto. */
  let physical = "";
  for (const line of lines) {
    const previous = out[out.length - 1];
    const before = physical.trimEnd();
    physical = line.text;
    const rest = line.text.trimStart();
    const word = /^\S+/u.exec(rest)?.[0] ?? "";
    const wrapped = previous !== undefined && before !== "" && rest !== ""
      && !BLOCK_OPENER.test(line.text) && before.length + 1 + word.length > width;
    if (!wrapped) {
      out.push({ ...line });
      continue;
    }
    const spans = line.spans.map((span) => ({ ...span }));
    trimSpansLeft(spans, line.text.length - rest.length);
    const head = previous.text.trimEnd();
    const headSpans = previous.spans.map((span) => ({ ...span }));
    trimSpansRight(headSpans, previous.text.length - head.length);
    // A row that is one word filling the width is a word too long for it —
    // a path, broken mid-word (Claude Code's folder-trust question) — and is
    // rejoined without a space.
    const glue = before.length >= width && !/\s/u.test(before.trim()) ? [] : [{ text: " " }];
    out[out.length - 1] = {
      ...previous,
      text: `${head}${glue.length ? " " : ""}${rest}`,
      spans: [...headSpans, ...glue, ...spans],
    };
  }
  return out;
}

/** The plain text of what the reading view is showing, for Copy. */
export function readableText(lines: readonly ReadableLine[]) {
  return lines.map((line) => line.text).join("\n");
}
