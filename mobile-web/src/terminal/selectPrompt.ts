/**
 * Reads the option list an agent TUI draws for a select dialog — the one
 * `/model` opens in Claude Code and Codex — so the phone can answer it by
 * tapping a row instead of walking the highlight there with the arrow keys.
 *
 * The scoping is the same as `statusLine`'s, and for the reason `readableScreen`
 * dropped the semantic parser it replaced: this never runs over ordinary
 * output. The caller reads it only while Tabtivity itself has just sent the
 * command that opens the dialog, and only a shape it positively recognizes — a
 * contiguous run of numbered rows, numbered from 1, carrying exactly one
 * highlight marker — becomes a list. Anything else returns `null`, the dialog
 * stays on screen as the session drew it, and the arrow keys still answer it.
 *
 * A dialog can also be several steps — Codex answers `/model` with a list of
 * models and then, for the model picked, a list of reasoning levels — so what
 * is recognized is one *step*: its rows, its highlight and its heading.
 * `selectSignature` is how a caller tells one step from the next.
 *
 * Nothing here sends keystrokes: what a tapped row does is the caller's.
 */

import { agentFamily } from "../../../shared/agentComposer";
import { sessionRow } from "./agentBusy";
import { readAgentDialog } from "./agentDialogs";
import { antigravityRows, FLUSH_WRAP_AGENT, HANGLESS_WRAP_AGENT } from "./selectAgents";
import type { UntestedId } from "../../../src/lib/untested";

export interface SelectOption {
  /** Position in the run, 0-based. The caller moves the highlight by the
   * difference between this and `current`, which is why it is not the printed
   * number: a dialog may renumber, but the rows are always in screen order. */
  index: number;
  /** The number the dialog printed beside the row — `UNNUMBERED` for the one
   * row a multi-select question prints none for (`ACTION_ROW`), and half way
   * between its neighbours' for an `expander`, which keeps it in place among
   * them wherever rows are put in order by number. */
  number: number;
  label: string;
  /** A row that opens more rows instead of answering (`EXPANDER_ROW`). */
  expander?: true;
  /** The note the dialog printed in the row's second column, if any. */
  description?: string;
  /** The keys that answer this row, sent as they are, on a page whose rows
   * are its footer's keys rather than a highlight to walk
   * (`readCodexHooksPage`). Without them a row is answered by walking there
   * (`answerRowKeys`). */
  keys?: string[];
  /** A row answered with words: OpenCode opens an editor for them first, the
   * `Other` of Codex's queue picker takes them as they are typed. `typed`:
   * Claude Code's free-text row showing the words an earlier answer typed
   * (`mergeAskedQuestion` knows it), cleared before new ones go in. */
  input?: "opencode" | "queued" | "typed" | "write-in";
  /** The sample the agent put beside this answer (Claude's `preview`), from
   * the transcript's waiting entry (`askedQuestion`). Preformatted text, never
   * markdown or HTML. */
  preview?: string;
  /** On a multi-select question read through the waiting entry, and on
   * Antigravity's terms step: whether the screen shows this row's box ticked. */
  ticked?: boolean;
  /** A setting of a toggle form (`readToggleForm`): its keys change the
   * value `description` shows and leave the dialog up. */
  toggle?: true;
  /** A row the dialog will not take (Antigravity's model outside the plan,
   * `readAntigravityPicker`): listed disabled, its Enter never pressed;
   * `description` carries the dialog's own reason where it printed one. */
  unavailable?: true;
}

export interface SelectPrompt {
  /** Where the content comes from when not the screen's own rows: OpenCode's
   * question dialog, or the transcript's waiting entry laid over the screen's
   * reading (`entry`, `askedQuestion`). */
  source?: "opencode" | "entry";
  /** Several rows may be ticked (the entry says so). */
  multiSelect?: true;
  /** The card is drawn from the waiting entry before the screen shows the
   * dialog: nothing can be sent from it, `options` carry no screen rows. */
  readOnly?: true;
  /** The card is drawn from the waiting entry with no dialog read off the
   * screen, and each row answers by its number key (`keys`): a one-question,
   * single-choice Claude ask under an asking lamp (`withWaitingEntry`). */
  byNumber?: true;
  /** Claude Code 2.1.339+ holds a dialog while the input box has unsent text
   * (`Send or clear your message to answer · ctrl+s to stash`): its rows draw
   * with no highlight and take no key. Ctrl+S stashes the draft (Claude gives
   * it back afterwards) and frees the dialog, so every answer starts with it
   * (`stashFirst`) and the card says so. The highlight is read as the first row,
   * where Claude puts it once the draft is stashed. */
  stash?: true;
  /** Navigation read from a CLI whose headers have no status glyphs. */
  navigation?: { tabs: QuestionTab[]; focus: number | null; submit: boolean; keys: QuestionStepKeys };
  options: SelectOption[];
  /** Index of the row the dialog is highlighting — where the cursor starts. */
  current: number;
  /** The heading the dialog drew above its rows, when it drew one in a shape
   * this recognizes. A dialog can be several steps — Codex answers `/model`
   * with a model list and then a reasoning-level list for the model picked —
   * and the heading is what says which step is on screen. */
  title?: string;
  /** Rows the dialog has but is not drawing, above and below the rows on
   * screen. Claude Code shows only as many rows as its pane has room for —
   * three at 24 lines — scrolls that window with the highlight and says
   * `… +8 models` under it, so the rows on screen are a slice: `options` then
   * need not start at 1. Its note counts only the rows *below* the window
   * (2.1.317: rows 3–5 of 13 say `+8`); the rows above it are added here. */
  hidden?: number;
  /** Index, in the lines read, of the dialog's first row. What sits above it
   * is what the rows answer — the question and whatever the agent printed to
   * ask it — which a caller that replaces the rows with a list of its own
   * still has to show. */
  start: number;
  /** Index of the dialog's own question: the block of text directly above its
   * rows, of which `title` is the first line. It belongs to the list — a
   * caller showing the rows in its own idiom shows this as their heading —
   * while `[context, question)` is the screen the dialog was drawn onto.
   * Equals `start` when the dialog drew no text above its rows. */
  question: number;
  /** Index of the first line worth showing above the question (`readContext`).
   * A dialog answers what is right above it, not the whole session. */
  context: number;
  /** A review page read as a dialog (`readReviewStep`): its one row is not the
   * CLI's own text, so a reader names it in its own words. */
  review?: true;
  /** The dialog's own text when its rows also carry the screen behind it
   * (`readOpenCodeNotice`): cut out by column where it was read, it stands in
   * for `[context, start)` of the lines. */
  body?: string[];
  /** The id of the untested pill (`src/lib/untested.ts`) a card drawn from
   * this dialog carries, for a reader of one CLI's own screen. */
  untested?: UntestedId;
}

/** One step of a dialog as far as it is known: every row seen of it, in the
 * dialog's own order. A windowed dialog (`hidden`) only ever draws a slice, so
 * the step is what the slices add up to (`mergeSelectRows`). */
export interface SelectStep {
  title?: string;
  options: SelectOption[];
}

interface SelectLineLike { text: string; afterRule?: boolean; afterFence?: boolean; frameText?: string; edge?: number; spans?: readonly ReadableSpanLike[] }

/** How far up from the bottom a dialog may sit. Below it the TUI still draws
 * its footer ("Esc to cancel") and, in Codex, the input box — and at phone
 * width each row's note wraps over several lines. */
const SEARCH_WINDOW = 80;
/** A single numbered row is a sentence about a list, not a list. */
const MIN_OPTIONS = 2;
/** Longer than any picker either CLI draws; a longer run is not one. */
const MAX_OPTIONS = 12;

/** `❯ 1. Label   Description` once `readableScreen` stripped the box frame.
 * The marker is optional per row: exactly one row carries it. `↑`/`↓` sit in
 * the same slot on the first and last row of a windowed dialog, saying more
 * rows lie that way (`EDGE`) — they are not the highlight. */
const OPTION = /^\s*([❯▸▶›>→↑↓])?\s*(\d{1,2})[.)]\s+(\S.*)$/u;
/** Gemini CLI's selection list — and Qwen Code's, forked from it — marks the
 * highlighted row with a radio dot instead (`● 1.  Allow once`, read out of
 * the 0.56 bundle's `BaseSelectionList`). The same `●` opens every Claude Code
 * answer on Linux and every Kimi Code one, so an answer that starts with a
 * numbered list would read as a dialog: the dot is a marker only on a tab
 * whose agent draws it (`radioMarkerAgent`). */
const RADIO_OPTION = /^\s*([❯▸▶›>→●↑↓])?\s*(\d{1,2})[.)]\s+(\S.*)$/u;
const EDGE = /^[↑↓]$/u;
/** Claude Code's note under a windowed dialog: `… +2 models`. The line right
 * under the run, and nothing but the count and one word. */
const HIDDEN_ROWS = /^\s*(?:…|\.\.\.)\s*\+(\d{1,2})\s+\p{L}+$/u;
/** Claude Code 2.1.326's windowed dialog marks each hidden side with a row of
 * its own instead (`↑ 2 more` over the slice, `↓ 1 more` under it), no longer
 * an arrow in a row's number slot or a `… +N` note. The `↓` row counts the
 * rows below, as the note did; the `↑` row is the window's top edge. */
const MORE_ROWS = /^\s*([↑↓])\s+(\d{1,3})\s+more$/u;
const RADIO_AGENT = /gemini|qwen/iu;
/** Claude Code's multi-select question (AskUserQuestion with `multiSelect`,
 * 2.1.286) ends its checkbox rows with one it prints no number for — `Next`,
 * or `Submit` on the last question — at the labels' column, with `❯` in the
 * marker slot while it is highlighted:
 *
 *     4. [ ] Type something
 *        Submit
 *     5. Chat about this
 *
 * Enter on a checkbox row only ticks it, so a phone that read this row as the
 * last row's note could tick boxes and never send them: the question stayed up
 * as answered. Read only right under a checkbox row, and only these words. */
