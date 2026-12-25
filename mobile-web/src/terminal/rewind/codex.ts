/**
 * Codex's way back to an earlier prompt: its transcript browser. Probed on
 * 0.179.0 against a stub, 120, 60 and 42 columns (0.177.4, 0.178.0 and 0.180.0
 * draw and record the same; `scripts/verify-cli/codex/rewind.py` drives this walk) —
 *
 *   Esc on an empty, idle box: `esc again to edit previous message`. Esc again
 *     browses the transcript (`Browsing …` in the footer) with the newest
 *     prompt selected; ← goes to the prompt before it and stops at the first.
 *     Prompts steered into a turn count; `/` commands and `!` lines do not.
 *   The selection is drawn in reverse video only, which a screen's text does
 *     not carry. But Ctrl+T (details on or off) scrolls the selected prompt to
 *     the top of the pane, under one blank row, and from there each ← brings
 *     the next one there: what stands there is what Enter takes.
 *   Enter goes back at once: `Conversation reverted to this point. File
 *     changes are unchanged.`, the prompt in the box, Ctrl+U taking a line.
 *     A steered prompt, or a thread begun before paginated history, is
 *     refused (`Failed to edit the selected prompt`), also with the prompt put
 *     in the box and the conversation left whole.
 *
 * ← on an idle box opens the Command Center, and an Esc in a turn stops it:
 * no key goes without its screen. `--no-alt-screen` draws another browser,
 * which never scrolls the selection up: not offered there.
 *
 * The thread id stays; what follows goes into a rollout of its own that names
 * how much of the one before it still holds (`services/agent/codex_segments.rs`).
 */

import { agentWorking } from "../agentBusy";
import { codexRow, codexSteering, pollUntil, queuedHintShown, type QueuePullDriver, type QueuePullTiming } from "../queuePull";
import { CODEX_BOX_RULE } from "../statusLine";
import type { RewindResult, RewindTarget, RewindWalk } from "./types";

const ESCAPE = "\u001b";
const LEFT = "\u001b[D";
const ENTER = "\r";
const DETAILS = "\u0014";
const CLEAR_LINE = "\u0015";

