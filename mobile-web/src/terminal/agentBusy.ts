/** Whether the agent is in the middle of a turn, read off its live screen.
 *
 * Nearly every agent TUI prints how to stop it while — and only while — it
 * works: Claude Code's spinner row `✻ Thinking… (9s · esc to interrupt)`, Codex's
 * `• Working (0s • esc to interrupt)`, Gemini CLI's and Qwen Code's
 * `(esc to cancel, 3s)`, and OpenCode's status row, which carries
 * `esc interrupt` in a column of its own. Claude Code 2.1.278 dropped the
 * hint from its spinner (`✶ Cascading… (36s · ↓ 2.1k tokens)`), so that row is
 * read by its own shape (`CLAUDE_SPINNER`). The desktop's hook-driven turn state
 * would say the same, but reading it means a status call that can spawn the
 * CLI; the screen is already streaming to the phone. */

import { cursorStopHint, cursorWork } from "./cursorAgent";

/** The key that stops `family`'s running turn (`agentFamily`): Esc for every
 * CLI but Copilot and Cursor. Copilot 1.0.112 ignores a lone Esc mid-turn and
 * stops on Ctrl+C (its footer's `ctrl+c interrupt`) or Esc Esc; on an idle box
 * Esc Esc opens its rewind picker, while Ctrl+C only clears the draft (probed
 * offline 2026-11-17), so a Stop that lands as the turn ends is harmless with
 * Ctrl+C. Cursor 2026.11.22 stops on Ctrl+C (its box says `ctrl+c to stop`),
 * ignores Esc, and on an idle box answers one Ctrl+C with `Press Ctrl+C again
 * to exit` — a Stop that lands late is harmless there too, a second one is
 * not. */
export function stopKey(family: string): string {
  return family === "copilot" || family === "cursor" ? "\u0003" : "\u001b";
}

/** Antigravity 1.5.19+ answers an Esc on an idle, empty box with `press esc
 * again to rewind` (`… to browse or rewind` full screen) under the box. A second
 * Esc opens its rewind picker, which swallows the next message's paste and takes
 * its Enter for `(current)` (probed 1.5.20, 2026-11-30,
 * `scripts/verify-cli/antigravity/rewind.py`). */
const REWIND_ARMED = /^\s*press esc again to (?:browse or )?rewind\s*$/iu;

/** Whether the stop key would open `family`'s rewind picker instead of stopping
 * anything: no turn runs and an earlier Esc armed it. `rows` is the screen. */
export function stopWouldRewind(family: string, rows: readonly string[]): boolean {
  return family === "antigravity" && rows.filter((row) => row.trim()).slice(-4).some((row) => REWIND_ARMED.test(row));
}

/** Rows read from the bottom. The hint sits above the input box, with at most
 * Claude Code's to-do list, the box itself and the footer rows below it. */
const BUSY_WINDOW = 24;

/** The hint as the TUIs print it: inside the spinner's parentheses after a
 * separator (`(9s · esc to interrupt)`, `(0s • esc to interrupt)`), opening
 * them (`(esc to interrupt)`, Gemini's `(esc to cancel, 3s)`), or as a
 * status row's column (`⬝⬝■■  esc interrupt`) with no sentence stop after it —
 * the row's end in `opencode --mini`, the full TUI's context and key hint
 * further over (`⬝⬝■■ esc interrupt    12.3K (5%)  ctrl+p commands`), and
 * `esc again to interrupt` after one press. The column form follows the row's
 * start, a spinner's glyphs (`⬝⬝■■`, `🯦`) or a `·`/`|` column separator, never a
 * word: an answer that quotes OpenCode's row (`the line reads esc interrupt ·
 * ctrl+x q 1 pending`) is prose, and read as work it held a finished Claude
 * turn at "working". A bare "esc to cancel" is a
 * dialog's footer — a question, not work — so the cancel form needs its
 * elapsed time. Copilot CLI's footer row while it works is a cycling glyph,
 * the verb and its own key hint (`◎ Working  esc esc edit prompt`, 1.0.102 to
 * 1.0.105; `○ Working · 49 B ctrl+c interrupt` from 1.0.106); idle, the same
 * row reads `← open sidebar · Interactive · …`. While only background shells
 * run it reads `● Waiting for background shells · 65 B`, with the hint up to
 * 1.0.122 and without it from 1.0.123 (Ctrl+C stops nothing there on either):
 * not a busy row now, so the pane reads idle and gets no Stop.
 * OpenCode 2's `mini` joins its status row's groups with ` · ` behind a
 * spinner glyph (`🯦 esc interrupt · Build · …`), and says `esc stop` where the
 * pane is narrow. */
const BUSY_HINT =
  /\((?:[^()]*[·•,]\s*)?esc to interrupt\b[^()]*\)|\(esc to cancel, \d+s\)|(?:^\s*|(?:^|\s)[^\p{L}\p{N}\s]+\s+)esc (?:again to |to )?interrupt(?:\s*$|\s{2,}|\s·\s)|^\s*[^\p{L}\p{N}\s]\s+esc (?:again: )?stop(?:\s·\s|\s*$)|^\s*[○◌●◉◎]\s+\S.*?\s+(?:esc esc edit prompt|ctrl\+c interrupt)\b/iu;

