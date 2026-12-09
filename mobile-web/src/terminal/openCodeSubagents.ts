/**
 * Stopping one of OpenCode's subagents from the Chat. OpenCode 2.5 runs a
 * subagent in the background: the session's turn ends at once (its footer
 * reads `↓ N subagents`), and the session's Esc stops only its own turn, never
 * a subagent. The full TUI's panel does (probed 2.5.0, 2026-12-09,
 * `scripts/verify-cli/opencode/subagent_stop.py`):
 *
 *   ctrl+x ↓ opens the `Subagents  Shell  Terminals` panel, on Terminals
 *     every time; ← walks to Subagents, whose hint row reads
 *     `interrupt ctrl+d  show inactive ctrl+a  tabs ←/→`;
 *   it lists `<Agent>: <description>   Running`, newest first, the top row
 *     selected each time it opens (the selection is drawn in colour only);
 *   ↓ moves the selection, ctrl+d interrupts the selected subagent — its row
 *     goes, the next one takes the selection, its session stores
 *     `idle_outcome` `interrupted` and the session gets a turn saying it was
 *     cancelled; Esc closes the panel.
 *
 * `mini` has no such key: its ↓ picker (`Select subagent`) ignores ctrl+d.
 * So nothing is pressed unless the full TUI's footer is on screen, the panel
 * is always opened afresh (an open one's selection is not known), and ctrl+d
 * goes in only while the Subagents tab lists the one row asked for, unchanged
 * since its place was counted.
 */

import { openCodeFullFooter } from "./openCodeMini";
import { pollUntil, type QueuePullDriver, type QueuePullTiming } from "./queuePull";

const CTRL_X = "\u0018";
const CTRL_D = "\u0004";
const ESCAPE = "\u001b";
const DOWN = "\u001b[B";
const LEFT = "\u001b[D";
/** The panel's tabs: at most this many ← reach Subagents. */
const PANEL_TABS = 3;
const PANEL_HEAD = /^\s*┃?\s*Subagents\s{2,}Shell\s{2,}Terminals\s{2,}esc\s*$/u;
const PANEL_HINT = /\btabs ←\/→\s*$/u;
const SUBAGENTS_HINT = /\bshow inactive ctrl\+a\b/u;
/** A listed subagent: its label, two or more spaces, its state. `No active
 * subagents` has no second column. */
const PANEL_ROW = /^(\S.*?)\s{2,}(\S.*?)$/u;
/** A state ctrl+d has nothing to stop in (listed with `show inactive` on). */
const ENDED = /^(?:completed|complete|done|finished|cancell?ed|interrupted|failed|error)\b/iu;
const TIMING: QueuePullTiming = { waitMs: 1500, pollMs: 60 };
/** After an Esc, before another key: the gap `queuePull` keeps between
 * OpenCode's two Escs, longer than tmux's `escape-time`. */
const ESC_GAP_MS = 600;
/** Each ← is given this long to show Subagents before the next goes in. */
const TAB_TIMING: QueuePullTiming = { waitMs: 500, pollMs: 50 };
/** ctrl+d is given this long to take the row away. */
const STOP_TIMING: QueuePullTiming = { waitMs: 4000, pollMs: 100 };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface OpenCodeSubagentRow {
  label: string;
  state: string;
}

export interface OpenCodeSubagentPanel {
  /** Which of its tabs is shown: only Subagents lists anything here. */
  tab: "subagents" | "other";
  rows: OpenCodeSubagentRow[];
}

/** The full TUI's subagent panel as drawn, or null while it is not up. */
export function openCodeSubagentPanel(rows: readonly string[]): OpenCodeSubagentPanel | null {
  const head = rows.findIndex((row) => PANEL_HEAD.test(row));
  if (head < 0) return null;
  const end = rows.findIndex((row, index) => index > head && PANEL_HINT.test(row));
  if (end < 0) return null;
  if (!SUBAGENTS_HINT.test(rows[end])) return { tab: "other", rows: [] };
  const listed: OpenCodeSubagentRow[] = [];
  for (const row of rows.slice(head + 1, end)) {
    const match = PANEL_ROW.exec(row.replace(/^\s*┃?/u, "").trim());
    if (match) listed.push({ label: match[1], state: match[2] });
  }
  return { tab: "subagents", rows: listed };
}

/** The subagent a stop is for, as its `agent` entry names it. */
export interface OpenCodeSubagentTarget {
  /** The agent it runs as (`general`), drawn title-cased before the colon. */
  role?: string;
  /** Its task, the panel's description. */
  task: string;
  /** The entry's task was cut short. */
  cut?: boolean;
}

function folded(text: string): string {
  return text.replace(/\s+/gu, " ").trim().toLowerCase();
}

/** Whether a drawn label names `target`: `<Agent>: <description>`, the
 * description cut with an ellipsis where the panel is too narrow, or running
 * on past an entry's own cut task. */
