import { agentFamily } from "../../../shared/agentComposer";
import { agentWork } from "./agentBusy";
import { isAntigravityTab, readAntigravityFirstRun } from "./antigravity";
import { isLiveEcho } from "./chatTurns";
import { isCursorTab } from "./cursorAgent";
import { isMuseTab } from "./muse";
import { museKeyEntryShown, readMuseDialog } from "./museDialogs";
import { isOpenCodeTab, readOpenCodeNotice } from "./openCodeMini";
import type { ReadableLine } from "./readableScreen";
import { dialogFooterShown, draftHoldsDialog, pressHintShown, readClaudeAutoModePage, readCodexHooksPage, readReviewStep, readSelectPrompt, readStrayDialog, type SelectPrompt } from "./selectPrompt";
import { inputFrameStart } from "./statusLine";
import { isVibeTab, readVibeDialog, vibeKeyEntryShown } from "./vibe";

/**
 * Whether the rows above the input frame the screen shows cannot be a dialog of
 * this agent's, because the agent hides its input box while one is up.
 *
 * Claude Code does: a permission prompt, its own question, a picker or the
 * review step all replace the box (none of the 537 dialog frames captured from
 * 2.1.318 to 2.1.327 has one). So where a box is on screen, the rows above it
 * are output — an answer whose numbered list leads with `>` or `→` reads as a
 * highlighted dialog row otherwise, and the chat showed a question card where
 * the agent asked nothing.
 *
 * Cursor's too: its approvals, trust page and pickers draw no footer (28
 * frames, 2026.11.22), and its frame is found only with one, so answer text
 * quoting `Run (once) (y)` rows above the box is not a dialog whose `y` the
 * Chat would type into the prompt. The other CLIs keep (or draw) a `›`/`>` box
 * where a dialog sits, and have not been captured the same way. The desktop Reader
 * (`readReaderLive`) and the phone (`readLiveQuestion`) both ask this.
 *
 * One exception, Claude Code 2.1.339+: a dialog waits while the box holds
 * unsent text, and then the box stays on screen under it, the dialog's own
 * footer saying so (`draftHoldsDialog`, `Send or clear your message to
 * answer`). `tail` is the screen above the frame; with that footer last in it
 * the rows above are the dialog (the last row only: a sentence of output
 * that ends alike is not one).
 */
export function boxHidesDialog(agentLabel: string | undefined, frameFound: boolean, tail: readonly { text: string }[] = []): boolean {
  if (frameFound && agentFamily(agentLabel ?? "") === "claude" && draftHoldsDialog(tail, 1)) return false;
  return frameFound && (agentFamily(agentLabel ?? "") === "claude" || isCursorTab(agentLabel));
}

/** A page that takes the place of the input box, whose highlighted row (`›`,
 * `>`) reads as that box: found on the whole screen, not on what is left once
 * the box is cut off. Codex's hooks, Antigravity's first run, all of
 * Vibe's and Muse's. */
export function readOwnPage(screen: readonly ReadableLine[], agentLabel: string): SelectPrompt | null {
  return readCodexHooksPage(screen, agentLabel)
    ?? (isAntigravityTab(agentLabel) ? readAntigravityFirstRun(screen) : null)
    ?? (isVibeTab(agentLabel) ? readVibeDialog(screen) : null)
    ?? (isMuseTab(agentLabel) ? readMuseDialog(screen) : null);
}

/**
 * The phone's reading of the choice the session is waiting on — the desktop
 * Reader's (`readReaderLive`) over the phone's own screen rows.
 *
 * `tail` is the screen after the last echoed prompt with the input frame cut
 * off (or Codex's whole hooks page); `screen` is the whole live screen, frame
 * included, which says whether a box is on it.
 */
export function readLiveQuestion(
  tail: readonly ReadableLine[],
  screen: readonly ReadableLine[],
  agentLabel: string,
  columns?: number,
): SelectPrompt | null {
  if (tail.length === 0) return null;
  // `liveTail` hands the whole screen over for one.
  const ownPage = readOwnPage(tail, agentLabel);
  if (ownPage) return ownPage;
  // A page that names its own keys (`Press enter to save`) holds no input box.
  const noFrame = pressHintShown(screen) || inputFrameStart(screen, agentLabel) >= screen.length;
  if (boxHidesDialog(agentLabel, !noFrame, tail)) return null;
  // OpenCode's notice (`What's new`) takes every key until closed.
  return (isOpenCodeTab(agentLabel) ? readOpenCodeNotice(tail) : null)
    ?? readClaudeAutoModePage(tail, agentLabel)
    ?? readSelectPrompt(tail, agentLabel, columns) ?? readReviewStep(tail, agentLabel)
    // No input box and no busy row: a first run's own screen (Claude
    // Code's theme picker, a `Press Enter to continue`).
    ?? (noFrame && !agentWork(screen) ? readStrayDialog(tail, columns) : null);
}

/** Whether the screen holds something to answer that has no rows to read off:
 * a dialog's footer, a page's own key (`Press enter to save`), a key field. */
export function dialogUnread(screen: readonly ReadableLine[], agentLabel: string): boolean {
  return dialogFooterShown(screen) || pressHintShown(screen) || vibeKeyEntryShown(screen, agentLabel) || museKeyEntryShown(screen, agentLabel);
}

/**
 * Whether the session's screen shows a dialog that is waiting on an answer,
 * whichever view is open (the Chat's own reading exists only while it is). A
 * command typed then goes into the dialog and its Enter answers it: `/model`
 * ticked the data-use box of Antigravity's terms step, and would take the
 * highlighted row of a permission prompt.
 */
export function dialogWaiting(screen: readonly ReadableLine[], agentLabel: string, columns?: number): boolean {
  if (dialogUnread(screen, agentLabel) || readOwnPage(screen, agentLabel)) return true;
  const above = screen.slice(0, inputFrameStart(screen, agentLabel));
  let start = 0;
  above.forEach((line, index) => { if (isLiveEcho(line, agentLabel)) start = index + 1; });
  return readLiveQuestion(above.slice(start), screen, agentLabel, columns) !== null;
}
