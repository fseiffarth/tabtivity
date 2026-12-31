/**
 * Google Antigravity's own screens (`agy` 1.2.7, drawn the same through
 * 1.5.10), for a tab whose label names it: the model and reasoning effort its
 * footer prints, and the `Switch Model` dialog `/model` opens.
 *
 * Neither is the shape the other readers know. This is what the CLI draws,
 * captured from a live session:
 *
 *   >                                      ← the input box, above the dialog
 *   Switch Model
 *
 *     Search:
 *
 *     Gemini 3.8 Flash
 *   > Gemini 3.6 Flash             (current)
 *     Claude Sonnet 4.6 (Thinking)
 *
 *     Effort  ◂        ●━━━━━━━━━━━━━━◉──────────────○        ▸
 *                     low          medium          high
 *               Balanced speed and reasoning quality for most tasks
 *     [1-6 of 7 items]
 *
 *   Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back
 *   ? for shortcuts                           Gemini 3.6 Flash · medium
 *
 * Three things follow from it, and all three are why the model chip read
 * "Gemini" and `/model` opened an empty sheet:
 *
 *   - The rows carry no numbers, and the dialog marks its highlight with the
 *     same `>` the input box draws — so `selectPrompt` recognized nothing, and
 *     what it *would* have recognized as an input line is a model row. The
 *     dialog is found by its heading instead, and its rows are numbered here,
 *     by their place in the dialog's own list (`[1-6 of 7 items]`).
 *   - Model and effort are one dialog, not two steps: the slider belongs to the
 *     row the highlight is on and Enter applies both at once. It is drawn only
 *     for the highlighted model, and models differ in what they offer (Gemini
 *     3.1 Pro has low and high, a Claude model has no slider at all), so the
 *     stops can only be read once the highlight has arrived. That is what makes
 *     the phone's two-step sheet the honest shape: tap the model, let the
 *     dialog redraw, tap the effort it then offers.
 *   - The footer prints model and effort as one right-aligned column, where
 *     `statusLine`'s model *tokens* matched "Gemini" and dropped the rest.
 *     Its left column is a hint — `? for shortcuts`, or `Press up to edit queued
 *     messages` while prompts wait — which on a phone-width pane leaves a
 *     two-space gap, or no room for the model at all (1.5.9 at 56 and 44
 *     columns); a known hint is told apart by its words, not the gap.
 *
 * The footer also names the permission mode, as a lowercase first column of the
 * right-hand one, while the session is off its default: `plan · Gemini 3.1 Pro ·
 * low`, `accept-edits · …` (captured on 1.5.9, mode set with `--mode` or
 * Shift+Tab; no mode word in the default mode). It draws no path, branch or
 * context, apart from the startup banner's folder, which scrolls away.
 *
 * Everything here is read off the screen. What is pressed is the caller's.
 */

import { readAntigravityTerms } from "./antigravityTerms";
import type { SelectPrompt } from "./selectPrompt";

interface AntigravityLineLike { text: string; spans?: readonly { text: string; className?: string }[] }

/** The registry's label for the CLI is "Google Antigravity"; a tab renamed by
 * the reader still carries it (`agent_label`). */
const AGENT = /antigravity/iu;

export function isAntigravityTab(agentLabel?: string): boolean {
  return agentLabel !== undefined && AGENT.test(agentLabel);
}

/** How far up from the bottom the dialog's heading may sit: seven rows of
 * models, the slider block, and the footer under them. */
const SEARCH_WINDOW = 40;
const HEADING = /^\s{0,4}Switch Model$/u;
/** The dialog's search field, empty or holding a query. It sits between the
 * heading and the rows and is what tells this dialog from a heading somebody
 * printed. */
const SEARCH_FIELD = /^\s{0,4}Search:/u;
/** A row of the list: the highlight marker and a space, or the two spaces
 * every other row is indented by. */
const ROW = /^(> | {2})(\S.*)$/u;
/** The note the dialog prints beside the model the session is on. Its column
 * is fixed, so a long label leaves a single space before it — which is why
 * this is stripped by name rather than split off as a second column. */
