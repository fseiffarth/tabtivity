import { findPathCandidates } from "../../../src/lib/terminal/pathCandidates";
import { renderMarkdown } from "../../../src/lib/viewers/markdown";
import { replaceDelimited, type Delimiters } from "../../../src/lib/viewers/forwardScan";
import { parseAppLink } from "../../../src/lib/navigation/appLinks";
import { escapeHtml } from "../../../src/lib/textSafety";

/**
 * An agent's answer in the Focus chat as formatted text: the desktop
 * viewer's renderer (`renderMarkdown`, escape-first, so the answer's own HTML
 * is shown as text), then made inert for a phone. Only the formatting is
 * kept — headings, lists, emphasis, code, tables, quotes. Nothing in an
 * answer opens or loads anything by itself: a link is its label, carrying its
 * target as `data-href` only when that is a plain web address (`chatLinkUrl`)
 * or as `data-app-link` for a validated internal navigation destination
 * for the chat to offer behind a confirmation (`LinkSheet`); an image is its
 * alt text, a task box is a glyph, and headings carry no ids to collide
 * across bubbles.
 *
 * The rewrites run on the renderer's own markup. Every attribute value in it
 * went through `escapeHtml`, so none holds a `"` or `>` and the patterns
 * below cannot be steered by the answer's text.
 *
 * The result is then rebuilt through an allowlist (`allowlisted`) that holds
 * whether or not that is still true: an answer is written by an agent that
 * may have read anything, and this lands in `innerHTML`. Only the tags the
 * renderer emits survive, only its own classes, a `style` only as a table
 * cell's alignment, a `data-href` only on a link and only as a web address
 * `chatLinkUrl` accepts, `data-app-link` only for `parseAppLink` destinations,
 * and a `data-path` only on a link and only as one file
 * path (`filePathOf`) — so a renderer change that let the answer's text
 * reach the markup could still not open, load, run or restyle anything.
 */
export function answerHtml(text: string): string {
  return orPlain(text, () => inert(renderMarkdown(dollarMath(withoutLoneTags(text)))));
}

/** `format()`, or `text` as plain escaped text when formatting it throws. An
 * answer is formatted while a chat renders, on the desktop with no error
 * boundary around it: a throw there unmounts the whole window (threat model
 * gap 138). Caught here rather than by a boundary in each chat, so the desktop,
 * the phone and the export are covered alike. */
function orPlain(text: string, format: () => string): string {
  try {
    return format();
  } catch (error) {
    console.error("answer render failed", error);
    return `<pre class="md-code"><code>${escapeHtml(text)}</code></pre>`;
  }
}

/** A line that is nothing but a tag with no text of its own: an agent's stray
 * `<br>` filler, or the `<proposed_plan>`/`</proposed_plan>` wrapper Codex puts
 * around a Plan-mode plan. Escaped, either would read as the literal tag. */
const LONE_TAG = /^\s*(?:<br\s*\/?>|<\/?proposed_plan>)\s*$/i;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

/** `text` without its lone-tag lines (`LONE_TAG`), except inside a fenced
 * code block, where the line is the code's own. */
function withoutLoneTags(text: string): string {
  if (!/<(?:br|\/?proposed_plan)/i.test(text)) return text;
  let fence: string | null = null;
  return text.split("\n").filter((line) => {
    const open = FENCE.exec(line)?.[1];
    if (open && (fence === null || (open[0] === fence[0] && open.length >= fence.length))) {
      fence = fence === null ? open : null;
      return true;
    }
    return fence !== null || !LONE_TAG.test(line);
  }).join("\n");
}

/** `text` with LaTeX's own math delimiters — `\(…\)` inline, `\[…\]`
 * displayed, on one line or with `\[` and `\]` each alone on theirs — spelled
 * as the `$…$` / `$$…$$` the renderer reads as math (`md-math`), outside
 * fenced code and code spans. Many models answer in that form. */
