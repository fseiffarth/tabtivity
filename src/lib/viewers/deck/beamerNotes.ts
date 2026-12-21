/**
 * Beamer `\note{…}` → the deck's speaker notes (`Slide.notes`).
 *
 * A Beamer author keeps their notes in the source, next to the frame they
 * belong to. Those notes never reach the PDF the deck sits on (unless the
 * author turned on `show notes`, which prints them as extra pages), so the
 * presenter could not show them. This module reads them out of the `.tex` and
 * says which base page each belongs to; the deck view copies them in on the
 * author's click.
 *
 * Frame → page goes through SyncTeX (`BasePage.lines`, the main file's lines
 * behind each page), never through counting frames: a frame with `\pause`
 * emits several pages, and only the map knows how many. A page belongs to the
 * frame most of its lines fall inside; the k-th such page is the frame's k-th
 * overlay, which is what a note's overlay spec (`\note<2>{…}`) counts.
 *
 * Beamer's own rules followed here: a note without a spec shows on every slide
 * of its frame; `\note[item]{…}` adds a bullet; a `\note` outside any frame
 * belongs to the frame before it, after its last slide. Pure, no DOM.
 */

import type { Deck } from "./model";

/** The overlay slides a note's spec names: the listed ones, plus every one
 *  from `from` on when the spec has an open range (`3-`). */
export interface OverlaySet {
  slides: number[];
  from: number | null;
}

export interface BeamerNote {
  /** Which slides of its frame it shows on: `null` = every one, `"last"` = the
   *  final one only (a note placed after the frame). */
  on: OverlaySet | null | "last";
  text: string;
}

export interface BeamerFrame {
  /** 1-based source lines of `\begin{frame}` and `\end{frame}`. */
  start: number;
  end: number;
  notes: BeamerNote[];
}

/** Drop `%` comments, keeping every newline so line numbers stay the source's. */
function stripComments(tex: string): string {
  return tex.replace(/(^|[^\\])((?:\\\\)*)%[^\n]*/g, "$1$2");
}