// 1.5.20 adds the session's context window (`(current · 512K)`); 1.5.15 did
// with an auto-compaction override, as a plain count (`(current · 838860)`).
const CURRENT = /\s+\(current(?: · \d[\d.,]*[KMkm]?)?\)$/u;
/** The window a list too long for the pane is drawn in: `[1-6 of 7 items]`. */
const WINDOW_RANGE = /^\[(\d{1,3})\s*[-–]\s*(\d{1,3})\s+of\s+(\d{1,3})\s+items?\]$/u;
/** Rows read out of one dialog; the cap only bounds a misread. */
const MAX_ROWS = 24;
const MAX_LABEL = 80;
/** The input line the dialog is drawn under. */
const INPUT = /^\s*>(\s|$)/u;
/** Non-blank rows looked through for it above the heading. */
const INPUT_REACH = 2;
/** What the opt-in `Usage Indicators` setting (1.5.28, `usageIndicators:
 * ["context"]`) draws into the rule under the input box: `──── ctx 420k/1M ──`,
 * from 1.5.30 a rounded percentage, `──── ctx 42% ──`.
 * `readableScreen` keeps the label and drops the strokes, so the rule becomes a
 * text row between the box and a dialog drawn under it. It is the box's own
 * frame, not a row a dialog stands on. */
const USAGE_DIVIDER = /^ctx\s+\d[\d.,]*(?:[KMkm]?\/\d[\d.,]*[KMkm]?|%)$/u;
/** Non-blank rows looked through under the list for its window note. */
const BELOW_REACH = 8;
/** The note 1.5.16 prints under the list while the highlight is on a model
 * the account's plan does not include — `Unavailable · Gemini 4 Carbon is
 * currently available to Ultra and paid Pro plan subscribers.` — drawing the
 * row greyed and no effort slider. Enter on that row does nothing: the dialog
 * stays up. The note names the model, so it is matched to the highlighted
 * row by its label. */
const UNAVAILABLE = /^Unavailable\s+·\s+(\S.*)$/u;
/** 1.6.0's wording of it, naming no model: `Paid plan · Available on paid
 * plans. Not included with your current plan.` (a user's screenshot). */
const PAID_PLAN = /^Paid plan\s+·\s.*\bnot included\b/iu;
/** The dialog's key hint, the next row where a pane too narrow for the stop's
 * description leaves that out. */
const KEY_HINT = /^Keyboard:/u;

/** The note under the list that says the highlighted model `label` is outside
 * the account's plan, put back together where a narrow pane wrapped it. */
function unavailableNote(lines: readonly AntigravityLineLike[], from: number, label: string): string | undefined {
  for (let below = from, seen = 0; below < lines.length && seen < BELOW_REACH; below += 1) {
    const text = lines[below].text.trim();
    if (!text) continue;
    seen += 1;
    if (!/^(?:Unavailable|Paid plan)\s+·/u.test(text)) continue;
    const parts = [text];
    for (let next = below + 1; next < lines.length; next += 1) {
      const more = lines[next].text.trim();
      if (!more || KEY_HINT.test(more) || WINDOW_RANGE.test(more)) break;
      parts.push(more);
    }
    const note = parts.join(" ");
    return PAID_PLAN.test(note) || UNAVAILABLE.exec(note)?.[1].startsWith(`${label} `) ? note : undefined;
  }
  return undefined;
}

/** Whether a row's label is drawn dim, which is how the dialog greys a model
 * the account's plan lacks, highlighted or not. A model it offers is drawn in
 * the default colour (the highlighted one in blue); only the `(current)` note
 * after the label is dim on those, so the label alone is asked. */
function dimLabel(line: AntigravityLineLike, label: string): boolean {
  // Past the two-column marker, which keeps its own colour.
  let at = -2;
  let seen = false;
  for (const span of line.spans ?? []) {
    const own = span.text.slice(Math.max(0, -at), Math.max(0, label.length - at));
    at += span.text.length;
    if (!own.trim()) continue;
    if (!(span.className ?? "").split(" ").includes("d")) return false;
    seen = true;
  }
  return seen;
}

export interface AntigravityPicker extends SelectPrompt {
  /** Index of the input line the dialog is drawn under. Antigravity puts the
   * picker *below* its input box, so the frame the reading view cuts starts
   * there and not at the heading. */
  frameStart: number;
}

function skipBlank(lines: readonly AntigravityLineLike[], from: number): number {
  let index = from;
  while (index < lines.length && !lines[index].text.trim()) index += 1;
  return index;
}

/** The lowest `Switch Model` heading on screen, or -1. The lowest, because a
 * dialog the session has scrolled past is not the one it is showing. */
function headingIndex(lines: readonly AntigravityLineLike[]): number {
  const first = Math.max(0, lines.length - SEARCH_WINDOW);
  for (let index = lines.length - 1; index >= first; index -= 1) {
    if (HEADING.test(lines[index].text.trim())) return index;
  }
  return -1;
}

