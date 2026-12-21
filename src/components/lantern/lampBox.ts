import { centreInside, visibleBox, type Box } from "../../lib/lantern/threadLayout";

/** The scroller a tab's lamp sits in: it cuts off the tabs scrolled past it,
 *  which keep a box of their own beside or under whatever is drawn there. */
export const LAMP_STRIP = ".tab-strip";

/** Where a tab's lamp is drawn, or `null` when the user cannot see it: a
 *  hidden pane, off the window, or scrolled out of its tab strip. */
export function shownLampBox(lamp: HTMLElement): Box | null {
  const { left, top, width, height } = lamp.getBoundingClientRect();
  const box = { left, top, width, height };
  if (!visibleBox(box, { width: window.innerWidth, height: window.innerHeight })) return null;
  const strip = lamp.closest<HTMLElement>(LAMP_STRIP);
  return strip && !centreInside(box, strip.getBoundingClientRect()) ? null : box;
}

/** Where a thread meets a tab's lamp: `box` is the lamp itself when shown;
 *  when the lamp is scrolled out of its strip, the strip's counted chevron
 *  on that side (`edge`), so the thread runs to where the hidden tab is.
 *  `base` is the strip's bottom, the line the rail's lanes hang from (a lamp
 *  outside any strip hangs them from its own foot). `null`: nothing to draw
 *  to (a hidden pane, off the window, or a strip with no chevron there). */
export interface LampPlacement {
  box: Box;
  base: number;
  edge?: "left" | "right";
}

export function lampPlacement(lamp: HTMLElement): LampPlacement | null {
  const { left, top, width, height } = lamp.getBoundingClientRect();
  const box = { left, top, width, height };
  if (width <= 0 || height <= 0) return null;
  const strip = lamp.closest<HTMLElement>(LAMP_STRIP);
  if (!strip) return visibleBox(box, { width: window.innerWidth, height: window.innerHeight }) ? { box, base: top + height + 3 } : null;
  const clip = strip.getBoundingClientRect();
  const base = clip.top + clip.height;
  if (centreInside(box, clip)) return visibleBox(box, { width: window.innerWidth, height: window.innerHeight }) ? { box, base } : null;
  const edge = left + width / 2 < clip.left ? "left" : "right";
  const chevron = strip.parentElement?.querySelector<HTMLElement>(`:scope > .tab-scroll-btn.${edge}`);
  if (!chevron) return null;
  const c = chevron.getBoundingClientRect();
  const chevronBox = { left: c.left, top: c.top, width: c.width, height: c.height };
  if (!visibleBox(chevronBox, { width: window.innerWidth, height: window.innerHeight })) return null;
  return { box: chevronBox, base, edge };
}
