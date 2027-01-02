// The stored session's chat on the phone: prompts, answers, work blocks,
// questions and subagents in the order the agent recorded them.
import { useT } from "../../../../src/lib/i18n";
import { AnswerText } from "../../components/ChatText";
import { editableTurn } from "../../terminal/rewind/edit";
import { useMessageMenu } from "../../components/MessageMenu";
import { useChatLinks } from "../../components/LinkSheet";
import { Fragment, memo, useCallback, useMemo, type ReactNode } from "react";
import { type SessionTranscript } from "../../api";
import { transcriptModelTag } from "../../../../src/lib/agents/agentModel";
import { chatDayLabel, chatMoment, chatTime, dayOpeners } from "../../terminal/chatTimes";
import {
  COMMAND_SEPARATOR, commandRuns, readableCommandLabel, transcriptTurns, type SlashCommand,
  type TranscriptTurn,
} from "../../terminal/transcriptTurns";
import { blockIndex, blockLive, workBlocks } from "../../terminal/workSteps";
import { WorkBlockCard } from "../../components/WorkBlockCard";
import { postsByTurn, type OutboxPost as ChatPost } from "../../terminal/outboxPosts";
import { inboxLeaves } from "../../terminal/inboxRefs";
import { isUntested } from "../../../../src/lib/untested";
import { AnswerAlbum, WorkBlockAlbums, type AnswerFiles } from "../../components/AnswerFiles";
import { type AsyncAsk } from "./useAsyncAsk";
import { type ChatInbox } from "./terminalShared";
import { CommandDivider, PromptBody, SubagentCard } from "./chatBubbles";
import { AskedCard } from "./QuestionCards";

/** The prompts and answers of the stored session (`api.getTranscript`), laid
 * out the same way as the screen's chat — bubbles on the right for the
 * reader's own prompts, the agent's answers on the left — from the record the
 * agent itself keeps, which reaches back past the pane's scrollback and
 * carries no tool status. `cut` marks text the desktop bounded. A plan the
 * agent put up for approval is an answer bubble headed and outlined as the
 * plan. A subagent the agent spawned is a card (`SubagentCard`) that opens
 * its conversation.
 * As in a messenger, each bubble carries its time in the corner and a day
 * chip opens each day (`chatTimes`); a record with no stamp has neither.
 * What the agent sent to the phone sits after the record it followed
 * (`outboxPosts`), as picture messages.
 * `part` draws only the settled chat or only the prompts the desktop still
 * holds (`queued`), so the agent at work can be drawn between the two; both
 * halves key and date their bubbles from the whole of `entries`.
 * `queuedActions` goes under every queued prompt's bubble. */
