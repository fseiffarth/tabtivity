import { sentName, type OutboxFile } from "./api";

/** How an HTML file opens in the browser's own tab (`?page=`, host.rs
 * `as_page`): self-contained (`offline`: nothing loads from outside), or with
 * the outside loads the reader approved (`net`). Either way it runs sandboxed,
 * in an opaque origin, with no reach into the session. */
export type PageMode = "offline" | "net";

/** An HTML file the viewer can preview and open as a page: named `.html` or
 * `.htm` and typed as text (the host never types it as HTML; its bytes go to
 * the phone as inert text). */
export function isHtmlPage(file: Pick<OutboxFile, "name" | "original" | "kind">): boolean {
  return /\.html?$/i.test(sentName(file as OutboxFile)) && file.kind.startsWith("text/plain");
}

/** `url` (a viewer file URL) with the page mode asked for. */
export function pageUrl(url: string, mode: PageMode): string {
  return `${url}${url.includes("?") ? "&" : "?"}page=${mode === "net" ? "net" : "1"}`;
}

/** Tags whose address attribute loads something; `<a>`, `<area>` and
 * `<form>` only go somewhere when tapped, which the page's sandbox governs. */
const LOADING_TAGS = new Set(["script", "link", "img", "iframe", "frame", "video", "audio", "source", "track", "embed", "object", "input", "image", "use", "picture"]);
const TAG = /<([a-z][a-z0-9-]*)\b([^>]*)>/gi;
const ADDRESS_ATTR = /\b(?:src|href|xlink:href|poster|data)\s*=\s*["']?\s*((?:https?:)?\/\/[^"'\s>]+)/gi;
/** CSS loads (`url(…)`, `@import "…"`) and module imports, anywhere. */
const CSS_OR_IMPORT = /(?:url\(\s*["']?|@import\s+["']|\bimport\s*\(?\s*["']|\bfrom\s+["'])\s*((?:https?:)?\/\/[^"'\s)]+)/gi;
/** Any address a script names (a `fetch`, a loader's base). */
const SCRIPT_BLOCK = /<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi;
const SCRIPT_ADDRESS = /["'`]((?:https?:)?\/\/[a-z0-9.-]+(?::\d+)?)/gi;

/** The host of an absolute or protocol-relative address, lower-cased; `null`
 * for one that names none. */
function hostOf(address: string): string | null {
  const match = /^(?:https?:)?\/\/([^/?#\s]+)/i.exec(address);
  if (!match) return null;
  const host = match[1].replace(/^[^@]*@/, "").toLowerCase();
  return /^[a-z0-9.-]+(?::\d+)?$/.test(host) && host.includes(".") ? host : null;
}

/**
 * The outside hosts an HTML page would load from — a chart library on a CDN,
 * web fonts, a picture — as the reader is asked to approve them before it
 * opens with the network allowed. Read from the page's own text (the part the
 * viewer read in), first seen first, no duplicates. Links to tap are left out.
 * A guide for the question, not the fence: the page's policy is what decides.
 */
export function outsideHosts(html: string): string[] {
  const hosts = new Set<string>();
  const note = (address: string) => { const host = hostOf(address); if (host) hosts.add(host); };
  for (const tag of html.matchAll(TAG)) {
    if (!LOADING_TAGS.has(tag[1].toLowerCase())) continue;
    for (const attr of tag[2].matchAll(ADDRESS_ATTR)) note(attr[1]);
  }
  for (const load of html.matchAll(CSS_OR_IMPORT)) note(load[1]);
  for (const block of html.matchAll(SCRIPT_BLOCK)) {
    for (const address of block[1].matchAll(SCRIPT_ADDRESS)) note(address[1]);
  }
  return [...hosts];
}