/** Claude Code's spinner row without the hint: a spinner glyph, the verb with
 * its ellipsis, then the elapsed time in the parentheses — opening them, or
 * after what it is waiting on (`✢ Orchestrating… (running PostToolUse hook ·
 * 7s · ↓ 307 tokens)`, 2.1.310). The finished row (`✻ Worked for 7m 59s ·
 * done 18:36`) has neither, and prose that ends a bullet in an ellipsis has
 * no timer after it. */
const CLAUDE_SPINNER = /^\s*[·✢✳✶✻✽*]\s+\S[^()]*…\s*\((?:[^()·]*·\s*)?\d+(?:\.\d+)?[hms]\b/u;

/** What the busy row says about the turn besides the fact that it runs: how
 * long it has been going, and how many tokens it has spent. Both are read
 * off the screen — nothing here counts, so a stale screen says a stale time
 * rather than a made-up one, and a TUI that prints neither shows neither. */
export type WorkFacts = { elapsed?: string; tokens?: string; effort?: string };

/** The parenthesised part of the busy row, where every family that prints
 * numbers prints them: `(36s · ↓ 2.1k tokens)`, `(9s · esc to interrupt)`,
 * `(esc to cancel, 3s)`. The last group on the row, because a verb can carry
 * its own aside before it. OpenCode's status row has no parentheses — and its
 * `223.0K` is the context it holds, not what this turn spent, so it stays
 * unread. */
const BUSY_FACTS = /\(([^()]*)\)(?=[^()]*$)/u;

/** The elapsed time as the TUIs write it: `0s`, `36s`, `1m 4s`, `2h 3m`. */
const ELAPSED = /\b(\d+(?:\.\d+)?h(?:\s+\d+(?:\.\d+)?m)?|\d+(?:\.\d+)?m(?:\s+\d+(?:\.\d+)?s)?|\d+(?:\.\d+)?s)\b/u;

/** The token count with its `k`/`M` suffix, without the direction arrow —
 * `↓ 2.1k tokens`, `↑ 310 tokens`. The word is what makes it a count: a bare
 * number in that row is the timer. */
const TOKENS = /(\d+(?:\.\d+)?\s*[kKmM]?)\s*tokens\b/u;

/** The reasoning effort Claude Code names on its spinner while it thinks —
 * `thinking with high effort` — the one place it prints the level. */
const EFFORT = /\bwith\s+([a-z][a-z-]*)\s+effort\b/iu;

/** Whether one row is a busy row — the spinner or the interrupt hint. A
 * dialog opened mid-turn is drawn right under Claude Code's spinner, so the
 * select-prompt reader (`selectPrompt`) needs to know it is not the dialog's
 * heading. */
export function busyRow(text: string): boolean {
  return genericBusyRow(text) || cursorStopHint(text);
}

/** Claude Code's row for a finished turn (`✻ Sautéed for 2m 34s · done
 * 15:18`). Not a busy row, but the session's too: a dialog Claude Code opens
 * when a turn ends (2.1.33x's "Teach auto mode about your environment?") is
 * drawn right under it, and read as the dialog's text it headed the card. */
const CLAUDE_TURN_DONE = /^\s*[·✢✳✶✻✽*]\s+\S.*\sfor\s+\d.*\s·\s+done\b/u;

/** Whether one row is the session's rather than a dialog's: a busy row
 * (`busyRow`) or Claude Code's finished-turn row. */
export function sessionRow(text: string): boolean {
  return busyRow(text) || CLAUDE_TURN_DONE.test(text);
}

/** The rows `agentWork` counts by themselves, anywhere near the bottom. Not
 * Cursor's stop hint: an answer that quotes `→ … ctrl+c to stop` would keep
 * every pane busy; Cursor's own busy turn is read with its box (`cursorWork`). */
function genericBusyRow(text: string): boolean {
  return BUSY_HINT.test(text) || CLAUDE_SPINNER.test(text);
}

/** The busy row's facts, or `null` when no row says the agent is working.
 * The lowest busy row says it works; the facts come from the lowest one that
 * prints any. Claude Code 2.1.326+ in auto mode ends its footer, below the
 * box, with `· esc to interrupt ·`; that row has no numbers, and the spinner
 * above it has them. */
export function agentWork(lines: readonly { text: string }[]): WorkFacts | null {
  // Cursor's hint goes while a draft is typed; its busy row, with the count,
  // is read with the box (`cursorWork`).
  const cursor = cursorWork(lines);
  if (cursor) return cursor;
  let first: WorkFacts | null = null;
  for (let index = lines.length - 1; index >= 0 && index >= lines.length - BUSY_WINDOW; index -= 1) {
    const text = lines[index].text;
    if (!genericBusyRow(text)) continue;
    const inside = BUSY_FACTS.exec(text)?.[1] ?? "";
    const elapsed = ELAPSED.exec(inside)?.[1];
    const tokens = TOKENS.exec(inside)?.[1].replace(/\s+/u, "");
    const effort = EFFORT.exec(text)?.[1].toLowerCase();
    const facts = effort ? { elapsed, tokens, effort } : { elapsed, tokens };
    if (elapsed || tokens || effort) return facts;
    first ??= facts;
  }
  return first;
}

export function agentWorking(lines: readonly { text: string }[]): boolean {
  return agentWork(lines) !== null;
}
