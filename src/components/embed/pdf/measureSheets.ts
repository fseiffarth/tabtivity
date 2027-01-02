/**
 * Reads the layout of a rendered document into `MarkupSheets`: where each line
 * of its text sits, where its pictures and tables are, cut into sheets.
 *
 * The words come from the text nodes and their places from
 * `Range.getClientRects`: one run per word of a line, since a run's width is
 * spread evenly over its letters and over a whole line that is off by a word.
 * Everything is
 * divided by the root's own width over `SHEET_WIDTH`, so the answer is the
 * same at any CSS scale.
 *
 * `root` may live in another frame and hold an attacker's markup: everything
 * is asked of `root.ownerDocument`, nothing is tested with `instanceof` (each
 * frame has its own classes), and the walk goes through a `TreeWalker`, never
 * through an element's own `parentNode` or `children`, which a `<form>` lets
 * its fields replace.
 */
import type { TextRun } from "../../../../mobile-web/src/markup/findText";
import { SHEET_HEIGHT, SHEET_WIDTH, type MarkupSheet, type MarkupSheets } from "./markupSheets";

/** Bounds on one measuring: what lies past them keeps its place on the page,
 *  only its words are not known. */
export const MAX_NODES = 200_000;
export const MAX_RUNS = 120_000;
/** Past this many a run is a whole line: a long document's places are rougher
 *  towards its end rather than slow. */
const WORD_RUNS = 60_000;
/** The longest piece of a line one run holds; text without spaces is cut. */
const MAX_PIECE = 24;
export const MAX_BOXES = 20_000;
/** Sheets past this many are not offered. */
export const MAX_SHEETS = 500;

/** How far below a line a stroke still counts as under it, in the line's
 *  heights: `anchors.ts`'s reach. */
const UNDER = 0.35;

/** Elements whose text is never on the page as such. */
const SKIPPED = new Set(["script", "style", "template", "title", "head", "textarea", "select", "noembed", "noframes", "iframe", "object", "embed"]);
const BOXED = new Set(["img", "svg", "canvas", "video", "hr", "td", "th", "input", "textarea", "select"]);

type Rect = { left: number; top: number; right: number; bottom: number };
/** What clips an element's children: the in-flow ones, and the absolutely
 *  positioned ones, which only a positioned ancestor clips. */
type Clip = { flow: Rect | null; absolute: Rect | null };

const SPACE = /\s/;
/** Characters with no width, which would only skew a run's spread. */
const ZERO_WIDTH = /[\u00ad\u200b\u2060\ufeff]/g;
const round = (value: number) => Math.round(value * 100) / 100;

function meet(a: Rect | null, b: Rect): Rect {
  if (!a) return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
  return { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) };
}

/** Whether `rect`'s middle is inside `clip`. */
function shows(rect: Rect, clip: Rect | null): boolean {
  if (!clip) return true;
  const x = (rect.left + rect.right) / 2;
  const y = (rect.top + rect.bottom) / 2;
  return x >= clip.left && x <= clip.right && y >= clip.top && y <= clip.bottom;
}

const sized = (rect: Rect) => rect.right - rect.left > 0 && rect.bottom - rect.top > 0;
const united = (rects: readonly Rect[]): Rect => ({
  left: Math.min(...rects.map((r) => r.left)),
  top: Math.min(...rects.map((r) => r.top)),
  right: Math.max(...rects.map((r) => r.right)),
  bottom: Math.max(...rects.map((r) => r.bottom)),
});

/** The pieces of one text node, in the order of its text, each on one line:
 *  words, or with `whole` all of the line. None when it starts below `floor`, the last sheet's end. */
