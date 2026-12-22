/**
 * Closing a picker the app opened in an agent's session (`/model`, Codex's
 * `/permissions`) with the session's own Esc.
 *
 * The Esc must find the picker. One that lands after it has closed reaches the
 * running turn: Claude (2.1.355, `scripts/verify-cli/claude/esc_picker.py`)
 * cancels a turn that has not answered yet, takes its prompt back into the
 * input box and out of the conversation, so the chat goes on from the next
 * message alone. So the Esc goes by the screen as it stands, never by the last
 * frame a sheet was drawn from, and never at a list whose answering Enter is
 * still on its way: that Enter closes it.
 */
import type { SelectPrompt, SelectStep } from "./selectPrompt";

const POLL_MS = 100;
/** How long a picker that stays up after its answer or its Esc is waited for.
 * It is then left alone: a dialog in view is no loss, a dropped prompt is. */
const WAIT_MS = 6_000;
/** How long a picker off the screen may still come up: its first paint, its
 * own redraw, or an answered one's next step. */
const GAP_MS = 1_200;
/** The pickers' own headings. A question of the running turn has another one. */
const PICKER_TITLE = /^(?:select|switch|choose)\b.*\b(?:model|reasoning|effort|variant)\b/iu;

/** Whether `screen` draws `step`: by heading and a shared label. The numbers
 * of a list put together by a walk are not those of one frame of it. */
function sameList(step: SelectStep | null, screen: SelectPrompt): boolean {
  if (!step || (step.title ?? "") !== (screen.title ?? "")) return false;
  const labels = new Set(step.options.map((option) => option.label));
  return screen.options.some((option) => labels.has(option.label));
}

export interface PickerClose {
  /** The picker as the sheet last showed it. */
  shown: SelectPrompt | null;
  /** The step whose answer was already sent. */
  answered: SelectStep | null;
  /** The dialog on the live screen right now. */
  read: () => SelectPrompt | null;
  /** `read` recognizes nothing but the CLI's model picker. */
  pickersOnly?: boolean;
  /** False once the picker was asked for again: it is no longer ours to close. */
  ours: () => boolean;
  escape: (picker: SelectPrompt) => void;
  /** Called while the picker still owns the keyboard: nothing may be typed. */
  hold: () => void;
  /** Called once, when nothing is left to close. */
  done?: () => void;
}

export function closePicker({ shown, answered, read, pickersOnly, ours, escape, hold, done }: PickerClose): void {
  const closed: SelectPrompt[] = [];
  const limit = Date.now() + WAIT_MS;
  let answering = answered;
  let goneAt: number | null = null;
  const look = () => {
    const screen = ours() ? read() : null;
    const picker = screen && (pickersOnly || sameList(shown, screen) || PICKER_TITLE.test(screen.title ?? "")) ? screen : null;
    const now = Date.now();
    // Off the screen it may be gone, between two paints, or about to be drawn
    // (first, or as an answered list's next step).
    goneAt = picker ? null : goneAt ?? now;
    if (!ours() || now >= limit || (goneAt !== null && now - goneAt >= GAP_MS)) {
      done?.();
      return;
    }
    if (picker) {
      if (!sameList(answering, picker) && !closed.some((step) => sameList(step, picker))) {
        // Codex's reasoning levels go back to its model list, a second picker
        // to close: looked for, never assumed.
        escape(picker);
        closed.push(picker);
        answering = null;
      }
      hold();
    }
    setTimeout(look, POLL_MS);
  };
  look();
}
