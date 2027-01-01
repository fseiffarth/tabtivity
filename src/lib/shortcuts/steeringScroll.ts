/**
 * Steering's scroll level (Inside a tab): what its keys do to the active tab's
 * terminal, Chat or document. The same keys as the phone's steering: ↑/↓
 * scroll (held, they run on; Shift: a screen), → goes to the live end or the
 * document's end, ← back out to the tabs. PgUp / PgDn scroll a screen, from
 * the tab level too (`useSteering` steps inside first).
 *
 * A Reader's Diffs / Data view (`lib/agents/readerSteering`) answers first: it
 * walks its own items with ↑/↓ and scrolls with ←/→, half a screen (Shift: a
 * whole one), which is also what PgUp / PgDn reach it as.
 */
import { readerInsideFor } from "../agents/readerSteering";
import { scrollTerminal, scrollTerminalToLive } from "../terminal/terminalScroll";
import { scrollDocument, scrollDocumentToEnd } from "./documentScroll";
import type { SteeringAction } from "./steeringBindings";

/** Screens one ↑/↓ press scrolls: a few lines, so a held key reads as motion. */
const STEP_PAGES = 0.15;

/** What the level scrolls: a live terminal's pane, else the active tab. */
export interface ScrollTarget {
  pty: string | null;
  doc: { scope: string; key: string } | null;
}

/** `leave`: out to the tabs. `through`: not a scroll key, the tab level's own
 *  meaning (Work here, the prompt, the queue keys). */
export type ScrollResult = "handled" | "leave" | "through";

let leftHeld = false;

/** Whether `e` repeats the key that just left the level: still held, it would
 *  run on through the tabs. */
export function repeatsLeave(e: Pick<KeyboardEvent, "repeat">): boolean {
  if (!e.repeat) leftHeld = false;
  return leftHeld;
}

function leave(): ScrollResult {
  leftHeld = true;
  return "leave";
}

export function steerInside(action: SteeringAction | null, e: KeyboardEvent, { pty, doc }: ScrollTarget): ScrollResult {
  const scroll = (pages: number): ScrollResult => {
    if (pty) scrollTerminal(pty, pages);
    else if (doc) scrollDocument(doc.scope, doc.key, pages);
    return "handled";
  };
  const page = action === "pageUp" ? -1 : action === "pageDown" ? 1 : 0;

  const inside = pty && action ? readerInsideFor(pty) : null;
  if (inside && action) {
    const result = page
      ? inside.key(page < 0 ? "left" : "right", new KeyboardEvent("keydown", { key: e.key, shiftKey: true, repeat: e.repeat }))
      : inside.key(action, e);
    if (result === "leave") return leave();
    if (result === "handled") return "handled";
    if (action === "left" || action === "right") return scroll((action === "right" ? 1 : -1) * (e.shiftKey ? 1 : 0.5));
  }
  if (page) return scroll(page);

  switch (action) {
    case "up":
    case "down":
      return scroll((action === "down" ? 1 : -1) * (e.shiftKey ? 1 : STEP_PAGES));
    case "right":
      if (pty) scrollTerminalToLive(pty);
      else if (doc) scrollDocumentToEnd(doc.scope, doc.key);
      return "handled";
    case "left":
      return e.repeat ? "handled" : leave();
    case "work":
    case "agentPrompt":
    case "queueSend":
    case "queuePull":
      return "through";
    default:
      return "handled";
  }
}