function linesOfNode(range: Range, node: Text, floor: number, whole: boolean): { str: string; rect: Rect }[] {
  const text = node.data;
  if (!text.trim()) return [];
  range.selectNodeContents(node);
  const boxes = [...range.getClientRects()].filter(sized);
  if (!boxes.length || boxes[0].top > floor) return [];
  const clean = (from: number, to: number) => text.slice(from, to).replace(ZERO_WIDTH, "").replace(/\s+/g, " ");
  const first = text.search(/\S/);
  const end = text.trimEnd().length;
  const rectsOf = (from: number, to: number): Rect[] => {
    range.setStart(node, from);
    range.setEnd(node, to);
    return [...range.getClientRects()].filter(sized);
  };
  // The places a line can start or end at: every character that is not space.
  // A surrogate pair is one place.
  const places: number[] = [];
  for (let i = first; i < end; i++) {
    const code = text.charCodeAt(i);
    if (!SPACE.test(text[i]) && !(code >= 0xdc00 && code <= 0xdfff)) places.push(i);
  }
  const after = (place: number) => place + (text.codePointAt(place)! > 0xffff ? 2 : 1);
  /** Whether the character at place `k` stands in `box`; one with no box of
   *  its own (a soft hyphen not taken) goes with what is before it. */
  const inside = (k: number, box: Rect) => {
    const rect = rectsOf(places[k], after(places[k]))[0];
    if (!rect) return true;
    const x = (rect.left + rect.right) / 2;
    const y = (rect.top + rect.bottom) / 2;
    return x >= box.left - 0.5 && x <= box.right + 0.5 && y >= box.top - 0.5 && y <= box.bottom + 0.5;
  };
  const out: { str: string; rect: Rect }[] = [];
  const add = (from: number, to: number) => {
    const str = clean(from, to);
    const rects = str.trim() ? rectsOf(from, to) : [];
    if (rects.length) out.push({ str, rect: united(rects) });
  };
  /** One line's text: a word with the space after it, and so on. */
  const addLine = (from: number, to: number) => {
    if (whole) return add(from, to);
    let start = from;
    for (let i = from; i < to; i++) {
      const next = i + 1;
      const ends = next === to || (SPACE.test(text[i]) && !SPACE.test(text[next]) && text.slice(start, next).trim() !== "");
      const code = text.charCodeAt(next);
      if (!ends && (next - start < MAX_PIECE || (code >= 0xdc00 && code <= 0xdfff))) continue;
      add(start, next);
      start = next;
    }
  };
  let k = 0;
  /** The last line's length, the first guess at the next one's. */
  let length = 60;
  for (const box of boxes) {
    if (k >= places.length) break;
    if (!inside(k, box)) continue;
    // The last character still in this box. They are a stretch of the text,
    // so its end is searched for: outwards from the guess, then by halves.
    let high = places.length - 1;
    let low = boxes.length === 1 ? high : k;
    for (let step = 4, at = k + length; low < high; step *= 2) {
      const probe = Math.min(high, Math.max(low, at));
      if (probe === low) break;
      if (inside(probe, box)) {
        low = probe;
        at = probe + step;
      } else {
        high = probe - 1;
        at = probe - step;
      }
    }
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (inside(middle, box)) low = middle;
      else high = middle - 1;
    }
    let from = places[k];
    let to = after(places[low]);
    // One space at the node's own ends is kept where it has a width: it is
    // what parts the word from the next element's.
    if (k === 0 && from > 0 && rectsOf(from - 1, from).length) from--;
    if (low === places.length - 1 && to < text.length && rectsOf(to, to + 1).length) to++;
    length = low - k;
    k = low + 1;
    addLine(from, to);
  }
  return out;
}

/** The document under `root`, measured as it is laid out now. `height`, when
 *  given, is the whole document's in the layout's own pixels; else it is
 *  `root`'s. A `<html>` root is measured from its frame's corner, not its own
 *  box, which its margins may move. */
