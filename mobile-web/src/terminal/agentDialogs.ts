/** The dialogs of one CLI that `readSelectPrompt`'s numbered rows do not fit,
 * asked first for that CLI's tab. */
import { readCodexModelWindow } from "./codexModelWindow";
import { isCursorTab, readCursorDialog, readCursorLogin, readCursorPicker } from "./cursorAgent";
import { isMuseTab } from "./muse";
import { readMuseDialog } from "./museDialogs";
import { readOpenCodeQuestion } from "./openCodeQuestion";
import type { SelectPrompt } from "./selectPrompt";
import { isVibeTab, readVibeDialog } from "./vibe";

type Lines = Parameters<typeof readOpenCodeQuestion>[0] & Parameters<typeof readCursorDialog>[0] & Parameters<typeof readVibeDialog>[0];

export function readAgentDialog(
  lines: Lines, agentLabel: string | undefined, helpers: Parameters<typeof readCursorDialog>[1],
): SelectPrompt | null {
  const label = agentLabel ?? "";
  if (/opencode/iu.test(label)) return readOpenCodeQuestion(lines);
  if (isCursorTab(agentLabel)) return readCursorPicker(lines) ?? readCursorLogin(lines) ?? readCursorDialog(lines, helpers);
  if (/codex/iu.test(label)) return readCodexModelWindow(lines);
  if (isMuseTab(agentLabel)) return readMuseDialog(lines);
  return isVibeTab(agentLabel) ? readVibeDialog(lines) : null;
}
