/**
 * Prompts waiting in an agent CLI's queue, taken back out of it to be edited
 * (the desktop Reader's ↑ in an empty composer on Claude), and sent at once.
 * Codex and OpenCode (mini and full TUI) have their own walks below. Claude Code, probed
 * on 2.1.303 —
 *
 *   while messages wait behind a turn, the empty input box reads `Press up
 *     to edit queued messages` (with `, Enter to send them immediately:` on
 *     some screens);
 *   ↑ there takes every queued message out of the queue — none of them is
 *     sent any more — and puts them in the box, one line each in the order
 *     they were queued, the cursor after the last;
 *   Ctrl+U deletes the line up to the cursor and, at a line's start, the
 *     line break before it: pressed often enough it empties the box, and on
 *     an empty box it does nothing. Ctrl+L (bound to clear the input) leaves
 *     the box as it is.
 *
 * Every step is read back off the screen: nothing is pressed unless the box
 * shows that queue hint, and the box is emptied only once ↑ has filled it.
 * Which prompts came back is read off the box too — the newest of those sent
 * that its text ends with — since a prompt sent earlier may already have been
 * taken up by the turn.
 */

import { agentInputWrites } from "../../../shared/agentComposer";
import { openCodeBoxReset, openCodePictureChips } from "./composer";
import { isOpenCodePlaceholder, openCodeComposer } from "./openCodeMini";
import { CODEX_BOX_RULE, isCodexFooterRow } from "./statusLine";

/** The CLIs whose queue can be read off the screen. Copilot marks nothing,
 * and `ctrl+x q` quits OpenCode's full TUI when nothing is queued: only the
 * mini footer's count or the full TUI's `N queued` row may ever lead to that
 * key. Mirrors `queue_hint` in
 * `src-tauri/src/services/mobile_control/pty_bridge.rs`. */
export type QueueFamily = "claude" | "codex" | "opencode";

export function queueFamily(family: string): QueueFamily | null {
  return family === "claude" || family === "codex" || family === "opencode" ? family : null;
}

/** What the pull drives: the pane's screen and keyboard. */
export interface QueuePullDriver {
  /** The screen's rows as drawn now (`bufferRows`). */
  rows(): readonly string[];
  /** One key press; false when it did not go. */
  key(key: string): Promise<boolean>;
  /** The pane takes a paste between its markers (`bracketsAgentMessage`). */
  bracketed?(): boolean;
}

export interface QueuePullTiming {
  /** How long a key is given to show on screen. */
  waitMs: number;
  /** How often the screen is read meanwhile. */
  pollMs: number;
}

export type QueuePullResult =
  | {
    ok: true;
    /** What came back, for the composer. */
    text: string;
    /** How many of the prompts sent it holds: those left the queue. */
    pulled: number;
    /** They are the oldest of those sent, not the newest (`takenPrompts`). */
    oldest?: boolean;
    /** The box was emptied again; false leaves some of it in the CLI's box. */
    cleared: boolean;
  }
  | { ok: false; reason: "not_queued" | "not_pulled" };

const UP = "\u001b[A";
const CLEAR_LINE = "\u0015";
const QUEUED_HINT = /^Press up to edit queued messages\b/u;
const RULE = /^\s*─{3,}/u;
/** Codex 0.166.0: the heading over what Tab queued, its input box's `›` row
 * (a braille blank may stand for the space, `readableScreen`), and the key its
 * hint names: `shift+←` under tmux, `alt+↑` or `⌥ + ↑` elsewhere. */
const CODEX_QUEUED = /^\s*• Queued follow-up inputs\s*$/u;
const CODEX_BOX = /^›(?:[\s\u2800]|$)/u;
/** A prompt in that list; the list also holds an async question, which nothing
 * sends (`? 1 question`). */
const CODEX_QUEUED_ROW = /^\s*↳\s/u;
/** Codex's other list: what Enter put into the running turn, taken in at its
 * next tool call or its end. Nothing takes these back. */