/** The input line right above the dialog's heading, else the heading itself. */
function dialogFrameStart(lines: readonly AntigravityLineLike[], heading: number): number {
  for (let above = heading - 1, seen = 0; above >= 0 && seen < INPUT_REACH; above -= 1) {
    const text = lines[above].text;
    if (!text.trim() || USAGE_DIVIDER.test(text.trim())) continue;
    seen += 1;
    if (INPUT.test(text)) return above;
    break;
  }
  return heading;
}

/**
 * The row of the `Switch Model` heading on screen, or -1 when no dialog is up.
 * The dialog is drawn under the input box and its rows begin with the same
 * `> ` the box and a prompt's echo do, so a reader looking for prompts reads
 * only the screen above it, input box included (`lastPromptEcho`): the
 * highlighted model was once taken for the tab's first prompt and named the
 * tab. A dialog caught mid-repaint counts too, unlike `readAntigravityPicker`,
 * which needs rows it can answer.
 */
export function antigravityDialogStart(lines: readonly AntigravityLineLike[]): number {
  const heading = headingIndex(lines);
  if (heading < 0) return -1;
  const field = skipBlank(lines, heading + 1);
  return field < lines.length && SEARCH_FIELD.test(lines[field].text) ? heading : -1;
}

/**
 * The `Switch Model` dialog the session is showing right now, as the rows the
 * phone lists, or `null` when the screen holds none in the recognized shape.
 *
 * The rows are numbered by their place in the dialog's whole list, which the
 * window note gives (`[1-6 of 7 items]` → these rows are 1 to 6, and one more
 * exists). That is what lets the caller walk the highlight by a difference of
 * printed numbers, exactly as it does for a windowed Claude Code picker.
 */
export function readAntigravityPicker(lines: readonly AntigravityLineLike[]): AntigravityPicker | null {
  const heading = headingIndex(lines);
  if (heading < 0) return null;
  let index = skipBlank(lines, heading + 1);
  if (index >= lines.length || !SEARCH_FIELD.test(lines[index].text)) return null;
  index = skipBlank(lines, index + 1);

  const start = index;
  const rows: { label: string; current: boolean; marked: boolean; dim: boolean }[] = [];
  for (; index < lines.length && rows.length < MAX_ROWS; index += 1) {
    const match = ROW.exec(lines[index].text.replace(/\s+$/u, ""));
    if (!match) break;
    const [, marker, rest] = match;
    const label = rest.replace(CURRENT, "").trim();
    if (!label) break;
    rows.push({ label: label.slice(0, MAX_LABEL), current: CURRENT.test(rest), marked: marker === "> ", dim: dimLabel(lines[index], label) });
  }
  // One highlight, always: a list drawn without one is a frame caught
  // mid-repaint, and walking from a highlight this cannot see is a guess.
  if (rows.length < 2 || rows.filter((row) => row.marked).length !== 1) return null;

  const marked = rows.find((row) => row.marked);
  const unavailable = marked && unavailableNote(lines, index, marked.label);
  // Dim tells rows apart only where some are not: a screen dimmed whole says
  // nothing about the plan.
  const greyed = rows.some((row) => !row.dim);

  let first = 1;
  let total = rows.length;
  for (let below = index, seen = 0; below < lines.length && seen < BELOW_REACH; below += 1) {
    const text = lines[below].text.trim();
    if (!text) continue;
    seen += 1;
    const range = WINDOW_RANGE.exec(text);
    if (!range) continue;
    const [from, to, count] = range.slice(1).map(Number);
    // The note belongs to this list only if it counts these very rows.
    if (to - from + 1 === rows.length && count >= rows.length) {
      first = from;
      total = count;
    }
    break;
  }

  const frameStart = dialogFrameStart(lines, heading);

  return {
    options: rows.map((row, at) => ({
      index: at,
      number: first + at,
      label: row.label,
      ...(row.current ? { description: "(current)" } : {}),
      ...(greyed && row.dim ? { unavailable: true as const } : {}),
      ...(row.marked && unavailable ? { description: unavailable, unavailable: true as const } : {}),
    })),
    current: rows.findIndex((row) => row.marked),
    title: lines[heading].text.trim(),
    start,
    // The heading *is* the dialog's question, and what sits above it is the
    // session's own screen: the sheet shows the rows and the heading, never
    // the lines around them.
    question: heading,
    context: heading,
    ...(total > rows.length ? { hidden: total - rows.length } : {}),
    frameStart,
  };
}

export interface AntigravityEffortStop {
  label: string;
  /** The dialog prints one line about the stop it is on, and none about the
   * others. */
  description?: string;
}

export interface AntigravityEffort {
  /** The slider's stops, in the order it draws them (low → high). */
  stops: AntigravityEffortStop[];
  /** Index of the stop the slider sits on. */
  current: number;
}

