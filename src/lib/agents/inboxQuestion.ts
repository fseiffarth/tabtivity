/**
 * The question an agent tab is waiting on, as the phone's Inbox may answer it
 * (`docs/ui_redesign_plan.md`, step 3). The screen is read with the phone's
 * own parser (`readReaderLive`); buttons are offered only where the session's
 * own record holds the same call:
 *
 * - a Claude `Bash` permission dialog whose fenced command is, to the last
 *   character (the pane's line breaks aside), a waiting shell call's;
 * - one single-choice Claude question (`AskUserQuestion`) whose rows are the
 *   waiting entry's answers.
 *
 * Anything else carries its words and no options: the card opens the chat.
 * The text here is raw; the sidecar masks it (`mobile_control/host/answer.rs`).
 */

import type { SessionTranscript } from "../../../mobile-web/src/api";
import { mergeAskedQuestion, waitingQuestion } from "../../../mobile-web/src/terminal/askedQuestion";
import { isPermissionDialog } from "../../../mobile-web/src/terminal/permissionSubject";
import { readableScreen } from "../../../mobile-web/src/terminal/readableScreen";
import { answerRowKeys, freeTextRow, type SelectOption, type SelectPrompt } from "../../../mobile-web/src/terminal/selectPrompt";
import { agentFamily } from "../../../shared/agentComposer";
import { textBuffer } from "./agentModel";
import { READER_ROWS, readReaderLive, type ReaderLive } from "./readerLive";

/** The bounds of what is offered; the sidecar holds them again. */
export const QUESTION_TEXT_CHARS = 600;
export const QUESTION_COMMAND_CHARS = 2000;
export const QUESTION_COMMAND_LINES = 30;
export const QUESTION_LABEL_CHARS = 200;
export const QUESTION_OPTIONS = 8;
/** `selectPrompt`'s own cut of a row's label: at it, the words may be short. */
const PARSER_LABEL_CHARS = 160;

export interface InboxQuestion {
  text: string;
  command?: string;
  /** The buttons, in order; empty: only the chat can answer. */
  options: string[];
}

export interface InboxReading {
  question: InboxQuestion;
  /** What tells this question from every other one this tab ever asks. */
  identity: string;
  /** The dialog as read, and the screen row behind each of `options`. */
  prompt: SelectPrompt;
  picks: SelectOption[];
}

/** Every blank taken out: the pane breaks a line where it likes. */
const squash = (text: string): string => text.replace(/\s+/gu, "");

const clip = (text: string): string => (text.length > QUESTION_TEXT_CHARS ? `${text.slice(0, QUESTION_TEXT_CHARS - 1)}…` : text);

function textOnly(live: ReaderLive, prompt: SelectPrompt): InboxReading {
  const text = clip((live.ask.join("\n").trim() || prompt.title || "").trim());
  return { question: { text, options: [] }, identity: JSON.stringify(["chat", text]), prompt, picks: [] };
}

/** A row's whole words. A permission dialog's row has no note: what reads as
 * one without the pane's width is the label's own wrapped end. */
const rowLabel = (option: SelectOption): string => (option.description ? `${option.label} ${option.description}` : option.label);

/** Rows a tap can answer by walking the highlight and pressing Enter. */
const plainRow = (option: SelectOption): boolean =>
  !option.keys && !option.toggle && !option.expander && !option.unavailable && option.input === undefined && option.label.length < PARSER_LABEL_CHARS;

function offerable(prompt: SelectPrompt, picks: SelectOption[], labels: string[]): boolean {
  return !prompt.readOnly && !prompt.hidden && !prompt.multiSelect && !prompt.review
    && prompt.current >= 0
    && picks.length >= 2 && picks.length <= QUESTION_OPTIONS
    && labels.every((label) => label.length > 0 && label.length <= QUESTION_LABEL_CHARS)
    && picks.every((pick) => answerRowKeys(prompt, pick).slice(-1)[0] === "\r");
}

/** The command a Claude `Bash` dialog fences between its two dashed rules,
 * when both are on screen and the dialog's question follows the second. */
