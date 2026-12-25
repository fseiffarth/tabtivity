/**
 * Claude Code's way back to an earlier prompt: its own `/rewind`. Probed on
 * 2.1.355 against a stub, default and fullscreen renderers, 120, 60 and 42
 * columns (`scripts/verify-cli/claude/rewind.py`, which drives this walk) —
 *
 *   `/rewind` Enter opens a picker of the prompts, oldest first, the cursor on
 *     `(current)` under the newest; ↑ goes back one and stops at the first.
 *     A row is a prompt's first line, cut with `…`; `↑ 3 more` stands for the
 *     rows a short pane leaves out. Commands that reach the model and `!`
 *     lines have a row, local ones (`/context`) and unknown ones have none.
 *   Enter there asks what to restore. With a file changed since, the cursor
 *     starts on `Restore code and conversation`, which reverts files, and
 *     `Restore conversation` is second; with none it is the first of fewer
 *     rows. Only that label is ever confirmed. With file checkpoints off the
 *     picker reads `enter to restore`: Enter goes back at once, files kept.
 *     A fullscreen pane under some 16 rows cuts the second row off: refused.
 *   The prompt then stands in the input box, unsent; Ctrl+U takes one drawn
 *     row off it at a time.
 *
 * An Enter pressed while Claude still starts is dropped, and ↑ would then
 * bring up older input for the next Enter to send: hence every step waits for
 * its screen. The session id stays; the next prompt hangs from the record the
 * dropped one hung from (`agent_transcript/rewound.rs`).
 */

import { agentWorking } from "../agentBusy";
import { inputBoxLines, pollUntil, queuedHintShown, type QueuePullDriver, type QueuePullTiming } from "../queuePull";
import type { RewindResult, RewindTarget, RewindWalk } from "./types";

const UP = "\u001b[A";
const DOWN = "\u001b[B";
const ENTER = "\r";
const ESCAPE = "\u001b";
const BACKSPACE = "\u007f";
const CLEAR_LINE = "\u0015";
const COMMAND = "/rewind";

/** The slash menu with `/rewind` picked; the input box's `❯` has no indent. */
const MENU = /^\s+❯ \/rewind(?:\s|$)/u;
const PICKER_FOOT = /\benter to (?:continue|restore) · esc to cancel\s*$/u;
const PICKER_HEAD = /^\s*Restore the (?:code and\/or )?conversation\b/u;
const PICKER_CURSOR = /^\s+❯ (.*)$/u;
const CURRENT = "(current)";
const OPTIONS_FOOT = /\benter to confirm · esc to go back\s*$/u;
const OPTIONS_HEAD = /^\s*Restore to the point before you\b/u;
const OPTION_CURSOR = /^\s+❯ \d+\. (.+)$/u;
const CONVERSATION_ONLY = "Restore conversation";
const TITLE = /^\s*Rewind\s*$/u;
const TOP = /^\s*[─▔]{3,}/u;
/** The last row of any page of `/rewind`, `Nothing to rewind to yet.` included. */
const PAGE_FOOT = /\besc to (?:cancel|go back)\s*$/u;
/** The lines around the input box. */
const RULE = /^\s*─{3,}/u;
/** What stands for a picture or a paste; the transcript drops or renames it. */
const CHIP = /\[(?:Image|Pasted text)\b[^\]]*\]/gu;

const TIMING: QueuePullTiming = { waitMs: 1500, pollMs: 60 };
const MAX_OPTIONS = 8;
/** Rounds of Ctrl+U: 16 KiB on a narrow pane is hundreds of rows. */
const MAX_CLEARS = 60;

/** Compared without whitespace: the screens wrap and trim as they like. */
function bare(text: string): string {
  return text.replace(CHIP, "").replace(/\s+/gu, "");
}

/** `row`, one line of the picker, is `prompt`. */
function rowIs(row: string, prompt: string): boolean {
  const all = bare(prompt);
  const shown = bare(row);
  return shown === all || (shown.endsWith("…") && all.startsWith(shown.slice(0, -1)));
}

const isCommand = (text: string) => text.trimStart().startsWith("/");

interface Page {
  /** Its rows as one string, to see a key land. */
  drawn: string;
  /** The words at the cursor. */
  cursor: string;
}

/** Where the last row `is` holds for stands, or -1. */
function lastRow(rows: readonly string[], is: RegExp): number {
  for (let index = rows.length - 1; index >= 0; index -= 1) if (is.test(rows[index])) return index;
  return -1;
}

/** Where the page's title stands, right under its top line, or -1. */
function titleRow(rows: readonly string[]): number {
  const at = lastRow(rows, TITLE);
  return at > 0 && TOP.test(rows[at - 1]) ? at : -1;
}

/** Any page of `/rewind` is up, by its title or its last row: a short pane
 * cuts the default renderer's page at the top and the fullscreen one's at the
 * bottom. */
function pageUp(rows: readonly string[]): boolean {
  return rows.some((row) => PAGE_FOOT.test(row)) || titleRow(rows) >= 0;
}

