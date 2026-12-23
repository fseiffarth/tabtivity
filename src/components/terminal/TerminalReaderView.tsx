import { Fragment, createContext, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type SyntheticEvent, type FocusEvent as ReactFocusEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type DragEvent as ReactDragEvent, type MutableRefObject, type ReactNode, type RefObject } from "react";
import { wrapStep } from "../../lib/wrapStep";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { useI18nStore, useT, type Language, type TranslationKey } from "../../lib/i18n";
import {
  READER_STEP,
  composerHistory,
  mergeTranscript,
  readerAgent,
  readerReasonKey,
  readerRequest,
  turnFinishedRule,
  type SessionTranscript,
} from "../../lib/agents/agentReader";
import { watchedReads } from "../../lib/agents/transcriptWatch";
import { endedTurnKey, useLocalNextPrompt, usePromptComplete } from "../../lib/agents/nextPrompt";
import { NO_LIVE, answerKeys, answerTextKeys, freeTextRow, readReaderLive, sameReaderLive, tabStepKeys, UNNUMBERED, type ReaderLive } from "../../lib/agents/readerLive";
import { isAiOffRefusal } from "../../lib/aiSwitch";
import { forgetSentPrompts, isCodexPermissions, onSentPrompt, pendingDueAt, runsAtOnce, useSentPrompts, type SentPrompt } from "../../lib/agents/sentPrompts";
import { replaceDictated } from "../../lib/voice/provisionalDraft";
import { readerDraft, setReaderDraft } from "../../lib/agents/readerDrafts";
import { DraftUndo, caretAfterSwap } from "../../lib/agents/draftUndo";
import { actionMatches } from "../../lib/shortcuts/shortcuts";
import { useShortcutOverrides } from "../../lib/shortcuts/shortcutHint";
import { clearAgentTab, ledDraft, sendSteeringPrompt, type SteeringAgentCommand } from "../../lib/shortcuts/steeringAgent";
import { isNewConversationCommand } from "../../lib/agents/typedClear";
import { AgentDialogOpenError, SessionPickerOpenError, submitScheduledAgentMessage } from "../../lib/agents/scheduledAgentInput";
import type { LostReason } from "../../lib/agents/submitLanding";
import { agentFamily, agentInputWrites, bracketsAgentMessage } from "../../../shared/agentComposer";
import { writeAppInput } from "../../lib/terminal/terminalInput";
import { endTabHelper } from "../../lib/window/tabHelpers";
import { useTabHelpersStore } from "../../stores/tabHelpers";
import { copyText } from "../../lib/terminal/copyText";
import { isClaudeCommand, isCodexCommand } from "../../lib/terminal/terminalControl";
import { terminalFor, watchTerminal } from "../../lib/terminal/terminalRegistry";
import { noteUserInput, useActivityStore } from "../../stores/activity";
import { typePaneKeys } from "../../lib/agents/paneKeys";
import { dialogOnScreen } from "../../lib/agents/dialogOnScreen";
import { withWaitingEntry } from "../../lib/agents/liveCardGate";
import { dialogSeenFor, entryStands, waitingQuestion } from "../../../mobile-web/src/terminal/askedQuestion";
import { isPermissionDialog, permissionSubject, permissionSubjectLabel, type PermissionSubject } from "../../../mobile-web/src/terminal/permissionSubject";
import { CliHandoffDialog } from "../agents/CliHandoffDialog";
import { canContinueInAnotherCli } from "../agents/CliHandoffMenuItem";
import { continuableTurn, type CliHandoffFrom } from "../../lib/agents/cliHandoff";
import { ArrowRightIcon, CheckboxIcon, ChevronLeftIcon, SquareIcon } from "../common/icons/Icon";
import { promptOrigins, type PromptOrigin } from "../../lib/agents/prompt/origin";
import { listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../../hooks/useTauriListener";
import { useAgentPromptsStore, type SentAgentPrompt } from "../../stores/agents/agentPrompts";
import { noteInputFrom } from "../../lib/agents/inputFrom";
import { noteTabMessagesHumanInput } from "../../lib/window/tabsMcp";
import { useUse24h } from "../../lib/timeFormat";
import { registerQuestionField, registerQueueMoves, registerReaderComposer } from "../../lib/agents/readerSteering";
import { agentTabLabel, useAgentModelsStore, useAgentTabModelTag } from "../../stores/agents/agentModels";
import { relaunch, runsLocally, useAgentClearUndoStore } from "../../stores/agents/agentClearUndo";
import { useAgentReaderStore } from "../../stores/agents/agentReader";
import { useKeyboardSteeringStore, type SteeringBaseLevel } from "../../stores/keyboardSteering";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { AGENT_ITEMS, buildSignInTabSpec } from "../../lib/tabs/newTabItems";
import { signInLaunch } from "../../lib/agents/signInLaunch";
import { loadSignInWays } from "../../lib/agents/signInWays";
import { readSignedOut, signInCommand } from "../../../mobile-web/src/terminal/signIn";
import { hostTabCwd, hostTabId } from "../../stores/tabs/tabLocation";
import { useProjectsStore } from "../../stores/projects";
import { usePaneTab } from "../tabs/paneTabContext";
import { ASSISTANT_SCOPE, withAssistantPromptTarget } from "../../lib/assistant";
import { replaceAssistantChat } from "../../stores/assistantScope";
import { SIGN_IN_CARD_CLASS } from "./TerminalSignInCard";
import { ReaderSelectionMenu } from "./ReaderSelectionMenu";
import { TerminalReaderFacts } from "./TerminalReaderFacts";
import { ReaderDockStatus } from "./ReaderDockStatus";
import { ReaderEventRail } from "./ReaderEventRail";
import { namedFiles, sentPaths } from "./readerEvents";
import { ReaderOverview, READER_OVERVIEW_MIN_WIDTH } from "./ReaderOverview";
import { ReaderSubagentDock } from "./ReaderSubagentDock";
import { FloatingBanners } from "../common/FloatingBanners";
import type { DockAgent } from "../../lib/agents/subagentDock";
import { STATUS_AGENTS, type ReaderPanel } from "./TerminalReaderStatus";
import { CONTEXT_AGENTS } from "./TerminalReaderContext";
import { TerminalReaderChanges } from "./TerminalReaderChanges";
import { useCheckpointNow, useReaderCheckpoints } from "./ReaderCheckpoints";
import { TerminalReaderFiles, entryFileUse, shellFileUses, type ReaderFile, type ReaderFileUse } from "./TerminalReaderFiles";
import { MarkupHostTabContext } from "../embed/pdf/markupHostTab";
import { startFilePointerDrag } from "../files/fileTreeDrag";
import { FileDropContext } from "../files/fileDropContext";
import { setLinkDragData } from "../../lib/terminal/linkDrag";
import { inboxLeaves } from "../../../mobile-web/src/terminal/inboxRefs";
import { stopKey, stopWouldRewind } from "../../../mobile-web/src/terminal/agentBusy";
import { useEditorJumpStore } from "../../stores/viewers/editorJump";
import { chatWhen, RESUME_ERROR, resumeChatWithToast } from "./TerminalReaderChats";
import { chatPosition, chatsOffered, findResumeTarget, RESUME_REREAD_MS, resumeAgentChat, stepChat, useReaderChatsStore, withResumeRow } from "../../lib/agents/agentChats";
import { resumeCommandOf } from "../../../shared/resumeCommand";
import { UntestedTag } from "../common/UntestedTag";
import { transcriptModelTag } from "../../lib/agents/agentModel";
import { SuggestionSourceChip } from "./SuggestionSourceChip";
import { PromptGhost } from "./PromptGhost";
import { CopyAnswer, EditingMessageBar, EditPromptButton, PromptOriginMark } from "./ReaderTurnMarks";
import { editableTurn, editOffered, useMessageEdit, withoutTakenBack, type MessageEdit } from "../../../mobile-web/src/terminal/rewind/edit";
import { ReaderAnswerAlbum, ReaderAnswerFilesContext, ReaderWorkAlbums, useReaderAnswerFiles } from "./ReaderAnswerFiles";
import { inboxEntry, ReaderInboxContext, ReaderPromptBody, useDrawsInbox, useReaderInbox } from "./ReaderInbox";
import { hintPictureOf, PathLinkHint, type PathLinkHover } from "./PathLinkHint";
import { PATH_LINK_ATTR, isLinkable, linkPathsInHtml, openPathLink, resolvePathCandidates, revealInSidePanel, sidePanelRevealOf, unknownPaths } from "../../lib/terminal/pathLinks";
import { usePathLinkContext } from "../../lib/terminal/usePathLinkContext";
import { isPathWithin, relativePathWithin, resolvePath } from "../../lib/paths";
import { NAMES } from "../../lib/brand";
import { internalViewerFor, type FileEntry } from "../../lib/viewers/fileUtils";
import { TabStatusMark } from "../tabs/TabLocalityBadges";
import { ARTIFACT_ATTR, answerHtml, chatLinkUrl, promptHtml } from "../../../mobile-web/src/terminal/answerMarkdown";
import { onQuestionLink, QuestionText as SharedQuestionText } from "../../../mobile-web/src/components/QuestionText";
import { parseAppLink } from "../../lib/navigation/appLinks";
import { ReaderArtifactDialog } from "./ReaderArtifactDialog";
import { chatDayLabel, chatMoment, chatTime, dayOpeners } from "../../../mobile-web/src/terminal/chatTimes";
import { bufferRows, isViewedSubagent, sendToSubagent, viewedSubagent, viewSession, viewSubagent, type SubagentSendFailure } from "../../../mobile-web/src/terminal/subagentInput";
import { stopOpenCodeSubagents, type OpenCodeSubagentTarget } from "../../../mobile-web/src/terminal/openCodeSubagents";
import { finishStop, pullQueuedPrompts, queueFamily, queuedHintShown, sendQueuedNow, steerCodexQueue, stopBoxWords, takeBackStopped, takenPrompts, takesBackStopped, type QueuePullDriver } from "../../../mobile-web/src/terminal/queuePull";
import { completedSlashCommand, draftPrefix, draftPrefixes, forgetSlashCommand, leadDraft, readSlashCommands, rememberSlashCommand, slashSuggestions, toggleDraftPrefix, type SlashSuggestion } from "../../../mobile-web/src/slashCommands";
import { COMMIT_PROMPTS, type CommitChoice } from "../../../mobile-web/src/terminal/commitPrompts";
import { ReaderSlashMenu, slashMenuKey, type SlashRowFlag } from "./ReaderSlashMenu";
import { ReaderComposerChips } from "./ReaderComposerChips";
import { useLiveDictation } from "./useLiveDictation";
import { useReaderVoice } from "./ReaderVoice";
import { useReaderVoiceLanding } from "./useReaderVoiceLanding";
import type { ReaderSpeech } from "./useReaderVoiceNav";
import { matchDraftEdit } from "../../lib/voice/voiceCommands";
import { DraftVoiceHistory, type DraftEditNote } from "../../lib/voice/draftEdit";
import { useReaderReadAloud } from "./ReaderReadAloud";
import { useReaderAsyncAsk } from "./useReaderAsyncAsk";
import { useAgentTurn } from "../../lib/voice/agentTurn";
import { useExperimental } from "../../lib/experimental";
import { useSettingsStore } from "../../stores/settings";
import { sideChatHolder, useReaderSideChatStore } from "../../stores/agents/readerSideChat";
import { questionSpeech, voicePick, voicePickable } from "../../../mobile-web/src/handsFree";
import { isStopWord } from "../../../shared/voice";
import type { VoicePick, VoicePickResult } from "../../../shared/handsFree";
import { sanitizeVoiceTranscript, spokenSend } from "../../../shared/voice";
import { insertIntoReader, onReaderInsert, pasteIntoAgentBox, spliceSpaced } from "../../lib/terminal/terminalDrop";
import { compactTokens, inWorkflow, openSubagent, openSubagentRunning, siblingPosition, splitByWork, stepSibling, subagentAtWork, workingElapsed, workingModelName, type SubagentStep } from "../../../mobile-web/src/terminal/subagents";
import { chatLinksOf, type ChatLink } from "../../../mobile-web/src/terminal/chatLinks";
import { COMMAND_SEPARATOR, commandArgsInline, commandRuns, commandSettingKey, pinnedPromptText, readableCommandLabel, slashCommand, transcriptTurns, type TranscriptTurn, type TurnStep } from "../../../mobile-web/src/terminal/transcriptTurns";
import { blockIndex, blockLive, editedFiles, toolActions, workBlocks } from "../../../mobile-web/src/terminal/workSteps";
import { WorkBlockCard } from "../../../mobile-web/src/components/WorkBlockCard";
import { shownShells } from "../../../mobile-web/src/components/RunningShells";
import { afterClear, clearMark } from "../../../mobile-web/src/terminal/clearedSession";
import { recordedRun, recordsPrompt } from "../../../mobile-web/src/terminal/pendingPrompts";
import { limitWarnings } from "../../../mobile-web/src/terminal/sessionUsage";
import type { AskedQuestion, RunningShell, StepOutput, TranscriptEntry } from "../../../mobile-web/src/api";
import type { AsyncAnswer } from "../../../mobile-web/src/screens/terminal/useAsyncAsk";
import type { UntestedId } from "../../lib/untested";
import { projectIdOfScope } from "../../lib/terminal/ptyId";

/** How long a spoken edit's note ("Removed …") stays on the voice line. */
const EDIT_NOTE_MS = 4_000;

/** How long the agent's question must stay gone before a prompt that waited
 * on it is typed: a question with several steps redraws between them. */
const QUESTION_GONE_MS = 1_500;
/** How soon after the pane's output the live screen is read again, and how
 * often regardless (the busy row's timer, a pane not created yet). */
const LIVE_SETTLE_MS = 250;
const LIVE_POLL_MS = 1500;
/** How long an answered dialog stays unclickable while the session redraws. */
const ANSWER_WAIT_MS = 3000;
/** How long the dialog an answer brought up stays unclickable. A CLI asks
 * its next question at once and in the same place — Codex's "Hooks need
 * review" under its folder question, both with their first row first — so the
 * second click of a double-click, meant for the answered row, took the new
 * dialog's first row (`Review hooks`) unseen. */
const NEXT_DIALOG_HOLD_MS = 600;
/** How long the screen must show something the Reader cannot read
 * (`ReaderLive.stray`) before the chat points at the terminal: a CLI starting
 * up, a picker answered from the composer or a redraw passes through such a
 * screen for a moment. */
const STRAY_MS = 3000;
const ENCODER = new TextEncoder();


/** A shell command sent to the background, where it runs on past the turn,
 * as a line under the working row: what it does (the agent's description,
 * else the command), and on a click the whole command — the terminal shows
 * only its first rows. */
function RunningShellLine({ shell }: { shell: RunningShell }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const commandId = useId();
  const summary = shell.description || shell.command.split("\n", 1)[0];
  return (
    <div className="terminal-reader-shell">
      <button
        type="button"
        className="terminal-reader-working terminal-reader-shell-toggle"
        aria-expanded={open}
        aria-controls={commandId}
        title={t(open ? "terminal.reader.shellHide" : "terminal.reader.shellShow")}
        onClick={() => setOpen((shown) => !shown)}
      >
        <span className="terminal-reader-shell-mark" aria-hidden="true">$</span>
        <span>{t(shell.background ? "terminal.reader.shellBackground" : "terminal.reader.shellWorking")}</span>
        <small className="terminal-reader-shell-summary">{summary}</small>
        <UntestedTag id="terminal.reader.shellWorking" />
        <span className={open ? "terminal-reader-subagent-caret open" : "terminal-reader-subagent-caret"} aria-hidden="true">▾</span>
      </button>
      {open && (
        <pre id={commandId} className="terminal-reader-question-context terminal-reader-shell-command">
          {shell.command}{shell.cut && "…"}
        </pre>
      )}
    </div>
  );
}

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
const OPTION_BUTTONS_ROOT = ".terminal-reader, .reader-side-chat-body";
const OPTION_BUTTONS = "button.terminal-reader-option:not(:disabled)";

/** Moves the keyboard from the composer onto the open question's rows: the
 * row the CLI has highlighted, else the first. False when none can be picked. */
function focusQuestionOption(from: Element): boolean {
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
function LiveQuestion({ ptyId, live, subject, answered, failure, busy, onAnswer, onType, onStep }: {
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
function AskedQuestions({ questions, time, asking, busy, sending, pick }: {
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

/** The chat's path links (`lib/terminal/pathLinks`): every path-shaped word
 * the shown conversation holds, looked up once — the file it opens, or null.
 * A turn is drawn only once its words are in here (see the reads), and a word
 * once looked up keeps its answer, so a shown bubble never gains or loses a
 * link afterwards. */
const PathLinksContext = createContext<ReadonlyMap<string, FileEntry | null>>(new Map());
const NO_PATH_LINKS: ReadonlyMap<string, FileEntry | null> = new Map();
const NO_LINKS: readonly ChatLink[] = [];
const NO_SHELLS: readonly RunningShell[] = [];
/** The chat's web links are dressed like its file links (`linkPathsInHtml`). */
const WEB_LINKS = { webLinks: true } as const;

function CopyCodeButton({ block }: { block: HTMLElement }) {
  const t = useT();
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  return <div className="terminal-reader-code-actions">
    <button type="button" onClick={async (event) => {
      event.stopPropagation();
      const code = block.querySelector("pre code") ?? block.querySelector("pre");
      if (!code) return;
      try {
        await copyText(code.textContent ?? "");
        setStatus("copied");
      } catch {
        setStatus("failed");
      }
    }}>{t(status === "copied" ? "fileViewer.copied" : "common.copy")}</button>
    <UntestedTag id="terminal.reader.copyCode" />
    {status === "failed" && <span role="alert">{t("terminal.copyFailed")}</span>}
  </div>;
}

/** KaTeX over the formulas in `root` (`renderMathIn`, loaded on the first
 * answer that has one) once `html` is in the DOM. */
function useChatMath(root: RefObject<HTMLElement | null>, html: string): void {
  useEffect(() => {
    if (!html.includes('class="md-math')) return;
    let cancelled = false;
    void import("../../lib/viewers/mathRender").then((m) => {
      if (!cancelled && root.current) m.renderMathIn(root.current);
    });
    return () => { cancelled = true; };
  }, [root, html]);
}

function AnswerMarkdown({ html }: { html: string }) {
  const root = useRef<HTMLDivElement>(null);
  const [blocks, setBlocks] = useState<HTMLElement[]>([]);
  useChatMath(root, html);
  const withControls = useMemo(() => html.replace(/<pre(\s[^>]*)?>/g, '<div class="terminal-reader-code-block"><pre$1>')
    .replace(/<\/pre>/g, "</pre></div>"), [html]);
  useLayoutEffect(() => {
    setBlocks(Array.from(root.current?.querySelectorAll<HTMLElement>(".terminal-reader-code-block") ?? []));
  }, [withControls]);
  return <>
    <div ref={root} className="markdown-body terminal-reader-md" dangerouslySetInnerHTML={{ __html: withControls }} />
    {blocks.map((block, index) => createPortal(<CopyCodeButton block={block} />, block, String(index)))}
  </>;
}

/** A tool call's subject in a work block: a file link (`linkPathsInHtml`'s
 * `a.file-link`, which the chat's one click handler opens in Data) when the
 * chat resolved its path, else the words. */
function WorkSubject({ text }: { text: string }) {
  const links = useContext(PathLinksContext);
  if (!links.get(text)) return <>{text}</>;
  return <a className="file-link" {...{ [PATH_LINK_ATTR]: text }} role="link" tabIndex={0}>{text}</a>;
}
const workSubject = (_step: TurnStep, text: string) => <WorkSubject text={text} />;
const workText = (text: string, cut: boolean) => <><AnswerText text={text} bare />{cut && "…"}</>;

/** Waits for a read's path lookup `learnt`, except on a conversation's first
 * read (no `version` yet): that one is drawn without waiting. */
async function firstReadOrLearnt(version: string | undefined, learnt: Promise<void>): Promise<void> {
  if (version !== undefined) return learnt;
  void learnt.catch(() => {});
}

/** One answer as formatted text (`answerHtml`, the phone's: formatting only,
 * nothing in it opens or loads), its file paths made links and the pictures
 * and PDFs among them drawn under it (`ReaderAnswerFiles`; `bare`: a work
 * block draws them under its card). Memoized on the
 * text: a new turn does not re-render every answer above it. */
const AnswerText = memo(function AnswerText({ text, bare = false }: { text: string; bare?: boolean }) {
  const links = useContext(PathLinksContext);
  // Formatted once per text: a path lookup answering re-runs the linking only.
  const formatted = useMemo(() => answerHtml(text), [text]);
  const html = useMemo(() => linkPathsInHtml(formatted, links, WEB_LINKS), [formatted, links]);
  return (
    <>
      <AnswerMarkdown html={html} />
      {!bare && <ReaderAnswerAlbum text={text} />}
    </>
  );
});

/** A prompt, formatted the same way (`promptHtml`: an answer's formatting,
 * its single line breaks kept) — a subagent's brief reads as written. A
 * prompt still sending is drawn `unlinked`: its paths are looked up only with
 * the record, and its bubble must not restyle when that arrives. */
const PromptText = memo(function PromptText({ text, unlinked = false }: { text: string; unlinked?: boolean }) {
  const links = useContext(PathLinksContext);
  // Web links need no lookup, so even a prompt still sending has them dressed.
  const formatted = useMemo(() => promptHtml(text), [text]);
  const html = useMemo(() => linkPathsInHtml(formatted, unlinked ? NO_PATH_LINKS : links, WEB_LINKS), [formatted, links, unlinked]);
  const root = useRef<HTMLDivElement>(null);
  useChatMath(root, html);
  return <div ref={root} className="markdown-body terminal-reader-md" dangerouslySetInnerHTML={{ __html: html }} />;
});

/** The chat's setting row uses readable labels; command text stays intact
 * in the transcript and in data-prompt for restoring it to the composer. */
function readerCommandLabel(command: NonNullable<TranscriptTurn["command"]>, t: ReturnType<typeof useT>): string {
  return readableCommandLabel(command, { model: t("terminal.reader.model"), effort: t("terminal.reader.effortUnknown") });
}

const NO_HISTORY: readonly SentAgentPrompt[] = [];
const phoneNameOf = (origin: PromptOrigin | undefined): string | undefined => (origin?.from === "phone" ? origin.name : undefined);

/** What a subagent's card or list row opens: its handle and what it says. */
type SubagentPick = Pick<TranscriptTurn, "subagent" | "text" | "role" | "workflow" | "helper">;

/** Memoised: the Reader re-renders on every live-screen tick while an agent
 * streams, and a turn already drawn has nothing new to say then. */
const Turn = memo(function Turn({ turn, onContinue, onEdit, lead, cutLabel, planLabel, interruptedLabel, agentLabel, answerName, use24h, onOpenAgent, action, restore, sentFrom, phoneName, pickAsync, asyncBusy, asyncSending, atWork = false }: {
  /** On a prompt: where it was sent from, and the phone's name (`PromptOriginMark`). */
  sentFrom?: PromptOrigin["from"];
  phoneName?: string;
  /** On a command: the commands sent just before it, drawn on its rule (`commandRuns`). */
  lead?: string;
  /** A prompt bubble's "Restore files to before this" (`ReaderCheckpoints`). */
  restore?: ReactNode;
  action?: ReactNode;
  turn: TranscriptTurn;
  /** "Continue in a new chat from here", beside a message's time. */
  onContinue?: (turn: TranscriptTurn) => void;
  /** Edit a sent prompt and send it again from there. */
  onEdit?: (turn: TranscriptTurn) => void;
  cutLabel: string;
  planLabel: string;
  interruptedLabel: string;
  agentLabel: string;
  answerName: string;
  use24h: boolean;
  onOpenAgent: (turn: SubagentPick) => void;
  pickAsync?: ReturnType<typeof useReaderAsyncAsk>["pick"];
  asyncBusy?: boolean;
  asyncSending?: boolean;
  /** On a subagent's card: it is at work (`subagentAtWork`, read where the
   *  turns are drawn), so only a card whose state changed redraws. */
  atWork?: boolean;
}) {
  const t = useT();
  const withFiles = useDrawsInbox(turn.text);
  const moment = chatMoment(turn.stamp);
  const carryOn = onContinue && continuableTurn(turn) && (
    <button type="button" className="terminal-reader-continue" onClick={() => onContinue(turn)} title={t("cliHandoff.from.button")} aria-label={t("cliHandoff.from.button")}>
      <ArrowRightIcon size={12} />
    </button>
  );
  const edit = onEdit && editableTurn(turn) && <EditPromptButton onEdit={() => onEdit(turn)} />;
  const clock = moment && chatTime(moment, use24h);
  const time = clock && <small className="terminal-reader-time">{edit}{carryOn}{clock}</small>;
  const cut = turn.cut && <small className="terminal-reader-cut">{cutLabel}</small>;
  if (turn.kind === "agent") {
    // The phone's `SubagentCard`: when it started, and a click opens its own
    // conversation. One that has reported back wears the tab strip's ✓ (where
    // its CLI records that). One whose CLI has not yet recorded where its
    // conversation lives cannot be opened yet.
    // Its state line: done and when it started, "starting…" until it can be
    // opened, else when it started. At work, its tile wears the working dots.
    const openable = !!turn.subagent;
    const started = moment ? chatTime(moment, use24h) : "";
    const state = turn.finished ? (started ? t("terminal.reader.subagentDoneAt", { time: started }) : t("terminal.reader.subagentDone"))
      : !openable ? t("terminal.reader.subagentStarting") : started;
    const classes = ["terminal-reader-subagent", turn.finished && "finished", atWork && "running"].filter(Boolean).join(" ");
    return (
      <button type="button" className={classes} disabled={!openable} onClick={() => onOpenAgent(turn)}>
        <span className="terminal-reader-subagent-tile">
          {atWork ? <span className="terminal-reader-working-dots" aria-hidden="true"><i /><i /><i /></span>
            : turn.finished && <TabStatusMark stateClass="finished" />}
        </span>
        <span className="terminal-reader-subagent-body">
          <small>
            <b>{turn.role ?? agentLabel}</b>
            {state && <> <span className="terminal-reader-subagent-state">{state}</span></>}
            {" "}<UntestedTag id="terminal.reader.subagents" />
          </small>
          <span className="terminal-reader-subagent-task">{turn.text}{turn.cut && "…"}</span>
        </span>
        {openable && <span className="terminal-reader-subagent-chevron" aria-hidden="true">›</span>}
      </button>
    );
  }
  if (turn.kind === "interrupted") {
    // The user cut the turn off: a rule like a slash command's, in the
    // interrupted ring's colour.
    return (
      <div className="terminal-reader-command interrupted" role="separator">
        <span><span aria-hidden="true">■ </span>{interruptedLabel} <UntestedTag id="terminal.reader.interrupted" /></span>
      </div>
    );
  }
  if (turn.command) {
    const inline = commandArgsInline(turn.command.args);
    const setting = commandSettingKey(turn.command) !== null;
    return <>
      <div className={`terminal-reader-command ${setting ? "session-setting" : "single-action"}`} role="separator" data-event-turn={turn.key} data-prompt={turn.command.args ? `${turn.command.name} ${turn.command.args}` : turn.command.name}>
        <span className="terminal-reader-command-body">
          <small className="terminal-reader-command-kind" title={t(setting ? "terminal.reader.commandSessionHint" : "terminal.reader.commandOnceHint")}>{t(setting ? "terminal.reader.commandSession" : "terminal.reader.commandOnce")}</small>
          <span className="terminal-reader-command-text">{lead ? `${lead}${COMMAND_SEPARATOR}${readerCommandLabel(turn.command, t)}` : readerCommandLabel(turn.command, t)}</span>
          {!setting && time}
          <UntestedTag id="terminal.reader.commandKinds" />
        </span>
      </div>
      {/* A `/design @inbox-picture` prompt's picture shows as in any prompt. */}
      {!inline && <div className={withFiles ? "terminal-reader-turn user with-files" : "terminal-reader-turn user"}>
        <ReaderPromptBody text={turn.command.args}>{(words) => <p>{words}</p>}</ReaderPromptBody>
        {time}
      </div>}
    </>;
  }
  if (turn.kind === "prompt") {
    const stamped = sentFrom ? (
      <small className="terminal-reader-time">
        {edit}{carryOn}<PromptOriginMark from={sentFrom} phone={phoneName} />{moment && chatTime(moment, use24h)}
      </small>
    ) : time;
    return (
      <div className={withFiles ? "terminal-reader-turn user with-files" : "terminal-reader-turn user"} data-event-turn={turn.key} data-prompt={turn.text}>
        <ReaderPromptBody text={turn.text}>{(words) => <PromptText text={words} />}</ReaderPromptBody>
        {cut}{stamped}{restore}
      </div>
    );
  }
  // A local model's tool calls are drawn in their turn's work block
  // (`ReaderWorkBlock`), never one by one.
  if (turn.kind === "step") return null;
  if (turn.kind === "thinking") {
    // A local model's reasoning (only a local-model tab's read carries it):
    // folded under one muted line in its place in the turn, a click opens it.
    return (
      <details className="terminal-reader-thinking">
        <summary>{t("terminal.reader.thinking")} <UntestedTag id="terminal.reader.thinking" /></summary>
        <p>{turn.text}{turn.cut && "…"}</p>
      </details>
    );
  }
  if (turn.questions) return <AskedQuestions questions={turn.questions} time={time} asking={turn.asking} busy={asyncBusy} sending={asyncSending}
    pick={pickAsync && ((question, row) => { void pickAsync(turn.key, question, row); })} />;
  return (
    <div data-event-turn={turn.key} className={turn.plan ? "terminal-reader-turn agent plan" : "terminal-reader-turn agent"}>
      {turn.plan && <small className="terminal-reader-plan-head">{planLabel}</small>}
      <AnswerText text={turn.text} />
      {action}
      {turn.model && <small className="terminal-reader-model-chip" title={t("terminal.reader.modelChanged")}>{transcriptModelTag(turn.model, "claude")}<UntestedTag id="terminal.reader.modelChange" /></small>}
      {cut}
      {answerName && !turn.plan ? (
        <div className="terminal-reader-byline">
          <CopyAnswer text={turn.text} />
          {carryOn}
          <strong>{answerName}</strong>
          {clock && <small className="terminal-reader-time">{clock}</small>}
        </div>
      ) : time}
    </div>
  );
});

/**
 * The Reader's composer, holding its own draft: a keystroke re-renders this
 * box, never the conversation above it — with a long chat that was every turn
 * and the facts row per key, on the one renderer thread typing waits for.
 * Mounted while steering holds the keyboard (drawn as nothing), so a draft
 * survives steering; steering's Prompt key shows it again with the keyboard
 * (`registerReaderComposer`), and sending or Esc hides it, steering back on
 * the level the key was pressed on. An unsent draft is kept per tab (`readerDrafts`), so
 * it survives the Reader unmounting too — another tab shown, the switch
 * flipped. Sends through the prompt box's path (`sendSteeringPrompt`); ↑/↓
 * walk `history`; Esc is `onEscape`. ↑ in the empty box while Claude shows
 * prompts sent from here as queued takes them back out of its queue to be
 * edited (`queuePull`), and `onPulled` drops their bubbles; `pullRef` is the
 * same for the sending bubble's Cancel and edit.
 *
 * With a Claude subagent open, `subagent`, the words go to it instead — through
 * Claude Code's own agent list (`subagentInput`), the one way it takes them —
 * and nothing goes anywhere when that subagent cannot be reached.
 */
/** Why a message to a subagent did not go, said in the composer. */
/** Claude's TUI stayed on a subagent: words for the session were not sent. */
class SubagentViewedError extends Error {}

const SUBAGENT_SEND_FAILED: Record<SubagentSendFailure, TranslationKey> = {
  not_listed: "terminal.reader.subagentNotListed",
  ambiguous: "terminal.reader.subagentAmbiguous",
  not_opened: "terminal.reader.subagentNoWay",
  send_failed: "terminal.reader.sendFailed",
};

/** What the Reader hands its composer for voice (docs/desktop_voice_plan.md
 * step 4): read-aloud lives with the conversation, the mic with the composer. */
interface ReaderVoiceLoop {
  /** The hands-free loop is on: the experimental flag and its chip. */
  handsFree: boolean;
  /** Read-aloud owes or is saying an answer (`useReaderReadAloud`). */
  reading: boolean;
  /** The newest answer's key in the conversation. */
  lastAnswer: string | null;
  /** Answers the question on screen when an utterance picks one of its rows. */
  pick: (utterance: string) => VoicePickResult;
  commitPick: (pick: VoicePick) => void;
  stopReading: () => void;
  /** Why read-aloud could not speak, if it could not. */
  readProblem: TranslationKey | null;
  /** The mic listens (or not); `speakOver`: read-aloud may speak over it. */
  onListening: (listening: boolean, speakOver: boolean) => void;
  /** The read-aloud and hands-free chips, for the chip row's end. */
  chips: ReactNode;
  /** The session's turns, and whether it has been read once: what a spoken
   * jump's landing reads (`useReaderVoiceLanding`). */
  turns: readonly TranscriptTurn[];
  transcriptRead: boolean;
  /** Answers the landing said: read-aloud does not say them again. */
  markRead: (keys: readonly string[]) => void;
}

/** How long a failed subagent stop's note stays under its Stop. */
const SUBAGENT_STOP_NOTE_MS = 8000;
/** After the session's stop, before the Subagents panel's keys: longer than
 * tmux's `escape-time`, as `queuePull`'s gap between OpenCode's Escs. */
const SUBAGENT_STOP_GAP_MS = 600;

/** The `/` menu's `/resume` row is the Resume menu's (`resumeFromComposer`). */
const RESUME_ROW_FLAGS: readonly SlashRowFlag[] = [{ line: "/resume", untested: "terminal.reader.slashResume" }];

function ReaderComposer({ scope, tabKey, tabRef, cwd, remoteHost, ptyId, cli, subagent, helperOpen, history, queued, focused, visible, docked, beside = false, resting, onBusy, steering, questionOpen, inputBlocked, suggestion, suggestionLocal = false, suggestionModel = "", onDraftEmpty, chipSlot, actionSlot, voiceLoop, onEscape, onStatus, onPulled, pullRef, takeBackRef, edit }: {
  scope: string;
  tabKey: string;
  tabRef: RefObject<TabEntry | undefined>;
  /** The folder the tab's agent runs in and the host it runs on, as the
   * session is read by: what a completion of the draft names the tab with. */
  cwd?: string;
  remoteHost?: string | null;
  /** The tab's CLI (`agentFamily`): whose commands the `/` menu offers. */
  cli: string;
  /** The pane the subagent's list is read off and walked in. */
  ptyId: string;
  /** The open subagent to write to: its description and type. */
  subagent?: { task: string; role?: string };
  /** A helper (`tabs_helper`) is open: its words go to the helper's own pane
   * (`id`, while it lives), never to the session or Claude's agent list. */
  helperOpen?: { id?: string };
  history: readonly string[];
  /** Prompts sent to the session while Claude works, still drawn as sending. */
  queued: readonly SentPrompt[];
  focused: boolean;
  /** Chat, Diffs or Data is shown: the box is on screen and takes inserts. */
  visible: boolean;
  /** Docked under Diffs or Data rather than under the chat. */
  docked: boolean;
  /** Under the chat in the side panel, Diffs or Data in the tab. */
  beside?: boolean;
  /** Docked and at rest: one line, no chips (`dockOpen` in the Reader). */
  resting: boolean;
  /** Told when the box starts or stops holding something that keeps the
   * dock open (a draft, the mic, the `/` menu, a Prompt-key handoff); only
   * on the change, so the Reader never renders per keystroke. */
  onBusy: (busy: boolean) => void;
  steering: boolean;
  /** A dialog waits on an answer: ↑/↓ in an empty composer walk its rows. */
  questionOpen: boolean;
  /** Startup and CLI dialogs must finish before composing a message. */
  inputBlocked: boolean;
  /** A suggestion for the next message: Claude's own, read off its empty
   * box, else the local model's (`lib/agents/nextPrompt`). */
  suggestion: string;
  /** `suggestion` is the local model's. */
  suggestionLocal?: boolean;
  /** The local model that wrote it ("" when the backend names none). */
  suggestionModel?: string;
  /** Told whether the draft is empty, on every change of it: the local
   * model's suggestion is dropped at the first keystroke. */
  onDraftEmpty?: (empty: boolean) => void;
  /** The facts row's end, where the chip row goes; in the text box without it. */
  chipSlot: HTMLElement | null;
  /** The top bar's right end: a send error shows there while the composer is hidden. */
  actionSlot?: HTMLElement | null;
  voiceLoop: ReaderVoiceLoop;
  onEscape: () => void;
  onStatus: (panel: ReaderPanel) => void;
  /** These of `queued` left Claude's queue for the composer. */
  onPulled: (ids: number[]) => void;
  /** Set to what takes `queued` back into the box, whatever it holds. */
  pullRef: MutableRefObject<(() => void) | null>;
  /** Set to what puts a prompt Claude handed back on a stop into the box,
   * before what it holds (`takeBackStopped`). */
  takeBackRef: MutableRefObject<((text: string, cleared: boolean) => void) | null>;
  /** An earlier message being edited in this box. */
  edit: MessageEdit;
}) {
  const t = useT();
  const assistantChat = scope === ASSISTANT_SCOPE;
  const [draft, setDraft] = useState(() => readerDraft(scope, tabKey));
  /** The caret stands at the draft's end with nothing selected: where a
   * completion of it is drawn (`PromptGhost`). */
  const [caretAtEnd, setCaretAtEnd] = useState(true);
  const readCaret = (box: HTMLTextAreaElement) =>
    setCaretAtEnd(box.selectionStart === box.value.length && box.selectionEnd === box.value.length);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  /** Send was pressed while the agent asked something: typed into the pane,
   * the words would be the question's keys — a row picked, or the question
   * cancelled. They stay in the box until the question has gone. */
  const [waitingOnQuestion, setWaitingOnQuestion] = useState(false);
  const pulling = useRef(false);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  /** Ctrl+Z / Ctrl+Shift+Z (`editorUndo`/`editorRedo`): the composer's own
   * history, since React setting the value loses the box's. `draftRef` is
   * the text a change replaces; `caretAt` where an undo puts the caret. */
  const undo = useRef(new DraftUndo());
  const draftRef = useRef(draft);
  const caretAt = useRef<number | null>(null);
  /** Set below; a send outliving this box writes the tab's kept draft instead. */
  const lostRef = useRef<(text: string, reason: LostReason) => void>(() => {});
  const composerMounted = useRef(true);
  useEffect(() => {
    composerMounted.current = true;
    return () => { composerMounted.current = false; };
  }, []);
  /** Spoken edits are matched in the language listened in; with the
   * recognizer left to detect it, in the one it has heard (`spokenIn`, set by
   * `useReaderVoice` from the finals' language and `voice:lang`), else the app's. */
  const uiLanguage = useI18nStore((s) => s.lang);
  const voiceLangChoice = useSettingsStore((s) => s.settings?.voice_lang);
  const spokenIn = useRef<Language | null>(null);
  const forcedLanguage: Language | null = voiceLangChoice && voiceLangChoice !== "auto" && voiceLangChoice !== "detect" ? voiceLangChoice as Language : null;
  const editLanguageOf = () => forcedLanguage ?? (voiceLangChoice === "detect" ? spokenIn.current : null) ?? uiLanguage;
  /** Dictation writes the words of a segment still being said into the draft
   * (`useLiveDictation`); it keeps the caret where the user had it. */
  const dictation = useLiveDictation({ draftRef, setDraft, boxRef: composerRef, language: editLanguageOf,
    record: (before, after) => undo.current.record(before, after, false),
  });
  const settledDraft = useRef(dictation.settledDraft);
  settledDraft.current = dictation.settledDraft;
  useEffect(() => setReaderDraft(scope, tabKey, settledDraft.current()), [scope, tabKey, draft]);
  const onDraftEmptyRef = useRef(onDraftEmpty);
  onDraftEmptyRef.current = onDraftEmpty;
  const draftEmpty = !draft;
  useEffect(() => onDraftEmptyRef.current?.(draftEmpty), [draftEmpty]);
  const renderedRef = useRef(dictation.rendered);
  renderedRef.current = dictation.rendered;
  useLayoutEffect(() => {
    draftRef.current = draft;
    const moved = caretAt.current !== null;
    if (caretAt.current !== null) composerRef.current?.setSelectionRange(caretAt.current, caretAt.current);
    caretAt.current = null;
    renderedRef.current(moved);
    // A taken suggestion, an undo or a recalled prompt moves the caret
    // without a key of its own.
    const box = composerRef.current;
    if (box) setCaretAtEnd(box.selectionStart === box.value.length && box.selectionEnd === box.value.length);
  }, [draft]);
  // Three lines until the text needs more: the box grows with it (upward, the
  // composer stays on the pane's last row) up to its CSS max-height. At rest
  // under a panel it is one line whatever it holds: CSS sets the height.
  useLayoutEffect(() => {
    const box = composerRef.current;
    if (!box) return;
    if (resting) {
      box.style.height = "";
      return;
    }
    box.style.height = "auto";
    if (box.scrollHeight > box.clientHeight) box.style.height = `${box.scrollHeight + box.offsetHeight - box.clientHeight}px`;
  }, [draft, resting]);
  const shortcutOverrides = useShortcutOverrides();
  /** Where the ↑/↓ walk stands in `history`, and the draft it set aside;
   * null while the composer holds the user's own draft. */
  const historyAt = useRef<number | null>(null);
  const setAsideDraft = useRef("");
  /** The `/` menu (`ReaderSlashMenu`): the commands sent to this CLI before,
   * the row ↑/↓ moved to (null before they were pressed) and whether Esc
   * closed it for the draft as it stands. */
  const [usedSlash, setUsedSlash] = useState(() => readSlashCommands(cli));
  useEffect(() => setUsedSlash(readSlashCommands(cli)), [cli]);
  const [slashAt, setSlashAt] = useState<number | null>(null);
  const [slashClosed, setSlashClosed] = useState(false);
  /** The tab's `/resume` is the Resume menu's (`shared/resumeCommand`): a
   * Claude, Codex, OpenCode, Copilot, Antigravity, Muse or Cursor tab here. */
  const resumeOffered = !assistantChat && chatsOffered(scope, tabRef.current ?? undefined);
  const resumeRow = t("terminal.chats.slashRow");
  // Not over a recalled prompt: ↑/↓ there walk the history, not the menu.
  const slashMenu = useMemo(() => {
    if (slashClosed || historyAt.current !== null) return [];
    const rows = slashSuggestions(draft, cli, usedSlash);
    return resumeOffered ? withResumeRow(rows, draft, resumeRow) : rows;
  }, [slashClosed, draft, cli, usedSlash, resumeOffered, resumeRow]);
  const editDraft = (next: string, typing = false) => {
    const before = dictation.settledDraft();
    draftRef.current = next;
    undo.current.record(before, dictation.settledDraft(), typing);
    setDraft(next);
    setSendError("");
    setSlashAt(null);
    setSlashClosed(false);
  };
  /** The draft an edit pushed aside: back on Cancel, and once the edit went. */
  const beforeEdit = useRef<string | null>(null);
  useEffect(() => {
    if (!edit.editing) {
      // Ended by its send, which restores the draft itself, or by Cancel.
      if (sending || beforeEdit.current === null) return;
      editDraft(beforeEdit.current);
      beforeEdit.current = null;
      return;
    }
    beforeEdit.current ??= draftRef.current;
    historyAt.current = null;
    editDraft(edit.editing.text);
    caretAt.current = edit.editing.text.length;
    composerRef.current?.focus();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edit.editing]);
  const pickSlash = (suggestion: SlashSuggestion) => {
    editDraft(suggestion.args ? `${suggestion.line} ` : suggestion.line);
    composerRef.current?.focus();
  };
  /** Claude Code's prompt suggestion, as its own CLI shows it: dimmed in the
   * empty box (the placeholder), taken into it by Tab or →, so the user still
   * sends, edits or ignores it. */
  const shownSuggestion = suggestion && !subagent && !sending ? suggestion : "";
  const suggestionKey = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!shownSuggestion || draft || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return false;
    if (e.key !== "Tab" && e.key !== "ArrowRight") return false;
    editDraft(shownSuggestion);
    caretAt.current = shownSuggestion.length;
    return true;
  };
  /** How the prompt being typed goes on, by the local Suggestions model
   * (`usePromptComplete`): dim after the caret, taken by Tab or → like the
   * suggestion — and the rest of that suggestion while it is typed along.
   * Not over a recalled prompt, the `/` menu or a subagent's box. */
  const completion = usePromptComplete({
    scope,
    tab: tabRef.current ?? undefined,
    cwd,
    remoteHost,
    visible: visible && !resting && !subagent && !sending && !inputBlocked && historyAt.current === null && slashMenu.length === 0,
    draft,
    atEnd: caretAtEnd,
    seed: shownSuggestion,
    seedModel: suggestionModel,
    seedLocal: suggestionLocal,
  });
  const completionKey = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!completion.text || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return false;
    if (e.key !== "Tab" && e.key !== "ArrowRight") return false;
    const box = e.currentTarget;
    if (box.selectionStart !== draft.length || box.selectionEnd !== draft.length) return false;
    const next = draft + completion.text;
    editDraft(next);
    caretAt.current = next.length;
    return true;
  };
  const forgetSlash = (line: string) => {
    forgetSlashCommand(cli, line);
    setUsedSlash(readSlashCommands(cli));
    setSlashAt(null);
  };

  /** Steering's Prompt key showed the composer under steering: the level
   * steering comes back on once the prompt is sent or Esc pressed. */
  const [steerOpen, setSteerOpen] = useState<SteeringBaseLevel | null>(null);
  const steerOpenRef = useRef(steerOpen);
  steerOpenRef.current = steerOpen;
  const openForSteering = useRef<(level: SteeringBaseLevel, lead?: SteeringAgentCommand) => boolean>(() => false);
  openForSteering.current = (level, lead) => {
    if (lead) {
      const next = ledDraft(draftRef.current, lead);
      editDraft(next);
      caretAt.current = next.length;
    }
    setSteerOpen(level);
    return true;
  };
  // A composer on show answers the key, also while its CLI is starting or asks
  // something (shown by the key it takes text; Enter keeps it then, saying
  // why). Only a pane without one gets the prompt box over the window.
  useEffect(
    () => visible ? registerReaderComposer(ptyId, (level, lead) => openForSteering.current(level, lead)) : undefined,
    [ptyId, visible],
  );
  // Shown with the keyboard, caret at the end of the text.
  useLayoutEffect(() => {
    const box = composerRef.current;
    if (steerOpen === null || !box) return;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }, [steerOpen]);
  // Steering went on again, or its handoff was dropped: the composer is the
  // Prompt key's no more.
  useEffect(() => {
    if (steerOpen === null) return;
    const check = (handedTo: string | null) => {
      if (handedTo !== "prompt") setSteerOpen(null);
    };
    check(useKeyboardSteeringStore.getState().handedTo);
    return useKeyboardSteeringStore.subscribe((state) => check(state.handedTo));
  }, [steerOpen]);
  // The Chat went out of view: steering takes it from here.
  useEffect(() => {
    if (steerOpen === null || visible) return;
    setSteerOpen(null);
    const steeringState = useKeyboardSteeringStore.getState();
    if (steeringState.handedTo === "prompt") steeringState.enter(steerOpen);
  }, [steerOpen, visible]);
  // A press outside the composer and its chips: the pointer has taken over,
  // nothing waits to come back (the composer stays, as without steering).
  useEffect(() => {
    if (steerOpen === null) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target instanceof Node ? e.target : null;
      const within = !!target && (!!composerRef.current?.closest(".terminal-reader-composer")?.contains(target) || !!chipSlot?.contains(target));
      if (!within && useKeyboardSteeringStore.getState().handedTo === "prompt") useKeyboardSteeringStore.getState().dropHandoff();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [steerOpen, chipSlot]);
  /** Hide the composer the Prompt key showed: steering back on its level. */
  const backToSteering = () => {
    const level = steerOpenRef.current;
    if (level === null) return;
    setSteerOpen(null);
    composerRef.current?.blur();
    if (useKeyboardSteeringStore.getState().handedTo === "prompt") useKeyboardSteeringStore.getState().enter(level);
  };

  // The keyboard goes to the composer whenever this pane is the focused one,
  // and back to it when steering lets go. A new tab's box is `disabled` until
  // its CLI is up (`inputBlocked`), and a disabled box ignores `focus()`, so
  // it is taken again when the box unlocks — then only from nowhere (the body),
  // this pane's own chat (a question's answer rows) or its own xterm under the
  // Reader, never from a field the user moved to meanwhile.
  const wasBlocked = useRef(inputBlocked);
  useEffect(() => {
    const unlocked = wasBlocked.current && !inputBlocked;
    wasBlocked.current = inputBlocked;
    if (!focused || !visible || steering || inputBlocked) return;
    const box = composerRef.current;
    if (!box) return;
    if (unlocked) {
      const active = document.activeElement;
      const fromNowhere = !active || active === document.body;
      // The Reader holds Diffs/Data too, but `focused` is false under them.
      const fromThisPane = !!box.closest(OPTION_BUTTONS_ROOT)?.contains(active)
        || !!terminalFor(ptyId)?.element?.contains(active);
      if (!fromNowhere && !fromThisPane) return;
    }
    box.focus();
  }, [focused, visible, steering, inputBlocked, ptyId]);

  // Files dropped onto the pane (`lib/terminal/terminalDrop`) land here while
  // the Reader is up: at the cursor when the box has focus, else at the end.
  // Under Diffs or Data too, where the focus opens the docked box.
  useEffect(() => visible ? onReaderInsert(ptyId, (text) => {
    const box = composerRef.current;
    const focusedBox = box !== null && document.activeElement === box;
    const current = draftRef.current;
    const next = spliceSpaced(current, focusedBox ? box.selectionEnd : current.length, text);
    undo.current.record(current, next, false);
    draftRef.current = next;
    setDraft(next);
    setSendError("");
    box?.focus();
  }) : undefined, [ptyId, visible]);

  // Files copied in the file manager, or an image with no text on the
  // clipboard (a screenshot), land like a dropped file: an inbox `@`
  // reference typed at the caret through the insert above. `pastedImage` is
  // a pasted image's reference, for the pill while the draft still holds it.
  const [pastedImage, setPastedImage] = useState("");
  const onComposerPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    pasteIntoAgentBox(event, ptyId, ({ text, error, image }) => {
      if (text && insertIntoReader(ptyId, text) && image) setPastedImage(text.trim());
      if (error) setSendError(t(error));
    });
  };

  /** The whole pane, for queue and subagent walks: Codex can draw its
   * queue heading above the last 40 rows in a tall terminal. */
  const paneRows = () => {
    const term = terminalFor(ptyId);
    return term ? bufferRows(term.buffer.active, term.rows) : [];
  };
  const paneKey = (key: string) => {
    noteUserInput(ptyId);
    return writeAppInput(ptyId, ENCODER.encode(key)).then(() => true, () => false);
  };
  /** Claude's TUI on the session again before words meant for it go in: left
   * on a subagent (by hand in the terminal), its box sends there instead, and
   * the session never records them — their bubbles stood as queued for good. */
  const backToSession = async () => {
    if (cli === "claude" && !(await viewSession({ rows: paneRows, key: paneKey }))) throw new SubagentViewedError();
  };

  /** What voice did to the draft, for "Tabby scratch that" (`draftEdit.ts`),
   * and the note an edit leaves on the voice line for a moment. */
  const [voiceEdits] = useState(() => new DraftVoiceHistory());
  const [editNote, setEditNote] = useState<DraftEditNote | null>(null);
  useEffect(() => {
    if (!editNote) return;
    const timer = window.setTimeout(() => setEditNote(null), EDIT_NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [editNote]);
  /** A dictated segment's final (`useReaderVoice`) joins the draft as typed
   * text would, undoable, in the place its provisional text held (else at the
   * end); one that ends in the spoken send ("go Tabby" / "los") sends the draft
   * without those words. "Tabby scratch that", "Tabby replace X by Y",
   * "Tabby plan" … edit the draft instead. The provisional text of the segment
   * leaves the draft first, so none of that is ever left behind in it and the
   * undo history only sees the settled step. An empty `heard` only settles. */
  const dictated = (heard: string, segment: number) => {
    const { at, taken, removed } = dictation.settle(segment);
    const clean = sanitizeVoiceTranscript(heard);
    if (!clean) return;
    // Read now, not from this render: the final that brought these words may
    // have named the language in the same tick.
    const edit = matchDraftEdit(clean, editLanguageOf());
    const recovering = dictation.live.hasRecovery();
    if (edit) {
      if (recovering) return;
      const outcome = voiceEdits.apply(edit, draftRef.current, (draft, command) => leadDraft(draft, command, prefixCommands));
      if (outcome.draft !== null) editDraft(outcome.draft);
      setEditNote(outcome.note);
      if (edit.send) void send();
      return;
    }
    // The user edited the provisional words into their own: not typed twice.
    if (taken) {
      if (!recovering && spokenSend(clean) !== null) void send();
      return;
    }
    const current = draftRef.current;
    const where = at === null ? current.length : Math.min(at, current.length);
    // Mid-draft the spoken send is judged on the dictated words alone.
    const range = { start: where, end: where + removed };
    const appended = where === current.length;
    const withWords = replaceDictated(current, range, clean);
    const sendless = spokenSend(appended ? withWords : clean);
    const spoken = sendless !== null;
    const next = sendless === null ? withWords : appended ? sendless
      : sendless ? replaceDictated(current, range, sendless) : current;
    if (!spoken) voiceEdits.piece(current, next, clean);
    if (next !== current) {
      const before = dictation.settledDraft();
      dictation.inserted(current, next, where, removed, segment);
      draftRef.current = next;
      undo.current.record(before, dictation.settledDraft(), false);
      setDraft(next);
      setSendError("");
      setSlashAt(null);
      setSlashClosed(false);
    }
    if (spoken && !recovering) void send();
  };
  /** A spoken jump landed here (`useReaderVoiceLanding`): the mic starts as
   * its button would, once `voice` exists. */
  const voiceStart = useRef<(gated: boolean) => void>(() => {});
  const voiceSpeech = useRef<() => ReaderSpeech | null>(() => null);
  const landingLine = useReaderVoiceLanding({
    ptyId,
    visible,
    ready: !sending && !inputBlocked,
    transcriptRead: voiceLoop.transcriptRead,
    turns: voiceLoop.turns,
    startMic: (gated) => voiceStart.current(gated),
    hasDraft: () => dictation.settledDraft().trim() !== "",
    markRead: voiceLoop.markRead,
    speech: () => voiceSpeech.current(),
    lang: editLanguageOf,
  });
  const voice = useReaderVoice({
    scope,
    tabKey,
    ptyId,
    visible,
    disabled: sending || inputBlocked,
    handsFree: voiceLoop.handsFree,
    reading: voiceLoop.reading,
    questionOpen,
    lastAnswer: voiceLoop.lastAnswer,
    onText: dictated,
    live: dictation.live,
    onSend: () => void send(),
    // Words still being said are not a draft a send could go out with.
    hasDraft: () => dictation.settledDraft().trim() !== "",
    pick: voiceLoop.pick,
    commitPick: voiceLoop.commitPick,
    spokenIn,
    readProblem: voiceLoop.readProblem,
    note: editNote ? t(editNote.key, editNote.params) : "",
    landingLine,
  });
  voiceStart.current = voice.start;
  voiceSpeech.current = voice.speech;
  const { onListening } = voiceLoop;
  useEffect(() => onListening(voice.holdsReading, voice.speakOver), [onListening, voice.holdsReading, voice.speakOver]);
  const holdsDock = draft.trim() !== "" || voice.listening || slashMenu.length > 0 || steerOpen !== null;
  useEffect(() => onBusy(holdsDock), [onBusy, holdsDock]);

  const send = async () => {
    const current = tabRef.current;
    // The ref, not the state: a spoken send calls this in the same tick the
    // dictated words went into the draft.
    const text = draftRef.current.trim();
    if (!current || !text || sending) return;
    // Only a box the Prompt key showed takes text while the session cannot take
    // it: the text stays, and the user sends it again once it can.
    if (inputBlocked) {
      setSendError(t(questionOpen ? "terminal.reader.answerQuestionFirst" : "terminal.reader.notStarted"));
      return;
    }
    // Any send stops the voice reading the last answer.
    voiceLoop.stopReading();
    // A Tabby chat has no facts row to open the panel in: the CLI answers.
    const panel = assistantChat ? null
      : STATUS_AGENTS[current.cmd] && text === "/status" ? "status"
      : CONTEXT_AGENTS[current.cmd] && text === "/context" ? "context" : null;
    if (panel) {
      onStatus(panel);
      setDraft("");
      undo.current.clear();
      setSendError("");
      historyAt.current = null;
      return;
    }
    if (questionOpen) {
      setWaitingOnQuestion(true);
      setSendError("");
      return;
    }
    setWaitingOnQuestion(false);
    // The CLI's resume command is the Resume menu's here: its own picker
    // draws only on the terminal.
    const resumeWords = !assistantChat && chatsOffered(scope, current)
      ? resumeCommandOf(current.cmd, completedSlashCommand(text, cli, usedSlash) ?? text)
      : null;
    if (resumeWords !== null) {
      await resumeFromComposer(current, resumeWords);
      return;
    }
    setSending(true);
    setSendError("");
    noteInputFrom(ptyId, "desktop");
    try {
      // A prefix the CLI's popup completes (`/clea`) runs that command.
      const command = completedSlashCommand(text, cli, usedSlash) ?? text;
      // A new conversation goes in as the Clear key's does, so the window
      // knows of it at once: Codex's hook says so only with the next prompt.
      if (isNewConversationCommand(command) && !(cli === "codex" && command === "/new")) {
        await backToSession();
        if (!(await startNewConversation(current))) return;
      } else if (helperOpen && !/^\s*\//u.test(text)) {
        // Words go to the open helper's own session, through the idle gate's
        // input of its pane: no draft is ever put in a helper by the host.
        if (!helperOpen.id) {
          setSendError(t("tabHelper.sendEnded"));
          return;
        }
        // A person's words into the helper: its own rounds start over (`noteInputFrom`
        // above named the asker's PTY, not the helper's `scope:id` one).
        noteTabMessagesHumanInput(`${scope}:${helperOpen.id}`);
        const sent = await submitScheduledAgentMessage(helperOpen.id, text, { whileBusy: true }).then(() => true, () => false);
        if (!sent) {
          setSendError(t("tabHelper.sendFailed"));
          return;
        }
      } else if (subagent && !/^\s*\//u.test(text)) {
        // Words go to the open subagent; a command stays the session's.
        const target = current.scheduleTargetId;
        if (!target) throw new Error("not an agent tab");
        const result = await sendToSubagent({
          rows: paneRows,
          // Its Esc hands the list's keyboard back: no turn is stopped.
          key: paneKey,
          command: (command) => typePaneKeys(ptyId, agentInputWrites(command)).then(() => true, () => false),
          type: () => submitScheduledAgentMessage(target, text, { whileBusy: true }).then(() => true, () => false),
        }, subagent);
        if (!result.ok) {
          setSendError(t(SUBAGENT_SEND_FAILED[result.reason]));
          return;
        }
      } else {
        await backToSession();
        if (edit.editing) {
          const refused = await edit.rewind({ rows: paneRows, key: paneKey }, !!useActivityStore.getState().busyByTab[ptyId] || queued.length > 0);
          if (refused) {
            setSendError(t(refused));
            return;
          }
        }
        // Shown as sending by the Reader's `onSentPrompt` listener. Words that
        // turn out not to have reached the agent come back to this box.
        const keptScope = scope;
        const keptTab = tabKey;
        await sendSteeringPrompt(current, text, {
          onLost: (reason) => {
            if (composerMounted.current) { lostRef.current(text, reason); return; }
            const kept = readerDraft(keptScope, keptTab);
            setReaderDraft(keptScope, keptTab, kept ? `${text}\n${kept}` : text);
          },
        });
      }
      // Words still on their way from the mic must not land in the emptied draft.
      voice.end();
      // Offered again by the `/` menu, newest first.
      rememberSlashCommand(cli, command);
      setUsedSlash(readSlashCommands(cli));
      edit.cancel();
      setDraft(beforeEdit.current ?? "");
      beforeEdit.current = null;
      undo.current.clear();
      historyAt.current = null;
      backToSteering();
    } catch (error) {
      setSendError(sendFailure(error));
    } finally {
      setSending(false);
    }
  };

  // The question answered (and no next one up after a moment: a question with
  // several steps redraws between them), the waiting words go in.
  const sendRef = useRef(send);
  sendRef.current = send;
  const holding = waitingOnQuestion && draft.trim() !== "";
  // Emptied by hand, nothing waits: the next words typed are not sent by themselves.
  useEffect(() => {
    if (waitingOnQuestion && !draft.trim()) setWaitingOnQuestion(false);
  }, [waitingOnQuestion, draft]);
  useEffect(() => {
    if (!holding || questionOpen) return;
    const timer = setTimeout(() => void sendRef.current(), QUESTION_GONE_MS);
    return () => clearTimeout(timer);
  }, [holding, questionOpen]);

  /** A `/resume` sent from the box (`shared/resumeCommand`): bare, the
   * strip's Resume menu opens; with words, the one earlier chat they name is
   * resumed as the menu resumes it, several open the menu filtered by them,
   * none is said under the box. Nothing goes to the CLI. */
  const resumeFromComposer = async (current: TabEntry, words: string) => {
    const done = () => {
      setDraft("");
      undo.current.clear();
      setSendError("");
      historyAt.current = null;
    };
    const chats = useReaderChatsStore.getState();
    if (!words) {
      if (chats.openMenu(ptyId)) done();
      else setSendError(t("terminal.chats.slashNoMenu"));
      return;
    }
    setSending(true);
    setSendError("");
    try {
      const target = await findResumeTarget(scope, current, cwd, words);
      if (target.kind === "several") {
        if (useReaderChatsStore.getState().openMenu(ptyId, words)) done();
        else setSendError(t("terminal.chats.slashSeveral", { words }));
      } else if (target.kind === "none") {
        setSendError(t("terminal.chats.slashNoMatch", { words }));
      } else if (target.chat.current) {
        setSendError(t("terminal.chats.slashCurrent"));
      } else if (useActivityStore.getState().busyByTab[ptyId]) {
        setSendError(t("terminal.chats.resumeBusy"));
      } else {
        const result = await resumeAgentChat(scope, current, cwd, target.chat.id);
        if (result === "resumed") done();
        else setSendError(t(RESUME_ERROR[result]));
      }
    } finally {
      setSending(false);
    }
  };

  /** `/clear` into the tab; false, with the reason said, when it did not go in. */
  const startNewConversation = async (current: TabEntry): Promise<boolean> => {
    if (assistantChat && current.assistant) return freshAssistantChat(current);
    if (await clearAgentTab(scope, current)) return true;
    // Codex refuses one mid-turn, and says so only in its terminal.
    const busy = agentFamily(agentTabLabel(current)) === "codex" && !!useActivityStore.getState().busyByTab[ptyId];
    setSendError(t(busy ? "terminal.reader.clearBusy" : "terminal.reader.sendFailed"));
    return false;
  };
  /** A Tabby chat's slash commands are off, so `/clear` would never reach its
   * CLI: Clear is its view's Relaunch — a fresh chat on the same CLI and
   * model, this one removed with this composer. */
  const freshAssistantChat = async (current: TabEntry): Promise<boolean> => {
    if (!current.assistant) return false;
    try {
      if (await replaceAssistantChat(current.assistant)) return true;
      setSendError(t("assistant.newChat.vanished"));
    } catch (error) {
      setSendError(isAiOffRefusal(error)
        ? t("sidePanel.aiOffHint")
        : t("assistant.newChat.failed", { reason: String(error).replace(/^Error: /, "") }));
    }
    return false;
  };
  const sendFailure = (error: unknown) =>
    t(error instanceof SessionPickerOpenError ? "terminal.reader.sendPickerOpen"
      : error instanceof AgentDialogOpenError ? "terminal.reader.sendDialogOpen"
      : error instanceof SubagentViewedError ? "terminal.reader.subagentViewed" : "terminal.reader.sendFailed");

  /** The chip row (`ReaderComposerChips`): Plan / Goal only lead the draft,
   * as the phone's do; Clear and Commit act at once and leave the draft alone. */
  // A Tabby chat takes no `/plan` or `/goal` and has no files to commit.
  const prefixCommands = assistantChat ? [] : draftPrefixes(cli);
  const togglePrefix = (command: string) => {
    editDraft(toggleDraftPrefix(draftRef.current, command, prefixCommands));
    composerRef.current?.focus();
  };
  const runChip = async (action: (current: TabEntry) => Promise<unknown>) => {
    const current = tabRef.current;
    if (!current || sending) return;
    // Clear and Commit type into the pane too: never into an open question.
    if (questionOpen) {
      setSendError(t("terminal.reader.answerQuestionFirst"));
      return;
    }
    setSending(true);
    setSendError("");
    try {
      await backToSession();
      await action(current);
    } catch (error) {
      setSendError(sendFailure(error));
    } finally {
      setSending(false);
    }
  };
  const clearChat = () => void runChip(startNewConversation);
  // Shown as sending by the Reader's `onSentPrompt` listener, like any prompt.
  const commit = (choice: CommitChoice) => void runChip((current) => sendSteeringPrompt(current, COMMIT_PROMPTS[choice]));
  /** Per-turn checkpoints (experimental): the chip takes one now. */
  const checkpointNow = useCheckpointNow(tabRef.current?.sessionId, visible);

  /** ↑ on the composer's first line recalls the previous prompt, ↓ on its
   * last line the next one and, past the newest, the draft set aside — the
   * CLI's own input box, so a sent prompt can be edited and sent again. */
  const walkHistory = (e: KeyboardEvent<HTMLTextAreaElement>, step: -1 | 1): boolean => {
    if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return false;
    const box = e.currentTarget;
    if (box.selectionStart !== box.selectionEnd) return false;
    const caret = box.selectionStart;
    if ((step < 0 ? draft.slice(0, caret) : draft.slice(caret)).includes("\n")) return false;
    const at = historyAt.current;
    if (step > 0 && at === null) return false;
    const next = (at ?? history.length) + step;
    if (next < 0) return history.length > 0;
    if (at === null) setAsideDraft.current = draft;
    const text = next >= history.length ? setAsideDraft.current : history[next];
    historyAt.current = next >= history.length ? null : next;
    undo.current.record(draft, text, false);
    setDraft(text);
    setSendError("");
    return true;
  };

  /** The queued prompts come back into the composer, after what it holds,
   * out of the CLI's queue — so they are never sent as they were — and their
   * bubbles go. */
  const pullQueued = () => {
    const family = queueFamily(cli);
    if (!family || pulling.current || queued.length === 0 || subagent || sending) return;
    pulling.current = true;
    const taken = [...queued];
    void pullQueuedPrompts({ rows: paneRows, key: paneKey }, taken.map((item) => item.text), undefined, family).then((result) => {
      if (!result.ok) {
        setSendError(t("terminal.reader.pullFailed"));
        return;
      }
      if (result.pulled > 0) onPulled(takenPrompts(taken, result).map((item) => item.id));
      const current = draftRef.current;
      const next = current ? `${current}\n${result.text}` : result.text;
      historyAt.current = null;
      editDraft(next);
      caretAt.current = next.length;
      if (!result.cleared) setSendError(t("terminal.reader.pullLeftover"));
      composerRef.current?.focus();
    }).finally(() => { pulling.current = false; });
  };
  pullRef.current = pullQueued;
  /** A sent prompt that never reached the agent (`sendSteeringPrompt`'s
   * `onLost`): back into the box ahead of what it holds, saying why. */
  lostRef.current = (text, reason) => {
    const current = draftRef.current;
    const next = current ? `${text}\n${current}` : text;
    historyAt.current = null;
    editDraft(next);
    caretAt.current = text.length;
    setSendError(t(reason === "dialog" ? "terminal.reader.sendLostDialog" : "terminal.reader.sendLost"));
  };
  takeBackRef.current = (text, cleared) => {
    const current = draftRef.current;
    const next = current ? `${text}\n${current}` : text;
    historyAt.current = null;
    editDraft(next);
    caretAt.current = text.length;
    setSendError(t(cleared ? "terminal.reader.takenBack" : "terminal.reader.pullLeftover"));
    composerRef.current?.focus();
  };
  /** ↑ in the empty box while the CLI says messages wait in its queue. */
  const pullKey = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return false;
    if (draft || historyAt.current !== null || queued.length === 0 || subagent || sending) return false;
    if (pulling.current) return true;
    const family = queueFamily(cli);
    if (!family || !queuedHintShown(paneRows(), family)) return false;
    pullQueued();
    return true;
  };

  /** The `/` menu's keys: ↑/↓ move through its rows, Tab — or Enter once
   * the arrows picked a row — fills the box with it, Esc closes it. Enter
   * with no row picked still sends what was typed. */
  const slashKey = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (e.nativeEvent.isComposing) return false;
    const action = slashMenuKey(e, slashMenu.length, slashAt);
    if (action === null) return false;
    if (action === "close") {
      setSlashClosed(true);
      setSlashAt(null);
    } else if ("move" in action) setSlashAt(action.move);
    else pickSlash(slashMenu[action.pick]);
    return true;
  };

  /** Undo (or redo) the composer's last change, the caret after it. */
  const swapDraft = (redo: boolean) => {
    const settled = dictation.settledDraft();
    const next = redo ? undo.current.redo(settled) : undo.current.undo(settled);
    if (next === null) return;
    caretAt.current = caretAfterSwap(draft, next);
    historyAt.current = null;
    setDraft(next);
    setSendError("");
    setSlashAt(null);
    setSlashClosed(false);
  };

  /** Steering's prompt-box keys on the Chat composer: Alt+M model, Alt+E
   * effort, Alt+P / Alt+G plan / goal, Alt+T commit menu, Alt+C clear (a
   * second press confirms) press that button of this pane, when it is there
   * and enabled. */
  const clearArmed = useRef(false);
  const factKey = (e: KeyboardEvent<HTMLTextAreaElement>, box: HTMLTextAreaElement): boolean => {
    if (e.nativeEvent.isComposing || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
    const fact = ({ KeyM: "model", KeyE: "effort", KeyP: "plan", KeyG: "goal", KeyT: "commit", KeyC: "clear" } as Record<string, string>)[e.code];
    if (!fact) return false;
    if (fact === "clear" && !clearArmed.current) {
      clearArmed.current = true;
      return true;
    }
    clearArmed.current = false;
    const button = box.closest(OPTION_BUTTONS_ROOT)?.querySelector<HTMLButtonElement>(`[data-reader-fact="${fact}"]`);
    if (button && !button.disabled) button.click();
    return true;
  };

  const onComposerKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Alt" && e.code !== "KeyC") clearArmed.current = false;
    const redo = actionMatches("editorRedo", shortcutOverrides, e);
    if (!e.nativeEvent.isComposing && (redo || actionMatches("editorUndo", shortcutOverrides, e))) {
      e.preventDefault();
      swapDraft(redo);
    } else if (!e.nativeEvent.isComposing && actionMatches("readerDictate", shortcutOverrides, e)) {
      e.preventDefault();
      voice.toggle();
    } else if (!e.nativeEvent.isComposing && actionMatches("readerStopSpeaking", shortcutOverrides, e)) {
      // The voice stops, never the agent's turn; a send window is cancelled.
      e.preventDefault();
      voice.cancelSend();
      voiceLoop.stopReading();
    } else if (steerOpenRef.current !== null && factKey(e, e.currentTarget)) {
      // Steering's Alt+M / Alt+E: the facts row's model and effort pickers.
      e.preventDefault();
    } else if (slashKey(e) || suggestionKey(e) || completionKey(e)) {
      e.preventDefault();
    } else if (questionOpen && !docked && !draft && (e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && focusQuestionOption(e.currentTarget)) {
      e.preventDefault();
    } else if (e.key === "ArrowUp" && pullKey(e)) {
      e.preventDefault();
    } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && walkHistory(e, e.key === "ArrowUp" ? -1 : 1)) {
      e.preventDefault();
    } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (steerOpenRef.current !== null) backToSteering();
      else onEscape();
    }
  };

  if (steering && steerOpen === null) return null;
  /** The one line under Diffs or Data: short, or why it is locked. */
  const restingPlaceholder = !resting ? null
    : t(questionOpen ? "terminal.reader.dockBlocked" : "terminal.reader.dockPlaceholder");
  const chips = <ReaderComposerChips
    prefixes={prefixCommands}
    active={draftPrefix(draft, prefixCommands)}
    disabled={sending || inputBlocked}
    onPrefix={togglePrefix}
    onClear={clearChat}
    onCommit={assistantChat ? undefined : commit}
    onCheckpoint={assistantChat ? undefined : checkpointNow.run}
    checkpointNote={checkpointNow.done ? "done" : checkpointNow.failed ? "failed" : undefined}
    checkpointError={checkpointNow.error}
    extra={voice.button ? voiceLoop.chips : null}
  />;
  return <>
    {/* Float over the composer's top edge: a question arriving or a send
        failing must not move the field the user is typing in. */}
    <FloatingBanners placement="bottom">
      {edit.editing && <EditingMessageBar key="edit" rewinding={edit.rewinding} onCancel={edit.cancel} />}
      {holding && !sendError && (
        <div key="waiting" className="terminal-reader-waiting" role="status">
          {t("terminal.reader.waitsForQuestion")} <UntestedTag id="terminal.reader.waitsForQuestion" />
        </div>
      )}
      {sendError && !(actionSlot && !visible) && (
        <div key="error" className="terminal-reader-error" role="alert">
          {sendError}
          {sendError === t("terminal.reader.takenBack") && <UntestedTag id="terminal.reader.takenBack" />}
          {(sendError === t("terminal.reader.sendLost") || sendError === t("terminal.reader.sendLostDialog") || sendError === t("terminal.reader.sendDialogOpen")) && <UntestedTag id="terminal.reader.sendLanding" />}
        </div>
      )}
    </FloatingBanners>
    <div className="terminal-reader-composer">
      {slashMenu.length > 0 && <ReaderSlashMenu suggestions={slashMenu} at={slashAt} onPick={pickSlash} onForget={forgetSlash} flags={resumeOffered ? RESUME_ROW_FLAGS : undefined} />}
      {chipSlot ? createPortal(chips, chipSlot) : chips}
      {voice.strip}
      <div className={voice.button ? "terminal-reader-input with-mic" : "terminal-reader-input"}>
        <textarea
          ref={composerRef}
          value={draft}
          disabled={inputBlocked && steerOpen === null}
          rows={resting ? 1 : 3}
          spellCheck={false}
          placeholder={restingPlaceholder ?? (subagent ? t("terminal.reader.subagentPlaceholder")
            : shownSuggestion ? t("terminal.reader.suggestionPlaceholder", { text: shownSuggestion })
            : t("terminal.reader.placeholder"))}
          aria-label={restingPlaceholder ?? (subagent ? t("terminal.reader.subagentPlaceholder")
            : shownSuggestion ? `${t(suggestionLocal ? "terminal.reader.localSuggestion" : "terminal.reader.suggestion")}: ${shownSuggestion}`
            : t("terminal.reader.placeholder"))}
          aria-description={completion.text ? t("terminal.reader.completion", { text: completion.text.trim() }) : undefined}
          onSelect={e => readCaret(e.currentTarget)}
          onPointerUp={e => dictation.capture(e.currentTarget)}
          onKeyUp={e => dictation.capture(e.currentTarget)}
          onChange={(e) => {
            // Typing takes over from the voice: the Tabby gate is off.
            voice.typed();
            editDraft(e.target.value, true);
          }}
          onKeyDown={onComposerKey}
          onPaste={onComposerPaste}
        />
        {completion.text && <PromptGhost box={composerRef} typed={draft} rest={completion.text} />}
        {/* One corner, one row of pills: who wrote the suggestion or the
            draft's completion (not at rest, where the short placeholder
            stands for it) with the dock's beside it. */}
        {shownSuggestion && !draft && !resting ? <span className="terminal-reader-suggestion-tag">
          <SuggestionSourceChip local={suggestionLocal} model={suggestionModel} />
          {!suggestionLocal && <UntestedTag id="terminal.reader.promptSuggestion" />}
          {suggestionLocal && <UntestedTag id="agents.localNextPrompt" />}
          {docked && <UntestedTag id="terminal.reader.dock" />}
        </span> : completion.text ? <span className="terminal-reader-suggestion-tag">
          <SuggestionSourceChip local={completion.local} model={completion.model} />
          <UntestedTag id="agents.promptAutocomplete" />
          {docked && <UntestedTag id="terminal.reader.dock" />}
        </span> : docked && <span className="terminal-reader-dock-tag"><UntestedTag id="terminal.reader.dock" /></span>}
        {voice.button}
        <button
          type="button"
          className="terminal-reader-send"
          disabled={!draft.trim() || sending || (inputBlocked && steerOpen === null)}
          onClick={() => void send()}
          aria-label={t("terminal.reader.send")}
          title={t("terminal.reader.send")}
        >
          {/* The phone composer's paper plane (`.send-icon`). */}
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m4 4 16 8-16 8 3-8-3-8Z" />
            <path d="M7 12h13" />
          </svg>
        </button>
      </div>
      {pastedImage && draft.includes(pastedImage) && <UntestedTag id="terminal.paste.image" />}
      {historyAt.current !== null && <UntestedTag id="terminal.reader.history" />}
      {undo.current.canUndo() && <UntestedTag id="terminal.reader.undo" />}
      {subagent && <UntestedTag id="terminal.reader.subagentInput" />}
      {assistantChat && <UntestedTag id="assistant.clear" />}
      {steerOpen !== null && <UntestedTag id="steering.promptComposer" />}
      {beside && <UntestedTag id="terminal.reader.sideChatComposer" />}
    </div>
    {sendError && actionSlot && !visible
      && createPortal(<span className="reader-toolbar-error" role="alert">{sendError}</span>, actionSlot)}
  </>;
}

/**
 * The agent pane's Reader (`lib/agents/agentReader`): the stored conversation
 * as the phone's Focus Reader draws it — prompts on the right, answers on the
 * left as formatted text, slash commands as rules, a day chip where the day
 * changes — with a composer that sends through the prompt box's path
 * (`sendSteeringPrompt`, queued by the CLI while the agent works). Portaled
 * over the terminal, which keeps running and taking the PTY's output
 * underneath; the pane's own mouse handling leaves it alone
 * (`SIGN_IN_CARD_CLASS`). Reads only while the pane is shown.
 *
 * A subagent the agent spawned opens into its own conversation, as on the
 * phone (`mobile-web` `subagents.ts`), from its card in the chat — where it
 * shows when it started, and a ✓ once it has reported back — or from the
 * "Subagents" list over the session, which names them all. A bar above the
 * chat goes back up (Esc in the composer too) and steps between the
 * subagents beside it; while the open one is still at work its own working
 * row names its model. A prompt written there goes to that subagent on a
 * Claude tab (`ReaderComposer`); anywhere else prompts go to the session, and
 * sending one goes back to it.
 *
 * An earlier chat of the tab's folder picked in the prompt strip's Resume menu
 * (`lib/agents/agentChats`) is shown in place of the session's, read-only: a
 * bar names it, steps to the chats beside it and goes back (Esc), and where
 * the composer stands a footer offers to resume it in the tab. Its subagents
 * open as the session's do; nothing live — the screen's dialogs, the working
 * row, sending prompts — is drawn under it, since none of that is its.
 */
/** Per pane, the expired-login answer its tab was last restarted on the saved
 * Claude token for (`continueOnToken`): the restart leaves that answer the
 * newest one, and a remounted Reader must not offer it again. */
const continuedOnToken = new Map<string, string>();

export function TerminalReaderView({ host, ptyId, scope, tabKey, cwd, localOnly = false, visible, focused, paneFocused = false, sideChatOffered = false, shown = true, changesOpen = false, filesOpen = false, probeChanges = false, onChangesKnown, onShowChat, onShowFiles, onShowChanges, onFilesKnown, onOpenUrl, navigationSlot, actionSlot }: {
  host: HTMLElement;
  /** The pane's PTY: its live screen is read, answers and Stop typed into it. */
  ptyId: string;
  scope: string;
  tabKey: string;
  cwd: string | undefined;
  /** The pane runs on this machine (`TerminalView`'s `localOnly`). */
  localOnly?: boolean;
  /** The pane is on screen and the chat is read: Chat, Diffs or Data shown,
   * or Terminal with the chat in the side panel (`shown` off then). */
  visible: boolean;
  focused: boolean;
  /** The pane has the keyboard, whatever the Reader shows (`focused` is off
   * under Diffs or Data): the last focused pane's chat takes the side panel. */
  paneFocused?: boolean;
  /** This Reader may draw its chat in the main window's side panel under
   * Diffs, Data or Terminal (`reader_side_chat`): a pane of the main window's own
   * layout, never a popout's or an attach-only view's (cockpit, root, Tabby). */
  sideChatOffered?: boolean;
  /** Keep the draft mounted while the terminal or the full-width Diffs tab is selected. */
  shown?: boolean;
  /** This pane's Diffs tab is selected (`TerminalView`'s own, never another
   * pane's): the chat stays mounted under it, hidden. */
  changesOpen?: boolean;
  /** Read whether the conversation on screen changed any file, for the
   * Diffs tab to grey out when it has nothing to show. */
  probeChanges?: boolean;
  onChangesKnown?: (has: boolean) => void;
  /** Select this pane's Chat tab — leaving Diffs, Files, or the terminal. */
  onShowChat?: () => void;
  /** This pane's Files tab is selected: the conversation's named files, one
   * in its viewer. The chat stays mounted under it, hidden. */
  filesOpen?: boolean;
  /** Select this pane's Files tab. Given only where the pane has one (its top
   * bar): a click on a file in the chat then shows it there instead of in a
   * viewer tab. */
  onShowFiles?: () => void;
  /** Select this pane's Diffs tab, given where the pane has one: a work
   * block's edited file opens there (`TerminalReaderChanges`' `pick`). */
  onShowChanges?: () => void;
  /** Whether the conversation on screen names any file, for the Files tab to
   * grey out when it has nothing to show. */
  onFilesKnown?: (has: boolean) => void;
  /** Open a web link clicked in the chat — after asking (`TerminalView`'s
   * link confirmation). Without it, web links are only drawn. */
  onOpenUrl?: (url: string) => void;
  navigationSlot?: HTMLElement | null;
  actionSlot?: HTMLElement | null;
}) {
  const t = useT();
  // A Tabby chat with its window-local prompt target: the composer, the
  // sending marks and the model/effort chips all go through it.
  const paneTab = usePaneTab(scope, tabKey);
  const tab = useMemo(() => withAssistantPromptTarget(scope, paneTab), [scope, paneTab]);
  /** Per-turn checkpoints (experimental): a prompt bubble's restore action. */
  const checkpoints = useReaderCheckpoints({ uid: tab?.sessionId, ptyId, visible });
  /** The message "Continue in a new chat from here" was clicked on. */
  const [continueFrom, setContinueFrom] = useState<CliHandoffFrom | null>(null);
  const onContinueFrom = useCallback((turn: TranscriptTurn) => setContinueFrom({ key: turn.key, text: turn.text }), []);
  const [transcript, setTranscript] = useState<SessionTranscript | null>(null);
  const [limit, setLimit] = useState(READER_STEP);
  // Every prompt sent to this tab — this composer's or steering's prompt box —
  // shows as sending at once, the agent idle or at work (the CLI queues it).
  // Kept outside the Reader, which is unmounted while the pane shows its
  // terminal: a prompt still queued shows again when the chat comes back.
  const sendTarget = tab?.scheduleTargetId;
  const pending = useSentPrompts(sendTarget);
  const [pendingTick, setPendingTick] = useState(0);
  /** A sent prompt was let go without the stored conversation recording it
   * (a store the Reader cannot read, a CLI that kept the turn elsewhere): the
   * turn is only in the terminal. The entry count at that moment — the
   * notice stays until the conversation gains a turn. */
  const [unrecordedAt, setUnrecordedAt] = useState<number | null>(null);
  /** The session's newest prompt when Codex's `/permissions` went into its
   * running turn, which keeps the approvals it began with. */
  const [permissionsSentIn, setPermissionsSentIn] = useState<string | null>(null);
  const [readTick, setReadTick] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const keepFromBottom = useRef<number | null>(null);
  const version = useRef<string | undefined>();
  /** The subagents walked into from the session, outermost first; empty
   * while the session itself is shown. */
  const [subagentPath, setSubagentPath] = useState<readonly SubagentStep[]>([]);
  /** The Subagents list: the dock's over Chat, the top bar's over Diffs or
   * Data (`toolbarMenus`). */
  const [subagentListOpen, setSubagentListOpen] = useState(false);
  const subagentListId = useId();
  /** The top bar's Workspaces list: the session's Claude `Workflow` runs. */
  const [workflowListOpen, setWorkflowListOpen] = useState(false);
  const workflowListId = useId();
  /** The top bar holds the Subagents and Workspaces menus only while Diffs or
   * Data covers the chat — and so its dock — since Diffs follows the picked
   * subagent; over Chat the dock stands for them. */
  const toolbarMenus = !!navigationSlot && (changesOpen || filesOpen);
  const toolbarMenuOpen = toolbarMenus && (subagentListOpen || workflowListOpen);
  useEffect(() => {
    if (!toolbarMenuOpen || !navigationSlot) return;
    const closeAll = () => {
      setSubagentListOpen(false);
      setWorkflowListOpen(false);
    };
    const away = (event: PointerEvent) => {
      const menu = navigationSlot.querySelector(".terminal-reader-subagent-index:has(> [aria-expanded=\"true\"])");
      if (!menu?.contains(event.target as Node)) closeAll();
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const toggle = navigationSlot.querySelector<HTMLButtonElement>(".terminal-reader-subagent-toggle[aria-expanded=\"true\"]");
      closeAll();
      toggle?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape, true);
    };
  }, [toolbarMenuOpen, navigationSlot]);
  const openStep = subagentPath[subagentPath.length - 1];
  /** The helper (`tabs_helper`) the open conversation is, while it lives:
   * found by its handle among this tab's own helpers, never by a name. */
  const openHelper = useTabHelpersStore((s) => openStep?.helper
    ? s.helpers.find((h) => h.state === "live" && h.token === openStep.token && h.scope === scope && !!paneTab?.id && h.parentTab === paneTab.id)
    : undefined);
  const stopHelper = openHelper ? () => {
    void writeAppInput(`${openHelper.scope}:${openHelper.id}`, ENCODER.encode(stopKey(agentFamily(openHelper.cli)))).catch(() => {});
  } : undefined;
  const subToken = openStep?.token;
  /** The last read of a subagent's conversation, and whose it is — a read
   * that belongs to another subagent is never drawn under this one's bar. */
  const [subRead, setSubRead] = useState<{ token: string; transcript: SessionTranscript } | null>(null);
  const [subLimit, setSubLimit] = useState(READER_STEP);
  /** Where to scroll once the conversation just gone back up to is drawn. */
  const restoreScroll = useRef<number | null>(null);
  /** The earlier chat shown instead of the session's, if one is. */
  const browsed = useReaderChatsStore((state) => state.byPty[ptyId]);
  const chatId = browsed?.chat.id;
  /** How many resumes took the tab onto another chat (`lib/agents/agentChats`). */
  const resumedSeq = useReaderChatsStore((state) => state.resumedByPty[ptyId] ?? 0);
  const regionRef = useRef<HTMLDivElement>(null);

  const [screenLive, setLive] = useState<ReaderLive>(NO_LIVE);
  /** When a read last saw the agent at work: a sent prompt waits from then. */
  const workingSeenAt = useRef(0);
  const [answered, setAnswered] = useState("");
  /** Why the last answer's keys did not reach the session: the AI switch (⏻)
   * refuses typing into an agent, or the write itself failed. */
  const [answerFailure, setAnswerFailure] = useState<"aiOff" | "write" | null>(null);
  /** What `answered` waits on: a row's answer, or a walk along the tab row. */
  const [answeredBy, setAnsweredBy] = useState<"row" | "step">("row");
  /** The dialog drawn in place of an answered one, while it is held
   * (`NEXT_DIALOG_HOLD_MS`). */
  const [heldSignature, setHeldSignature] = useState("");
  const [picking, setPicking] = useState(false);
  const readEntries = useMemo(() => (transcript?.available ? transcript.entries : []), [transcript]);
  /** An earlier message in the composer to be sent again (`rewind/edit`). */
  const messageEdit = useMessageEdit(ptyId, agentFamily(tab?.cmd ?? ""), readEntries);
  const { cancel: cancelMessageEdit } = messageEdit;
  useEffect(() => { if (openStep || browsed) cancelMessageEdit(); }, [openStep, browsed, cancelMessageEdit]);
  const [statusOpen, setStatusOpen] = useState<ReaderPanel | null>(null);
  /** The facts row's end, where the composer's chips go while it shows. */
  const [chipSlot, setChipSlot] = useState<HTMLDivElement | null>(null);
  const [statusRequest, setStatusRequest] = useState(0);
  const requestStatus = (panel: ReaderPanel) => { setStatusOpen(panel); setStatusRequest((request) => request + 1); };
  /** Under Diffs or Data the composer docks below the panel: one line at
   * rest, Chat's whole dock (facts row, chips) while it is in use. In use is
   * a press or focus inside the dock (`dockEngaged`, until one lands
   * elsewhere: WebKit focuses no button on a click, so `:focus` would close
   * it under a chip's press) or what the composer holds (`composerBusy`). */
  const panelShown = shown && (changesOpen || filesOpen);
  /** The chat in the side panel under Diffs, Data or Terminal
   * (`reader_side_chat`, the top bar's switch beside the views;
   * `stores/agents/readerSideChat`). On Terminal the Reader is hidden but
   * still read (`visible`), so the chat there stays current. The stream is
   * portaled into a detached host element of its own, which sits in its
   * anchor here or, while this Reader holds the panel, in the panel's slot:
   * moving the element moves the one chat, its state and scroll intact. */
  const sideChatOn = useSettingsStore((s) => s.settings?.reader_side_chat ?? false);
  const wantsSide = sideChatOffered && sideChatOn && visible && (panelShown || !shown);
  /** The session overview beside a wide Chat (`ReaderOverview`): hidden by its
   * own button (`reader_overview`), and never in Tabby's one chat. A hidden
   * Reader measures nothing and keeps the width it last had. */
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const region = regionRef.current;
    if (!region) return;
    const observer = new ResizeObserver(() => {
      if (region.offsetWidth > 0) setWide(region.offsetWidth >= READER_OVERVIEW_MIN_WIDTH);
    });
    observer.observe(region);
    return () => observer.disconnect();
  }, [host]);
  const overviewOn = useSettingsStore((s) => s.settings?.reader_overview ?? true);
  const overviewOffered = wide && shown && !panelShown && scope !== ASSISTANT_SCOPE;
  const overviewShown = overviewOffered && overviewOn;
  const setOverview = (on: boolean) => { void useSettingsStore.getState().updateSettings({ reader_overview: on }); };
  const sideLabel = tab?.label ?? "";
  const showChatRef = useRef(onShowChat);
  useLayoutEffect(() => { showChatRef.current = onShowChat; });
  const showChatStable = useCallback(() => showChatRef.current?.(), []);
  useEffect(() => {
    if (!wantsSide) return;
    const store = useReaderSideChatStore.getState();
    store.want({ ptyId, label: sideLabel, showChat: showChatStable });
    return () => useReaderSideChatStore.getState().drop(ptyId);
    // The label is kept current by the next effect, without a drop and re-want.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsSide, ptyId, showChatStable]);
  useEffect(() => {
    if (!wantsSide) return;
    const store = useReaderSideChatStore.getState();
    store.want({ ptyId, label: sideLabel, showChat: showChatStable });
    if (paneFocused) store.raise(ptyId);
  }, [wantsSide, ptyId, sideLabel, showChatStable, paneFocused]);
  const sideSlot = useReaderSideChatStore((s) => (wantsSide && sideChatHolder(s)?.ptyId === ptyId ? s.slot : null));
  const sideSent = sideSlot !== null;
  const [streamHost] = useState(() => {
    const el = document.createElement("div");
    el.className = "terminal-reader-stream-host";
    return el;
  });
  const [streamAnchor, setStreamAnchor] = useState<HTMLDivElement | null>(null);
  // In place before the stream's own layout effects run (refs attach in tree
  // order, the anchor before the portal after it).
  const attachAnchor = useCallback((el: HTMLDivElement | null) => {
    if (el && !streamHost.parentNode) el.appendChild(streamHost);
    setStreamAnchor(el);
  }, [streamHost]);
  useLayoutEffect(() => {
    const target = sideSlot ?? streamAnchor;
    if (!target || streamHost.parentNode === target) return;
    const list = listRef.current;
    // A list hidden under the panel reads 0; a moved one is redrawn from the top.
    const top = list && list.clientHeight > 0 ? list.scrollTop : null;
    target.appendChild(streamHost);
    if (list) list.scrollTop = stuck.current || top === null ? list.scrollHeight : top;
  }, [sideSlot, streamAnchor, streamHost]);
  useEffect(() => () => streamHost.remove(), [streamHost]);
  /** Under Diffs, Data or Terminal with the chat beside them, the composer
   * goes with it: the dock (and its status line) has a detached host element
   * of its own too, moved under the stream in the panel's slot and back to its
   * anchor here, so the draft, undo and voice are the one composer's. There it
   * is Chat's whole dock, never the resting line. On Terminal the Reader is
   * hidden, so the panel's is the only box on show; the keyboard stays the
   * xterm's until the user picks the box (`focused` is off there). */
  const dockSide = sideSent;
  const [dockHost] = useState(() => {
    const el = document.createElement("div");
    el.className = "terminal-reader-dock-host";
    return el;
  });
  const [dockAnchor, setDockAnchor] = useState<HTMLDivElement | null>(null);
  const attachDockAnchor = useCallback((el: HTMLDivElement | null) => {
    if (el && !dockHost.parentNode) el.appendChild(dockHost);
    setDockAnchor(el);
  }, [dockHost]);
  useLayoutEffect(() => {
    const target = dockSide ? sideSlot : dockAnchor;
    if (!target) return;
    // In the slot, under the stream: the stream may have moved in after it.
    if (dockHost.parentNode === target && (!dockSide || dockHost.previousSibling === streamHost)) return;
    target.appendChild(dockHost);
    const list = listRef.current;
    if (list && stuck.current) list.scrollTop = list.scrollHeight;
  }, [dockSide, sideSlot, dockAnchor, dockHost, streamHost]);
  useEffect(() => () => dockHost.remove(), [dockHost]);
  /** The composer docked under a panel, the one-line dock: not beside it. */
  const dockUnder = panelShown && !dockSide;
  const [composerBusy, setComposerBusy] = useState(false);
  const [dockEngaged, setDockEngaged] = useState(false);
  /** The press or focus that engaged the dock, which its own document
   * listener below must not take for one elsewhere. */
  const dockEvent = useRef<Event | null>(null);
  /** A press that started in the dock is still down: the field losing focus
   * to nowhere then is WebKit's press on a button, not the dock left. */
  const dockPressed = useRef(false);
  const engageDock = (event: SyntheticEvent) => {
    if (!dockUnder) return;
    dockEvent.current = event.nativeEvent;
    if (event.type === "pointerdown") {
      dockPressed.current = true;
      const release = () => {
        dockPressed.current = false;
        window.removeEventListener("pointerup", release, true);
        window.removeEventListener("pointercancel", release, true);
      };
      window.addEventListener("pointerup", release, true);
      window.addEventListener("pointercancel", release, true);
      // A press on a button of the resting line (the mic) must not open the
      // dock under it: opened, the button stands elsewhere, the release lands
      // on the box and the click is lost. Its click engages the dock instead.
      if (!dockOpen && event.target instanceof Element && event.target.closest("button")) return;
    }
    setDockEngaged(true);
  };
  /** Focus gone to nowhere (steering's Prompt key handed the field back, the
   * box locked or hidden) with no press in the dock: nothing holds it open.
   * Not the window losing focus: the field still has it, and gets it back. */
  const leaveDock = (event: ReactFocusEvent) => {
    if (!dockUnder || event.relatedTarget !== null || dockPressed.current) return;
    if (document.activeElement === event.target) return;
    setDockEngaged(false);
  };
  useEffect(() => {
    if (!dockUnder) setDockEngaged(false);
  }, [dockUnder]);
  // Bubble phase: React's own listener, nearer the target, records the dock's
  // event first; a menu portaled out of the dock still bubbles through it.
  useEffect(() => {
    if (!dockUnder || !dockEngaged) return;
    const away = (event: Event) => {
      if (event !== dockEvent.current) setDockEngaged(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("focusin", away);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("focusin", away);
    };
  }, [dockUnder, dockEngaged]);
  const closeStatus = () => setStatusOpen(null);
  /** Steering holds the keyboard (or its prompt box does): a composer on show
   * would take typing that goes to steering, so it stands aside — steering's
   * Prompt key shows it again with the keyboard (`registerReaderComposer`). */
  const steering = useKeyboardSteeringStore((state) => state.active || state.handedTo !== null);
  const steeringPrompt = useKeyboardSteeringStore((state) => state.active || state.handedTo === "prompt");
  const agentLabel = tab ? agentTabLabel(tab) : "";
  /** The tab's lamp says it asks (its hooks, else the screen). */
  const lampAsking = useActivityStore((state) => state.attentionByTab[ptyId] === "decision");
  /** The question Claude is blocked on, from the stored session: its words and
   * previews, laid over the screen's rows (or standing alone, read-only, while
   * the dialog is not drawn yet and the lamp says it asks) — `withWaitingEntry`.
   * The earlier chat browsed in place of the session has none. */
  const waitingAsk = useMemo(
    () => (transcript?.available && !browsed && agentFamily(agentLabel) === "claude" ? waitingQuestion(transcript.entries) : null),
    [transcript, browsed, agentLabel],
  );
  /** The entry a dialog was last on screen for: once answered, the lamp can
   * still say decision for a moment and the stored session still holds the
   * call as waiting, so a spent entry never stands alone again
   * (`entryStands`, the phone's rule too). */
  const dialogSeen = useRef<string | null>(null);
  const live = useMemo(() => {
    dialogSeen.current = dialogSeenFor(dialogSeen.current, waitingAsk, !!screenLive.question);
    return withWaitingEntry(screenLive, waitingAsk, lampAsking && (!waitingAsk || entryStands(dialogSeen.current, waitingAsk)));
  }, [screenLive, lampAsking, waitingAsk]);
  const use24h = useUse24h();
  const modelTag = useAgentTabModelTag(scope, tab);
  /** The working row's name for the agent, as the phone's says it: the model
   * the session prints, its first word (`Opus is working…`). */
  const workingModel = (live.status?.model ?? modelTag)?.trim().split(/\s+/)[0];
  // The model store otherwise reads at a turn's edges or when a roster polls, so
  // a Claude tab opened here showed a bare "Model" until its first answer. Read
  // on show, and again every few seconds while no source names one.
  const modelKnown = !!(live.status?.model ?? modelTag);
  useEffect(() => {
    if (!visible || !tab) return;
    const read = () => {
      const models = useAgentModelsStore.getState();
      void models.refresh(scope, tab);
      void models.refreshScreen(scope, tab);
    };
    read();
    if (modelKnown) return;
    const timer = setInterval(read, 3_000);
    return () => clearInterval(timer);
    // `tab` changes on every tab edit; its key and launch id are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, scope, tab?.key, tab?.sessionId, modelKnown]);
  const workingLine = workingModel ? t("terminal.reader.workingModel", { model: workingModel }) : t("terminal.reader.working");
  const typeIntoPane = useCallback((keys: string[], canWrite?: (key: string) => boolean) =>
    typePaneKeys(ptyId, keys, undefined, canWrite), [ptyId]);
  const signInItem = AGENT_ITEMS.find((item) => item.cmd === tab?.cmd);
  const loginCommand = signInItem ? signInCommand(agentFamily(signInItem.cmd)) : null;
  const canLogIn = scope !== ASSISTANT_SCOPE && !!signInItem && (!!loginCommand || (localOnly && !!cwd));
  const [loggingIn, setLoggingIn] = useState(false);
  const logIn = () => {
    if (loggingIn || !canLogIn || !signInItem) return;
    if (!loginCommand) {
      // The host's version answer picks the launch (Antigravity's `agy login`
      // from 1.5.28), the same one the phone starts.
      if (cwd) void loadSignInWays().then((ways) => useTabsStore.getState().addTabToScope(scope, {
        ...buildSignInTabSpec(signInItem, signInLaunch(signInItem.cmd, false, ways), cwd, t),
        location: "local",
      }));
      return;
    }
    setLoggingIn(true);
    void typeIntoPane(agentInputWrites(loginCommand))
      .catch(() => useProjectsStore.setState({ switchToast: t("terminal.reader.answerFailed") }))
      .finally(() => setLoggingIn(false));
  };

  /** Esc in the composer, once no status panel or subagent is open: the key
   * the terminal would get — it stops the turn, closes the CLI's own menus —
   * typed into the session, the chat staying shown (the prompt strip's switch
   * is the way back to the terminal). */
  /** The pane as `queuePull` drives it. */
  const paneDriver = useCallback((): QueuePullDriver => ({
    rows: () => {
      const term = terminalFor(ptyId);
      return term ? bufferRows(term.buffer.active, term.rows) : [];
    },
    key: (key) => typeIntoPane([key]).then(() => true, () => false),
    bracketed: () => bracketsAgentMessage("codex", !!terminalFor(ptyId)?.modes?.bracketedPasteMode),
  }), [ptyId, typeIntoPane]);
  const tabFamily = queueFamily(agentFamily(tab?.cmd ?? ""));
  /** The key that stops this CLI's turn: Ctrl+C for Copilot, Esc elsewhere. */
  const stopWith = stopKey(agentFamily(tab?.cmd ?? ""));
  const workingRef = useRef(false);
  workingRef.current = !!live.working;
  const sendTargetRef = useRef(sendTarget);
  sendTargetRef.current = sendTarget;
  /** The prompts a stop may hand back, oldest first: the newest recorded
   * ones (Claude records a prompt before it answers), then those still
   * sending, which carry their `sentPrompts` id. Set once the entries are. */
  const stoppableRef = useRef<() => { text: string; id?: number }[]>(() => []);
  /** What a stop put back into the composer, see `takeBackStopped`. */
  const takeBackRef = useRef<((text: string, cleared: boolean) => void) | null>(null);
  /** A recorded prompt Claude handed back on a stop: its bubble goes while
   * it is still the newest prompt — the next one Claude records hangs from
   * where it hung, and the transcript read drops it then (`claude_rewound`). */
  const [takenBack, setTakenBack] = useState<string | null>(null);
  /** The stop key (`stopWith`), the working row's Stop. With a queue on screen it is Send now where
   * a lone Esc would not send it: Codex would drop it into a box the chat
   * does not show, OpenCode asks for a second press — as it does to stop a
   * turn at all (`finishStop`). */
  const pressEscape = useCallback((): Promise<void> => {
    const driver = paneDriver();
    if (stopWouldRewind(agentFamily(tab?.cmd ?? ""), driver.rows())) return Promise.resolve();
    if (tabFamily && tabFamily !== "claude" && queuedHintShown(driver.rows(), tabFamily)) {
      return sendQueuedNow(driver, tabFamily).then(() => {}, () => {});
    }
    // Claude, and OpenCode 2.4.2's full TUI, hand a prompt back, unsent, when
    // the stop lands before the turn answered: it comes back into the
    // composer, not left in a box the next send empties.
    const family = takesBackStopped(tabFamily) ? tabFamily : null;
    const sent = family && workingRef.current ? stoppableRef.current() : [];
    const before = family && sent.length > 0 ? stopBoxWords(driver.rows(), family) : "";
    return typeIntoPane([stopWith]).then(async () => {
      await finishStop(driver, tabFamily);
      if (!family || sent.length === 0) return;
      const back = await takeBackStopped(driver, sent.map((item) => item.text), before, undefined, family);
      if (!back) return;
      const item = sent[back.index];
      if (item.id !== undefined && sendTargetRef.current) forgetSentPrompts(sendTargetRef.current, [item.id]);
      else setTakenBack(item.text);
      takeBackRef.current?.(item.text, back.cleared);
    }).catch(() => {});
  }, [paneDriver, tab?.cmd, tabFamily, stopWith, typeIntoPane]);
  /** The reasoning effort last seen: Claude Code prints it only on its busy
   * row, so the facts row also takes the one its transcript records (every
   * answer, and a `/effort`'s confirmation) and the one just picked there —
   * whichever changed last. */
  const [seenEffort, setSeenEffort] = useState<string | undefined>();
  const workingEffort = live.working?.effort;
  useEffect(() => { if (workingEffort) setSeenEffort(workingEffort); }, [workingEffort]);
  const recordedEffort = transcript?.available ? transcript.effort : undefined;
  useEffect(() => { if (recordedEffort) setSeenEffort(recordedEffort); }, [recordedEffort]);

  // The live screen: read on the pane's output (settled). The slow clock runs
  // only while the pane has no terminal yet (it builds its xterm on first
  // show); once one exists its own write event drives every read — the busy
  // row's timer is repainted — and the registry says when the terminal is
  // built, swapped under the Reader (a respawn) or retired.
  useEffect(() => {
    if (!visible) return;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let subscribed: { term: NonNullable<ReturnType<typeof terminalFor>>; dispose: () => void } | undefined;
    let clock: ReturnType<typeof setInterval> | undefined;
    const read = () => {
      settle = undefined;
      const term = terminalFor(ptyId);
      if (!term) {
        subscribed?.dispose();
        subscribed = undefined;
        clock ??= setInterval(read, LIVE_POLL_MS);
        return;
      }
      if (clock) {
        clearInterval(clock);
        clock = undefined;
      }
      if (subscribed?.term !== term) {
        subscribed?.dispose();
        const writes = term.onWriteParsed(() => { settle ??= setTimeout(read, LIVE_SETTLE_MS); });
        subscribed = { term, dispose: () => writes.dispose() };
      }
      const next = readReaderLive(term.buffer.active, agentLabel, term.cols, { steering: steeringPrompt });
      if (next.working) workingSeenAt.current = Date.now();
      setLive((previous) => (sameReaderLive(previous, next) ? previous : next));
    };
    read();
    const unwatch = watchTerminal(ptyId, read);
    return () => {
      unwatch();
      if (clock) clearInterval(clock);
      if (settle) clearTimeout(settle);
      subscribed?.dispose();
    };
  }, [visible, ptyId, agentLabel, steeringPrompt]);

  // An answered dialog is clickable again once it is redrawn as something
  // else, or — the keys did not land — after a short wait.
  useEffect(() => {
    if (!answered) return;
    if (live.signature !== answered) {
      setAnswered("");
      if (live.question) setHeldSignature(live.signature);
      return;
    }
    const stuckTimer = setTimeout(() => setAnswered(""), ANSWER_WAIT_MS);
    return () => clearTimeout(stuckTimer);
  }, [answered, live.signature]);
  useEffect(() => {
    if (!heldSignature) return;
    const holdTimer = setTimeout(() => setHeldSignature(""), NEXT_DIALOG_HOLD_MS);
    return () => clearTimeout(holdTimer);
  }, [heldSignature]);
  /** The dialog on screen takes no answer: one is on its way, or it has just
   * replaced the one answered. */
  const held = (!!answered && answered === live.signature) || (!!heldSignature && heldSignature === live.signature);
  const canAnswerAsync = visible && shown && !changesOpen && !filesOpen && !browsed && !openStep
    && !picking && agentFamily(agentLabel) === "codex";
  const sayAnswer = useCallback(async (text: string) => {
    if (!tab) throw new Error("no agent tab");
    await sendSteeringPrompt(tab, text);
  }, [tab]);
  const asyncAsk = useReaderAsyncAsk(ptyId, tab?.sessionId, canAnswerAsync, sayAnswer);

  const answerFailed = (error: unknown) => {
    setAnswered("");
    setAnswerFailure(isAiOffRefusal(error) ? "aiOff" : "write");
  };
  useEffect(() => setAnswerFailure(null), [live.signature]);

  const answer = (index: number) => {
    const question = live.question;
    const option = question?.options.find((entry) => entry.index === index);
    if (!question || question.readOnly || !option || answered || held) return;
    const keys = answerKeys(question, option);
    if (keys.length === 0) return;
    setAnswered(live.signature);
    setAnswerFailure(null);
    setAnsweredBy("row");
    stuck.current = true;
    void typePaneKeys(ptyId, keys, () => dialogOnScreen(ptyId, agentLabel)).catch(answerFailed);
  };
  /** Answers the free-text row with the words typed under it. */
  const answerText = (index: number, text: string) => {
    const question = live.question;
    const option = question?.options.find((entry) => entry.index === index);
    if (!question || question.readOnly || !option || answered || held) return;
    const keys = answerTextKeys(question, option, text);
    if (keys.length === 0) return;
    setAnswered(live.signature);
    setAnswerFailure(null);
    setAnsweredBy("row");
    stuck.current = true;
    void typePaneKeys(ptyId, keys, () => dialogOnScreen(ptyId, agentLabel)).catch(answerFailed);
  };
  const step = (from: number, to: number) => {
    const keys = tabStepKeys(live, from, to);
    if (!live.question || live.question.readOnly || keys.length === 0 || answered || held) return;
    setAnswered(live.signature);
    setAnswerFailure(null);
    setAnsweredBy("step");
    void typePaneKeys(ptyId, keys).catch(answerFailed);
  };
  const stop = pressEscape;
  const shownLive = picking || messageEdit.rewinding ? NO_LIVE : live;
  /** A dialog waits on an answer (or one is being sent): no prompt goes. */
  const questionOpen = !!shownLive.question || !!asyncAsk.sending;
  /** That, or the CLI is still starting: the box is locked. */
  const inputBlocked = questionOpen || (!!terminalFor(ptyId) && !shownLive.status && !shownLive.working);
  /** The docked composer opens to Chat's whole dock (`dock-open`). Never
   * while a question locks it: it rests, a draft kept. */
  const dockOpen = dockUnder && !browsed && !inputBlocked && (dockEngaged || composerBusy || statusOpen !== null || picking);
  /** The call a permission dialog on screen waits on, named in full from the
   * stored session — only while the lamp says the agent asks: a running,
   * approved `Bash` call has no result either. */
  const permission = lampAsking && agentFamily(agentLabel) === "claude" && isPermissionDialog(shownLive.question, shownLive.tabs.length) ? permissionSubject(transcript, [...shownLive.ask, ...shownLive.context, ...shownLive.question!.options.map((option) => option.label)]) : null;
  /** The terminal has shown something the chat cannot draw for `STRAY_MS`:
   * the chat says so and offers the way to it. Not while a picker the facts
   * row opened or an answer is on screen — the Reader put those there. */
  const strayNow = live.stray && !picking && !messageEdit.rewinding && !answered;
  const [strayShown, setStrayShown] = useState(false);
  useEffect(() => {
    if (!strayNow || !visible) {
      setStrayShown(false);
      return;
    }
    const timer = setTimeout(() => setStrayShown(true), STRAY_MS);
    return () => clearTimeout(timer);
  }, [strayNow, visible]);
  const openTerminal = () => { if (tab) useAgentReaderStore.getState().set(readerAgent(tab), false); };

  const tabRef = useRef(tab);
  tabRef.current = tab;
  const sessionId = tab?.sessionId;

  // Path links: the paths a read brings are looked up before it is drawn
  // (`learnPaths`), each once (`PathLinksContext`).
  const projectId = projectIdOfScope(scope);
  // The folder the agent runs in: the spawn's resolved cwd (a local tab of a
  // remote project runs in its local mirror), not the stored `tab.cwd`, which
  // for such a project names its state folder.
  const tabDir = cwd || tab?.cwd || "";
  // What the facts row shows: a tab that runs on a host is in that host's
  // project folder, which `tabDir` (the state folder the backend resolves to
  // it) is not.
  const hostDir = useProjectsStore((s) =>
    !tab || localOnly ? null : hostTabCwd(tab, s.projects.find((p) => p.id === projectId)));
  // The host such a tab runs on, whose copy of the conversation is read.
  const remoteHost = useProjectsStore((s) =>
    !tab || localOnly ? null : hostTabId(tab, s.projects.find((p) => p.id === projectId)));
  /** The composer holds no draft (`ReaderComposer`'s `onDraftEmpty`). */
  const [composerEmpty, setComposerEmpty] = useState(true);
  /** The local model's suggestion for the turn the session ended on, where
   * the CLI draws none of its own (`lib/agents/nextPrompt`): asked only for
   * the session itself, shown in the composer, with no dialog up. */
  const sessionTurn = transcript?.available && !browsed && !openStep && !live.working && !live.question
    ? endedTurnKey(transcript.entries)
    : null;
  const localSuggestion = useLocalNextPrompt({
    scope,
    tab,
    cwd,
    remoteHost,
    visible: visible && shown && !changesOpen && !filesOpen && !browsed && !openStep,
    working: !!live.working,
    turnKey: sessionTurn,
    progress: transcript?.version,
    screenSuggestion: live.suggestion,
    composerEmpty,
  });
  const shownSuggestion = picking ? "" : live.suggestion || localSuggestion.text;
  const pathContext = usePathLinkContext(projectId, tabDir, localOnly);
  const pathContextRef = useRef(pathContext);
  pathContextRef.current = pathContext;
  const [pathLinks, setPathLinks] = useState<ReadonlyMap<string, FileEntry | null>>(() => new Map());
  const pathLinksRef = useRef(pathLinks);
  const [pathHover, setPathHover] = useState<PathLinkHover | null>(null);
  const [artifact, setArtifact] = useState<{ target: string; request: Record<string, unknown> } | null>(null);
  /** The file the Files tab shows: the last one clicked in the chat or picked there. */
  const [filePicked, setFilePicked] = useState<FileEntry | null>(null);
  /** Show a file in the Files tab, at the line a link named. */
  const showInFiles = (entry: FileEntry, at: { line?: number; column?: number } = {}) => {
    setFilePicked(entry);
    onShowFiles?.();
    if (at.line) useEditorJumpStore.getState().requestJump(entry.path, at.line, at.column ?? 0);
  };
  const filesTabRef = useRef(!!onShowFiles);
  filesTabRef.current = !!onShowFiles;
  const shellBaseRef = useRef("");
  shellBaseRef.current = tabDir || pathContext.projectDir;
  // The files the shell commands wrote or printed are learnt too, by full
  // path: the Files list counts them though no message names them.
  const learnPaths = useCallback(async (entries: readonly { text: string }[], shells: readonly RunningShell[] = NO_SHELLS) => {
    const known = pathLinksRef.current;
    const ask = new Set(unknownPaths(entries.map((entry) => entry.text), known));
    for (const path of shellFileUses(shells, shellBaseRef.current).keys()) if (!known.has(path)) ask.add(path);
    for (const path of sentPaths(shells, shellBaseRef.current)) if (!known.has(path)) ask.add(path);
    if (!ask.size) return;
    const ctx = pathContextRef.current;
    const found = ctx.bases.length ? await resolvePathCandidates(ctx.bases, [...ask]) : new Map<string, FileEntry>();
    const next = new Map(pathLinksRef.current);
    for (const path of ask) {
      const entry = found.get(path);
      // A file no in-app viewer shows (a .blend, a .step) is still a link
      // while the Files tab is offered: a click shows it there, where it can be
      // opened outside the app on the user's word — `tabtivity-send` points the
      // desktop at any project file. Without that tab it stays plain text.
      const shown = entry && (isLinkable(entry, ctx.projectDir, ctx.disabled) || (filesTabRef.current && !entry.is_dir));
      next.set(path, shown ? entry : null);
    }
    pathLinksRef.current = next;
    setPathLinks(next);
  }, []);
  const pathLinkAt = (target: EventTarget | null) =>
    target instanceof Element ? target.closest<HTMLElement>(`[${PATH_LINK_ATTR}]`) : null;
  // Ctrl (⌘) + click or Enter opens the file in a new subwindow.
  const openPathAt = (el: HTMLElement, newSubwindow: boolean) => {
    const entry = pathLinksRef.current.get(el.getAttribute(PATH_LINK_ATTR) ?? "");
    if (!entry) return;
    const ctx = pathContextRef.current;
    setPathHover(null);
    const at = { line: Number(el.dataset.line) || undefined, column: Number(el.dataset.column) || undefined };
    // Ctrl+click shows it in the side panel's file tree where that panel can.
    // Otherwise a file opens in the Files tab; a folder, or Ctrl+click, still
    // as a tab — except a file no in-app viewer shows, which has no tab to open.
    if (newSubwindow && revealInSidePanel(entry, { scope, projectId, projectDir: ctx.projectDir })) return;
    if (onShowFiles && !entry.is_dir && (!newSubwindow || !internalViewerFor(entry, ctx.disabled))) {
      showInFiles(entry, at);
      return;
    }
    openPathLink(entry, at, { scope, projectId, projectDir: ctx.projectDir, cwd: tabDir, disabled: ctx.disabled, t, newSubwindow, fromTab: tabKey });
  };
  // A web link (`dressWebLink`) never opens straight away: `onOpenUrl` asks
  // first, naming the address, as a link the terminal printed does.
  const openWebAt = (target: EventTarget | null): boolean => {
    const app = onOpenUrl && target instanceof Element ? target.closest<HTMLElement>(".md-link[data-app-link]") : null;
    const appUrl = app?.getAttribute("data-app-link");
    if (appUrl && parseAppLink(appUrl)) {
      setPathHover(null);
      onOpenUrl?.(appUrl);
      return true;
    }
    const el = onOpenUrl && target instanceof Element ? target.closest<HTMLElement>(".web-link[data-href]") : null;
    const url = el ? chatLinkUrl(el.getAttribute("data-href")) : null;
    if (!url) return false;
    setPathHover(null);
    onOpenUrl?.(url);
    return true;
  };
  // A link to a plan the Antigravity chat wrote (`data-artifact`) opens its
  // text in a read-only dialog; the backend reads only this tab's own chat's
  // folder (`ReaderArtifactDialog`).
  const openArtifactAt = (target: EventTarget | null): boolean => {
    const name = target instanceof Element ? target.closest(`[${ARTIFACT_ATTR}]`)?.getAttribute(ARTIFACT_ATTR) : null;
    const current = tabRef.current;
    if (!name || !current) return false;
    setPathHover(null);
    setArtifact({ target: name, request: readerRequest(scope, current, cwd, undefined, 0) ?? {} });
    return true;
  };
  // Inside a popout, a dragged file link's drop goes through its controller.
  const fileDrop = useContext(FileDropContext);
  // When a file link's drag last ended: the click its release fires is swallowed.
  const dragClickGuard = useRef(0);
  // A file link drags like a Data row (`startFilePointerDrag`): onto a tab
  // bar or pane as a tab, out of the window as a copy into another app.
  const onPathPointerDown = (event: ReactPointerEvent) => {
    const el = pathLinkAt(event.target);
    const entry = el ? pathLinksRef.current.get(el.getAttribute(PATH_LINK_ATTR) ?? "") : null;
    if (!entry) return;
    const ctx = pathContextRef.current;
    startFilePointerDrag(event, entry, {
      projectId, projectDir: ctx.projectDir || tabDir, disabled: ctx.disabled, host: !!remoteHost, fileDrop, dragClickGuard,
    });
  };
  const webLinkAt = (target: EventTarget | null) =>
    target instanceof Element ? target.closest<HTMLElement>(".web-link[data-href]") : null;
  // A web link drags its address out (HTML5: a browser, a mail, a text box);
  // `draggable` is set on the first hover, the chat's markup has none.
  const onPathDragStart = (event: ReactDragEvent) => {
    const url = chatLinkUrl(webLinkAt(event.target)?.getAttribute("data-href"));
    if (!url) return;
    setPathHover(null);
    setLinkDragData(event.dataTransfer, url);
  };
  const onPathClick = (event: ReactMouseEvent) => {
    if (Date.now() - dragClickGuard.current < 400) {
      event.preventDefault();
      return;
    }
    if (openWebAt(event.target) || openArtifactAt(event.target)) {
      event.preventDefault();
      return;
    }
    const el = pathLinkAt(event.target);
    if (!el) return;
    event.preventDefault();
    openPathAt(el, event.ctrlKey || event.metaKey);
  };
  const onPathKey = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (openWebAt(event.target) || openArtifactAt(event.target))) {
      event.preventDefault();
      return;
    }
    const el = event.key === "Enter" ? pathLinkAt(event.target) : null;
    if (!el) return;
    event.preventDefault();
    openPathAt(el, event.ctrlKey || event.metaKey);
  };
  const onPathOver = (event: ReactMouseEvent) => {
    const web = webLinkAt(event.target);
    if (web && !web.draggable && chatLinkUrl(web.getAttribute("data-href"))) web.draggable = true;
    const el = pathLinkAt(event.target);
    const entry = el ? pathLinksRef.current.get(el.getAttribute(PATH_LINK_ATTR) ?? "") : null;
    if (!el || !entry) return;
    const rect = el.getBoundingClientRect();
    setPathHover({
      left: rect.left,
      top: rect.top,
      name: relativePathWithin(pathContextRef.current.projectDir || tabDir, entry.path) || entry.path,
      line: Number(el.dataset.line) || undefined,
      isDir: entry.is_dir,
      viewless: !entry.is_dir && !internalViewerFor(entry, pathContextRef.current.disabled),
      sidePanel: sidePanelRevealOf(entry, { scope, projectId, projectDir: pathContextRef.current.projectDir }) !== null,
      picture: hintPictureOf(entry, pathContextRef.current.projectDir ? projectId ?? null : null),
    });
  };
  const onPathOut = (event: ReactMouseEvent) => {
    const el = pathLinkAt(event.target);
    if (el && pathLinkAt(event.relatedTarget) !== el) setPathHover(null);
  };
  // A new session (a restart, a `/clear` the hook followed) is a new chat,
  // with subagents of its own — and so is an earlier chat opened, or left,
  // or resumed in the tab (`resumedByPty`).
  useEffect(() => {
    version.current = undefined;
    setTranscript(null);
    setSubagentPath([]);
    setSubagentListOpen(false);
    setLimit(READER_STEP);
    stuck.current = true;
  }, [sessionId, chatId, resumedSeq]);
  // A resume moves the record the read follows only once the CLI took it
  // (Claude's hook after its typed `/resume`, a relaunch's spawn): read again
  // a few times, as the watch is still on the old chat's file.
  const seenResume = useRef(resumedSeq);
  useEffect(() => {
    // Not for a resume made before this Reader mounted: its first read is fresh.
    if (resumedSeq === seenResume.current) return;
    seenResume.current = resumedSeq;
    const timers = RESUME_REREAD_MS.map((ms) => setTimeout(() => setReadTick((tick) => tick + 1), ms));
    return () => timers.forEach(clearTimeout);
  }, [resumedSeq]);
  // An earlier chat takes the keyboard for its bar (Esc goes back): the
  // composer is not there to hold it. Not over Diffs or Data: they hold it.
  useEffect(() => {
    if (chatId && visible && !changesOpen && !filesOpen) regionRef.current?.focus({ preventScroll: true });
  }, [chatId, visible, changesOpen, filesOpen]);

  // Read at once, then whenever the backend's watch on the transcript says it
  // changed (`watchedReads`), with a slow backstop — or every 2 s while the
  // read cannot be watched (nothing on disk yet).
  /** A read has come back since the pane was last shown: what a spoken
   * jump's landing reads must not be the transcript it held while hidden. */
  const [readSinceShown, setReadSinceShown] = useState(false);
  useEffect(() => {
    setReadSinceShown(false);
    if (!visible) return;
    let cancelled = false;
    const stop = watchedReads(async (watch) => {
      const current = tabRef.current;
      if (!current) return false;
      const args = readerRequest(scope, current, cwd, version.current, limit, undefined, chatId, remoteHost);
      if (!args) {
        setTranscript({ available: false, reason: "no_session", entries: [], truncated: false });
        setReadSinceShown(true);
        return false;
      }
      // Every CLI's tool calls and written-out reasoning are shown in the
      // chat (`thinking`), here and on the phone, as one work block per turn.
      const next = await invoke<SessionTranscript>("agent_tab_transcript", { ...args, watch, thinking: true })
        .catch((): SessionTranscript => ({ available: false, reason: "read_failed", entries: [], truncated: false }));
      // The first read is drawn at once, its paths turning into links when
      // their lookup answers: that round trip held the whole chat back. Later
      // reads wait for theirs, so an answer already drawn does not restyle.
      await firstReadOrLearnt(version.current, learnPaths(next.entries, next.shellsRun));
      if (cancelled) return next.watched === true;
      if (!next.unchanged) version.current = next.version;
      setTranscript((previous) => mergeTranscript(previous, next));
      setReadSinceShown(true);
      return next.watched === true;
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [visible, scope, cwd, limit, sessionId, chatId, resumedSeq, readTick, learnPaths, remoteHost]);

  // The open subagent's conversation, read as the session is: at once, then
  // on each change while shown — a subagent still at work keeps writing.
  useEffect(() => {
    if (!visible || !subToken) return;
    let cancelled = false;
    let subVersion: string | undefined;
    const stop = watchedReads(async (watch) => {
      const current = tabRef.current;
      if (!current) return false;
      const args = readerRequest(scope, current, cwd, subVersion, subLimit, subToken, chatId, remoteHost);
      if (!args) return false;
      const next = await invoke<SessionTranscript>("agent_tab_transcript", { ...args, watch, thinking: true })
        .catch((): SessionTranscript => ({ available: false, reason: "read_failed", entries: [], truncated: false }));
      await firstReadOrLearnt(subVersion, learnPaths(next.entries, next.shellsRun));
      if (cancelled) return next.watched === true;
      if (!next.unchanged) subVersion = next.version;
      setSubRead((previous) => ({
        token: subToken,
        transcript: mergeTranscript(previous?.token === subToken ? previous.transcript : null, next),
      }));
      return next.watched === true;
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [visible, scope, cwd, subToken, subLimit, sessionId, chatId, learnPaths, remoteHost]);

  // Whether the Diffs tab has anything to show: one change read, watched like
  // the chat's. While the tab is open it reads for itself.
  const onChangesKnownRef = useRef(onChangesKnown);
  onChangesKnownRef.current = onChangesKnown;
  useEffect(() => {
    if (!probeChanges || changesOpen) return;
    let cancelled = false;
    let probeVersion: string | undefined;
    const stop = watchedReads(async (watch) => {
      const current = tabRef.current;
      if (!current) return false;
      const args = readerRequest(scope, current, cwd, probeVersion, 0, subToken, chatId);
      if (!args) {
        onChangesKnownRef.current?.(false);
        return false;
      }
      const next = await invoke<{ available: boolean; changes: unknown[]; version?: string; unchanged?: boolean; watched?: boolean }>(
        "agent_tab_changes", { ...args, limit: 1, watch },
      ).catch(() => null);
      if (cancelled) return next?.watched === true;
      if (next && !next.unchanged) {
        probeVersion = next.version;
        onChangesKnownRef.current?.(next.available && next.changes.length > 0);
      } else if (!next) onChangesKnownRef.current?.(false);
      return next?.watched === true;
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [probeChanges, changesOpen, scope, cwd, subToken, chatId, sessionId]);

  const { entries: storedEntries } = messageEdit;
  // A clear (`agentClearUndo`) empties the chat at once, before its card
  // offers it back: what is read now is the cleared conversation, every record
  // of it — no prompt has gone into the new one while the card stands. Codex
  // reads that session until its first prompt, so the mark outlives the card.
  const clearOffered = useAgentClearUndoStore((state) => !!state.cleared[ptyId]);
  const clearedAt = useAgentClearUndoStore((state) => state.marks[ptyId]);
  useEffect(() => {
    if (clearOffered && clearedAt === undefined && transcript && !chatId) {
      useAgentClearUndoStore.getState().setMark(ptyId, clearMark(storedEntries));
    }
  }, [clearOffered, clearedAt, transcript, storedEntries, ptyId, chatId]);
  /** The new chat's records while the cleared one is still what is read. */
  const sinceClear = useMemo(
    () => (chatId ? null : afterClear(storedEntries, clearedAt ?? null)),
    [storedEntries, clearedAt, chatId],
  );
  const entries = useMemo(() => withoutTakenBack(sinceClear ?? storedEntries, takenBack), [sinceClear, storedEntries, takenBack]);
  useEffect(() => {
    if (takenBack !== null && entries === (sinceClear ?? storedEntries)) setTakenBack(null);
  }, [takenBack, entries, sinceClear, storedEntries]);
  /** Codex's own "less than N% of your limit left" heads-up, off the limits
   * its rollout records. Not Claude's, which gives its own warning. */
  const lowLimits = isCodexCommand(tab?.cmd) && transcript?.available && !sinceClear && !chatId ? limitWarnings(transcript.usage, new Date()) : [];
  /** The open subagent's conversation, once read. */
  const subTranscript = subRead && subRead.token === subToken ? subRead.transcript : null;
  /** The conversation on screen — the session's, or the open subagent's —
   * which is where a card clicked in it was opened from. */
  const shownTranscript = openStep ? subTranscript : transcript;
  const levelEntries = useMemo(
    () => (openStep ? (subTranscript?.available ? subTranscript.entries : []) : entries),
    [openStep, subTranscript, entries],
  );
  /** Earlier turns to read in: none of the cleared conversation's. */
  const levelTruncated = !!shownTranscript?.available && shownTranscript.truncated && !(sinceClear && !openStep);
  /** The prompt the oldest turn on screen answers, left behind "Show earlier
   * turns", and its time as its bubble would show it. */
  const cutPrompt = levelTruncated ? shownTranscript?.cutPrompt : undefined;
  const cutPromptMoment = chatMoment(cutPrompt?.at);
  const cutPromptTime = cutPromptMoment ? chatTime(cutPromptMoment, use24h) : undefined;
  const levelEntriesRef = useRef(levelEntries);
  levelEntriesRef.current = levelEntries;
  // The chat follows the terminal: a subagent viewed in Claude's own agent
  // list (Terminal mode) is the one the chat opens when it is shown, so what
  // is read and typed here is that subagent's, as it is there. Read once per
  // show, off the screen; opened once the session's records hold it.
  const [following, setFollowing] = useState<{ task: string; role: string } | null>(null);
  const claudeTab = isClaudeCommand(tab?.cmd);
  useEffect(() => {
    if (!visible || !claudeTab) {
      setFollowing(null);
      return;
    }
    const term = terminalFor(ptyId);
    setFollowing(term ? viewedSubagent(bufferRows(term.buffer.active)) : null);
  }, [visible, claudeTab, ptyId]);
  useEffect(() => {
    if (!following || !transcript?.available || browsed) return;
    setFollowing(null);
    // A Workflow run is no subagent the agent list views; a description
    // shared by two leaves the chat where it was.
    const found = entries.filter((entry) => entry.kind === "agent" && entry.subagent && !entry.workflow && !entry.helper
      && isViewedSubagent(following, { task: entry.text, role: entry.role }));
    const token = found.length === 1 ? found[0].subagent : undefined;
    if (!token) return;
    const entry = found[0];
    setSubagentPath((path) => (path.length === 1 && path[0].token === token ? path
      : openSubagent([], { token, task: entry.text, role: entry.role }, entries, -1)));
    setSubagentListOpen(false);
    setSubLimit(READER_STEP);
    keepFromBottom.current = null;
    stuck.current = true;
  }, [following, transcript, entries, browsed]);
  // And the terminal follows the chat: switched from Chat to Terminal with a
  // subagent open, Claude's TUI is walked onto that subagent through its
  // agent list, so the terminal shows what the chat did. Only for the pane
  // the switch was made in (visible while the chat showed): the choice is per
  // CLI, and a hidden pane's terminal is not touched behind its back.
  const terminalTarget = claudeTab && openStep && !openStep.helper && !browsed && !inWorkflow(subagentPath)
    ? { task: openStep.task, role: openStep.role }
    : undefined;
  const terminalTargetRef = useRef(terminalTarget);
  terminalTargetRef.current = terminalTarget;
  const chatSeen = useRef({ shown, visible });
  useEffect(() => {
    const before = chatSeen.current;
    chatSeen.current = { shown, visible };
    const target = terminalTargetRef.current;
    if (shown || !before.shown || !before.visible || !target) return;
    void viewSubagent({
      rows: () => {
        const term = terminalFor(ptyId);
        return term ? bufferRows(term.buffer.active, term.rows) : [];
      },
      key: (key) => {
        noteUserInput(ptyId);
        return writeAppInput(ptyId, ENCODER.encode(key)).then(() => true, () => false);
      },
      command: (command) => typePaneKeys(ptyId, agentInputWrites(command)).then(() => true, () => false),
    }, target).catch(() => {});
  }, [shown, visible, ptyId]);
  const turns = useMemo(() => transcriptTurns(levelEntries), [levelEntries]);
  // The tab's own conversation only: a subagent's and an earlier chat are not
  // what the backend reads for the tab.
  const canEdit = !openStep && !browsed && !!tab && scope !== ASSISTANT_SCOPE && editOffered(agentFamily(tab.cmd ?? ""), !!remoteHost);
  const continueOffered = !openStep && !browsed && !!tab && canContinueInAnotherCli(scope, tab);
  /** A turn's calls, reasoning and words between them, one card each
   * (`workSteps`), whichever CLI; the turns they cover are drawn inside it. */
  const blocks = useMemo(() => workBlocks(turns), [turns]);
  const blockAt = useMemo(() => blockIndex(blocks), [blocks]);
  const overviewActions = useMemo(() => toolActions(turns, blocks), [turns, blocks]);
  /** The file a work block's Diff asked Diffs to show. */
  const [changesPick, setChangesPick] = useState<{ path: string; at: number } | null>(null);
  const showChangesOf = onShowChanges ? (path: string) => {
    setChangesPick({ path, at: Date.now() });
    onShowChanges();
  } : undefined;
  /** A work row's whole output, read off the conversation shown (the open
   * subagent's, an earlier chat's) when its detail was cut. */
  const loadStepOutput = (call: string): Promise<StepOutput | null> => {
    const current = tabRef.current;
    const args = current ? readerRequest(scope, current, cwd, undefined, 0, subToken, chatId, remoteHost) : null;
    if (!args) return Promise.resolve(null);
    return invoke<StepOutput | null>("agent_tab_step_output", {
      agent: args.agent, projectId: args.projectId, tabDir: args.tabDir, sessionId: args.sessionId,
      subagent: args.subagent, chat: args.chat, remoteHost: args.remoteHost, hostModel: args.hostModel, call,
    });
  };
  /** The overview's Diffs: where a work block's Diff would open them. */
  const diffsOffered = !!onShowChanges && !openStep;
  // Each with the full path its file has in the overview's Files list, which
  // shows it once, under Changed.
  const overviewDiffs = useMemo(() => (diffsOffered
    ? editedFiles(turns).map((diff) => ({ ...diff, full: pathLinks.get(diff.path)?.path ?? (tabDir ? resolvePath(tabDir, diff.path) : diff.path) }))
    : []), [diffsOffered, turns, pathLinks, tabDir]);
  // Each prompt's sender, off the project's prompt history (which the phone's
  // sends, the composer's and adopted terminal prompts all reach). Not on a
  // subagent's conversation: its brief was the agent's, not a screen's.
  const promptHistory = useAgentPromptsStore((state) => state.historyByProject[scope]);
  const historyLoaded = promptHistory !== undefined;
  useEffect(() => {
    if (!visible || historyLoaded || scope === ASSISTANT_SCOPE) return;
    void useAgentPromptsStore.getState().loadHistory(scope).catch(() => []);
  }, [visible, historyLoaded, scope]);
  // This window's own sends update the store as they write; a write from
  // another window (a popout's composer, the main window's phone bridge)
  // reaches this one's store only through the backend's change event.
  useEffect(() => {
    if (!visible || scope === ASSISTANT_SCOPE) return;
    return subscribeTauri(() => listen("agent-prompts-changed", () => {
      void useAgentPromptsStore.getState().loadHistory(scope).catch(() => []);
    }));
  }, [visible, scope]);
  const origins = useMemo(
    () => (tab && !openStep ? promptOrigins(promptHistory ?? NO_HISTORY, turns.filter((turn) => turn.kind === "prompt" && !turn.command), tab) : null),
    [tab, openStep, promptHistory, turns],
  );
  const transcriptWriteFailed = !browsed && !openStep && live.transcriptWriteFailed;
  const lastEntry = entries[entries.length - 1];
  const unsavedReply = transcriptWriteFailed && live.unsavedReply && lastEntry?.kind === "prompt"
    && lastEntry.text.trim() === live.unsavedReply.prompt ? live.unsavedReply.text : undefined;
  // The newest answer is the CLI saying its login is over: Sign in is offered
  // on it, and for a local Claude tab with a saved long-lived token
  // (`services::claude_token`) going on on that token. Claude reads the token
  // at its start, so the tab is relaunched on its resume args; the backend
  // hands the token to that spawn. Asked only once the chat says so.
  const lastTurn = turns[turns.length - 1];
  const loginOver = !browsed && !openStep && lastTurn?.kind === "answer"
    && readSignedOut(lastTurn.text.split(/\r?\n/u).map((text) => ({ text })));
  const loginOverAt = loginOver && lastTurn ? `${ptyId}:${lastTurn.key}:${lastTurn.stamp ?? ""}` : null;
  const tokenTab = !!loginOverAt && scope !== ASSISTANT_SCOPE && tab?.kind === "agent" && tab.cmd === "claude" && runsLocally(scope, tab);
  const [tokenReady, setTokenReady] = useState(false);
  useEffect(() => {
    if (!tokenTab) {
      setTokenReady(false);
      return;
    }
    let current = true;
    invoke<{ inUse?: boolean } | null>("claude_token_status").then(
      (status) => {
        if (current) setTokenReady(!!status?.inUse);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [tokenTab]);
  const [continuing, setContinuing] = useState(false);
  const [continuedAt, setContinuedAt] = useState(() => continuedOnToken.get(ptyId) ?? null);
  const continueOnToken = () => {
    if (continuing || !tab || !loginOverAt) return;
    setContinuing(true);
    void relaunch(scope, tab)
      .then((result) => {
        if (result !== "undone") {
          useProjectsStore.setState({ switchToast: t("terminal.reader.continueOnTokenFailed") });
          return;
        }
        // The relaunch adds nothing to the conversation: the same answer
        // stays the newest one, and must not offer the restart again.
        continuedOnToken.set(ptyId, loginOverAt);
        setContinuedAt(loginOverAt);
        useProjectsStore.setState({ switchToast: t("terminal.reader.continueOnTokenDone") });
      })
      .finally(() => setContinuing(false));
  };
  const offerToken = tokenReady && !!loginOverAt && continuedAt !== loginOverAt;
  // The files the phone sent into the project inbox, drawn in their prompts'
  // bubbles as on the phone (`ReaderInbox`).
  const promptTexts = useMemo(() => turns.filter((turn) => turn.kind === "prompt").map((turn) => turn.text), [turns]);
  const openInboxRef = useRef<(entry: FileEntry) => void>(() => undefined);
  openInboxRef.current = (entry) => {
    if (onShowFiles && !entry.is_dir) {
      showInFiles(entry);
      return;
    }
    openFileAsTab(entry, false);
  };
  /** A file as its viewer tab (Files' ↗, Ctrl+click: a new subwindow). */
  const openFileAsTab = (entry: FileEntry, newSubwindow: boolean) => {
    const ctx = pathContextRef.current;
    openPathLink(entry, {}, { scope, projectId, projectDir: ctx.projectDir, cwd: tabDir, disabled: ctx.disabled, t, newSubwindow, fromTab: tabKey });
  };
  const openInboxEntry = useCallback((entry: FileEntry) => openInboxRef.current(entry), []);
  const settleInbox = useCallback(() => {
    const list = listRef.current;
    if (list && stuck.current) list.scrollTop = list.scrollHeight;
  }, []);
  const readerInbox = useReaderInbox({
    projectId, projectDir: pathContext.projectDir, disabled: pathContext.disabled,
    texts: promptTexts, enabled: visible, openEntry: openInboxEntry, settle: settleInbox,
  });
  // The pictures and PDFs the answers name, drawn under them (`ReaderAnswerFiles`).
  const answerTexts = useMemo(() => turns.filter((turn) => turn.kind === "answer" && !turn.questions).map((turn) => turn.text), [turns]);
  const answerFiles = useReaderAnswerFiles({
    projectId, disabled: pathContext.disabled, texts: answerTexts, links: pathLinks,
    enabled: visible, openEntry: openInboxEntry, settle: settleInbox,
  });
  const openers = useMemo(() => dayOpeners(turns.map((turn) => turn.stamp)), [turns]);
  // Slash commands sent one after another share one rule.
  const runs = useMemo(() => commandRuns(turns, openers, (command) => readerCommandLabel(command, t)), [turns, openers, t]);

  // Voice (docs/desktop_voice_plan.md step 4): read-aloud speaks the session's
  // working row as a turn begins and its new answer once the turn ends; hands-free (experimental) loops the mic
  // around it. Both speak the session's conversation, not an open subagent's.
  const voiceSettings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const handsFreeFlag = useExperimental("voice_hands_free");
  const readAloudOn = voiceSettings?.voice_read_aloud ?? false;
  const handsFreeOn = handsFreeFlag && (voiceSettings?.voice_hands_free_on ?? false);
  const sessionTurns = useMemo(() => transcriptTurns(entries), [entries]);
  const lastAnswer = useMemo(() => {
    for (let index = sessionTurns.length - 1; index >= 0; index -= 1) if (sessionTurns[index].kind === "answer") return sessionTurns[index].key;
    return null;
  }, [sessionTurns]);
  const [voiceListening, setVoiceListening] = useState({ on: false, over: false });
  const onVoiceListening = useCallback((on: boolean, over: boolean) => {
    setVoiceListening((prev) => (prev.on === on && prev.over === over ? prev : { on, over }));
  }, []);
  const agentTurn = useAgentTurn(ptyId, readAloudOn || handsFreeOn);
  const readAloud = useReaderReadAloud({
    readId: ptyId,
    tabKey,
    enabled: readAloudOn,
    visible,
    listening: voiceListening.on && !voiceListening.over,
    turns: sessionTurns,
    turnEnd: agentTurn.endKey,
    working: agentTurn.working,
    turnStart: agentTurn.startKey,
    workingLine,
  });
  /** Hands-free: a settled utterance that picks a row of a question on screen
   * is *staged* — "Heard: 2", then the send guard's chime and cancel window —
   * and answers it as a click would only when the window closes
   * (`commitVoicePick`). Voice never answers a dialog that is not positively a
   * question (`voicePickable`: a permission dialog, a picker, an unrecognised
   * shape): such a segment is dropped, never typed as a prompt (a digit sent
   * while the dialog is up would answer it). "refused" drops; null is dictation. */
  const pickByVoice = (utterance: string): VoicePickResult => {
    const question = live.question;
    if (!question || answered || held || picking) return null;
    if (!voicePickable(question)) return isStopWord(utterance) ? null : "refused";
    const option = voicePick(utterance, question);
    if (!option) return null;
    return { key: live.signature, index: option.index, heard: `${option.number}. ${option.label.trim()}` };
  };
  const pickRef = useRef(pickByVoice);
  pickRef.current = pickByVoice;
  const pickVoice = useCallback((utterance: string) => pickRef.current(utterance), []);
  /** The window closed on a staged pick: it answers only the dialog it was
   * heard on, and only if that is still a question nothing else answered. */
  const commitVoicePick = (pick: VoicePick) => {
    const question = live.question;
    if (!question || live.signature !== pick.key || !voicePickable(question)) return;
    answer(pick.index);
  };
  const commitPickRef = useRef(commitVoicePick);
  commitPickRef.current = commitVoicePick;
  const commitVoice = useCallback((pick: VoicePick) => commitPickRef.current(pick), []);
  // Hands-free with read-aloud: a dialog waiting on the user is read out, its
  // rows by number, once per dialog, so it can be answered by voice.
  const spokenQuestion = useRef("");
  useEffect(() => {
    if (!live.question || picking) {
      spokenQuestion.current = "";
      return;
    }
    if (!handsFreeOn || !readAloudOn || !visible || held || spokenQuestion.current === live.signature || !voicePickable(live.question)) return;
    spokenQuestion.current = live.signature;
    readAloud.say(`question:${live.signature}`, questionSpeech(live.ask, live.question));
  }, [live.question, live.signature, live.ask, picking, handsFreeOn, readAloudOn, visible, held, readAloud]);
  const voiceChips = <>
    <button
      type="button"
      className={`terminal-reader-chip${readAloudOn ? " active" : ""}`}
      aria-pressed={readAloudOn}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        if (readAloudOn) readAloud.stop();
        void updateSettings({ voice_read_aloud: !readAloudOn });
      }}
      title={t("terminal.reader.voice.readAloudHint")}
    >
      {t("terminal.reader.voice.readAloud")} <UntestedTag id="terminal.reader.voice.readAloud" />
    </button>
    {handsFreeFlag && (
      <button
        type="button"
        className={`terminal-reader-chip${handsFreeOn ? " active" : ""}`}
        aria-pressed={handsFreeOn}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => void updateSettings({ voice_hands_free_on: !handsFreeOn })}
        title={t("terminal.reader.voice.handsFreeHint")}
      >
        {t("terminal.reader.voice.handsFree")} <UntestedTag id="terminal.reader.voice.handsFree" />
      </button>
    )}
  </>;
  const voiceLoop: ReaderVoiceLoop = {
    handsFree: handsFreeOn,
    reading: readAloud.owed,
    lastAnswer,
    pick: pickVoice,
    commitPick: commitVoice,
    stopReading: readAloud.stop,
    readProblem: readAloud.problem,
    onListening: onVoiceListening,
    chips: voiceChips,
    turns: sessionTurns,
    transcriptRead: readSinceShown && transcript !== null,
    markRead: readAloud.markRead,
  };
  const sessionAgents = useMemo(() => entries.filter((entry) => entry.kind === "agent"), [entries]);
  /** The CLI whose queue the moves on it can read, the turn running: Claude,
   * Codex, and OpenCode while its mini footer counts one. */
  const queueCli = live.working && (tabFamily !== "opencode" || live.openCodeQueued) ? tabFamily : null;
  /** What ↑ in the composer can take back out of the CLI's queue: the prompts
   * still sending while its turn runs. */
  const queuedPrompts = useMemo(() => (queueCli ? pending.filter((item) => !runsAtOnce(item.text, queueCli)) : []), [queueCli, pending]);
  /** A queued bubble's Send now: Claude's Ctrl+X Ctrl+S, which keeps the
   * turn's running command and never hands the prompt back; the others' stop. */
  const steeringQueue = useRef(false);
  const sendQueued = () => {
    if (!queueCli || steeringQueue.current) return;
    if (queueCli !== "codex") {
      void sendQueuedNow(paneDriver(), queueCli);
      return;
    }
    steeringQueue.current = true;
    const queued = [...queuedPrompts];
    void steerCodexQueue(paneDriver(), queued.map((item) => item.text)).then((result) => {
      if (!result.unsent) return;
      dropPending(takenPrompts(queued, result).map((item) => item.id));
      takeBackRef.current?.(result.unsent, result.cleared);
    }).finally(() => { steeringQueue.current = false; });
  };
  stoppableRef.current = () => [
    ...entries.filter((entry) => entry.kind === "prompt").slice(-3).map((entry) => ({ text: entry.text })),
    ...pending.map((item) => ({ text: item.text, id: item.id })),
  ];
  const dropPending = useCallback((ids: number[]) => {
    if (sendTarget) forgetSentPrompts(sendTarget, ids);
  }, [sendTarget]);
  /** The composer's pull, for the sending bubbles' Cancel and edit. */
  const pullQueued = useRef<(() => void) | null>(null);
  /** What ↑ in the composer walks: the session's prompts, as the CLI's box. */
  const history = useMemo(() => composerHistory(entries, pending.map((item) => item.text)), [entries, pending]);
  // Keyboard steering's Send now / Cancel and edit act on the same queue the
  // bubbles' buttons do, and only while those buttons are drawn.
  const queueMovesLatest = useRef({ shown: false, send: sendQueued });
  queueMovesLatest.current = { shown: !openStep && !browsed && queuedPrompts.length > 0, send: sendQueued };
  useEffect(() => registerQueueMoves(ptyId, {
    available: () => queueMovesLatest.current.shown,
    send: () => queueMovesLatest.current.send(),
    pull: () => pullQueued.current?.(),
  }), [ptyId]);

  const newestPrompt = useMemo(() => {
    const prompts = entries.filter((entry) => entry.kind === "prompt");
    const last = prompts[prompts.length - 1];
    return last ? `${last.at ?? ""}:${last.text}` : "";
  }, [entries]);
  const newestPromptRef = useRef(newestPrompt);
  newestPromptRef.current = newestPrompt;
  /** Only while that turn runs: its picker and its approvals stand in for the
   * working row meanwhile. */
  const permissionsLater = permissionsSentIn === newestPrompt && (!!live.working || !!live.question);

  // A prompt sent while the chat shows scrolls it to the bottom.
  useEffect(() => {
    if (!sendTarget) return;
    return onSentPrompt(sendTarget, (prompt) => {
      if (isCodexPermissions(prompt.text, tabFamily)) setPermissionsSentIn(workingRef.current ? newestPromptRef.current : null);
      stuck.current = true;
      setReadTick((tick) => tick + 1);
      // It went to the session, never to a subagent or an earlier chat: back
      // to where it lands.
      setSubagentPath([]);
      useReaderChatsStore.getState().back(ptyId);
    });
  }, [sendTarget, ptyId, tabFamily]);

  // A sent prompt shows until the transcript records it (by its words — a
  // long one's opening, the record cut at its bound — at or after the moment
  // it went) or it has waited long enough to be let go. Only while shown: a
  // hidden pane's screen is not read, so the agent may be at work unseen.
  useEffect(() => {
    if (pending.length === 0 || !visible || !sendTarget) return;
    const now = Date.now();
    // A command the CLI runs at once is let go on its own short clock (`pendingDueAt`).
    const dueAt = (item: SentPrompt) => pendingDueAt(item, tabFamily, workingSeenAt.current);
    // A bare `/prefix` is recorded as the command the CLI's popup completed
    // it to (`/clea` → `/clear`).
    const recorded = (item: SentPrompt) => {
      const sent = item.text.trim();
      const prefix = /^\/[\w-]+$/u.test(sent) ? sent : null;
      return entries.some((entry) =>
        entry.kind === "prompt"
        && (recordsPrompt(entry, sent) || (!!prefix && !!slashCommand(entry.text)?.name.startsWith(prefix))
          || recordedRun(entry, pending.map((other) => other.text.trim())).includes(pending.indexOf(item)))
        && (!entry.at || Date.parse(entry.at) >= item.sentAt - 5_000));
    };
    const left = pending.filter((item) => now < dueAt(item) && !recorded(item));
    if (left.length !== pending.length) {
      const gone = pending.filter((item) => !left.includes(item));
      // An OpenCode command is never recorded: its going says nothing is missing.
      // Nor is a Codex one whose picker the chat shows; another's answer (or
      // its refusal mid-turn) stands only in the terminal, as the notice says.
      const missesNothing = (item: SentPrompt) => runsAtOnce(item.text, tabFamily)
        && (tabFamily === "opencode" || isCodexPermissions(item.text, tabFamily) || !!live.question || picking);
      if (gone.some((item) => !recorded(item) && !missesNothing(item))) setUnrecordedAt(entries.length);
      forgetSentPrompts(sendTarget, gone.map((item) => item.id));
      return;
    }
    // Nothing new may come in to look again: let the first one go on time.
    const due = Math.min(...left.map(dueAt)) - now;
    const timer = setTimeout(() => setPendingTick((tick) => tick + 1), due);
    return () => clearTimeout(timer);
  }, [entries, pending, visible, sendTarget, pendingTick, tabFamily]);
  useEffect(() => {
    if (unrecordedAt !== null && entries.length > unrecordedAt) setUnrecordedAt(null);
  }, [entries.length, unrecordedAt]);
  const unrecorded = unrecordedAt !== null;

  /** The prompt the answer at the top of the chat belongs to — the last one
   * that starts above the scroll position — while its bubble is scrolled off
   * the top, pinned there as on the phone's Focus Reader; empty while any
   * prompt bubble is in view (that one, or a newer one further down). Read
   * off the chat as drawn (`data-prompt`), with the bubble's own time. A
   * prompt the read left behind "Show earlier turns" rides on that button,
   * so the turn that opens on its answers pins it too. */
  const [pinnedPrompt, setPinnedPrompt] = useState("");
  const [pinnedTime, setPinnedTime] = useState("");
  const pinnedPromptEl = useRef<HTMLElement | null>(null);
  const checkPinnedPrompt = useCallback(() => {
    const list = listRef.current;
    const prompts = list?.querySelectorAll<HTMLElement>("[data-prompt]") ?? [];
    const view = list?.getBoundingClientRect();
    const top = view?.top ?? 0;
    const bottom = view?.bottom ?? 0;
    let owner: HTMLElement | null = null;
    for (let i = prompts.length - 1; i >= 0; i--) {
      const box = prompts[i].getBoundingClientRect();
      // A bubble with no height is not laid out (a hidden pane), not scrolled
      // away; one wholly below the view is not read yet.
      if (box.height === 0 || box.top >= bottom) continue;
      owner = box.bottom <= top ? prompts[i] : null;
      break;
    }
    pinnedPromptEl.current = owner;
    setPinnedPrompt((owner?.dataset.prompt ?? "").trim());
    setPinnedTime(owner?.dataset.promptTime ?? owner?.querySelector(":scope > .terminal-reader-time")?.textContent ?? "");
  }, []);

  const onScroll = () => {
    const list = listRef.current;
    if (!list) return;
    stuck.current = list.scrollHeight - list.scrollTop - list.clientHeight < 24;
    checkPinnedPrompt();
  };
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (restoreScroll.current !== null) {
      // Back up a level: where it was scrolled, once it is drawn again.
      if (!shownTranscript) return;
      list.scrollTop = restoreScroll.current;
      restoreScroll.current = null;
    } else if (keepFromBottom.current !== null) {
      // Earlier turns came in above: the ones being read stay where they were.
      list.scrollTop = list.scrollHeight - list.clientHeight - keepFromBottom.current;
      keepFromBottom.current = null;
    } else if (stuck.current) {
      list.scrollTop = list.scrollHeight;
    }
    checkPinnedPrompt();
  }, [turns, pending, live, strayShown, unrecorded, shownTranscript, visible, checkPinnedPrompt]);

  const showEarlier = () => {
    const list = listRef.current;
    if (list) keepFromBottom.current = list.scrollHeight - list.scrollTop - list.clientHeight;
    if (openStep) {
      setSubLimit((current) => current + READER_STEP);
      return;
    }
    version.current = undefined;
    setLimit((current) => current + READER_STEP);
  };

  /** Opens a subagent from the conversation on screen, which it goes back up
   * to where it was scrolled. One opened from the list keeps the list open
   * for the way back. Its conversation opens on its newest turn. */
  const openAgent = useCallback((turn: SubagentPick, fromList = false) => {
    const token = turn.subagent;
    if (!token) return;
    const top = listRef.current?.scrollTop ?? 0;
    setSubagentPath((path) => openSubagent(path, { token, task: turn.text, role: turn.role, ...(turn.workflow ? { workflow: true } : {}), ...(turn.helper ? { helper: true } : {}) }, levelEntriesRef.current, top));
    if (!fromList) setSubagentListOpen(false);
    setSubLimit(READER_STEP);
    keepFromBottom.current = null;
    stuck.current = true;
  }, []);
  const subagentUp = () => {
    if (!openStep) return;
    restoreScroll.current = openStep.scrollTop;
    keepFromBottom.current = null;
    stuck.current = false;
    setSubLimit(READER_STEP);
    setSubagentPath((path) => path.slice(0, -1));
  };
  const subagentSibling = (delta: number) => {
    keepFromBottom.current = null;
    stuck.current = true;
    setSubLimit(READER_STEP);
    setSubagentPath((path) => stepSibling(path, delta));
  };

  const now = new Date();
  const dayLabels = { today: t("mobile.transcript.today"), yesterday: t("mobile.transcript.yesterday") };
  const cutLabel = t("terminal.reader.cut");
  const planLabel = t("mobile.transcript.plan");
  const subagentLabel = t("terminal.reader.subagent");
  const empty = transcript?.available && turns.length === 0 && pending.length === 0 && !unrecorded && !live.question && !live.working;
  /** The session's turn ended on an answer with nothing under way — the
   *  screen and the tab's own hooks both idle, no prompt waiting — so the
   *  chat's end says so, as the tab strip's ✓ does (`turnFinishedRule`). */
  const tabBusy = useActivityStore((s) => !!s.busyByTab[ptyId]);
  const sessionAgentsWorking = !browsed && entries.some((entry) => entry.kind === "agent" && subagentAtWork(entry, !!live.working));
  const finishedRule = sessionTurn && !tabBusy && !sessionAgentsWorking && pending.length === 0 && !unsavedReply
    ? turnFinishedRule(turns)
    : null;
  /** The conversation the bar and the Main pill go back up to. */
  const backLabel = t("mobile.subagent.back", {
    name: subagentPath.length > 1 ? subagentPath[subagentPath.length - 2].task : t("mobile.subagent.main"),
  });
  /** The session's subagents only earlier turns hold, counted with the
   * listed ones; none for a long session that never spawned one. */
  const agentsEarlier = transcript?.available && transcript.truncated && !sinceClear ? transcript.agentsEarlier ?? 0 : 0;
  const moreEarlier = agentsEarlier > 0;
  /** The open subagent at work — it has not reported back, and the session
   * is at work or it runs in the background — and the model its own
   * conversation names. */
  const subagentWorking = openSubagentRunning(subagentPath, entries, !browsed && !!live.working);
  const subagentModel = workingModelName(subTranscript?.model);
  /** What the subagent's working row says beside its name, as the phone's
   * does: how long since it was spawned (its entry's stamp, else its own
   * first record's) and the tokens its newest request carried. */
  const subagentStart = openStep?.at ?? (subTranscript?.available && !subTranscript.truncated ? subTranscript.entries[0]?.at : undefined);
  const subagentTimed = subagentWorking && !!subagentStart;
  const [subagentNow, setSubagentNow] = useState(() => Date.now());
  // The elapsed time counts on by the second while the row is up.
  useEffect(() => {
    if (!subagentTimed || !visible) return;
    setSubagentNow(Date.now());
    const timer = window.setInterval(() => setSubagentNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [subagentTimed, visible]);
  const subagentTokens = compactTokens(subTranscript?.tokens);
  const subagentFacts = [
    workingElapsed(subagentStart, subagentNow),
    subagentTokens && t("terminal.reader.workingTokens", { count: subagentTokens }),
  ].filter(Boolean).join(" · ");
  /** The facts the open subagent's bar names: its model, how long it has
   * worked while it still does, and its newest request's tokens. */
  const subagentElapsed = subagentWorking ? workingElapsed(subagentStart, subagentNow) : undefined;
  const subagentBarFacts = [
    subagentModel,
    subagentElapsed && t("terminal.reader.subagentFactsWorking", { time: subagentElapsed }),
    subagentTokens && t("terminal.reader.workingTokens", { count: subagentTokens }),
  ].filter(Boolean).join(" · ");
  /** The bar's and the Main pill's name for the conversation one level up. */
  const parentStep = subagentPath.length > 1 ? subagentPath[subagentPath.length - 2] : undefined;
  const upName = parentStep ? parentStep.task || parentStep.role || t("terminal.reader.dockMain") : t("terminal.reader.dockMain");
  /** The dock's pills: the session's subagents; with a subagent open, its
   * siblings (the open one marked), at work by the session's own records as
   * its working row is; with a workflow run open, the run's agents. Background
   * ones stay pills at work after the session's own turn is over. None while
   * an earlier chat is read without a subagent of it open. */
  const sessionBusy = !browsed && !!live.working;
  const agentsOf = (list: readonly TranscriptEntry[], busy: boolean): DockAgent[] => list.flatMap((entry, index) => entry.kind === "agent" ? [{
    key: `${entry.subagent ?? ""}:${entry.at ?? ""}:${index}`,
    token: entry.subagent,
    role: entry.role,
    task: entry.text,
    ...(entry.cut ? { cut: true } : {}),
    at: entry.at,
    atWork: subagentAtWork(entry, busy),
    ...(entry.workflow ? { workflow: true } : {}),
    ...(entry.helper ? { helper: true } : {}),
    ...(entry.helper && entry.decision ? { waiting: true } : {}),
  }] : []);
  const dockAgents: DockAgent[] | null = !transcript?.available ? null
    : !openStep ? (browsed ? null : agentsOf(entries, sessionBusy))
      : openStep.workflow ? agentsOf(levelEntries, subagentWorking)
        : openStep.siblings.map((sibling, index) => ({
          key: `${sibling.token}:${index}`,
          token: sibling.token,
          role: sibling.role,
          task: sibling.task,
          at: sibling.at,
          // The sibling as its own step: none of the open one's flags.
          atWork: openSubagentRunning([...subagentPath.slice(0, -1), { ...sibling, siblings: openStep.siblings, scrollTop: openStep.scrollTop }], entries, sessionBusy),
          selected: sibling.token === openStep.token,
          ...(sibling.workflow ? { workflow: true } : {}),
          ...(sibling.helper ? { helper: true } : {}),
          ...(sibling.helper && sibling.decision ? { waiting: true } : {}),
        }));
  /** A workflow run's agents are labelled by phase: the run open, or one of
   * its agents. */
  const dockPhases = !!openStep && (openStep.workflow === true || parentStep?.workflow === true);
  /** OpenCode runs its subagents in the background, past the session's turn
   * and out of its Esc's reach: each is stopped through the full TUI's own
   * Subagents panel (`openCodeSubagents.ts`). These are the ones at work. */
  const openCodeTab = tabFamily === "opencode";
  const subagentsAtWork: OpenCodeSubagentTarget[] = openCodeTab && !browsed
    ? entries.flatMap((entry) => entry.kind === "agent" && subagentAtWork(entry, sessionBusy)
      ? [{ role: entry.role, task: entry.text, cut: entry.cut }]
      : [])
    : [];
  /** A subagent stop under way, or one that failed (its note shown a while):
   * `open` for the open subagent's Stop, `all` for every one at work. */
  const [subagentStop, setSubagentStop] = useState<{ what: "open" | "all"; failed: boolean } | null>(null);
  useEffect(() => {
    if (!subagentStop?.failed) return;
    const timer = window.setTimeout(() => setSubagentStop(null), SUBAGENT_STOP_NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [subagentStop]);
  const stopSubagents = useCallback((what: "open" | "all", targets: readonly OpenCodeSubagentTarget[], session: boolean) => {
    setSubagentStop({ what, failed: false });
    void (async () => {
      // The session's own turn first: its second Esc must be in before the
      // panel's keys, or tmux joins them into an Alt chord.
      if (session) {
        await pressEscape();
        await new Promise((resolve) => window.setTimeout(resolve, SUBAGENT_STOP_GAP_MS));
      }
      const results = targets.length > 0 ? await stopOpenCodeSubagents(paneDriver(), targets) : [];
      const failed = results.some((result) => result === "no_panel" || result === "not_stopped");
      setSubagentStop(failed ? { what, failed: true } : null);
    })().catch(() => setSubagentStop({ what, failed: true }));
  }, [paneDriver, pressEscape]);
  /** The open subagent as a stop names it: its own entry where the session
   * lists it (its task may be cut there), else its step. */
  const openSubagentTarget: OpenCodeSubagentTarget | null = openCodeTab && openStep ? (() => {
    const entry = entries.find((item) => item.kind === "agent" && item.subagent === openStep.token);
    return entry ? { role: entry.role, task: entry.text, cut: entry.cut } : { role: openStep.role, task: openStep.task };
  })() : null;
  const stopOpenSubagent = openSubagentTarget ? () => stopSubagents("open", [openSubagentTarget], false) : undefined;
  const stopAllSubagents = subagentsAtWork.length > 0 ? () => stopSubagents("all", subagentsAtWork, false) : undefined;
  /** The session's Stop: on OpenCode with subagents at work, those too. */
  const sessionStop = subagentsAtWork.length > 0 ? () => stopSubagents("all", subagentsAtWork, true) : stop;
  const subagentStopping = !!subagentStop && !subagentStop.failed;
  const subagentStopNote = subagentStop?.failed ? (
    <small className="terminal-reader-stop-failed" role="alert" title={t("terminal.reader.subagentStopFailed")}>{t("terminal.reader.subagentStopFailed")}</small>
  ) : null;
  /** A pill or list row picked in the dock: a sibling of the open subagent is
   * stepped to (the way up still lands where the parent was scrolled), any
   * other one opened from the conversation on screen. */
  const pickDocked = (agent: DockAgent, fromList: boolean) => {
    if (!agent.token) return;
    if (openStep && !openStep.workflow) {
      const delta = openStep.siblings.findIndex((sibling) => sibling.token === agent.token) - siblingPosition(openStep).index;
      if (delta !== 0) subagentSibling(delta);
      if (!fromList) setSubagentListOpen(false);
      return;
    }
    openAgent({ subagent: agent.token, text: agent.task, role: agent.role, workflow: agent.workflow, helper: agent.helper }, fromList);
  };
  /** The shells the shown conversation runs in the background, beside its
   * working row, while the backend sees them still running, the agent at work
   * or not. One it waits on is the live work block's running row already
   * (`shownShells`). */
  const runningShells = shownTranscript?.available && !browsed ? shownShells(shownTranscript.shells) : [];
  /** The session's working row's hover: what the row's one line leaves out —
   * the model's whole name, the effort, when the turn began, the row's facts
   * spelled out, the shells running beside it and the prompts waiting. */
  const workingHover = (() => {
    if (!live.working) return undefined;
    const prompt = [...entries].reverse().find((entry) => entry.kind === "prompt");
    const moment = chatMoment(prompt?.at);
    const model = (live.status?.model ?? modelTag)?.trim();
    const lines = [
      model && t("terminal.reader.workingHover.model", { model }),
      seenEffort && t("terminal.reader.workingHover.effort", { effort: seenEffort }),
      moment && t("terminal.reader.workingHover.started", { time: chatTime(moment, use24h) }),
      live.working.elapsed && t("terminal.reader.workingHover.elapsed", { time: live.working.elapsed }),
      live.working.tokens && t("terminal.reader.workingHover.tokens", { count: live.working.tokens }),
      ...runningShells.slice(0, 3).map((shell) => t("terminal.reader.workingHover.background", { command: shell.command.length > 80 ? `${shell.command.slice(0, 79)}…` : shell.command })),
      subagentsAtWork.length > 0 && t("terminal.reader.subagentsAtWork", { count: subagentsAtWork.length }),
      queuedPrompts.length > 0 && t("terminal.reader.workingHover.queued", { count: queuedPrompts.length }),
    ].filter(Boolean);
    return lines.length ? lines.join("\n") : undefined;
  })();

  /** Where the earlier chat shown stands among the menu's, and the ways
   * along them, back to the session and onto it in the tab. */
  const chatAt = browsed ? chatPosition(browsed) : { index: -1, count: 0 };
  const chatBack = () => useReaderChatsStore.getState().back(ptyId);
  const chatStep = (delta: number) => {
    const next = browsed && stepChat(browsed, delta);
    if (!browsed || !next) return;
    restoreScroll.current = null;
    useReaderChatsStore.getState().browse(ptyId, next, browsed.list);
  };
  const [resumingChat, setResumingChat] = useState(false);
  const resumeChat = () => {
    if (!browsed || !tab || resumingChat || live.working) return;
    setResumingChat(true);
    void resumeChatWithToast(scope, tab, cwd, browsed.chat, t).finally(() => setResumingChat(false));
  };
  const resumeLabel = t(live.working ? "terminal.chats.resumeBusy" : "terminal.chats.resumeHint");
  /** The dock's "Answer in Chat": Chat, the keyboard on the question's rows
   * once they are drawn (its composer is locked, so focus would fall to the
   * page). */
  const answerInChat = () => {
    onShowChat?.();
    window.setTimeout(() => {
      if (regionRef.current) focusQuestionOption(regionRef.current);
    }, 0);
  };
  const onRegionKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || !browsed || event.key !== "Escape") return;
    // Diffs and Data sit inside the Reader: Esc in a note box, the file
    // viewer or the panel itself is theirs, never the earlier chat's Back;
    // so is one in a dialog they portal out (React still bubbles it here).
    const target = event.target as Element;
    if (target.closest?.(".terminal-changes")) return;
    if (panelShown && !regionRef.current?.contains(target) && !streamHost.contains(target) && !dockHost.contains(target)) return;
    event.preventDefault();
    if (openStep) subagentUp();
    else chatBack();
  };

  /** A list of the session's `agent` entries under a toggle, the ones at work
   * grouped above the finished ones: in the top bar over Diffs or Data,
   * Subagents and Workspaces (Claude `Workflow` runs, the orchestrations) side
   * by side (over Chat the dock stands for them). A pick opens it in the chat
   * and brings the chat back. */
  const agentMenu = ({ list, earlier, label, region, untestedId, open, setOpen, listId }: {
    list: readonly TranscriptEntry[];
    /** Agents only earlier turns hold: counted, and read in by the last row. */
    earlier: number;
    label: string;
    region: string;
    untestedId: UntestedId;
    open: boolean;
    setOpen: (update: (open: boolean) => boolean) => void;
    listId: string;
  }) => (
    <nav className="terminal-reader-subagent-index" aria-label={region}>
      <button
        type="button"
        className="terminal-reader-subagent-toggle"
        aria-expanded={open}
        aria-controls={listId}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") { event.preventDefault(); setOpen(() => true); }
        }}
        onClick={() => {
          setOpen((was) => !was);
          // One list open at a time in the top bar.
          if (navigationSlot) (setOpen === setSubagentListOpen ? setWorkflowListOpen : setSubagentListOpen)(false);
        }}
      >
        <span>{label}</span>
        <UntestedTag id={untestedId} />
        <span className={open ? "terminal-reader-subagent-caret open" : "terminal-reader-subagent-caret"} aria-hidden="true">▾</span>
      </button>
      {open && (
        <div id={listId} className="terminal-reader-subagent-list" onKeyDown={(event) => {
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
          if (!buttons.length) return;
          const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : wrapStep(at, event.key === "ArrowDown" ? 1 : -1, buttons.length);
          buttons[next]?.focus();
        }}>
          {([["running", "mobile.subagent.running"], ["finished", "mobile.subagent.finished"]] as const).map(([group, heading]) => {
            const rows = splitByWork(list, !!live.working)[group];
            if (rows.length === 0) return null;
            const title = t(heading, { count: rows.length });
            return (
              <section key={group} className="terminal-reader-subagent-group" aria-label={title}>
                <h3 className="terminal-reader-subagent-head">{title}</h3>
                {rows.map((entry, index) => (
                  <button type="button" key={`${entry.at ?? ""}:${index}`} disabled={!entry.subagent} onClick={() => { openAgent(entry, true); if (navigationSlot) { setOpen(() => false); onShowChat?.(); } }}>
                    <small>
                      {entry.role ?? subagentLabel}
                      {group === "running" && (
                        <span className="terminal-reader-working-dots" role="img" aria-label={t("terminal.reader.working")}><i /><i /><i /></span>
                      )}
                    </small>
                    <span>{entry.text}{entry.cut && "…"}</span>
                  </button>
                ))}
              </section>
            );
          })}
          {earlier > 0 && (
            <button type="button" className="terminal-reader-subagent-earlier" onClick={showEarlier}>
              {t("mobile.subagent.earlier")}
            </button>
          )}
        </div>
      )}
    </nav>
  );
  /** In the top bar the orchestrations have their own Workspaces list. */
  const plainAgents = navigationSlot ? sessionAgents.filter((entry) => !entry.workflow) : sessionAgents;
  const workflowRuns = navigationSlot ? sessionAgents.filter((entry) => entry.workflow) : [];
  const subagentsMenu = transcript?.available && (plainAgents.length > 0 || moreEarlier) ? agentMenu({
    list: plainAgents, earlier: agentsEarlier,
    label: t("mobile.subagent.index", { count: plainAgents.length + agentsEarlier }), region: t("mobile.subagent.indexRegion"),
    untestedId: "terminal.reader.subagents", open: subagentListOpen, setOpen: setSubagentListOpen, listId: subagentListId,
  }) : null;
  const workspacesMenu = transcript?.available && workflowRuns.length > 0 ? agentMenu({
    list: workflowRuns, earlier: 0,
    label: t("terminal.reader.workspaces", { count: workflowRuns.length }), region: t("terminal.reader.workspacesRegion"),
    untestedId: "terminal.reader.topbar", open: workflowListOpen, setOpen: setWorkflowListOpen, listId: workflowListId,
  }) : null;
  // The Files tab's list, newest mention first. Scanned once per conversation
  // or link change, not on every live-screen render (each settled write of
  // the pane re-renders the Reader).
  const filesOffered = !!onShowFiles;
  // Every shell command the conversation on screen ran (`shellsRun`, oldest
  // first). A cleared conversation still being read keeps only the new chat's.
  const levelShells = useMemo(() => {
    if (!filesOffered || !shownTranscript?.available) return NO_SHELLS;
    const ran = shownTranscript.shellsRun ?? NO_SHELLS;
    if (!sinceClear || openStep) return ran;
    const from = sinceClear[0]?.at;
    return from ? ran.filter((shell) => !!shell.at && shell.at >= from) : NO_SHELLS;
  }, [filesOffered, shownTranscript, sinceClear, openStep]);
  const readerFiles = useMemo(() => {
    if (!filesOffered) return [];
    const found = new Map<string, FileEntry>();
    // Where each file came from (`ReaderFileFrom`): an outbox file is the
    // agent's send, an inbox one your attachment; any other path is the
    // answers' when one names it, else your prompt's.
    const attached = new Set<string>();
    const answered = new Set<string>();
    // The most the conversation did with each file (`ReaderFileUse`): a
    // finished edit step changed it, a finished read step read it.
    const used = new Map<string, ReaderFileUse>();
    const outbox = pathContext.projectDir ? resolvePath(pathContext.projectDir, NAMES.outboxDir) : null;
    for (let index = levelEntries.length - 1; index >= 0; index -= 1) {
      const { text, kind } = levelEntries[index];
      const named = namedFiles(text, pathLinks);
      if (kind !== "prompt") for (const entry of named) answered.add(entry.path);
      const use = entryFileUse(levelEntries[index]);
      if (use) for (const entry of named) if (used.get(entry.path) !== "changed") used.set(entry.path, use);
      if (readerInbox) for (const leaf of inboxLeaves(text)) {
        const file = readerInbox.files.get(leaf);
        if (!file) continue;
        const entry = inboxEntry(pathContext.projectDir, file);
        attached.add(entry.path);
        named.push(entry);
      }
      // Within one message, first mention first.
      for (const entry of named) if (!found.has(entry.path)) found.set(entry.path, entry);
    }
    // A file a shell command wrote is changed, one it printed read, as an
    // edit or read step's is; one no message names is listed as the agent's.
    for (const [path, use] of shellFileUses(levelShells, tabDir || pathContext.projectDir)) {
      const entry = pathLinks.get(path);
      if (!entry || entry.is_dir) continue;
      if (use === "changed" || !used.has(entry.path)) used.set(entry.path, use);
      if (!found.has(entry.path)) {
        found.set(entry.path, entry);
        answered.add(entry.path);
      }
    }
    return [...found.values()].map((entry): ReaderFile => ({
      entry,
      label: relativePathWithin(tabDir, entry.path) || entry.path,
      from: outbox && isPathWithin(entry.path, outbox) ? "agent"
        : attached.has(entry.path) ? "you"
          : answered.has(entry.path) ? "named" : "you",
      use: used.get(entry.path) ?? "mentioned",
    }));
  }, [filesOffered, levelEntries, levelShells, pathLinks, tabDir, readerInbox, pathContext.projectDir]);
  const onFilesKnownRef = useRef(onFilesKnown);
  onFilesKnownRef.current = onFilesKnown;
  // The web links the Chat makes clickable, listed under the files; they open
  // through `onOpenUrl` (the Chat's own ask-then-open), so no handler, no list.
  const linksOffered = !!onOpenUrl;
  const readerLinks = useMemo(() => (linksOffered ? chatLinksOf(turns) : NO_LINKS), [turns, linksOffered]);
  // The shell commands, listed under the links newest first.
  const readerShells = useMemo(() => (levelShells.length ? [...levelShells].reverse() : NO_SHELLS), [levelShells]);
  const hasItems = readerFiles.length > 0 || readerLinks.length > 0 || readerShells.length > 0;
  useEffect(() => { onFilesKnownRef.current?.(hasItems); }, [hasItems]);
  const shownFile = filePicked ?? readerFiles[0]?.entry ?? null;

  const dockStatus = (panelShown || dockSide) && !browsed && (questionOpen ? (
    <ReaderDockStatus kind="question" draftKept={!composerEmpty} onAnswerInChat={onShowChat ? answerInChat : undefined} />
  ) : openStep ? subagentWorking && (
    <ReaderDockStatus
      kind="working"
      line={subagentModel ? t("terminal.reader.workingModel", { model: subagentModel }) : t("terminal.reader.working")}
      facts={subagentFacts}
      onStop={openStep.helper ? stopHelper : stopOpenSubagent ?? (live.working ? stop : undefined)}
    />
  ) : live.working ? (
    <ReaderDockStatus
      kind="working"
      line={workingLine}
      facts={[live.working.elapsed, live.working.tokens && t("terminal.reader.workingTokens", { count: live.working.tokens })].filter(Boolean).join(" · ")}
      hover={workingHover}
      queued={queuedPrompts.length}
      onStop={sessionStop}
    />
  ) : stopAllSubagents && (
    <ReaderDockStatus
      kind="working"
      line={t("terminal.reader.subagentsAtWork", { count: subagentsAtWork.length })}
      onStop={stopAllSubagents}
    />
  ));

  return createPortal(<>
    <ReaderSelectionMenu
      root={listRef}
      enabled={visible && ((shown && !changesOpen && !filesOpen) || sideSent)}
      onInsert={browsed ? undefined : (text) => { insertIntoReader(ptyId, text); }}
    />
    <div
      ref={regionRef}
      className={`terminal-reader ${SIGN_IN_CARD_CLASS}${browsed ? " browsing" : ""}${actionSlot ? " has-topbar" : ""}${actionSlot || scope === ASSISTANT_SCOPE ? " card-composer" : ""}${changesOpen || filesOpen ? " panel-open" : ""}${dockOpen ? " dock-open" : ""}${overviewShown ? " has-overview" : ""}`}
      hidden={!shown}
      role="region"
      aria-label={t("terminal.reader.title")}
      tabIndex={browsed ? -1 : undefined}
      onKeyDown={onRegionKey}
    >
      {browsed && !openStep && (
        <nav className="terminal-reader-subagent-bar terminal-reader-chat-bar" aria-label={t("terminal.chats.earlier")}>
          <button type="button" className="terminal-reader-subagent-nav" onClick={chatBack} aria-label={t("terminal.chats.back")} title={`${t("terminal.chats.back")} (Esc)`}>‹</button>
          <div className="terminal-reader-subagent-title">
            <small>
              {t("terminal.chats.earlierWhen", { when: chatWhen(browsed.chat.updated, use24h, t("mobile.transcript.yesterday")) })}
              {" "}<UntestedTag id="terminal.reader.chats" />
            </small>
            <strong title={browsed.chat.title}>{browsed.chat.title}</strong>
          </div>
          {chatAt.count > 1 && chatAt.index >= 0 && (
            <div className="terminal-reader-subagent-steps">
              <button type="button" className="terminal-reader-subagent-nav" disabled={chatAt.index <= 0} onClick={() => chatStep(-1)} aria-label={t("terminal.chats.newer")} title={t("terminal.chats.newer")}>‹</button>
              <span>{t("mobile.subagent.position", { index: chatAt.index + 1, count: chatAt.count })}</span>
              <button type="button" className="terminal-reader-subagent-nav" disabled={chatAt.index >= chatAt.count - 1} onClick={() => chatStep(1)} aria-label={t("terminal.chats.older")} title={t("terminal.chats.older")}>›</button>
            </div>
          )}
          <button type="button" className="terminal-reader-chat-resume" disabled={!!live.working || resumingChat} onClick={resumeChat} title={resumeLabel}>
            {t("terminal.chats.resume")}
          </button>
        </nav>
      )}
      {openStep ? (
        // Its siblings are the dock's pills: no ‹ n of m › here.
        <nav className="terminal-reader-subagent-bar" aria-label={subagentLabel}>
          <div className="terminal-reader-subagent-title">
            <small className="terminal-reader-subagent-path">
              <button type="button" className="terminal-reader-subagent-up" onClick={subagentUp} aria-label={backLabel} title={`${backLabel} (Esc)`}>{upName}</button>
              <span aria-hidden="true">/</span>
              <b>{openStep.role ?? subagentLabel}</b>
            </small>
            <strong title={openStep.task}>{openStep.task || openStep.role}</strong>
          </div>
          {subagentBarFacts && <small className="terminal-reader-subagent-facts">{subagentBarFacts}</small>}
        </nav>
      ) : null}
      {overviewShown ? (
        <ReaderOverview
          listRef={listRef} turns={turns} pending={pending}
          agents={dockAgents}
          onAgent={(agent) => pickDocked(agent, false)}
          files={readerFiles}
          onFile={openInboxEntry}
          diffs={overviewDiffs}
          onDiff={(path) => showChangesOf?.(path)}
          actions={overviewActions}
          onHide={() => setOverview(false)}
        />
      ) : overviewOffered && (
        <button type="button" className="reader-overview-open" onClick={() => setOverview(true)} title={t("terminal.reader.overviewShow")}>
          <ChevronLeftIcon />{t("mobile.chatOverview.title")}
        </button>
      )}
      {/* The stream's place; the stream itself is in `streamHost`, here or in
          the side panel (`sideSlot`). */}
      <div ref={attachAnchor} className="terminal-reader-stream-anchor" />
      {createPortal(<div className="terminal-reader-stream">
        <PathLinksContext.Provider value={pathLinks}>
        <ReaderInboxContext.Provider value={readerInbox}>
        <ReaderAnswerFilesContext.Provider value={answerFiles}>
        <div
          ref={listRef}
          className="terminal-reader-list"
          onScroll={() => { onScroll(); setPathHover(null); }}
          onClick={onPathClick}
          onPointerDown={onPathPointerDown}
          onDragStart={onPathDragStart}
          onKeyDown={onPathKey}
          onMouseOver={onPathOver}
          onMouseOut={onPathOut}
        >
          {/* The column inside the scroller, never the scroller itself: see
              `.terminal-reader-turns` (a scrolled flex box mis-hit-tests). */}
          <div className="terminal-reader-turns">
          {levelTruncated && (
            <button
              type="button"
              className="terminal-reader-earlier"
              onClick={showEarlier}
              data-prompt={cutPrompt ? pinnedPromptText(cutPrompt.text) : undefined}
              data-prompt-time={cutPromptTime}
            >
              {t("terminal.reader.earlier")}
            </button>
          )}
          {openStep ? (
            !subTranscript ? <div className="terminal-reader-empty">{t("mobile.subagent.loading")}</div>
            : !subTranscript.available ? (
              <div className="terminal-reader-empty">
                <strong>{t("mobile.subagent.missing")}</strong>
                <p>{t("mobile.subagent.missingHint")}</p>
                <button type="button" className="terminal-reader-earlier" onClick={subagentUp}>{backLabel}</button>
              </div>
            )
            : turns.length === 0 && <div className="terminal-reader-empty">{t("mobile.subagent.empty")}</div>
          ) : <>
            {!transcript?.available && (
              <div className="terminal-reader-empty">{t(readerReasonKey(transcript))}</div>
            )}
            {empty && <div className="terminal-reader-empty">{t("terminal.reader.empty")}</div>}
          </>}
          {turns.map((turn, index) => {
            if (blockAt.inside.has(index)) return null;
            const moment = chatMoment(turn.stamp);
            const block = blockAt.starts.get(index);
            return (
              <Fragment key={block ? block.key : turn.key}>
                {openers.has(index) && moment && (
                  <div className="terminal-reader-day" role="separator">
                    <span>{chatDayLabel(moment, now, dayLabels)}</span>
                  </div>
                )}
                {block ? <>
                  <WorkBlockCard
                    block={block}
                    live={!browsed && blockLive(block, turns, openStep ? subagentWorking : sessionBusy)}
                    renderText={workText}
                    renderSubject={workSubject}
                    onDiff={!openStep ? showChangesOf : undefined}
                    keys
                    onLeave={() => listRef.current?.closest(OPTION_BUTTONS_ROOT)?.querySelector<HTMLTextAreaElement>(".terminal-reader-composer textarea")?.focus()}
                    untested={<UntestedTag id="terminal.reader.workBlock" />}
                    loadOutput={loadStepOutput}
                    wholeUntested={<UntestedTag id="terminal.reader.stepFullOutput" />}
                    failedUntested={<UntestedTag id="terminal.reader.work.onlyFailed" />}
                  />
                <ReaderWorkAlbums block={block} /></> : !runs.folded.has(index) && <Turn turn={turn} onContinue={continueOffered ? onContinueFrom : undefined} onEdit={canEdit ? messageEdit.start : undefined} lead={runs.lead.get(index)} cutLabel={cutLabel} planLabel={planLabel} interruptedLabel={t("tabBar.statusInterrupted")} agentLabel={subagentLabel} answerName={openStep?.role || agentLabel} use24h={use24h} onOpenAgent={openAgent}
                  pickAsync={turn.asking && canAnswerAsync ? asyncAsk.pick : undefined}
                  asyncBusy={turn.asking && (!!asyncAsk.sending || !!answered || held)}
                  asyncSending={turn.asking && asyncAsk.sending === turn.key}
                  atWork={turn.kind === "agent" && subagentAtWork(turn, openStep ? subagentWorking : sessionBusy)}
                  restore={turn.kind === "prompt" ? checkpoints.restoreFor(turn.stamp) : undefined}
                  sentFrom={origins?.get(turn.key)?.from} phoneName={phoneNameOf(origins?.get(turn.key))} action={
                  loginOver && index === turns.length - 1 && (canLogIn || offerToken) ? (
                    <>
                      {offerToken && (
                        <button type="button" className="terminal-reader-stop" disabled={continuing || loggingIn || !!live.working || !!live.question || pending.length > 0} onClick={continueOnToken}>
                          {t("terminal.reader.continueOnToken")} <UntestedTag id="terminal.reader.continueOnToken" />
                        </button>
                      )}
                      {canLogIn && (
                        <button type="button" className="terminal-reader-stop" disabled={continuing || loggingIn || !!live.working || !!live.question || pending.length > 0} onClick={logIn}>
                          {t("mobile.signIn.open")} <UntestedTag id="terminal.reader.loginExpired" />
                        </button>
                      )}
                    </>
                  ) : undefined
                } />}
              </Fragment>
            );
          })}
          {finishedRule && (
            <div className="terminal-reader-command finished" role="status">
              <span className="terminal-reader-command-body">
                <TabStatusMark stateClass="finished" />
                <span>{finishedRule.took ? t("terminal.reader.finishedTook", { time: finishedRule.took }) : t("terminal.reader.finished")}</span>
                <UntestedTag id="terminal.reader.finished" />
              </span>
            </div>
          )}
          {unsavedReply && (
            <div className="terminal-reader-turn agent">
              <pre className="terminal-reader-unsaved-reply">{unsavedReply}</pre>
              <small className="terminal-reader-time">{t("terminal.reader.recoveredReply")}</small>
            </div>
          )}
          {!openStep && !browsed && pending.map((item) => (
            <div key={item.id} className="terminal-reader-turn user pending" data-prompt={item.text}>
              <PromptText text={item.text} unlinked />
              {/* Queued behind a busy turn: Send now sends the queue at once
                  (Claude's Ctrl+X Ctrl+S, the others' Esc); ↑ in the empty
                  composer takes it back. Both act on
                  the whole queue; every queued bubble carries them. */}
              {queuedPrompts.includes(item) && (
                <small className="terminal-reader-pending-hint">
                  {t("terminal.reader.sendNowHint")}
                  <UntestedTag id="terminal.reader.sendNowHint" />
                  <UntestedTag id="terminal.reader.queuePull" />
                </small>
              )}
              {queuedPrompts.includes(item) && (
                <div className="terminal-reader-queued-actions">
                  <button type="button" className="terminal-reader-stop" onClick={sendQueued} title={t(queueCli === "claude" ? "terminal.reader.sendNowTitleClaude" : queueCli === "codex" ? "terminal.reader.sendNowTitleCodex" : "terminal.reader.sendNowTitle")}>
                    {t("terminal.reader.sendNow")}
                  </button>
                  <button type="button" className="terminal-reader-stop" onClick={() => pullQueued.current?.()} title={t("terminal.reader.cancelEditTitle")}>
                    {t("terminal.reader.cancelEdit")}
                  </button>
                  {queueCli === "claude"
                    ? <UntestedTag id="terminal.reader.queuedActions" />
                    : <UntestedTag id="terminal.reader.queuedActionsOther" />}
                </div>
              )}
              <small className="terminal-reader-time">{t("terminal.reader.sending")}</small>
            </div>
          ))}
          <LiveQuestion
            ptyId={ptyId}
            live={browsed ? NO_LIVE : shownLive}
            subject={browsed ? null : permission}
            answered={!!answered && answered === live.signature && answeredBy === "row"}
            failure={answerFailure}
            busy={held || !!asyncAsk.sending || !!shownLive.question?.readOnly}
            onAnswer={answer}
            onType={answerText}
            onStep={step}
          />
          {strayShown && !browsed && !openStep && live.screen.length > 0 && (
            <details className="terminal-reader-stray-output">
              <summary>{t("terminal.reader.strayOutput")}</summary>
              <pre className="terminal-reader-question-context terminal-reader-stray-screen">{live.screen.join("\n")}</pre>
            </details>
          )}
          {(transcriptWriteFailed || strayShown || unrecorded) && !browsed && !openStep && (
            <div className="terminal-reader-working terminal-reader-stray" role="status">
              <span>{t(transcriptWriteFailed ? "terminal.reader.transcriptWriteFailed" : strayShown ? "terminal.reader.stray" : "terminal.reader.unrecorded")}</span>
              <button type="button" className="terminal-reader-stop" onClick={openTerminal} title={t("terminal.reader.strayOpenHint")}>
                {t("terminal.reader.strayOpen")}
              </button>
              {transcriptWriteFailed ? <UntestedTag id="terminal.reader.transcriptWriteFailed" />
                : strayShown ? <UntestedTag id="terminal.reader.stray" /> : <UntestedTag id="terminal.reader.unrecorded" />}
            </div>
          )}
          {permissionsLater && !browsed && !openStep && (
            <div className="terminal-reader-working terminal-reader-stray" role="status">
              <span>{t("terminal.reader.permissionsNextTurn")}</span>
              <UntestedTag id="terminal.reader.permissionsNextTurn" />
            </div>
          )}
          {!browsed && !openStep && lowLimits.map((warning) => (
            <div key={warning.window} className="terminal-reader-working terminal-reader-limit-warning" role="status">
              <span>{t(warning.window === "session" ? "terminal.reader.limitWarnSession" : "terminal.reader.limitWarnWeek", { percent: warning.left })}</span>
              <UntestedTag id="terminal.reader.limitWarning" />
            </div>
          ))}
          {runningShells.map((shell, index) => (
            // Keyed by the call, not its place, so one that is open stays
            // open when a shell before it returns.
            <RunningShellLine key={`${shell.at ?? ""}:${shell.command}:${runningShells.slice(0, index).filter((other) => other.at === shell.at && other.command === shell.command).length}`} shell={shell} />
          ))}
          {/* The working row and the subagents at work (`ReaderSubagentDock`),
              last in the chat and sticky at its bottom edge: right under the
              newest work block while the chat is short, pinned over the
              chat's bottom when the user scrolls up. Its slot keeps its height
              with or without a turn running, so a turn starting or ending
              never moves what the user reads. Over Chat only: under Diffs or
              Data, or with the chat in the side panel, the dock status line
              and the top bar's menus stand for it. */}
          {!panelShown && !sideSent && <div className="terminal-reader-agent-dock-slot"><ReaderSubagentDock
            working={openStep ? !browsed && subagentWorking && (
              <div className="terminal-reader-working terminal-reader-agent-dock-working" role="status">
                <span className="terminal-reader-working-dots" aria-hidden="true"><i /><i /><i /></span>
                <span>{subagentModel ? t("terminal.reader.workingModel", { model: subagentModel }) : t("terminal.reader.working")}</span>
                {subagentFacts && <small>{subagentFacts} <UntestedTag id="terminal.reader.subagentWorkingFacts" /></small>}
                <UntestedTag id="terminal.reader.subagentWorking" />
                {/* OpenCode stops the one subagent through its Subagents panel.
                    Elsewhere Esc stops the session's turn: nothing to stop while
                    only a background subagent works on. */}
                {openHelper ? (
                  <>
                    <button type="button" className="terminal-reader-stop" onClick={stopHelper} title={t("tabHelper.stopHint")}>
                      {t("terminal.reader.stop")}
                    </button>
                    <button type="button" className="terminal-reader-stop" onClick={() => useTabHelpersStore.getState().view(openHelper.id)} title={t("tabHelper.terminalHint")}>
                      {t("tabHelper.terminal")}
                    </button>
                    <button type="button" className="terminal-reader-stop" onClick={() => void endTabHelper(openHelper.id).catch(() => {})} title={t("tabHelper.endHint")}>
                      {t("tabHelper.end")}
                    </button>
                    <UntestedTag id="tabs.mcp.helperDock" />
                  </>
                ) : openStep.helper ? null : stopOpenSubagent ? (
                  <button type="button" className="terminal-reader-stop" onClick={stopOpenSubagent} disabled={subagentStopping} title={t("terminal.reader.subagentStopHint")}>
                    {subagentStopping ? t("terminal.reader.subagentStopping") : t("terminal.reader.stop")}
                    <UntestedTag id="terminal.reader.openCodeSubagentStop" />
                  </button>
                ) : live.working && (
                  <button type="button" className="terminal-reader-stop" onClick={stop} title={t("terminal.reader.stopHint")}>
                    {t("terminal.reader.stop")}
                  </button>
                )}
                {subagentStopNote}
              </div>
            ) : !browsed && !live.working && stopAllSubagents ? (
              <div className="terminal-reader-working terminal-reader-agent-dock-working" role="status">
                <span className="terminal-reader-working-dots" aria-hidden="true"><i /><i /><i /></span>
                <span>{t("terminal.reader.subagentsAtWork", { count: subagentsAtWork.length })}</span>
                <button type="button" className="terminal-reader-stop" onClick={stopAllSubagents} disabled={subagentStopping} title={t("terminal.reader.stopAllSubagentsHint")}>
                  {subagentStopping ? t("terminal.reader.subagentStopping") : t("terminal.reader.stopAllSubagents")}
                </button>
                <UntestedTag id="terminal.reader.openCodeSubagentStop" />
                {subagentStopNote}
              </div>
            ) : !browsed && live.working && (
              <div className="terminal-reader-working terminal-reader-agent-dock-working" role="status" title={workingHover}>
                <span className="terminal-reader-working-dots" aria-hidden="true"><i /><i /><i /></span>
                <span>{workingLine}</span>
                {workingHover && <UntestedTag id="terminal.reader.workingHover" />}
                {(live.working.elapsed || live.working.tokens) && (
                  <small>{[live.working.elapsed, live.working.tokens && t("terminal.reader.workingTokens", { count: live.working.tokens })].filter(Boolean).join(" · ")}</small>
                )}
                <button
                  type="button"
                  className="terminal-reader-stop"
                  onClick={sessionStop}
                  disabled={subagentStopping}
                  title={t(subagentsAtWork.length > 0 ? "terminal.reader.stopWithSubagentsHint" : "terminal.reader.stopHint")}
                >
                  {subagentStopping ? t("terminal.reader.subagentStopping") : t("terminal.reader.stop")}
                </button>
                {subagentStopNote}
              </div>
            )}
            agents={dockAgents}
            phases={dockPhases}
            earlier={openStep ? 0 : agentsEarlier}
            active={visible && shown}
            listOpen={subagentListOpen}
            onListOpen={setSubagentListOpen}
            listId={subagentListId}
            onPick={pickDocked}
            onEarlier={showEarlier}
            main={openStep ? { label: upName, title: backLabel, onUp: subagentUp } : undefined}
          /></div>}
          </div>
        </div>
        </ReaderAnswerFilesContext.Provider>
        </ReaderInboxContext.Provider>
        </PathLinksContext.Provider>
        {visible && ((shown && !panelShown) || sideSent) && <ReaderEventRail
          listRef={listRef} turns={turns} blocks={blocks} links={pathLinks} inbox={readerInbox}
          projectDir={pathContext.projectDir} tabDir={tabDir} use24h={use24h}
          onFile={openInboxEntry} onDiff={diffsOffered ? showChangesOf : undefined} onLink={onOpenUrl}
        />}
        <PathLinkHint hover={visible ? pathHover : null} />
        {artifact && <ReaderArtifactDialog target={artifact.target} request={artifact.request} onClose={() => setArtifact(null)} />}
        {!openStep && pinnedPrompt && (
          <button
            type="button"
            className="terminal-reader-turn user terminal-reader-pinned-prompt"
            aria-label={t("mobile.focus.lastPrompt")}
            title={t("mobile.focus.lastPrompt")}
            onClick={() => pinnedPromptEl.current?.scrollIntoView({ block: "start", behavior: "smooth" })}
          >
            <span className="terminal-reader-pinned-prompt-text">{pinnedPrompt}</span>
            {pinnedTime && <small className="terminal-reader-time">{pinnedTime}</small>}
            <UntestedTag id="terminal.reader.pinnedPrompt" />
          </button>
        )}
      </div>, streamHost)}
      {/* Diffs or Data in place of the chat, which `.panel-open` hides without
          unmounting it: inside the Reader, so the composer under them is the
          same one. Beside the stream, never in it: none of the chat's
          providers wraps the panels. */}
      {changesOpen && shown && tab && (
        <TerminalReaderChanges
          scope={scope}
          ptyId={ptyId}
          tab={tab}
          cwd={cwd}
          visible={visible}
          subagent={subToken}
          subagentTitle={openStep ? openStep.task || openStep.role : undefined}
          chat={chatId}
          chatTitle={browsed?.chat.title}
          steerId={ptyId}
          pick={changesPick}
          onClose={() => onShowChat?.()}
        />
      )}
      {filesOpen && shown && (
        <MarkupHostTabContext.Provider value={ptyId}>
        <TerminalReaderFiles
          tabKey={tabKey}
          files={readerFiles}
          diffs={overviewDiffs}
          onDiff={diffsOffered ? (path) => showChangesOf?.(path) : undefined}
          links={readerLinks}
          shells={readerShells}
          onOpenLink={onOpenUrl}
          use24h={use24h}
          picked={shownFile}
          projectId={projectId}
          projectDir={pathContext.projectDir || tabDir}
          hostFiles={!!remoteHost}
          disabled={pathContext.disabled}
          visible={visible}
          scopeNote={openStep ? t("terminal.changes.subagent", { name: openStep.task || openStep.role || "" })
            : browsed ? t("terminal.changes.chat", { name: browsed.chat.title ?? "" }) : undefined}
          onPick={setFilePicked}
          onOpenTab={openFileAsTab}
          steerId={ptyId}
          onClose={() => onShowChat?.()}
        />
        </MarkupHostTabContext.Provider>
      )}
      {/* The dock's place; the dock itself is in `dockHost`, here or under
          the chat in the side panel (`dockSide`). */}
      <div ref={attachDockAnchor} className="terminal-reader-dock-anchor" />
      {createPortal(<>
      {/* Under a panel, or under the chat in the side panel (Terminal too), one
          line on what the chat would show: the agent at work (Chat's working
          row) or asking. A question outranks work. With the chat in the side
          panel the question is answered in it. */}
      {!(sideSent && questionOpen) && dockStatus}
      {/* The dock: no box of its own (`display: contents`), only where a press
          or focus inside it engages it (`engageDock`). */}
      <div className="terminal-reader-dock" onPointerDown={engageDock} onClick={engageDock} onFocus={engageDock} onBlur={leaveDock}>
      {browsed ? (
        <div className="terminal-reader-chat-foot" role="note">
          <span>{t("terminal.chats.readOnly")}</span>
          <button type="button" className="terminal-reader-earlier" onClick={chatBack}>{t("terminal.chats.back")}</button>
          <button type="button" className="terminal-reader-chat-resume" disabled={!!live.working || resumingChat} onClick={resumeChat} title={resumeLabel}>
            {t("terminal.chats.resumeHere")}
          </button>
        </div>
      ) : <ReaderComposer
        key={JSON.stringify([scope, tabKey])}
        scope={scope}
        tabKey={tabKey}
        tabRef={tabRef}
        cwd={cwd}
        remoteHost={remoteHost}
        ptyId={ptyId}
        cli={agentFamily(agentLabel)}
        subagent={openStep && !openStep.helper && isClaudeCommand(tab?.cmd) && !inWorkflow(subagentPath) ? openStep : undefined}
        helperOpen={openStep?.helper ? { id: openHelper?.id } : undefined}
        history={history}
        queued={queuedPrompts}
        focused={focused}
        visible={visible && (shown || dockSide)}
        docked={dockUnder}
        beside={dockSide}
        resting={dockUnder && !dockOpen}
        onBusy={setComposerBusy}
        steering={steering}
        questionOpen={questionOpen}
        inputBlocked={inputBlocked}
        suggestion={shownSuggestion}
        suggestionLocal={!shownLive.suggestion && !!shownSuggestion}
        suggestionModel={localSuggestion.model}
        onDraftEmpty={setComposerEmpty}
        chipSlot={actionSlot || scope === ASSISTANT_SCOPE ? null : chipSlot}
        actionSlot={actionSlot}
        voiceLoop={voiceLoop}
        onEscape={statusOpen ? closeStatus : openStep ? subagentUp : pressEscape}
        onStatus={requestStatus}
        onPulled={dropPending}
        pullRef={pullQueued}
        takeBackRef={takeBackRef}
        edit={messageEdit}
      />}
      {/* Under the message box. No facts row in a Tabby chat: the view's own model dropdown says enough. */}
      {tab && !browsed && scope !== ASSISTANT_SCOPE && (
        <TerminalReaderFacts
          tab={tab}
          ptyId={ptyId}
          agentLabel={agentLabel}
          live={live}
          modelTag={modelTag}
          usage={transcript?.available && !sinceClear ? transcript.usage : undefined}
          contextCard={transcript?.available && !sinceClear ? transcript.contextCard : undefined}
          visible={visible}
          canReadPermissions={visible && focused && composerEmpty && !tabBusy && pending.length === 0}
          path={hostDir ?? tabDir}
          effort={seenEffort}
          onEffortPicked={setSeenEffort}
          typeKeys={typeIntoPane}
          onPicking={setPicking}
          statusOpen={statusOpen}
          statusRequest={statusRequest}
          onStatusRequest={requestStatus}
          onStatusClose={closeStatus}
          chipSlot={setChipSlot}
        />
      )}
      </div>
      </>, dockHost)}
    </div>
    {/* The conversation's menus only over Diffs or Data (`toolbarMenus`):
        over Chat the dock stands for them, and in Terminal the transcript and
        the live screen are not read, so they would go stale. */}
    {toolbarMenus && navigationSlot && shown && createPortal(<>
      {subagentsMenu}
      {workspacesMenu}
    </>, navigationSlot)}
    {checkpoints.dialog}
    {continueFrom && tab && <CliHandoffDialog scope={scope} tab={tab} cwd={tab.cwd || cwd || ""} from={continueFrom} onClose={() => setContinueFrom(null)} />}
  </>, host);
}
