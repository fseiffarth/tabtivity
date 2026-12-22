/**
 * GitHub Copilot CLI's way back to an earlier prompt, its `/rewind`. Probed on
 * 1.0.129 (`scripts/verify-cli/copilot/rewind.py`, which runs this very walk)
 * at 120, 60 and 42 columns, in a git repository and outside one:
 *
 *   `/rewind` in the idle box opens `Rewind to a previous point`: one row a
 *     prompt, newest first and selected, numbered from the session's first
 *     (`❯  3. <first line, cut with …> (+1 −0, just now)`), ten at a time.
 *     A slash command is no row, a skill's (`/greet now`) is;
 *   Enter there asks `Rewind turn 3` with `Conversation only` ("Files left
 *     untouched") selected, then `Conversation + files` and `Cancel`; Esc goes
 *     back one step at a time;
 *   `Conversation only` cuts the prompt and everything after it out of the
 *     session's `events.jsonl` (same session id), changes no file, and puts
 *     the old prompt in the box, which nothing else here does: the sign that
 *     it happened. Ctrl+U empties a line of the box and Backspace joins it to
 *     the one before; Ctrl+C would arm `ctrl+c again to exit`.
 *
 * Not Esc Esc, which opens the same picker: tmux may join the two, and in a
 * turn they stop it. A `/rewind` given while the session works, background
 * shells included (`● Waiting for background shells`), opens the picker only
 * once that is over, so the walk starts from the idle footer alone, the one
 * that names the mode.
 */

import { copilotFooter } from "../copilotStatus";
import { inputBoxLines, pollUntil, type QueuePullDriver, type QueuePullTiming } from "../queuePull";
import type { RewindResult, RewindTarget, RewindWalk } from "./types";

const COMMAND = "/rewind";
const DOWN = "\u001b[B";
const ENTER = "\r";
const ESCAPE = "\u001b";
const CLEAR_LINE = "\u0015";
const BACKSPACE = "\u007f";
const TIMING: QueuePullTiming = { waitMs: 1500, pollMs: 60 };
/** Opening the picker reads the whole log, a rewind rewrites it, and a box of
 * forty lines being emptied was seen to stand still for over 1.5 s. */
const SLOW = 6;
/** Box emptying rounds, each as many lines as the box shows. */
const MAX_CLEARS = 200;

const LIST_TITLE = /^│ Rewind to a previous point\s*│$/u;
const LIST_ROW = /^│ (❯| ) \s*(\d+)\. (.*?) \([^()]*\)\s*│$/u;
/** Not the file preview's `Rewind turn 3 · restore 1 file`. */
const TURN_TITLE = /^│ Rewind turn (\d+)\s*│$/u;
const CONVERSATION_ONLY = /^│ ❯ Conversation only(?:\s+Files left untouched)?\s*│$/u;
const PANEL_END = /^╰─+╯$/u;
const PANEL_CELL = /^│ (.*?)\s*│$/u;
/** Rows no typed prompt stands behind: autopilot's own turns, and prompts of
 * pictures alone, which the transcript may leave out. */
const PLACEHOLDER = /^(?:\[autopilot continuation\]|\(no message\)|\[Image\b.*\])$/u;
const NOTHING_YET = "Nothing to rewind yet";
const NOT_AVAILABLE = "Rewind isn't available";

interface Row { number: number; text: string }
type Panel =
  | { kind: "list"; selected: Row | null }
  | { kind: "turn"; number: number; text: string; conversationOnly: boolean };

/** Whitespace out: the picker trims and the terminal pads. */
function bare(text: string): string {
  return text.replace(/\s+/gu, "");
}

/** The rewind panel at the bottom of the screen, or null when none is up. */
function rewindPanel(rows: readonly string[]): Panel | null {
  const drawn = rows.map((row) => row.trimEnd());
  let end = drawn.length - 1;
  while (end >= 0 && !drawn[end]) end -= 1;
  if (end < 0 || !PANEL_END.test(drawn[end])) return null;
  for (let index = end - 1; index >= 0 && drawn[index].startsWith("│"); index -= 1) {
    const body = drawn.slice(index + 1, end);
    if (LIST_TITLE.test(drawn[index])) {
      const picked = body.map((row) => LIST_ROW.exec(row)).filter((row) => row?.[1] === "❯");
      const row = picked.length === 1 ? picked[0] : null;
      return { kind: "list", selected: row ? { number: Number(row[2]), text: row[3] } : null };
    }
    const turn = TURN_TITLE.exec(drawn[index]);
    if (turn) {
      return {
        kind: "turn",
        number: Number(turn[1]),
        text: PANEL_CELL.exec(body[0] ?? "")?.[1] ?? "",
        conversationOnly: body.some((row) => CONVERSATION_ONLY.test(row)),
      };
    }
  }
  return null;
}

/** Whether `shown`, a prompt's first line as the picker cuts it, is `prompt`'s. */
function shows(shown: string, prompt: string): boolean {
  const first = bare(prompt.trim().split("\n", 1)[0]);
  const text = bare(shown);
  if (text === first) return text !== "";
  const stem = text.replace(/…$/u, "");
  return stem !== text && stem !== "" && first.startsWith(stem);
}

/** The words in the box, or null when none is drawn. */
function draft(rows: readonly string[]): string | null {
  const box = inputBoxLines(rows);
  return box && bare(box.join(""));
}

/** The input box is up and empty, and the footer names the mode: no turn, no
 * background shell, no `ctrl+c again to exit`. */
