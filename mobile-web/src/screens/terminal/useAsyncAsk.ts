// Codex's async question (`request_user_input_async`, 0.169.0) answered from
// the chat. The agent works on while it waits in Codex's queue, which nothing
// on the screen shows but a `? 1 question · shift+← to answer` hint; the chat
// shows it from the conversation (`TranscriptEntry.asking`). A tap on a row
// opens Codex's own picker (shift+←) and, once the live screen reads it as
// that question (`readQueuedPicker`), walks the highlight to the row there —
// the same keys a live question's tap sends (`useLiveQuestion`). Words typed
// as the answer go into the picker's `Other`, or into the bare field a
// question without options opens (0.172.0). Any other prompt the agent got
// takes the question out of that queue, queued ones included: the answer is
// then sent as a prompt that names it (`replyPrompt`).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type AskedQuestion } from "../../api";
import { type ReadableLine } from "../../terminal/readableScreen";
import { selectKeys, selectMoveKeys } from "../../terminal/selectPrompt";
import { MODEL_PICKER_WAIT } from "./terminalShared";

/** shift+← — Codex opens the oldest queued question. */
export const OPEN_QUEUED_QUESTION = "\u001b[1;2D";

/** An answer: the option's row (0-based), or the words typed instead. */
export type AsyncAnswer = number | string;

/** The row a tap answers with, while Codex's picker is coming up; typed words
 * stand on the row after the options. */
export type AsyncAskSending = { key: string; question: number; row: number; answer: AsyncAnswer; asked: AskedQuestion };

export type AsyncAsk = {
  sending: AsyncAskSending | null;
  /** `key`: the chat turn; `asked`: the question as the agent asked it, whose
   * words and options the picker must match before a row is taken. */
  pick: (key: string, asked: AskedQuestion, question: number, answer: AsyncAnswer) => void;
};

const words = (text: string) => text.replace(/\s+/gu, " ").trim();

/** The footer Codex draws under the queue's picker. Once the rows are taller
 * than the area it also says `option N/M` (the highlight, of the rows with
 * `Other`), and a narrow pane wraps it over two lines. */
const PICKER_FOOTER = /^enter submit \^\] skip (?:option (\d+)\/(\d+) )?shift\+→ main prompt\b( shift\+← next question)?$/u;
const PICKER_ROW = /^\s*([›>])?\s*(\d{1,2})\.\s+(\S.*)$/u;
/** The empty field of a question without options. */
const PICKER_FIELD = "Type your answer";
/** The hint over the composer while questions wait in the queue. Anything else
 * there (`edit last queued message`) makes shift+← do something else. */
const QUEUE_COUNT = /^\? \d+ questions?$/u;
const QUEUE_HINT = /^shift\+←\s+to answer$/u;
const HINT_REACH = 10;
/** Queued questions shift+← is walked past to reach the one answered. */
const MAX_STEPS = 8;
/** The asks Tabtivity keeps carry at most this many options. */
const MAX_ASKED_OPTIONS = 12;
/** Lines under the footer's start it may take up, and that may follow it. */
const FOOTER_REACH = 4;
/** Longest wrapped title, in lines. */
const WRAP_REACH = 6;

/** The queue's picker as it is on screen: the highlighted row's printed number
 * (1-based, `Other` last; 0 where there are no rows, only the field), and the
 * words its `Other` row or field already holds. */
export type QueuedPicker = { current: number; typed?: string };

/** shift+← would open the oldest queued question now. */
export function queuedQuestionHint(lines: readonly { text: string }[]): boolean {
  const bottom = lines.map((line) => words(line.text)).filter(Boolean).slice(-HINT_REACH);
  return bottom.some((text, index) => QUEUE_HINT.test(text) && QUEUE_COUNT.test(bottom[index - 1] ?? ""));
}

/** The footer of Codex's queue picker among the last lines, and where it
 * starts. It is what says the picker is the queue's, not a blocking question's. */
