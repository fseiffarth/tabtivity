import type { ReactNode } from "react";
import { useT } from "../../../../src/lib/i18n";
import { isUntested } from "../../../../src/lib/untested";
import { questionOf } from "../../answerApi";
import { lastPrompt } from "../../agentPrompts";
import type { ActivityTab } from "../../api";
import type { InboxAnswers } from "./useInboxAnswers";

/**
 * One asking agent's card: the row that opens its chat, what it asks, and —
 * where the desktop offered them — a button per answer, else Open chat. A
 * desktop that says nothing of the question leaves the one Answer button,
 * which opens the chat.
 */
export function InboxAsk({ tab, head, only, aiOff, answers, open }: {
  tab: ActivityTab;
  /** The tab's row, as the other bands draw theirs. */
  head: (disabled: boolean) => ReactNode;
  /** The one agent asking: violet marks one next step. With several, none of
   * them is it, and a row of violet buttons would invite a slip. */
  only: boolean;
  aiOff: boolean;
  answers: InboxAnswers;
  open: () => void;
}) {
  const t = useT();
  const asked = lastPrompt(tab);
  const question = questionOf(tab);
  const done = !!question && answers.sent(question);
  const note = answers.note(tab.id);
  const sending = answers.sending === tab.id;
  const options = question && !done && !aiOff && tab.available ? question.options : [];
  return <article className="inbox-ask" aria-label={tab.label} aria-busy={sending}>
    {head(sending)}
    {asked && !question && <p>{t("lantern.phone.quay.youAsked", { text: asked.text })}</p>}
    {question && <div className="inbox-question">
      <p>{question.text}</p>
      {question.command && <pre aria-label={t("mobile.inbox.command")}><code>{question.command}</code></pre>}
    </div>}
    {note && <p className="inbox-ask-note" role="alert">{note.kind === "changed" ? t("mobile.inbox.questionChanged") : t("mobile.inbox.answerFailed", { reason: note.reason })}</p>}
    {done && <p className="inbox-ask-note" role="status">{t("mobile.inbox.answerSent")}</p>}
    {options.length > 0 && question && <div className="inbox-options">
      {options.map((label, index) => <button
        key={`${question.signature}:${index}`}
        className={only && index === 0 ? "inbox-act primary" : "inbox-act"}
        disabled={answers.sending !== null}
        onClick={() => answers.answer(tab, question, index)}
      >{label}</button>)}
      {isUntested("mobile.inbox.answer") && <span className="untested">{t("mobile.newTab.untested")}</span>}
    </div>}
    {/* With buttons to answer, the row above is the way into the chat. */}
    {options.length === 0 && <button className={only && !done ? "inbox-act primary" : "inbox-act"} disabled={sending} onClick={open}>{question ? t("mobile.inbox.openChat") : t("lantern.phone.quay.answer")}</button>}
  </article>;
}
