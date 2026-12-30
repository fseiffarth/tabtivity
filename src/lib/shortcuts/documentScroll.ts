/**
 * Scrolling a document tab from the keyboard — steering's scroll level on a
 * tab that is not a terminal (a PDF, Markdown, code, a table…).
 *
 * Every viewer draws its document in its own scrolling box, so rather than
 * know each one, steering scrolls the largest box in the tab's pane that
 * scrolls vertically. Toolbars, outlines and thumbnail strips scroll too, but
 * the document's box is the biggest. The box keeps its place when steering
 * leaves the level: unlike a terminal, nothing types into it.
 */

/** How many elements the search for the scrolling box looks at, at most —
 *  a PDF's text layers hold thousands of spans, none of them the box. */
const SEARCH_LIMIT = 3000;

function scrolls(el: HTMLElement): boolean {
  return el.scrollHeight > el.clientHeight + 1 && /(auto|scroll|overlay)/.test(getComputedStyle(el).overflowY);
}

/** The active tab's pane on screen: a tab key can sit in several scopes'
 *  panes (the hidden ones are zero-sized), and the root overlay's attach-only
 *  panes carry no scope. */
export function paneFor(scope: string, tabKey: string): HTMLElement | null {
  const panes = Array.from(
    document.querySelectorAll<HTMLElement>(`.center-pane[data-tab-key="${CSS.escape(tabKey)}"]`),
  );
  return (
    panes.find((el) => {
      const own = el.dataset.scopeKey;
      if (own !== undefined && own !== scope) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }) ?? null
  );
}

/**
 * The largest box under `root` (never `root` itself) that scrolls now, or
 * null. Breadth first and never into a box already found: the document's box
 * sits near the top, and what it holds is the document itself.
 */
function scrollerBelow(root: HTMLElement): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestArea = 0;
  const queue: HTMLElement[] = [root];
  for (let seen = 0; queue.length > 0 && seen < SEARCH_LIMIT; seen++) {
    const el = queue.shift()!;
    if (el !== root && scrolls(el)) {
      const area = el.clientWidth * el.clientHeight;
      if (area > bestArea || !best) {
        best = el;
        bestArea = area;
      }
      continue;
    }
    for (const child of Array.from(el.children)) {
      if (child instanceof HTMLElement) queue.push(child);
    }
  }
  return best;
}

/**
 * The largest box inside `root` that scrolls now, scoped to one element (a
 * Reader view's viewer half, say): `root` itself when it scrolls and nothing
 * below it does. Null when nothing there scrolls (a short file, a picture, a
 * page in a frame).
 */
export function largestScroller(root: HTMLElement): HTMLElement | null {
  return scrollerBelow(root) ?? (scrolls(root) ? root : null);
}

/** Give Work here the active document's editing caret, even in a short file
 *  with no scrolling box. Keep the selection and viewport where they were. */
export function focusDocumentEditor(scope: string, tabKey: string): boolean {
  const pane = paneFor(scope, tabKey);
  if (!pane) return false;
  for (const editor of pane.querySelectorAll<HTMLTextAreaElement>("textarea.file-viewer-editor:not(:disabled):not([readonly])")) {
    if (!documentControlVisible(editor, pane)) continue;
    editor.focus({ preventScroll: true });
    if (document.activeElement === editor) return true;
  }
  return false;
}

/** TeX workspaces retain their other files under display:none ancestors. */
function documentControlVisible(el: HTMLElement, pane: HTMLElement): boolean {
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (node.hidden || node.inert || node.hasAttribute("inert") || style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
    if (node === pane) break;
  }
  return true;
}

/** A just-opened file can still be reading when Work hands it the keyboard.
 * Retry only while its visible loading placeholder remains, and stop if the
 * caller's visit changes or the user presses another key / points elsewhere. */
export function focusDocumentEditorWhenReady(scope: string, tabKey: string, current: () => boolean): () => void {
  let timer: number | null = null;
  const cancel = () => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    document.removeEventListener("keydown", cancel, true);
    document.removeEventListener("pointerdown", cancel, true);
  };
  const attempt = (tries: number) => {
    if (!current() || focusDocumentEditor(scope, tabKey) || tries === 0) {
      cancel();
      return;
    }
    const pane = paneFor(scope, tabKey);
    const loading = pane && Array.from(pane.querySelectorAll<HTMLElement>(".file-viewer-loading"))
      .some((el) => documentControlVisible(el, pane));
    if (!loading) {
      cancel();
      return;
    }
    timer = window.setTimeout(() => attempt(tries - 1), 50);
  };
  document.addEventListener("keydown", cancel, true);
  document.addEventListener("pointerdown", cancel, true);
  attempt(20);
  return cancel;
}

/**
 * The document's scrolling box in the tab's pane — the largest that can
 * scroll now — or null when nothing in it scrolls (a short file, a picture,
 * a page in a frame).
 */
export function documentScroller(scope: string, tabKey: string): HTMLElement | null {
  const pane = paneFor(scope, tabKey);
  return pane ? scrollerBelow(pane) : null;
}

/** The least a scroll moves, however short the box: past the Chat's margin for
 *  "still at the end" (24 px), or new output would pull a small step back. */
export const MIN_SCROLL_PX = 48;

/** Scroll `box` `pages` screens (negative = up). False for 0 pages. */
export function scrollBox(box: HTMLElement, pages: number): boolean {
  if (pages === 0) return false;
  // A little under a whole screen, so a line read last stays in sight.
  box.scrollTop += Math.sign(pages) * Math.max(MIN_SCROLL_PX, Math.round(box.clientHeight * Math.abs(pages) * 0.9));
  return true;
}

/** Scroll the document `pages` screens (negative = up). False when nothing
 *  in the tab scrolls. */
export function scrollDocument(scope: string, tabKey: string, pages: number): boolean {
  const box = documentScroller(scope, tabKey);
  return box ? scrollBox(box, pages) : false;
}

/** To the document's end. */
export function scrollDocumentToEnd(scope: string, tabKey: string): void {
  const box = documentScroller(scope, tabKey);
  if (box) box.scrollTop = box.scrollHeight;
}