function fencedBashCommand(screen: string, live: ReaderLive): string | null {
  const { lines } = readableScreen(textBuffer(screen), READER_ROWS);
  const fences = lines.flatMap((line, index) => (line.afterFence ? [index] : []));
  if (fences.length < 2) return null;
  const [from, to] = fences.slice(-2);
  if (!lines.slice(Math.max(0, from - 8), from).some((line) => /^\s*Bash command\b/u.test(line.text))) return null;
  const asked = live.ask.find((line) => line.trim())?.trim();
  if (!asked || !lines.slice(to).some((line) => line.text.trim() === asked)) return null;
  return lines.slice(from, to).map((line) => line.text).join("\n");
}

function commandReading(screen: string, live: ReaderLive, prompt: SelectPrompt, transcript: SessionTranscript): InboxReading | null {
  const fenced = fencedBashCommand(screen, live);
  if (fenced === null) return null;
  // Exactly one command may be waiting: with a second one (parallel calls), a
  // dialog could show its words and approve the other, since what is on
  // screen is partly the command's own text. Which one a dialog is about is
  // then the chat's to show.
  const waiting = (transcript.shells ?? []).filter((shell) => !shell.background);
  const call = waiting[waiting.length - 1];
  if (!call || new Set(waiting.map((shell) => shell.command)).size !== 1) return null;
  if (call.cut || squash(call.command) !== squash(fenced) || squash(fenced) === "") return null;
  const command = call.command;
  if (!call.at || command.length > QUESTION_COMMAND_CHARS || command.split("\n").length > QUESTION_COMMAND_LINES) return null;
  const picks = prompt.options.filter((option) => !freeTextRow(option));
  const options = picks.map(rowLabel);
  const text = live.ask.join("\n").trim();
  if (!picks.every(plainRow) || !offerable(prompt, picks, options) || !text || text.length > QUESTION_TEXT_CHARS) return null;
  return { question: { text, command, options }, identity: JSON.stringify(["command", call.at, command, text, options]), prompt, picks };
}

function askReading(live: ReaderLive, transcript: SessionTranscript): InboxReading | null {
  const entry = waitingQuestion(transcript.entries ?? []);
  const asked = entry?.questions;
  if (!entry?.at || !live.question || asked?.length !== 1 || asked[0].multiSelect) return null;
  const answers = asked[0].options ?? [];
  // A sample beside an answer is part of what is chosen; the card shows none.
  if (answers.some((answer) => answer.preview)) return null;
  const card = mergeAskedQuestion(entry, {
    question: live.question, ask: live.ask, context: live.context, tabs: live.tabs,
    tabFocus: live.tabFocus, tabSubmit: live.tabSubmit, tabKeys: live.tabKeys,
  });
  if (card?.kind !== "merged") return null;
  const prompt = card.question;
  const picks = prompt.options.slice(0, answers.length);
  const options = picks.map((pick) => pick.label);
  const text = asked[0].question.trim();
  if (!offerable(prompt, picks, options) || !text || text.length > QUESTION_TEXT_CHARS) return null;
  return { question: { text, options }, identity: JSON.stringify(["ask", entry.at, text, options]), prompt, picks };
}

/**
 * The question on `screen` (a `capture-pane -p` of the tab), or null when it
 * shows no dialog. `transcript` is the tab's stored conversation, null when it
 * could not be read: then nothing is offered.
 */
export function readInboxQuestion(screen: string, agentLabel: string, transcript: SessionTranscript | null): InboxReading | null {
  const live = readReaderLive(textBuffer(screen), agentLabel);
  const prompt = live.question;
  if (!prompt) return null;
  if (transcript && agentFamily(agentLabel) === "claude" && !prompt.review) {
    const reading = isPermissionDialog(prompt, live.tabs.length)
      ? commandReading(screen, live, prompt, transcript)
      : askReading(live, transcript);
    if (reading) return reading;
  }
  const fallback = textOnly(live, prompt);
  return fallback.question.text ? fallback : null;
}
