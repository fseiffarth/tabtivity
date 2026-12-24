/**
 * Cursor's way back, `/rewind`, probed on 2026.12.23 (`cursor-agent`) at 120, 60
 * and 42 columns with the real binary on a stub backend
 * (`scripts/verify-cli/cursor/rewind.py`, which also plays this very walk):
 *
 *   `/rewind`, once the `/` menu under the box has it highlighted, and Enter
 *     draw a pager in the box's place, oldest prompt first, five at a time
 *     (`↑ 2 more above`), the highlight `→` on a last row `(current)`. A row
 *     is the prompt's first line cut to 60 characters, and what the turn
 *     changed at the right end, or on a row of its own under 88 columns;
 *   Enter opens the turn: its whole prompt over `1. Restore files and
 *     conversation`, `2. Restore conversation`, `3. Cancel` (without the first
 *     when Cursor kept no file history). Shift+Enter on the list restores the
 *     files at once, so nothing here ever sends it;
 *   `Restore conversation` drops the turn and all after it, leaves every file
 *     as it is and puts the prompt in the box, the cursor at its end. The chat
 *     keeps its id. `Nothing to rewind` under the box: no turn to go to;
 *   Esc goes from the turn to the list and from the list to the box. A resize
 *     puts the highlight back on `(current)`.
 *
 * Enter sent before the menu is drawn leaves `/rewind` in the box, and a chunk
 * of several bytes is read as text: each key is a write of its own, sent
 * only once the one before it shows.
 */

import { cursorWork } from "../cursorAgent";
import { pollUntil, type QueuePullDriver, type QueuePullTiming } from "../queuePull";
import type { RewindResult, RewindTarget, RewindWalk } from "./types";

const COMMAND = "/rewind";
const UP = "\u001b[A";
const DOWN = "\u001b[B";
const ENTER = "\r";
const ESCAPE = "\u001b";
const LINE_END = "\u0005";
const CLEAR_LINE = "\u0015";
const BACKSPACE = "\u007f";

const TIMING: QueuePullTiming = { waitMs: 2000, pollMs: 60 };
/** The pager reads every turn from the chat's store before it opens, and a
 * restore reads the chat again: these take longer than a key. */
const SLOW = 5;
/** Lines emptied out of the box at most. */
const MAX_LINES = 2000;

/** The empty box, in a chat with prompts, with a plan, and before the first. */
const PLACEHOLDER = /^(?:Add a follow-up(?: — \/plan\b.*)?|Plan, search, build anything)$/u;
/** The box's own `→`, two columns in; the menu's is at three. */
const INPUT_ROW = /^ {2}→(?: (.*))?$/u;
/** A picker under the box, which leaves the empty box drawn over it. */
const PICKER = /^\s*(?:Filter:|Type to filter\b)/u;
/** Rows looked through from the bottom for the box: footer and note under it. */
const BOX_REACH = 14;
const MENU_ROW = /^\s*→\s+\/rewind(?:\s|$)/u;
const NOTHING = /^\s*Nothing to rewind\s*$/u;
const DISABLED = /^\s*Rewind is disabled\b/u;
const FAILED = /^\s*Failed to load rewind history\s*$/u;

const RULE = /^─{10,}\s*$/u;
const TITLE = /^ Rewind\s*$/u;
const HINT = /^ ↑\/↓ to navigate •/u;
const ABOVE = /^\s+↑ (\d+) more above\s*$/u;
const BELOW = /^\s+↓ (\d+) more below\s*$/u;
/** A row of the pager: the highlight, then its words. */
const ITEM = /^ (→| ) (.*)$/u;
/** Under this width a prompt's changes take a second row (`rewind-pager.tsx`). */
const WIDE = 88;
/** A prompt's first line, as much of it as the list prints. */
const LABEL_CHARS = 60;
const OPTION = /^ (→| ) (\d)\. (Restore files and conversation|Restore conversation|Cancel)\s*$/u;
const CONVERSATION_ONLY = "Restore conversation";

