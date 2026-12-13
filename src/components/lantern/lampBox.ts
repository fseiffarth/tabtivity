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