const CODEX_STEERING = /^\s*• Messages to be submitted\b/u;
/** Codex paints single-dot braille sparkles over otherwise blank cells,
 * including the input marker and blank rows delimiting the box. Keep the
 * same normalization as readableScreen, which the live Chat already uses. */
const CODEX_SPARKLE = /[\u2801\u2802\u2804\u2808\u2810\u2820\u2840\u2880]/gu;
export const codexRow = (row: string) => row.replace(CODEX_SPARKLE, " ");
const CODEX_EDIT = /(shift|alt|⌥)\s*\+\s*[←↑]\s+edit last queued message/u;
const SHIFT_LEFT = "\u001b[1;2D";
const ALT_UP = "\u001b[1;3A";
/** OpenCode 2.2.5 mini: the footer's count, and its `ctrl+x q` panel — a
 * header, a Search row, then one row a prompt, words left and kind right,
 * down to a rule. The full TUI (2.4.2) counts what waits in the top row of
 * its box (`┃  2 queued · <first prompt>`) and opens a dialog of the same
 * `ctrl+x q`: `Search queued prompts` over one row a prompt (its first line,
 * then `1 of 2` at the right), a hint row under them. Both queue what the
 * chat types with Ctrl+X Enter (`agentQueueWrites`); Ctrl+X Q with nothing
 * queued quits the full TUI, so every press waits on one of these signs. */
// Mid-turn the count follows `esc interrupt · `; once the turn has stopped it
// opens the footer (`ctrl+x q 1 pending · Build · <model>`), which is where
// Send now's release has to find it.
const OPENCODE_PENDING = /(?:^\W*|· )ctrl\+x q \d+ pending\b/u;
const OPENCODE_QUEUED_ROW = /^\s*┃\s+\d+ queued · /u;
const OPENCODE_PANEL = /^\s*Pending prompts (\d+)\b/u;
const OPENCODE_SEARCH = /^\s*Search\s*$/u;
const OPENCODE_RULE = /^\s*▀{3,}/u;
const OPENCODE_KIND = /\s{2,}\S+\s*$/u;
const OPENCODE_DIALOG = /Search queued prompts/u;
const OPENCODE_DIALOG_END = /\bdelete ctrl\+d\b/u;
const OPENCODE_DIALOG_COUNT = /\s{2,}\d+ of \d+\s*$/u;
/** OpenCode's busy row: `esc interrupt`, `esc stop` where narrow, and the
 * `esc again` of a first Esc. */
const OPENCODE_BUSY = /\besc (?:interrupt|stop|again(?: to interrupt|: stop)?)\b/u;
/** OpenCode 2's busy row after a first Esc: `esc again to interrupt`, or
 * `esc again: stop` where the pane is narrow. */
const OPENCODE_STOP_AGAIN = /\besc again(?: to interrupt|: stop)\b/u;
const CTRL_X = "\u0018";
const CTRL_D = "\u0004";
const ESCAPE = "\u001b";
/** Claude's own `chat:sendNow`, Ctrl+X Ctrl+S, in one write (probed on
 * 2.1.322, `scripts/verify-cli/claude/send_now.py`): a running Bash command
 * moves to the background instead of being killed, a streaming answer stops
 * unmarked, and a turn not yet answering keeps its prompt — where Esc hands
 * it back into the box, unsent. Claude draws `ctrl+x ctrl+s to send now`
 * under a queued message (`⎿  Queued · ctrl+x ctrl+s to send now` since
 * 2.1.326; the keys are unchanged). */
const CLAUDE_SEND_NOW = "\u0018\u0013";
/** Most prompts a walk takes: `MAX_PENDING`. */
const MAX_QUEUED = 50;
const TIMING: QueuePullTiming = { waitMs: 1500, pollMs: 60 };
/** Between OpenCode's two Escs. Longer than `ESC_GAP` in `pty_bridge.rs`:
 * these go through a tmux client, which joins two inside its `escape-time`. */