const ACTION_ROW = /^\s*([❯▸▶›>→])?\s*(Submit|Next)$/u;
const CHECKBOX_LABEL = /^\[[^\]]\]\s/u;
const CHECKBOX_ROW = /^\s*[❯▸▶›>→]?\s*\d{1,2}[.)]\s+\[[^\]]\]\s/u;
/** Claude Code's agent question (2.1.300) draws `Chat about this` under a rule,
 * apart from the answers — numbered on a plain question, unnumbered and below
 * the panel's notes line on one with previews. One ↓ past the last answer
 * highlights it; with previews that answer keeps its own `❯`, since the panel
 * still shows its preview:
 *
 *       3. Type something.
 *     ──────────────────────────────
 *     ❯ 4. Chat about this
 *
 *     ❯ 2. Green              │ ---       │
 *                             └───────────┘
 *                             Notes: press n to add notes
 *     ──────────────────────────────
 *     ❯ Chat about this
 *
 * The rule ends the answers' run, and the phone could only pick an answer,
 * never talk the question over. */
const CHAT_ROW = /^\s*([❯▸▶›>→])?\s*(?:(\d{1,2})[.)]\s+)?Chat about this$/u;
/** `SelectOption.number` of a row the dialog printed no number beside. */
export const UNNUMBERED = 0;
/** Claude Code's `/model` (2.1.321) folds its older models under a row with
 * no number, at the numbers' column, and goes on numbering under it once it
 * is open — `▸` folded, `▾` open, `❯` before either while highlighted:
 *
 *       5.  Haiku 5.5              Fastest for quick answers
 *     ❯ ▾   More models
 *       6.  Fable 5.1              Most capable for your hardest …
 *
 * Its footer then reads `Enter to expand` (`Enter to collapse`). The highlight
 * stops on it like on any row, so read as text it ended the run: the phone
 * listed only the five rows above it, or only the slice under it, and a walk
 * by number across it landed one model short. */
const EXPANDER_ROW = /^\s*([❯▸▶›>→↑↓])?\s*[▸▾]\s+(More \p{L}+)\s*$/u;

/** An `EXPANDER_ROW`: its marker, label and the column its `▸`/`▾` sits at. */
function readExpander(text: string): { marker?: string; label: string; column: number } | null {
  const match = EXPANDER_ROW.exec(text);
  if (!match) return null;
  const [whole, marker, label] = match;
  const glyph = whole.slice((marker ? whole.indexOf(marker) + marker.length : 0)).search(/[▸▾]/u);
  return { marker, label, column: (marker ? whole.indexOf(marker) + marker.length : 0) + glyph };
}

/** Whether `option` was printed with a number of its own. */
function numberedRow(option: SelectOption): boolean {
  return option.number !== UNNUMBERED && Number.isInteger(option.number);
}

/** Whether `lines[index]` is a multi-select question's `Submit`/`Next` row
 * (`ACTION_ROW`). Highlighted, it opens with the input line's `❯`, and taken
 * for the input box it cut the question off the screen it was waiting on. */
export function isActionRow(lines: readonly { text: string }[], index: number): boolean {
  return index > 0 && ACTION_ROW.test(lines[index].text) && CHECKBOX_ROW.test(lines[index - 1].text);
}

/** Whether `lines[index]` is a row of an unnumbered dialog
 * (`readUnnumberedPrompt`). Its highlight is the input line's `❯` too, and
 * taken for the input box it cut Claude Code's folder-trust question off the
 * screen it was waiting on. */
export function isUnnumberedRow(lines: readonly { text: string }[], index: number): boolean {
  const prompt = readUnnumberedPrompt(lines, Math.max(0, lines.length - SEARCH_WINDOW));
  return prompt !== null && index >= prompt.start;
}

/** Whether `lines[index]` is an agent question's `Chat about this` row
 * (`CHAT_ROW`) — highlighted, it too opens with the input line's `❯`. */
export function isChatRow(lines: readonly { text: string }[], index: number): boolean {
  return CHAT_ROW.test(lines[index].text) && dialogFooterShown(lines);
}

/** The `Chat about this` row (`CHAT_ROW`) between the answers' run, which
 * starts at `start`, and the dialog's footer — or `null`. */
function readChatRow(lines: readonly SelectLineLike[], start: number): { marked: boolean; number: number } | null {
  for (let index = start; index < lines.length; index += 1) {
    const text = lines[index].text;
    if (DIALOG_FOOTER.test(text)) return null;
    const chat = CHAT_ROW.exec(text);
    if (chat) return { marked: chat[1] !== undefined, number: chat[2] ? Number(chat[2]) : UNNUMBERED };
  }
  return null;
}

/** Whether the tab's agent marks a dialog's highlighted row with `●` — and so
 * never opens a message with one. */
export function radioMarkerAgent(agentLabel?: string): boolean {
  return agentLabel !== undefined && RADIO_AGENT.test(agentLabel);
}
/** Two or more spaces — what both CLIs put between a row's label and its
 * note. A single space is inside the label. */
const COLUMN_SPLIT = /\s{2,}/u;
/** A second column that opens with a frame edge is not the row's note: it is
 * a panel drawn beside the list — Claude Code puts a question's previews
 * there, one panel for the highlighted row, so its rows are the panel's and
 * belong to no option:
 *
 *   ❯ 1. Restore it too               ┌──────────────────────────────┐
 *     2. Just the question            │ swipe → on the reading view  │
 *
 * A note is text, so a column that starts with a frame is dropped whole
 * rather than read as one. */
const PANEL_COLUMN = /^[│┃┆┇┊┋┌┏╭╔└┗╰╚├┣┤┫─━═]/u;
/** Room for Claude Code's longest permission row once its wrap is rejoined
 * (`Yes, and switch to accept edits (auto-approve file edits and common file
 * commands) for this session (shift+tab)`). */
const MAX_LABEL = 160;
/** Room for an agent's own option note, which it writes as a sentence or
 * two: at 200 an `AskUserQuestion` note of 213 characters lost its last
 * words (`…the cloud run moves to`). Still a bound, so a run that swallowed
 * ordinary output cannot fill the sheet with it. */
const MAX_DESCRIPTION = 600;
/** Non-blank rows a heading may occupy above the list: the heading itself and
 * the blurb both CLIs print under it. A longer block above the rows is
 * ordinary output, and the dialog then goes untitled rather than titled with
 * somebody's sentence. */
const HEADING_BLOCK = 3;
const MAX_TITLE = 60;

interface ReadRow {
  marked: boolean;
  /** The row carries a windowed dialog's `↑`/`↓`. */
  edge: boolean;
  option: Omit<SelectOption, "index">;
  /** Screen column the label starts at. */
  labelColumn: number;
  /** Screen column the row's number starts at. */
  numberColumn: number;
  /** Screen column the row's note starts at: beside the label when the row
   * carries it in a second column, else the label's own column, under which
   * the note is printed on rows of its own. */
  descriptionColumn: number;
}

/** At phone width both CLIs wrap a row's note onto the lines below it, each
 * indented to the note's own column:
 *
 *     1. gpt-5.6-sol (default)  Latest frontier
 *                               agentic coding model.
 *
 * A label too long for its column wraps the same way, indented to the label's
 * column, beside the note's own wrapped lines (Codex's question dialog):
 *
 *   › 1. Job: running/completed/failed/  Keep async job statuses
 *        expired (Recommended)           for progress tracking.
 *
 * And some dialogs never put the note beside the label at all: Claude Code's
 * question dialog (AskUserQuestion, its `compact-vertical` layout), Gemini
 * CLI's and a Codex list too narrow for two columns print it on the rows under
 * it, at or past the label's column —
 *
 *     ❯ 1. Red
 *          Warm and loud
 *       2. Green
 *
 * — so for a row without a second column the note's column is the label's.
 * A line that is not a row and starts at or past the label's column continues
 * the row above: what sits left of the note's column is more label, the rest
 * more note. Anything shallower is ordinary text and ends the run.
 *
 * Except where the label itself ran out of room: Claude Code's permission
 * dialog wraps a long row at the pane's edge onto the label's column too —
 *
 *       2. Yes, and switch to accept edits (auto-approve file
 *          edits and common file commands) for this session
 *
 * — the same shape as a note under its label. What tells them apart is the
 * width: a note starts a line of its own, a wrap is a word that did not fit
 * on the line above (`wrapsLabel`). */
function readContinuation(
  text: string,
  labelColumn: number,
  descriptionColumn: number,
  labelWrap = false,
): { label: string; description: string } | null {
  const indent = text.length - text.trimStart().length;
  if (indent < labelColumn) return null;
  if (labelWrap) return { label: text.trim(), description: "" };
  if (descriptionColumn <= labelColumn || indent >= descriptionColumn) return { label: "", description: text.trim() };
  return { label: text.slice(0, descriptionColumn).trim(), description: text.slice(descriptionColumn).trim() };
}

/** Claude Code's preview layout (AskUserQuestion with `preview`, 2.1.300)
 * prints no notes, and wraps a label too long for its column one column left
 * of where it started — under the space after `1.` — beside the panel:
 *
 *   ❯ 1. Full-screen library          ┌──────────────┐
 *       (Recommended)                 │ ┌──────────┐ │
 *     2. Keep the side drawer         │ │ Library  │ │
 *
 * Read as ordinary text, the wrap ended the run, `2.` started one of its own,
 * and the question reached the chat as nothing at all. Held to that shape:
 * text no more than a column short of the label's, the panel's frame beside
 * it. Returns the label's next words, or `null` when the line is not one. */
function readPanelWrap(text: string, labelColumn: number): string | null {
  const indent = text.length - text.trimStart().length;
  if (indent < labelColumn - 1) return null;
  const split = COLUMN_SPLIT.exec(text.slice(indent));
  if (!split) return null;
  if (!PANEL_COLUMN.test(text.slice(indent + split.index + split[0].length))) return null;
  const label = text.slice(indent, indent + split.index).trim();
  return PANEL_COLUMN.test(label) ? null : label;
}

/** Whether `next` continues the label on `above` rather than starting the
 * row's note under it: its first word would not have fit on `above` in a pane
 * `columns` wide. Unknown width reads every such line as a note, as before.
 * The last column counts as no room: Claude Code 2.1.325 wraps a word that
 * would have ended in it (2.1.323 still put it there), so at 60 columns
 * `… auto mode handles` / `these prompts for you` is one label. */
function wrapsLabel(above: string, next: string, columns?: number): boolean {
  if (!columns) return false;
  const word = next.trim().split(/\s/u)[0];
  return above.trimEnd().length + 1 + word.length >= columns;
}

