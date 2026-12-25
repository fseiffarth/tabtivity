// The agent's questions on the phone: the live dialog as a list of taps, and
// the card a question leaves in the chat once it was asked.
import { useT } from "../../../../src/lib/i18n";
import { type TapHandlers } from "../../components/MessageMenu";
import { type LinkHandlers } from "../../components/LinkSheet";
import { QuestionRows } from "../../components/QuestionRows";
import { Fragment, type ReactNode } from "react";
import { type AskedQuestion } from "../../api";
import { type ReadableLine } from "../../terminal/readableScreen";
import { freeTextRow, type QuestionTab, type SelectOption, type SelectPrompt } from "../../terminal/selectPrompt";
import { QuestionText } from "../../components/QuestionText";
import { isUntested } from "../../../../src/lib/untested";
import { type AsyncAnswer, type AsyncAskSending } from "./useAsyncAsk";
import { ReadableRow } from "./ReadableTurns";

/** The mark Claude Code asks agents to put on the option they would pick. It
 * is shown as a tag beside the label rather than as part of it. */
const RECOMMENDED = /\s+\((Recommended)\)$/u;

/**
 * The question the session is waiting on, as a phone list: the dialog's own
 * rows in its own order, laid out as the model and mode sheets lay theirs out
 * (`OptionSheet`), each a tap that answers it. It sits inline in the reading view rather than in a sheet — the question
 * is part of the conversation, and a modal over it would hide what it asks.
 *
 * Like `OptionSheet` it renders what the caller resolved and reports taps
 * back: no parsing, no keystrokes. The row the dialog highlights is marked as
 * the one Enter would take, not as an answer already given.
 */
export function QuestionList({ prompt, tabs, tabFocus, tabSubmit, question, links, sent, sendingLabel, onPick, onType, onStep, attach }: {
  prompt: SelectPrompt;
  /** The headers of the questions the dialog asks (`readQuestionTabs`). */
  tabs: readonly QuestionTab[];
  /** The step of `tabs` on screen — `tabs.length` for Submit, null when the
   * row does not say (`questionTabFocus`). */
  tabFocus: number | null;
  /** Whether the tab row ends in a Submit step. */
  tabSubmit: boolean;
  /** The dialog's own question — the lines `prompt.question` points at. It is
   * the list's heading here, so it is shown in the reading view's own voice
   * (`plain`): a TUI paints its dialog in its own theme, and Codex's light
   * card dropped into this dark view is a white slab. */
  question: readonly ReadableLine[];
  /** Taps on a web address in `question` (`useChatLinks`). */
  links: LinkHandlers;
  /** The printed number of the row a tap answered with, while the session has
   * not redrawn yet: that row says so, and no row can be tapped again. */
  sent?: number;
  sendingLabel: string;
  onPick: (option: SelectOption) => void;
  /** The free-text row (`freeTextRow`) answered with the words typed under it. */
  onType: (option: SelectOption, text: string) => void;
  /** Walks the dialog's tab row from step `from` to step `to`. */
  onStep: (from: number, to: number) => void;
  /** Puts a file into the tab's inbox for the typed answer (`QuestionRows`). */
  attach?: (file: File) => Promise<string>;
}) {
  const t = useT();
  /** A question that asks several: its headers are steps of the dialog's tab
   * row, walked with ←/→ or a tap, so an answer can be changed before Submit. */
  const last = tabs.length - (tabSubmit ? 0 : 1);
  const stepped = last > 0;
  const busy = sent !== undefined;
  const stepClass = (answered: boolean, index: number) =>
    [answered && "answered", index === tabFocus && "current"].filter(Boolean).join(" ") || undefined;
  return <>
    {prompt.source === "opencode" && isUntested("agents.opencode.questions") && <em>{t("mobile.focus.untested")}</em>}
    {prompt.untested && isUntested(prompt.untested) && <em>{t("mobile.focus.untested")}</em>}
    {tabs.length > 0 && !stepped && <div className="question-tabs">
      {tabs.map((tab, index) => <span key={index} className={tab.answered ? "answered" : undefined}>{tab.answered && "✓ "}{tab.label}</span>)}
    </div>}
    {stepped && <div className="question-tabs stepped" role="toolbar" aria-label={t("terminal.reader.questionSteps")}>
      <button className="question-step" aria-label={t("terminal.reader.questionPrevious")} disabled={busy || tabFocus === 0}
        onClick={() => (tabFocus === null ? onStep(1, 0) : onStep(tabFocus, tabFocus - 1))}>←</button>
      {tabs.map((tab, index) => <button key={index} className={stepClass(tab.answered, index)} aria-current={index === tabFocus ? "step" : undefined}
        disabled={busy || tabFocus === null || index === tabFocus}
        onClick={() => tabFocus !== null && onStep(tabFocus, index)}>{tab.answered && "✓ "}{tab.label}</button>)}
      {tabSubmit && <button className={stepClass(false, tabs.length)} aria-current={tabFocus === tabs.length ? "step" : undefined}
        disabled={busy || tabFocus === null || tabFocus === tabs.length}
        onClick={() => tabFocus !== null && onStep(tabFocus, tabs.length)}>{t("terminal.reader.questionSubmitStep")}</button>}
      <button className="question-step" aria-label={t("terminal.reader.questionNext")} disabled={busy || tabFocus === last}
        onClick={() => (tabFocus === null ? onStep(0, 1) : onStep(tabFocus, tabFocus + 1))}>→</button>
      {isUntested("mobile.question.steps") && <em>{t("mobile.focus.untested")}</em>}
    </div>}
    {question.length > 0 && <div className="question-ask" {...links}>
      {question.map((line) => <ReadableRow key={line.key} line={line} plain />)}
    </div>}
    <QuestionRows
      rows={prompt.options.map((option) => ({
        key: option.number,
        label: option.label,
        ...(prompt.review ? { title: t("terminal.reader.questionSubmitStep") } : {}),
        description: option.description,
        ...(option.preview ? { preview: option.preview } : {}),
        // A multi-select question read through the transcript's entry: the
        // boxes the screen shows ticked.
        ...(prompt.multiSelect && option.ticked !== undefined ? { box: true, checked: option.ticked } : {}),
        current: option.index === prompt.current,
        freeText: freeTextRow(option),
        pending: sent === option.number,
      }))}
      disabled={sent !== undefined || prompt.readOnly === true}
      sendingLabel={sendingLabel}
      onPick={(row) => { const option = prompt.options.find((entry) => entry.number === row.key); if (option) onPick(option); }}
      onType={(row, text) => { const option = prompt.options.find((entry) => entry.number === row.key); if (option) onType(option, text); }}
      typeNote={(isUntested("mobile.question.freeText") || (attach && isUntested("mobile.question.freeTextFiles"))) && <em>{t("mobile.focus.untested")}</em>}
      attach={attach}
      links={links}
    />
    {(prompt.options.some((option) => option.input === "write-in") ? isUntested("mobile.question.antigravity") : prompt.options.some((option) => option.toggle) ? isUntested("mobile.question.toggleForm") : prompt.options.some((option) => option.keys) && isUntested("mobile.question.codexHooksPage")) && <em>{t("mobile.focus.untested")}</em>}
    {prompt.readOnly && <small className="question-waiting" role="status">{t("terminal.reader.questionWaiting")}{isUntested("mobile.question.waiting") && <em> · {t("mobile.focus.untested")}</em>}</small>}
    {prompt.source === "entry" && !prompt.readOnly && (prompt.multiSelect || prompt.options.some((option) => option.preview)) && isUntested("mobile.question.preview") && <em>{t("mobile.focus.untested")}</em>}
  </>;
}

