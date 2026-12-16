/**
 * GitHub Copilot CLI's `/model` picker, read off the screen (checked on
 * 1.0.125 signed in, 2026-12-15): a scrolling table of models under group
 * headings, with no row numbers and no count of the rows it is not drawing.
 *
 *                                       Tier
 *      ❯ Copilot Fusion                 ← Standard →
 *
 *                                       Context    Reasoning   Status
 *        Recommended models
 *        GPT-5.6 Luna (default) ✓       200K       Medium
 *        GPT-6.1 Terra                  272K       Medium
 *      ────────────────────────────────────────────────
 *      ❯  Search models…
 *      ────────────────────────────────────────────────
 *      ↑/↓ to navigate · … · enter to select · esc to cancel
 *
 * The highlight (`❯`) opens on the list's first row, not on the session's
 * model (`✓`), and ↓ wraps from the last row to the first. The window scrolls
 * with the highlight, and the group heading of its top row stays drawn above
 * it, so a frame always names the group of every row it shows. The
 * highlighted row draws more than the others (both context windows, `←/→`
 * round its effort), which is left out of what a row is known by.
 *
 * Without its numbers a frame is a slice of the list that only the walk
 * (`OpenCodePickerWalk` with `COPILOT_WALK`) can place: it walks ↓ and puts
 * the slices together. A tap is answered by walking the highlight to the row
 * and pressing Enter once the frame shows it there, as Antigravity's is: typed
 * into the search field, `Claude Sonnet 5` would find `Claude Sonnet 5.5`
 * first. Copilot hides `/model` in a session on the user's own provider
 * (BYOK), where it says `Unknown command: /model` and no picker is drawn.
 */
import type { OpenCodePickerPage, OpenCodePickerRow, PickerWalkShape } from "./openCodeMini";
import type { SelectPrompt } from "./selectPrompt";

interface CopilotPickerLine {
  text: string;
}

/** A row as one frame drew it. `tag` holds its group and its columns, which
 * is what tells two rows of the same name apart when frames are put together. */
export interface CopilotPickerRow extends OpenCodePickerRow {
  /** The heading the row stands under (`Recommended models`); none for the
   * Copilot Fusion row above every group. */
  group?: string;
}

export interface CopilotPickerPage extends OpenCodePickerPage {
  rows: CopilotPickerRow[];
  /** Index in `rows` of the highlighted row. */
  cursor: number;
}

/** The search field under the list: `❯` and its placeholder, or the words
 * typed into it. */
const SEARCH = /^ ❯ {1,2}(\S.*)$/u;
const PLACEHOLDER = /^Search models(?:…|\.\.\.)$/u;
/** The key hints under the search field, wrapped over as many lines as the
 * width takes. */
const FOOTER_START = /^\s*↑\/↓ to navigate\b/u;
const FOOTER_END = /\besc to cancel\s*$/u;
const FOOTER_REACH = 4;
/** A list row: the highlight or a blank in the gutter, then its words. */
const ROW = /^ ([❯ ]) (\S.*)$/u;
/** The table's column titles, drawn over Copilot Fusion's row and over the
 * models (`Tier`, `Context    Reasoning   Status`). */
const COLUMN_TITLES = /^\s{4,}(?:Tier|Context)\b/u;
const COLUMN_SPLIT = /\s{2,}/u;
/** `← Medium →`: the effort (or Fusion's profile) of the highlighted row. */
const ARROWS = /^←\s*|\s*→$/gu;
const NONE = "—";
const CURRENT = /\s[✓✔]$/u;
/** The group whose rows the account's plan does not include: Enter does
 * nothing on one, and the key hints drop `enter to select` there. */
const UNAVAILABLE_GROUP = "Unavailable models";
const MAX_ROWS = 80;
const MAX_LABEL = 160;
/** The rows of the list `readCopilotPickerPage` reads at most. */
const MAX_LIST_LINES = 120;

/** A column as every row draws it: no effort arrows, and the context window
 * alone where the highlighted row draws a second, longer one (`200K 922K`). */
function plainColumn(text: string, at: number): string {
  const plain = text.replace(ARROWS, "").trim();
  return at === 0 && /^\d/u.test(plain) ? plain.split(/\s+/u)[0] : plain;
}

/** Whether the key hints that end the picker start at `index`. */
function footerAt(lines: readonly CopilotPickerLine[], index: number): boolean {
  if (!FOOTER_START.test(lines[index]?.text ?? "")) return false;
  for (let at = index; at < Math.min(lines.length, index + FOOTER_REACH); at += 1) {
    if (FOOTER_END.test(lines[at].text)) return true;
  }
  return false;
}