function idle(rows: readonly string[]): boolean {
  if (draft(rows) !== "") return false;
  const footer = copilotFooter(rows.filter((row) => row.trim()).pop() ?? "");
  return footer?.mode !== undefined && !footer.working;
}

/** How often `text` stands on the screen: a notice of an earlier try may. */
function count(rows: readonly string[], text: string): number {
  return rows.filter((row) => row.includes(text)).length;
}

/** Empties the box, a line and the break before it at a time. */
async function emptyBox(driver: QueuePullDriver, timing: QueuePullTiming): Promise<boolean> {
  const slow = { ...timing, waitMs: SLOW * timing.waitMs };
  for (let round = 0; round < MAX_CLEARS; round += 1) {
    const before = inputBoxLines(driver.rows());
    if (!before) return false;
    if (!bare(before.join(""))) return idle(await pollUntil(() => driver.rows(), idle, slow));
    for (let line = 0; line < before.length; line += 1) {
      if (!(await driver.key(CLEAR_LINE)) || !(await driver.key(BACKSPACE))) return false;
    }
    const shown = before.join("\n");
    const now = await pollUntil(() => inputBoxLines(driver.rows()), (box) => !!box && box.join("\n") !== shown, slow);
    if (now?.join("\n") === shown) return false;
  }
  return false;
}

/** Esc out of the panel to the empty box. Esc is pressed on a panel only: two
 * on the box would open it again. */
async function backOut(
  driver: QueuePullDriver,
  reason: "busy" | "not_found" | "not_offered",
  timing: QueuePullTiming,
): Promise<RewindResult> {
  for (let press = 0; press < 3; press += 1) {
    const panel = rewindPanel(driver.rows());
    if (!panel) break;
    if (!(await driver.key(ESCAPE))) break;
    await pollUntil(() => rewindPanel(driver.rows()), (now) => now?.kind !== panel.kind, timing);
  }
  const rows = await pollUntil(() => driver.rows(), (now) => draft(now) !== null, timing);
  if (rewindPanel(rows) || draft(rows) === null) return { ok: false, reason: "stuck" };
  return { ok: false, reason: (await emptyBox(driver, timing)) ? reason : "stuck" };
}

/** Types `/rewind` and waits for its picker: `null` once it is up. */
async function openPicker(driver: QueuePullDriver, timing: QueuePullTiming): Promise<RewindResult | null> {
  if (!(await driver.key(COMMAND))) return backOut(driver, "not_found", timing);
  if ((await pollUntil(() => draft(driver.rows()), (box) => box === COMMAND, timing)) !== COMMAND) {
    return backOut(driver, "not_found", timing);
  }
  const before = driver.rows();
  if (!(await driver.key(ENTER))) return backOut(driver, "not_found", timing);
  const said = (rows: readonly string[], notice: string) => count(rows, notice) > count(before, notice);
  const rows = await pollUntil(
    () => driver.rows(),
    (now) => rewindPanel(now)?.kind === "list" || said(now, NOTHING_YET) || said(now, NOT_AVAILABLE),
    { ...timing, waitMs: SLOW * timing.waitMs },
  );
  if (rewindPanel(rows)?.kind === "list") return null;
  if (said(rows, NOTHING_YET)) return backOut(driver, "not_found", timing);
  if (said(rows, NOT_AVAILABLE)) return backOut(driver, rows.some((row) => /\bremote-backed\b/u.test(row)) ? "not_offered" : "busy", timing);
  // No answer: the picker may still open, over whatever is typed next.
  return { ok: false, reason: "stuck" };
}

/** Walks from the newest row down to `target`'s, each row on the way being one
 * of the later prompts: its row, or null. */
async function findRow(driver: QueuePullDriver, target: RewindTarget, timing: QueuePullTiming): Promise<Row | null> {
  const expected = [target.text, ...target.later.filter((prompt) => prompt.trim())];
  const selected = () => {
    const panel = rewindPanel(driver.rows());
    return panel?.kind === "list" ? panel.selected : null;
  };
  let row = await pollUntil(selected, (now) => now !== null, timing);
  while (row) {
    if (shows(row.text, expected[expected.length - 1])) {
      if (expected.length === 1) return row;
      expected.pop();
    } else if (!PLACEHOLDER.test(row.text.trim())) {
      return null;
    }
    // Down on the oldest row goes round to the newest.
    const next = row.number - 1;
    if (next < 1 || !(await driver.key(DOWN))) return null;
    row = await pollUntil(selected, (now) => now?.number === next, timing);
    if (row?.number !== next) return null;
  }
  return null;
}

export const copilotRewind: RewindWalk = async (driver, target, timing = TIMING) => {
  if (!idle(driver.rows())) return { ok: false, reason: "busy" };
  const refused = await openPicker(driver, timing);
  if (refused) return refused;
  const row = await findRow(driver, target, timing);
  if (!row || !(await driver.key(ENTER))) return backOut(driver, "not_found", timing);
  const turn = await pollUntil(() => rewindPanel(driver.rows()), (panel) => panel?.kind === "turn", timing);
  if (turn?.kind !== "turn" || turn.number !== row.number || !shows(turn.text, target.text) || !turn.conversationOnly) {
    return backOut(driver, "not_found", timing);
  }
  if (!(await driver.key(ENTER))) return { ok: false, reason: "stuck" };
  const filled = await pollUntil(() => draft(driver.rows()), (box) => !!box, { ...timing, waitMs: SLOW * timing.waitMs });
  // Refused or failed: what is left of the conversation is not known.
  if (!filled || !(await emptyBox(driver, timing))) return { ok: false, reason: "stuck" };
  return { ok: true };
};
