import { readableScreen, type ReadableBufferLike } from "../../../mobile-web/src/terminal/readableScreen";
import { inputFrameStart } from "../../../mobile-web/src/terminal/statusLine";
import { agentDeliveryTurn, lastUserInputAt } from "../../stores/activity";
import { readReaderLive } from "./readerLive";
import { typedMarks } from "./typedLanded";

/**
 * Whether a prompt typed into an agent went in, read off the pane's live
 * screen and the CLI's turn hooks.
 *
 * A Chat send types the words and presses Enter into whatever the CLI has up
 * at that moment. Claude Code 2.1.33x's `/auto-mode-setup` finishes in the
 * background and redraws over the box as it saves (2026-12-11, the user's
 * screen): a "yes do it" sent then never reached the box, no turn began, the
 * Chat bubble said "Sending…" for good and the words were gone from the
 * Chat box. So the screen is read once before the words go (a dialog, or a
 * screen the chat cannot read, takes them as its own keys) and again after:
 * words still in the box get their Enter again, and words gone with no turn
 * begun come back to the Chat box.
 */

/** A visible pane's live xterm: a hidden pane is not fed, its screen is stale. */
export interface LiveScreen {
  buffer: ReadableBufferLike;
  rows: number;
  cols: number;
  /** The Reader's label for the pane's agent (`agentLabelOfCmd`). */
  agentLabel: string;
}

/** What the screen takes typed keys as: the input box, a working agent's
 * box (the CLI queues the prompt), or a dialog / screen of the CLI's own. */
export type ScreenInput = "box" | "working" | "blocked";

export function screenInput(screen: LiveScreen): ScreenInput {
  const live = readReaderLive(screen.buffer, screen.agentLabel, screen.cols);
  if (live.question || live.stray) return "blocked";
  return live.working ? "working" : "box";
}

/** Whether the input box on `screen` holds `message`, typed but not sent.
 * Claude Code's dimmed suggestion in an empty box is not a typed prompt. */
export function promptInBox(screen: LiveScreen, message: string): boolean {
  const live = readReaderLive(screen.buffer, screen.agentLabel, screen.cols);
  if (live.question || live.stray || live.suggestion) return false;
  const { lines } = readableScreen(screen.buffer, screen.rows, { plain: true });
  const start = inputFrameStart(lines, screen.agentLabel);
  if (start >= lines.length) return false;
  return typedMarks(lines.slice(start).map((line) => line.text).join("\n"), message) > 0;
}

/** Why a sent prompt did not reach the agent: a dialog or the CLI's own
 * screen was up after it, or the input box was back without it. */
export type LostReason = "dialog" | "dropped";

export const LANDING_CHECK_MS = 2_500;
export const LANDING_TRIES = 3;

export interface LandingWatch {
  ptyId: string;
  message: string;
  /** When the words started going in. */
  since: number;
  screen: () => LiveScreen | null;
  /** Enter alone; false when the tab's input is gone. */
  press: () => Promise<boolean>;
  /** False once the tab moved on (another pane, another input). */
  stillOurs: () => boolean;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Watch a prompt typed into an idle box whose CLI reports turns through its
 * hooks: "went" once a turn began at or after `since` or the agent works,
 * "lost" when no turn began and the words are neither in the box nor taken
 * (see {@link LostReason}), "unknown" when the screen cannot tell or the user
 * took over the tab (their keys are theirs). Words still in the box get Enter
 * again, at most {@link LANDING_TRIES} times.
 */
export async function watchPromptLanding(watch: LandingWatch): Promise<"went" | LostReason | "unknown"> {
  const sleep = watch.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const typedAt = lastUserInputAt(watch.ptyId);
  for (let attempt = 0; attempt < LANDING_TRIES; attempt += 1) {
    await sleep(LANDING_CHECK_MS);
    if ((agentDeliveryTurn(watch.ptyId)?.startedAt ?? 0) >= watch.since) return "went";
    if (!watch.stillOurs() || lastUserInputAt(watch.ptyId) !== typedAt) return "unknown";
    const screen = watch.screen();
    if (!screen) return "unknown";
    const reading = screenInput(screen);
    if (reading === "working") return "went";
    if (reading === "blocked") return "dialog";
    if (!promptInBox(screen, watch.message)) return "dropped";
    if (!(await watch.press().catch(() => false))) return "unknown";
  }
  return (agentDeliveryTurn(watch.ptyId)?.startedAt ?? 0) >= watch.since ? "went" : "unknown";
}