/** Where the dialog's own text ends going up. A `/model` opened mid-turn is
 * drawn right under Claude Code's spinner (`✻ Wiggling… (12s · ↓ 2k tokens)`)
 * with no blank between them: read as text, the spinner became the heading —
 * a new one every tick, so every repaint looked like a new step. */
function dialogText(line: SelectLineLike): boolean {
  return !!line.text.trim() && !sessionRow(line.text);
}

/** The dialog's heading, read upwards from its first row: past the blank the
 * TUI leaves under the heading, then the contiguous block above it, of which
 * the first line is the heading and the rest its blurb. A dropped rule ends
 * the block like a blank: Claude Code 2.1.286 fences a permission prompt's
 * command in dashed rules (`╌╌╌`) with no blank before its question, and
 * without the stop the command and its description ran into the heading and
 * left the dialog untitled. */
function readTitle(lines: readonly SelectLineLike[], start: number): string | undefined {
  let index = start - 1;
  while (index >= 0 && !lines[index].text.trim()) index -= 1;
  const block: string[] = [];
  while (index >= 0 && dialogText(lines[index])) {
    block.unshift(lines[index].text.trim());
    if (block.length > HEADING_BLOCK) return undefined;
    if (lines[index].afterRule) break;
    index -= 1;
  }
  const title = block[0];
  if (!title || title.length > MAX_TITLE) return undefined;
  // A numbered row above the run belongs to some other list, not to a heading.
  if (RADIO_OPTION.test(title)) return undefined;
  return /\p{L}/u.test(title) ? title : undefined;
}

/** Blank-separated blocks above the rows that are the dialog's, rather than the
 * session's: the question itself, and the one block before it — in Claude
 * Code's permission dialog what is being approved (the file, the diff), in
 * Codex's the line that says why it is asking. */
const CONTEXT_BLOCKS = 2;
/** …and no more lines than a phone shows without pushing the rows off screen.
 * Unbounded, a session that has not been prompted yet put its whole startup
 * banner — version, model, directory, tips, warnings — above its first
 * question, and a mid-turn one repeated the answer the reader already has. */
const CONTEXT_LINES = 10;
/** …except the permission dialog's own block, which is what the rows approve.
 * Claude Code 2.1.287 draws it as one block — the tool (`Bash command`), the
 * description, the command fenced in dashed rules, why it asks, the auto-deny
 * countdown — and a long command ran it past `CONTEXT_LINES`: the phone showed
 * the command's last lines under no heading, its start cut off. */
const DIALOG_LINES = 40;

/** Where the dialog's own text starts, read upwards from its first row: the
 * question is the contiguous block directly above the rows, the context that
 * block and `CONTEXT_BLOCKS - 1` more, bounded by `CONTEXT_LINES` — or, for a
 * block ruled inside (`DIALOG_LINES`), by that. Both are `start` when nothing
 * but blanks sits above the rows. */
function readContext(lines: readonly SelectLineLike[], start: number): { question: number; context: number } {
  let index = start - 1;
  let context = start;
  let question = start;
  let taken = 0;
  let limit = CONTEXT_LINES;
  for (let block = 0; block < CONTEXT_BLOCKS && taken < limit; block += 1) {
    while (index >= 0 && !lines[index].text.trim()) index -= 1;
    // The spinner is the session's, not the dialog's: nothing above it is.
    if (index >= 0 && sessionRow(lines[index].text)) break;
    const top = index;
    if (block === 0) {
      while (index >= 0 && dialogText(lines[index]) && taken < CONTEXT_LINES) {
        context = index;
        taken += 1;
        index -= 1;
        // The question ends at a dropped rule, as its heading does
        // (`readTitle`): Claude Code 2.1.286 rules the diff of a file it asks
        // to write off from its question with no blank between, and read
        // through the rule, the diff's last lines became the question —
        // rejoined into prose.
        if (lines[index + 1].afterRule) break;
      }
      question = context;
      continue;
    }
    if (top < 0) break;
    let first = index;
    while (first > 0 && dialogText(lines[first - 1]) && top - first + 1 < DIALOG_LINES) first -= 1;
    // A rule inside the block is the dialog's own fence; one only over its top
    // line is just where the block began.
    // A block under a dashed rule is the dialog's fenced command, so the
    // dialog's block too, however long.
    let ruled = lines[first].afterFence === true;
    for (let line = first + 1; line <= top; line += 1) if (lines[line].afterRule) ruled = true;
    const room = ruled ? DIALOG_LINES : limit - taken;
    const from = Math.max(first, top - room + 1);
    if (from <= top) {
      context = from;
      taken += top - from + 1;
    }
    index = from - 1;
    // Claude Code 2.1.337 sets that fence off with blanks, so the fenced
    // command is a block of its own, and the walk stopped there: the block
    // above it (the tool, the description) is the same dialog's, so read on.
    if (from <= top && lines[from].afterFence) {
      block -= 1;
      limit = DIALOG_LINES;
      continue;
    }
    // Claude Code's tab row over an agent's question is the question's label,
    // not a block of context: what it labels is the agent's message above.
    if (from === top && readQuestionTabs(lines[top].text)) block -= 1;
  }
  const row = questionTabRow(lines, question);
  if (row !== null) return { question: row, context: Math.min(context, row) };
  return { question, context: fencedContext(lines, question, context) };
}

/** A transcript turn's mark (`● reply`, `> prompt`): above it is no dialog. */
const TURN_MARK = /^\s*[●⏺>❯]\s/u;

/**
 * Claude Code's tab row over an agent's question, read upwards from the top
 * of the block right over the rows. The question is everything under the row,
 * however many paragraphs: one of two (a sentence over a command) read as its
 * last paragraph only, and the row and the sentence landed in the context box,
 * unwrapped. Only inside the dialog: the walk ends at its top rule, a turn's
 * mark, the spinner or `DIALOG_LINES`.
 */
function questionTabRow(lines: readonly SelectLineLike[], question: number): number | null {
  if (lines[question]?.afterRule) return null;
  for (let index = question - 1; index >= 0 && question - index <= DIALOG_LINES; index -= 1) {
    const line = lines[index];
    if (!line.text.trim()) continue;
    // A row ending in Submit heads the review page, whose answers are a list
    // over its own question (`questionParts`' `reviewTabRow`).
    if (readQuestionTabs(line.text)) return questionTabsSubmit(line.text) ? null : index;
    if (line.afterRule || sessionRow(line.text) || TURN_MARK.test(line.text)) return null;
  }
  return null;
}

/** Where a block fenced off between two rules starts, when the question sits
 * right under the lower one. Claude Code 2.1.300's plan approval draws the
 * plan that way —
 *
 *     Here is Claude's plan:
 *     ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 *     Plan: Move the file list
 *
 *     1. Extract the data …
 *     2. Build the view …    ↓
 *     ────────────────────────
 *     Claude has written up a plan and is ready to execute. …
 *
 * — with blanks inside, so read block by block it was its last paragraph's
 * last lines: the phone showed a plan from the middle of item 1. This only
 * ever moves `context` up, to the upper rule, never down. */
function fencedContext(lines: readonly SelectLineLike[], question: number, context: number): number {
  if (!lines[question]?.afterRule) return context;
  for (let index = question - 1; index >= 0 && question - index <= DIALOG_LINES; index -= 1) {
    if (sessionRow(lines[index].text)) break;
    if (lines[index].afterRule) return Math.min(index, context);
  }
  return context;
}

function readRow(text: string, option: RegExp): ReadRow | null {
  const match = option.exec(text);
  if (!match) return null;
  const [, marker, digits, rest] = match;
  const columns = rest.split(COLUMN_SPLIT);
  const label = columns[0].trim();
  if (!label) return null;
  const beside = columns.slice(1).join(" · ").trim();
  const description = PANEL_COLUMN.test(beside) ? "" : beside;
  const split = description ? COLUMN_SPLIT.exec(rest) : null;
  return {
    marked: marker !== undefined && !EDGE.test(marker),
    edge: marker !== undefined && EDGE.test(marker),
    option: {
      number: Number(digits),
      label: label.slice(0, MAX_LABEL),
      description: description ? description.slice(0, MAX_DESCRIPTION) : undefined,
    },
    labelColumn: text.length - rest.length,
    numberColumn: match[0].indexOf(digits, marker?.length ?? 0),
    descriptionColumn: text.length - rest.length + (split ? split.index + split[0].length : 0),
  };
}

/**
 * The select dialog the session is showing right now, or `null` when the bottom
 * of the screen does not hold one in the recognized shape. `agentLabel` is the
 * tab's agent, which says whether `●` marks a row (`radioMarkerAgent`);
 * `columns` the pane's width, which tells a row's wrapped label from its note.
 */
