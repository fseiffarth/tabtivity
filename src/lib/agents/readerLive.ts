import { agentWork, type WorkFacts } from "../../../mobile-web/src/terminal/agentBusy";
import { chatTurns, isLiveEcho } from "../../../mobile-web/src/terminal/chatTurns";
import { readableScreen, readableText, type ReadableBufferLike, type ReadableLine } from "../../../mobile-web/src/terminal/readableScreen";
import { questionParts } from "../../../mobile-web/src/terminal/questionParts";
import { boxHidesDialog } from "../../../mobile-web/src/terminal/liveDialog";
import {
  answerRowKeys,
  freeTextRow,
  freeTextWrites,
  questionTabKeys,
  readClaudeAutoModePage,
  readCodexHooksPage,
  readReviewStep,
  readSelectPrompt,
  pressHintShown,
  readStrayDialog,
  selectKeys,
  selectSignature,
  stashFirst,
  UNNUMBERED,
  type QuestionStepKeys,
  type QuestionTab,
  type SelectOption,
  type SelectPrompt,
} from "../../../mobile-web/src/terminal/selectPrompt";
import { isAntigravityTab, readAntigravityEffort, readAntigravityFirstRun, readAntigravityPicker, type AntigravityEffort } from "../../../mobile-web/src/terminal/antigravity";
import { isOpenCodeTab, openCodePickKeys, readOpenCodeNotice, readOpenCodePicker, readOpenCodePickerPage, type OpenCodePickerPage } from "../../../mobile-web/src/terminal/openCodeMini";
import { readCopilotPicker, readCopilotPickerPage, type CopilotPickerPage } from "../../../mobile-web/src/terminal/copilotPicker";
import { isCopilotTab } from "../../../mobile-web/src/terminal/copilotStatus";
import { readPromptSuggestion } from "../../../mobile-web/src/terminal/promptSuggestion";
import { queuedHintShown } from "../../../mobile-web/src/terminal/queuePull";
import { bufferRows } from "../../../mobile-web/src/terminal/subagentInput";
import { agentFamily } from "../../../shared/agentComposer";
import { codexComposerFrame, inputFrameStart, sessionStatus, type SessionStatus } from "../../../mobile-web/src/terminal/statusLine";

/**
 * What the desktop Reader (`TerminalReaderView`) reads off the pane's live
 * screen, which the stored transcript cannot carry: a choice the session is
 * waiting on (a permission prompt, a question, a picker) and whether the agent
 * is working right now. The phone's Focus reads the same two things the same
 * way (`liveTail` and `liveQuestion` in
 * `mobile-web/src/screens/terminal/useScreenQuestion.ts`, `sessionWork` in
 * `screens/Terminal.tsx`) — this is that reading over the xterm buffer, so a
 * beginner can answer and stop the agent without leaving the chat.
 */
export interface ReaderLive {
  /** The dialog on screen, when one is recognized (`readSelectPrompt`). */
  question: SelectPrompt | null;
  /** Its own question — the text right above its rows, with the TUI's word
   * wrap undone (`questionParts`): one entry per paragraph or kept break. */
  ask: string[];
  /** What it was drawn onto: a permission dialog's file or diff, as drawn.
   * Empty for an agent's own question — its message above is already the
   * conversation's last turn. */
  context: string[];
  /** An agent's own question's headers (Claude Code's tab row), as chips. */
  tabs: QuestionTab[];
  /** The step of `tabs` on screen: an index into it, `tabs.length` for the
   * Submit step, null when the row does not say (`questionTabFocus`). */
  tabFocus: number | null;
  /** Whether the tab row ends in a Submit step. */
  tabSubmit: boolean;
  /** Which keys walk the steps: Claude Code's ←/→, Codex's PageUp/PageDown. */
  tabKeys: QuestionStepKeys;
  /** Identifies the dialog step, so one answer is not sent twice. */
  signature: string;
  /** The busy row's facts while the agent works; null when idle or asking. */
  working: WorkFacts | null;
  /** The facts the session prints under its input box (model, branch,
   * context, mode) — the phone's facts row reads the same `sessionStatus`.
   * Null while the bottom of the screen is not the input frame. */
  status: SessionStatus | null;
  /** The screen shows something none of the above reads: no dialog, no busy
   * row and no input box at its bottom, yet it is not blank — a picker, an
   * error or a screen of the CLI's own the chat cannot draw. The Reader
   * points at the terminal once this lasts (`STRAY_MS`). */
  stray: boolean;
  /** The bottom of that screen as drawn, blank rows dropped at its ends, so
   * the chat can show what it cannot read. Empty unless `stray`. */
  screen: string[];
  /** Claude Code's prompt suggestion, dimmed in its empty input box ("" when
   * none): on the screen only, no stored record carries it. */
  suggestion: string;
  /** OpenCode mini's footer counts prompts waiting: the one sign of a queue
   * its screen gives, so its queue buttons follow this. */
  openCodeQueued: boolean;
  /** Claude's transcript-write warning and the last reply still on screen. */
  transcriptWriteFailed?: true;
  unsavedReply?: { prompt: string; text: string };
}