export function readCopilotPickerPage(lines: readonly CopilotPickerLine[]): CopilotPickerPage | null {
  let search = -1;
  for (let index = lines.length - 1; index >= 0 && index >= lines.length - FOOTER_REACH - 2; index -= 1) {
    if (SEARCH.test(lines[index].text) && footerAt(lines, index + 1)) {
      search = index;
      break;
    }
  }
  if (search < 0) return null;
  // Words typed into the field filter the list: not the list a walk can put
  // together, nor one this sends keys into.
  if (!PLACEHOLDER.test(SEARCH.exec(lines[search].text)![1].trim())) return null;

  // Up from the field, as long as the lines are the list's own: the note
  // over it (`Session only. …`) or the details pane above that ends it. Not
  // a rule: the gap between two groups is a row holding only the scrollbar,
  // which reads as one (`afterRule`) as much as the rule over the list does.
  let start = search;
  for (let index = search - 1; index >= 0 && search - index <= MAX_LIST_LINES; index -= 1) {
    const text = lines[index].text;
    if (text.trim() && !ROW.test(text) && !COLUMN_TITLES.test(text)) break;
    start = index;
  }

  const rows: CopilotPickerRow[] = [];
  let cursor = -1;
  let group: string | undefined;
  for (let index = start; index < search && rows.length < MAX_ROWS; index += 1) {
    const text = lines[index].text.trimEnd();
    const row = ROW.exec(text);
    if (!row || COLUMN_TITLES.test(text)) continue;
    const highlighted = row[1] === "❯";
    const columns = row[2].split(COLUMN_SPLIT);
    // A heading is one column; every model row has at least its context.
    if (columns.length === 1 && !highlighted) {
      group = columns[0];
      continue;
    }
    const label = columns[0].slice(0, MAX_LABEL);
    const facts = columns.slice(1).map(plainColumn).filter((fact) => fact && fact !== NONE);
    if (highlighted) {
      if (cursor >= 0) return null;
      cursor = rows.length;
    }
    rows.push({
      text: label,
      tag: [group, ...facts].filter(Boolean).join(" · ") || undefined,
      heading: false,
      marked: CURRENT.test(label),
      ...(group ? { group } : {}),
    });
  }
  // One highlight, always: a frame without one is caught mid-repaint, and a
  // walk from a highlight this cannot see would be a guess.
  if (rows.length === 0 || cursor < 0) return null;
  return { title: "", rows, cursor, start };
}

/** The rows as a list to pick from, numbered by their place in it, with the
 * highlight where the frame draws it: a tap walks from there. A frame the
 * known rows do not hold is listed on its own. */
export function copilotPickerPrompt(page: CopilotPickerPage, rows: readonly OpenCodePickerRow[] = page.rows): SelectPrompt {
  const highlighted = page.rows[page.cursor];
  let current = rows.findIndex((row) => row.text === highlighted.text && row.tag === highlighted.tag);
  if (current < 0 && rows !== page.rows) return copilotPickerPrompt(page);
  if (current < 0) current = page.cursor;
  return {
    options: rows.map((row, index) => ({
      index,
      number: index + 1,
      label: row.text,
      ...(row.tag ? { description: row.tag } : {}),
      ...((row as CopilotPickerRow).group === UNAVAILABLE_GROUP ? { unavailable: true as const } : {}),
    })),
    current,
    // No heading of its own: the sheet lists the rows, never the screen
    // around them.
    start: page.start,
    question: page.start,
    context: page.start,
  };
}

const WALK_DOWN = "\u001b[B";

/** A step of the walk: half the rows a frame shows. The window scrolls only
 * once the highlight passes its last row, so from the top the first step
 * moves the highlight alone and every later one scrolls the window by about
 * half, each frame overlapping the one before. */
function walkKeys(page: CopilotPickerPage): string[] {
  return Array.from({ length: Math.max(1, Math.ceil(page.rows.length / 2)) }, () => WALK_DOWN);
}

export const COPILOT_WALK: PickerWalkShape<CopilotPickerPage> = { prompt: copilotPickerPrompt, keys: walkKeys };

export function readCopilotPicker(lines: readonly CopilotPickerLine[]): SelectPrompt | null {
  const page = readCopilotPickerPage(lines);
  return page ? copilotPickerPrompt(page) : null;
}
