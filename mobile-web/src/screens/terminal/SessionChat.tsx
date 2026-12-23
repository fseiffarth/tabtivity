// The parts of the phone's session chat around its turns: what stands there
// while it has none, the question the session waits on, the agent at work, and
// the prompts still queued.
import { useT } from "../../../../src/lib/i18n";
import { type LinkHandlers } from "../../components/LinkSheet";
import { SentFileHold, useSentFileMenu } from "../../components/SentFilesIndex";
import { type Dispatch, type MutableRefObject, type ReactNode, type SetStateAction } from "react";
import { type SessionTranscript, type TabRow, type TranscriptEntry } from "../../api";
import { type TerminalViewChoice } from "../../prefs";
import { type ReadableLine } from "../../terminal/readableScreen";
import { type HistoryChunk } from "../../terminal/readableHistory";
import { type SelectPrompt } from "../../terminal/selectPrompt";
import { permissionSubject, permissionSubjectLabel } from "../../terminal/permissionSubject";
import { isUntested } from "../../../../src/lib/untested";
import { type ComposerEdit } from "./useComposer";
import { useLiveQuestion } from "./useLiveQuestion";
import { queueFamily } from "../../terminal/queuePull";
import { type ChatInbox } from "./terminalShared";
import { type ComposerSend } from "./composerTypes";
import { ReadableTurns } from "./ReadableTurns";
import { QuestionList } from "./QuestionCards";
import { TranscriptTurns } from "./TranscriptTurns";
import { noSessionReason } from "./terminalViews";

/** A chat with no turns yet: an Undo under way, a CLI starting, a session that
 * cannot be read, or simply a new one. */
export function EmptyChat({ undoing, sessionWaiting, cliReady, transcript, agentLabel, cloudChat, setView }: {
  /** An Undo of a Clear is on its way. */
  undoing: boolean;
  sessionWaiting: boolean;
  cliReady: boolean;
  transcript: SessionTranscript | null;
  agentLabel: string;
  cloudChat: ReactNode;
  setView: Dispatch<SetStateAction<TerminalViewChoice>>;
}) {
  const t = useT();
  return (undoing
                ? <div className="readable-empty" role="status" aria-busy="true"><span className="transcript-working-dots" aria-hidden="true"><i /><i /><i /></span><strong>{t("mobile.transcript.undoing")}</strong></div>
                // A fresh tab while its CLI starts: the banner it draws is not
                // a conversation. The screen stays one tap away in Terminal —
                // shown, not remembered as the reader's choice.
                : sessionWaiting && (!cliReady || !transcript)
                ? <div className="readable-empty" role="status" aria-busy="true" data-testid="session-starting">
                    <span className="transcript-working-dots" aria-hidden="true"><i /><i /><i /></span>
                    <strong>{cliReady ? t("mobile.focus.sessionLoading") : t("mobile.focus.starting", { agent: agentLabel })}{(isUntested("mobile.focus.starting") || (transcript?.reason === "no_session" && isUntested("mobile.focus.noSessionYet"))) && <em> · {t("mobile.focus.untested")}</em>}</strong>
                    <button onClick={() => setView("terminal")}>{t("mobile.transcript.toTerminal")}</button>
                  </div>
                // No session to wait for: a cloud tab (its page is the
                // conversation), or a read the desktop could not answer.
                : transcript && !transcript.available && !sessionWaiting
                ? <div className="readable-empty" data-testid="session-unavailable">
                    {cloudChat || <strong>{t(noSessionReason(transcript))}</strong>}
                    <button onClick={() => setView("terminal")}>{t("mobile.transcript.toTerminal")}</button>
                  </div>
                // Still no session to read once the CLI is up: what it printed
                // stays one tap away, for a session that never records one.
                : <div className="readable-empty"><strong>{t("mobile.transcript.empty")}</strong><span>{t("mobile.transcript.emptyHint")}</span>{transcript?.available === false && <button onClick={() => setView("terminal")}>{t("mobile.transcript.toTerminal")}</button>}</div>);
}

