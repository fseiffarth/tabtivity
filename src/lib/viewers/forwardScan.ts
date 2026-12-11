/**
 * Forward scans for the Markdown renderer's inline passes that a lazy or
 * open-ended pattern would rescan: math — Markdown's `$…$` / `$$…$$`
 * (`renderMarkdown`) and LaTeX's `\(…\)` / `\[…\]` (the Chat's `dollarMath`)
 * — and links and images.
 *
 * SECURITY (threat model gap 166): the text is whoever wrote it — a file in a
 * project, an agent's answer or plan — and it is rendered on the UI thread. A
 * pattern like `/\\\[(.+?)\\\]/g` or `/\[([^\]]+)\]\(…\)/g` retries from every
 * opener up to the first closer, or to the end when none comes, so a run of
 * openers costs its length squared (1 MB: minutes). These scans read forward
 * once: each "first closer from here" is found once and kept for every later
 * opener it still lies ahead of (`nextMatchFinder`), so a run of openers with
 * no closer costs one pass. A formula longer than `MATH_MAX` stays text.
 */

/** The longest formula, in characters between its delimiters, the math
 *  passes read as math; a longer one renders as plain text. Generous for real
 *  TeX (a long `align` runs a few thousand), and it bounds what one formula
 *  hands KaTeX. */
export const MATH_MAX = 8000;

/** `(from) => ` the index of `pattern`'s first match in `text` at or after
 *  `from`, or -1. `pattern` must be global; its `lastIndex` is set on every
 *  search. The last answer is kept: a later `from` that does not pass it gets
 *  it again without a search, so rising `from`s read `text` once. */
export function nextMatchFinder(text: string, pattern: RegExp): (from: number) => number {
  let searchedFrom = -1;
  let found = -1;
  return (from) => {
    if (searchedFrom >= 0 && from >= searchedFrom && (found < 0 || from <= found)) return found;
    pattern.lastIndex = from;
    const hit = pattern.exec(text);
    searchedFrom = from;
    found = hit ? hit.index : -1;
    return found;
  };
}

export interface Delimiters {
  open: string;
  close: string;
  /** Global pattern of a character the formula may not hold (a line break). */
  barrier: RegExp;
  /** The formula starting at `at` may open here (`at` may be past the end). */
  openOk?: (text: string, at: number) => boolean;
  /** The closer at `at` may end a formula. */
  closeOk?: (text: string, at: number) => boolean;
}

/**
 * `text` with every `open`…`close` formula replaced by `wrap(body, whole)`,
 * as `text.replace(/open(body+?)close/g, …)` would — the shortest non-empty
 * body free of `barrier`, scanned left to right, resuming after each match —
 * except that a body longer than `max` is not a formula. Linear in `text`.
 */
export function replaceDelimited(
  text: string,
  delimiters: Delimiters,
  wrap: (body: string, whole: string) => string,
  max: number = MATH_MAX,
): string {
  const { open, close, barrier, openOk, closeOk } = delimiters;
  const nextBarrier = nextMatchFinder(text, barrier);
  // The first usable closer at or after `closeFrom` is `closeAt` (-1: none).
  let closeFrom = -1;
  let closeAt = -1;
  const nextCloser = (from: number): number => {
    if (closeFrom >= 0 && from >= closeFrom && (closeAt < 0 || from <= closeAt)) return closeAt;
    let at = text.indexOf(close, from);
    while (at >= 0 && closeOk && !closeOk(text, at)) at = text.indexOf(close, at + 1);
    closeFrom = from;
    closeAt = at;
    return at;
  };

  let out = "";
  let last = 0;
  let pos = 0;
  for (;;) {
    const start = text.indexOf(open, pos);
    if (start < 0) break;
    const body = start + open.length;
    if (openOk && !openOk(text, body)) {
      pos = start + 1;
      continue;
    }
    // A body holds at least one character.
    const end = nextCloser(body + 1);
    // No closer anywhere ahead: none for any later opener either.
    if (end < 0) break;
    const stop = nextBarrier(body);
    if ((stop >= 0 && stop < end) || end - body > max) {
      pos = start + 1;
      continue;
    }
    out += text.slice(last, start) + wrap(text.slice(body, end), text.slice(start, end + close.length));
    last = pos = end + close.length;
  }
  return last === 0 ? text : out + text.slice(last);
}

/** One character of `\s`. */
export const isSpaceAt = (text: string, at: number): boolean => at < text.length && /\s/.test(text[at]);

const CLOSE_BRACKET = /\]/g;
const URL_END = /[)\s]/g;
const NOT_SPACE = /\S/g;
const QUOTE = /"/g;

/**
 * `text` with every link `[label](url)` or `[label](url "title")` — with
 * `image`, every `![alt](…)` — replaced by `wrap(whole, label, url)`, exactly
 * as `text.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, wrap)` would
 * (`!\[([^\]]*)\]…` for an image: its alt may be empty), in one forward pass.
 * The label runs to the first `]`, so every `[` before that `]` shares what
 * follows it: when that is no link, none of them is one.
 */
export function replaceLinks(
  text: string,
  image: boolean,
  wrap: (whole: string, label: string, url: string) => string,
): string {
  const open = image ? "![" : "[";
  const minLabel = image ? 0 : 1;
  const nextBracket = nextMatchFinder(text, CLOSE_BRACKET);
  const nextUrlEnd = nextMatchFinder(text, URL_END);
  const nextNonSpace = nextMatchFinder(text, NOT_SPACE);
  const nextQuote = nextMatchFinder(text, QUOTE);
  // Where the link whose label ends at `bracket` ends (past its `)`), and
  // where its URL does; -1 when no link follows that `]`.
  const tail = (bracket: number): [number, number] => {
    if (text[bracket + 1] !== "(") return [-1, -1];
    const url = bracket + 2;
    const urlEnd = nextUrlEnd(url);
    if (urlEnd <= url) return [-1, -1];
    if (text[urlEnd] === ")") return [urlEnd + 1, urlEnd];
    // A space after the URL: only a `"title"` may follow it, then `)`.
    const titleOpen = nextNonSpace(urlEnd);
    if (titleOpen < 0 || text[titleOpen] !== '"') return [-1, -1];
    const titleClose = nextQuote(titleOpen + 1);
    if (titleClose < 0 || text[titleClose + 1] !== ")") return [-1, -1];
    return [titleClose + 2, urlEnd];
  };

  let out = "";
  let last = 0;
  let pos = 0;
  for (;;) {
    const start = text.indexOf(open, pos);
    if (start < 0) break;
    const label = start + open.length;
    const bracket = nextBracket(label);
    if (bracket < 0) break;
    if (bracket - label < minLabel) {
      pos = start + 1;
      continue;
    }
    const [end, urlEnd] = tail(bracket);
    if (end < 0) {
      pos = bracket + 1;
      continue;
    }
    out += text.slice(last, start) + wrap(text.slice(start, end), text.slice(label, bracket), text.slice(bracket + 2, urlEnd));
    last = pos = end;
  }
  return last === 0 ? text : out + text.slice(last);
}