/** The slider row: `Effort  ◂  ●━━━◉───○  ▸`. */
const EFFORT_ROW = /^\s{0,4}Effort\b/u;
/** Its stops — `●` behind the handle, `◉` the handle, `○` ahead of it. */
const EFFORT_STOPS = /[●◉○]/gu;
const HANDLE = "◉";

function nextNonBlank(lines: readonly AntigravityLineLike[], from: number): number {
  const index = skipBlank(lines, from + 1);
  return index < lines.length ? index : -1;
}

/**
 * The effort slider under the dialog's rows — the stops it offers for the
 * model the highlight is on, and the one it sits on — or `null` when the
 * dialog draws none, which is how a model with a single effort says so.
 *
 * The stops are counted from the slider's own glyphs and named from the row of
 * labels under it; a slider whose labels do not line up with its stops is not
 * read at all, rather than answered with a guess about which is which.
 */
export function readAntigravityEffort(lines: readonly AntigravityLineLike[]): AntigravityEffort | null {
  const first = Math.max(0, lines.length - SEARCH_WINDOW);
  for (let index = lines.length - 1; index >= first; index -= 1) {
    const text = lines[index].text;
    if (!EFFORT_ROW.test(text)) continue;
    const marks = text.match(EFFORT_STOPS);
    if (!marks || marks.length < 2) return null;
    const current = marks.indexOf(HANDLE);
    if (current < 0 || marks.lastIndexOf(HANDLE) !== current) return null;
    const labelled = nextNonBlank(lines, index);
    if (labelled < 0) return null;
    const stops = lines[labelled].text.trim().split(/\s{2,}/u).map((label) => label.trim()).filter(Boolean);
    // Under about 46 columns a four-stop slider runs off the pane: the last
    // label is cut (`xhi`, `x`), and narrower its stop is too. Only `xhigh`
    // is ever a fourth stop.
    const last = stops[stops.length - 1] ?? "";
    const cut = last !== "xhigh" && "xhigh".startsWith(last) && last !== "";
    if (cut) stops[stops.length - 1] = "xhigh";
    if (stops.length !== marks.length && !(cut && stops.length === marks.length + 1)) return null;
    const noted = nextNonBlank(lines, labelled);
    const note = noted < 0 ? "" : lines[noted].text.trim();
    const about = note && !WINDOW_RANGE.test(note) && !KEY_HINT.test(note) && /\p{L}/u.test(note) ? note : undefined;
    return {
      stops: stops.map((label, at) => ({ label, ...(at === current && about ? { description: about } : {}) })),
      current,
    };
  }
  return null;
}

/** The keys that move the slider from `current` to `target`. Nothing is
 * accepted: the dialog applies the model and the effort together, on Enter. */
export function antigravityEffortKeys(current: number, target: number): string[] {
  const key = target > current ? "\u001b[C" : "\u001b[D";
  return Array.from({ length: Math.abs(target - current) }, () => key);
}

/** The key hint under a first-run step: `↑/↓ Navigate · enter Confirm`. The
 * sign-in step's `enter Select` is read by `readSelectPrompt` (its rows are
 * numbered), and `/model`'s `Keyboard: ↑/↓ Navigate …` starts with a word.
 * 1.6.7 prints every key hint in lower case (`navigate · enter confirm`). */
const FIRST_RUN_HINT = /^\s*↑\/↓ Navigate\s+·\s+enter\s+\p{L}+\s*$/iu;
/** How many non-blank rows may sit under the hint: the session's footer
 * (`auto · Gemini 4 Hydrogen · high`) is drawn below it. */
const FIRST_RUN_HINT_REACH = 3;
/** How far above the hint the step's highlighted row may sit: eight schemes,
 * a preview note, a `[Next]` button and the blanks between them. */
const FIRST_RUN_REACH = 24;
/** Where a row's own text ends at a wide pane: the step draws its preview in a
 * box beside the list, on the same rows. */
const PREVIEW_EDGE = /\s*[│┃┌┐└┘╭╮╰╯].*$/u;
/** A row of the step's list: indented, the highlighted one marked `> `. */
const FIRST_RUN_ROW = /^(\s*)(> )?(\S.*)$/u;
/** A numbered row belongs to the sign-in step, which `readSelectPrompt` reads. */
const NUMBERED_ROW = /^\d{1,2}[.)]\s/u;
/** The folder-trust step: its question stands above a paragraph of its own, so
 * the row right over the list is not what it asks. */
const TRUST_QUESTION = /^\s*Do you trust\b.*\?\s*$/u;
const TRUST_HEAD = /^\s*Accessing workspace:\s*$/u;
/** Rows above the trust step's list: a wrapped path and two paragraphs. */
const TRUST_REACH = 16;