/** The draft in the box at the bottom of the screen, or its placeholder. Null when
 * something else is there (the pager, an approval). */
function boxText(rows: readonly string[]): string | null {
  if (pagerHint(rows)) return null;
  let seen = 0;
  for (let index = rows.length - 1; index >= 0 && seen < BOX_REACH; index -= 1) {
    if (!rows[index].trim()) continue;
    seen += 1;
    const input = INPUT_ROW.exec(rows[index]);
    if (input) return boxRows(rows, index).join("\n");
  }
  return null;
}

/** The draft from its `→` row down: it goes on at four columns, the footer
 * under it at two. */
function boxRows(rows: readonly string[], input: number): string[] {
  const lines = [(INPUT_ROW.exec(rows[input])?.[1] ?? "").trimEnd()];
  for (let index = input + 1; index < rows.length && (!rows[index].trim() || /^ {4}/u.test(rows[index])); index += 1) {
    lines.push(rows[index].slice(4).trimEnd());
  }
  while (lines.length > 1 && !lines[lines.length - 1]) lines.pop();
  return lines;
}

const emptyBox = (rows: readonly string[]) => PLACEHOLDER.test(boxText(rows) ?? "");
const idle = (rows: readonly string[]) => emptyBox(rows) && !rows.slice(-BOX_REACH).some((row) => PICKER.test(row)) && cursorWork(rows.map((text) => ({ text }))) === null;
/** `/rewind` is in the box and the menu under it would run it. */
const menuReady = (rows: readonly string[]) => {
  const drawn = rows.filter((row) => row.trim()).slice(-BOX_REACH);
  const input = drawn.findIndex((row) => INPUT_ROW.exec(row)?.[1]?.trim() === COMMAND);
  return input >= 0 && MENU_ROW.test(drawn[input + 1] ?? "");
};
const note = (rows: readonly string[], pattern: RegExp) => rows.filter((row) => row.trim()).slice(-2).some((row) => pattern.test(row));

/** Where the pager's key hint starts and what it says, wrapped rows joined;
 * null unless it ends the screen. */
function pagerHint(rows: readonly string[]): { at: number; text: string } | null {
  let end = rows.length - 1;
  while (end >= 0 && !rows[end].trim()) end -= 1;
  for (let at = end; at >= 0 && end - at < 5 && rows[at].trim(); at -= 1) {
    if (HINT.test(rows[at])) return { at, text: rows.slice(at, end + 1).map((row) => row.trim()).join(" ") };
  }
  return null;
}

interface PagerList {
  /** The highlighted prompt's place in the whole list. */
  selected: number;
  total: number;
  /** The highlighted row as drawn, its mark cut. */
  row: string;
}

/** The list of prompts, when the pager shows a whole one. */
function readList(rows: readonly string[]): PagerList | null {
  const hint = pagerHint(rows);
  if (!hint?.text.includes("Enter for details")) return null;
  let title = hint.at - 1;
  while (title > 0 && !(TITLE.test(rows[title]) && RULE.test(rows[title - 1]))) title -= 1;
  if (title <= 0) return null;
  // The description runs to the first blank row, the prompts to the last.
  let from = title + 1;
  while (from < hint.at && rows[from].trim()) from += 1;
  const body = rows.slice(from + 1, hint.at - 1);
  const above = Number(ABOVE.exec(body[0] ?? "")?.[1] ?? 0);
  if (above) body.shift();
  const below = Number(BELOW.exec(body[body.length - 1] ?? "")?.[1] ?? 0);
  if (below) body.pop();
  const each = rows[title - 1].trimEnd().length < WIDE ? 2 : 1;
  if (body.length === 0 || body.length % each !== 0) return null;
  const items = body.filter((_, index) => index % each === 0).map((row) => ITEM.exec(row));
  const marked = items.flatMap((item, index) => (item?.[1] === "→" ? [index] : []));
  if (marked.length !== 1) return null;
  return { selected: above + marked[0], total: above + items.length + below, row: items[marked[0]]?.[2] ?? "" };
}

