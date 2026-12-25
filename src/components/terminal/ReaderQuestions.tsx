import { Fragment, useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from "react";
import { useT, type TranslationKey } from "../../lib/i18n";
import { freeTextRow, UNNUMBERED, type ReaderLive } from "../../lib/agents/readerLive";
import { permissionSubjectLabel, type PermissionSubject } from "../../../mobile-web/src/terminal/permissionSubject";
import { CheckboxIcon, SquareIcon } from "../common/icons/Icon";
import { registerQuestionField } from "../../lib/agents/readerSteering";
import { UntestedTag } from "../common/UntestedTag";
import { onQuestionLink, QuestionText as SharedQuestionText } from "../../../mobile-web/src/components/QuestionText";
import { pasteIntoAgentBox, spliceSpaced } from "../../lib/terminal/terminalDrop";
import type { AskedQuestion } from "../../../mobile-web/src/api";
import type { AsyncAnswer } from "../../../mobile-web/src/screens/terminal/useAsyncAsk";

/** The mark Claude Code asks agents to put on the option they would pick,
 * shown as a tag beside the label (the phone's `QuestionList` does the same). */
const RECOMMENDED = /\s+\(Recommended\)$/u;

/** Enter in a typed answer's field: it sends by itself, never left to the
 * form's implicit submit (WebKitGTK's did not fire there). Shift+Enter and
 * an IME's Enter stay the field's. */
function enterSends(event: KeyboardEvent<HTMLInputElement>): boolean {
  return event.key === "Enter" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey
    && !event.nativeEvent.isComposing;
}

/** The reader's answer rows that can be picked right now. */
export const OPTION_BUTTONS_ROOT = ".terminal-reader, .reader-side-chat-body";
const OPTION_BUTTONS = "button.terminal-reader-option:not(:disabled)";

/** Moves the keyboard from the composer onto the open question's rows: the
 * row the CLI has highlighted, else the first. False when none can be picked. */
export function focusQuestionOption(from: Element): boolean {
  const root = from.closest(OPTION_BUTTONS_ROOT);
  const rows = root ? Array.from(root.querySelectorAll<HTMLButtonElement>(OPTION_BUTTONS)) : [];
  const row = rows.find((candidate) => candidate.classList.contains("current")) ?? rows[0];
  row?.focus();
  return !!row;
}

/** A question's words with its web addresses as the Chat's web links
 * (`SharedQuestionText`, the phone's, in the desktop's `web-link` dress): a
 * click or Enter goes to `openWebAt`, which names the address and asks. */
function QuestionText({ text }: { text: string }) {
  return <SharedQuestionText text={text} className="md-link web-link" />;
}

/** ↑/↓ (Home/End) walk focus over the answer rows, Enter or Space picks the
 * focused one; ↑ off the first row goes back to the composer. */
function walkQuestionOptions(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
  // The free-text row's field keeps its own caret keys.
  if (!(event.target instanceof HTMLButtonElement)) return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(OPTION_BUTTONS));
  const at = rows.indexOf(event.target);
  if (at < 0) return;
  event.preventDefault();
  const next = event.key === "Home" ? 0
    : event.key === "End" ? rows.length - 1
    : at + (event.key === "ArrowUp" ? -1 : 1);
  if (next < 0) {
    event.currentTarget.closest(OPTION_BUTTONS_ROOT)?.querySelector<HTMLTextAreaElement>(".terminal-reader-composer textarea")?.focus();
    return;
  }
  rows[Math.min(next, rows.length - 1)]?.focus();
}

/** The choice the session waits on, as buttons: what it was drawn onto (a
 * permission prompt's command or diff), an agent question's headers as chips,
 * its question, then one row per option. A click sends the arrow keys and
 * Enter a walked highlight would. A question that asks several has its
 * headers as steps: ←/→ and a click on one walk the dialog's tabs, so an
 * answer can be changed before Submit. Claude Code's "Type something." row
 * opens a field under it instead: its answer is words, sent as the phone's
 * are (`answerTextKeys`). Files pasted into that field go to the tab
 * folder's inbox and in as `@` references, as the composer takes them. */