/** The trust step's question and the text around it (the folder, what the CLI
 * may do there), or null for a step that is not it. */
function trustParts(lines: readonly AntigravityLineLike[], start: number): { question: number; body: string[] } | null {
  const first = Math.max(0, start - TRUST_REACH);
  let question = start - 1;
  while (question >= first && !TRUST_QUESTION.test(lines[question].text)) question -= 1;
  if (question < first) return null;
  let head = question - 1;
  while (head >= first && !TRUST_HEAD.test(lines[head].text)) head -= 1;
  const rows = (from: number, to: number) => lines.slice(from, to).map((line) => line.text.trim()).filter(Boolean);
  const folder = head >= first ? rows(head, question) : [];
  const about = rows(question + 1, start);
  return { question, body: [...folder, ...(folder.length > 0 && about.length > 0 ? [""] : []), ...about] };
}

/**
 * A first-run step of Antigravity's, which it draws in place of its input box
 * before a session can start (1.4.5, and through 1.5.x by the user's
 * screenshot, 2026-12-15) — the color scheme picker:
 *
 *   Welcome to Antigravity CLI!
 *
 *   Choose your color scheme:    ┌──────────────────────────┐
 *                                │ > you: add a greeting …  │
 *     > terminal                 │                          │
 *       light                    │   Here's the change:     │
 *       …                        │   …                      │
 *       tokyo night              │                          │
 *                                └──────────────────────────┘
 *       [Next]
 *
 *     ↑/↓ Navigate · enter Confirm
 *                               auto · Gemini 4 Hydrogen · high
 *
 * At a narrow pane the box is left out for `(widen the terminal to see a
 * preview)` under the list. The rows carry no number and the highlight is the
 * input box's own `>`, so neither `readSelectPrompt` nor `readStrayDialog`
 * took it, and the Chat said only that the terminal shows something it can't
 * draw. Found by its key hint, the list is the run of rows at the highlighted
 * row's label column, each cut where the preview box starts; the heading right
 * above it is its question. A row is answered by walking the highlight there
 * and pressing Enter (`Confirm`). The folder-trust step has the same rows; the
 * terms step's box and buttons are read by `readAntigravityTerms`.
 */
export function readAntigravityFirstRun(lines: readonly AntigravityLineLike[]): SelectPrompt | null {
  let hint = -1;
  for (let index = lines.length - 1, seen = 0; index >= 0 && seen < FIRST_RUN_HINT_REACH; index -= 1) {
    const text = lines[index].text;
    if (!text.trim()) continue;
    seen += 1;
    if (FIRST_RUN_HINT.test(text)) {
      hint = index;
      break;
    }
  }
  if (hint < 0) return null;
  const terms = readAntigravityTerms(lines, hint);
  if (terms) return terms;
  const row = (index: number) => {
    const match = FIRST_RUN_ROW.exec(lines[index].text.replace(PREVIEW_EDGE, "").trimEnd());
    return match ? { column: match[1].length + (match[2]?.length ?? 0), marked: !!match[2], label: match[3] } : null;
  };
  let marked = -1;
  for (let index = hint - 1; index >= Math.max(0, hint - FIRST_RUN_REACH); index -= 1) {
    if (row(index)?.marked) {
      marked = index;
      break;
    }
  }
  if (marked < 0) return null;
  const column = row(marked)!.column;
  const inRun = (index: number) => {
    const at = row(index);
    return !!at && !at.marked && at.column === column;
  };
  let start = marked;
  while (start > 0 && inRun(start - 1)) start -= 1;
  let end = marked;
  while (end + 1 < hint && inRun(end + 1)) end += 1;
  const rows = lines.slice(start, end + 1).map((_, at) => row(start + at)!.label.slice(0, MAX_LABEL));
  if (rows.length < 2 || rows.length > MAX_ROWS || rows.some((label) => NUMBERED_ROW.test(label))) return null;
  // The heading sits right above the list, or a row above it where the
  // preview's first row (`> you: …`) shares the gap.
  let question = start;
  for (let above = start - 1; above >= 0 && start - above <= 2; above -= 1) {
    const at = row(above);
    if (!at) continue;
    question = above;
    break;
  }
  const trust = trustParts(lines, start);
  if (trust) question = trust.question;
  const title = question < start ? row(question)!.label : undefined;
  return {
    options: rows.map((label, at) => ({ index: at, number: at + 1, label })),
    current: marked - start,
    ...(title ? { title } : {}),
    start,
    question,
    context: question,
    // The heading row carries the preview box's top edge: the card asks
    // with the heading as cut, and shows nothing of the screen behind it.
    body: trust?.body ?? [],
    untested: "agents.antigravity.firstRun",
  };
}