const words = (text: string) => text.replace(/\s+/gu, " ").trim();
const solid = (text: string) => text.replace(/\s+/gu, "");

/** Whether a list row (its right end still on it) is `prompt`'s. */
function rowIs(row: string, prompt: string): boolean {
  const label = words(prompt.trim().split("\n", 1)[0].slice(0, LABEL_CHARS));
  if (!label) return false;
  // The label ends at the row's end or at a gap; where the pane is too
  // narrow for it, in an ellipsis.
  const ends = [...row.matchAll(/\s{2,}|$/gu)].map((gap) => words(row.slice(0, gap.index)));
  if (ends.includes(label)) return true;
  const cut = row.indexOf("…");
  return cut > 0 && label.startsWith(words(row.slice(0, cut)));
}

interface PagerTurn {
  /** The opened prompt, as much of it as is on screen, blanks out. */
  prompt: string;
  /** All of it is: the pager's own words over it are too. */
  whole: boolean;
  /** The highlighted choice, or null when the highlight is on a file. */
  choice: string | null;
  choices: readonly string[];
}

/** One turn opened: the prompt and its choices. */
function readTurn(rows: readonly string[]): PagerTurn | null {
  const hint = pagerHint(rows);
  if (!hint?.text.includes("Enter to select")) return null;
  let last = hint.at - 1;
  while (last >= 0 && OPTION.exec(rows[last])?.[3] !== "Cancel") last -= 1;
  let first = last;
  while (first > 0 && OPTION.test(rows[first - 1])) first -= 1;
  if (last < 0 || last === first) return null;
  const options = rows.slice(first, last + 1).map((row) => OPTION.exec(row)!);
  // The prompt is drawn three columns in, the pager's own words over it one.
  let top = first;
  while (top > 0 && !/^ {0,2}\S/u.test(rows[top - 1])) top -= 1;
  const whole = top > 0;
  const said = rows.slice(top, first).filter((row) => !/^ {3}File history is unavailable for this\b/u.test(row));
  return {
    prompt: solid(said.join("\n")),
    whole,
    choice: options.find((option) => option[1] === "→")?.[3] ?? null,
    choices: options.map((option) => option[3]),
  };
}

/** Whether the opened turn is `target`'s: two prompts may start alike. */
function turnIs(turn: PagerTurn, target: RewindTarget): boolean {
  const wanted = solid(target.text);
  if (!turn.prompt || !wanted) return false;
  // A long prompt pushes its own start off a small pane.
  if (!turn.whole) return target.cut === true || wanted.endsWith(turn.prompt);
  return target.cut ? turn.prompt.startsWith(wanted.replace(/…$/u, "")) : turn.prompt === wanted;
}

/** Empties the box from its end, a line at a time; false when some stays. */
async function clearBox(driver: QueuePullDriver, timing: QueuePullTiming): Promise<boolean> {
  for (let line = 0, stuck = 0; line < MAX_LINES && stuck < 2; line += 1) {
    const before = boxText(driver.rows());
    if (before === null) return false;
    if (PLACEHOLDER.test(before)) return true;
    for (const key of [LINE_END, CLEAR_LINE]) if (!(await driver.key(key))) return false;
    const cleared = await pollUntil(() => boxText(driver.rows()), (now) => now !== before, timing);
    if (cleared === null) return false;
    if (PLACEHOLDER.test(cleared)) return true;
    if (!(await driver.key(BACKSPACE))) return false;
    const after = await pollUntil(() => boxText(driver.rows()), (now) => now !== cleared, timing);
    stuck = after === before ? stuck + 1 : 0;
  }
  return emptyBox(driver.rows());
}

