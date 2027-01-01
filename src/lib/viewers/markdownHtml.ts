/**
 * The raw HTML a Markdown file may carry, for `renderMarkdown`'s `html` option
 * (the markdown viewer; chat answers and prompts never set it): the subset
 * READMEs use — layout tables, centred blocks, `<details>`, sized images,
 * `<br>`, `<kbd>` — plus comments, which are hidden.
 *
 * SECURITY: the source is an arbitrary file's contents, so no byte of a source
 * tag reaches the output. A tag is read, and an allowed one is written anew
 * from its name and from the few attributes listed here, each checked and
 * escaped. No `style`, `class`, event handler or `data-*` survives; `href` and
 * `src` go through the renderer's own link and image rules (the hooks). Any
 * other tag stays literal text, so `Vec<String>` in prose still reads.
 *
 * Every scan is linear or bounded by `MAX_TAG` (threat model gap 166).
 */

import { escapeHtml } from "../textSafety";

/** Tags that open an HTML block: a line starting with one is not a paragraph. */
const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "caption", "center", "dd", "details",
  "dir", "div", "dl", "dt", "figcaption", "figure", "footer", "h1", "h2", "h3", "h4",
  "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "picture", "section",
  "summary", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
]);
const INLINE_TAGS = new Set([
  "a", "abbr", "b", "br", "code", "del", "em", "i", "img", "ins", "kbd", "mark", "q",
  "s", "samp", "small", "span", "strike", "strong", "sub", "sup", "u", "var",
]);
/** Read and written as nothing: a `<picture>`'s fallback `<img>` is shown. */
const DROPPED_TAGS = new Set(["picture", "source"]);
const VOID_TAGS = new Set(["br", "hr", "img"]);

/** The longest tag read; anything longer stays text. */
const MAX_TAG = 4096;

export interface ImageSize {
  width?: string;
  height?: string;
}