export function dollarMath(text: string): string {
  if (!/\\[([]/.test(text)) return text;
  let fence: string | null = null;
  return text.split("\n").map((line) => {
    const open = FENCE.exec(line)?.[1];
    if (open && (fence === null || (open[0] === fence[0] && open.length >= fence.length))) {
      fence = fence === null ? open : null;
      return line;
    }
    if (fence !== null) return line;
    if (/^\s*\\[[\]]\s*$/.test(line)) return line.replace(/\\[[\]]/, () => "$$");
    return line.split(/(`+[^`]*`+)/).map((part, index) => {
      if (index % 2 === 1) return part;
      const display = replaceDelimited(part, LATEX_DISPLAY, (tex, m) => tex.trim() ? `$$${tex.trim()}$$` : m);
      return replaceDelimited(display, LATEX_INLINE, (tex, m) => tex.trim() ? `$${tex.trim()}$` : m);
    }).join("");
  }).join("\n");
}

/** `\[…\]` and `\(…\)` within a line, read by `replaceDelimited`'s one forward
 * scan: the lazy `/\\\[(.+?)\\\]/g` it replaces retried from every opener to
 * the end of a line with no closer (threat model gap 166). */
const LINE_BREAK = /[\n\r\u2028\u2029]/g;
const LATEX_DISPLAY: Delimiters = { open: "\\[", close: "\\]", barrier: LINE_BREAK };
const LATEX_INLINE: Delimiters = { open: "\\(", close: "\\)", barrier: LINE_BREAK };

/**
 * A prompt in the chat — the reader's own, or one an agent wrote for a
 * subagent — formatted as an answer is (`answerHtml`, same rewrites and
 * allowlist), with single line breaks and leading plus signs kept as typed.
 */
export function promptHtml(text: string): string {
  return orPlain(text, () => inert(renderMarkdown(dollarMath(text), { breaks: true, literalPlus: true })));
}

/**
 * The address a chat link may offer to open, normalized, or null. Only an
 * absolute `http:`/`https:` URL qualifies — no `javascript:`, `data:`,
 * `file:`, `mailto:` or relative path — and none with a user name or password
 * in it, the `https://bank.example@evil.example` shape that reads as one host
 * and goes to another. The host comes back in its ASCII (punycode) form, so a
 * look-alike letter cannot pass for the real one on the confirmation.
 */
export function chatLinkUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password || !url.hostname) return null;
  return url.href;
}

/** A bare web address in plain text, as the renderer autolinks one: after a
 * line start, a space or an opening parenthesis. */
const BARE_ADDRESS = /(^|[\s(])((?:https?:\/\/|www\.)[^\s<]+)/g;
/** Sentence punctuation an address leaves outside, as the renderer does. */
const ADDRESS_TRAIL = ".,;:!?)]}";

/**
 * Plain text — shown as written, never formatted — cut into its words and its
 * bare web addresses (`{ url, shown }`), in order. An address is cut as the
 * chat's renderer autolinks one (trailing sentence punctuation stays text) and
 * kept only where `chatLinkUrl` accepts it; `url` is that normalized address,
 * `shown` the text as written. Joined back, the parts are the text.
 */
export function webAddressParts(text: string): (string | { url: string; shown: string })[] {
  const parts: (string | { url: string; shown: string })[] = [];
  let from = 0;
  for (const match of text.matchAll(BARE_ADDRESS)) {
    const raw = match[2];
    let cut = raw.length;
    while (cut > 0 && ADDRESS_TRAIL.includes(raw[cut - 1])) cut--;
    const shown = raw.slice(0, cut);
    const url = chatLinkUrl(shown.startsWith("www.") ? `https://${shown}` : shown);
    if (!url) continue;
    const start = (match.index ?? 0) + match[1].length;
    if (start > from) parts.push(text.slice(from, start));
    parts.push({ url, shown });
    from = start + shown.length;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

function inert(html: string): string {
  return allowlisted(html
    .replace(/<a\b(?:[^>]*?\shref="([^"]*)")?[^>]*>/g, (_m, href?: string) =>
      href ? `<span class="md-link" data-href="${href}">` : '<span class="md-link">')
    .replace(/<\/a>/g, "</span>")
    .replace(/<img\b[^>]*?\balt="([^"]*)"[^>]*>/g, "$1")
    .replace(/<img\b[^>]*>/g, "")
    .replace(/<span class="md-img-remote"[^>]*>/g, '<span class="md-img-remote">')
    .replace(/<input type="checkbox" data-md-task( checked)? \/>/g, (_m, checked?: string) =>
      // Drawn by CSS, not typed: ☑ reached the colour-emoji font on phones.
      `<span class="md-task${checked ? " md-task-done" : ""}" aria-hidden="true"></span>`)
    .replace(/<(h[1-6]) id="[^"]*">/g, "<$1>"));
}

/** What the renderer emits once the rewrites above are done. Another element
 * is unwrapped: it goes, its text stays. */
const TAGS = new Set([
  "h1", "h2", "h3", "h4", "h5", "h6", "p", "br", "hr", "blockquote", "div", "span",
  "ul", "ol", "li", "strong", "em", "del", "code", "pre",
  "table", "thead", "tbody", "tr", "th", "td",
]);
/** Elements whose content is not text to read — it goes with them. */
const DROPPED = new Set([
  "script", "style", "template", "noscript", "textarea", "title", "iframe", "object", "embed", "svg", "math", "select",
]);
/** The renderer's own class names (`md-*`, the highlighter's `tok-*`, a code
 * block's `language-*`). Anything else could dress an answer in the app's own
 * chrome — a bubble, a banner — so it goes. */
const OWN_CLASS = /^(?:md-[a-z-]+|tok-[a-z-]+|language-[\w+#.-]+|task-item)$/;
/** The only style the renderer writes: a table column's alignment. */
const CELL_ALIGN = /^text-align:(?:left|center|right)$/;
const HTML_NS = "http://www.w3.org/1999/xhtml";

/**
 * `html` rebuilt from nothing but allowed elements, their allowed attributes
 * and text. It is parsed into a `<template>`, whose content is inert — no
 * script runs, nothing loads — and nothing parsed is ever moved out of it:
 * the output is new nodes, so an attribute or element nobody listed cannot
 * ride along. What is serialized holds only plain HTML elements and text, so
 * reading it back parses to the same tree.
 */
function allowlisted(html: string): string {
  const parsed = document.createElement("template");
  parsed.innerHTML = html;
  const out = document.createElement("div");
  copyChildren(parsed.content, out);
  return out.innerHTML;
}

/** A link target that reads as one file path, as the chat's path links would
 * pick it out of plain text: it is only ever looked up, inside the tab's
 * folders, and is a link only once that finds a file (`linkPathsInHtml`). */
function filePathOf(target: string | null): string | null {
  const found = target ? findPathCandidates(target.trim()) : [];
  return found.length === 1 ? found[0].path : null;
}

/** The attribute a link to an Antigravity chat's own document carries its
 * target in. Only a name to look up: the desktop resolves it inside that
 * chat's folder and answers nothing for any other file. */
export const ARTIFACT_ATTR = "data-artifact";
const ARTIFACT_TARGET_MAX = 1024;

/** A `file://` link into an Antigravity `brain/<conversation>/` folder — the
 * form it links the plans and notes it writes (`agent_artifacts`) — or null. */
export function artifactTargetOf(target: string | null | undefined): string | null {
  const raw = target?.trim() ?? "";
  if (!raw.startsWith("file:///") || raw.length > ARTIFACT_TARGET_MAX || !/\/brain\/[^/]+\/[^/]/u.test(raw)) return null;
  return raw;
}

/** `inLink`: `from` sits inside a link. The renderer formats a link's label
 * as text of its own, so a label that reads as an address comes out as a link
 * inside the link; only the outer one is where the answer points, and the
 * inner one gets no target to stand in for it. */
function copyChildren(from: Node, to: Node, inLink = false): void {
  from.childNodes.forEach((node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      to.appendChild(document.createTextNode(node.textContent ?? ""));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    const tag = element.localName;
    if (DROPPED.has(tag)) return;
    if (element.namespaceURI !== HTML_NS || !TAGS.has(tag)) {
      copyChildren(element, to, inLink);
      return;
    }
    const copy = document.createElement(tag);
    const classes = (element.getAttribute("class") ?? "").split(/\s+/).filter((name) => OWN_CLASS.test(name));
    if (classes.length > 0) copy.setAttribute("class", classes.join(" "));
    const style = element.getAttribute("style")?.trim();
    if (style && CELL_ALIGN.test(style)) copy.setAttribute("style", style);
    if (element.getAttribute("aria-hidden") === "true") copy.setAttribute("aria-hidden", "true");
    // A formula's one flag for the chat's KaTeX pass (`renderMathIn`).
    if (classes.includes("md-math") && element.getAttribute("data-display") === "true") copy.setAttribute("data-display", "true");
    const link =tag === "span" && classes.includes("md-link");
    const appHref = link && !inLink ? element.getAttribute("data-app-link") : null;
    if (appHref && parseAppLink(appHref)) {
      copy.setAttribute("data-app-link", appHref);
      copy.setAttribute("role", "link");
      copy.setAttribute("tabindex", "0");
      copy.setAttribute("title", appHref);
    }
    const href = link && !inLink ? chatLinkUrl(element.getAttribute("data-href")) : null;
    if (href) {
      copy.setAttribute("data-href", href);
      copy.setAttribute("role", "link");
      copy.setAttribute("tabindex", "0");
    }
    const path = link && !inLink && !href ? filePathOf(element.getAttribute("data-href")) : null;
    if (path) copy.setAttribute("data-path", path);
    const artifact = link && !inLink && !href && !path ? artifactTargetOf(element.getAttribute("data-href")) : null;
    if (artifact) {
      copy.setAttribute(ARTIFACT_ATTR, artifact);
      copy.setAttribute("role", "link");
      copy.setAttribute("tabindex", "0");
    }
    copyChildren(element, copy, inLink || link);
    to.appendChild(copy);
  });
}