/** Out of the pager without choosing anything, back at an empty box. */
async function backOut(driver: QueuePullDriver, timing: QueuePullTiming, reason: "not_found" | "not_offered"): Promise<RewindResult> {
  const stuck: RewindResult = { ok: false, reason: "stuck" };
  for (let level = 0; level < 3; level += 1) {
    const hint = pagerHint(driver.rows());
    if (!hint) break;
    if (!(await driver.key(ESCAPE))) return stuck;
    await pollUntil(() => pagerHint(driver.rows()), (now) => now?.text !== hint.text, timing);
  }
  const box = await pollUntil(() => boxText(driver.rows()), (now) => now !== null, timing);
  if (box === null) return stuck;
  // Only our own words are taken out again (the menu's may follow them).
  if (box.split("\n", 1)[0] === COMMAND && !(await clearBox(driver, timing))) return stuck;
  return emptyBox(driver.rows()) ? { ok: false, reason } : stuck;
}

export const cursorRewind: RewindWalk = async (driver, target, timing = TIMING) => {
  const slow = { ...timing, waitMs: timing.waitMs * SLOW };
  const stuck: RewindResult = { ok: false, reason: "stuck" };
  if (!idle(driver.rows())) return { ok: false, reason: "busy" };

  if (!(await driver.key(COMMAND))) return backOut(driver, timing, "not_offered");
  if (!menuReady(await pollUntil(() => driver.rows(), menuReady, timing))) return backOut(driver, timing, "not_offered");
  if (!(await driver.key(ENTER))) return backOut(driver, timing, "not_offered");
  const opened = await pollUntil(
    () => driver.rows(),
    (rows) => readList(rows) !== null || [NOTHING, DISABLED, FAILED].some((pattern) => note(rows, pattern)),
    slow,
  );
  let list = readList(opened);
  if (!list) {
    if (note(opened, DISABLED)) return backOut(driver, timing, "not_offered");
    // With no word from Cursor the pager may still open.
    return pagerHint(opened) || note(opened, NOTHING) || note(opened, FAILED) ? backOut(driver, timing, "not_found") : stuck;
  }

  // Up from `(current)`, each prompt passed held against the transcript's.
  const passed = [...target.later].reverse();
  const { total } = list;
  if (list.selected !== total - 1 || words(list.row.replace(/HEAD\s*$/u, "")) !== "(current)" || total < passed.length + 2) {
    return backOut(driver, timing, "not_found");
  }
  for (const [step, prompt] of [...passed, target.text].entries()) {
    const at = total - 2 - step;
    if (!(await driver.key(UP))) return backOut(driver, timing, "not_found");
    list = await pollUntil(() => readList(driver.rows()), (now) => now?.selected === at, timing);
    if (list?.selected !== at || list.total !== total || !rowIs(list.row, prompt)) return backOut(driver, timing, "not_found");
  }

  if (!(await driver.key(ENTER))) return backOut(driver, timing, "not_found");
  let turn = await pollUntil(() => readTurn(driver.rows()), (now) => now !== null, timing);
  if (!turn || !turnIs(turn, target) || !turn.choices.includes(CONVERSATION_ONLY)) return backOut(driver, timing, "not_found");
  for (let step = 0; turn.choice !== CONVERSATION_ONLY; step += 1) {
    const before: string | null = turn.choice;
    if (step >= turn.choices.length || !(await driver.key(DOWN))) return backOut(driver, timing, "not_found");
    turn = await pollUntil(() => readTurn(driver.rows()), (now) => now?.choice !== before, timing);
    if (!turn) return backOut(driver, timing, "not_found");
  }
  // The last look before the one key that drops anything: it must never land
  // on the choice that restores the files.
  const last = readTurn(driver.rows());
  if (last?.choice !== CONVERSATION_ONLY || !turnIs(last, target)) return backOut(driver, timing, "not_found");
  if (!(await driver.key(ENTER))) return stuck;

  // The prompt back in the box is the sign that its turn is gone. An empty one
  // says Cursor refused (`Conversation changed — rewind not applied`).
  const back = await pollUntil(() => boxText(driver.rows()), (now) => now !== null && !PLACEHOLDER.test(now), slow);
  if (back === null || back.split("\n", 1)[0] === COMMAND) return stuck;
  if (PLACEHOLDER.test(back)) return note(driver.rows(), /rewind not applied/u) ? { ok: false, reason: "not_found" } : stuck;
  return (await clearBox(driver, timing)) ? { ok: true } : stuck;
};