export interface HtmlHooks {
  /** The attributes of an `<a>` for `url` (leading space), "" for a refused one. */
  link: (url: string) => string;
  /** The whole element for an image; `alt` arrives unescaped. */
  image: (url: string, alt: string, size: ImageSize) => string;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** An attribute value as the HTML parser would read it, for the few entities
 *  a Markdown file writes there. Decoded BEFORE the value is checked. */
function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/gi, (m, ref: string) => {
    if (ref[0] !== "#") return ENTITIES[ref.toLowerCase()];
    const code = ref[1].toLowerCase() === "x" ? parseInt(ref.slice(2), 16) : Number(ref.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
}

/** Already-escaped text with its character references (`&nbsp;`, `&middot;`)
 *  working again. A reference only ever becomes a character, never markup. */
export function restoreEntities(escaped: string): string {
  return escaped.replace(/&amp;(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/g, "&$1;");
}

interface Tag {
  name: string;
  closing: boolean;
  attrs: Map<string, string>;
  /** Index just past the `>`. */
  end: number;
}

const TAG_NAME = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(?![^\s/>])/y;
const TAG_ATTR = /\s+([^\s"'<>/=`]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>=`]+)))?/y;
const TAG_END = /\s*\/?>/y;

function readTag(src: string, at: number): Tag | null {
  const text = src.slice(at, at + MAX_TAG);
  TAG_NAME.lastIndex = 0;
  const open = TAG_NAME.exec(text);
  if (!open) return null;
  let pos = TAG_NAME.lastIndex;
  const attrs = new Map<string, string>();
  for (;;) {
    TAG_ATTR.lastIndex = pos;
    const attr = TAG_ATTR.exec(text);
    if (!attr) break;
    pos = TAG_ATTR.lastIndex;
    const name = attr[1].toLowerCase();
    if (!attrs.has(name)) attrs.set(name, attr[2] ?? attr[3] ?? attr[4] ?? "");
  }
  TAG_END.lastIndex = pos;
  if (!TAG_END.exec(text)) return null;
  return { name: open[2].toLowerCase(), closing: open[1] === "/", attrs, end: at + TAG_END.lastIndex };
}

const ALIGN = /^(left|right|center|justify)$/i;
const VALIGN = /^(top|middle|bottom|baseline)$/i;
const LENGTH = /^\d{1,4}%?$/;
const SPAN = /^\d{1,3}$/;
const ANCHOR_ID = /^[\w.-]{1,100}$/;

/** The markup to emit for an allowed tag, or null to leave it as text. */
function writeTag(tag: Tag, hooks: HtmlHooks): string | null {
  const { name, closing, attrs } = tag;
  if (DROPPED_TAGS.has(name)) return "";
  if (!BLOCK_TAGS.has(name) && !INLINE_TAGS.has(name)) return null;
  if (closing) {
    if (name === "br") return "<br />";
    return VOID_TAGS.has(name) ? "" : `</${name}>`;
  }
  const value = (key: string, pattern?: RegExp): string | undefined => {
    const raw = attrs.get(key);
    if (raw === undefined) return undefined;
    const decoded = decodeEntities(raw);
    return !pattern || pattern.test(decoded) ? decoded : undefined;
  };
  const attr = (key: string, v: string | undefined) => (v === undefined ? "" : ` ${key}="${escapeHtml(v)}"`);

  if (name === "img") {
    const alt = value("alt") ?? "";
    const src = value("src");
    if (src === undefined) return escapeHtml(alt);
    return hooks.image(src, alt, { width: value("width", LENGTH), height: value("height", LENGTH) });
  }

  let out = `<${name}`;
  out += attr("title", value("title"));
  out += attr("align", value("align", ALIGN));
  if (name === "td" || name === "th" || name === "tr") out += attr("valign", value("valign", VALIGN));
  if (name === "td" || name === "th") {
    out += attr("width", value("width", LENGTH));
    out += attr("colspan", value("colspan", SPAN));
    out += attr("rowspan", value("rowspan", SPAN));
  }
  if (name === "table") out += attr("width", value("width", LENGTH));
  if (name === "details" && attrs.has("open")) out += " open";
  // A `#fragment` target: `<a name="…">` or an `id`.
  out += attr("id", value("id", ANCHOR_ID) ?? (name === "a" ? value("name", ANCHOR_ID) : undefined));
  if (name === "a") {
    const href = value("href");
    if (href !== undefined) out += hooks.link(href);
  }
  return `${out}${VOID_TAGS.has(name) ? " /" : ""}>`;
}

/** `text` with every allowed tag handed to `keep` as the markup to emit; the
 *  rest, unknown tags included, is left as it was. A tag holding a NUL (one of
 *  the renderer's placeholders) is left as text too. */
export function replaceHtmlTags(text: string, hooks: HtmlHooks, keep: (html: string) => string): string {
  let out = "";
  let from = 0;
  for (let at = text.indexOf("<"); at >= 0; at = text.indexOf("<", at + 1)) {
    const tag = readTag(text, at);
    if (!tag || text.slice(at, tag.end).includes("\u0000")) continue;
    const html = writeTag(tag, hooks);
    if (html === null) continue;
    out += text.slice(from, at) + (html && keep(html));
    from = tag.end;
    at = tag.end - 1;
  }
  return out + text.slice(from);
}

const BLOCK_START = /^\s{0,3}<\/?([a-zA-Z][a-zA-Z0-9]*)(?=[\s/>]|$)/;

/** True when a line begins an HTML block (an allowed block-level tag). */
export function startsHtmlBlock(line: string): boolean {
  const m = BLOCK_START.exec(line);
  return !!m && BLOCK_TAGS.has(m[1].toLowerCase());
}

const COMMENT_FENCE = /^(?:\s*>)*\s*(`{3,}|~{3,})/;

/** `lines` without their `<!-- … -->` comments, line for line (a caller may
 *  still address a line by its index). Comments in code fences and code spans
 *  are code; an opener with no closer stays text. */
export function stripHtmlComments(lines: string[]): string[] {
  const out: string[] = [];
  let fence: string | null = null;
  let inComment = false;
  // The last line holding a closer: no opener past it can close.
  let lastCloser = lines.length - 1;
  while (lastCloser >= 0 && !lines[lastCloser].includes("-->")) lastCloser--;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!inComment) {
      const mark = COMMENT_FENCE.exec(line)?.[1][0];
      if (fence !== null || mark) {
        if (fence === null) fence = mark!;
        else if (mark === fence) fence = null;
        out.push(line);
        continue;
      }
    }
    const ownCloser = line.lastIndexOf("-->");
    let kept = "";
    let at = 0;
    const token = /`[^`]+`|<!--/g;
    for (;;) {
      if (inComment) {
        const close = line.indexOf("-->", at);
        if (close < 0) break;
        at = close + 3;
        inComment = false;
      }
      token.lastIndex = at;
      const m = token.exec(line);
      if (!m) {
        kept += line.slice(at);
        break;
      }
      const closes = m[0] === "<!--" && (ownCloser >= m.index + 4 || lastCloser > i);
      if (!closes) {
        kept += line.slice(at, token.lastIndex);
        at = token.lastIndex;
        continue;
      }
      kept += line.slice(at, m.index);
      at = m.index + 4;
      inComment = true;
    }
    out.push(kept);
  }
  return out;
}