function labelMatches(label: string, target: OpenCodeSubagentTarget): boolean {
  const drawn = folded(label);
  const task = folded(target.task);
  const colon = drawn.indexOf(": ");
  if (colon < 0 || !task) return false;
  if (target.role && drawn.slice(0, colon) !== folded(target.role)) return false;
  const description = drawn.slice(colon + 2);
  if (description === task) return true;
  const ellipsis = /\s*(?:…|\.\.\.)$/u;
  if (ellipsis.test(description)) {
    const shown = description.replace(ellipsis, "");
    if (shown && task.startsWith(shown)) return true;
  }
  return !!target.cut && description.startsWith(task);
}

/** Where `target` is listed, or null when it is not, or not alone. */
export function openCodeSubagentIndex(rows: readonly OpenCodeSubagentRow[], target: OpenCodeSubagentTarget): number | null {
  const hits = rows.flatMap((row, index) => (labelMatches(row.label, target) ? [index] : []));
  return hits.length === 1 ? hits[0] : null;
}

function sameRows(a: readonly OpenCodeSubagentRow[], b: readonly OpenCodeSubagentRow[]): boolean {
  return a.length === b.length && a.every((row, index) => row.label === b[index].label && row.state === b[index].state);
}

/** What a stop came to: `stopped` once its row went or ended; `no_panel`
 * where the panel could not be opened (`mini`, a dialog, another view);
 * `not_listed` where the subagent is not one running row of it; `not_stopped`
 * where a key did not go or the row stayed. */
export type OpenCodeSubagentStop = "stopped" | "no_panel" | "not_listed" | "not_stopped";

/** Interrupts one of the session's subagents through the full TUI's panel. */
export async function stopOpenCodeSubagent(
  driver: QueuePullDriver,
  target: OpenCodeSubagentTarget,
  timing: QueuePullTiming = TIMING,
): Promise<OpenCodeSubagentStop> {
  const panel = () => openCodeSubagentPanel(driver.rows());
  /** Esc, then a pause: a key typed right behind it through tmux would be
   * joined to it as an Alt chord. */
  const escape = async () => {
    const sent = await driver.key(ESCAPE);
    await sleep(ESC_GAP_MS);
    return sent;
  };
  const close = async (result: OpenCodeSubagentStop): Promise<OpenCodeSubagentStop> => {
    if (panel()) await escape();
    return result;
  };
  if (panel()) {
    if (!(await escape())) return "no_panel";
    if (await pollUntil(panel, (now) => !now, timing)) return "no_panel";
  }
  if (!driver.rows().some((row) => openCodeFullFooter(row))) return "no_panel";
  if (!(await driver.key(CTRL_X)) || !(await driver.key(DOWN))) return "no_panel";
  let shown = await pollUntil(panel, (now) => !!now, timing);
  for (let step = 0; step < PANEL_TABS && shown && shown.tab !== "subagents"; step += 1) {
    if (!(await driver.key(LEFT))) break;
    shown = await pollUntil(panel, (now) => now?.tab === "subagents", TAB_TIMING);
  }
  if (!shown) return "no_panel";
  if (shown.tab !== "subagents") return close("no_panel");
  const listed = shown.rows;
  const index = openCodeSubagentIndex(listed, target);
  if (index === null || ENDED.test(listed[index].state)) return close("not_listed");
  for (let step = 0; step < index; step += 1) {
    if (!(await driver.key(DOWN))) return close("not_stopped");
  }
  // A subagent spawned or ended meanwhile moves the rows under the count.
  const now = panel();
  if (!now || now.tab !== "subagents" || !sameRows(now.rows, listed)) return close("not_stopped");
  if (!(await driver.key(CTRL_D))) return close("not_stopped");
  // Gone, or ended where inactive ones are listed; a panel that closed
  // instead says nothing about it.
  const ended = (seen: OpenCodeSubagentPanel | null) => {
    if (seen?.tab !== "subagents") return false;
    const at = openCodeSubagentIndex(seen.rows, target);
    return at === null || ENDED.test(seen.rows[at].state);
  };
  const after = await pollUntil(panel, (seen) => seen?.tab !== "subagents" || ended(seen), STOP_TIMING);
  return close(ended(after) ? "stopped" : "not_stopped");
}

/** Interrupts each of `targets` in turn, the panel opened afresh for each. */
export async function stopOpenCodeSubagents(
  driver: QueuePullDriver,
  targets: readonly OpenCodeSubagentTarget[],
  timing: QueuePullTiming = TIMING,
): Promise<OpenCodeSubagentStop[]> {
  const results: OpenCodeSubagentStop[] = [];
  for (const target of targets) {
    const result = await stopOpenCodeSubagent(driver, target, timing);
    results.push(result);
    if (result === "no_panel") break;
  }
  return results;
}
