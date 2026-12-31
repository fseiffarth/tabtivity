/**
 * Meta Muse Code's dialogs, read off the screen (1.5.5): its `/model` list,
 * the reasoning levels it asks for next, and the pages before its input box.
 *
 *     Choose model
 *
 *   ⟩ Muse Spark 1.3           Most capable model for compl…
 *     Muse Spark 1.3 Thinking  Deeper reasoning
 *
 *     ↑↓ move · enter confirm · esc go back
 *
 * No row has a number, and a list longer than six rows scrolls with no word
 * that it does: a full window is walked (`OpenCodePickerWalk` with
 * `MUSE_WALK`), like Copilot's. The pages before the box number theirs, or
 * mark the highlighted row with `· Enter to choose`.
 */
import { COPILOT_WALK, type CopilotPickerPage } from "./copilotPicker";
import type { PickerWalkShape } from "./openCodeMini";
import type { SelectOption, SelectPrompt } from "./selectPrompt";
import { isMuseTab } from "./muse";

interface MuseLine { text: string }

const LIST_TITLE = /^\s*(Choose model|Select Reasoning Level for \S.*?|Effort\s+\|\s+\S.*?)\s*$/u;
/** Cut from the right on a narrow pane, so only its start is asked for. */
const LIST_FOOTER = /^\s*↑↓ move · /u;
const LIST_ROW = /^(?:(⟩)|\s)\s(\S.*)$/u;
/** The rows the list draws at most. */
const WINDOW = 6;
const DOWN = "\u001b[B";
const UP = "\u001b[A";

/** The list on screen as one frame drew it. */
export function readMusePickerPage(lines: readonly MuseLine[]): CopilotPickerPage | null {
  let title = lines.length - 1;
  while (title >= 0 && !LIST_TITLE.test(lines[title].text)) title -= 1;
  if (title < 0) return null;
  // The filter field stands right under the title; a blank ends both.
  let index = title + 1;
  while (index < lines.length && lines[index].text.trim()) index += 1;
  const rows: CopilotPickerPage["rows"] = [];
  let cursor = -1;
  let start = -1;
  for (; index < lines.length; index += 1) {
    const text = lines[index].text.trimEnd();
    if (LIST_FOOTER.test(text)) {
      return cursor < 0 ? null : { title: LIST_TITLE.exec(lines[title].text)![1].replace(/\s+/gu, " "), rows, cursor, start };
    }
    if (!text) continue;
    const row = LIST_ROW.exec(text);
    if (!row) return null;
    if (start < 0) start = index;
    if (row[1]) {
      if (cursor >= 0) return null;
      cursor = rows.length;
    }
    const [label, ...note] = row[2].split(/\s{2,}/u);
    rows.push({ text: label, tag: note.join(" ") || undefined, heading: false, marked: note.includes("current") });
  }
  return null;
}

function listPrompt(page: CopilotPickerPage, rows?: Parameters<typeof COPILOT_WALK.prompt>[1]): SelectPrompt {
  return { ...COPILOT_WALK.prompt(page, rows), title: page.title, question: Math.max(0, page.start - 2), untested: "agents.muse.dialogs" };
}

export const MUSE_WALK: PickerWalkShape<CopilotPickerPage> = {
  prompt: listPrompt,
  // One row at a time: the highlight stands at the window's edge, so a longer
  // step could wrap past the last row before a frame drew it.
  keys: () => [DOWN],
  whole: (page) => page.rows.length < WINDOW,
  climbs: () => true,
  highlight: (page) => page.cursor,
};

/** `> 1  Yes, set up the sandbox`, `⟩ 1  Trust and continue`: two answers
 * under the page's own words, by arrow and Enter. */
function readNumbered(lines: readonly MuseLine[]): SelectPrompt | null {
  let end = lines.length - 1;
  while (end >= 0 && !/^\s*Use Up\/Down or 1\/2, then Enter\b/u.test(lines[end].text)) end -= 1;
  if (end < 0) return null;
  const options: SelectOption[] = [];
  let current = -1;
  let start = end;
  for (let index = end - 1; index >= 0; index -= 1) {
    if (!lines[index].text.trim() && options.length === 0) continue;
    const row = /^(?:([>⟩])|\s)\s(\d)\s{2}(\S.*)$/u.exec(lines[index].text.trimEnd());
    if (!row) break;
    options.unshift({ index: 0, number: Number(row[2]), label: row[3] });
    if (row[1]) current = Number(row[2]) - 1;
    start = index;
  }
  if (options.length < 2 || current < 0 || options.some((option, at) => option.number !== at + 1)) return null;
  const heading = lines.findIndex((line) => /^(?:Do you trust this workspace\?|Set up the Windows sandbox)\s*$/u.test(line.text));
  const context = heading >= 0 ? heading : 0;
  return {
    options: options.map((option, index) => ({ ...option, index })), current,
    ...(heading >= 0 ? { title: lines[heading].text.trim() } : /sandbox/iu.test(options[0].label) ? { title: "Set up the Windows sandbox" } : {}),
    start, question: context, context, untested: "agents.muse.dialogs",
  };
}

const SIGN_IN_FOOTER = /^\s*↓↑ to select · Esc to quit\s*$/u;
const THEME_FOOTER = /^\s*↑↓ choose · Enter save · Esc skip\s*$/u;
/** A theme row; the line over them, at their marker's column, is not one. */
const THEME_ROW = /^\s{2}(?:⟩|\s)\s\S/u;

/** `Log in with browser · Enter to choose`, or the theme of the first run,
 * which stands over the input box. */
function readPlain(lines: readonly MuseLine[]): SelectPrompt | null {
  let footer = lines.length - 1;
  const lowest = Math.max(0, lines.length - 8);
  while (footer >= lowest && !SIGN_IN_FOOTER.test(lines[footer].text) && !THEME_FOOTER.test(lines[footer].text)) footer -= 1;
  if (footer < lowest) return null;
  const signIn = SIGN_IN_FOOTER.test(lines[footer].text);
  let start = footer - 1;
  while (start >= 0 && !lines[start].text.trim()) start -= 1;
  const end = start;
  while (start > 0 && (signIn ? lines[start - 1].text.trim() : THEME_ROW.test(lines[start - 1].text))) start -= 1;
  let current = -1;
  const labels = lines.slice(start, end + 1).map((line, index) => {
    const text = line.text.trim();
    const label = signIn ? text.replace(/ · Enter to choose$/u, "") : text.replace(/^⟩\s*/u, "");
    if (label !== text) current = current < 0 ? index : lines.length;
    return label;
  });
  if (labels.length < 2 || current < 0 || current >= labels.length) return null;
  return {
    options: labels.map((label, index) => ({
      index, number: index + 1, label,
      keys: [...Array.from({ length: Math.abs(index - current) }, () => (index > current ? DOWN : UP)), "\r"],
    })),
    current, start, question: start, context: start, untested: "agents.muse.dialogs",
  };
}

/** The dialog Muse is showing, as rows to tap, or `null`. */
export function readMuseDialog(lines: readonly MuseLine[]): SelectPrompt | null {
  const page = readMusePickerPage(lines);
  return page ? listPrompt(page) : readNumbered(lines) ?? readPlain(lines);
}

/** Its page for an API key: a text field, so no rows. */
export function museKeyEntryShown(lines: readonly MuseLine[], agentLabel: string | undefined): boolean {
  return isMuseTab(agentLabel) && lines.some((line) => /^\s*Enter validate & save · Esc back\s*$/u.test(line.text));
}
