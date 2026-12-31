/**
 * Codex's `/model` list while it is longer than its window (0.180.0): eight
 * rows, a lone `↑` over them and a lone `↓` under them where more follow, and
 * no number on any row past the ninth.
 *
 *     Select Model and Effort
 *
 *   ↑
 *     3. GPT-6.2 Astra            Previous generation model
 *                                 for complex coding and
 *     …
 *     9. GPT-5.6 Sol              Legacy model for coding
 *   ›     GPT-5.6 Terra           Legacy balanced model for
 *   ↓
 *     enter select · esc back
 *
 * Read as any other list, `↑` became the heading, the highlight was lost once
 * it stood on an unnumbered row, and nothing said that rows were missing: the
 * sheet listed eight of twelve models, or none. Here the rows without a number
 * count on from the ninth, and the `↓` says one more row is hidden, which is
 * how the sheet's walk (`revealSelectRow`) goes on until it is gone. A list
 * without either mark is `readSelectPrompt`'s.
 */
import type { SelectOption, SelectPrompt } from "./selectPrompt";

const HEADING = /^\s{0,4}(Select Model\b.*?)\s*$/u;
const MARK = /^\s*([↑↓])\s*$/u;
/** Marker, number (none past the ninth row), label, and the note's column. */
const ROW = /^(?:([›❯>])|\s)\s(?:(\d)\.\s|\s{4})(\S.*?)(?:\s{2,}(\S.*))?\s*$/u;
/** The last row the CLI prints a digit for. */
const LAST_DIGIT = 9;
const SEARCH_WINDOW = 80;

export function readCodexModelWindow(lines: readonly { text: string }[]): SelectPrompt | null {
  let heading = lines.length - 1;
  const lowest = Math.max(0, lines.length - SEARCH_WINDOW);
  while (heading >= lowest && !HEADING.test(lines[heading].text)) heading -= 1;
  if (heading < lowest) return null;

  const options: SelectOption[] = [];
  let start = -1;
  let current = -1;
  let above = false;
  let below = false;
  for (let index = heading + 1; index < lines.length; index += 1) {
    const text = lines[index].text;
    const mark = MARK.exec(text);
    if (mark) {
      if (mark[1] === "↑" && options.length === 0) {
        above = true;
        continue;
      }
      below = mark[1] === "↓";
      break;
    }
    if (!text.trim()) {
      if (options.length > 0) break;
      continue;
    }
    const row = ROW.exec(text);
    const last = options[options.length - 1];
    if (row && (row[2] ? !last || Number(row[2]) === last.number + 1 : last && last.number >= LAST_DIGIT)) {
      if (start < 0) start = index;
      if (row[1]) {
        if (current >= 0) return null;
        current = options.length;
      }
      options.push({
        index: options.length,
        number: row[2] ? Number(row[2]) : last.number + 1,
        label: row[3],
        ...(row[4] ? { description: row[4] } : {}),
      });
      continue;
    }
    // The blurb under the heading, else a note's next line; the key hints
    // stand at the margin and end the list.
    if (!last) continue;
    if (!/^\s{8,}\S/u.test(text)) break;
    last.description = last.description ? `${last.description} ${text.trim()}` : text.trim();
  }
  if ((!above && !below) || options.length === 0 || current < 0) return null;
  const hidden = options[0].number - 1 + (below ? 1 : 0);
  return {
    options, current, title: HEADING.exec(lines[heading].text)![1], start, question: heading, context: heading,
    ...(hidden > 0 ? { hidden } : {}),
  };
}
