/**
 * Muse's way back to an earlier prompt: its own `/rewind`. Probed on 1.5.1 and 1.5.5
 * with the offline echo provider at 120, 60 and 42 columns
 * (`scripts/verify-cli/muse/rewind.py`, which drives this walk) —
 *
 *   `/rewind` Enter opens a picker over the whole pane: `Rewind conversation`,
 *     then the prompts, newest first, the `⟩` on the newest. A row is the
 *     prompt on one line, cut with `…`, and the word `Exact`; a paste of more
 *     than 1000 characters is `[Pasted Content 1474 chars]`. ↓ goes one back,
 *     scrolls the list at its last row and wraps from the first prompt to the
 *     newest. `!` lines, slash commands and a prompt Esc handed back have no
 *     row; neither has one queued behind a turn, which the transcript does
 *     not record as a prompt either. `Blocked` in place of `Exact` marks one
 *     Muse will not go back to (`Cannot rewind: retained history cannot be
 *     replayed safely`): what was sent after a `/rewind` in a resumed session.
 *     The cursor starts on the newest `Exact` one; Home goes to the top.
 *   Enter there asks once more: `Creates a new conversation branch. Your files
 *     stay unchanged.` over `⟩ Rewind conversation` and `Never mind`.
 *   Enter again loads the branch (`Loading rewind conversation...`; what is
 *     typed meanwhile is lost) and draws the shortened chat over `• You're
 *     continuing from this point in a new conversation`, the prompt back in
 *     the input box, unsent. Ctrl+C clears that draft; on an empty box it
 *     arms quitting, so it is only pressed on a filled one.
 *
 * While a turn runs (its `Double checking` included) `/rewind` refuses. The
 * branch is a session of its own: the hook records it at the next prompt, and
 * its log opens with the turns it kept (`muse_session.rs`). The binary also
 * names a page asking what to do with running background tasks; it was not
 * reached, so any page but the two above is left with Esc.
 */

import { agentWorking } from "../agentBusy";
import { inputBoxLines, pollUntil, type QueuePullDriver, type QueuePullTiming } from "../queuePull";
import type { RewindResult, RewindTarget, RewindWalk } from "./types";

const DOWN = "\u001b[B";
const HOME = "\u001b[H";
const ENTER = "\r";
const ESCAPE = "\u001b";
const BACKSPACE = "\u007f";
const CTRL_C = "\u0003";
const COMMAND = "/rewind";
/** The box holding just the command; the slash menu is drawn inside the box. */
const TYPED = /^\/rewind\s*(?:\n|$)/u;

const TITLE = "Rewind conversation";
/** The slash menu's row for the command. */
const MENU = /^\s+\/rewind\s{2,}\S/u;
const PICKER_ROW = /^[⟩ ] (.*\S)\s{2,}(Exact|Blocked)\s*$/u;
const CONFIRM = "Creates a new conversation branch. Your files stay unchanged.";
const CONFIRM_CURSOR = /^⟩ Rewind conversation\s*$/u;
/** The branch is open: the line under the turns it kept. Until it is drawn the
 * footer says `Loading rewind conversation...`, and typing is lost. */
const BRANCHED = /^\s*• You're continuing from this point\b/u;
const LOADING = /\bLoading rewind\b/u;
const NOTHING = /\bnothing to rewind yet\s*$/u;
/** What the empty box may say (the three tips the binary holds), cut at the
 * edge of a narrow pane. */
const TIPS = ["Type @ to search and insert workspace file paths", "Start a message with ! to run a shell command yourself", "Paste an image with Ctrl+V"];
const TIP_SHOWN = 20;
const RULE = /^\s*─{3,}/u;
const CHIP = /\[Pasted Content (\d+) chars\]/u;
const CUT_CHIP = /\[Pasted[^\]]*$/u;
/** The transcript keeps this much of a prompt (`MAX_PROMPT_CHARS`), trimmed. */
const KEPT_CHARS = 6000;
const TRIMMED = 16;

const TIMING: QueuePullTiming = { waitMs: 1500, pollMs: 60 };

const blank = (char: string | undefined) => char !== undefined && /\s/u.test(char);

/** `shown`, as Muse draws a prompt on one line or in its box, is `prompt`:
 * whitespace aside, a paste's chip standing for as many characters as it
 * says, and only its start where `shown` ends in `…`. */
