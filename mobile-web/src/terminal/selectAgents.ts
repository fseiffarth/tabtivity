/**
 * How single CLIs' dialogs differ from the shared shape `readSelectPrompt`
 * reads: which of them wrap a long row oddly, and what Antigravity's question
 * takes for keys.
 */
import type { SelectOption } from "./selectPrompt";

/** GitHub Copilot CLI (1.0.106 to 1.0.112) draws a row whose label wraps with
 * no hanging indent: the row and its next line both start under the `1.` of
 * the rows that fit, inside the dialog's box —
 *
 *     ❯ 1. Yes
 *      2. Yes, and don't ask again for file operations when in this repo (/home/…/
 *      myproject)
 *       3. No, and tell Copilot what to do differently (Esc to stop)
 *
 * Read as ordinary text the wrap ended the run, and row 3 — the one way to
 * say no and tell Copilot why — never reached the chat. The box is narrower
 * than the pane, so the width can't tell the wrap (`wrapsLabel`). */
export const HANGLESS_WRAP_AGENT = /copilot/iu;

/** Antigravity (read in 1.6.0 to 1.6.6) wraps a row longer than the pane onto
 * column 0, with no hanging indent at all:
 *
 *     1. Choice 1: keep the reader as it is and
 *   add one more fallback row for width 10
 *
 * Read as ordinary text the wrap ended the run: an `ask_question` with long
 * choices showed no card, an approval lost its refusal. Taken only where the
 * first word would not have fit on the line above (`wrapsLabel`). */
export const FLUSH_WRAP_AGENT = /antigravity/iu;

/** The key hint under Antigravity's multi-select question: Space ticks the
 * highlighted box, and Enter on any box sends the question as it stands
 * (`Submit`, `Submit All` on the last one). agy cuts the row at the pane's
 * edge (`space Toggle · ent` at 44 columns), so only its middle is matched.
 * 1.6.7 prints it in lower case; unmatched, a tap on a box sent the question. */
const ANTIGRAVITY_TOGGLE = /·\s+space Tog/iu;
const ANTIGRAVITY_SEND = /·\s+enter\s+(Submit(?: (All))?)\b/iu;
const WRITE_IN = /^Write-in\.\.\.$/u;

function walk(from: number, to: number): string[] {
  return Array.from({ length: Math.abs(to - from) }, () => (to > from ? "\u001b[B" : "\u001b[A"));
}

/**
 * Antigravity's question rows with the keys they really take (1.6.1 to 1.6.7).
 * `Write-in...` opens a text field on Enter, so it asks for the words first. On
 * a multi-select question a tap ticks with Space, and a row of its own sends:
 * the walk-and-Enter every other dialog takes submitted the question without
 * the tapped box. Other agents' rows come back as they are.
 */
export function antigravityRows(
  options: SelectOption[],
  current: number,
  below: readonly { text: string }[],
  agentLabel: string | undefined,
  unnumbered: number,
): SelectOption[] {
  if (!FLUSH_WRAP_AGENT.test(agentLabel ?? "")) return options;
  const rows = options.map((option) => WRITE_IN.test(option.label) ? { ...option, input: "write-in" as const } : option);
  const hint = below.find((line) => ANTIGRAVITY_TOGGLE.test(line.text));
  if (!hint) return rows;
  // Enter on `Write-in...` would open the field: walk to the first box.
  const onWriteIn = rows[current]?.input === "write-in";
  // The hint does not name the send with the highlight there, or cut short.
  const send = ANTIGRAVITY_SEND.exec(hint.text)?.[2] ? "Submit All" : "Submit";
  return [
    ...rows.map((option) => option.input ? option : { ...option, keys: [...walk(current, option.index), " "] }),
    { index: rows.length, number: unnumbered, label: send, keys: [...(onWriteIn ? walk(current, 0) : []), "\r"] },
  ];
}