/** The dialog on the live screen, as a card at the chat's end. */
export function LiveQuestionCard({
  tab, agentLabel, chat, liveQuestion, question, permission, paneColumns, handsFree, questionLinks, attachToAnswer,
}: {
  tab: TabRow;
  agentLabel: string;
  chat: boolean;
  liveQuestion: SelectPrompt;
  question: ReturnType<typeof useLiveQuestion>;
  permission: ReturnType<typeof permissionSubject>;
  paneColumns: MutableRefObject<number>;
  handsFree: boolean;
  questionLinks: LinkHandlers;
  attachToAnswer: (file: File) => Promise<string>;
}) {
  const t = useT();
  const {
    questionAsk, questionContext, questionTabs, questionTabFocus, questionTabSubmit, questionContextShown,
    questionSignature, questionSent, sentSignature, answerQuestion, stepQuestion, answerQuestionText,
  } = question;
  return <div className="transcript-screen" role="group" aria-label={t("mobile.transcript.question")} data-live-question="">
                    <small>{t("mobile.transcript.question")}{(isUntested("mobile.focus.onScreen") || isUntested("mobile.question.links") || (handsFree && isUntested("mobile.voice.handsFreeQuestion"))) && <> · {t("mobile.focus.untested")}</>}</small>
                    {/* The screen the dialog was drawn onto, as the screen drew
                        it — in Claude Code's permission dialog the file and the
                        diff it is asking about. Bounded by `readSelectPrompt`
                        to what the rows answer: the turn above it is already in
                        the conversation, and an unprompted session's banner is
                        not a question. The rows themselves are replaced by the
                        list below — a highlight walked with arrow keys is not
                        something a phone can do — and the question above them
                        is that list's heading. */}
                    {questionContextShown && <ReadableTurns lines={questionContext} chat={chat} agent={agentLabel} promptLabel={t("mobile.transcript.prompt")} columns={paneColumns.current} />}
                    {permission && <p className="question-subject">
                      <small>{t(permissionSubjectLabel(permission.kind), { tool: permission.tool })}{isUntested("mobile.question.permissionSubject") && <em> · {t("mobile.focus.untested")}</em>}</small>
                      {/* The call as the desktop masked it: plain text, never markup. */}
                      {permission.subject && <code>{permission.subject}</code>}
                    </p>}
                    {liveQuestion.stash && <p className="transcript-screen-note">{t("mobile.transcript.questionStash")}{isUntested("mobile.transcript.questionStash") && <em> · {t("mobile.focus.untested")}</em>}</p>}
                    <QuestionList prompt={liveQuestion} tabs={questionTabs} tabFocus={questionTabFocus} tabSubmit={questionTabSubmit} question={questionAsk} links={questionLinks} sent={sentSignature === questionSignature ? questionSent?.number : undefined} sendingLabel={t("mobile.transcript.answering")} onPick={answerQuestion} onType={answerQuestionText} onStep={stepQuestion} attach={tab.on_host ? undefined : attachToAnswer} />
                  </div>;
}

/** A dialog the session waits on whose rows could not be read. */
export function UnreadQuestion({ chooseView }: { chooseView: (next: TerminalViewChoice) => void }) {
  const t = useT();
  return <div className="transcript-screen" role="group" aria-label={t("mobile.transcript.question")} data-testid="question-unread" data-live-question="">
                    <small>{t("mobile.transcript.question")}{isUntested("mobile.focus.questionUnread") && <> · {t("mobile.focus.untested")}</>}</small>
                    <p className="transcript-screen-note">{t("mobile.transcript.questionUnread")}</p>
                    <button type="button" className="transcript-screen-action" onClick={() => chooseView("terminal")}>{t("mobile.transcript.toTerminal")}</button>
                  </div>;
}

/** The agent at work, under the last turn. */
export function WorkingRow({ workingModel, workFacts, stopButton }: {
  workingModel: string | undefined;
  workFacts: string[];
  stopButton: ReactNode;
}) {
  const t = useT();
  return <div className="transcript-working" role="status">
                    <span className="transcript-working-dots" aria-hidden="true"><i /><i /><i /></span>
                    {workingModel ? t("mobile.focus.workingModel", { model: workingModel }) : t("mobile.focus.working")}
                    {workFacts.length > 0 && <small className="transcript-working-facts">
                      {workFacts.join(" · ")}
                      {isUntested("mobile.focus.workingFacts") && <em> · {t("mobile.focus.untested")}</em>}
                    </small>}
                    {stopButton}
                  </div>;
}