const HINT = /^\s*esc again to edit previous message\b/u;
const BROWSING = /^\s*Browsing(?: transcript)? · /u;
/** The browser of `--no-alt-screen`: a page of its own, no input box. */
const OVERLAY = /^\s*\/ T R A N S C R I P T \//u;
const EMPTY_BOX = /^(?:Ask Codex to do anything|Ask a follow-up question)?$/u;
/** The timer keeps its `esc` where a narrow pane cuts the words after it. */
const WORKING = /\(\d[\dhms ]*• esc\b/u;
/** A thread still being read back in, its prompts not there yet. */
const STARTING = /^\s*(?:(?:Resuming|Forking) session…|Waiting for startup\b)/u;
const REVERTED = "Conversationrevertedtothispoint.";
const REFUSED = "Failedtoedittheselectedprompt:";
const STEER = `${REFUSED}theselectedpromptisasteer`;
/** Rows under the box: a footer wrapped on a narrow pane, and a hint. */
const MAX_FOOTER = 8;

const TIMING: QueuePullTiming = { waitMs: 1500, pollMs: 60 };
/** Codex reads a long thread back in before it says it went back. */
const REVERT_WAIT_MS = 15_000;
/** Rounds of Ctrl+U over what the box shows of a long prompt. */
const MAX_CLEARS = 60;
/** So much of a prompt taller than the pane is enough to know it by. */
const ENOUGH = 24;

/** Compared without whitespace: the screen wraps and trims as it likes. */
function bare(text: string): string {
  return text.replace(/\s+/gu, "");
}

interface Screen {
  /** The transcript's rows, over the input box. */
  body: string[];
  /** The box's text. */
  box: string;
  footer: string[];
}

/** Codex's screen cut at its input box, between its two rules; null while
 * something else (a dialog, the Command Center) stands there. */
export function codexScreen(rows: readonly string[]): Screen | null {
  const plain = rows.map(codexRow);
  let end = plain.length - 1;
  while (end >= 0 && !CODEX_BOX_RULE.test(plain[end])) end -= 1;
  if (end < 2 || plain.slice(end + 1).filter((row) => row.trim()).length > MAX_FOOTER) return null;
  let top = end - 1;
  while (top >= 0 && !CODEX_BOX_RULE.test(plain[top])) top -= 1;
  if (top < 0 || !/^›(?:\s|$)/u.test(plain[top + 1])) return null;
  const box = plain.slice(top + 1, end).map((row) => row.replace(/^(?:› ?| {2})/u, "").trimEnd());
  return { body: plain.slice(0, top), box: box.join("\n"), footer: plain.slice(end + 1) };
}

const browsing = (screen: Screen | null) => !!screen && screen.footer.some((row) => BROWSING.test(row));
const atEmptyBox = (screen: Screen | null) => !!screen && !browsing(screen) && EMPTY_BOX.test(screen.box);

/** Nothing runs, waits or is typed. */
function idle(rows: readonly string[]): boolean {
  return atEmptyBox(codexScreen(rows)) && !agentWorking(rows.map((text) => ({ text }))) && !rows.map(codexRow).some((row) => WORKING.test(row) || STARTING.test(row))
    && !queuedHintShown(rows, "codex") && !codexSteering(rows);
}

/** The rows from the selected prompt down, once it stands at the top of the
 * pane, or null. A prompt scrolled half out sticks to the very first row
 * instead, with none blank over it. */
export function codexSelected(rows: readonly string[]): string[] | null {
  const screen = codexScreen(rows);
  if (!screen || !browsing(screen) || screen.body[0]?.trim() || !/^› /u.test(screen.body[1] ?? "")) return null;
  return screen.body.slice(1);
}

/** `selected` begins with the prompt `text`, whole, or as far as the pane
 * shows it. A prompt may hold blank rows, so each is only possibly its end. */
export function codexSelects(selected: readonly string[], text: string, cut = false): boolean {
  const want = bare(cut ? text.replace(/…\s*$/u, "") : text);
  if (!want) return false;
  let shown = bare(selected[0].slice(2));
  for (const row of selected.slice(1)) {
    if (!row.trim()) {
      if (shown === want || (cut && shown.startsWith(want))) return true;
      continue;
    }
    if (!row.startsWith("  ")) return false;
    shown += bare(row);
  }
  return shown === want || (shown.length >= ENOUGH && want.startsWith(shown)) || (cut && shown.startsWith(want));
}

/** How the transcript says the Enter went, by its last rows. */
function verdict(rows: readonly string[]): "reverted" | "steer" | "refused" | null {
  const screen = codexScreen(rows);
  if (!screen || browsing(screen) || EMPTY_BOX.test(screen.box)) return null;
  const drawn = screen.body.filter((row) => row.trim());
  let start = drawn.length - 1;
  // The notice wraps, and a row on background terminals may stand under it.
  while (start >= 0 && !/^[•■›]/u.test(drawn[start])) start -= 1;
  const last = bare(drawn.slice(Math.max(0, start)).join(""));
  if (last.includes(REVERTED)) return "reverted";
  if (last.includes(STEER)) return "steer";
  return last.includes(REFUSED) ? "refused" : null;
}

/** A read of the screen that two polls in a row agree on, so no half-drawn
 * one is taken for the next. */
async function settled<T>(driver: QueuePullDriver, read: (rows: readonly string[]) => T | null, timing: QueuePullTiming): Promise<T | null> {
  let before = "";
  return pollUntil<T | null>(() => {
    const rows = driver.rows();
    const value = read(rows);
    const drawn = rows.join("\n");
    const steady = drawn === before;
    before = drawn;
    return steady ? value : null;
  }, (value) => value !== null, timing);
}

/** Out of the browser, back to the empty box. */
async function backOut(driver: QueuePullDriver, reason: "not_found" | "not_offered", details: boolean, timing: QueuePullTiming): Promise<RewindResult> {
  const lost: RewindResult = { ok: false, reason: "stuck" };
  const rows = driver.rows();
  const inside = browsing(codexScreen(rows));
  if (inside || rows.some((row) => OVERLAY.test(row))) {
    if (details && inside && !(await driver.key(DETAILS))) return lost;
    if (!(await driver.key(ESCAPE))) return lost;
  }
  const back = await settled(driver, (now) => (atEmptyBox(codexScreen(now)) ? true : null), timing);
  return back ? { ok: false, reason } : lost;
}

/** Empties the box of the prompt Codex put in it. */
async function emptyBox(driver: QueuePullDriver, timing: QueuePullTiming): Promise<boolean> {
  for (let round = 0; round < MAX_CLEARS; round += 1) {
    const box = codexScreen(driver.rows())?.box;
    if (box === undefined) return false;
    if (EMPTY_BOX.test(box)) return true;
    // One takes a line, one the break before it; on an empty box it does nothing.
    for (let press = 0; press < 2 * box.split("\n").length; press += 1) {
      if (!(await driver.key(CLEAR_LINE))) return false;
    }
    const now = await pollUntil(() => codexScreen(driver.rows())?.box, (text) => text !== undefined && text !== box, timing);
    if (now === undefined || now === box) return false;
  }
  return false;
}

export const codexRewind: RewindWalk = async (driver, target: RewindTarget, timing = TIMING) => {
  if (!idle(driver.rows())) return { ok: false, reason: "busy" };
  if (!(await driver.key(ESCAPE))) return { ok: false, reason: "not_offered" };
  const hinted = await pollUntil(() => driver.rows().some((row) => HINT.test(row)), Boolean, timing);
  if (!hinted) return backOut(driver, "not_offered", false, timing);
  if (!(await driver.key(ESCAPE))) return { ok: false, reason: "not_offered" };
  const opened = await settled(driver, (rows) => (browsing(codexScreen(rows)) || rows.some((row) => OVERLAY.test(row)) ? rows : null), timing);
  if (!opened || !browsing(codexScreen(opened))) return backOut(driver, "not_offered", false, timing);

  // The selected prompt to the top. It may stand there already, or another
  // prompt may: only a changed screen, or none for the whole wait, tells.
  if (!(await driver.key(DETAILS))) return backOut(driver, "not_offered", false, timing);
  const before = opened.join("\n");
  let selected = await settled(driver, (rows) => (rows.join("\n") === before ? null : codexSelected(rows)), timing)
    ?? codexSelected(driver.rows());
  if (!selected) return backOut(driver, "not_offered", true, timing);

  const prompts = [target, ...target.later.map((text) => ({ text, cut: text.endsWith("…") }))];
  let strange = false;
  for (let at = prompts.length - 1; at > 0; at -= 1) {
    strange ||= !codexSelects(selected, prompts[at].text, prompts[at].cut);
    if (!(await driver.key(LEFT))) return backOut(driver, "not_found", true, timing);
    const left = selected.join("\n");
    selected = await settled(driver, (rows) => {
      const now = codexSelected(rows);
      return now && now.join("\n") !== left ? now : null;
    }, timing);
    // At the first prompt already, or Codex did not take the key.
    if (!selected) return backOut(driver, "not_found", true, timing);
  }
  // With a later prompt drawn in other words, the count alone cannot tell the
  // target from another that says the same.
  const twin = target.later.some((text) => bare(text) === bare(target.text));
  if (!codexSelects(selected, target.text, target.cut) || (strange && twin)) return backOut(driver, "not_found", true, timing);

  if (!(await driver.key(DETAILS))) return backOut(driver, "not_found", true, timing);
  const landed = await settled(driver, codexSelected, timing);
  if (!landed || !codexSelects(landed, target.text, target.cut)) return backOut(driver, "not_found", false, timing);
  if (!(await driver.key(ENTER))) return backOut(driver, "not_found", false, timing);
  const said = await settled(driver, verdict, { ...timing, waitMs: Math.max(timing.waitMs, REVERT_WAIT_MS) });
  if (!said || !(await emptyBox(driver, timing))) return { ok: false, reason: "stuck" };
  if (said === "reverted") return { ok: true };
  return { ok: false, reason: said === "steer" ? "not_found" : "not_offered" };
};
