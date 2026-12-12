import type { SentAgentPrompt } from "../../../stores/agents/agentPrompts";
import type { TabEntry } from "../../../stores/tabs";
import { foldPrompt, rowOfTab, SAME_PROMPT_MS } from "./adopt";

/**
 * Where each prompt of a chat was sent from — the desktop or a paired phone —
 * read off the project's prompt history. Every prompt reaches that history
 * with its sender: the phone's composer records its sends with its device
 * (`MobileBridgeHost` `recordTabPrompt`, the scheduler for a held one), and
 * one sent from the desktop's Chat or typed into the terminal is adopted from
 * the transcript (`adopt`, run by `stores/agents/agentModels`). A row names the phone by
 * `phone_device`, and by `phone_name` as it was called when the row was
 * written. A bubble no row matches has no known origin and gets no mark.
 */
export type PromptOrigin = { from: "desktop" } | { from: "phone"; name?: string };

/** The part of a chat bubble the match reads. */
export interface OriginTurn {
  key: string;
  text: string;
  /** The transcript's text was bounded: only its opening is compared. */
  cut: boolean;
  stamp?: string;
}

function sameText(recorded: string, seen: string, cut: boolean): boolean {
  const a = foldPrompt(recorded);
  const b = foldPrompt(seen);
  if (!b) return false;
  if (cut || b.endsWith("…")) return a.startsWith(b.replace(/…$/u, ""));
  return a === b;
}

/**
 * Each prompt bubble's origin, by its key. A bubble takes the history row of
 * this tab with the same words sent nearest its own time (within
 * `SAME_PROMPT_MS`); each row goes to one bubble only, so "continue" sent
 * twice — once from each screen — keeps two marks apart.
 */
export function promptOrigins(
  history: readonly SentAgentPrompt[],
  turns: readonly OriginTurn[],
  tab: TabEntry,
): ReadonlyMap<string, PromptOrigin> {
  const origins = new Map<string, PromptOrigin>();
  const rows = history
    .filter((row) => rowOfTab(row, tab))
    .map((row) => ({ row, at: Date.parse(row.sent_at) }))
    .filter((item) => Number.isFinite(item.at));
  if (rows.length === 0) return origins;
  const taken = new Set<number>();
  for (const turn of turns) {
    const at = turn.stamp ? Date.parse(turn.stamp) : NaN;
    if (!Number.isFinite(at)) continue;
    let best = -1;
    let bestGap = Infinity;
    rows.forEach((item, index) => {
      if (taken.has(index)) return;
      const gap = Math.abs(item.at - at);
      if (gap > SAME_PROMPT_MS || gap >= bestGap || !sameText(item.row.message, turn.text, turn.cut)) return;
      best = index;
      bestGap = gap;
    });
    if (best < 0) continue;
    taken.add(best);
    const { row } = rows[best];
    origins.set(turn.key, row.phone_device ? { from: "phone", name: row.phone_name || undefined } : { from: "desktop" });
  }
  return origins;
}