export function readSelectPrompt(
  lines: readonly SelectLineLike[],
  agentLabel?: string,
  columns?: number,
): SelectPrompt | null {
  const dialog = readAgentDialog(lines, agentLabel, { title: readTitle, context: readContext });
  if (dialog) return dialog;
  const codex = /codex/iu.test(agentLabel ?? "");
  const option = radioMarkerAgent(agentLabel) ? RADIO_OPTION : OPTION;
  const hanglessWrap = HANGLESS_WRAP_AGENT.test(agentLabel ?? "");
  const flushWrap = codex || FLUSH_WRAP_AGENT.test(agentLabel ?? "");
  const first = Math.max(0, lines.length - SEARCH_WINDOW);
  type Run = {
    start: number;
    options: SelectOption[];
    marked: number[];
    labelColumn: number;
    numberColumn: number;
    column: number;
    edge: boolean;
    /** The `… +N` note right under the run, if any. */
    hidden?: number;
  };
  const runs: Run[] = [];
  let run: Run | undefined;
  /** The run a single blank row just ended, and how many blanks followed it. */
  let gapped: Run | undefined;
  let gap = 0;
  /** The index of the row right under a `↑ N more` row (`MORE_ROWS`): a run
   * starting there is a windowed slice. */
  let edgeAt: number | undefined;

  for (let index = first; index < lines.length; index += 1) {
    const text = lines[index].text;
    const moreRow = MORE_ROWS.exec(text);
    if (moreRow) {
      if (moreRow[1] === "↑") {
        edgeAt = index + 1;
      } else if (run) {
        run.hidden = Number(moreRow[2]);
        run.edge = true;
      }
      gapped = undefined;
      run = undefined;
      continue;
    }
    const underEdge = edgeAt === index;
    // A run is contiguous. A blank row or any other text ends it, so a numbered
    // list elsewhere on screen can never be glued onto the dialog's own rows —
    // save Codex's sign-in menu (0.164.0), which puts one blank row between
    // its rows: the next row resumes the run only if it is numbered on from it
    // at its column.
    if (!text.trim()) {
      if (run) {
        gapped = run;
        gap = 0;
      }
      gap += 1;
      run = undefined;
      continue;
    }
    const bridged = gapped && gap === 1 ? gapped : undefined;
    gapped = undefined;
    const tail = run?.options[run.options.length - 1];
    const action = tail && CHECKBOX_LABEL.test(tail.label) ? ACTION_ROW.exec(text) : null;
    if (run && action) {
      if (action[1]) run.marked.push(run.options.length);
      run.options.push({ index: run.options.length, number: UNNUMBERED, label: action[2] });
      continue;
    }
    const expander = readExpander(text);
    if (expander) {
      const { column } = expander;
      // Only the top of a windowed slice starts a run with one, and that row
      // always carries the window's `↑`: a highlight never sits on the top
      // row while rows lie above it.
      if (run ? column === run.numberColumn : expander.marker === "↑" || underEdge) {
        if (!run) {
          // Its number is the next row's, less half.
          run = { start: underEdge ? index - 1 : index, options: [], marked: [], labelColumn: column, numberColumn: column, column, edge: underEdge };
          runs.push(run);
        }
        const above = [...run.options].reverse().find(numberedRow);
        if (expander.marker && EDGE.test(expander.marker)) run.edge = true;
        else if (expander.marker) run.marked.push(run.options.length);
        run.options.push({ index: run.options.length, number: above ? above.number + 0.5 : Number.NaN, label: expander.label, expander: true });
        continue;
      }
    }
    const row = readRow(text, option);
    if (!run && bridged && row && row.labelColumn === bridged.labelColumn
      && row.option.number === bridged.options[bridged.options.length - 1].number + 1) run = bridged;
    const hidden = row ? null : HIDDEN_ROWS.exec(text);
    if (run && hidden) {
      run.hidden = Number(hidden[1]);
      run = undefined;
      continue;
    }
    if (!row) {
      const last = run?.options[run.options.length - 1];
      const panelWrap = run && last ? readPanelWrap(text, run.labelColumn) : null;
      if (panelWrap !== null && last) {
        last.label = `${last.label} ${panelWrap}`.slice(0, MAX_LABEL);
        continue;
      }
      const indent = text.length - text.trimStart().length;
      const hangless = hanglessWrap && run !== undefined && last !== undefined && !last.description
        && indent >= run.numberColumn && indent < run.labelColumn;
      const wrapped = last !== undefined && (!last.description || (flushWrap && indent === 0)) && wrapsLabel(lines[index - 1].text, text, columns);
      const flush = flushWrap && wrapped && indent === 0;
      const more = run ? readContinuation(text, flush ? 0 : hangless ? run.numberColumn : run.labelColumn, run.column, hangless || wrapped) : null;
      if (more && last) {
        if (flush && last.description) last.description = `${last.description} ${more.label}`.slice(0, MAX_DESCRIPTION);
        else if (more.label && !PANEL_COLUMN.test(more.label)) last.label = `${last.label} ${more.label}`.slice(0, MAX_LABEL);
        if (more.description && !PANEL_COLUMN.test(more.description)) {
          last.description = (last.description ? `${last.description} ${more.description}` : more.description)
            .slice(0, MAX_DESCRIPTION);
        }
        continue;
      }
      run = undefined;
      continue;
    }
    // Counted on from the last row that printed a number: `Submit` prints none.
    const numbered = run ? [...run.options].reverse().find(numberedRow) : undefined;
    // A slice whose top row is an expander learns its number from the row under it.
    const opened = run?.options.length === 1 && run.options[0].expander && Number.isNaN(run.options[0].number) ? run.options[0] : undefined;
    if (opened) opened.number = row.option.number - 0.5;
    const continues = run !== undefined
      && (opened !== undefined || (numbered !== undefined && row.option.number === numbered.number + 1))
      && run.options.length < MAX_OPTIONS;
    if (!continues || !run) {
      // A run starts at 1 — or wherever a windowed dialog's slice starts,
      // which the final check holds to the window's own marks.
      run = { start: underEdge ? index - 1 : index, options: [], marked: [], labelColumn: row.labelColumn, numberColumn: row.numberColumn, column: row.descriptionColumn, edge: underEdge };
      runs.push(run);
    }
    if (row.marked) run.marked.push(run.options.length);
    if (row.edge) run.edge = true;
    run.options.push({ index: run.options.length, ...row.option });
    run.labelColumn = row.labelColumn;
    run.numberColumn = row.numberColumn;
    run.column = row.descriptionColumn;
  }

  // The live dialog is the lowest one on screen; an earlier, scrolled-past
  // picker in the same session must not win.
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const candidate = runs[index];
    const windowed = candidate.hidden !== undefined || candidate.edge;
    const title = readTitle(lines, candidate.start);
    // Codex may clip the top of its model picker without a hidden-row note or
    // edge marker. Its heading and the caller's agent identify that slice.
    const codexModelSlice = codex && title?.startsWith("Select Model") === true;
    if (candidate.options[0].number !== 1 && !windowed && !codexModelSlice) continue;
    if (candidate.options.some((entry) => Number.isNaN(entry.number))) continue;
    // Read once: a dialog that draws it in the run has it among the rows.
    const chat = candidate.options.some((entry) => CHAT_ROW.test(entry.label)) ? null : readChatRow(lines, candidate.start);
    // Highlighted, it may be the one row marked.
    const marks = candidate.marked.length + (chat?.marked && candidate.marked.length === 0 ? 1 : 0);
    // Held by the input box's draft (2.1.339): no row is highlighted yet.
    const held = marks === 0 && draftFooterLast(lines, candidate.start);
    // A short pane's window draws one row between its `↑ N more` and `↓ N more`.
    if (candidate.options.length >= (windowed ? 1 : MIN_OPTIONS) && (marks === 1 || held)) {
      const rows = chat
        ? [...candidate.options, { index: candidate.options.length, number: chat.number, label: "Chat about this" }]
        : lines.some((line, at) => at > candidate.start && QUEUE_FOOTER.test(line.text))
        ? candidate.options.map((option) => option.label === "Other" ? { ...option, input: "queued" as const } : option)
        : candidate.options;
      const options = antigravityRows(rows, candidate.marked[0] ?? 0, lines.slice(candidate.start), agentLabel, UNNUMBERED);
      return {
        options,
        current: chat?.marked ? candidate.options.length : candidate.marked[0] ?? 0,
        ...(held ? { stash: true as const } : {}),
        title,
        start: candidate.start,
        ...readContext(lines, candidate.start),
        // Rows above the slice, as far as it can tell: the numbered ones. An
        // expander above it is not drawn, so `selectRowPosition` adds it.
        ...(candidate.hidden ? { hidden: candidate.hidden + Math.ceil(candidate.options[0].number) - 1 } : {}),
      };
    }
  }
  return readUnnumberedPrompt(lines, first, columns) ?? readToggleForm(lines, first);
}

/** The footer of Codex's queue picker (an async question): Enter on its empty
 * `Other` answers nothing, words typed there do (0.172.0). */
const QUEUE_FOOTER = /^\s*enter submit\s+\^\] skip\b/u;
/** The key hints a select dialog prints under its rows: Claude Code's
 * `Enter to select · ↑/↓ to navigate`, its `Enter to confirm`, Codex's
 * `Press enter to confirm`, Antigravity's `↑/↓ navigate · enter confirm`. The
 * input box's own hints name none of these. */
const DIALOG_FOOTER = /(?:↑↓\s+select|⇆\s+tab)\s+enter\s+(?:submit|confirm|toggle)\s+esc\s+dismiss|enter\s+choose\s+(?:tab\s+next\s+)?esc\s+dismiss|⇆\s+select\s+enter\s+confirm|\benter to (?:select|confirm|submit)\b|↑\s*\/?\s*↓\s+to\s+(?:navigate|move|select)\b|^\s*↑\/↓\s+navigate\s+·/iu;
/** Non-blank lines from the bottom the footer may sit above: a status line or
 * two the CLI keeps drawing under a dialog. */
const FOOTER_REACH = 4;
/** Claude Code 2.1.339's footer under a dialog the input box's draft holds.
 * Either half is enough: a line that opens with the first or ends with the
 * second. */
const DRAFT_FOOTER_START = /^\s*Send or clear your message to answer\b/iu;
const DRAFT_FOOTER_END = /·\s*ctrl\+s to stash\s*$/iu;
const isDraftFooter = (text: string) => DRAFT_FOOTER_START.test(text) || DRAFT_FOOTER_END.test(text);
/** The input frame under such a footer is a rule, the draft (one row per
 * wrapped line), a rule and the mode row: the footer sits this far up. */
const DRAFT_REACH = 12;

/** Ctrl+S: Claude Code's stash of the input box's draft. */
export const STASH_KEY = "\u0013";
/** How long Claude Code ignores keys after Ctrl+S (2.1.345 over tmux, the
 * app's key pacing: keys 80 and 250 ms behind it were lost, 400, 500 and 600
 * ms landed): the next write waits well past that. */
export const STASH_SETTLE_MS = 900;

/** Whether `lines` end in the footer of a dialog held by the input box's
 * draft (`isDraftFooter`), looking past the input frame drawn under it. */
export function draftHoldsDialog(lines: readonly { text: string }[], reach = DRAFT_REACH): boolean {
  let seen = 0;
  for (let index = lines.length - 1; index >= 0 && seen < reach; index -= 1) {
    const text = lines[index].text;
    if (!text.trim()) continue;
    if (isDraftFooter(text)) return true;
    seen += 1;
  }
  return false;
}

/** Whether the last non-blank row below `start` is that footer: the dialog is
 * the screen's end, as the reader cuts it above the input frame. A sentence in
 * the output that ends in the same words is not one. */
function draftFooterLast(lines: readonly { text: string }[], start: number): boolean {
  let index = lines.length - 1;
  while (index > start && !lines[index].text.trim()) index -= 1;
  return index > start && isDraftFooter(lines[index].text);
}