/**
 * A question the agent asked, kept in the chat once it is answered: the card
 * the live one was (`QuestionList`), its rows no longer taps — the ones the
 * answer took ticked, an answer typed instead of picked as a row of its own,
 * and a question turned down saying so. It is one record, so it is drawn once
 * and never changes.
 */
export function AskedCard({ questions, label, notAnswered, untested, time, press, links, answer }: {
  questions: readonly AskedQuestion[];
  /** Taps on a web address in a question (`useChatLinks`). */
  links: LinkHandlers;
  label: string;
  notAnswered: string;
  untested: string;
  time: ReactNode;
  press: TapHandlers;
  /** A question still waiting (Codex's async one): its rows are taps, and
   * the one on its way says so. */
  answer?: { sending: AsyncAskSending | null; label: string; pick: (question: number, given: AsyncAnswer) => void };
}) {
  const t = useT();
  return <div className="transcript-screen transcript-asked" role="group" aria-label={label} {...press}>
    <small>{label}{untested && <> · {untested}</>}</small>
    {questions.map((asked, index) => {
      const typed = asked.answer !== undefined && !asked.options?.some((option) => option.chosen);
      return <Fragment key={index}>
        {asked.header && <div className="question-tabs"><span>{asked.header}</span></div>}
        <div className="question-ask" {...links}><div className="readable-line"><QuestionText text={asked.question} /></div></div>
        {answer && asked.answer === undefined ? <QuestionRows
          // The last row takes typed words: the only one where the question
          // came without options.
          rows={[...(asked.options ?? []), null].map((option, row) => ({
            key: row,
            label: option?.label ?? t("mobile.question.typePlaceholder"),
            description: option?.description,
            freeText: option === null,
            pending: answer.sending?.question === index && answer.sending.row === row,
          }))}
          disabled={answer.sending !== null}
          sendingLabel={answer.label}
          onPick={(row) => answer.pick(index, Number(row.key))}
          onType={(_row, text) => answer.pick(index, text)}
          typeNote={isUntested("mobile.transcript.asyncAskTyped") && <em>{t("mobile.focus.untested")}</em>}
          links={links}
        /> : <ul className="option-list question-list asked-list" {...links}>
          {asked.options?.map((option, row) => {
            const recommended = RECOMMENDED.exec(option.label);
            return <li key={row} className={option.chosen ? "chosen" : undefined}>
              <span>
                <strong><QuestionText text={recommended ? option.label.slice(0, recommended.index) : option.label} />{recommended && <em className="question-recommended">{recommended[1]}</em>}</strong>
                {option.description && <small><QuestionText text={option.description} /></small>}
              </span>
              {option.chosen && <span className="asked-check" aria-hidden="true">✓</span>}
            </li>;
          })}
          {typed && <li className="chosen"><span><strong>{asked.answer}</strong></span><span className="asked-check" aria-hidden="true">✓</span></li>}
        </ul>}
        {asked.answer === undefined && <small className="asked-none">{notAnswered}</small>}
      </Fragment>;
    })}
    {time}
  </div>;
}
