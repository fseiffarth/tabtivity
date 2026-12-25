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

/**
 * The margin, in cm, that the print system (not the document) must supply on
 * each sheet; 0 for none. A flowing document (no `.print-page`) carries its
 * margins as body padding, which a paged layout applies to the first and last
 * page only, so every page from the second on would start at the paper's edge.
 * A paged document pads each sheet itself. `zoom` is the body's, which scales
 * its padding: `pad × zoom` is what page one shows today.
 */
export function flowMarginCm(doc: Document, padCm: number, scale: number): number {
  return doc.querySelector(".print-page") ? 0 : (padCm * scale) / 100;
}

/** The preview's document as it stands (options, page order and copies are
 *  already in it), as one inert HTML file. With `margin`, the print system
 *  supplies the margins and the body drops its own. */
export function printableHtml(doc: Document, margin = 0): string {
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
  const head = root.querySelector("head") ?? root;
  head.prepend(charset, csp);
  if (margin > 0) {
    const unpad = doc.createElement("style");
    unpad.textContent = "@media print{html body{padding:0!important}}";
    head.append(unpad);
  }
  return (doc.compatMode === "CSS1Compat" ? "<!DOCTYPE html>" : "") + root.outerHTML;
}

/** Print `doc` through the system panel on a sheet of `cm` (width, height),
 *  with `margin` cm on every page (`flowMarginCm`). */
export async function printHtmlNative(
  doc: Document,
  [w, h]: readonly [number, number],
  margin = 0,
): Promise<NativePdfPrint> {
  return invoke<NativePdfPrint>("print_html_native", {
    html: printableHtml(doc, margin),
    title: doc.title,
    sheet: { w, h },
    ...(margin > 0 ? { margin } : {}),
  });
}