export function measureSheets(root: HTMLElement, height?: number): MarkupSheets {
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  const isPage = root.localName === "html";
  const own = root.getBoundingClientRect();
  const origin = isPage ? { x: -(view?.scrollX ?? 0), y: -(view?.scrollY ?? 0) } : { x: own.left, y: own.top };
  const width = isPage ? root.clientWidth || own.width : own.width;
  const scale = width > 0 ? width / SHEET_WIDTH : 1;
  const tall = (height ?? own.height) / scale;
  const total = Math.min(Number.isFinite(tall) ? Math.max(1, Math.ceil(tall - 0.5)) : 1, MAX_SHEETS * SHEET_HEIGHT);
  const count = Math.ceil(total / SHEET_HEIGHT);
  const sheets = Array.from({ length: count }, (_, i) => ({
    size: [SHEET_WIDTH, Math.min(SHEET_HEIGHT, total - i * SHEET_HEIGHT)] as [number, number],
    runs: [] as TextRun[],
    boxes: [] as [number, number, number, number][],
  })) satisfies MarkupSheet[];
  if (!view || width <= 0) return { sheets };

  let runs = 0;
  let boxes = 0;
  const addText = (node: Text, clip: Rect | null) => {
    for (const { str, rect } of linesOfNode(range, node, origin.y + total * scale, runs > WORD_RUNS)) {
      if (runs >= MAX_RUNS) return;
      if (!shows(rect, clip)) continue;
      const x = (rect.left - origin.x) / scale;
      const y = (rect.top - origin.y) / scale;
      const w = (rect.right - rect.left) / scale;
      const h = (rect.bottom - rect.top) / scale;
      const middle = y + h / 2;
      // Off the page: parked there by a stylesheet to hide it.
      if (middle < 0 || middle > total || x + w <= 0 || x >= SHEET_WIDTH) continue;
      // A line over a sheet's edge is on both, so a mark on either part finds
      // its words. So is one that ends just above it: a stroke under it lies
      // on the next sheet.
      const first = Math.max(0, Math.floor(y / SHEET_HEIGHT));
      const last = Math.min(count - 1, Math.ceil((y + h * (1 + UNDER)) / SHEET_HEIGHT) - 1);
      // No `eol`: it makes `findQuote` drop a line's last hyphen as a printed
      // word break, and a hyphen in a document's own text is the word's.
      for (let at = first; at <= last; at++) sheets[at].runs.push({ str, x: round(x), y: round(y - at * SHEET_HEIGHT), w: round(w), h: round(h) });
      runs++;
    }
  };
  const addBox = (rect: Rect, clip: Rect | null) => {
    const seen = clip ? meet(clip, rect) : rect;
    const left = Math.max(0, (seen.left - origin.x) / scale);
    const right = Math.min(SHEET_WIDTH, (seen.right - origin.x) / scale);
    const top = Math.max(0, (seen.top - origin.y) / scale);
    const bottom = Math.min(total, (seen.bottom - origin.y) / scale);
    if (right - left <= 0 || bottom - top < 0) return;
    // A box over a sheet's edge is drawn on both, each its part.
    const last = Math.min(count - 1, Math.floor(bottom / SHEET_HEIGHT));
    for (let at = Math.min(count - 1, Math.floor(top / SHEET_HEIGHT)); at <= last && boxes < MAX_BOXES; at++) {
      const from = Math.max(0, top - at * SHEET_HEIGHT);
      const to = Math.min(SHEET_HEIGHT, bottom - at * SHEET_HEIGHT);
      if (to < from || (to === from && bottom > top)) continue;
      sheets[at].boxes.push([round(left), round(from), round(right - left), round(to - from)]);
      boxes++;
    }
  };

  /** What `element`'s children are clipped by; `null` when nothing in it is
   *  on the page. */
  const enter = (element: HTMLElement, clip: Clip, atRoot: boolean): { clip: Clip; hidden: boolean } | null => {
    const name = element.localName;
    const style = view.getComputedStyle(element);
    if (style.display === "none" || Number.parseFloat(style.opacity) === 0) return null;
    // KaTeX keeps a second copy of each formula for screen readers.
    if (typeof element.className === "string" && /(?:^|\s)katex-mathml(?:\s|$)/.test(element.className)) return null;
    const hidden = style.visibility === "hidden" || style.visibility === "collapse";
    const position = style.position;
    const mine = atRoot || position === "fixed" ? null : position === "absolute" ? clip.absolute : clip.flow;
    if (!hidden && BOXED.has(name) && boxes < MAX_BOXES) addBox(element.getBoundingClientRect(), mine);
    if (SKIPPED.has(name)) return null;
    // A page's own overflow is its frame's, so it clips nothing here.
    const clips = !atRoot && !(isPage && name === "body") && style.display !== "inline" && style.display !== "contents"
      && [style.overflowX, style.overflowY].some((value) => !!value && value !== "visible");
    const flow = clips ? meet(mine, element.getBoundingClientRect()) : mine;
    const holds = (!!position && position !== "static") || (!!style.transform && style.transform !== "none");
    return { clip: { flow, absolute: holds ? flow : clip.absolute }, hidden };
  };

  const range = doc.createRange();
  // 5 = SHOW_ELEMENT | SHOW_TEXT.
  const walker = doc.createTreeWalker(root, 5);
  const stack: { clip: Clip; hidden: boolean }[] = [];
  let here = enter(root, { flow: null, absolute: null }, true);
  if (!here) return { sheets };
  let nodes = 0;
  let down = walker.firstChild() !== null;
  if (down) stack.push(here);
  while (down && nodes++ < MAX_NODES && runs < MAX_RUNS) {
    const node = walker.currentNode;
    here = null;
    const around = stack[stack.length - 1];
    if (node.nodeType === 3) {
      if (!around.hidden) addText(node as Text, around.clip.flow);
    } else here = enter(node as HTMLElement, around.clip, false);
    if (here && walker.firstChild()) {
      stack.push(here);
      continue;
    }
    while (!walker.nextSibling()) {
      stack.pop();
      if (!stack.length || !walker.parentNode()) {
        down = false;
        break;
      }
    }
  }
  return { sheets };
}
