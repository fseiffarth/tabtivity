/**
 * Beamer's `.nav` file → which base page belongs to which frame.
 *
 * A Beamer frame with overlays (`\pause`, `\only<2>`, `\uncover<3->`, an
 * algorithm revealed line by line) compiles to several PDF pages, and the deck
 * makes one slide per page. Only the presenter cares that those slides are the
 * steps of ONE frame (`SlideAnchor.frame`, `model.overlayLeads`): the counter,
 * the next-slide preview and ↑/↓ count frames, as the speaker does.
 *
 * The `.nav` the build writes beside the PDF says it exactly: one
 * `\beamer@framepages {first}{last}` line per frame, in order, and one
 * `\beamer@documentpages {N}` line with the page count. No heuristic (SyncTeX
 * lines, page text) can tell a frame's second overlay from a new frame with the
 * same title; this can. Pure, no I/O.
 */

/** `x.pdf` → `x.nav`, the file Beamer writes beside the PDF. */
export function navPathForPdf(pdfPath: string): string {
  return pdfPath.replace(/\.pdf$/i, "") + ".nav";
}

/**
 * Page (1-based) → frame (1-based) from a `.nav` file's text, or null when the
 * file does not describe a PDF of `numPages` pages — a `.nav` left over from an
 * older build, or one for another document, must not group pages that are no
 * longer one frame.
 */
export function parseBeamerNav(text: string, numPages: number): Map<number, number> | null {
  const docPages = /\\beamer@documentpages\s*\{(\d+)\}/.exec(text);
  if (!docPages || Number(docPages[1]) !== numPages) return null;
  const out = new Map<number, number>();
  const re = /\\beamer@framepages\s*\{(\d+)\}\s*\{(\d+)\}/g;
  let frame = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const first = Number(m[1]);
    const last = Number(m[2]);
    if (!(first >= 1 && last >= first && last <= numPages)) return null;
    frame += 1;
    for (let p = first; p <= last; p += 1) out.set(p, frame);
  }
  return out.size > 0 ? out : null;
}
