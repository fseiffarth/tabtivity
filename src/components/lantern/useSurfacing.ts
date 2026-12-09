import { useLayoutEffect, useRef, type RefObject } from "react";

import { useLanternCalm } from "../../hooks/useUiStyle";
import { newlySurfaced } from "../../lib/lantern/quay";
import { flipFrom, visibleBox } from "../../lib/lantern/threadLayout";

/** `--ln-t-dock` / `--ln-ease-dock` (lantern-tokens.css), for the Web
 *  Animations call that cannot read a custom property itself. */
const DOCK_MS = 420;
const DOCK_EASE = "cubic-bezier(0.34, 1.36, 0.64, 1)";
/** How long a card keeps `data-arriving` (its CSS fade is 140 ms). */
const ARRIVE_MS = 400;

/**
 * Surfacing (plan B3, concept §3.1): when a card with an agent's lamp joins the
 * Quay, that agent's lamp in the tab strip flies up into the card — a FLIP of
 * the card's own lamp (it starts drawn over the tab's lamp and plays back to
 * its place: `transform` only, `--t-dock`, `--ease-dock`). Every new card also
 * fades in (`data-arriving`, CSS). Calm motion (the switch, reduced motion,
 * the CPU paint path, Energy Saver) drops the flight; the CSS keeps only the
 * fade, or nothing on the CPU path. The band's first reading surfaces nothing,
 * and a lamp that is not on screen (a hidden pane, a scrolled strip) has
 * nowhere to fly from.
 */
export function useSurfacing(band: RefObject<HTMLElement>, cards: readonly { id: string; ptyId?: string }[]): void {
  const calm = useLanternCalm();
  const seen = useRef<Set<string> | null>(null);
  useLayoutEffect(() => {
    const arrived = newlySurfaced(seen.current, cards);
    seen.current = new Set(cards.map((card) => card.id));
    const root = band.current;
    if (!root || arrived.length === 0) return;
    const byId = new Map([...root.querySelectorAll<HTMLElement>("[data-quay-id]")].map((el) => [el.dataset.quayId, el]));
    for (const id of arrived) {
      const card = byId.get(id);
      if (!card) continue;
      card.setAttribute("data-arriving", "");
      // Not cleared on a re-render: the mark must come off whatever happens next.
      window.setTimeout(() => card.removeAttribute("data-arriving"), ARRIVE_MS);
      const ptyId = cards.find((c) => c.id === id)?.ptyId;
      if (calm || !ptyId) continue;
      const lamp = card.querySelector<HTMLElement>("[data-ln-quay-pty]");
      const source = [...document.querySelectorAll<HTMLElement>(".ln-tab-lamp[data-ln-pty]")].find((el) => el.dataset.lnPty === ptyId);
      if (!lamp || !source || typeof lamp.animate !== "function") continue;
      const from = source.getBoundingClientRect();
      if (!visibleBox(from, { width: window.innerWidth, height: window.innerHeight })) continue;
      const { dx, dy, scale } = flipFrom(from, lamp.getBoundingClientRect());
      lamp.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${scale})` }, { transform: "none" }], {
        duration: DOCK_MS,
        easing: DOCK_EASE,
      });
    }
  }, [band, cards, calm]);
}
