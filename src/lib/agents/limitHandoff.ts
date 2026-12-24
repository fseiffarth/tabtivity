import { effectiveAgentOrder } from "../tabs/newTabItems";
import { stripAnsi } from "./prompt/prompt";
import { stripFormatControls } from "../textSafety";
import { resolveResetAt } from "../../../shared/usageReport";

/** Claude's limit names (`5-hour`, `weekly`, `session`, a model's own `Opus`/`Sonnet`/`Fable`
 *  window, the `monthly spend` cap, `usage credit`), read from its 2.1.333 bundle. */
const HIT_WINDOW = "(?:(?:usage credit|usage|5-hour|weekly|session|monthly spend|opus|sonnet|fable) )?";
/** OpenCode's notice titles: `Free usage limit reached`, `Workspace usage limit reached`,
 *  `ChatGPT usage limit reached`, `OpenCode Go [5-hour] usage limit reached`, the free panel's
 *  `Free limit reached` (2.4.3 bundle). */
const USAGE_LIMIT_TITLE = "(?:(?:free|workspace|chatgpt|opencode go(?: [\\w-]+)?) )?usage limit (?:reached|exceeded)";
/** Mistral Vibe 3.2.9's plan-allowance notices (`vibe-rs` strings and changelog; not seen live,
 *  they need an account with a plan): `You've used your weekly included Vibe usage · resets
 *  Mon 09:00 UTC. …`, the goal card's `Weekly Vibe limit reached`. An error row starts `✕ Error: `.
 *  An API-key account's `no credit left` names no reset and stays out. */
const VIBE_LIMIT = "(?:✕\\s*)?(?:error:\\s*)?(?:"
  + "you(?:'|’)?ve used your (?:(?:weekly|monthly) )?included vibe usage"
  + "|your plan(?:'|’)?s (?:included vibe usage is used up|vibe budget exhausted)"
  + "|(?:weekly|monthly) vibe limit reached"
  + ")";
const LIMIT_LINE = new RegExp(
  "^(?:[\\s✻●⎿!■]*)(?:"
  + `you(?:'|’)?ve hit your ${HIT_WINDOW}limit`
  + `|you have hit your ${HIT_WINDOW}limit`
  + "|you(?:'|’)?re out of (?:extra )?usage"
  + `|${USAGE_LIMIT_TITLE}`
  + "|free limit reached"
  // Antigravity (agy 1.5.22) and Gemini's own transcript error.
  + "|you have exhausted your (?:capacity|quota)"
  // Antigravity 1.5.25's rolling-window limit, no longer retried (binary strings).
  + "|5-hour (?:third-party )?usage limit reached"
  + "|rate limit (?:reached|exceeded)|quota exceeded|limit reached"
  + `|${VIBE_LIMIT}`
  + ")(?:\\b|[.!])",
  "iu",
);

/** The longest screen line the hand-off dialog quotes. */
export const LIMIT_LINE_MAX = 160;

/** A screen line as the dialog may quote it: ANSI, control and bidi/zero-width
 * characters gone (the screen is the agent's own output, so a line can be made
 * to read as something it is not), trimmed and cut. */
export function quotableLine(line: string): string {
  const plain = stripFormatControls(stripAnsi(line)).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
  return Array.from(plain).slice(0, LIMIT_LINE_MAX).join("");
}

/** The first screen line that is an explicit exhaustion notice, ready to quote;
 * `null` when none is. Never low-quota warnings or context limits. */
export function cliLimitNoticeLine(screen: string): string | null {
  const line = stripAnsi(screen).split("\n").find((candidate) => LIMIT_LINE.test(candidate));
  return line === undefined ? null : quotableLine(line);
}

/** Only explicit exhaustion notices, never low-quota warnings or context limits. */
export function hasCliLimitNotice(screen: string): boolean {
  return cliLimitNoticeLine(screen) !== null;
}

/** How far above the screen's last line a notice may sit and still be the
 *  current one: a TUI keeps its composer, hints and status line under the
 *  transcript, and anything further up has been answered by later output. */
const NOTICE_TAIL_LINES = 10;

/** `try again at 3:45 PM`, `resets 6pm (Europe/Berlin)`, `available again on Nov 20th, 2026 3:45 PM`. */
const RESET_AT = /\b(?:try again|retry|resets?|available again|again)\s+(?:at|on)?\s*([^.!;]*)/iu;
/** `try again in 2 hours 5 minutes`, `retry in 1h 30m`, `retry in 45s`. */
const RESET_IN = /\b(?:try again|retry|resets?|available again|again)\s+(?:in|after)\s+((?:\d+(?:\.\d+)?\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b[\s,]*(?:and\s+)?)+)/iu;
const DURATION_PART = /(\d+(?:\.\d+)?)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/giu;