/** `keys` as they answer `prompt`: Ctrl+S first on a dialog the draft holds. */
export function stashFirst(prompt: Pick<SelectPrompt, "stash"> | null | undefined, keys: string[]): string[] {
  return prompt?.stash && keys.length > 0 ? [STASH_KEY, ...keys] : keys;
}

/** Whether the bottom of the screen holds a select dialog's footer — a dialog
 * is waiting on an answer, whether or not `readSelectPrompt` could read its
 * rows. A reader that could not is to send the reader to the screen, never to
 * show nothing. */
export function dialogFooterShown(lines: readonly { text: string }[]): boolean {
  if (draftHoldsDialog(lines)) return true;
  let seen = 0;
  for (let index = lines.length - 1; index >= 0 && seen < FOOTER_REACH; index -= 1) {
    const text = lines[index].text;
    if (!text.trim()) continue;
    if (DIALOG_FOOTER.test(text)) return true;
    seen += 1;
  }
  return false;
}

/** The highlighted row of a list that prints no numbers. No `>`: without a
 * number beside it, that is a quote far more often than a highlight. */
const UNNUMBERED_MARK = /^\s*[❯▸▶›→]\s+(\S.*)$/u;
/** Claude Code's footer under a dialog it answers with Enter. 2.1.341 draws
 * its dialogs' key hints in lower case (`enter to confirm · esc to cancel`). */
const CONFIRM_FOOTER = /^\s*Enter to confirm\b/iu;
/** The tick Claude Code's theme picker puts on the theme in use: `❯ ✓ Dark mode`. */
const CURRENT_TICK = /^[✓✔]\s+/u;
/** A first-run screen that only waits for Enter: Claude Code's
 * `Press Enter to continue…`, Codex's `Press enter to continue`. */
const PRESS_ENTER = /^\s*Press\s+enter\s+to\s+(continue|proceed|exit)\b[.…]*\s*$/iu;

/**
 * Claude Code's select dialog without numbers — the folder-trust question
 * 2.1.295 asks before a session starts in a folder not yet trusted:
 *
 *     ────────────────────────────
 *      Accessing workspace:
 *      …
 *      Security guide
 *
 *      ❯ No, exit
 *        Yes, I trust this folder
 *
 *      Enter to confirm · Esc to cancel
 *
 * Rows without numbers are any indented text, so this is held to the shape
 * whole: the `Enter to confirm` footer under the run with only blanks between,
 * every row at one label column, exactly one highlight. The rows are numbered
 * here from 1, in screen order — callers key and show rows by number. A dialog
 * ruled off above its rows (this one is drawn full screen under a rule) is its
 * own question, read whole from the rule down; anything else is read as
 * `readSelectPrompt`'s are.
 */
function readUnnumberedPrompt(lines: readonly SelectLineLike[], first: number, columns?: number): SelectPrompt | null {
  // The footer is the last thing on screen: such a dialog replaces the input
  // box, so one scrolled past above it is no longer waiting.
  let footer = lines.length - 1;
  while (footer >= first && !lines[footer].text.trim()) footer -= 1;
  if (footer < first || !CONFIRM_FOOTER.test(lines[footer].text)) return null;
  let end = footer - 1;
  while (end >= first && !lines[end].text.trim()) end -= 1;
  if (end < first) return null;
  return readUnnumberedRun(lines, first, end, columns, true);
}

/** Claude Code's footer under a form of settings (2.1.33x's "Teach auto mode
 * about your environment?"): Space changes the highlighted setting, Enter on
 * the action row under them goes on. */
const TOGGLE_FOOTER = /^\s*↑\s*\/?\s*↓\s+to\s+navigate\s+·\s+Space\s+to\s+toggle\b/iu;

/**
 * A form of settings Claude Code draws in place of its input box:
 *
 *      Teach auto mode about your environment?
 *
 *      Claude Code reads this project, …
 *
 *        How you use Claude here     Mixed
 *        Also scan shell history     on
 *      ❯ Also scan your other repos  off
 *
 *        Continue
 *
 *      ↑/↓ to navigate · Space to toggle · Esc to cancel
 *
 * Read as a list, its settings were answers and `Continue` — the one way on —
 * was lost under the blank: a click sent Enter on a setting, and the prompt
 * typed before it stayed behind the form. Here a row with a value is a
 * setting the walk then Space changes (`toggle`, the value its
 * `description`); one without is an action the walk then Enter takes. The
 * rows, blanks between them skipped, share one label column; one is
 * highlighted.
 */
function readToggleForm(lines: readonly SelectLineLike[], first: number): SelectPrompt | null {
  let footer = lines.length - 1;
  while (footer >= first && !lines[footer].text.trim()) footer -= 1;
  if (footer < first || !TOGGLE_FOOTER.test(lines[footer].text)) return null;
  const rows: number[] = [];
  let column = -1;
  for (let index = footer - 1; index >= first; index -= 1) {
    const text = lines[index].text;
    if (!text.trim()) continue;
    const at = unnumberedLabelAt(text);
    if (column < 0) column = at;
    if (at !== column || lines[index].frameText) break;
    rows.unshift(index);
    if (rows.length > MAX_OPTIONS) return null;
  }
  if (rows.length < MIN_OPTIONS) return null;
  const marks = rows.filter((index) => UNNUMBERED_MARK.test(lines[index].text));
  if (marks.length !== 1) return null;
  const current = rows.indexOf(marks[0]);
  const options: SelectOption[] = rows.map((row, index) => {
    const text = lines[row].text;
    const rest = UNNUMBERED_MARK.exec(text)?.[1] ?? text.trimStart();
    const [label, ...beside] = rest.split(COLUMN_SPLIT);
    const value = beside.join(" · ").trim();
    const walk = selectMoveKeys(current, index);
    return {
      index,
      number: index + 1,
      label: label.trim().slice(0, MAX_LABEL),
      ...(value ? { description: value.slice(0, MAX_DESCRIPTION), toggle: true as const, keys: [...walk, " "] } : { keys: [...walk, "\r"] }),
    };
  });
  if (!options.some((option) => option.toggle)) return null;
  const start = rows[0];
  return { options, current, title: readTitle(lines, start), start, ...readContext(lines, start) };
}

/** Where a row of an unnumbered list starts its label, past the highlight and
 * the current-value tick if it carries them: Claude Code's theme picker lines
 * `❯ ✔ Dark mode` up with `    Light mode`. */
function unnumberedLabelAt(text: string): number {
  return text.length - (UNNUMBERED_MARK.exec(text)?.[1] ?? text.trimStart()).replace(CURRENT_TICK, "").length;
}

/** The unnumbered dialog whose last row is `lines[end]`: the rows above it at
 * its label column, exactly one highlighted (`readUnnumberedPrompt`). With
 * `ruled`, a rule above the rows opens its question; a footerless list
 * (`readStrayDialog`) is read without, since a first-run screen's logo is
 * drawn in the block characters a rule is made of. */
function readUnnumberedRun(lines: readonly SelectLineLike[], first: number, end: number, columns?: number, ruled = false): SelectPrompt | null {
  // The run is the rows at the bottom row's column; a line at another one —
  // the question, drawn with no blank under it — is where it starts.
  const labelColumn = unnumberedLabelAt(lines[end].text);
  let start = end;
  while (start > first && lines[start - 1].text.trim() && unnumberedLabelAt(lines[start - 1].text) === labelColumn) start -= 1;
  if (end - start + 1 > MAX_OPTIONS * 2) return null;

  const options: SelectOption[] = [];
  let current = -1;
  let above = "";
  for (let index = start; index <= end; index += 1) {
    const text = lines[index].text;
    if (OPTION.test(text) || RADIO_OPTION.test(text)) return null;
    const marked = UNNUMBERED_MARK.exec(text);
    // A tick before the label is the setting in force, not part of its name.
    const rest = (marked ? marked[1] : text.trimStart()).replace(CURRENT_TICK, "");
    const last = options[options.length - 1];
    if (!marked && last && !last.description && wrapsLabel(above, text, columns)) {
      last.label = `${last.label} ${rest.trim()}`.slice(0, MAX_LABEL);
    } else {
      if (marked) {
        if (current >= 0) return null;
        current = options.length;
      }
      const [label, ...beside] = rest.split(COLUMN_SPLIT);
      const description = beside.join(" · ").trim();
      options.push({
        index: options.length,
        number: options.length + 1,
        label: label.trim().slice(0, MAX_LABEL),
        ...(description && !PANEL_COLUMN.test(description) ? { description: description.slice(0, MAX_DESCRIPTION) } : {}),
      });
    }
    above = text;
  }
  if (current < 0 || options.length < MIN_OPTIONS || options.length > MAX_OPTIONS) return null;

  let rule = -1;
  for (let index = start - 1; ruled && index >= 0 && start - index <= DIALOG_LINES; index -= 1) {
    if (sessionRow(lines[index].text)) break;
    if (lines[index].afterRule) {
      rule = index;
      break;
    }
  }
  if (rule < 0) return { options, current, title: readTitle(lines, start), start, ...readContext(lines, start) };
  const heading = lines[rule].text.trim();
  return {
    options,
    current,
    title: heading && heading.length <= MAX_TITLE ? heading : undefined,
    start,
    question: rule,
    context: rule,
  };
}

/** A first-run page's own key hints: Codex's API-key page ends in `Press
 * enter to save` / `Press esc to go back`, Claude Code's notes in `Press Enter
 * to continue…`. No input box prints these. */
const PRESS_HINT = /^\s*Press\s+(?:enter|esc|any key)\s+to\b/iu;

/** Whether the bottom of the screen is a page that names its keys
 * (`PRESS_HINT`): its `> Use your own OpenAI API key` heading is no input line,
 * and what it draws is for the chat to show, not to drop as the box's frame. */
export function pressHintShown(lines: readonly { text: string }[]): boolean {
  let seen = 0;
  for (let index = lines.length - 1; index >= 0 && seen < FOOTER_REACH; index -= 1) {
    const text = lines[index].text;
    if (!text.trim()) continue;
    if (PRESS_HINT.test(text)) return true;
    seen += 1;
  }
  return false;
}

