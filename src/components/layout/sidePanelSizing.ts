// How long the pointer must rest on the edge rail before the panel reveals
// itself. The hover-open used to be instant, fired by a mousemove anywhere in
// an 8px band at the window edge — and once the rail became a full-height bar
// sitting on that band, every approach to a tab crossed it: the panel opened
// on some OTHER view, the rail unmounted, and the button vanished from under a
// click that had not landed yet. That is what made the tabs feel unreliable.
// A dwell makes hover-open deliberate, and a dwell that settles on a tab opens
// the panel on THAT tab's view — the very thing the click would have done — so
// whichever of press and dwell comes first, the user gets what they pointed at.
// Crossing a tab on the way to another restarts the dwell for the new one.
export const RAIL_DWELL_MS = 400;
// How long a hover-opened panel waits for the pointer before it gives up on it
// (see `hoverGuard`). Longer than the panel's slide (--transition-slow, 240ms)
// so a pointer resting where the panel is about to arrive is found under it.
export const HOVER_GUARD_MS = 450;

// Side-panel width bounds. The default matches the historical fixed 280px so
// existing installs (no stored width) look unchanged; the max is capped against
// the live window so the panel can never swallow the whole workspace.
const SIDE_PANEL_MIN = 220;
export const SIDE_PANEL_DEFAULT = 280;
// Dragging the sash narrower than this closes the panel (VS Code's snap); the
// last good width is kept for the next open.
export const SIDE_PANEL_SNAP = SIDE_PANEL_MIN - 60;
/** The always-present edge rail's width in px (`--side-rail-w`). */
export function railWidthPx(): number {
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--side-rail-w"));
  return Number.isFinite(v) ? v : 26;
}
export function clampPanelWidth(px: number): number {
  const max = Math.max(SIDE_PANEL_MIN, Math.min(900, window.innerWidth - 240 - railWidthPx()));
  return Math.round(Math.max(SIDE_PANEL_MIN, Math.min(max, px)));
}
