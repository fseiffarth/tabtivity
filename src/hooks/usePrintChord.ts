/**
 * Ctrl/Cmd+P prints, as it does in every other app: the focused viewer presses
 * its own Print button (`.file-viewer-print`, the shared `PrintButton`), which
 * opens that viewer's print preview. Mounted once per window (`QuickOpen` in the
 * main window, `DetachedCenterPanel` in a popout).
 *
 * - Nothing focusable under the click (rendered Markdown, a picture) leaves
 *   focus on `body`: the viewer last clicked, still on screen, prints then.
 * - A focused PDF pane keeps the chord: its own handler prints with the page
 *   strip and imposition (`PdfViewer`'s `onHostKeyDown`).
 * - A terminal or text field outside a viewer keeps it too — readline's
 *   previous-history, an agent CLI's own Ctrl+P menu (OpenCode).
 * - Anywhere else the chord is swallowed, printable or not: the webview's own
 *   Ctrl+P would print the whole Tabtivity window, chrome and all.
 */
import { useEffect } from "react";
import { IS_MAC } from "../lib/platform";
import { isEditableTarget } from "./useKeyboard";

/** Whether `e` is the print chord (Ctrl+P; ⌘P on macOS). */
export function isPrintChord(e: KeyboardEvent): boolean {
  const mod = IS_MAC ? e.metaKey : e.ctrlKey;
  return mod && !e.altKey && !e.shiftKey && (e.key === "p" || e.key === "P");
}

/** The Print button that belongs to `viewer` itself, not to a viewer nested in
 *  it (a TeX source with its compiled PDF beside it). */
function ownPrintButton(viewer: Element): HTMLButtonElement | null {
  for (const button of viewer.querySelectorAll<HTMLButtonElement>(".file-viewer-print")) {
    if (button.closest(".file-viewer") === viewer) return button;
  }
  return null;
}

/** The viewer the last click landed in, for a chord pressed with focus on
 *  `body`. Per window: each window has its own module instance. */
let clickedViewer: Element | null = null;

function onPointerDown(e: PointerEvent): void {
  clickedViewer = (e.target as Element | null)?.closest?.(".file-viewer") ?? null;
}

/** The viewer a chord with focus on `target` means, if any. */
function viewerFor(target: Element | null): Element | null {
  const focused = target?.closest?.(".file-viewer");
  if (focused) return focused;
  if (target !== document.body && target !== document.documentElement) return null;
  // Still mounted and shown (a hidden tab's pane has no layout box).
  return clickedViewer?.isConnected && clickedViewer.getClientRects().length > 0 ? clickedViewer : null;
}

/** The window-level print chord; see the module comment. */
export function onPrintChord(e: KeyboardEvent): void {
  if (!isPrintChord(e)) return;
  const target = e.target as Element | null;
  if (target?.closest?.(".file-viewer-pdf-host")) return;
  const viewer = viewerFor(target);
  if (!viewer && isEditableTarget(target)) return;
  e.preventDefault();
  e.stopPropagation();
  const button = viewer ? ownPrintButton(viewer) : null;
  if (button && !button.disabled) button.click();
}

/** The print chord while keyboard steering is on (`useSteering`): steering
 *  owns the keyboard, so focus says nothing — the tab it steers does. Presses
 *  the Print button of the viewer in `pane` (the outermost one: a TeX source,
 *  not the PDF beside it); a PDF's button is its print preview too. False when
 *  the pane holds nothing printable. */
export function printViewerIn(pane: Element | null): boolean {
  const viewer = pane?.querySelector(".file-viewer");
  const button = viewer ? ownPrintButton(viewer) : null;
  if (!button || button.disabled) return false;
  button.click();
  return true;
}

/** Installs `onPrintChord` on `window` (capture phase, ahead of the panes). */
export function usePrintChord(): void {
  useEffect(() => {
    window.addEventListener("keydown", onPrintChord, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onPrintChord, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, []);
}