const ESC_GAP_MS = 600;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function words(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/** The lines in Claude Code's input box — its `❯` row and the rows under it
 * up to the rule closing it, the `❯ ` and continuation indent cut (2.1.310
 * draws the live box's space after the `❯` as a no-break space) — or null
 * when no box is at the bottom of the screen. */
export function inputBoxLines(rows: readonly string[]): string[] | null {
  const from = Math.max(1, rows.length - 30);
  for (let index = rows.length - 2; index >= from; index -= 1) {
    if (!rows[index].startsWith("❯") || !RULE.test(rows[index - 1])) continue;
    const lines = [rows[index].replace(/^❯[ \u00a0]?/u, "")];
    for (let next = index + 1; next < rows.length; next += 1) {
      if (RULE.test(rows[next])) return lines.map((line) => line.trimEnd());
      lines.push(rows[next].replace(/^[ \u00a0]{2}/u, ""));
    }
    return null;
  }
  return null;
}

/** The screen says messages wait in `family`'s queue: on Claude the empty
 * box, where ↑ would take them back. */
export function queuedHintShown(rows: readonly string[], family: QueueFamily = "claude"): boolean {
  if (family === "codex") {
    const plain = rows.map(codexRow);
    const heading = plain.findIndex((row) => CODEX_QUEUED.test(row));
    return heading >= 0 && plain.slice(heading + 1).some((row) => CODEX_QUEUED_ROW.test(row));
  }
  if (family === "opencode") {
    // The mini draws inline, so blank rows may follow its footer.
    const drawn = rows.filter((row) => row.trim());
    return drawn.slice(-6).some((row) => OPENCODE_PENDING.test(row)) || drawn.slice(-14).some((row) => OPENCODE_QUEUED_ROW.test(row));
  }
  const box = inputBoxLines(rows);
  return !!box && QUEUED_HINT.test(box[0]);
}

/** Prompts wait to go into Codex's running turn ({@link steerCodexQueue}). */
export function codexSteering(rows: readonly string[]): boolean {
  return rows.some((row) => CODEX_STEERING.test(codexRow(row)));
}

/** Where Codex's box ends without a blank row: 0.177.4 draws a rule straight
 * under the draft, then its footer and hint (`tab to queue message`). Read as
 * the draft, those rows were typed back into the turn by Send now. */
function codexBoxEnd(row: string): boolean {
  return !row.trim() || CODEX_BOX_RULE.test(row) || isCodexFooterRow(row);
}

/** The lines in Codex's input box — its last `›` row and the rows under it up
 * to the blank row, rule or footer closing it — or null when none is on the
 * screen. */
export function codexBoxLines(rows: readonly string[]): string[] | null {
  const plain = rows.map(codexRow);
  for (let index = plain.length - 1; index >= 0; index -= 1) {
    if (!CODEX_BOX.test(plain[index])) continue;
    const lines = [plain[index].replace(/^›[\s\u2800]?/u, "")];
    for (let next = index + 1; next < plain.length && !codexBoxEnd(plain[next]); next += 1) {
      lines.push(plain[next].replace(/^ {2}/u, ""));
    }
    return lines.map((line) => line.trimEnd());
  }
  return null;
}

/** The key Codex's hint names for taking back the last queued message. */
function codexEditKey(rows: readonly string[]): string | null {
  for (const row of rows) {
    const named = CODEX_EDIT.exec(codexRow(row));
    if (named) return named[1] === "shift" ? SHIFT_LEFT : ALT_UP;
  }
  return null;
}

/** The prompts OpenCode's panel lists, or null while it is not up. The full
 * TUI's dialog floats over the chat, whose rows run on at its left: its text
 * starts where the heading's does. */
export function openCodePanelRows(rows: readonly string[]): string[] | null {
  const dialog = rows.findIndex((row) => OPENCODE_DIALOG.test(row));
  if (dialog >= 0) {
    const column = rows[dialog].search(OPENCODE_DIALOG);
    const listed: string[] = [];
    for (const row of rows.slice(dialog + 1)) {
      if (OPENCODE_DIALOG_END.test(row)) break;
      const text = row.slice(column).replace(OPENCODE_DIALOG_COUNT, "").trim();
      if (text) listed.push(text);
    }
    return listed;
  }
  const header = rows.findIndex((row) => OPENCODE_PANEL.test(row));
  if (header < 0) return null;
  const listed: string[] = [];
  for (const row of rows.slice(header + 1)) {
    if (OPENCODE_RULE.test(row)) break;
    if (row.trim() && !OPENCODE_SEARCH.test(row)) listed.push(row.replace(OPENCODE_KIND, "").trim());
  }
  return listed;
}

/** Whitespace out: a box wraps long words wherever it likes. */
function bare(text: string): string {
  return text.replace(/\s+/gu, "");
}

/** What a queued message came back as, and how many of the newest prompts
 * `sent` it was, compared from the newest back. A prompt known by its words
 * comes back exactly as sent, not as the box wrapped it; a box only shows the
 * end of what is taller than it. */
function matchSent(taken: readonly string[], sent: readonly string[]): { texts: string[]; pulled: number } {
  const texts = [...taken];
  let pulled = 0;
  while (pulled < taken.length && pulled < sent.length) {
    const at = taken.length - 1 - pulled;
    const prompt = sent[sent.length - 1 - pulled];
    const shown = bare(taken[at]);
    if (!shown || !bare(prompt).endsWith(shown)) break;
    texts[at] = prompt;
    pulled += 1;
  }
  return { texts, pulled };
}

/** Reads the screen until `done` holds or the wait is over. */
export async function pollUntil<T>(read: () => T, done: (value: T) => boolean, timing: QueuePullTiming): Promise<T> {
  const deadline = Date.now() + timing.waitMs;
  for (;;) {
    const value = read();
    if (done(value) || Date.now() >= deadline) return value;
    await sleep(timing.pollMs);
  }
}

/** Codex hands queued messages back one at a time, newest first, and each
 * replaces what its box held: every one is read and the box emptied before
 * the next. */
async function takeCodex(driver: QueuePullDriver, sent: readonly string[], timing: QueuePullTiming): Promise<{ texts: string[]; pulled: number; cleared: boolean } | null> {
  const taken: string[] = [];
  let cleared = true;
  for (let round = 0; round < MAX_QUEUED && cleared && queuedHintShown(driver.rows(), "codex"); round += 1) {
    const rows = driver.rows();
    const key = codexEditKey(rows);
    const before = words((codexBoxLines(rows) ?? []).join(" "));
    if (!key || !(await driver.key(key))) break;
    const box = await pollUntil(() => codexBoxLines(driver.rows()), (now) => !!now && words(now.join(" ")) !== before, timing);
    if (!box || words(box.join(" ")) === before) break;
    taken.unshift(box.join("\n").trim());
    const emptied = (now: string[] | null) => !!now && words(now.join(" ")) === before;
    for (let press = 0; press < 2 * box.length + 2; press += 1) {
      if (!(await driver.key(CLEAR_LINE))) break;
    }
    cleared = emptied(await pollUntil(() => codexBoxLines(driver.rows()), emptied, timing));
  }
  return taken.length === 0 ? null : { ...matchSent(taken, sent), cleared };
}

async function pullCodex(driver: QueuePullDriver, sent: readonly string[], timing: QueuePullTiming): Promise<QueuePullResult> {
  const taken = await takeCodex(driver, sent, timing);
  if (!taken) return { ok: false, reason: "not_pulled" };
  return { ok: true, text: taken.texts.join("\n"), pulled: taken.pulled, cleared: taken.cleared };
}

/** Between the writes of a prompt typed by a walk, and before its Enter: a
 * closer Enter is taken as part of a paste. */
const TYPE_GAP_MS = 80;
const ENTER_GAP_MS = 200;

/**
 * Send now on Codex, its turn running on (probed 0.172.0,
 * `scripts/verify-cli/codex/queue.py`): what Tab queued waits for the turn's
 * end, what Enter sends goes in at its next tool call, and Esc kills the
 * command at work. Nothing moves a prompt from one list to the other, and
 * taken back and entered one by one they would go newest first, so all are
 * taken back and then typed again, oldest first, with Enter. `unsent` is what
 * came out of the queue and did not go in, for the caller's composer, and
 * `pulled` how many of the newest of `sent` it holds.
 */
export async function steerCodexQueue(
  driver: QueuePullDriver,
  sent: readonly string[],
  timing: QueuePullTiming = TIMING,
): Promise<{ ok: boolean; unsent: string; pulled: number; cleared: boolean }> {
  const none = { ok: false, unsent: "", pulled: 0, cleared: true };
  if (!queuedHintShown(driver.rows(), "codex")) return none;
  const taken = await takeCodex(driver, sent, timing);
  if (!taken) return none;
  const left = (from: number, cleared: boolean) => ({
    ok: false, unsent: taken.texts.slice(from).join("\n"), pulled: Math.min(taken.pulled, taken.texts.length - from), cleared,
  });
  if (!taken.cleared) return left(0, false);
  const empty = words((codexBoxLines(driver.rows()) ?? []).join(" "));
  for (const [index, text] of taken.texts.entries()) {
    const writes = agentInputWrites(text, driver.bracketed?.() ?? false, "codex");
    for (const [at, write] of writes.entries()) {
      if (at > 0) await sleep(at === writes.length - 1 ? ENTER_GAP_MS : TYPE_GAP_MS);
      if (!(await driver.key(write))) return left(index, at === 0);
    }
    const emptied = (box: string[] | null) => !!box && words(box.join(" ")) === empty;
    // Still in the box: what follows would be typed onto it.
    if (!emptied(await pollUntil(() => codexBoxLines(driver.rows()), emptied, timing))) return left(index + 1, false);
  }
  return { ok: true, unsent: "", pulled: 0, cleared: true };
}

/** OpenCode's panel deletes from its top row. Each row must be one of the
 * prompts sent, or nothing is touched: its rows are cut to the width, so
 * what was sent is what comes back. */
async function pullOpenCode(driver: QueuePullDriver, sent: readonly string[], timing: QueuePullTiming): Promise<QueuePullResult> {
  if (!(await driver.key(CTRL_X)) || !(await driver.key("q"))) return { ok: false, reason: "not_pulled" };
  const listed = await pollUntil(() => openCodePanelRows(driver.rows()), (rows) => !!rows && rows.length > 0, timing);
  const panelUp = () => openCodePanelRows(driver.rows()) !== null;
  const close = async () => { if (panelUp()) await driver.key(ESCAPE); };
  if (!listed || listed.length === 0) {
    await close();
    return { ok: false, reason: "not_pulled" };
  }
  const prompts = sent.slice(-listed.length);
  const known = prompts.length === listed.length
    && listed.every((row, index) => bare(prompts[index] + openCodePictureChips(prompts[index])).startsWith(bare(row).replace(/…$/u, "")));
  if (!known) {
    await close();
    return { ok: false, reason: "not_pulled" };
  }
  let left = listed.length;
  while (left > 0) {
    if (!(await driver.key(CTRL_D))) break;
    const now = await pollUntil(() => openCodePanelRows(driver.rows()), (rows) => (rows?.length ?? 0) < left, timing);
    if ((now?.length ?? 0) >= left) break;
    left = now?.length ?? 0;
  }
  await close();
  const pulled = listed.length - left;
  if (pulled === 0) return { ok: false, reason: "not_pulled" };
  // Deleted from the top: the oldest went first, the newest may be left.
  return { ok: true, text: prompts.slice(0, pulled).join("\n"), pulled, oldest: left > 0, cleared: true };
}

/** Which of `sent` (oldest first) a pull took out of the queue. */
export function takenPrompts<T>(sent: readonly T[], result: { pulled: number; oldest?: boolean }): T[] {
  return result.oldest ? sent.slice(0, result.pulled) : sent.slice(sent.length - result.pulled);
}

/** OpenCode 2.4.2 keeps what waits after its turn was stopped (mini and the
 * full TUI alike: `2 pending` / `2 queued` stay, nothing runs): the panel's
 * Enter (`steer`) sends the top prompt, and the ones behind it follow as turns
 * of their own. Waits for the stop to land, and presses only while the queue
 * still shows. */
async function releaseOpenCodeQueue(driver: QueuePullDriver, timing: QueuePullTiming): Promise<void> {
  const stopped = (rows: readonly string[]) => !rows.filter((row) => row.trim()).slice(-4).some((row) => OPENCODE_BUSY.test(row));
  const rows = await pollUntil(() => driver.rows(), stopped, { ...timing, waitMs: 2 * timing.waitMs });
  if (!stopped(rows) || !queuedHintShown(rows, "opencode")) return;
  if (!(await driver.key(CTRL_X)) || !(await driver.key("q"))) return;
  const listed = await pollUntil(() => openCodePanelRows(driver.rows()), (now) => !!now && now.length > 0, timing);
  if (listed && listed.length > 0) await driver.key("\r");
  if (openCodePanelRows(driver.rows()) !== null) await driver.key(ESCAPE);
}

/** What a stop leaves to do once the desktop has pressed Esc. Codex drops
 * what Tab queued back into its box: Enter sends it, once the list is gone,
 * and does nothing if the turn had ended and sent it first. OpenCode's queue
 * is released through its panel ({@link releaseOpenCodeQueue}). */
export async function finishSendNow(driver: QueuePullDriver, family: QueueFamily, timing: QueuePullTiming = TIMING): Promise<void> {
  if (family === "opencode") return releaseOpenCodeQueue(driver, timing);
  if (family !== "codex") return;
  const gone = (rows: readonly string[]) => !queuedHintShown(rows, family);
  if (gone(await pollUntil(() => driver.rows(), gone, { ...timing, waitMs: 4000 }))) await driver.key("\r");
}

/** Send now off the desktop's own copy of the pane, while the screen still
 * shows the queue: Claude's own send-now chord, Esc as the other CLIs' stop
 * takes it. On Codex that is its plain stop, with a queue that would otherwise
 * be left in a box the chat does not show; its Send now is
 * {@link steerCodexQueue}. */
export async function sendQueuedNow(driver: QueuePullDriver, family: QueueFamily): Promise<boolean> {
  if (!queuedHintShown(driver.rows(), family)) return false;
  if (family === "claude") return driver.key(CLAUDE_SEND_NOW);
  if (!(await driver.key(ESCAPE))) return false;
  if (family === "opencode") {
    await sleep(ESC_GAP_MS);
    if (!(await driver.key(ESCAPE))) return false;
  }
  await finishSendNow(driver, family);
  return true;
}

/** What a plain stop leaves to do once the stop key went in. OpenCode 2
 * stops a turn only on a second Esc: the first just asks `esc again`, and the
 * turn ran on (probed 2.4.2, full TUI and mini, 2026-11-26,
 * `scripts/verify-cli/opencode/chat_send.py`). The second goes in only while
 * the busy row still asks for it, so a turn that ended meanwhile gets none. */
export async function finishStop(driver: QueuePullDriver, family: QueueFamily | null): Promise<void> {
  if (family !== "opencode") return;
  await sleep(ESC_GAP_MS);
  if (driver.rows().filter((row) => row.trim()).slice(-4).some((row) => OPENCODE_STOP_AGAIN.test(row))) {
    await driver.key(ESCAPE);
  }
}

/**
 * Takes the queued messages back out of Claude's queue into the caller's
 * hands and empties the box ↑ put them in. `sent` is what was sent to the
 * tab and not yet seen recorded, oldest first.
 */
export async function pullQueuedPrompts(
  driver: QueuePullDriver,
  sent: readonly string[],
  timing: QueuePullTiming = TIMING,
  family: QueueFamily = "claude",
): Promise<QueuePullResult> {
  if (family !== "claude" && !queuedHintShown(driver.rows(), family)) return { ok: false, reason: "not_queued" };
  if (family === "codex") return pullCodex(driver, sent, timing);
  if (family === "opencode") return pullOpenCode(driver, sent, timing);
  /** Reads the box until `done` holds or the wait is over. */
  const until = async (done: (box: string[] | null) => boolean): Promise<string[] | null> => {
    const deadline = Date.now() + timing.waitMs;
    for (;;) {
      const box = inputBoxLines(driver.rows());
      if (done(box) || Date.now() >= deadline) return box;
      await sleep(timing.pollMs);
    }
  };
  const filled = (box: string[] | null) => !!box && !QUEUED_HINT.test(box[0]) && box.some((line) => line.trim());

  if (!queuedHintShown(driver.rows())) return { ok: false, reason: "not_queued" };
  if (!(await driver.key(UP))) return { ok: false, reason: "not_pulled" };
  const box = await until(filled);
  if (!box || !filled(box)) return { ok: false, reason: "not_pulled" };

  const shown = words(box.join(" "));
  let pulled = 0;
  for (let count = sent.length; count > 0; count -= 1) {
    const tail = words(sent.slice(-count).join(" "));
    if (shown === tail || shown.endsWith(` ${tail}`)) {
      pulled = count;
      break;
    }
  }
  // Anything else the box holds (a message typed into the terminal and
  // queued there) comes along as drawn, so nothing is lost by emptying it.
  const known = sent.slice(sent.length - pulled).join("\n");
  const text = pulled > 0 && shown === words(known) ? known : box.join("\n").trim();

  return { ok: true, text, pulled, cleared: await emptyClaudeBox(driver, box, timing) };
}

/** Empties Claude's input box, which holds `box`: two Ctrl+U per drawn row
 * cover each line and the break before it, and a box taller than the screen
 * shows takes another round. True once its words are gone. */
async function emptyClaudeBox(driver: QueuePullDriver, box: readonly string[], timing: QueuePullTiming): Promise<boolean> {
  const last = words(box.join(" ")).slice(-24);
  const emptied = (now: string[] | null) => !!now && !words(now.join(" ")).includes(last);
  for (let round = 0; round < 3; round += 1) {
    const rows = inputBoxLines(driver.rows())?.length ?? box.length;
    for (let press = 0; press < 2 * rows + 2; press += 1) {
      if (!(await driver.key(CLEAR_LINE))) break;
    }
    if (emptied(await pollUntil(() => inputBoxLines(driver.rows()), emptied, timing))) return true;
  }
  return false;
}

/** How long a stop is watched for a prompt Claude hands back. */
const STOP_TIMING: QueuePullTiming = { waitMs: 3000, pollMs: 80 };

/** Claude's box as a stop is pressed, for {@link takeBackStopped}. */
export function claudeBoxWords(rows: readonly string[]): string {
  return words((inputBoxLines(rows) ?? []).join(" "));
}

/** OpenCode 2's full TUI: the box's bottom edge, right under its agent row. */
const OPENCODE_EDGE = /^\s*╹▀{3,}/u;
/** A row inside that box: its `┃`, then the text two columns over. */
const OPENCODE_BAR = /^\s*┃(?: {1,2}|$)/u;

/**
 * The lines in OpenCode 2's input box — the `┃` rows over its agent row
 * (`Build · stub Ollama (local)`), which sits right on the box's `╹▀` edge —
 * blank rows at either end cut and the empty box's placeholder read as
 * nothing; null when no such box is near the bottom of the screen. `mini`
 * draws none, and hands nothing back either. A wrapped line is several rows.
 */
export function openCodeBoxLines(rows: readonly string[]): string[] | null {
  for (let index = rows.length - 1; index >= Math.max(1, rows.length - 12); index -= 1) {
    if (!OPENCODE_EDGE.test(rows[index])) continue;
    const agent = rows[index - 1];
    if (!OPENCODE_BAR.test(agent) || !openCodeComposer({ text: agent })) return null;
    const lines: string[] = [];
    for (let at = index - 2; at >= 0 && OPENCODE_BAR.test(rows[at]); at -= 1) {
      lines.unshift(rows[at].replace(OPENCODE_BAR, "").trimEnd());
    }
    while (lines.length > 0 && !lines[0].trim()) lines.shift();
    while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
    return lines.length === 1 && isOpenCodePlaceholder(lines[0]) ? [] : lines;
  }
  return null;
}

/** The CLIs a stop can hand a prompt back to. */
export type TakeBackFamily = "claude" | "opencode";

/** Whether a stop on `family` can hand the prompt back ({@link takeBackStopped}). */
export function takesBackStopped(family: string | null): family is TakeBackFamily {
  return family === "claude" || family === "opencode";
}

/** The box's words as a stop is pressed, for {@link takeBackStopped}. */
export function stopBoxWords(rows: readonly string[], family: TakeBackFamily): string {
  return family === "opencode" ? words((openCodeBoxLines(rows) ?? []).join(" ")) : claudeBoxWords(rows);
}

/** Empties OpenCode's box, which holds `box`: {@link openCodeBoxReset} over
 * as many lines as it draws (a wrapped line draws more rows than it has
 * lines; a Backspace on an empty box does nothing), and a box taller than the
 * screen shows takes another round. True once its words are gone. */
async function emptyOpenCodeBox(driver: QueuePullDriver, box: readonly string[], timing: QueuePullTiming): Promise<boolean> {
  const last = words(box.join(" ")).slice(-24);
  const emptied = (now: string[] | null) => !!now && !words(now.join(" ")).includes(last);
  for (let round = 0; round < 3; round += 1) {
    const rows = openCodeBoxLines(driver.rows())?.length ?? box.length;
    if (!(await driver.key(openCodeBoxReset(rows)))) return false;
    if (emptied(await pollUntil(() => openCodeBoxLines(driver.rows()), emptied, timing))) return true;
  }
  return false;
}

/**
 * Claude 2.1.318: an Esc that lands before the turn has answered stops it
 * and puts its prompt back in the input box, unsent — with a queue behind
 * it, the queue goes and the first prompt comes back
 * (`scripts/verify-cli/claude/esc_early.py`). OpenCode 2.4.2's full TUI does
 * the same on the stop's second Esc, and drops the prompt from the session
 * (`scripts/verify-cli/opencode/takeback.py`; `mini` keeps it, as 2.4.1 did).
 * The next prompt a chat sends empties that box first, so the words would be
 * lost. Watches the box after such an Esc (`before`: its words as the Esc
 * went, `stopBoxWords`); when it fills with one of `sent` (oldest first; its
 * words, or their end when the box is taller than the screen), empties it
 * and says which came back. Null when nothing of `sent` did: anything else in
 * the box is the user's own, and stays.
 */
export async function takeBackStopped(
  driver: QueuePullDriver,
  sent: readonly string[],
  before: string,
  timing: QueuePullTiming = STOP_TIMING,
  family: TakeBackFamily = "claude",
): Promise<{ index: number; cleared: boolean } | null> {
  if (sent.length === 0) return null;
  // OpenCode hands a prompt back with the chips of its pictures behind it.
  const known = sent.map((text) => bare(family === "opencode" ? text + openCodePictureChips(text) : text));
  const boxOf = family === "opencode" ? openCodeBoxLines : inputBoxLines;
  const found = (box: string[] | null): number => {
    if (!box || box.length === 0 || QUEUED_HINT.test(box[0]) || words(box.join(" ")) === before) return -1;
    const shown = bare(box.join(""));
    if (!shown) return -1;
    for (let index = known.length - 1; index >= 0; index -= 1) {
      if (known[index] === shown || (shown.length >= 24 && known[index].endsWith(shown))) return index;
    }
    return -1;
  };
  const box = await pollUntil(() => boxOf(driver.rows()), (now) => found(now) >= 0, timing);
  const index = found(box);
  if (index < 0 || !box) return null;
  const cleared = family === "opencode" ? await emptyOpenCodeBox(driver, box, timing) : await emptyClaudeBox(driver, box, timing);
  return { index, cleared };
}
