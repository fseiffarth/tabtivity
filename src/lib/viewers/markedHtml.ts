/**
 * The document the HTML viewer shows while **Mark up** is on.
 *
 * The preview's frame is `sandbox=""`, which also keeps its layout from the
 * app, and marks need the places of the words. So this one frame is
 * `sandbox="allow-same-origin"`, as the print preview's is. Nothing in the
 * file can use the shared origin, since three things hold at once:
 *  - the sandbox has no `allow-scripts` (nor forms, popups, top navigation),
 *    and a sandbox stays on a frame wherever it navigates: no page shown in it
 *    ever runs a script, and no script means nobody to use the origin;
 *  - the document carries `PREVIEW_CSP` like every preview, first in its
 *    bytes: no script, no frame, nothing fetched but `data:`;
 *  - the copy is stripped here of what could still take the frame elsewhere
 *    (links, refreshes, nested frames), and the frame takes no input.
 * The first two are the protection. The stripping is parsed, written out and
 * parsed again by the browser, so it is not relied on by itself.
 */
import { buildPreviewDoc } from "./format";

/** The marking frame's whole `sandbox`. Never add a token: with
 *  `allow-scripts` beside this one a file's script could run as the app. */
export const MARKED_SANDBOX = "allow-same-origin";

/** Dropped with all they hold. A `template` shows nothing, unless the frame's
 *  parser makes it a shadow root, whose words could not be read. */
const DROPPED = "script, template, base, link, iframe, frame, frameset, object, embed, portal, meta[http-equiv]";
/** Dropped from every element: navigation, focus, and late loading. `name`
 *  goes because `<img name="body">` makes `document.body` that image, for the
 *  app's reading of the frame too. */
const DROPPED_ATTRIBUTES = new Set(["name", "target", "ping", "download", "autofocus", "loading", "action", "formaction", "srcdoc"]);

/** Height units of a stylesheet. The frame is made as tall as its document,
 *  and a `100vh` block would grow with it, without end. The digits are
 *  bounded: an open run of them costs its square. */
const HEIGHT_UNIT = /(^|[\s:(,+*/]-?)(\d{1,20}(?:\.\d{1,20})?|\.\d{1,20})[sld]?(vh|vb|vmin|vmax)\b/gi;

/** `css` with those units as pixels of a `view`, `[width, height]`. */
export function fixedHeights(css: string, view: readonly [number, number]): string {
  return css.replace(HEIGHT_UNIT, (_all, before: string, number: string, unit: string) => {
    const name = unit.toLowerCase();
    const one = (name === "vmin" ? Math.min(...view) : name === "vmax" ? Math.max(...view) : view[1]) / 100;
    return `${before}${Math.round(Number(number) * one * 100) / 100}px`;
  });
}

/** An HTML file's source as the document to mark: what the preview shows, with
 *  nothing in it that leads anywhere. `view` is the sheet it is laid out on. */
export function buildMarkedDoc(html: string, view: readonly [number, number]): string {
  // Its own document: no script runs in it and nothing is fetched. The methods
  // are taken from the prototypes, since the file's elements can shadow those
  // of its document and its forms.
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const all = (selector: string) => [...Document.prototype.querySelectorAll.call(parsed, selector)];
  const element = Element.prototype;
  for (const found of all(DROPPED)) element.remove.call(found);
  // A field whose id is a property of its form replaces that property.
  const form = document.createElement("form");
  for (const found of all("*")) {
    const name = typeof found.localName === "string" ? found.localName : "";
    for (const attribute of element.getAttributeNames.call(found)) {
      const plain = attribute.toLowerCase();
      if (plain.startsWith("on") || DROPPED_ATTRIBUTES.has(plain)) element.removeAttribute.call(found, attribute);
      // Still a link to its stylesheet, and one to nowhere.
      else if ((name === "a" || name === "area") && /(?:^|:)href$/.test(plain)) element.setAttribute.call(found, attribute, "#");
      else if (plain === "attributename" && /href/i.test(element.getAttribute.call(found, attribute) ?? "")) element.removeAttribute.call(found, attribute);
      else if (plain === "id" && (element.getAttribute.call(found, attribute) ?? "") in form) element.removeAttribute.call(found, attribute);
      else if (plain === "style") element.setAttribute.call(found, attribute, fixedHeights(element.getAttribute.call(found, attribute) ?? "", view));
    }
    if (name === "style") found.textContent = fixedHeights(found.textContent ?? "", view);
  }
  const [root] = all("html") as HTMLElement[];
  const [body] = all("body") as HTMLElement[];
  // The frame shows its whole document, so it never scrolls, and the body
  // hands on what it would have scrolled itself.
  root?.style.setProperty("overflow", "hidden", "important");
  body?.style.setProperty("overflow", "visible", "important");
  return buildPreviewDoc("html", `${/^CSS1/.test(quirks(parsed)) ? "<!doctype html>" : ""}${root?.outerHTML ?? ""}`);
}

/** The document's mode, which its doctype decided. */
function quirks(parsed: Document): string {
  return Object.getOwnPropertyDescriptor(Document.prototype, "compatMode")?.get?.call(parsed) as string ?? "";
}
