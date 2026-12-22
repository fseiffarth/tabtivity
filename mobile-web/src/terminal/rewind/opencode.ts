/**
 * OpenCode's way back to an earlier prompt: the full TUI's `/fork`, probed on
 * 2.6.6 and 2.6.7 (`scripts/verify-cli/opencode/rewind.py`, 2026-12-22).
 *
 *   `/fork` opens `Fork session`: a Search field, `▪ Full session`, then one
 *     row a prompt, newest first (its words on one line, cut at the dialog's
 *     width, then the time), `┃` four columns left of the highlighted one.
 *     Enter copies the conversation before that prompt into a new session,
 *     shows it, and puts the prompt's words in the input box. Files stay; so
 *     does the old session, which nothing continues.
 *   `/undo` and the message dialog's Revert take the files back as well
 *     (`undo messages and file changes`): never used. Revert sits in the
 *     dialog Enter opens from `/timeline`, so Enter is never pressed there.
 *   A resumed or forked session only holds its newest messages at first and
 *     `/fork` lists no others, without saying so. Opening `/timeline` loads
 *     the rest (`Loading session history…` meanwhile), so it goes first.
 *   `mini` has none of these commands: not offered.
 *
 * The new session is the tab's own from its next prompt on: the session plugin
 * (`opencode_session.rs`) records it then, a fork having no parent id.
 */

import { openCodeBoxReset } from "../composer";
import { isOpenCodePlaceholder, openCodeDialogCloseKeys, openCodeMiniRow } from "../openCodeMini";
import { pollUntil, type QueuePullDriver, type QueuePullTiming } from "../queuePull";
import type { RewindResult, RewindTarget, RewindWalk } from "./types";

const ENTER = "\r";
const ESCAPE = "\u001b";
const DOWN = "\u001b[B";
const TIMING: QueuePullTiming = { waitMs: 1500, pollMs: 60 };
/** Loading a long history and copying it take longer than a key: this many
 * times `waitMs`. */
const SLOW = 14;
/** Rounds of the box reset, 32 lines each, for a long prompt put back. */
const RESET_ROUNDS = 8;
/** Prompts without words (a picture alone) the picker may list between those
 * the transcript has. */
const MAX_BLANK_ROWS = 20;

const EDGE = /^\s*╹▀{3,}/u;
const BAR = /^\s*┃(?: {1,2}|$)/u;
const BUSY = /\besc (?:interrupt|stop|again)\b/u;
const FORK = "Fork session";
const TIMELINE = "Search timeline";
const LOADING = /Loading session history/u;
const FORKED = /\bForked session\b/u;
/** A picker row's time, in the locale's short form (`7:24 AM`, `07:24`). */
const ROW_TIME = /(\s+)\d{1,2}[:.]\d{2}(?:[\s\u202f]?\p{L}[\p{L}.]{0,3})?$/u;
/** The chips a prompt's pictures left in its words, whitespace out and maybe
 * cut short; the transcript drops them. */
