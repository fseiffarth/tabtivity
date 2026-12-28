/**
 * The Lantern bloom (`docs/lantern_ui_concept.md` §3.3): holding a lamp opens
 * four petals at 12 / 3 / 6 / 9 o'clock — Answer, Open, Stop, Continue in… —
 * each an action the app already has. Calm or the keyboard opens the same four
 * rows, in the same order, as an ordinary menu.
 *
 * Pure, no store or i18n import.
 */
import type { LanternState } from "./look";

export type BloomActionId = "answer" | "open" | "stop" | "continue";

/** The petals' order, clockwise from 12 o'clock; the menu lists them so too. */
export const BLOOM_ORDER: readonly BloomActionId[] = ["answer", "open", "stop", "continue"];

/** How long a press must hold before the bloom opens (plan B4). */
export const BLOOM_HOLD_MS = 450;
/** A press that travels further than this is a drag, not a hold. */
export const BLOOM_SLOP_PX = 6;

export interface BloomInput {
  /** The lamp's roster state (`deriveAgentRosterState`), or a shell's. */
  state: LanternState | string;
  /** A turn is running: Stop has something to stop, a hand-off would cut it. */
  working: boolean;
  /** The tab may hand its work to a new session (`canContinueInAnotherCli`). */
  canHandoff: boolean;
}

export interface BloomAction {
  id: BloomActionId;
  enabled: boolean;
}

/** The four actions, always all four (a petal that cannot act is drawn off,
 *  so the bloom keeps its shape): Answer only while the agent asks, Stop only
 *  while it works, Continue in… only for a tab that can hand off and is not
 *  mid-turn. Open always. */
export function bloomActions(input: BloomInput): BloomAction[] {
  const enabled: Record<BloomActionId, boolean> = {
    answer: input.state === "question",
    open: true,
    stop: input.working,
    continue: input.canHandoff && !input.working,
  };
  return BLOOM_ORDER.map((id) => ({ id, enabled: enabled[id] }));
}

/** Where a petal sits from the lamp's centre, in px (screen y grows down):
 *  Answer above, Open right, Stop below, Continue left. */
export function petalOffset(id: BloomActionId, radius: number): { x: number; y: number } {
  const angle = (BLOOM_ORDER.indexOf(id) * Math.PI) / 2;
  const round = (value: number) => Math.round(value * 100) / 100 + 0;
  return { x: round(Math.sin(angle) * radius), y: round(-Math.cos(angle) * radius) };
}

/** How far the open bloom reaches from its centre on each side, in px. */
export interface BloomReach {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** The bloom's centre, moved just far enough that every petal is inside the
 *  window: a lamp in the tab strip sits closer to the top edge than the bloom
 *  reaches. In a window too small for it, the top and left edges win. */
export function bloomCentre(
  lamp: { x: number; y: number },
  reach: BloomReach,
  viewport: { width: number; height: number },
  margin = 8,
): { x: number; y: number } {
  return {
    x: Math.max(margin + reach.left, Math.min(lamp.x, viewport.width - margin - reach.right)),
    y: Math.max(margin + reach.top, Math.min(lamp.y, viewport.height - margin - reach.bottom)),
  };
}

/** A press became a drag (the tab strip's own gesture takes it). */
export function bloomMoved(from: { x: number; y: number }, to: { x: number; y: number }, slop = BLOOM_SLOP_PX): boolean {
  return Math.hypot(to.x - from.x, to.y - from.y) > slop;
}

/** The keys that open the bloom from a focused lamp, as the menu form. */
export function isBloomKey(event: { key: string; shiftKey?: boolean }): boolean {
  return event.key === "ContextMenu" || (event.key === "F10" && !!event.shiftKey);
}
