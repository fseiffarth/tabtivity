import { resolveTheme } from "../../stores/settings";
import { terminalPalette } from "../../lib/terminal/terminalPalette";
import { storageKey } from "../../lib/brand";

export function terminalTheme(scheme: string | undefined) {
  // "system" never reaches the CSS unresolved (stores/settings.applyTheme
  // resolves it against the OS preference) and must not reach this mapping
  // unresolved either — the terminal is the largest surface in the window, and
  // an unrecognized scheme here would silently paint the fancy_dark palette
  // inside a light window. (An OS flip while the app is open re-themes the
  // window live but an open terminal only on its next theme write — accepted.)
  return terminalPalette(scheme ? resolveTheme(scheme) : scheme);
}

// Agent-terminal zoom. Agent TUIs (Claude, Codex, …) render dense layouts, so
// zoomable agent panes let the user scale the font with Ctrl+wheel / Ctrl +/-/0.
// The chosen size is a single global preference (one knob for every agent pane),
// persisted in localStorage — mirrors the view-pref pattern used by FileTree /
// GitHistory — and broadcast on a window event so all open agent panes restyle
// live, not just the one being scrolled. Non-agent shells keep the fixed default.
export const AGENT_FONT_KEY = storageKey("agentTermFontSize");
export const AGENT_ZOOM_EVENT = "app-agent-zoom";
export const DEFAULT_FONT_SIZE = 13;
const MIN_FONT_SIZE = 8;
const MAX_FONT_SIZE = 32;

export function clampFontSize(n: number): number {
  return Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, Math.round(n)));
}

export function readAgentFontSize(): number {
  try {
    const raw = localStorage.getItem(AGENT_FONT_KEY);
    if (raw) return clampFontSize(parseInt(raw, 10) || DEFAULT_FONT_SIZE);
  } catch {
    /* ignore storage failures */
  }
  return DEFAULT_FONT_SIZE;
}

/** Remove the xterm elements from a pane container, and only those. The pane's
 *  cards (sign-in, undo clear, version drift, key-select legend) are React
 *  portals into the same node: removing one behind React's back makes React's
 *  own removal throw `NotFoundError` when the card later unmounts — on a tab
 *  close that aborts the whole window's tree (a black main window). */
export function sweepXtermElements(container: HTMLElement) {
  for (const el of Array.from(container.children)) {
    if (el.classList.contains("xterm")) el.remove();
  }
}
