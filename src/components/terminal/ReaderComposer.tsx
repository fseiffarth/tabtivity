import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type MutableRefObject, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useI18nStore, useT, type Language, type TranslationKey } from "../../lib/i18n";
import { usePromptComplete } from "../../lib/agents/nextPrompt";
import { isAiOffRefusal } from "../../lib/aiSwitch";
import type { SentPrompt } from "../../lib/agents/sentPrompts";
import { replaceDictated } from "../../lib/voice/provisionalDraft";
import { readerDraft, setReaderDraft } from "../../lib/agents/readerDrafts";
import { DraftUndo, caretAfterSwap } from "../../lib/agents/draftUndo";
import { actionMatches } from "../../lib/shortcuts/shortcuts";
import { useShortcutOverrides } from "../../lib/shortcuts/shortcutHint";
import { clearAgentTab, ledDraft, sendSteeringPrompt, type SteeringAgentCommand } from "../../lib/shortcuts/steeringAgent";
import { isNewConversationCommand } from "../../lib/agents/typedClear";
import { AgentDialogOpenError, SessionPickerOpenError, submitScheduledAgentMessage } from "../../lib/agents/scheduledAgentInput";
import type { LostReason } from "../../lib/agents/submitLanding";
import { agentFamily, agentInputWrites } from "../../../shared/agentComposer";
import { writeAppInput } from "../../lib/terminal/terminalInput";
import { terminalFor } from "../../lib/terminal/terminalRegistry";
import { noteUserInput, useActivityStore } from "../../stores/activity";
import { typePaneKeys } from "../../lib/agents/paneKeys";
import { noteInputFrom } from "../../lib/agents/inputFrom";
import { noteTabMessagesHumanInput } from "../../lib/window/tabsMcp";
import { registerReaderComposer } from "../../lib/agents/readerSteering";
import { agentTabLabel } from "../../stores/agents/agentModels";
import { useKeyboardSteeringStore, type SteeringBaseLevel } from "../../stores/keyboardSteering";
import type { TabEntry } from "../../stores/tabs";
import { ASSISTANT_SCOPE } from "../../lib/assistant";
import { replaceAssistantChat } from "../../stores/assistantScope";
import { FloatingBanners } from "../common/FloatingBanners";
import { STATUS_AGENTS, type ReaderPanel } from "./TerminalReaderStatus";
import { CONTEXT_AGENTS } from "./TerminalReaderContext";
import { useCheckpointNow } from "./ReaderCheckpoints";
import { RESUME_ERROR } from "./TerminalReaderChats";
import { chatsOffered, findResumeTarget, resumeAgentChat, useReaderChatsStore, withResumeRow } from "../../lib/agents/agentChats";
import { resumeCommandOf } from "../../../shared/resumeCommand";
import { UntestedTag } from "../common/UntestedTag";
import { SuggestionSourceChip } from "./SuggestionSourceChip";
import { PromptGhost } from "./PromptGhost";
import { EditingMessageBar } from "./ReaderTurnMarks";
import type { MessageEdit } from "../../../mobile-web/src/terminal/rewind/edit";
import { bufferRows, sendToSubagent, viewSession, type SubagentSendFailure } from "../../../mobile-web/src/terminal/subagentInput";
import { pullQueuedPrompts, queueFamily, queuedHintShown, takenPrompts } from "../../../mobile-web/src/terminal/queuePull";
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
import { useSettingsStore } from "../../stores/settings";
import type { VoicePick, VoicePickResult } from "../../../shared/handsFree";
import { sanitizeVoiceTranscript, spokenSend } from "../../../shared/voice";
import { insertIntoReader, onReaderInsert, pasteIntoAgentBox, spliceSpaced } from "../../lib/terminal/terminalDrop";
import type { TranscriptTurn } from "../../../mobile-web/src/terminal/transcriptTurns";
import { focusQuestionOption, OPTION_BUTTONS_ROOT } from "./ReaderQuestions";

/** How long a spoken edit's note ("Removed …") stays on the voice line. */
const EDIT_NOTE_MS = 4_000;

/** How long the agent's question must stay gone before a prompt that waited
 * on it is typed: a question with several steps redraws between them. */
const QUESTION_GONE_MS = 1_500;
const ENCODER = new TextEncoder();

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
export interface ReaderVoiceLoop {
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

/** The `/` menu's `/resume` row is the Resume menu's (`resumeFromComposer`). */
const RESUME_ROW_FLAGS: readonly SlashRowFlag[] = [{ line: "/resume", untested: "terminal.reader.slashResume" }];

export function ReaderComposer({ scope, tabKey, tabRef, cwd, remoteHost, ptyId, cli, subagent, helperOpen, history, queued, focused, visible, docked, beside = false, resting, onBusy, steering, questionOpen, inputBlocked, suggestion, suggestionLocal = false, suggestionModel = "", onDraftEmpty, chipSlot, actionSlot, voiceLoop, onEscape, onStatus, onPulled, pullRef, takeBackRef, edit }: {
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
