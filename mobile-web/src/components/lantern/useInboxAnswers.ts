// The Inbox's answers in flight: one at a time, and each question once.
import { useRef, useState } from "react";
import { answerQuestion, type TabQuestion } from "../../answerApi";
import { ApiError, type ActivityTab } from "../../api";
import { describeFailure } from "../../connection";

export interface InboxAnswers {
  /** The tab whose answer is on its way: its card is disabled. */
  sending: string | null;
  /** Whether this very question was answered from here. */
  sent: (question: TabQuestion) => boolean;
  /** What a tab's card says after a refusal, until the next answer. */
  note: (tabId: string) => { kind: "changed" } | { kind: "failed"; reason: string } | null;
  answer: (tab: ActivityTab, question: TabQuestion, option: number) => void;
}

/** `reread`: read the activity list again, so a card shows what is asked now. */
export function useInboxAnswers(reread: () => void): InboxAnswers {
  const [sending, setSending] = useState<string | null>(null);
  const [sent, setSent] = useState<ReadonlySet<string>>(() => new Set());
  const [notes, setNotes] = useState<Record<string, ReturnType<InboxAnswers["note"]>>>({});
  /** State lands a render later; a second tap must not wait for it. */
  const busy = useRef(false);
  const run = async (tab: ActivityTab, question: TabQuestion, option: number) => {
    if (busy.current || sent.has(question.signature)) return;
    busy.current = true;
    setSending(tab.id);
    setNotes((all) => ({ ...all, [tab.id]: null }));
    try {
      await answerQuestion(tab.id, question.signature, option);
      setSent((all) => new Set(all).add(question.signature));
    } catch (reason) {
      const changed = reason instanceof ApiError && reason.status === 409 && reason.code === "question_changed";
      setNotes((all) => ({ ...all, [tab.id]: changed ? { kind: "changed" } : { kind: "failed", reason: describeFailure(reason) } }));
    } finally {
      busy.current = false;
      setSending(null);
      reread();
    }
  };
  return {
    sending,
    sent: (question) => sent.has(question.signature),
    note: (tabId) => notes[tabId] ?? null,
    answer: (tab, question, option) => void run(tab, question, option),
  };
}