export function LiveQuestion({ ptyId, live, subject, answered, failure, busy, onAnswer, onType, onStep }: {
  /** The agent's pane: where a file pasted into the typed answer is stored. */
  ptyId: string;
  live: ReaderLive;
  /** What a permission dialog waits on, from the stored session. */
  subject: PermissionSubject | null;
  /** A row was clicked and the session has not redrawn yet. */
  answered: boolean;
  /** The last answer's keys never reached the session, and why. */
  failure: "aiOff" | "write" | null;
  /** Keys of any kind are on their way: nothing can be clicked. */
  busy: boolean;
  onAnswer: (index: number) => void;
  /** Answers the free-text row `index` with `text`. */
  onType: (index: number, text: string) => void;
  /** Walks the tab row from step `from` to step `to`. */
  onStep: (from: number, to: number) => void;
}) {
  const t = useT();
  /** The free-text row whose field is open, and what is typed in it. A field
   * belongs to the dialog step it was opened on. */
  const [typing, setTyping] = useState<number | null>(null);
  const [typed, setTyped] = useState("");
  const typedBox = useRef<HTMLInputElement>(null);
  /** Why a file pasted into the field did not make it. */
  const [pasteError, setPasteError] = useState<TranslationKey | null>(null);
  useEffect(() => {
    setTyping(null);
    setTyped("");
    setPasteError(null);
  }, [live.signature]);
  // Keyboard steering's digit on the free-text row opens this field (the
  // terminal behind the Chat view cannot take the words).
  useEffect(() => registerQuestionField(ptyId, (index) => setTyping(index)), [ptyId]);
  /** Files copied in the file manager, or a screenshot, pasted into the
   * field: stored in the inbox, their `@` references typed at the caret. */
  const onTypedPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    setPasteError(null);
    pasteIntoAgentBox(event, ptyId, ({ text, error }) => {
      if (error) setPasteError(error);
      if (!text) return;
      const box = typedBox.current;
      setTyped((current) =>
        spliceSpaced(current, box ? Math.min(box.selectionEnd ?? current.length, current.length) : current.length, text));
      box?.focus();
    });
  };
  const question = live.question;
  if (!question) return null;
  const sendTyped = (index: number) => {
    if (!typed.trim()) return;
    onType(index, typed);
  };
  const last = live.tabs.length - (live.tabSubmit ? 0 : 1);
  const stepped = last > 0;
  const focus = live.tabFocus;
  const tabClass = (answeredTab: boolean, index: number) =>
    [answeredTab && "answered", index === focus && "current"].filter(Boolean).join(" ") || undefined;
  return (
    <div className="terminal-reader-question" role="group" aria-label={t("terminal.reader.question")}>
      <small className="terminal-reader-question-head">{t("terminal.reader.question")} <UntestedTag id="terminal.reader.questionKeys" /> <UntestedTag id="terminal.reader.trustPath" /> <UntestedTag id="terminal.reader.questionLinks" /></small>
      {question.source === "opencode" && <UntestedTag id="agents.opencode.questions" />}
      {question.untested && <UntestedTag id={question.untested} />}
      {question.readOnly && <UntestedTag id="terminal.reader.questionWaiting" />}
      {question.byNumber && <UntestedTag id="terminal.reader.questionByNumber" />}
      {question.stash && (
        <small className="terminal-reader-pending-hint">
          {t("terminal.reader.questionStash")}
          <UntestedTag id="terminal.reader.questionStash" />
        </small>
      )}
      {subject && (
        <p className="terminal-reader-question-subject">
          <small>{t(permissionSubjectLabel(subject.kind), { tool: subject.tool })} <UntestedTag id="terminal.reader.permissionSubject" /></small>
          {/* The call as the session recorded it: plain text, never markup. */}
          {subject.subject && <code>{subject.subject}</code>}
        </p>
      )}
      {question.source === "entry" && !question.readOnly && (question.multiSelect || question.options.some((option) => option.preview)) && <UntestedTag id="terminal.reader.questionPreview" />}
      {live.context.length > 0 && <pre className="terminal-reader-question-context">{live.context.join("\n")}</pre>}
      {live.tabs.length > 0 && !stepped && (
        <div className="terminal-reader-question-tabs">
          {live.tabs.map((tab, index) => (
            <span key={index} className={tab.answered ? "answered" : undefined}>{tab.answered && "✓ "}{tab.label}</span>
          ))}
        </div>
      )}
      {stepped && (
        <div className="terminal-reader-question-tabs stepped" role="toolbar" aria-label={t("terminal.reader.questionSteps")}>
          <button
            type="button"
            className="terminal-reader-question-step"
            aria-label={t("terminal.reader.questionPrevious")}
            title={t("terminal.reader.questionPrevious")}
            disabled={busy || focus === 0}
            onClick={() => (focus === null ? onStep(1, 0) : onStep(focus, focus - 1))}
          >←</button>
          {live.tabs.map((tab, index) => (
            <button
              key={index}
              type="button"
              className={tabClass(tab.answered, index)}
              aria-current={index === focus ? "step" : undefined}
              disabled={busy || focus === null || index === focus}
              onClick={() => focus !== null && onStep(focus, index)}
            >{tab.answered && "✓ "}{tab.label}</button>
          ))}
          {live.tabSubmit && (
            <button
              type="button"
              className={tabClass(false, live.tabs.length)}
              aria-current={focus === live.tabs.length ? "step" : undefined}
              disabled={busy || focus === null || focus === live.tabs.length}
              onClick={() => focus !== null && onStep(focus, live.tabs.length)}
            >{t("terminal.reader.questionSubmitStep")}</button>
          )}
          <button
            type="button"
            className="terminal-reader-question-step"
            aria-label={t("terminal.reader.questionNext")}
            title={t("terminal.reader.questionNext")}
            disabled={busy || focus === last}
            onClick={() => (focus === null ? onStep(0, 1) : onStep(focus, focus + 1))}
          >→</button>
          <UntestedTag id="terminal.reader.questionSteps" />
        </div>
      )}
      {live.ask.length > 0 && <p className="terminal-reader-question-ask"><QuestionText text={live.ask.join("\n")} /></p>}
      <div className="terminal-reader-options" onKeyDown={walkQuestionOptions}>
        {question.options.map((option) => {
          const recommended = RECOMMENDED.exec(option.label);
          const label = question.review ? t("terminal.reader.questionSubmitStep") : option.label;
          const freeText = !question.review && freeTextRow(option);
          const open = freeText && typing === option.index;
          const box = question.multiSelect === true && option.ticked !== undefined;
          return (
            <Fragment key={`${option.index}:${option.label}`}>
              <button
                type="button"
                className={option.index === question.current ? "terminal-reader-option current" : "terminal-reader-option"}
                aria-expanded={freeText ? open : undefined}
                aria-pressed={box ? option.ticked : undefined}
                disabled={busy || question.readOnly === true}
                // A click on a link in the description is the link's (`onPathClick`).
                onClick={(event) => onQuestionLink(event.target) ? undefined : freeText ? setTyping(open ? null : option.index) : onAnswer(option.index)}
              >
                <span className="terminal-reader-option-number">{option.number !== UNNUMBERED && option.number}</span>
                <span className="terminal-reader-option-label">
                  <span>
                    {box && <span className="terminal-reader-option-box" aria-hidden="true">{option.ticked ? <CheckboxIcon /> : <SquareIcon />}</span>}
                    <QuestionText text={recommended ? option.label.slice(0, recommended.index) : label} />
                    {recommended && <em className="terminal-reader-recommended">{t("terminal.reader.recommended")}</em>}
                  </span>
                  {option.description && <small><QuestionText text={option.description} /></small>}
                  {/* The agent's sample, as it wrote it: plain text with its
                      line breaks, never markdown or HTML. */}
                  {option.preview && <code className="terminal-reader-option-preview">{option.preview}</code>}
                </span>
              </button>
              {open && (
                <form
                  className="terminal-reader-question-type"
                  onSubmit={(event) => {
                    event.preventDefault();
                    sendTyped(option.index);
                  }}
                >
                  <input
                    ref={typedBox}
                    autoFocus
                    type="text"
                    value={typed}
                    disabled={busy}
                    placeholder={t("mobile.question.typePlaceholder")}
                    aria-label={t("mobile.question.typePlaceholder")}
                    onChange={(event) => setTyped(event.target.value)}
                    onPaste={onTypedPaste}
                    onKeyDown={(event) => {
                      // Enter sends by itself, as the composer's does: the
                      // form's implicit submit never fired in the window.
                      if (enterSends(event)) {
                        event.preventDefault();
                        event.stopPropagation();
                        sendTyped(option.index);
                        return;
                      }
                      if (event.key !== "Escape") return;
                      event.preventDefault();
                      event.stopPropagation();
                      setTyping(null);
                    }}
                  />
                  <button type="submit" className="file-viewer-zoom-btn file-viewer-zoom-text active" disabled={busy || !typed.trim()}>
                    {t("mobile.question.typeSend")}
                  </button>
                  <UntestedTag id="terminal.reader.freeText" />
                  <UntestedTag id="terminal.reader.freeTextPaste" />
                  {option.input === "typed" && <UntestedTag id="terminal.reader.freeTextRetype" />}
                </form>
              )}
            </Fragment>
          );
        })}
      </div>
      {question.options.some((option) => option.input === "write-in")
        ? <UntestedTag id="mobile.question.antigravity" />
        : question.options.some((option) => option.toggle)
        ? <UntestedTag id="terminal.reader.toggleForm" />
        : question.options.some((option) => option.keys) && <UntestedTag id="terminal.reader.codexHooksPage" />}
      {!!question.hidden && <small className="terminal-reader-question-more">{t("terminal.reader.moreChoices")}</small>}
      {question.readOnly && <small className="terminal-reader-question-more" role="status">{t("terminal.reader.questionWaiting")}</small>}
      {answered && <small className="terminal-reader-question-more" role="status">{t("terminal.reader.answering")}</small>}
      {pasteError && typing !== null && <small className="terminal-reader-question-more" role="alert">{t(pasteError)}</small>}
      {failure && <small className="terminal-reader-question-more" role="alert">{t(failure === "aiOff" ? "terminal.reader.answerAiOff" : "terminal.reader.answerFailed")}</small>}
    </div>
  );
}