/**
 * A dialog a CLI draws in place of its input box with no footer that names
 * its keys — what a first run asks before a session can start. Claude Code's
 * theme picker (2.1.309) is a highlighted list with a preview drawn under it:
 *
 *      Choose the text style that looks best with your terminal
 *      To change this later, run /theme
 *
 *        Auto (match terminal)
 *      ❯ ✓ Dark mode
 *        Light mode
 *
 *      ──────────────────────
 *       function greet …
 *
 * and its security notes, like Codex's, end in `Press Enter to continue`.
 * Without a footer an indented run with one `❯` is as likely a quote, so only
 * a caller that found no input box on screen asks (`readReaderLive`, the
 * phone's `liveQuestion`): there nothing else can be waiting. The list is the
 * lowest highlighted run, held to `readUnnumberedPrompt`'s shape; a screen
 * that only waits for Enter is a one-row dialog of the CLI's own word.
 */
export function readStrayDialog(lines: readonly SelectLineLike[], columns?: number): SelectPrompt | null {
  const first = Math.max(0, lines.length - SEARCH_WINDOW);
  let bottom = lines.length - 1;
  while (bottom >= first && !lines[bottom].text.trim()) bottom -= 1;
  if (bottom < first) return null;
  const enter = PRESS_ENTER.exec(lines[bottom].text);
  // Under a list, Enter picks its highlighted row (Codex's sign-in menu ends
  // in the same words): that is a list no reader here could place. Claude
  // Code's notes are a numbered list of their own: only a highlight counts.
  const listed = lines.slice(first, bottom).some((line) => UNNUMBERED_MARK.test(line.text) || OPTION.exec(line.text)?.[1] !== undefined);
  if (enter && !listed) {
    const word = enter[1].toLowerCase();
    return {
      options: [{ index: 0, number: 1, label: word.charAt(0).toUpperCase() + word.slice(1), keys: ["\r"] }],
      current: 0,
      title: readTitle(lines, bottom),
      start: bottom,
      ...readContext(lines, bottom),
    };
  }
  for (let index = bottom; index >= first; index -= 1) {
    if (!UNNUMBERED_MARK.test(lines[index].text)) continue;
    const column = unnumberedLabelAt(lines[index].text);
    let end = index;
    while (end + 1 < lines.length && lines[end + 1].text.trim() && unnumberedLabelAt(lines[end + 1].text) === column) end += 1;
    return readUnnumberedRun(lines, first, end, columns);
  }
  return null;
}

/** Whether `lines[index]` is the highlighted row of a list `readStrayDialog`
 * reads. Its `❯` is the input line's too, but Claude Code draws that line
 * under a rule, with the box's lower rule under its draft; a list's
 * highlighted row sits under a row of its own, or its run ends in a blank.
 * The rule may carry the session's name (`──── MyProject ─`, 2.1.310),
 * which `readableScreen` keeps as a row of its own (`frameText`): a draft
 * under it whose last line is empty read as a closed list, and the chat lost
 * the input box. */
export function isStrayListRow(lines: readonly SelectLineLike[], index: number): boolean {
  const text = lines[index].text;
  if (lines[index].afterRule || (index > 0 && lines[index - 1].frameText) || !/^\s*❯\s/u.test(text)) return false;
  const column = unnumberedLabelAt(text);
  let end = index;
  while (end + 1 < lines.length && lines[end + 1].text.trim() && !lines[end + 1].afterRule && unnumberedLabelAt(lines[end + 1].text) === column) end += 1;
  const above = index > 0 ? lines[index - 1].text : "";
  const sibling = above.trim() !== "" && unnumberedLabelAt(above) === column;
  const closed = end > index && end + 1 < lines.length && !lines[end + 1].text.trim();
  if (!sibling && !closed) return false;
  const prompt = readUnnumberedRun(lines, Math.max(0, lines.length - SEARCH_WINDOW), end);
  return prompt !== null && prompt.start + prompt.current === index;
}

const CODEX_HOOKS_HEADING = /^\s*Hooks\s*$/u;
const CODEX_HOOKS_TABLE = /^\s*Event\s{2,}Installed\s{2,}Active\b/u;
/** The page's footer: `t trust all · enter review · esc close` while hooks
 * wait on a verdict, `enter details · esc close` once none does. */
const CODEX_HOOKS_FOOTER = /^\s*(?:t (trust all)\s*·\s*)?enter (?:review|details)\s*·\s*esc (close)\s*$/u;

/**
 * Codex's hooks page (0.163.0–0.166.0): what `Review hooks` on its startup "Hooks need
 * review" menu opens, and `/hooks`. A table of hook events under its heading,
 * its highlight on an event row, its answers in the footer:
 *
 *     Hooks
 *     Lifecycle hooks from config and enabled plugins.
 *
 *     ⚠ 5 hooks need review before they can run.
 *
 *     Event                 Installed   Active      Review      Description
 *
 *     PreToolUse            0           0           0           Before a tool executes
 *   › PostToolUse           1           0           1           After a tool executes
 *     …
 *
 *     t trust all · enter review · esc close
 *
 * It has no numbered rows, so a reader showed nothing while the session
 * waited on it — and from the chat the startup menu's first row, a click away
 * from its `Trust all and continue`, lands here. Read as a dialog of the
 * footer's own answers: `t` trusts every hook and `esc` then closes the page
 * (where `Trust all and continue` would have got to), or `esc` alone. `enter`
 * opens one event's hooks, a page further down that this does not follow.
 * Codex tabs only; the whole screen, since the page replaces the input box
 * and its `›` row reads as one.
 */
export function readCodexHooksPage(lines: readonly SelectLineLike[], agentLabel?: string): SelectPrompt | null {
  if (!/codex/iu.test(agentLabel ?? "")) return null;
  let footer = lines.length - 1;
  while (footer >= 0 && !lines[footer].text.trim()) footer -= 1;
  // A hook's detail page offers trust for its config path rather than
  // the overview's trust-all action. Only accept Codex's own footer and a
  // hook heading; prose mentioning these keys is never an approval prompt.
  const detail = footer >= 0 ? /^\s*t (trust (?:this )?path)\s*·\s*esc (back|close)\s*$/iu.exec(lines[footer].text) : null;
  if (detail) {
    const heading = lines.findIndex((line) => /^\s*(?:Hooks?|(?:SessionStart|PreToolUse|PostToolUse|Stop)\b.*)\s*$/u.test(line.text));
    if (heading < 0 || footer - heading > DIALOG_LINES) return null;
    return {
      options: [
        { index: 0, number: 1, label: detail[1], keys: ["t"] },
        { index: 1, number: 2, label: detail[2], keys: ["\u001b"] },
      ],
      current: 0, title: lines[heading].text.trim(), start: footer, question: heading, context: heading,
    };
  }
  const keys = footer >= 0 ? CODEX_HOOKS_FOOTER.exec(lines[footer].text) : null;
  if (!keys) return null;
  let heading = -1;
  let table = -1;
  for (let index = footer - 1; index >= 0 && footer - index <= DIALOG_LINES; index -= 1) {
    if (table < 0 && CODEX_HOOKS_TABLE.test(lines[index].text)) table = index;
    if (table >= 0 && CODEX_HOOKS_HEADING.test(lines[index].text)) {
      heading = index;
      break;
    }
  }
  if (heading < 0) return null;
  // The rows are the footer's own words, as the CLI printed them.
  const [, trustAll, close] = keys;
  const rows = trustAll ? [{ label: trustAll, keys: ["t", "\u001b"] }, { label: close, keys: ["\u001b"] }] : [{ label: close, keys: ["\u001b"] }];
  const options = rows.map((row, index): SelectOption => ({
    index,
    number: index + 1,
    label: row.label.charAt(0).toUpperCase() + row.label.slice(1),
    keys: row.keys,
  }));
  return { options, current: 0, title: lines[heading].text.trim(), start: table, question: heading, context: heading };
}

