/**
 * Antigravity's first-run `Terms of Service & Data Use` step, read off 1.6.6
 * and 1.6.7 (`scripts/verify-cli/antigravity`, 120x40 and 44x30):
 *
 *   Terms of Service & Data Use
 *
 *   AI coding agents are known to have certain security risks, …
 *
 *   ------------------------------------------------------------
 *
 *     > [ ] Yes, I agree to help improve Antigravity CLI by allowing
 *         Google to collect and use my Interactions data, …
 *
 *         Links:
 *         - Terms of Service: https://antigravity.google/terms
 *     (1–23 of 25 lines)            ← only where the pane is too short
 *
 *       [Previous]      [Done]      ← the highlighted one `>  Done `
 *
 *     ↑/↓ navigate · enter toggle
 *
 * The box is a consent to data collection, so it is a row of its own that shows
 * whether it is ticked, and `Done` goes on with it as it stands. Unread, the
 * Chat showed an empty conversation while the step waited, and the model chip
 * typed `/model` and Enter into it: the Enter ticked the box.
 */
import type { SelectOption, SelectPrompt } from "./selectPrompt";

interface Line { text: string }

/** The step's two buttons on one row; the highlighted one swaps its brackets
 * for a `>`. */
const BUTTONS = /^\s*(?:\[Previous\]|(>)\s+Previous)\s+(?:\[Done\]|(>)\s+Done)\s*$/u;
const BOX = /^\s*(> )?\s*\[([ xX✓])\]\s+(\S.*)$/u;
/** `(1–23 of 25 lines)`: the text goes on outside the pane. */
const PAGED = /^\s*\(\d+\s*[–-]\s*\d+ of \d+ lines\)\s*$/u;
const RULE = /^\s*[-─]{8,}\s*$/u;
const HEADING = /^\s*Terms of Service\b.*$/u;
/** Rows above the buttons the step may take on a narrow pane. */
const REACH = 40;
const UP = "\u001b[A";
const DOWN = "\u001b[B";
const RIGHT = "\u001b[C";
const LEFT = "\u001b[D";

/** The step whose key hint is `lines[hint]`, or null for any other. */
export function readAntigravityTerms(lines: readonly Line[], hint: number): SelectPrompt | null {
  const first = Math.max(0, hint - REACH);
  let buttons = hint - 1;
  while (buttons >= first && !lines[buttons].text.trim()) buttons -= 1;
  const row = buttons >= first ? BUTTONS.exec(lines[buttons].text) : null;
  if (!row) return null;
  let start = buttons - 1;
  while (start >= first && !BOX.test(lines[start].text)) start -= 1;
  if (start < first) return null;
  let heading = start - 1;
  while (heading >= first && !HEADING.test(lines[heading].text)) heading -= 1;
  if (heading < first) return null;

  const box = BOX.exec(lines[start].text)!;
  const at = row[1] ? "previous" : row[2] ? "done" : box[1] ? "box" : null;
  // One highlight, always: without it the keys have nowhere to start from.
  if (!at) return null;
  const words = [box[3].trim()];
  let end = start + 1;
  for (; end < buttons && lines[end].text.trim() && !PAGED.test(lines[end].text); end += 1) words.push(lines[end].text.trim());
  // The consent's own words run on past the pane: said, not hidden.
  if (PAGED.test(lines[end].text)) words.push("…");

  const text = (from: number, to: number) => lines.slice(from, to)
    .filter((line) => !RULE.test(line.text) && !PAGED.test(line.text)).map((line) => line.text.trim());
  const body = [...text(heading + 1, start), ...text(end, buttons)]
    .filter((line, index, all) => line || (index > 0 && !!all[index - 1]));
  while (body.length > 0 && !body[body.length - 1]) body.pop();

  const options: SelectOption[] = [
    // Up from either button is the box (1.6.7); Space ticks it on both versions.
    { index: 0, number: 1, label: words.join(" "), ticked: box[2] !== " ", keys: at === "box" ? [" "] : [UP, " "] },
    { index: 1, number: 2, label: "Done", keys: at === "box" ? [DOWN, RIGHT, "\r"] : at === "previous" ? [RIGHT, "\r"] : ["\r"] },
    { index: 2, number: 3, label: "Previous", keys: at === "box" ? [DOWN, "\r"] : at === "done" ? [LEFT, "\r"] : ["\r"] },
  ];
  return {
    options,
    multiSelect: true,
    current: at === "box" ? 0 : at === "done" ? 1 : 2,
    title: lines[heading].text.trim(),
    start,
    question: heading,
    context: heading,
    body,
    untested: "agents.antigravity.terms",
  };
}