export function museShows(shown: string, prompt: string, cut = false): boolean {
  const open = shown.trimEnd().endsWith("…");
  const chars = [...prompt];
  const short = cut || chars.length >= KEPT_CHARS;
  const from = (rest: string, start: number): boolean => {
    let at = start;
    const chip = CHIP.exec(rest);
    for (const char of (chip ? rest.slice(0, chip.index) : rest).replace(/\s+/gu, "")) {
      while (blank(chars[at])) at += 1;
      if (at >= chars.length) return short;
      if (chars[at] !== char) return false;
      at += 1;
    }
    if (!chip) return open || chars.slice(at).every(blank);
    const after = rest.slice(chip.index + chip[0].length);
    // A break before the paste may be its own first character or not.
    for (;;) {
      const end = at + Number(chip[1]);
      if (end >= chars.length) {
        if (short || (end - chars.length <= TRIMMED && !after.trim())) return true;
      } else if (from(after, end)) return true;
      if (!blank(chars[at])) return false;
      at += 1;
    }
  };
  // A row that ends in the prompt's own `…` is that prompt, not a cut one.
  return from(open ? shown.trimEnd().slice(0, -1).replace(CUT_CHIP, "") : shown, 0);
}

interface Picker {
  /** The listed prompts as drawn, newest first. */
  prompts: { text: string; blocked: boolean }[];
  /** The one the `⟩` stands on. */
  at: number;
}

/** The rows under `/rewind`'s title, or null when no page of it is up. */
function page(rows: readonly string[]): string[] | null {
  const drawn = rows.filter((row) => row.trim());
  return drawn[0]?.trim() === TITLE ? drawn.slice(1) : null;
}

/** `/rewind`'s list of prompts, or null while it is not up. */
export function museRewindPicker(rows: readonly string[]): Picker | null {
  const listed = page(rows);
  if (!listed) return null;
  const prompts: Picker["prompts"] = [];
  // Under a blocked row the page ends in `Cannot rewind: …`.
  for (const row of listed) {
    const found = PICKER_ROW.exec(row);
    if (!found) break;
    prompts.push({ text: found[1], blocked: found[2] === "Blocked" });
  }
  const at = listed.findIndex((row) => row.startsWith("⟩ "));
  return at < 0 || at >= prompts.length ? null : { prompts, at };
}

/** The page asking once more, its cursor on going back and saying that files
 * stay. */
export function museRewindConfirm(rows: readonly string[]): boolean {
  const drawn = page(rows);
  if (!drawn) return false;
  const cursor = drawn.findIndex((row) => row.startsWith("⟩"));
  return cursor > 0 && CONFIRM_CURSOR.test(drawn[cursor])
    && drawn.slice(0, cursor).map((row) => row.trim()).join(" ") === CONFIRM;
}

/** `rows` down to the last drawn one: Muse leaves the pane empty under a
 * short chat. */
function drawnRows(rows: readonly string[]): readonly string[] {
  let end = rows.length;
  while (end > 0 && !rows[end - 1].trim()) end -= 1;
  return rows.slice(0, end);
}

/** The input box's lines, "" where it only shows a tip; null without one. */
function box(rows: readonly string[]): string | null {
  if (page(rows)) return null;
  const lines = inputBoxLines(drawnRows(rows));
  if (!lines) return null;
  const text = lines.join("\n").trim();
  return text.length >= TIP_SHOWN && TIPS.some((tip) => tip.startsWith(text)) ? "" : text;
}

/** What a box taller than the pane shows of its prompt: the rows over its last
 * rule, their `❯` off the screen. "" when that is not what is there. */
function tallBox(rows: readonly string[]): string {
  if (page(rows) || inputBoxLines(drawnRows(rows))) return "";
  const rules = rows.flatMap((row, index) => (RULE.test(row) ? [index] : []));
  const end = rules.pop() ?? 0;
  return rows.slice((rules.pop() ?? -1) + 1, end).join("").replace(/\s+/gu, "");
}

/** The branch is loaded: its line is in sight. */
function branched(rows: readonly string[]): boolean {
  return !page(rows) && !rows.some((row) => LOADING.test(row)) && rows.some((row) => BRANCHED.test(row));
}

/** The box fills the pane, so that line cannot be in sight. */
function boxFills(rows: readonly string[]): boolean {
  const rules = rows.flatMap((row, index) => (RULE.test(row) ? [index] : []));
  return !page(rows) && !rows.some((row) => LOADING.test(row)) && drawnRows(rows).length >= rows.length - 1
    && rules.length > 0 && (rules.length < 2 || rules[rules.length - 2] < 3);
}

/** Reads the screen until `done` holds on two reads in a row that agree: one
 * alone may catch a half-drawn page. Null when it never does. */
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