/** Where the page with this heading and last row starts and ends, whichever
 * of the two is on the screen, or null. `headed`: its heading is. */
function pageSpan(rows: readonly string[], foot: RegExp, head: RegExp): { from: number; to: number; headed: boolean } | null {
  const end = lastRow(rows, foot);
  const start = lastRow(end < 0 ? rows : rows.slice(0, end), head);
  if (end >= 0) return { from: Math.max(0, start), to: end + 1, headed: start >= 0 };
  const title = titleRow(rows);
  return title >= 0 && start > title ? { from: start, to: rows.length, headed: true } : null;
}

function page(rows: readonly string[], foot: RegExp, head: RegExp, cursor: RegExp): Page | null {
  const span = pageSpan(rows, foot, head);
  if (!span) return null;
  const own = rows.slice(span.from, span.to);
  const at = lastRow(own, cursor);
  return at < 0 ? null : { drawn: own.join("\n"), cursor: cursor.exec(own[at])?.[1].trim() ?? "" };
}

/** `/rewind`'s list of prompts, or null while it is not up. */
export function claudeRewindPicker(rows: readonly string[]): Page | null {
  return page(rows, PICKER_FOOT, PICKER_HEAD, PICKER_CURSOR);
}

/** The page asking what to restore, or null. */
export function claudeRewindOptions(rows: readonly string[]): Page | null {
  return page(rows, OPTIONS_FOOT, OPTIONS_HEAD, OPTION_CURSOR);
}

/** The options page speaks of `target` and, where the cursor is, of no file
 * changing, as far as a short pane shows either. */
function optionsAgree(rows: readonly string[], target: RewindTarget): boolean {
  const span = pageSpan(rows, OPTIONS_FOOT, OPTIONS_HEAD);
  if (!span) return false;
  const own = rows.slice(span.from, span.to);
  if (/\bcode will be restored\b/u.test(own.join(" ").replace(/\s+/gu, " "))) return false;
  if (!span.headed) return true;
  // The prompt's first rows behind a bar, then `(16s ago)`.
  const quoted = own.filter((row) => /^\s*│/u.test(row)).map((row) => row.replace(/^\s*│ ?/u, ""));
  return rowIs(quoted.slice(0, -1).join(" ").replace(/\s*…\s*$/u, "") + "…", target.text);
}

/** The pane without the empty rows under what is drawn: a tall prompt taken
 * off it leaves the default renderer's box high up, out of the reach of
 * readers that count from the bottom. */
function drawnRows(rows: readonly string[]): readonly string[] {
  return rows.slice(0, lastRow(rows, /\S/u) + 1);
}

function wholeBox(rows: readonly string[]): string[] | null {
  return inputBoxLines(drawnRows(rows));
}

/** The box's rows as far as the pane shows them: a prompt taller than the
 * pane, or than the fullscreen renderer lets its box grow, hides the `❯`
 * {@link wholeBox} starts at. */
function filledBox(rows: readonly string[]): string | null {
  const whole = wholeBox(rows);
  if (whole) return whole.join("\n");
  const end = pageUp(rows) ? -1 : lastRow(rows, RULE);
  if (end < 0) return null;
  return rows.slice(lastRow(rows.slice(0, end), RULE) + 1, end).map((row) => row.replace(/^(?:❯[ \u00a0]?|[ \u00a0]{2})/u, "")).join("\n");
}

const boxWords = (rows: readonly string[]) => wholeBox(rows)?.join(" ").trim() ?? null;

/** Reads the screen until `done` holds on two reads in a row that agree: one
 * read alone may catch a half-drawn page. Null when it never does. */
async function settled<T>(read: () => T, done: (value: T) => boolean, timing: QueuePullTiming): Promise<T | null> {
  let last: string | null = null;
  let ok = false;
  const value = await pollUntil(read, (now) => {
    const drawn = JSON.stringify(now);
    ok = done(now) && drawn === last;
    last = drawn;
    return ok;
  }, timing);
  return ok ? value : null;
}

/** Closes whatever `/rewind` left open. True once the input box is back with
 * `before` in it; Esc is never pressed on the box itself, where two of them
 * open the picker again or drop a draft. */
async function backOut(driver: QueuePullDriver, before: string, timing: QueuePullTiming): Promise<boolean> {
  for (let round = 0; round < 5; round += 1) {
    const box = boxWords(driver.rows());
    if (box === null) {
      if (!pageUp(driver.rows())) {
        // Between two pages: give the next one its time.
        if (await settled(() => boxWords(driver.rows()), (now) => now !== null, timing) === null) return false;
        continue;
      }
      const drawn = driver.rows().join("\n");
      if (!(await driver.key(ESCAPE))) return false;
      await settled(() => driver.rows().join("\n"), (now) => now !== drawn, timing);
      continue;
    }
    if (box !== before && box.includes(COMMAND)) {
      for (let press = 0; press < COMMAND.length; press += 1) {
        if (!(await driver.key(BACKSPACE))) return false;
      }
    }
    // The page may still open late: a settled box, not one read. A suggestion
    // it held need not come back.
    if (await settled(() => boxWords(driver.rows()), (now) => now === before || now === "", timing) !== null) return true;
  }
  return false;
}