/** The prompts the desktop or the CLI still holds, below the agent's work. */
export function QueuedTurns({
  sessionEntries, fileMenu, resendPrompt, startEdit, chatInbox, agentAtWork, editing, queueReadable,
  sendNowOffered, sendNowHeld, sendQueuedNow, queuePulling, pullQueued, queueCli, connected,
}: {
  sessionEntries: TranscriptEntry[];
  fileMenu: ReturnType<typeof useSentFileMenu>;
  resendPrompt: ComposerSend["resendPrompt"];
  startEdit: ComposerSend["startEdit"];
  chatInbox: ChatInbox;
  agentAtWork: boolean;
  editing: ComposerEdit | null;
  queueReadable: boolean;
  sendNowOffered: boolean;
  sendNowHeld: boolean;
  sendQueuedNow: () => void;
  queuePulling: boolean;
  pullQueued: () => void;
  queueCli: ReturnType<typeof queueFamily>;
  connected: boolean;
}) {
  const t = useT();
  return <SentFileHold.Provider value={fileMenu.hold}><TranscriptTurns entries={sessionEntries} part="queued" cutLabel={t("mobile.transcript.cut")} promptLabel={t("mobile.transcript.prompt")} onResend={resendPrompt} onEdit={startEdit} inbox={chatInbox}
                    queuedActions={agentAtWork && !editing && queueReadable && <div className="transcript-queued-actions">
                      {sendNowOffered && <button type="button" disabled={!connected || sendNowHeld} onClick={sendQueuedNow}>{t("terminal.reader.sendNow")}</button>}
                      {sendNowHeld && <em role="status">{t("mobile.chat.sendNowWaiting")}</em>}
                      <button type="button" disabled={!connected || queuePulling} onClick={pullQueued}>{t("terminal.reader.cancelEdit")}</button>
                      {isUntested("mobile.chat.queuedActions") && <em>{t("mobile.focus.untested")}</em>}
                      {queueCli !== "claude" && isUntested("mobile.chat.queuedActionsOther") && <em>{t("mobile.focus.untested")}</em>}
                    </div>} /></SentFileHold.Provider>;
}

/** A shell's Focus, or an agent's screen before its session can be read. */
export function ScreenReading({ painted, visibleChunks, earlier, clipped, hiddenLines, showEarlier }: {
  painted: ReadableLine[];
  visibleChunks: HistoryChunk[];
  earlier: { open: ReadableLine[]; dropped: boolean };
  clipped: boolean;
  hiddenLines: number;
  showEarlier: () => void;
}) {
  const t = useT();
  return painted.length === 0 && visibleChunks.length === 0 && earlier.open.length === 0
            ? <div className="readable-empty"><strong>{t("mobile.focus.waitingOutput")}</strong><span>{t("mobile.focus.waitingOutputHint")}</span></div>
            // A shell's Focus: its screen, flat, the history in memoized chunks.
            : <div className="readable-lines">
                {clipped && <div className="readable-notice">{t("mobile.focus.truncated")}</div>}
                {hiddenLines > 0 && <button className="readable-earlier" onClick={showEarlier}>{t("mobile.focus.earlierOutput", { count: hiddenLines.toLocaleString() })}</button>}
                {hiddenLines === 0 && earlier.dropped && <div className="readable-notice">{t("mobile.focus.truncated")}</div>}
                {visibleChunks.map((chunk) => <ReadableTurns key={chunk.id} lines={chunk.lines} chat={false} promptLabel={t("mobile.transcript.prompt")} />)}
                <ReadableTurns lines={earlier.open} chat={false} promptLabel={t("mobile.transcript.prompt")} />
                <ReadableTurns lines={painted} chat={false} promptLabel={t("mobile.transcript.prompt")} />
              </div>;
}