/** Index of the brace closing the `{` at `open`, or -1. */
function closeBrace(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i += 1) {
    const c = s[i];
    if (c === "\\") {
      i += 1;
      continue;
    }
    if (c === "{") depth += 1;
    else if (c === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Parse an overlay spec (`2`, `2-`, `-3`, `1,3-4`) into the slides it names.
 * `null` for anything this does not understand (`+-`, `beamer|2`, `.`): the
 * note then shows on every slide of its frame, which hides nothing.
 */
export function parseOverlaySpec(spec: string): OverlaySet | null {
  const parts = spec.replace(/\s+/g, "").split(",").filter(Boolean);
  if (parts.length === 0) return null;
  const listed = new Set<number>();
  let from: number | null = null;
  const range = (a: number, b: number) => {
    for (let i = a; i <= Math.min(b, a + 200); i += 1) listed.add(i);
  };
  for (const p of parts) {
    let m: RegExpMatchArray | null;
    if ((m = p.match(/^(\d+)$/))) listed.add(Number(m[1]));
    else if ((m = p.match(/^(\d+)-(\d+)$/))) range(Number(m[1]), Number(m[2]));
    else if ((m = p.match(/^-(\d+)$/))) range(1, Number(m[1]));
    else if ((m = p.match(/^(\d+)-$/))) from = Math.min(from ?? Infinity, Number(m[1]));
    else return null;
  }
  return { slides: [...listed].sort((a, b) => a - b), from };
}

/** Does `note` show on the k-th (1-based) of `total` slides of its frame? */
function showsOn(note: BeamerNote, k: number, total: number): boolean {
  if (note.on === null) return true;
  if (note.on === "last") return k === total;
  return note.on.slides.includes(k) || (note.on.from != null && k >= note.on.from);
}

const SYMBOLS: Record<string, string> = {
  ldots: "…",
  dots: "…",
  textellipsis: "…",
  LaTeX: "LaTeX",
  TeX: "TeX",
  textendash: "–",
  textemdash: "—",
  textbullet: "•",
  quad: " ",
  qquad: " ",
  newline: "\n",
  par: "\n",
};

/**
 * Beamer note text → plain text for the notes panel. Not a TeX engine: lists
 * become bullet lines, `\\` a line break, formatting commands keep their
 * argument, `\href{url}{text}` keeps the text, other commands go.
 */
export function latexToPlain(src: string): string {
  let s = stripComments(src);
  // Numbered lists first, so their items get numbers rather than bullets.
  s = s.replace(/\\begin\s*\{enumerate\}([\s\S]*?)\\end\s*\{enumerate\}/g, (_m, body: string) => {
    let n = 0;
    return `\n${body.replace(/\\item\b\s*(?:\[[^\]]*\])?/g, () => `\n${(n += 1)}. `)}\n`;
  });
  s = s
    .replace(/\\item\b\s*\[([^\]]*)\]/g, "\n$1 ")
    .replace(/\\item\b\s*/g, "\n• ")
    .replace(/\\(?:begin|end)\s*\{[^}]*\}(?:\[[^\]]*\])?/g, "\n")
    .replace(/\\\\(?:\s*\[[^\]]*\])?/g, "\n")
    .replace(/\\href\s*\{[^}]*\}/g, "")
    .replace(/\\([%&$#_{}])/g, "\u0000$1")
    .replace(/\\[,;:! ]/g, " ")
    .replace(/---/g, "—")
    .replace(/--/g, "–")
    .replace(/~/g, " ")
    .replace(/\\([A-Za-z]+)\*?/g, (_m, name: string) => SYMBOLS[name] ?? "\u0001")
    // A dropped command's overlay spec / optional argument (`\alert<2>`,
    // `\includegraphics[width=…]`) goes with it.
    .replace(/\u0001\s*(?:<[^>]*>)?\s*(?:\[[^\]]*\])?/g, "")
    .replace(/[{}$]/g, "")
    .replace(/\u0000/g, "");
  return s
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Every frame of `tex` with its notes, in source order. */
export function parseBeamerNotes(tex: string): BeamerFrame[] {
  const s = stripComments(tex);
  // 1-based line of each offset, by counting newlines up to it.
  const lineStarts: number[] = [0];
  for (let i = 0; i < s.length; i += 1) if (s[i] === "\n") lineStarts.push(i + 1);
  const lineAt = (off: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= off) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };

  const frames: BeamerFrame[] = [];
  let open: BeamerFrame | null = null;
  const token = /\\begin\s*\{frame\}|\\end\s*\{frame\}|\\note(?![A-Za-z])/g;
  let m: RegExpExecArray | null;
  while ((m = token.exec(s))) {
    const word = m[0];
    if (word.startsWith("\\begin")) {
      open = { start: lineAt(m.index), end: lineAt(m.index), notes: [] };
      frames.push(open);
      continue;
    }
    if (word.startsWith("\\end")) {
      if (open) open.end = lineAt(m.index);
      open = null;
      continue;
    }
    // \note — then a spec and options in either order, then the text.
    let i = m.index + word.length;
    let spec: string | null = null;
    let options = "";
    for (;;) {
      while (i < s.length && /\s/.test(s[i])) i += 1;
      if (s[i] === "<") {
        const close = s.indexOf(">", i);
        if (close < 0) break;
        spec = s.slice(i + 1, close);
        i = close + 1;
      } else if (s[i] === "[") {
        const close = s.indexOf("]", i);
        if (close < 0) break;
        options = s.slice(i + 1, close);
        i = close + 1;
      } else break;
    }
    if (s[i] !== "{") continue;
    const close = closeBrace(s, i);
    if (close < 0) break;
    token.lastIndex = close + 1;
    let text = latexToPlain(s.slice(i + 1, close));
    if (!text) continue;
    if (/\bitem\b/.test(options)) text = `• ${text}`;

    const target = open ?? frames[frames.length - 1];
    if (!target) continue; // a note before any frame has no slide to go on
    const on: BeamerNote["on"] = open ? (spec != null ? parseOverlaySpec(spec) : null) : "last";
    target.notes.push({ on, text });
  }
  return frames;
}

/**
 * The notes text of every base page that has one: page number → text.
 *
 * `pages` carries SyncTeX's lines per page; a page with none (no map, or the
 * frame lives in an `\input`ed file) is skipped, never guessed.
 */
export function notesForPages(
  frames: BeamerFrame[],
  pages: ReadonlyArray<{ page: number; lines?: number[] }>,
): Map<number, string> {
  const withNotes = frames.filter((f) => f.notes.length > 0);
  const pagesOf = new Map<BeamerFrame, number[]>();
  for (const p of pages) {
    if (!p.lines?.length) continue;
    let best: BeamerFrame | null = null;
    let bestCount = 0;
    for (const f of frames) {
      let n = 0;
      for (const l of p.lines) if (l >= f.start && l <= f.end) n += 1;
      if (n > bestCount) {
        best = f;
        bestCount = n;
      }
    }
    if (best) pagesOf.set(best, [...(pagesOf.get(best) ?? []), p.page]);
  }
  const out = new Map<number, string>();
  for (const f of withNotes) {
    const list = (pagesOf.get(f) ?? []).sort((a, b) => a - b);
    list.forEach((page, idx) => {
      const text = f.notes
        .filter((n) => showsOn(n, idx + 1, list.length))
        .map((n) => n.text)
        .join("\n");
      if (text) out.set(page, text);
    });
  }
  return out;
}

export interface NotesImport {
  deck: Deck;
  /** Slides that had no notes and now do. */
  filled: number;
  /** Slides whose own, different notes the import would replace. */
  replaced: number;
}

/**
 * Put `pageNotes` on the slides showing those pages. Slides with no note in
 * the source keep theirs; a duplicated slide (two slides on one page) gets the
 * note on both. Returns `deck` itself when nothing changes.
 */
export function applyNotes(deck: Deck, pageNotes: Map<number, string>): NotesImport {
  let filled = 0;
  let replaced = 0;
  let changed = false;
  const slides = deck.slides.map((s) => {
    const text = pageNotes.get(s.anchor.page);
    if (text == null || s.notes === text) return s;
    if (s.notes.trim() === "") filled += 1;
    else replaced += 1;
    changed = true;
    return { ...s, notes: text };
  });
  return { deck: changed ? { ...deck, slides } : deck, filled, replaced };
}