export const TranscriptTurns = memo(function TranscriptTurns({ entries, part, cutLabel, promptLabel, taskLabel, planLabel = "", planUntested = "", agentLabel = "", agentUntested = "", busy = false, onOpenAgent, onResend, onEdit, onEditSent, queuedActions, posts, renderPost, inbox, answerFiles, asyncAsk, onOpenArtifact }: {
  entries: SessionTranscript["entries"];
  part?: "settled" | "queued";
  cutLabel: string;
  promptLabel: string;
  taskLabel?: string;
  /** The heading over a plan's bubble, and its untested mark. */
  planLabel?: string;
  planUntested?: string;
  agentLabel?: string;
  agentUntested?: string;
  /** The conversation is at work: its subagents that have not reported back are too. */
  busy?: boolean;
  onOpenAgent?: (turn: TranscriptTurn) => void;
  /** Send a prompt the link lost once more, by its pending id. */
  onResend?: (pending: number) => void;
  /** Rewrite a prompt the desktop still holds, by its pending id. */
  onEdit?: (pending: number) => void;
  onEditSent?: (turn: TranscriptTurn) => void;
  /** Drawn under each queued prompt: the moves on the CLI's whole queue. */
  queuedActions?: ReactNode;
  /** The agent's files to draw after each record, by its index. */
  posts?: ReadonlyMap<number, readonly ChatPost[]>;
  renderPost?: (post: ChatPost) => ReactNode;
  /** The files a prompt sent into the project inbox, shown in its bubble as
   * pictures in place of their `@` references (`InboxAlbum`). */
  inbox?: ChatInbox;
  /** The project files the answers name: their pictures and PDFs follow
   * each answer (`AnswerAlbum`), a path in its words opens the file. */
  answerFiles?: AnswerFiles;
  /** Answers a question still waiting in Codex's queue (`useAsyncAsk`). */
  asyncAsk?: AsyncAsk;
  /** Opens a document an Antigravity answer links (`ArtifactSheet`). */
  onOpenArtifact?: (target: string) => void;
}) {
  // One bubble per record, keyed by its time (`transcriptTurns`).
  const turns = useMemo(() => transcriptTurns(entries), [entries]);
  // A turn's calls, reasoning and words between them, whichever CLI: one
  // card each (`workSteps`), the turns they cover drawn inside it.
  const blockAt = useMemo(() => blockIndex(workBlocks(turns)), [turns]);
  // The agent's files by the turn they follow: one keyed at a call folded
  // into its run's first goes with that run.
  const turnPosts = useMemo(() => (posts ? postsByTurn(turns.map((turn) => turn.index), posts) : undefined), [turns, posts]);
  const { tap, menu } = useMessageMenu();
  const openPath = useCallback((path: string) => {
    const file = answerFiles?.links.get(path);
    if (file) answerFiles?.open(file);
  }, [answerFiles]);
  const { links, sheet: linkSheet } = useChatLinks(openPath, onOpenArtifact);
  const t = useT();
  // A messenger's day chip over the first message of each day (`dayOpeners`).
  const openers = useMemo(() => dayOpeners(turns.map((turn) => turn.stamp)), [turns]);
  // Slash commands sent one after another share one rule.
  const commandText = useCallback((command: SlashCommand) => readableCommandLabel(command, { model: t("terminal.reader.model"), effort: t("terminal.reader.effortUnknown") }), [t]);
  const runs = useMemo(() => commandRuns(turns, openers, commandText), [turns, openers, commandText]);
  const now = new Date();
  const dayLabels = { today: t("mobile.transcript.today"), yesterday: t("mobile.transcript.yesterday") };
  const timesUntested = isUntested("mobile.transcript.times");
  const modelUntested = isUntested("terminal.reader.modelChange");
  return <>{turns.map((turn, index) => {
    if (part && (part === "queued") !== (turn.queued === true)) return null;
    if (blockAt.inside.has(index)) return null;
    const block = blockAt.starts.get(index);
    const moment = chatMoment(turn.stamp);
    const time = moment && <small className="transcript-time">{chatTime(moment)}</small>;
    if (block) {
      return <Fragment key={block.key}>
        {openers.has(index) && moment && <div className="transcript-day" role="separator">
          <span>{chatDayLabel(moment, now, dayLabels)}{timesUntested && <em> · {t("mobile.focus.untested")}</em>}</span>
        </div>}
        <WorkBlockCard
          block={block}
          live={blockLive(block, turns, busy)}
          renderText={(text, cut) => <><AnswerText text={text} links={links} paths={answerFiles?.links} />{cut && <small className="transcript-cut">{cutLabel}</small>}</>}
          renderSubject={(_step, text, words) => answerFiles?.links.get(text)
            ? <button type="button" className="work-block-path" onClick={() => openPath(text)}>{words}</button>
            : words}
          untested={isUntested("mobile.transcript.workBlock") ? <em className="work-block-untested">{t("mobile.focus.untested")}</em> : undefined}
          failedUntested={isUntested("terminal.reader.work.onlyFailed") ? <em className="work-block-untested">{t("mobile.focus.untested")}</em> : undefined}
        />
        {answerFiles && <WorkBlockAlbums block={block} files={answerFiles} />}{renderPost && turns.slice(block.first, block.last + 1).flatMap((covered) => turnPosts?.get(covered.index) ?? []).map((post) => <Fragment key={post.key}>{renderPost(post)}</Fragment>)}
      </Fragment>;
    }
    return <Fragment key={turn.key}>
    {openers.has(index) && moment && <div className="transcript-day" role="separator">
      <span>{chatDayLabel(moment, now, dayLabels)}{timesUntested && <em> · {t("mobile.focus.untested")}</em>}</span>
    </div>}
    {turn.kind === "agent"
      ? <SubagentCard turn={turn} label={agentLabel} untested={agentUntested} time={time} busy={busy} onOpen={onOpenAgent} />
      // The user cut the turn off: a rule across the chat, as a slash
      // command is, in the interrupted mark's colour.
      : turn.kind === "interrupted"
      ? <div className="readable-command interrupted" role="separator">
          <span className="readable-command-text"><span aria-hidden="true">■ </span>{t("tabBar.statusInterrupted")}{isUntested("mobile.transcript.interrupted") && <em> · {t("mobile.focus.untested")}</em>}</span>
        </div>
      // A local model's reasoning (only a local-model tab's read carries
      // it): folded under one muted line in its place in the turn, as the
      // desktop Chat draws it; a tap on the line opens it.
      : turn.kind === "thinking"
      ? <details className="transcript-thinking">
          <summary>{t("terminal.reader.thinking")}{isUntested("mobile.transcript.thinking") && <em> · {t("mobile.focus.untested")}</em>}</summary>
          <p>{turn.text}{turn.cut && "…"}</p>
        </details>
      // A step outside a work block cannot be: every run starts one.
      : turn.kind === "step"
      ? null
      : turn.questions
      ? <AskedCard questions={turn.questions} label={t("mobile.transcript.asked")} notAnswered={t(turn.asking ? "mobile.transcript.asyncWaiting" : "mobile.transcript.notAnswered")} untested={(turn.asking ? isUntested("mobile.transcript.asyncAsk") : isUntested("mobile.focus.askedCard")) ? t("mobile.focus.untested") : ""} time={time} press={tap(turn.key, () => turn.text)} links={links}
          answer={turn.asking && asyncAsk ? { sending: asyncAsk.sending?.key === turn.key ? asyncAsk.sending : null, label: t("mobile.transcript.answering"), pick: (question, given) => (turn.questions?.[question] && asyncAsk.pick(turn.key, turn.questions[question], question, given)) } : undefined} />
      : turn.command
      ? !runs.folded.has(index) && <CommandDivider command={turn.command} text={[runs.lead.get(index), commandText(turn.command)].filter(Boolean).join(COMMAND_SEPARATOR)} label={promptLabel} press={tap(turn.key, () => turn.text)} inbox={inbox} links={links} />
      : turn.kind === "prompt"
      ? <div className={inbox && inboxLeaves(turn.text).length > 0 ? "readable-turn user with-files" : "readable-turn user"} role="group" aria-label={index === 0 && taskLabel ? taskLabel : promptLabel} data-prompt={turn.text} data-send-failed={turn.failed || undefined} {...tap(turn.key, () => turn.text, turn.held && onEdit && turn.pending !== undefined ? onEdit.bind(null, turn.pending) : onEditSent && editableTurn(turn) ? onEditSent.bind(null, turn) : undefined, !turn.held)}>
          <PromptBody text={turn.text} links={links} inbox={inbox} />
          {turn.cut && <small className="transcript-cut">{cutLabel}</small>}
          {time}
          {/* The link never acknowledged this prompt's frames: it stays where
              it is, says so, and offers to go again (a shown bubble never
              changes or moves). While the resend waits it says that. */}
          {turn.retrying
            ? <small className="transcript-send-state" role="status">{t("mobile.transcript.sendingAgain")}</small>
            : turn.failed && <small className="transcript-send-state failed" role="alert">
                {t("mobile.transcript.notDelivered")}
                {onResend && turn.pending !== undefined && <button type="button" onClick={() => onResend(turn.pending as number)}>{t("mobile.transcript.resend")}</button>}
                {isUntested("mobile.link.ack") && <em>{t("mobile.newTab.untested")}</em>}
              </small>}
        </div>
      : <div className={turn.plan ? "readable-turn agent answer plan" : "readable-turn agent answer"} role={turn.plan ? "group" : undefined} aria-label={turn.plan ? planLabel : undefined} {...tap(turn.key, () => turn.text)}>
          {turn.plan && <small className="transcript-plan-head">{planLabel}{planUntested && <em> · {planUntested}</em>}</small>}
          <AnswerText text={turn.text} links={links} paths={answerFiles?.links} />
          {turn.model && <small className="transcript-model" title={t("terminal.reader.modelChanged")}>{transcriptModelTag(turn.model, "claude")}{modelUntested && <em> · {t("mobile.focus.untested")}</em>}</small>}
          {turn.cut && <small className="transcript-cut">{cutLabel}</small>}
          {time}
        </div>}
    {turn.kind === "answer" && !turn.queued && !turn.questions && answerFiles && <AnswerAlbum text={turn.text} files={answerFiles} />}
    {turn.queued && turn.kind === "prompt" && queuedActions}
    {renderPost && turnPosts?.get(turn.index)?.map((post) => <Fragment key={post.key}>{renderPost(post)}</Fragment>)}
  </Fragment>;
  })}{menu}{linkSheet}</>;
});
