/**
 * Antigravity's way back to an earlier prompt, probed on 1.6.1
 * (`scripts/verify-cli/antigravity/rewind.py edit`) —
 *
 *   Esc on an idle, empty box draws `press esc again to rewind` under it, a
 *     second Esc opens `Rewind Conversation (chat only)`: every prompt of the
 *     conversation, oldest first, `> (current)` picked below the newest;
 *   ↑ goes one prompt up and stops at the first; a list taller than the pane
 *     is a window, `[13-20 of 20 items]` under it;
 *   a row is the prompt on one line, cut at 77 characters and `...`, or at the
 *     pane's edge without a mark; one that was only a picture is
 *     `(attached media)`, which the transcript does not record;
 *   Enter drops the prompt and all after it and puts its words in the box;
 *   Ctrl+U deletes the cursor's line, Backspace the break before it, and both
 *     do nothing on an empty box. Ctrl+A Ctrl+K, the send's own reset, leaves
 *     the other lines of a prompt that had several.
 *
 * The picker says "Workspace and artifact files are left untouched", and they
 * are. The `/rewind` command opens the same list headed `Rewind Conversation`
 * alone and *does* take the files back (it deleted one the agent had made), so
 * it is never typed, and Enter is pressed only under the `(chat only)` heading.
 *
 * Full screen (`altScreenMode: always`; the default is inline) the second Esc
 * opens transcript mode instead, whose `r` rewinds to a prompt marked by its
 * colour alone and at once: nothing to check first, so it is not offered.
 */

import { stopWouldRewind } from "../agentBusy";
import { pollUntil, type QueuePullDriver, type QueuePullTiming } from "../queuePull";
import type { RewindResult, RewindTarget, RewindWalk } from "./types";

const ESCAPE = "\u001b";
const UP = "\u001b[A";
const ENTER = "\r";
const CLEAR_LINE = "\u0015";
const BACKSPACE = "\u007f";

const TIMING: QueuePullTiming = { waitMs: 1500, pollMs: 60 };
/** Dropping turns re-reads the conversation (`Loading conversation`). */
const REWIND_WAITS = 6;
/** Rounds of emptying the box, each over the lines it shows. */
const MAX_CLEARS = 200;

/** The box's rule; with `usageIndicators` on, the top one ends `── ctx 4% ──`. */
const RULE = /^─{20,}(?:.*─)?\s*$/u;
const BOX = /^>(?:[\s\u00a0]|$)/u;
/** The footer's hint, drawn only while no turn runs and the box is empty —
 * also when the box shows a mode's own note (`Plan mode: research & …`). */
const IDLE = /^\s*\? for shortcuts\b/u;
const SUBAGENTS = /\b\d+ subagents?\b/u;
const FULL_SCREEN = /^\s*press esc again to browse or rewind\s*$/iu;
const HEADING = /^Rewind Conversation\b/u;
const CHAT_ONLY = /^Rewind Conversation \(chat only\)/u;
const KEYS = /^Keyboard: /u;
const WINDOW = /^\s*\[(\d+)-\d+ of (\d+) items\]\s*$/u;
const ITEM = /^(>| ) (\S.*)$/u;
const CURRENT = "(current)";
const MEDIA = "(attached media)";
const CUT = /\.\.\.$/u;

function drawn(rows: readonly string[]): string[] {
  return rows.map((row) => row.trimEnd()).filter((row) => row);
}

function lastIndex(rows: readonly string[], test: RegExp): number {
  let index = rows.length - 1;
  while (index >= 0 && !test.test(rows[index])) index -= 1;
  return index;
}

/** The input box's rows, or null when none is on the screen. A row of a prompt
 * is indented, so a rule in it is none of the box's. */
function boxRows(rows: readonly string[]): string[] | null {
  const end = lastIndex(rows, RULE);
  const start = lastIndex(rows.slice(0, Math.max(end, 0)), RULE);
  return start >= 0 && start + 1 < end && BOX.test(rows[start + 1]) ? rows.slice(start + 1, end).map((row) => row.trimEnd()) : null;
}

interface Picker {
  chatOnly: boolean;
  /** The picked row's place in the whole list, and how long that is. */
  at: number;
  total: number;
  text: string;
  /** The row may hold only the start of the prompt. */
  cut: boolean;
}

/** Terminal cells, near enough to tell a row the pane's edge cut. */
function cells(text: string): number {
  return Array.from(text).reduce((sum, char) => sum + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\u{1f300}-\u{1faff}]/u.test(char) ? 2 : 1), 0);
}

function pickerShown(rows: readonly string[]): boolean {
  const box = lastIndex(rows, RULE);
  return rows.slice(box + 1).some((row) => HEADING.test(row));
}

/** The open rewind picker, or null while it is not, or not fully, drawn. */
function readPicker(rows: readonly string[]): Picker | null {
  const box = lastIndex(rows, RULE);
  if (box < 0) return null;
  const below = drawn(rows.slice(box + 1));
  const heading = below.findIndex((row) => HEADING.test(row));
  const keys = lastIndex(below, KEYS);
  if (heading < 0 || keys <= heading) return null;
  const listed = below.slice(heading + 1, keys);
  const window = WINDOW.exec(listed[listed.length - 1] ?? "");
  const items = (window ? listed.slice(0, -1) : listed).map((row) => ITEM.exec(row)).filter((item) => item !== null);
  const place = items.findIndex((item) => item[1] === ">");
  if (place < 0) return null;
  const text = items[place][2];
  return {
    chatOnly: CHAT_ONLY.test(below[heading]),
    at: (window ? Number(window[1]) - 1 : 0) + place,
    total: window ? Number(window[2]) : items.length,
    text,
    cut: CUT.test(text) || cells(text) + 2 >= rows[box].trimEnd().length - 1,
  };
}