/** Closes what `/rewind` left open. True once the input box is back, empty. */
async function backOut(driver: QueuePullDriver, timing: QueuePullTiming): Promise<boolean> {
  for (let round = 0; round < 5; round += 1) {
    const rows = driver.rows();
    if (page(rows)) {
      const drawn = rows.join("\n");
      if (!(await driver.key(ESCAPE))) return false;
      await settled(() => driver.rows().join("\n"), (now) => now !== drawn, timing);
      continue;
    }
    if (TYPED.test(box(rows) ?? "")) {
      for (let press = 0; press < COMMAND.length; press += 1) {
        if (!(await driver.key(BACKSPACE))) return false;
      }
    }
    // The page may still open late: a settled box, not one read.
    if (await settled(() => box(driver.rows()), (now) => now === "", timing) !== null) return true;
  }
  return false;
}

async function rewindMuse(driver: QueuePullDriver, target: RewindTarget, timing: QueuePullTiming = TIMING): Promise<RewindResult> {
  const slow = { ...timing, waitMs: 4 * timing.waitMs };
  const working = () => agentWorking(drawnRows(driver.rows()).map((text) => ({ text })));
  if (box(driver.rows()) !== "" || working()) return { ok: false, reason: "busy" };
  const leave = async (reason: "busy" | "not_found" | "not_offered"): Promise<RewindResult> =>
    (await backOut(driver, timing)) ? { ok: false, reason } : { ok: false, reason: "stuck" };

  if (!(await driver.key(COMMAND))) return leave("busy");
  if (await settled(() => box(driver.rows()), (now) => TYPED.test(now ?? ""), timing) === null) return leave("busy");
  if (await settled(() => driver.rows().some((row) => MENU.test(row)), Boolean, timing) === null) return leave("not_offered");
  if (!(await driver.key(ENTER))) return leave("busy");
  const opened = await settled(() => {
    const rows = driver.rows();
    if (rows.some((row) => NOTHING.test(row))) return "nothing";
    return box(rows) === "" && working() ? "working" : museRewindPicker(rows);
  }, (now) => now !== null, slow);
  if (opened === "nothing") return leave("not_found");
  // A turn began meanwhile, or the box still holds the command.
  if (opened === null || opened === "working") return leave(page(driver.rows()) ? "not_offered" : "busy");
  let list = opened as Picker;
  if (list.at !== 0) {
    // The cursor starts on the newest prompt that is not blocked.
    if (!(await driver.key(HOME))) return leave("not_found");
    const top = await settled(() => museRewindPicker(driver.rows()), (now) => now?.at === 0, timing);
    if (!top) return leave("not_found");
    list = top;
  }

  // Down over the prompts after the target, each checked.
  for (const prompt of [...target.later].reverse()) {
    const from = list;
    const passed = from.prompts[from.at];
    if (!museShows(passed.text, prompt)) return leave("not_found");
    if (!(await driver.key(DOWN))) return leave("not_found");
    const moved = await settled(() => museRewindPicker(driver.rows()), (now) => now !== null && JSON.stringify(now) !== JSON.stringify(from), timing);
    // The row it left is now the one above: not wrapped to the newest.
    if (!moved || moved.at === 0 || moved.prompts[moved.at - 1].text !== passed.text) return leave("not_found");
    list = moved;
  }
  const row = list.prompts[list.at];
  if (!museShows(row.text, target.text, target.cut)) return leave("not_found");
  if (row.blocked) return leave("not_offered");

  if (!(await driver.key(ENTER))) return leave("not_found");
  if (await settled(() => museRewindConfirm(driver.rows()), Boolean, slow) === null) return leave("not_offered");
  if (!(await driver.key(ENTER))) return leave("not_offered");
  // The prompt back in the box is the sign that the conversation went back.
  const all = target.text.replace(/\s+/gu, "");
  const restored = () => {
    const rows = driver.rows();
    if (!branched(rows) && !boxFills(rows)) return false;
    const now = box(rows);
    if (now) return museShows(now, target.text, target.cut);
    const tall = tallBox(rows);
    return !!tall && (all.endsWith(tall) || !!target.cut);
  };
  // A box that filled the pane may have been cleared before the branch was
  // loaded, which fills it again: done is an empty box under the branch's line.
  const cleared = () => branched(driver.rows()) && box(driver.rows()) === "";
  for (let round = 0; round < 3; round += 1) {
    if (await settled(restored, Boolean, slow) === null) break;
    if (!(await driver.key(CTRL_C))) break;
    if (await settled(cleared, Boolean, slow) !== null) return { ok: true };
  }
  await backOut(driver, timing);
  return { ok: false, reason: "stuck" };
}

export const museRewind: RewindWalk | null = rewindMuse;