/** The right-hand column of the row Antigravity keeps under its input box:
 * `? for shortcuts` on the left, the session's model on the right, with its
 * effort after a `·` where the model has one. A footer is right-aligned, so
 * the column is found by the run of spaces before it — the CLI's own key hints
 * are columned two spaces apart and are not one. */
const FOOTER =/^(?:.*\S)? {4,}(\S.*)$/u;
/** The hint the footer's left column carries: `? for shortcuts` idle,
 * `esc to cancel` mid-turn, `Press up to edit queued messages` while prompts
 * wait. The longer ones leave a narrow pane (the phone's) a two-space gap to
 * the model, or no room for the model at all; a hint is a known string, so the
 * model after it is told by that and not by the width of the gap. */
const FOOTER_HINT = /^\s*(?:\? for shortcuts|esc to cancel|Press up to edit queued messages)(?:\s{2,}(\S.*))?$/u;
/** What 1.6.0 appends to the footer while a conversation waits on the user (a
 * tool's approval): `⚑ 1 needs you · alt+[ agents`, after the model
 * (`Gemini 3.1 Pro · low · ⚑ 1 needs you · alt+[ agents`) or, where the pane
 * has no room for the model, alone after the hint (`esc to cancel   ⚑ 1 needs
 * you · alt+[ agents`). Neither belongs to the model, so both are cut off the
 * row before it is read. The key hint alone (`alt+[ agents`) is cut too. */
const AGENT_VIEW_TAIL = /(?:\s+·)?\s+(?:⚑\s*\d+\s+needs you(?:\s+·\s+alt\+\S+\s+agents)?|alt\+\S+\s+agents)\s*$/u;
/** What the footer says while subagents run, after the model: 1.6.0 `1
 * subagent(s)`, 1.6.1 `1 subagent · /agents` / `2 subagents · /agents` (and no
 * count at all in a pane under about 50 columns). Not the model's, so it is
 * cut like the Agent View's tail, in either order beside it. */
const SUBAGENT_TAIL = /(?:\s+·)?\s+\d+\s+subagents?(?:\(s\))?(?:\s+·\s+\/agents)?\s*$/u;
function withoutAgentViewTail(text: string): string {
  for (let cut = text; ; ) {
    const next = cut.replace(AGENT_VIEW_TAIL, "").replace(SUBAGENT_TAIL, "");
    if (next === cut) return cut;
    cut = next;
  }
}
/** The effort levels `agy --effort` takes. `max` has its own gauge colour
 * since at least 1.2.14, 1.3 added `xhigh` and 1.5.27's `--help` added `none`
 * (a model without that stop clamps it to its lowest, so a footer says `low`);
 * a footer naming any is still the session's model, and a gauge label row
 * ending in one is still not a model called "max". */
const EFFORT_WORD = /^(?:none|low|medium|high|xhigh|max)$/iu;
/** A model as this CLI names one: `Gemini 3.8 Flash`, `Claude Sonnet 4.6
 * (Thinking)`, `GPT-OSS 120B (Medium)`. Deliberately narrow — the same row
 * shape carries the account line of the banner above. */
const MODEL_NAME = /^\p{L}[\p{L}\p{N}.+\- ]*(?:\([\p{L}\p{N} .-]+\))?$/u;
const MAX_MODEL = 48;
/** A model's name is capitalised words and numbers (`Gemini 3.8 Flash`, `GPT-OSS
 * 120B`), bar a parenthetical (`(Thinking)`). The dialog's one-line note for
 * the effort stop it is on is prose — `Deeper reasoning for complex problems`
 * — drawn right under the slider, indented like a lone footer; it has
 * lowercase words, and is not a model. */
const NAME_WORD = /^[\p{Lu}\p{N}]/u;
function isNameLike(model: string): boolean {
  return model.replace(/\s*\([^)]*\)\s*$/u, "").split(/\s+/u).every((word) => NAME_WORD.test(word));
}

/** Whether the row is one of the footer's hints with no model beside it —
 * what a pane too narrow for both draws (`Press up to edit queued messages`
 * alone). The session's model is then not on screen at all. */
export function isAntigravityHintRow(text: string): boolean {
  const match = FOOTER_HINT.exec(withoutAgentViewTail(text.replace(/\s+$/u, "")));
  return !!match && match[1] === undefined;
}

/** Whether that hint is the idle one. Mid-turn (`esc to cancel`) the box draws
 * no mode placeholder until the mode is changed, whatever mode it is in. */
