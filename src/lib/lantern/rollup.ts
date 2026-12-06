/**
 * One lamp for many: a project's lamp in the project strip shows its most
 * urgent agent tab (plan B1). Pure, no store or i18n import.
 */
import type { LanternState } from "./look";

export interface RolledLamp {
  state: LanternState;
  cli: string;
}

/** Most urgent first: an agent asking, one cut off, one working, a finished
 *  turn nobody saw, a busy shell, an idle agent, then an idle shell. */
const URGENCY: readonly string[] = ["question", "interrupted", "working", "done", "shell-busy", "idle"];

/** The lamp that speaks for `lamps` (the first of the most urgent state, so
 *  the strip's order breaks ties), or null with nothing to show. A scope whose
 *  only tabs are idle shells shows no lamp: nothing there is an agent. */
export function rollupLantern(lamps: readonly RolledLamp[]): RolledLamp | null {
  let best: RolledLamp | null = null;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const lamp of lamps) {
    const rank = URGENCY.indexOf(lamp.state);
    const at = rank === -1 ? URGENCY.length : rank;
    if (at < bestRank) {
      best = lamp;
      bestRank = at;
    }
  }
  if (best && bestRank === URGENCY.length && lamps.every((lamp) => lamp.state === "shell-idle")) return null;
  return best;
}
