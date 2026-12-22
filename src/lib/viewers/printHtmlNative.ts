import { invoke } from "@tauri-apps/api/core";
import type { NativePdfPrint } from "../window/printing";

/**
 * Printing the preview's document on macOS, where a WKWebView ignores the
 * `print()` of a frame: the document goes to the backend as one self-contained
 * file, which prints it from a web view of its own (`commands::print_html`).
 */

/** What the document may load there: what it carries. The preview gets the same
 *  from its sandbox and the app's own policy, neither of which goes with it. */
const PRINT_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:";

/** `img`, already decoded in the preview, as a data URL: a blob URL means
 *  nothing outside the page that made it. */
function imageData(img: HTMLImageElement): string {
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas for the image");
  ctx.drawImage(img, 0, 0);
  return canvas.toDataURL("image/png");
}

/** The preview's document as it stands (options, page order and copies are
 *  already in it), as one inert HTML file. */
export function printableHtml(doc: Document): string {
  const root = doc.documentElement.cloneNode(true) as HTMLElement;
  const shown = doc.querySelectorAll("img");
  root.querySelectorAll("img").forEach((img, i) => {
    if (!img.src.startsWith("blob:")) return;
    if (shown[i].naturalWidth > 0) img.src = imageData(shown[i]);
    else img.removeAttribute("src");
  });
  root.querySelectorAll("script, base, link, meta[http-equiv]").forEach((el) => el.remove());
  const csp = doc.createElement("meta");
  csp.httpEquiv = "Content-Security-Policy";
  csp.content = PRINT_CSP;
  const charset = doc.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  (root.querySelector("head") ?? root).prepend(charset, csp);
  return (doc.compatMode === "CSS1Compat" ? "<!DOCTYPE html>" : "") + root.outerHTML;
}

/** Print `doc` through the system panel on a sheet of `cm` (width, height). */
export async function printHtmlNative(
  doc: Document,
  [w, h]: readonly [number, number],
): Promise<NativePdfPrint> {
  return invoke<NativePdfPrint>("print_html_native", {
    html: printableHtml(doc),
    title: doc.title,
    sheet: { w, h },
  });
}