export const NO_LIVE: ReaderLive = {
  question: null, ask: [], context: [], tabs: [], tabFocus: null, tabSubmit: false, tabKeys: "arrows", signature: "", working: null, status: null, stray: false, screen: [], suggestion: "", openCodeQueued: false,
};

/** Rows of a stray screen the chat shows: a first-run screen fits, a long
 * output's end says enough. */
const STRAY_SCREEN_ROWS = 40;

/** Rows read off the end of the buffer for the live reading. What it looks
 * for — a dialog, the busy row, the status line — sits at the bottom of the
 * screen, below the last echoed prompt; the whole `MAX_ROWS` (1200) was read
 * cell by cell on every settled write for a tail a few dozen rows long.
 * Deliberately not the viewport: a dialog drawn under a long answer is still
 * found, and the phone reads the same tail. */
export const READER_ROWS = 300;

/** A Codex repaint can leave just the caret and the start of its shortcut
 * row. Use the live caret at the composer column and the footer three rows
 * below it to distinguish that frame from output quoting the same hint. */
function clippedCodexFrame(buffer: ReadableBufferLike, lines: readonly ReadableLine[]): number {
  const { baseY, cursorX, cursorY } = buffer;
  if (baseY === undefined || cursorY === undefined || cursorX !== 2) return lines.length;
  const row = baseY + cursorY;
  const at = (offset: number) => buffer.getLine(row + offset)?.translateToString(true).trim();
  if (lines[lines.length - 1]?.key !== `r${row + 3}` || at(0) !== "" || at(1) !== "" || at(2) !== ""
    || !/^← for agents · \? for(?: shortcuts)?$/u.test(at(3) ?? "")) {
    return lines.length;
  }
  const start = lines.findIndex((line) => Number.parseInt(line.key.slice(1), 10) >= row);
  return start < 0 ? lines.length : start;
}

const TRANSCRIPT_WRITE_WARNING = /^\s*⚠\uFE0F?\s*Transcript writes are failing\b/u;
const CLAUDE_TURN_DONE = /^[✢✳✶✻✽*]\s+.+\sfor\s.+\s·\s+done\b/u;

/** Only read a reply below a visible submitted prompt and above Claude's
 * completion line. The footer warning can also appear before a turn ends. */
function readUnsavedReply(echo: ReadableLine | undefined, tail: ReadableLine[], agentLabel: string): ReaderLive["unsavedReply"] {
  if (!echo) return undefined;
  const end = tail.findIndex((line) => CLAUDE_TURN_DONE.test(line.text));
  if (end < 0) return undefined;
  const answers = chatTurns(tail.slice(0, end), agentLabel).filter((turn) => turn.answer);
  const answer = answers[answers.length - 1]?.answer;
  return answer && { prompt: echo.text.trimStart().slice(2), text: readableText(answer) };
}

/** Reads `buffer` (the pane's active xterm buffer, `columns` wide) for
 * `agentLabel`'s TUI. */