/** The typed answer to a pending async question: the only way to answer one
 * that came without options. */
function AsyncAnswerBox({ busy, onSend }: { busy?: boolean; onSend: (text: string) => void }) {
  const t = useT();
  const [typed, setTyped] = useState("");
  const send = () => {
    if (busy || !typed.trim()) return;
    onSend(typed);
    setTyped("");
  };
  return (
    <form
      className="terminal-reader-question-type"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <input
        type="text"
        value={typed}
        disabled={busy}
        placeholder={t("mobile.question.typePlaceholder")}
        aria-label={t("mobile.question.typePlaceholder")}
        onChange={(event) => setTyped(event.target.value)}
        onKeyDown={(event) => {
          if (!enterSends(event)) return;
          event.preventDefault();
          event.stopPropagation();
          send();
        }}
      />
      <button type="submit" className="file-viewer-zoom-btn file-viewer-zoom-text active" disabled={busy || !typed.trim()}>
        {t("mobile.question.typeSend")}
      </button>
      <UntestedTag id="terminal.reader.asyncAskTyped" />
    </form>
  );
}

/** The transcript's question card. Codex's pending questions can be answered
 * here while it works. A recorded answer keeps the chosen rows ticked. */
export function AskedQuestions({ questions, time, asking, busy, sending, pick }: {
  questions: readonly AskedQuestion[];
  time: ReactNode;
  asking?: boolean;
  busy?: boolean;
  sending?: boolean;
  pick?: (question: AskedQuestion, answer: AsyncAnswer) => void;
}) {
  const t = useT();
  return (
    <div className="terminal-reader-question asked" role="group" aria-label={t("mobile.transcript.asked")}>
      <small className="terminal-reader-question-head">
        {t("mobile.transcript.asked")}{" "}
        {asking ? <UntestedTag id="terminal.reader.asyncAsk" /> : <UntestedTag id="mobile.focus.askedCard" />}
      </small>
      {questions.map((asked, index) => {
        const typed = asked.answer !== undefined && !asked.options?.some((option) => option.chosen);
        const pending = asking && asked.answer === undefined;
        return (
          <Fragment key={index}>
            {asked.header && <div className="terminal-reader-question-tabs"><span>{asked.header}</span></div>}
            <p className="terminal-reader-question-ask"><QuestionText text={asked.question} /></p>
            <div className="terminal-reader-options" onKeyDown={pending && pick ? walkQuestionOptions : undefined}>
              {asked.options?.map((option, row) => {
                const recommended = RECOMMENDED.exec(option.label);
                const content = <>
                    <span className="terminal-reader-option-number">{option.chosen ? "✓" : row + 1}</span>
                    <span className="terminal-reader-option-label">
                      <span>
                        <QuestionText text={recommended ? option.label.slice(0, recommended.index) : option.label} />
                        {recommended && <em className="terminal-reader-recommended">{t("terminal.reader.recommended")}</em>}
                      </span>
                      {option.description && <small><QuestionText text={option.description} /></small>}
                    </span>
                </>;
                return pending && pick
                  ? <button key={row} type="button" className="terminal-reader-option" disabled={busy} onClick={(event) => onQuestionLink(event.target) || pick(asked, row)}>{content}</button>
                  : <div key={row} className={option.chosen ? "terminal-reader-option chosen" : "terminal-reader-option"}>{content}</div>;
              })}
              {typed && (
                <div className="terminal-reader-option chosen">
                  <span className="terminal-reader-option-number">✓</span>
                  <span className="terminal-reader-option-label"><span>{asked.answer}</span></span>
                </div>
              )}
            </div>
            {pending && pick && <AsyncAnswerBox busy={busy} onSend={(text) => pick(asked, text)} />}
            {asked.answer === undefined && !sending && <small className="terminal-reader-question-more">{t(pending ? "mobile.transcript.asyncWaiting" : "mobile.transcript.notAnswered")}</small>}
          </Fragment>
        );
      })}
      {sending && <small className="terminal-reader-question-more" role="status">{t("terminal.reader.answering")}</small>}
      {time}
    </div>
  );
}
