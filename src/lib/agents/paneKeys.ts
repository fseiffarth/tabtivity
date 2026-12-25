import { leavePtyCopyMode, writePtyInput } from "../terminal/terminalInput";
import { isDialogNavigationInput, isInterruptInput, noteUserInput } from "../../stores/activity";
import { noteInputFrom } from "./inputFrom";
import { STASH_KEY, STASH_SETTLE_MS } from "../../../mobile-web/src/terminal/selectPrompt";

/** The phone's key pacing for a dialog answer: arrows apart, Enter later. */
const KEY_GAP_MS = 80;
const SUBMIT_GAP_MS = 200;
const ENCODER = new TextEncoder();

/**
 * Type `keys` into the pane as the user's own presses — the Reader's dialog
 * answers and session pickers, steering's prompt box too: each one noted as
 * user input, arrows apart, the last (the Enter) a little later.
 * `stillAsking` reads the pane's live screen (`dialogOnScreen`): given by a
 * caller whose pane is on screen, it keeps the tab's question mark while a
 * dialog stays up after the answer (the next of several questions).
 * `canWrite` lets a caller recheck the target before each paced press.
 */
export async function typePaneKeys(ptyId: string, keys: string[], stillAsking?: () => boolean | null, canWrite?: (key: string) => boolean, from: "desktop" | "phone" = "desktop"): Promise<void> {
  if (keys.length > 0) await leavePtyCopyMode(ptyId);
  for (let index = 0; index < keys.length; index += 1) {
    if (canWrite && !canWrite(keys[index])) throw new Error("The terminal picker changed before the answer was sent");
    const bytes = ENCODER.encode(keys[index]);
    noteUserInput(ptyId, isInterruptInput(keys[index]), { navigate: isDialogNavigationInput(keys[index]), stillAsking });
    noteInputFrom(ptyId, from);
    await writePtyInput(ptyId, bytes);
    if (index + 1 < keys.length) {
      // Claude drops the keys right behind a stash (`STASH_SETTLE_MS`).
      const gap = keys[index] === STASH_KEY ? STASH_SETTLE_MS : index + 2 === keys.length ? SUBMIT_GAP_MS : KEY_GAP_MS;
      await new Promise((resolve) => setTimeout(resolve, gap));
    }
  }
}