export function readReaderLive(
  buffer: ReadableBufferLike, agentLabel: string, columns?: number, { steering = false } = {},
): ReaderLive {
  const { lines } = readableScreen(buffer, READER_ROWS);
  // The input box and the rows under it are the TUI's frame, not output; the
  // tail after the last echoed prompt is what the session draws now.
  // A page that names its own keys (`Press enter to save`) holds no input box,
  // whatever line of it reads as one.
  const page = pressHintShown(lines);
  const recoverCodex = steering && !page && agentFamily(agentLabel) === "codex";
  const composer = recoverCodex ? codexComposerFrame(lines) : null;
  const parsedFrameStart = page ? lines.length : composer?.start ?? inputFrameStart(lines, agentLabel);
  const recovered = recoverCodex && parsedFrameStart === lines.length
    ? clippedCodexFrame(buffer, lines) : lines.length;
  const frameStart = Math.min(parsedFrameStart, recovered);
  const status = sessionStatus(lines, agentLabel, composer) ?? (recovered < lines.length ? {} : null);
  const screen = lines.slice(0, frameStart);
  let start = 0;
  screen.forEach((line, index) => { if (isLiveEcho(line, agentLabel)) start = index + 1; });
  // Codex's hooks page replaces the input box, whose `›` its highlighted row
  // reads as: it is read off the whole screen.
  // So does Antigravity's first-run step, whose highlight is its box's `>`.
  const ownPage = readCodexHooksPage(lines, agentLabel)
    ?? (isAntigravityTab(agentLabel) ? readAntigravityFirstRun(lines) : null);
  const tail = ownPage ? lines : screen.slice(start);
  // No input box and no busy row: the CLI has put a screen of its own in its
  // place — a first run's theme picker or notes — read without a footer.
  const noFrame = frameStart >= lines.length;
  // Claude Code hides its input box while a dialog is up: with one on screen
  // the rows above it are output, however a list in them is marked.
  const question = ownPage ?? (tail.length > 0 && !boxHidesDialog(agentLabel, !noFrame, tail)
    ? (isOpenCodeTab(agentLabel) ? readOpenCodeNotice(tail) : null)
      ?? readClaudeAutoModePage(tail, agentLabel)
      ?? readSelectPrompt(tail, agentLabel, columns) ?? readReviewStep(tail, agentLabel)
      ?? (noFrame && !agentWork(lines) ? readStrayDialog(tail, columns) : null)
    : null);
  if (question) {
    const parts = questionParts(tail, question);
    const ask = parts.ask.map((line) => line.text.trimEnd());
    return {
      question,
      ask,
      // Under a tab row the context is the agent's message, the
      // conversation's last turn already; Codex's (no row) says why it asks.
      context: parts.tabs.length > 0 && parts.tabKeys !== "pages" ? [] : parts.context.map((line) => line.text.trimEnd()),
      tabs: parts.tabs,
      tabFocus: parts.tabFocus,
      tabSubmit: parts.tabSubmit,
      tabKeys: parts.tabKeys,
      // Two questions of one dialog can offer the same rows (two yes/no
      // questions): the step they are on tells them apart.
      signature: parts.tabs.length > 0
        ? [selectSignature(question), tabsKey(parts.tabs), `@${parts.tabFocus ?? ""}`, ...ask].join("\n")
        : selectSignature(question),
      working: null,
      status,
      stray: false,
      screen: [],
      suggestion: "",
      openCodeQueued: false,
    };
  }
  const working = agentWork(lines);
  // `inputFrameStart` answers the screen's length when it finds no input box
  // (or the box-like row is a dialog's highlighted option).
  const stray = !working && noFrame && lines.some((line) => line.text.trim() !== "");
  const transcriptWriteFailed = agentFamily(agentLabel) === "claude" && !noFrame
    && lines.slice(frameStart).some((line) => TRANSCRIPT_WRITE_WARNING.test(line.text));
  return {
    ...NO_LIVE, working, status, stray, screen: stray ? strayScreen(lines.map((line) => line.text)) : [],
    transcriptWriteFailed: transcriptWriteFailed || undefined,
    unsavedReply: transcriptWriteFailed && !working ? readUnsavedReply(screen[start - 1], tail, agentLabel) : undefined,
    // Off the raw rows, as Send now and the pull read them: readable lines
    // drop the box's `┃`, which is what tells the full TUI's queued row from
    // output (OpenCode 2.4.4, 2026-12-03).
    openCodeQueued: agentFamily(agentLabel) === "opencode" && queuedHintShown(bufferRows(buffer), "opencode"),
    // Only an idle box holds one; a busy row means a turn is running.
    suggestion: working ? "" : readPromptSuggestion(lines, agentLabel),
  };
}

function strayScreen(rows: string[]): string[] {
  let end = rows.length;
  while (end > 0 && !rows[end - 1].trim()) end -= 1;
  let start = Math.max(0, end - STRAY_SCREEN_ROWS);
  while (start < end && !rows[start].trim()) start += 1;
  return rows.slice(start, end).map((row) => row.trimEnd());
}

function tabsKey(tabs: readonly QuestionTab[]): string {
  return tabs.map((tab) => `${tab.answered ? "✓" : "☐"}${tab.label}`).join("\n");
}

/** Whether two readings would draw the same: the Reader re-renders only then. */
export function sameReaderLive(a: ReaderLive, b: ReaderLive): boolean {
  return a.signature === b.signature
    && a.ask.join("\n") === b.ask.join("\n")
    && a.context.join("\n") === b.context.join("\n")
    && tabsKey(a.tabs) === tabsKey(b.tabs)
    && a.tabFocus === b.tabFocus
    && a.tabSubmit === b.tabSubmit
    && a.tabKeys === b.tabKeys
    && (a.working === null) === (b.working === null)
    && a.working?.elapsed === b.working?.elapsed
    && a.working?.tokens === b.working?.tokens
    && a.working?.effort === b.working?.effort
    && a.stray === b.stray
    && a.screen.join("\n") === b.screen.join("\n")
    && a.suggestion === b.suggestion
    && a.openCodeQueued === b.openCodeQueued
    && a.transcriptWriteFailed === b.transcriptWriteFailed
    && a.unsavedReply?.prompt === b.unsavedReply?.prompt
    && a.unsavedReply?.text === b.unsavedReply?.text
    && sameStatus(a.status, b.status);
}