export function queuedPickerFooter(lines: readonly { text: string }[]): { start: number; highlight?: number; total?: number; next?: boolean } | null {
  const filled: number[] = [];
  for (let index = lines.length - 1; index >= 0 && filled.length < FOOTER_REACH; index -= 1) if (lines[index].text.trim()) filled.unshift(index);
  for (let first = filled.length - 1; first >= 0; first -= 1) {
    if (!words(lines[filled[first]].text).startsWith("enter submit")) continue;
    const found = PICKER_FOOTER.exec(words(filled.slice(first).map((index) => lines[index].text).join(" ")));
    if (found) return { start: filled[first], ...(found[1] ? { highlight: Number(found[1]), total: Number(found[2]) } : {}), ...(found[3] ? { next: true } : {}) };
  }
  return null;
}

/** The queue's picker when it is the one asking `asked`, however much of its
 * list the area shows. A list taller than the area scrolls with the highlight
 * and drops the queue's heading, so the question is found by its words above
 * the rows, and each row seen is held to the asked option of that number
 * (the last row seen may be cut short; `Other` follows the options). `null`
 * for another question, a blocking one, or rows that do not add up. */
export function readQueuedPicker(
  lines: readonly { text: string }[],
  asked: { question: string; options?: readonly { label: string }[] },
): QueuedPicker | null {
  const options = asked.options ?? [];
  const question = words(asked.question);
  const footer = queuedPickerFooter(lines);
  if (!footer || !question) return null;
  let rows = -1;
  for (let start = footer.start - 1; start >= 0 && rows < 0; start -= 1) {
    for (let end = start; end < Math.min(footer.start, start + WRAP_REACH); end += 1) {
      if (words(lines.slice(start, end + 1).map((line) => line.text).join(" ")) === question) {
        rows = end + 1;
        break;
      }
    }
  }
  if (rows < 0) return null;
  if (options.length === 0) {
    const field = words(lines.slice(rows, footer.start).map((line) => line.text).join(" "));
    return !field ? null : field === PICKER_FIELD ? { current: 0 } : { current: 0, typed: field };
  }
  const seen: { number: number; label: string; marked: boolean }[] = [];
  for (let index = rows; index < footer.start; index += 1) {
    const text = lines[index].text;
    if (!text.trim()) continue;
    const row = PICKER_ROW.exec(text);
    const last = seen[seen.length - 1];
    if (row && (!last || Number(row[2]) === last.number + 1)) seen.push({ number: Number(row[2]), label: words(row[3]), marked: !!row[1] });
    else if (last) last.label = words(`${last.label} ${text}`);
  }
  if (seen.length === 0) return null;
  const marked = seen.filter((row) => row.marked);
  if (marked.length > 1) return null;
  if (footer.highlight !== undefined && marked[0] && footer.highlight !== marked[0].number) return null;
  const current = marked[0]?.number ?? footer.highlight;
  if (current === undefined) return null;
  const total = options.length + 1;
  // A list that fits shows every row; a taller one says how many it has.
  if (footer.total === undefined ? seen.length !== total || seen[0].number !== 1 : footer.total !== total && options.length < MAX_ASKED_OPTIONS) return null;
  let typed: string | undefined;
  for (const [position, row] of seen.entries()) {
    if (row.number > total) return null;
    if (row.number === total) {
      if (row.label !== "Other") typed = row.label;
      continue;
    }
    const label = words(options[row.number - 1].label);
    if (label !== row.label && !(position === seen.length - 1 && label.startsWith(row.label))) return null;
  }
  return typed === undefined ? { current } : { current, typed };
}

/** The keys that walk the picker's highlight to option `row` (0-based) and
 * accept it. */
export function queuedPickerKeys(picker: QueuedPicker, row: number): string[] {
  return selectKeys(picker.current - 1, row);
}

/** What tells one question of the queue's picker from the next: the rows over
 * its footer, without the ones that tick (`• Working (8s …`). */