function idle(rows: readonly string[]): boolean {
  if (!boxRows(rows) || pickerShown(rows)) return false;
  const footer = drawn(rows).slice(-4).find((row) => IDLE.test(row));
  return footer !== undefined && !SUBAGENTS.test(footer);
}

/** What a list row and a recorded prompt can be compared by: neither the line
 * breaks nor invisible characters survive in the row. */
function bare(text: string): string {
  return text.replace(/[\s\p{Cc}\p{Cf}\ufe0f]+/gu, "");
}

function rowIs(row: Picker, prompt: string, promptCut = false): boolean {
  const said = bare(prompt);
  const shown = bare(row.text);
  if (!shown || !said) return false;
  const start = bare(row.text.replace(CUT, ""));
  return said === shown || (row.cut && said.startsWith(start)) || (promptCut && start.startsWith(said));
}

/** Empties the box of the prompt the rewind put in it. */
async function emptyBox(driver: QueuePullDriver, timing: QueuePullTiming): Promise<boolean> {
  let still = 0;
  for (let round = 0; round < MAX_CLEARS && still < 2; round += 1) {
    // Dropping turns redraws the screen from the top: a frame may lack the box.
    const rows = await pollUntil(() => driver.rows(), (now) => idle(now) || boxRows(now) !== null, timing);
    if (idle(rows)) return true;
    const box = boxRows(rows);
    if (!box || pickerShown(rows)) return false;
    const before = box.join("\n");
    for (let line = 0; line < box.length; line += 1) {
      if (!(await driver.key(CLEAR_LINE)) || !(await driver.key(BACKSPACE))) return false;
    }
    const after = await pollUntil(() => driver.rows(), (now) => idle(now) || (boxRows(now)?.join("\n") ?? before) !== before, timing);
    still = (boxRows(after)?.join("\n") ?? before) === before ? still + 1 : 0;
  }
  return idle(driver.rows());
}

export const antigravityRewind: RewindWalk | null = async (driver: QueuePullDriver, target: RewindTarget, timing: QueuePullTiming = TIMING): Promise<RewindResult> => {
  type Reason = Extract<RewindResult, { ok: false }>["reason"];
  /** Esc closes the picker; at the box it would arm it, so only while it is up. */
  const backOut = async (reason: Reason): Promise<RewindResult> => {
    const settled = await pollUntil(() => driver.rows(), (rows) => pickerShown(rows) || idle(rows), timing);
    if (pickerShown(settled)) await driver.key(ESCAPE);
    return { ok: false, reason: idle(await pollUntil(() => driver.rows(), idle, timing)) ? reason : "stuck" };
  };

  if (!idle(driver.rows())) return { ok: false, reason: "busy" };
  if (!stopWouldRewind("antigravity", driver.rows())) {
    if (!(await driver.key(ESCAPE))) return backOut("not_offered");
    const armed = await pollUntil(() => driver.rows(), (rows) => stopWouldRewind("antigravity", rows), timing);
    if (!stopWouldRewind("antigravity", armed)) return backOut("not_offered");
  }
  if (!idle(await pollUntil(() => driver.rows(), idle, timing))) return backOut("busy");
  if (drawn(driver.rows()).slice(-4).some((row) => FULL_SCREEN.test(row))) return { ok: false, reason: "not_offered" };
  if (!(await driver.key(ESCAPE))) return backOut("not_offered");
  let row: Picker | null = await pollUntil(() => readPicker(driver.rows()), (now) => now !== null, timing);
  if (!row || !row.chatOnly) return backOut("not_offered");
  if (row.at !== row.total - 1 || row.text !== CURRENT) return backOut("not_found");

  // One prompt up at a time, each checked against the one recorded there.
  let left = target.later.length;
  for (;;) {
    const from: number = row.at;
    if (from === 0 || !(await driver.key(UP))) return backOut("not_found");
    row = await pollUntil(() => readPicker(driver.rows()), (now: Picker | null) => now !== null && now.at < from, timing);
    if (!row || row.at >= from) return backOut("not_found");
    if (row.text === MEDIA && !rowIs(row, left > 0 ? target.later[left - 1] : target.text)) continue;
    if (left === 0) break;
    if (!rowIs(row, target.later[left - 1])) return backOut("not_found");
    left -= 1;
  }
  if (!rowIs(row, target.text, target.cut)) return backOut("not_found");
  // Read again after a repaint: Enter cannot be taken back.
  await new Promise((resolve) => setTimeout(resolve, timing.pollMs));
  const again = await pollUntil(() => readPicker(driver.rows()), (now) => now !== null, timing);
  if (!again || !again.chatOnly || again.at !== row.at || again.text !== row.text) return backOut("not_found");

  if (!(await driver.key(ENTER))) return backOut("not_found");
  const filled = (rows: readonly string[]) => !pickerShown(rows) && !idle(rows) && !!boxRows(rows)?.some((line) => line.replace(BOX, "").trim());
  const landed = await pollUntil(() => driver.rows(), filled, { ...timing, waitMs: timing.waitMs * REWIND_WAITS });
  if (!filled(landed) || !(await emptyBox(driver, timing))) return { ok: false, reason: "stuck" };
  return { ok: true };
};