function sameStatus(a: SessionStatus | null, b: SessionStatus | null): boolean {
  if (!a || !b) return a === b;
  return a.model === b.model && a.effort === b.effort && a.branch === b.branch
    && a.context === b.context && a.mode === b.mode && a.modeHidden === b.modeHidden && a.codexPermission === b.codexPermission && a.path === b.path && a.goal === b.goal;
}

/**
 * The model picker the Reader's model chip opened (`/model`, or OpenCode's
 * palette), read off the whole screen: the picker replaces the input box, so
 * it is not in the part `readReaderLive` reads. The phone's model sheet reads
 * it the same way — the session's own rows, not a list Tabtivity believes in.
 */
export function readModelPicker(buffer: ReadableBufferLike, agentLabel: string): SelectPrompt | null {
  const { lines } = readableScreen(buffer, READER_ROWS);
  if (isAntigravityTab(agentLabel)) return readAntigravityPicker(lines);
  if (isOpenCodeTab(agentLabel)) return readOpenCodePicker(lines);
  return isCopilotTab(agentLabel) ? readCopilotPicker(lines) : readSelectPrompt(lines, agentLabel);
}

/** The effort slider Antigravity's `Switch Model` dialog draws under the row
 * its highlight is on: model and effort are one dialog there, so the effort is
 * read off the same screen as the models, for whichever model is highlighted. */
export function readAntigravitySlider(buffer: ReadableBufferLike): AntigravityEffort | null {
  return readAntigravityEffort(readableScreen(buffer, READER_ROWS).lines);
}

/** The frame of OpenCode's picker on screen, rows and headings as drawn:
 * what `OpenCodePickerWalk` puts the whole list together from. */
export function readOpenCodeModelPage(buffer: ReadableBufferLike): OpenCodePickerPage | null {
  return readOpenCodePickerPage(readableScreen(buffer, READER_ROWS).lines);
}

/** The frame of Copilot's picker on screen: a slice of its list, which the
 * walk (`OpenCodePickerWalk` with `COPILOT_WALK`) puts together. */
export function readCopilotModelPage(buffer: ReadableBufferLike): CopilotPickerPage | null {
  return readCopilotPickerPage(readableScreen(buffer, READER_ROWS).lines);
}

/** The keys that answer the picker with `option`: OpenCode's is answered by
 * typing into its search field (the row's own query, provider and all), every
 * other one by walking its highlight. */
export function modelPickKeys(picker: SelectPrompt, option: SelectOption, agentLabel: string): string[] {
  if (isOpenCodeTab(agentLabel)) return option.keys ? [...option.keys] : openCodePickKeys(option.label);
  return selectKeys(picker.current, option.index);
}

/** The keystrokes that answer `question` with `option`: arrows from the
 * highlighted row, then Enter — or the row's own keys (`answerRowKeys`) —
 * what the phone sends for a tapped row.
 *
 * None for Claude Code's free-text row (`freeTextRow`): Enter on its empty
 * field does not pick it, it turns the whole question down ("User declined to
 * answer questions", 2.1.288). That row is answered with words
 * (`answerTextKeys`). */
export function answerKeys(question: SelectPrompt, option: SelectOption): string[] {
  if (freeTextRow(option)) return [];
  return answerRowKeys(question, option);
}

/** The keystrokes that answer `question`'s free-text row with `text` — the
 * phone's (`freeTextWrites`). None for blank words. */
export function answerTextKeys(question: SelectPrompt, option: SelectOption, text: string): string[] {
  return freeTextRow(option) ? freeTextWrites(question.current, option, text, !!question.stash) : [];
}

export { freeTextRow, UNNUMBERED };

/** The keys that move `live`'s several-question dialog from step `from` to
 * step `to` — Claude Code's ←/→, Codex's PageUp/PageDown; the answers given
 * so far stay, so one can be changed before it is sent. */
export function tabStepKeys(live: Pick<ReaderLive, "tabKeys"> & { question?: SelectPrompt | null }, from: number, to: number): string[] {
  return stashFirst(live.question, questionTabKeys(from, to, live.tabKeys));
}