export function isAntigravityIdleHint(text: string): boolean {
  return /^\s*\? for shortcuts/u.test(text);
}

/** The placeholder an empty box draws off the default mode: `> Accept-edits
 * mode: file edits auto-approved (shift+tab to cycle)`, `> Auto mode: edits &
 * safe commands auto-approved …`, `> Plan mode: research & plan only …`, cut
 * with `...` on a narrow pane (read off 1.6.2). */
const MODE_PLACEHOLDER = /^\s*>\s+([A-Z][A-Za-z-]{1,20}) mode: \S/u;

/** The mode the box above row `footer` names, in the footer's own word. Only
 * for a footer that is a hint alone: the footer drops its hint beside a draft,
 * so the row under the `>` then is the CLI's text and not the user's. */
export function antigravityPlaceholderMode(lines: readonly AntigravityLineLike[], footer: number): string | undefined {
  for (let index = footer - 1, seen = 0; index >= 0 && seen < INPUT_REACH; index -= 1) {
    const text = lines[index].text;
    if (!text.trim() || RULE.test(text)) continue;
    if (INPUT.test(text)) return MODE_PLACEHOLDER.exec(text)?.[1].toLowerCase();
    seen += 1;
  }
  return undefined;
}

/** The footer's permission mode: `accept-edits` or `plan`, the two non-default
 * modes on the Shift+Tab cycle (default → accept-edits → plan → default, read
 * off 1.5.9). The default mode, `--mode auto` and `--dangerously-skip-permissions`
 * draw no word at all. A lowercase word, so never a model (those are
 * capitalised) nor a gauge's effort label. */
const MODE_WORD = /^[a-z][a-z-]{1,20}$/u;

/** The mode, model and effort that row names, or `null` for any other row. The
 * right-hand column is `[mode · ]model[ · effort]`: `accept-edits · Gemini 3.1
 * Pro · low`. */
export function antigravityFooter(text: string): { model: string; effort?: string; mode?: string } | null {
  const row = withoutAgentViewTail(text.replace(/\s+$/u, ""));
  const hinted = FOOTER_HINT.exec(row);
  const match = hinted?.[1] === undefined ? FOOTER.exec(row) : hinted;
  if (!match) return null;
  const columns = match[1].split(/\s+·\s+/u).map((column) => column.trim());
  if (columns.length > 3) return null;
  let effort = "";
  if (columns.length > 1 && EFFORT_WORD.test(columns[columns.length - 1])) effort = columns.pop() as string;
  let mode = "";
  if (columns.length === 2 && MODE_WORD.test(columns[0]) && !EFFORT_WORD.test(columns[0])) mode = columns.shift() as string;
  if (columns.length !== 1) return null;
  const model = columns[0];
  if (!model || model.length > MAX_MODEL || !MODEL_NAME.test(model) || !isNameLike(model)) return null;
  // The slider's own row of labels ends in one of these words with nothing
  // else beside it; an effort without a model is not a footer.
  if (!effort && !mode && EFFORT_WORD.test(model)) return null;
  return { model, ...(effort ? { effort: effort.toLowerCase() } : {}), ...(mode ? { mode } : {}) };
}

export type AntigravityStepStatus = "done" | "in_progress" | "pending" | "skipped" | "failed" | "unknown";

export interface AntigravityStep {
  title: string;
  status: AntigravityStepStatus;
}

export interface AntigravitySteps {
  /** `N` of `N/M steps`. */
  done: number;
  total: number;
  /** The counts the status line adds for steps the model skipped or failed. */
  skipped?: number;
  failed?: number;
  /** The checklist rows on screen: at most seven of the model's twelve. */
  steps: AntigravityStep[];
  /** `⋮ N earlier` / `⋮ N more`: rows of a longer list the box has cut off. */
  moreBefore?: number;
  moreAfter?: number;
}

/**
 * The step checklist `agy` 1.5.16 draws above its input box while a turn runs
 * (the model's `update_steps` tool), captured at 100×32:
 *
 *   ⣟  1/3 steps · Generating...
 *     ⎿  ✓ Read the config
 *        ● Patch the reader
 *        ○ Run the tests
 *   ────────────────────────────────────────────  (the input box)
 *   >
 *
 * The line is `<spinner> N/M steps`, then ` · ` and whatever the turn is doing
 * (it changes with every repaint, so none of it is read). The rows carry one
 * glyph each: `✓` done, `●` in progress, `○` pending. The glyphs for a skipped
 * or failed step were not captured, so a glyph this does not know is reported
 * as `unknown`, never guessed to be one of the others. A longer list is cut to
 * seven rows with `⋮ N earlier` / `⋮ N more` rows around them. The checklist
 * is gone once every step has finished and when the turn ends.
 *
 * Only the frame's own checklist counts: the rows after it must lead straight
 * into the input box, so the same words in the answer above it read nothing.
 */