const CHIPS = /^(?:\[Image\d+\])*(?:\[(?:I|Im|Ima|Imag|Image\d*)?)?$/u;

interface Box {
  /** What the box holds, blank rows at either end cut; none when empty. */
  lines: string[];
  /** The command list over it, first row first. */
  popup: string[];
  shell: boolean;
}

/** The full TUI's input box. Rows are cut at the box's own width: a wide pane
 * has the sidebar beside it. The agent row is not read for its agent, which a
 * narrow pane leaves out. */
function readBox(rows: readonly string[]): Box | null {
  let edge = rows.length - 1;
  while (edge > 1 && !EDGE.test(rows[edge])) edge -= 1;
  const width = EDGE.exec(rows[edge] ?? "")?.[0].length;
  if (!width || !BAR.test(rows[edge - 1])) return null;
  const agent = rows[edge - 1].slice(0, width).replace(BAR, "").trim();
  if (!agent) return null;
  const lines: string[] = [];
  const popup: string[] = [];
  for (let at = edge - 2; at >= 0 && BAR.test(rows[at]); at -= 1) {
    const row = rows[at].slice(0, width).replace(BAR, "").trimEnd();
    if (row.endsWith("┃")) popup.unshift(row.slice(0, -1).trim());
    else if (popup.length > 0) break;
    else lines.unshift(row);
  }
  while (lines.length > 0 && !lines[0].trim()) lines.shift();
  while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
  if (lines.length === 1 && isOpenCodePlaceholder(lines[0])) lines.pop();
  return { lines, popup, shell: /^Shell\b/u.test(agent) };
}

interface PickerRow {
  label: string;
  /** The label was cut to the dialog's width. */
  cut: boolean;
  /** `▪ Full session`, the only row that is no prompt. */
  full: boolean;
}

interface Dialog {
  /** The highlighted row of the list. */
  cursor: PickerRow | null;
  /** All it draws, to see a key act. */
  drawn: string;
}

/** The dialog titled `title`, whose rows lie over the chat's. */
function readDialog(rows: readonly string[], title: string): Dialog | null {
  const heading = new RegExp(`(?:^|\\s)${title}\\s{2,}esc(?=\\s|$)`, "u");
  let top = rows.length - 1;
  while (top >= 0 && !heading.test(rows[top])) top -= 1;
  if (top < 0) return null;
  const column = rows[top].lastIndexOf(title);
  const end = rows[top].indexOf("esc", column) + 3;
  const cells = rows.slice(top + 1).map((row) => ({ gutter: row.slice(column - 4, column), text: row.slice(column, end).trimEnd() }));
  let from = cells.findIndex((cell) => cell.text.trim());
  if (from >= 0 && cells[from].text === "Search") {
    from = cells.findIndex((cell, index) => index > from && cell.text.trim());
  }
  const list = from < 0 ? [] : cells.slice(from);
  const close = list.findIndex((cell) => !cell.text.trim());
  const listed = close < 0 ? list : list.slice(0, close);
  const lit = listed.find((cell) => cell.gutter.startsWith("┃"));
  const time = lit && ROW_TIME.exec(lit.text);
  const label = lit ? lit.text.slice(0, time ? time.index : undefined).trim() : "";
  return {
    cursor: lit ? {
      label,
      cut: label.endsWith("…") || (!!time && time[1].length <= 2),
      full: !time && lit.gutter.includes("▪"),
    } : null,
    drawn: listed.map((cell) => cell.gutter + cell.text).join("\n"),
  };
}

function bare(text: string): string {
  return text.replace(/\s+/gu, "");
}

/** Whether a picker row is the prompt `text`. */
function isPrompt(row: PickerRow, text: string): boolean {
  const words = bare(text);
  const shown = bare(row.label);
  if (!words || !shown) return false;
  if (shown === words || (shown.startsWith(words) && CHIPS.test(shown.slice(words.length)))) return true;
  return row.cut && words.startsWith(shown.replace(/…$/u, ""));
}

function dialogOpen(rows: readonly string[]): boolean {
  return openCodeDialogCloseKeys(rows).length > 0;
}

function atEmptyBox(rows: readonly string[]): boolean {
  return !dialogOpen(rows) && readBox(rows)?.lines.length === 0;
}

/** Empties the box, read back after each round. */
async function emptyBox(driver: QueuePullDriver, timing: QueuePullTiming): Promise<boolean> {
  for (let round = 0; round < RESET_ROUNDS; round += 1) {
    const box = await pollUntil(() => readBox(driver.rows()), (now) => !!now, timing);
    if (atEmptyBox(driver.rows())) return true;
    if (!box || dialogOpen(driver.rows()) || !(await driver.key(openCodeBoxReset()))) return false;
    const before = box.lines.join("\n");
    await pollUntil(() => driver.rows(), (rows) => atEmptyBox(rows) || readBox(rows)?.lines.join("\n") !== before, timing);
  }
  return atEmptyBox(driver.rows());
}

/** Back to the empty input box with nothing forked. */
async function backOut(driver: QueuePullDriver, timing: QueuePullTiming): Promise<RewindResult> {
  if (dialogOpen(driver.rows())) {
    if (!(await driver.key(ESCAPE))) return { ok: false, reason: "stuck" };
    await pollUntil(() => driver.rows(), (rows) => !dialogOpen(rows), timing);
  }
  if (dialogOpen(driver.rows()) || !(await emptyBox(driver, timing))) return { ok: false, reason: "stuck" };
  return { ok: false, reason: "not_found" };
}

/** Runs a slash command that opens the dialog titled `title`. Enter goes in
 * only once the box holds the command and the list over it leads with it. */
async function openWith(driver: QueuePullDriver, command: string, title: string, timing: QueuePullTiming): Promise<boolean> {
  if (!(await driver.key(command))) return false;
  const typed = (rows: readonly string[]) => {
    const box = readBox(rows);
    return box?.lines.join("\n") === command && !!box.popup[0]?.startsWith(`${command} `);
  };
  if (!typed(await pollUntil(() => driver.rows(), typed, timing))) return false;
  if (!(await driver.key(ENTER))) return false;
  const open = (dialog: Dialog | null) => !!dialog?.cursor;
  return open(await pollUntil(() => readDialog(driver.rows(), title), open, timing));
}

/** `/timeline` once, for the messages the session has not loaded. */
async function loadHistory(driver: QueuePullDriver, timing: QueuePullTiming): Promise<boolean> {
  if (!(await openWith(driver, "/timeline", TIMELINE, timing))) return false;
  const loaded = (rows: readonly string[]) => !!readDialog(rows, TIMELINE)?.cursor && !rows.some((row) => LOADING.test(row));
  const slow = { ...timing, waitMs: timing.waitMs * SLOW };
  if (!loaded(await pollUntil(() => driver.rows(), loaded, slow))) return false;
  if (!(await driver.key(ESCAPE))) return false;
  return atEmptyBox(await pollUntil(() => driver.rows(), atEmptyBox, timing));
}

/** One row down, the list read once it has moved and stands still. */
async function stepDown(driver: QueuePullDriver, timing: QueuePullTiming): Promise<PickerRow | null> {
  const before = readDialog(driver.rows(), FORK)?.drawn;
  if (!(await driver.key(DOWN))) return null;
  let last: string | undefined;
  const dialog = await pollUntil(() => readDialog(driver.rows(), FORK), (now) => {
    const still = !!now?.cursor && now.drawn !== before && now.drawn === last;
    last = now?.drawn;
    return still;
  }, timing);
  return dialog && dialog.drawn !== before ? dialog.cursor : null;
}

/** Highlights `target` in the fork list. Every prompt passed on the way must
 * be the transcript's too, so one of two alike is told by its place. */
async function findPrompt(driver: QueuePullDriver, target: RewindTarget, timing: QueuePullTiming): Promise<boolean> {
  const start = readDialog(driver.rows(), FORK)?.cursor;
  if (!start?.full) return false;
  const wanted = [target.text, ...target.later];
  let blanks = 0;
  while (wanted.length > 0) {
    const row = await stepDown(driver, timing);
    if (!row || row.full) return false;
    if (!row.label) {
      blanks += 1;
      if (blanks > MAX_BLANK_ROWS) return false;
      continue;
    }
    if (!isPrompt(row, wanted.pop()!)) return false;
  }
  return true;
}

export const openCodeRewind: RewindWalk | null = async (driver, target, timing = TIMING) => {
  const rows = driver.rows();
  const box = readBox(rows);
  const drawn = rows.filter((row) => row.trim());
  if (!box) {
    const mini = openCodeMiniRow(drawn[drawn.length - 1] ?? "");
    return { ok: false, reason: mini && !mini.busy ? "not_offered" : "busy" };
  }
  if (box.shell || !atEmptyBox(rows) || drawn.slice(-4).some((row) => BUSY.test(row))) return { ok: false, reason: "busy" };

  if (!(await loadHistory(driver, timing))
    || !(await openWith(driver, "/fork", FORK, timing))
    || !(await findPrompt(driver, target, timing))) {
    return backOut(driver, timing);
  }
  if (!(await driver.key(ENTER))) return backOut(driver, timing);

  // The dialog closes on the old session, the new one is drawn after a blank
  // screen, and only then does its box hold the prompt: until it does, a reset
  // would come too early. With neither words nor toast nothing was forked.
  // The words are not compared again: its row was, and pictures add chips.
  let forked = false;
  const slow = { ...timing, waitMs: timing.waitMs * SLOW };
  const landed = await pollUntil(() => driver.rows(), (now) => {
    forked ||= now.some((row) => FORKED.test(row));
    return !dialogOpen(now) && (readBox(now)?.lines.length ?? 0) > 0;
  }, slow);
  if (dialogOpen(landed)) return { ok: false, reason: "stuck" };
  if (!readBox(landed)?.lines.length) return forked ? { ok: false, reason: "stuck" } : backOut(driver, timing);
  return (await emptyBox(driver, timing)) ? { ok: true } : { ok: false, reason: "stuck" };
};