const AUTO_MODE_HEADING = /^\s*Auto mode can['’]t check actions\b/u;
/** Its footer, wraps undone: `enter to stay in auto mode · shift+tab to leave
 * for accept edits mode and stop · esc to cancel`. */
const AUTO_MODE_FOOTER = /^enter to (stay in auto mode)\b.*·\s*esc to (cancel)$/iu;
/** Rows that footer takes at phone width. */
const AUTO_MODE_FOOTER_LINES = 6;

/**
 * Claude Code's screen for a tool call auto mode has no safety check for (a
 * gateway or a local model answers instead of the server; captured on 2.1.351
 * at 110, 60 and 42 columns, 2.1.348 draws the same):
 *
 *     ────────────────────────────
 *       Auto mode can't check actions in this session
 *
 *       Auto mode's safety check runs on the server. …
 *
 *       enter to stay in auto mode · shift+tab to leave for accept edits mode and stop · esc to cancel
 *
 * It has no rows, so a reader showed nothing while the session waited. Read as
 * a dialog of two of its footer's answers: Enter stays, and Claude then asks
 * for each such action; Esc cancels this one. The third, Shift+Tab, is left to
 * the terminal on purpose: by the screen's own words that mode runs commands
 * with no safety check, not a choice to make with one tap.
 */
export function readClaudeAutoModePage(lines: readonly SelectLineLike[], agentLabel?: string): SelectPrompt | null {
  if (agentFamily(agentLabel ?? "") !== "claude") return null;
  let end = lines.length - 1;
  while (end >= 0 && !lines[end].text.trim()) end -= 1;
  let start = end;
  while (start > 0 && end - start < AUTO_MODE_FOOTER_LINES && lines[start - 1].text.trim()) start -= 1;
  if (start < 1) return null;
  const footer = AUTO_MODE_FOOTER.exec(lines.slice(start, end + 1).map((line) => line.text.trim()).join(" "));
  if (!footer) return null;
  let heading = start - 1;
  while (heading >= 0 && start - heading <= DIALOG_LINES && !AUTO_MODE_HEADING.test(lines[heading].text)) heading -= 1;
  if (heading < 0 || start - heading > DIALOG_LINES) return null;
  const options = [{ label: footer[1], keys: ["\r"] }, { label: footer[2], keys: ["\u001b"] }].map((row, index): SelectOption => ({
    index,
    number: index + 1,
    label: row.label.charAt(0).toUpperCase() + row.label.slice(1),
    keys: row.keys,
  }));
  return {
    options, current: 0, title: lines[heading].text.trim(), start, question: heading, context: heading,
    untested: "agents.claude.autoModeCheck",
  };
}

/** What the list on screen *is*, as opposed to where its highlight sits: the
 * heading and the rows. A caller that answered a dialog compares this to tell
 * the list it answered — still painted while the TUI catches up — from the
 * next step of a multi-step one, drawn in the same place. */
export function selectSignature(prompt: SelectPrompt): string {
  // A toggled setting is the same row with a new value: a new step, so a card
  // held on the answered one takes the next click. So is a box ticked.
  return [prompt.title ?? "", ...prompt.options.map((option) => `${option.number}. ${option.label}${option.toggle ? ` = ${option.description ?? ""}` : ""}${option.ticked === undefined ? "" : option.ticked ? " [x]" : " [ ]"}`)].join("\n");
}

/** Whether the list on screen is a slice of `step` — the same heading, and
 * every row they both hold carries the same label — rather than the next step
 * of a multi-step dialog drawn in the same place.
 *
 * `walking`: only arrow keys went since `step` was read, and arrows move a
 * highlight without leaving the list, so a slice sharing no row with it is
 * still the same list — the window just moved further than one frame shows. */
export function sameSelectStep(step: SelectStep, prompt: SelectPrompt, walking = false): boolean {
  if ((step.title ?? "") !== (prompt.title ?? "")) return false;
  const known = new Map(step.options.map((option) => [option.number, option.label]));
  let shared = 0;
  for (const option of prompt.options) {
    const label = known.get(option.number);
    if (label === undefined) continue;
    if (label !== option.label) return false;
    shared += 1;
  }
  return shared > 0 || walking;
}

/** `step` with the rows `prompt` adds — or, when the list on screen is not a
 * slice of it (`sameSelectStep`), the step `prompt` starts. Returns `step`
 * itself when the screen shows nothing it did not hold, so a caller keeping it
 * in state does not re-render on every repaint. */
export function mergeSelectRows(step: SelectStep | null, prompt: SelectPrompt, walking = false): SelectStep {
  if (!step || !sameSelectStep(step, prompt, walking)) {
    return { title: prompt.title, options: prompt.options.map((option, index) => ({ ...option, index })) };
  }
  const rows = new Map(step.options.map((option) => [option.number, option]));
  let added = false;
  for (const option of prompt.options) {
    if (rows.has(option.number)) continue;
    rows.set(option.number, option);
    added = true;
  }
  if (!added) return step;
  const options = [...rows.values()]
    .sort((a, b) => a.number - b.number)
    .map((option, index) => ({ ...option, index }));
  return { title: step.title, options };
}

/** Where the row printed `number` sits in its dialog, counted from 1 — what
 * the arrow keys walk: its number, plus one for each expander above it
 * (`EXPANDER_ROW`) among `expanders`' numbers. Without one, the number. */
function rowPosition(expanders: ReadonlySet<number>, number: number): number {
  let above = 0;
  for (const at of expanders) if (at < number) above += 1;
  return Math.ceil(number) + above;
}

function expandersOf(...lists: (readonly SelectOption[])[]): Set<number> {
  return new Set(lists.flat().filter((option) => option.expander).map((option) => option.number));
}

/** Where `step`'s row printed `number` sits for the arrow keys (`rowPosition`),
 * counting the expanders `step` has seen. Walks go by this, not by number. */
export function selectRowPosition(step: SelectStep, number: number): number {
  return rowPosition(expandersOf(step.options), number);
}

/** How many rows the windowed dialog `prompt` has, positions the walk can reach. */
function selectRowCount(expanders: ReadonlySet<number>, prompt: SelectPrompt): number {
  const first = prompt.options[0].number;
  const below = (prompt.hidden ?? 0) - (Math.ceil(first) - 1);
  return rowPosition(expanders, first) - 1 + prompt.options.length + below;
}

/** The first row a windowed dialog has that `step` has not seen, by its
 * position (`selectRowPosition`) — where to walk the highlight next to make
 * the dialog draw it — or `undefined` once every row is known. */
export function missingSelectRow(step: SelectStep, prompt: SelectPrompt): number | undefined {
  const expanders = expandersOf(step.options, prompt.options);
  const seen = new Set(step.options.map((option) => rowPosition(expanders, option.number)));
  // A clipped first row already tells us its printed number, even when the
  // picker gives no count of hidden rows. Walk up to collect it for the sheet.
  for (let at = 1; at < rowPosition(expanders, prompt.options[0].number); at += 1) {
    if (!seen.has(at)) return at;
  }
  if (!prompt.hidden) return undefined;
  const total = selectRowCount(expanders, prompt);
  for (let at = 1; at <= total; at += 1) if (!seen.has(at)) return at;
  return undefined;
}

/** Where to walk the highlight to reveal what `step` has not seen, by
 * position: all the way to the farthest unseen row on one side, in one run of
 * arrows — the rows between are drawn on the way. Walked half a window per
 * round trip instead, Claude Code's three-row window (2.1.317, thirteen
 * models) took a dozen trips across the phone's link before the sheet listed
 * every model.
 *
 * Above the window first, then below it. The frames the walk lands on need
 * not share a row with `step`: the caller merges them as one list while it
 * walks (`mergeSelectRows`'s `walking`). A row a coalesced frame skipped is
 * still unseen afterwards, and the next walk goes back for it. */
export function revealSelectRow(step: SelectStep, prompt: SelectPrompt): number | undefined {
  const missing = missingSelectRow(step, prompt);
  if (missing === undefined) return undefined;
  const expanders = expandersOf(step.options, prompt.options);
  const first = rowPosition(expanders, prompt.options[0].number);
  if (missing < first) return missing;
  const seen = new Set(step.options.map((option) => rowPosition(expanders, option.number)));
  const last = rowPosition(expanders, prompt.options[prompt.options.length - 1].number);
  const total = Math.max(last, selectRowCount(expanders, prompt));
  for (let at = total; at > missing; at -= 1) if (!seen.has(at)) return at;
  return missing;
}

/** The keystrokes that move a dialog's highlight from `current` to `target` and
 * accept it — the same keys the on-screen arrow row sends, so a tapped row is
 * answered exactly as a walked one. */
export function selectKeys(current: number, target: number): string[] {
  return [...selectMoveKeys(current, target), "\r"];
}

/** The keystrokes that answer `prompt` with `option`: the row's own keys when
 * the page names them (`SelectOption.keys`), else the walk to it. */
export function answerRowKeys(prompt: SelectPrompt, option: SelectOption): string[] {
  return stashFirst(prompt, option.keys ? [...option.keys] : selectKeys(prompt.current, option.index));
}

/** Claude Code's free-text row under an agent's question (AskUserQuestion,
 * 2.1.287): `4. Type something.`, or `4. [ ] Type something` on a multi-select
 * one; `Type something else` since 2.1.339. It is a text field, not a choice — Enter on it while empty answers
 * nothing — so a phone tapping it has to be asked for the words. Once typed,
 * the row prints them in place of this placeholder. */
const FREE_TEXT = /^(?:\[[^\]]\]\s+)?Type something(?: else)?\.?$/u;

/** Whether `option` is the question's free-text row (`FREE_TEXT`). */
export function freeTextRow(option: SelectOption): boolean {
  return option.input !== undefined || FREE_TEXT.test(option.label);
}

/** The row a digit answers on a question: the option the dialog printed with
 * number `n`, else the nth row when the dialog numbers none. Null when there is
 * none (the legend then says so). A keyboard's 1-9, like the desktop's. */
export function optionForDigit(prompt: SelectPrompt, n: number): SelectOption | null {
  if (prompt.options.some((option) => option.number !== UNNUMBERED)) {
    return prompt.options.find((option) => option.number === n) ?? null;
  }
  return prompt.options[n - 1] ?? null;
}

/** The writes that answer a question's free-text row with `text`: walk the
 * highlight onto it — which focuses its field — type the words as one line,
 * and accept. Not on a multi-select question: typing there ticks the row's box
 * by itself and Enter would untick it, so its Submit row still sends it. */
export function freeTextWrites(current: number, option: SelectOption, text: string, stash = false): string[] {
  const line = text.replace(/\s+/gu, " ").trim();
  if (!line) return [];
  if (stash) return stashFirst({ stash: true }, freeTextWrites(current, option, text));
  // Antigravity's `Write-in...`: Enter opens `Your answer:`, Enter sends it.
  if (option.input === "write-in") return [...selectKeys(current, option.index), line, "\r"];
  if (option.input === "opencode") {
    // Enter (or the number shortcut) opens the editor. Clear a previous
    // answer only when one is shown: Ctrl+U on an empty editor closes it.
    // Enter saves the words, also on multi-select questions.
    const open = option.keys ?? selectKeys(current, option.index);
    // A selected multi-select custom row first unticks; selecting it again
    // opens its editor. The previous words remain as the editor's value.
    const reopen = /^\[[✓xX]\]\s/u.test(option.label) && option.description;
    return [...open, ...(reopen ? (option.keys ?? ["\r"]) : []), ...(option.description ? ["\u0015"] : []), line, "\r"];
  }
  // A row holding earlier words: Ctrl+E then Ctrl+U empty its one-line field
  // (the caret may sit anywhere in it) before the new words go in.
  const clear = option.input === "typed" ? ["\u0005", "\u0015"] : [];
  const writes = [...selectMoveKeys(current, option.index), ...clear, line];
  return CHECKBOX_LABEL.test(option.label) ? writes : [...writes, "\r"];
}

/** The arrow keys alone: the highlight moves, nothing is accepted. */
export function selectMoveKeys(current: number, target: number): string[] {
  const distance = Math.abs(target - current);
  const key = target > current ? "\u001b[B" : "\u001b[A";
  return Array.from({ length: distance }, () => key);
}

/** One question of Claude Code's question dialog, as its tab row names it. */
export interface QuestionTab {
  label: string;
  answered: boolean;
}