const STEP_LINE = /^\s*(?:\S\s+)?(\d{1,3})\/(\d{1,3}) steps?(?=\s*(?:$|[·(,]))(.*)$/u;
const SKIPPED = /\b(\d{1,3}) skipped\b/u;
const FAILED = /\b(\d{1,3}) failed\b/u;
const MORE_ROW = /^\s*(?:⎿\s+)?⋮\s+(\d{1,3}) (earlier|more)\b/u;
/** A checklist row: an optional `⎿` on the first, then one non-word glyph and the title. */
const STEP_ROW = /^\s*(?:⎿\s+)?([^\p{L}\p{N}\s])\s+(\S.*)$/u;
/** A title the box wrapped: indented text that starts like words, not a glyph. */
const STEP_WRAP = /^\s{2,}(?:⎿\s+)?([\p{L}\p{N}].*)$/u;
const RULE = /^\s*[─━-]{8,}\s*$/u;
/** Rows above the bottom searched for the status line: seven rows, two cut
 * markers, wrapped titles, the box and the footer. */
const STEPS_WINDOW = 30;
const MAX_STEP_TITLE = 160;

const STEP_GLYPHS: Record<string, AntigravityStepStatus> = {
  "✓": "done", "✔": "done",
  "●": "in_progress", "◉": "in_progress",
  "○": "pending", "◌": "pending",
  "✗": "failed", "✘": "failed", "✕": "failed", "×": "failed",
  "⊘": "skipped", "⊖": "skipped",
};

/** Whether `index` is where the input box starts: its top rule, or its `>`
 * row when the reading view has already dropped the rules. */
function boxStartsAt(lines: readonly AntigravityLineLike[], index: number): boolean {
  const at = skipBlank(lines, index);
  return at < lines.length && (RULE.test(lines[at].text) || INPUT.test(lines[at].text));
}

export function readAntigravitySteps(lines: readonly AntigravityLineLike[]): AntigravitySteps | null {
  const first = Math.max(0, lines.length - STEPS_WINDOW);
  for (let head = lines.length - 1; head >= first; head -= 1) {
    const match = STEP_LINE.exec(lines[head].text.replace(/\s+$/u, ""));
    if (!match) continue;
    const done = Number(match[1]);
    const total = Number(match[2]);
    if (total < 1 || done > total) continue;

    const steps: AntigravityStep[] = [];
    let moreBefore = 0;
    let moreAfter = 0;
    let index = head + 1;
    for (; index < lines.length; index += 1) {
      const text = lines[index].text.replace(/\s+$/u, "");
      const more = MORE_ROW.exec(text);
      if (more) {
        if (more[2] === "earlier") moreBefore = Number(more[1]);
        else moreAfter = Number(more[1]);
        continue;
      }
      const row = STEP_ROW.exec(text);
      if (row) {
        steps.push({ title: row[2].trim().slice(0, MAX_STEP_TITLE), status: STEP_GLYPHS[row[1]] ?? "unknown" });
        continue;
      }
      const wrapped = STEP_WRAP.exec(text);
      if (wrapped && steps.length > 0) {
        const last = steps[steps.length - 1];
        last.title = `${last.title} ${wrapped[1].trim()}`.slice(0, MAX_STEP_TITLE);
        continue;
      }
      break;
    }
    if (steps.length > total || !boxStartsAt(lines, index)) continue;

    const rest = match[3];
    const skipped = Number(SKIPPED.exec(rest)?.[1] ?? 0);
    const failed = Number(FAILED.exec(rest)?.[1] ?? 0);
    return {
      done,
      total,
      ...(skipped ? { skipped } : {}),
      ...(failed ? { failed } : {}),
      steps,
      ...(moreBefore ? { moreBefore } : {}),
      ...(moreAfter ? { moreAfter } : {}),
    };
  }
  return null;
}

/** Whether two readings are the same checklist: the cockpit redraws only then. */
export function sameAntigravitySteps(a: AntigravitySteps | null, b: AntigravitySteps | null): boolean {
  if (!a || !b) return a === b;
  return a.done === b.done && a.total === b.total && a.skipped === b.skipped && a.failed === b.failed
    && a.moreBefore === b.moreBefore && a.moreAfter === b.moreAfter
    && a.steps.length === b.steps.length
    && a.steps.every((step, at) => step.title === b.steps[at].title && step.status === b.steps[at].status);
}