/** Empties the box of the prompt `/rewind` put there. */
async function emptyBox(driver: QueuePullDriver, holds: (box: string | null) => boolean, timing: QueuePullTiming): Promise<boolean> {
  for (let round = 0; round < MAX_CLEARS; round += 1) {
    const drawn = filledBox(driver.rows());
    if (drawn === null) return false;
    for (let press = 0; press < 2 * drawn.split("\n").length + 2; press += 1) {
      if (!(await driver.key(CLEAR_LINE))) return false;
    }
    const now = await settled(() => filledBox(driver.rows()), (box) => box !== null && box !== drawn, timing);
    if (now === null) return false;
    if (!holds(now)) return wholeBox(driver.rows()) !== null;
  }
  return false;
}

async function rewindClaude(driver: QueuePullDriver, target: RewindTarget, timing: QueuePullTiming = TIMING): Promise<RewindResult> {
  const slow = { ...timing, waitMs: 3 * timing.waitMs };
  const rows = drawnRows(driver.rows());
  const before = boxWords(rows);
  if (before === null || queuedHintShown(rows) || agentWorking(rows.map((text) => ({ text })))) return { ok: false, reason: "busy" };
  const leave = async (reason: "busy" | "not_found" | "not_offered", box = ""): Promise<RewindResult> =>
    (await backOut(driver, box, timing)) ? { ok: false, reason } : { ok: false, reason: "stuck" };

  // The words in the box may be Claude's dim suggestion, which these rows do
  // not tell from a draft: typing replaces the one and adds to the other.
  if (!(await driver.key(COMMAND))) return { ok: false, reason: "stuck" };
  const typed = await settled(() => boxWords(driver.rows()), (box) => !!box?.includes(COMMAND), timing);
  if (typed !== COMMAND) return leave("busy", before);
  if (await settled(() => driver.rows().some((row) => MENU.test(row)), Boolean, timing) === null) return leave("not_offered", before);
  if (!(await driver.key(ENTER))) return leave("busy", before);
  let list = await settled(() => claudeRewindPicker(driver.rows()), (now) => now !== null, slow);
  // Still in the box: Claude was not reading keys yet.
  if (!list) return leave(pageUp(driver.rows()) ? "not_found" : "busy", before);
  if (list.cursor !== CURRENT) return leave("not_found", before);

  // Back over the prompts after the target, each checked. Commands are the one
  // exception: the transcript lists some the picker leaves out.
  let left = target.later.length;
  for (;;) {
    const drawn: string = list.drawn;
    if (!(await driver.key(UP))) return leave("not_found", before);
    list = await settled(() => claudeRewindPicker(driver.rows()), (now) => now !== null && now.drawn !== drawn, timing);
    if (!list) return leave("not_found", before);
    const row = list.cursor;
    let at = left - 1;
    while (at >= 0 && !rowIs(row, target.later[at]) && isCommand(target.later[at])) at -= 1;
    if (at >= 0 && rowIs(row, target.later[at])) {
      left = at;
      continue;
    }
    if (at < 0 && rowIs(row, target.text)) break;
    if (!isCommand(row)) return leave("not_found", before);
  }

  // The prompt back in the box is the sign that the conversation went back; a
  // box taller than the pane shows only its end.
  const all = bare(target.text);
  const holds = (box: string | null) => {
    if (!box?.trim()) return false;
    const shown = bare(box);
    return shown === "" || all.includes(shown) || !!target.cut;
  };
  const restored = () => holds(filledBox(driver.rows()));
  if (!(await driver.key(ENTER))) return leave("not_found", before);
  // Without checkpoints there is nothing to choose: the box fills at once.
  let options = await settled<Page | "restored" | null>(() => (restored() ? "restored" : claudeRewindOptions(driver.rows())), (now) => now !== null, slow);
  if (options !== "restored") {
    for (let press = 0; options && options.cursor !== CONVERSATION_ONLY && press < MAX_OPTIONS; press += 1) {
      const drawn: string = options.drawn;
      if (!(await driver.key(DOWN))) return leave("not_offered", before);
      options = await settled(() => claudeRewindOptions(driver.rows()), (now) => now !== null && now.drawn !== drawn, timing);
    }
    if (options?.cursor !== CONVERSATION_ONLY) return leave("not_offered", before);
    if (!optionsAgree(driver.rows(), target)) return leave("not_found", before);
    if (!(await driver.key(ENTER))) return leave("not_offered", before);
  }
  if (await settled(restored, Boolean, slow) === null) {
    await backOut(driver, before, timing);
    return { ok: false, reason: "stuck" };
  }
  return (await emptyBox(driver, holds, timing)) ? { ok: true } : { ok: false, reason: "stuck" };
}

export const claudeRewind: RewindWalk | null = rewindClaude;