export function queuedPickerText(lines: readonly { text: string }[]): string {
  const footer = queuedPickerFooter(lines);
  return footer ? lines.slice(0, footer.start).map((line) => words(line.text)).filter((text) => text && !text.startsWith("•")).slice(-WRAP_REACH * 2).join("\n") : "";
}

/** The writes that answer the picker on screen: the walk to a row, or the
 * typed words on its `Other` (the row after the options) or in its bare field,
 * as one line, then Enter. None where words typed elsewhere already stand. */
export function queuedAnswerWrites(picker: QueuedPicker, asked: { question: string; options?: readonly { label: string }[] }, answer: AsyncAnswer): string[] {
  const options = asked.options ?? [];
  if (typeof answer === "number") return options[answer] ? queuedPickerKeys(picker, answer) : [];
  const line = words(answer);
  if (!line || picker.typed !== undefined) return [];
  return [...(options.length > 0 ? selectMoveKeys(picker.current - 1, options.length) : []), line, "\r"];
}

/** The prompt that answers a question Codex no longer holds in its queue,
 * headed as Codex heads an answered one; none when nothing answers it. */
export function replyPrompt(asked: AskedQuestion, answer: AsyncAnswer): string | null {
  const said = typeof answer === "number" ? asked.options?.[answer]?.label : answer.trim();
  return said ? `Re: ${words(asked.question)}\n${said}` : null;
}

export function useAsyncAsk({ deliver, liveTail, say }: {
  deliver: (writes: string[]) => boolean;
  liveTail: readonly ReadableLine[];
  /** Sends an ordinary prompt. */
  say: (text: string) => boolean;
}): AsyncAsk {
  const [sending, setSending] = useState<AsyncAskSending | null>(null);
  /** What the screen showed at the last shift+←, and how many went. */
  const opened = useRef({ screen: "", steps: 0 });
  const pick = useCallback((key: string, asked: AskedQuestion, question: number, answer: AsyncAnswer) => {
    // Its picker is up already (opened from the keys bar, or a tap before).
    const picker = readQueuedPicker(liveTail, asked);
    if (picker) {
      deliver(queuedAnswerWrites(picker, asked, answer));
      return;
    }
    const footer = queuedPickerFooter(liveTail);
    if (!footer?.next && !(!footer && queuedQuestionHint(liveTail))) {
      const reply = footer || liveTail.length === 0 ? null : replyPrompt(asked, answer);
      if (reply) say(reply);
      return;
    }
    opened.current = { screen: queuedPickerText(liveTail), steps: 1 };
    if (deliver([OPEN_QUEUED_QUESTION])) setSending({ key, question, row: typeof answer === "number" ? answer : asked.options?.length ?? 0, answer, asked });
  }, [deliver, liveTail, say]);
  useEffect(() => {
    if (!sending) return;
    const picker = readQueuedPicker(liveTail, sending.asked);
    if (picker) {
      // Codex lists the rows as asked, then its own `Other`.
      setSending(null);
      deliver(queuedAnswerWrites(picker, sending.asked, sending.answer));
      return;
    }
    // An older question came up: on to the next, once for each shown.
    const screen = queuedPickerText(liveTail);
    if (!queuedPickerFooter(liveTail)?.next || screen === opened.current.screen || opened.current.steps >= MAX_STEPS) return;
    opened.current = { screen, steps: opened.current.steps + 1 };
    deliver([OPEN_QUEUED_QUESTION]);
  }, [sending, liveTail, deliver]);
  useEffect(() => {
    if (!sending) return;
    // Another question came up first (an older one in the queue), or none
    // did: the live card shows what is there; the tap is given back. Timed
    // from the tap alone — the working agent repaints every second.
    const timer = window.setTimeout(() => setSending(null), MODEL_PICKER_WAIT);
    return () => window.clearTimeout(timer);
  }, [sending]);
  return useMemo(() => ({ sending, pick }), [sending, pick]);
}