function unitMs(unit: string): number {
  const u = unit.toLowerCase();
  if (u.startsWith("d")) return 86_400_000;
  if (u.startsWith("h")) return 3_600_000;
  if (u.startsWith("m")) return 60_000;
  return 1_000;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export interface LimitNoticeReset {
  /** The notice as the dialog would quote it. */
  line: string;
  /** The CLI's own words for when it frees up, when the notice named a time. */
  resets?: string;
  /** That time, placed; absent when the notice names none this reader can place. */
  at?: Date;
}

/**
 * An exhaustion notice at the bottom of an agent's screen and the moment it
 * says the limit lifts — what auto-continue arms off for a CLI with no usage
 * panel. Only a notice in the last few lines counts: one further up is history
 * the session has already moved past. A time is read only from the notice and
 * the two lines it may wrap onto, through the same `resolveResetAt` the usage
 * panels go through; a duration is added to `now`. Anything else leaves `at`
 * unset rather than guessed.
 */
export function limitNoticeReset(screen: string, now: Date): LimitNoticeReset | null {
  const lines = stripAnsi(screen).split("\n");
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
  const tail: string[] = [];
  for (let i = lines.length - 1; i >= 0 && tail.length < NOTICE_TAIL_LINES; i--) {
    if (lines[i].trim() !== "") tail.unshift(lines[i]);
  }
  let index = -1;
  for (let i = tail.length - 1; i >= 0; i--) {
    if (LIMIT_LINE.test(tail[i])) { index = i; break; }
  }
  if (index < 0) return null;
  const line = quotableLine(tail[index]);
  // The notice's own line first: what follows it is the composer, and a phrase
  // that runs on into that would lose its trailing `(Europe/Berlin)` zone and
  // show box-drawing characters as the CLI's words. Only a notice that wraps its
  // time onto the next lines (Codex does) is read across them.
  const read = (text: string): LimitNoticeReset | null => {
    const within = RESET_IN.exec(text);
    if (within) {
      let ms = 0;
      for (const part of within[1].matchAll(DURATION_PART)) ms += Number(part[1]) * unitMs(part[2]);
      if (ms > 0) return { line, resets: within[0].trim(), at: new Date(now.getTime() + ms) };
    }
    const at = RESET_AT.exec(text);
    if (at) {
      const phrase = at[1].trim();
      const placed = phrase ? resolveResetAt(phrase, now) : null;
      if (placed && placed.getTime() > now.getTime()) return { line, resets: phrase, at: placed };
    }
    return null;
  };
  // Codex writes ordinals (`Nov 20th, 2026`), which the panel reader does not. Vibe writes
  // `3 Jan 09:00 UTC` or `Mon 09:00 UTC`: the panel reader wants the month first and the zone
  // in parentheses, and a month behind this one is next year's.
  const plain = (text: string) => text
    .replace(/\b(\d{1,2})(?:st|nd|rd|th)\b/giu, "$1")
    .replace(/\b(\d{1,2}) (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec) (?=\d{1,2}:\d{2} UTC\b)/giu, (_, day: string, month: string) => {
      const year = now.getUTCFullYear() + (MONTHS.indexOf(month.toLowerCase()) < now.getUTCMonth() ? 1 : 0);
      return `${month} ${day}, ${year} `;
    })
    .replace(/\b(\d{1,2}:\d{2}) UTC\b/gu, "$1 (UTC)");
  const wrapped = tail.slice(index, index + 3).map(quotableLine).join(" ");
  return read(plain(line)) ?? read(plain(wrapped)) ?? { line };
}

export interface HandoffCli { bin: string; label: string; installed: boolean }

/** Walk forward only: exhausting the list must never cycle back to a limited CLI. */
export function nextLimitCli(current: string, rows: readonly HandoffCli[], order: readonly string[] | undefined, defaultBin: string): HandoffCli | undefined {
  const keys = effectiveAgentOrder(rows.map((row) => row.bin), order, defaultBin);
  const index = keys.indexOf(current);
  if (index < 0) return undefined;
  return keys.slice(index + 1).map((bin) => rows.find((row) => row.bin === bin)).find((row) => row?.installed);
}