// A chip's text is `[\s\S]*?`, not `.*?`: `.` stops at a line terminator that
// the separators' `\s` spans, and on a row holding one (a printed U+2028)
// these patterns backtracked exponentially (CodeQL js/redos). With any
// character allowed a row that starts like one always matches, so nothing is
// retried; on rows without a terminator the captures are the same.
const TAB_ROW = /^\s*(?:←\s+)?((?:[☐☒☑✔✓]\s+\S[\s\S]*?)(?:\s{2,}[☐☒☑✔✓]\s+\S[\s\S]*?)*)(?:\s+→)?\s*$/u;
const TAB = /^([☐☒☑✔✓])\s+(\S.*)$/u;
// 2.1.339 redrew the row as `Ask  Colours ✔   Layout   Submit`: a lead word,
// each header bare and a ✔ behind it once answered, `Submit` last.
const ASK_TAB_ROW = /^\s*Ask\s{2,}(\S[\s\S]*)$/u;
const ASK_TAB_ANSWERED = /\s+[✔✓]$/u;
// A question asked alone has no steps: `Ask · Pick`.
const ASK_ONE_ROW = /^\s*Ask\s+·\s+(\S[\s\S]*)$/u;

/** The tab row Claude Code draws over the question an agent asks
 * (`AskUserQuestion`): each question's short header behind a box —
 * `☐ Push scope`, or `← ☒ Scope  ☐ Tag  ✔ Submit →` when it asks several —
 * which lands at the bottom of the screen above the question as a bare row of
 * checkboxes. It is the question's label, so a caller shows it as one; the
 * `Submit` step is navigation, not a question, and is left out.
 *
 * At least one `☐`/`☒` has to be there: a lone `✔ Done` line is somebody's
 * sentence, not this row. */
export function readQuestionTabs(text: string): QuestionTab[] | null {
  const ask = readAskTabs(text);
  if (ask) return ask;
  const row = TAB_ROW.exec(text);
  if (!row || !/[☐☒]/u.test(row[1])) return readGeminiTabs(text);
  const tabs: QuestionTab[] = [];
  for (const part of row[1].split(/\s{2,}/u)) {
    const tab = TAB.exec(part);
    if (!tab) return null;
    if (tab[2] === "Submit" && (tab[1] === "✔" || tab[1] === "✓")) continue;
    tabs.push({ label: tab[2], answered: tab[1] !== "☐" });
  }
  return tabs.length > 0 ? tabs : null;
}

/** 2.1.339's tab row (`ASK_TAB_ROW`): at least one header, then a bare `Submit`;
 * or `Ask · Pick` for a question asked alone (`ASK_ONE_ROW`), which has no Submit step. */
function readAskTabs(text: string): QuestionTab[] | null {
  const one = ASK_ONE_ROW.exec(text);
  if (one) return [{ label: one[1].trimEnd(), answered: false }];
  const row = ASK_TAB_ROW.exec(text);
  if (!row) return null;
  const parts = row[1].trimEnd().split(/\s{2,}/u);
  if (parts.length < 2 || parts[parts.length - 1].replace(ASK_TAB_ANSWERED, "") !== "Submit") return null;
  return parts.slice(0, -1).map((part) => ({ label: part.replace(ASK_TAB_ANSWERED, ""), answered: ASK_TAB_ANSWERED.test(part) }));
}

const GEMINI_TAB_ROW = /^\s*(?:←\s+)?([□✓≡]\s+\S[\s\S]*?(?:\s+│\s+[□✓≡]\s+\S[\s\S]*?)+)(?:\s+→)?\s*$/u;
const GEMINI_TAB = /^([□✓≡])\s+(\S.*)$/u;

/** Gemini CLI's tab row over an `ask_user` dialog that asks several — and
 * Qwen Code's, forked from it (`TabHeader`, gemini-cli main):
 * `← □ Scope │ ✓ Tag │ ≡ Review →`, each header behind its status, the
 * current one underlined. It asks one question with no row at all, so the
 * `≡ Review` step is always there and is what tells the row from a sentence;
 * like Claude Code's Submit it is navigation and is left out. */
function readGeminiTabs(text: string): QuestionTab[] | null {
  const row = GEMINI_TAB_ROW.exec(text);
  if (!row) return null;
  const tabs: QuestionTab[] = [];
  let review = false;
  for (const part of row[1].split(/\s+│\s+/u)) {
    const tab = GEMINI_TAB.exec(part);
    if (!tab) return null;
    if (tab[1] === "≡") {
      review = true;
      continue;
    }
    tabs.push({ label: tab[2], answered: tab[1] === "✓" });
  }
  return review && tabs.length > 0 ? tabs : null;
}

/** Whether the tab row ends in a step that sends the answers — Claude Code's
 * `✔ Submit`, Gemini CLI's `≡ Review` — the page a several-question dialog
 * is submitted from. */
export function questionTabsSubmit(text: string): boolean {
  return /(?:^|\s)[✔✓]\s+Submit(?:\s|$)/u.test(text) || (ASK_TAB_ROW.test(text) && readAskTabs(text) !== null) || (GEMINI_TAB_ROW.test(text) && /(?:^|\s)≡\s+\S/u.test(text));
}

/** How the dialog whose tab row is `text` is walked: Gemini CLI's with Tab
 * and Shift+Tab — its ←/→ do it only while the options have the focus, not
 * on its Review page — Claude Code's with ←/→. */
export function questionTabRowKeys(text: string): QuestionStepKeys {
  return GEMINI_TAB_ROW.test(text) ? "tabs" : "arrows";
}

const TAB_GLYPH = /^(?:[☐☒☑✔✓□≡]\s+)?(?:answered\s+)?/u;

/**
 * Which step of the tab row the dialog is on, read off `spans` (the row as
 * drawn): Claude Code paints the current step's chip — on a background, or in
 * its own colour where every other chip keeps the plain one — and Gemini CLI
 * underlines it. An index into `tabs`, or `tabs.length` for the Submit/Review
 * step; null when no single chip is marked so — then only ←/→ can move.
 */
export function questionTabFocus(spans: readonly ReadableSpanLike[], tabs: readonly QuestionTab[]): number | null {
  const paintedBy = (painted: (span: ReadableSpanLike) => boolean): number[] => {
    const runs: string[] = [];
    let run: string | null = null;
    for (const span of spans) {
      if (painted(span)) {
        run = (run ?? "") + span.text;
      } else if (run !== null) {
        runs.push(run);
        run = null;
      }
    }
    if (run !== null) runs.push(run);
    // A run that names no step (the dimmed ← or → at an end) says nothing.
    return runs
      .map((text) => text.trim().replace(TAB_GLYPH, "").replace(ASK_TAB_ANSWERED, ""))
      .map((text) => {
        const step = tabs.findIndex((tab) => tab.label === text);
        return step < 0 && (text === "Submit" || text === "Review") ? tabs.length : step;
      })
      .filter((step) => step >= 0);
  };
  const byBackground = paintedBy((span) => !!span.background);
  if (byBackground.length > 0) return byBackground.length === 1 ? byBackground[0] : null;
  const byUnderline = paintedBy((span) => /(?:^|\s)u(?:\s|$)/u.test(span.className ?? ""));
  if (byUnderline.length > 0) return byUnderline.length === 1 ? byUnderline[0] : null;
  const byColor = paintedBy((span) => !!span.color);
  return byColor.length === 1 ? byColor[0] : null;
}

/** A span of a read row (`ReadableSpan`), as far as the tab row needs it. */
interface ReadableSpanLike { text: string; className?: string; color?: string; background?: string }

/** How a several-question dialog is walked: Claude Code's tab row with ←/→
 * (`tabs:next`/`tabs:previous`); Codex's `request_user_input` with
 * PageDown/PageUp, which — unlike its ←/→ — also work while a question's
 * notes field has the focus; Gemini CLI's with Tab/Shift+Tab, the keys it
 * switches questions with on every page, its Review page too. */
export type QuestionStepKeys = "arrows" | "pages" | "tabs";

/** The keys that walk a several-question dialog from step `from` to step
 * `to`. Either CLI keeps the answers already given; the step walked onto
 * shows its own highlighted. */
export function questionTabKeys(from: number, to: number, keys: QuestionStepKeys = "arrows"): string[] {
  const key = keys === "pages" ? (to > from ? "\u001b[6~" : "\u001b[5~")
    : keys === "tabs" ? (to > from ? "\t" : "\u001b[Z")
    : (to > from ? "\u001b[C" : "\u001b[D");
  return Array.from({ length: Math.abs(to - from) }, () => key);
}

const CODEX_PROGRESS = /^Question (\d+)\/(\d+)(?:\s|$)/u;

/** Codex's `request_user_input` heading — `Question 2/3 (1 unanswered)` —
 * as the step on screen (0-based) and how many questions it asks. It draws
 * no tab row: this is all it says about the others. */
export function codexQuestionProgress(title: string | undefined): { focus: number; count: number } | null {
  const match = title ? CODEX_PROGRESS.exec(title.trim()) : null;
  if (!match) return null;
  const focus = Number(match[1]) - 1;
  const count = Number(match[2]);
  return focus >= 0 && focus < count ? { focus, count } : null;
}

const GEMINI_REVIEW = /^\s*Review your answers:\s*$/u;

/**
 * Gemini CLI's Review page (`ReviewView`): the last step of an `ask_user`
 * dialog that asks several, under its tab row — `Review your answers:`, a
 * warning when some are open, one `Header → answer` row per question — and no
 * rows to pick, Enter sends them all. `readSelectPrompt` finds nothing to
 * answer there, so a reader's card would vanish just when an answer may still
 * want changing. This reads it as a dialog of one row, `Submit` (Enter), with
 * the tab row above it, so the card stays and can walk back. Gemini and Qwen
 * tabs only, like the radio dot.
 */
export function readReviewStep(lines: readonly SelectLineLike[], agentLabel?: string): SelectPrompt | null {
  if (!RADIO_AGENT.test(agentLabel ?? "")) return null;
  let heading = -1;
  for (let index = lines.length - 1; index >= 0 && lines.length - index <= DIALOG_LINES; index -= 1) {
    if (GEMINI_REVIEW.test(lines[index].text)) {
      heading = index;
      break;
    }
  }
  if (heading < 0) return null;
  let row = heading - 1;
  while (row >= 0 && lines[row].text.trim() === "") row -= 1;
  if (row < 0 || !readGeminiTabs(lines[row].text)) return null;
  let end = heading + 1;
  while (end < lines.length && !/^\s*Enter to submit\b/u.test(lines[end].text)) end += 1;
  return {
    options: [{ index: 0, number: 1, label: "Submit" }],
    current: 0,
    title: lines[heading].text.trim(),
    start: end,
    question: row,
    context: row,
    review: true,
  };
}
