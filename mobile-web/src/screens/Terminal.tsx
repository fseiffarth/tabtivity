import { ChevronLeftIcon, CloseIcon } from "../glyphs";
import { useT, type TranslationKey } from "../../../src/lib/i18n";
import { HintQueue, type HintKey } from "../components/HintMessage";
import { RunningShells, shownShells } from "../components/RunningShells";
import { editOffered, useMessageEdit } from "../terminal/rewind/edit";
import { ArtifactSheet } from "../components/ArtifactSheet";
import { useChatLinks } from "../components/LinkSheet";
import { ChatLinksIndex } from "../components/ChatLinksIndex";
import { ChatShellsIndex, shellHistory } from "../components/ChatShellsIndex";
import { chatLinksOf } from "../terminal/chatLinks";
import { OptionSheet } from "../components/OptionSheet";
import { ConfirmSheet } from "../components/ConfirmSheet";
import { SpeechLangSheet } from "../components/SpeechLangPicker";
import { type MarkupBack } from "../components/OutboxViewer";
import { SentFileHold, SentFilesIndex } from "../components/SentFilesIndex";
import { useScopeKind } from "../scopeKind";
import { LampButton, TabRowGlyph } from "../components/lantern/LampButton";
import { LampStrip, useStripTabs } from "../components/lantern/LampStrip";
import { DockedCard } from "../components/DockedCard";
import { ChatTabsRail } from "../components/ChatTabsRail";
import { ChatOverview } from "../components/ChatOverview";
import { SubagentIndexGroups } from "../components/SubagentIndexGroups";
import { rememberedTranscript } from "../screenCache";
import {
  type Dispatch, type SetStateAction, useCallback, useEffect, useLayoutEffect, useMemo, useRef,
  useState,
} from "react";
import "@xterm/xterm/css/xterm.css";
import { type OutboxFile, type SessionTranscript, type TranscriptEntry, type TabRow } from "../api";
import { readDraft } from "../drafts";
import { writeTerminalView, type TerminalViewChoice } from "../prefs";
import { readableText, type ReadableLine } from "../terminal/readableScreen";
import { type HistoryChunk } from "../terminal/readableHistory";
import { type TerminalControl } from "../terminal/protocol";
import { inputFrameStart, sessionStatus } from "../terminal/statusLine";
import { shownContextLeft } from "../terminal/contextMeter";
import { installFocusSwipe } from "../terminal/focusSwipe";
import { selectionReaches } from "../textSelection";
import { pressHintShown } from "../terminal/selectPrompt";
import { agentFamily } from "../terminal/composer";
import { CommitFiles } from "./CommitFiles";
import { agentWork } from "../terminal/agentBusy";
import { useTapOutside } from "../tapOutside";
import { chatMoment, chatTime } from "../terminal/chatTimes";
import { pinnedPromptText, transcriptTurns } from "../terminal/transcriptTurns";
import { isPermissionDialog, permissionSubject } from "../terminal/permissionSubject";
import { splitByWork, workingModelName, type SubagentStep } from "../terminal/subagents";
import { MAX_PENDING, pendingPrompt, withPending, type PendingPrompt } from "../terminal/pendingPrompts";
import { afterClear, type ClearMark } from "../terminal/clearedSession";
import { readHeld } from "../terminal/heldPrompts";
import { StatusSheet } from "./StatusSheet";
import { isUntested } from "../../../src/lib/untested";
import { ChatChanges } from "../components/ChatChanges";
import { TerminalMirror } from "../components/TerminalMirror";
import { EMPTY_MIRROR, type MirrorView } from "../terminal/terminalMirror";
import { readSlashCommands, slashCli } from "../slashCommands";
import {
  speechRecognitionSupported, DICTATION_START, fieldWithProvisional, type DictationProgress,
} from "../voiceInput";
import { type DictationSession } from "../voiceSession";
import { usePenWriting } from "../penWriting";
import { speechOutputSupported } from "../speechOutput";
import { useComposerUploads, useComposerSend, useComposerTools, type ComposerEdit } from "./terminal/useComposer";
import { useResumeSheet } from "./terminal/useResumeSheet";
import { ResumeSheet } from "./ResumeSheet";
import { resumeAgentOf } from "../terminal/resumeChats";
import { useTerminalViewport, useTerminalSocket } from "./terminal/useTerminalSocket";
import { fitStyle, type ViewportFit } from "../terminal/viewportFit";
import { useReadableFollow, useEarlierOutput } from "./terminal/useReadableView";
import { useSessionTranscript, useSessionEntries, useSubagentReader, useReadAloud } from "./terminal/useSessionChat";
import { useOutboxPoll, useOutboxViewers } from "./terminal/useOutbox";
import { useSignInPageWalk } from "./terminal/useSignInPageWalk";
import { useLiveQuestion } from "./terminal/useLiveQuestion";
import { useAsyncAsk } from "./terminal/useAsyncAsk";
import { useVoiceInput, type StartVoiceOptions } from "./terminal/useVoiceInput";
import { useTabbyGate } from "./terminal/useTabbyGate";
import { useTerminalSteering } from "./terminal/useTerminalSteering";
import { useHandsFree } from "./terminal/useHandsFree";
import { useVoiceNav } from "./terminal/useVoiceNav";
import { useVoiceLanding } from "./terminal/useVoiceLanding";
import { type SendGuard } from "../../../shared/handsFree";
import { queueFamily, queuedHintShown } from "../terminal/queuePull";
import { TranscriptTurns } from "./terminal/TranscriptTurns";
import { initialView, viewAgentOf } from "./terminal/terminalViews";
import { useLocationSheet, useWorktreeSheet } from "./terminal/useAgentMoves";
import { useAssistantSheet } from "./terminal/useAssistantSheet";
import { useModeSheet } from "./terminal/useModeSheet";
import { ModelSheet, useModelChip, useModelSheet } from "./terminal/useModelSheet";
import { useAttachments } from "./terminal/useAttachments";
import { SessionFacts, useSessionLimits } from "./terminal/SessionFacts";
import { SignInFailure, SignInNotices, SignInPanel, useSignInActions, useSignInState } from "./terminal/useSignIn";
import { usePromptSuggestions } from "./terminal/usePromptSuggestions";
import { useScreenQuestion } from "./terminal/useScreenQuestion";
import { usePaneLayout, useProjectDetail, useProjectPane } from "./terminal/useProjectPane";
import { ChatViewers, ProjectFilesLayer } from "./terminal/ChatViewers";
import { MarkupNotices } from "./terminal/MarkupNotices";
import { useChatFiles } from "./terminal/useChatFiles";
import { useAskedMarkup, useChatMarkup, useMarkupFor } from "./terminal/useChatMarkup";
import { FocusMenu } from "./terminal/FocusMenu";
import { HeaderPills, HeaderTitle, ListToggle, ViewSwitch } from "./terminal/TerminalHeader";
import { useHeaderLamp } from "./terminal/useHeaderLamp";
import { useQueueMoves } from "./terminal/useQueueMoves";
import { useSpeechPrefs } from "./terminal/useSpeechPrefs";
import { EmptyChat, LiveQuestionCard, QueuedTurns, ScreenReading, UnreadQuestion, WorkingRow } from "./terminal/SessionChat";
import { SubagentChat } from "./terminal/SubagentChat";
import { PinnedPrompt, usePinnedPrompt } from "./terminal/usePinnedPrompt";
import { ComposerAttachments, ComposerNotes, VoiceNotes } from "./terminal/ComposerNotes";
import { AgentTools, DictateButton, DraftField, KeyRow, SecretField, SendButton, SlashMenu } from "./terminal/ComposerParts";
import {
  type VoiceNote, TRANSCRIPT_STEP, type InboxUpload, liftedDraft, withAttachments,
} from "./terminal/terminalShared";

/** How long the screen must show an idle input box before the status a tab was
 * opened with is dropped: past the repaint gap between two busy rows. */
const OPENED_STATUS_SETTLE = 1_500;
const NO_ENTRIES: TranscriptEntry[] = [];

/** An agent chat's tips, in the order they come (`HintQueue`). */
const CHAT_TIPS: readonly HintKey[] = ["statusModel", "composerAttach", "composerKeys", "composerPlanGoal", "composerClear", "composerCommit", "composerMic", "statusLamp", "statusMode", "statusWorktree", "sendHold", "chatMenu", "sentFiles", "fileHold", "markup", "pdfBlackOut", "codeCopy", "resumeChat", "handsFree", "voiceNavigate", "chatSwipe"];
const TABBY_TIPS: readonly HintKey[] = ["sendHold", "chatMenu", "chatSwipe"];

/** `pickModel`: the tab card's model was tapped, so the session opens with its
 * model picker already up — once, as soon as the session has drawn.
 * `subagent`: one was picked off the tab card's subagent list, so the session
 * opens in Focus on that subagent's own conversation. */
export function Terminal({ tab, project: projectOfTab, back, pickModel = false, subagent, signInTab: openedToSignIn = false, openTab, openProject, switchProject, splitList, markupBack }: {
  tab: TabRow;
  /** The project the tab belongs to, for the files drawer a swipe from the
   * left of the output opens (`ProjectFiles`). */
  project?: string;
  back: () => void;
  pickModel?: boolean;
  subagent?: SubagentStep;
  /** The tab exists only to sign its CLI in (`src/lib/agents/signInLaunch.ts`):
   * the sign-in sheet is up from the start. The row says so too
   * (`TabRow.sign_in`), for a sign-in tab reached any other way. */
  signInTab?: boolean;
  /** Shows another tab of the same project in place of this one. */
  openTab?: (tab: TabRow, opts?: { signIn?: boolean; markupBack?: MarkupBack; project?: string }) => void;
  /** Shows a project's screen (spoken navigation to a project with no agent tab). */
  openProject?: (id: string) => void;
  /** Opens the project wheel (`ProjectWheel`): the project's name under the
   * tab's is the way to it that shows. */
  switchProject?: () => void;
  /** Lantern in landscape: Home's list beside this chat, which the header
   * folds away and brings back. It is the way between tabs there, so the
   * chat has no rail of them, folded or not. */
  splitList?: { hidden: boolean; toggle: () => void };
  /** Opened from a markup view's Open tab: that view, marking, is kept here
   * tucked away under the bar over the composer, which brings it back. */
  markupBack?: MarkupBack;
}) {
  // From the tab list, or after the PWA reloaded on the way back from the
  // sign-in page, only the row knows — and without it the sheet lost its
  // retry, its other way in and the Done that closes the tab.
  const signInTab = openedToSignIn || tab.sign_in === true;
  /** A vendor cloud session (`TabRow.cloud`): its CLI may only print the
   * session's link and exit, so there is no local session to wait for. */
  const cloudTab = tab.cloud === true;
  const t = useT();
  /** A chat of the assistant scope: it has no project folder behind it, so
   * the affordances that reach one are gone — the files drawer, the outbox,
   * Commit and Mark up. The composer's **+** stays: its files land in the
   * chat's own folder (the sidecar's `drop_box`), as a desktop drop does. */
  const bare = useScopeKind(projectOfTab) === "assistant";
  const project = bare ? undefined : projectOfTab;
  const host = useRef<HTMLDivElement>(null);
  const wideHint = useRef<HTMLDivElement>(null);
  // The floating notices' height, published on the view as
  // `--float-notices-h`: the chat keeps that much room at its end and the
  // jump button rides above them, so a notice never hides the newest line.
  const floatObserver = useRef<ResizeObserver | null>(null);
  const floatNotices = useCallback((el: HTMLDivElement | null) => {
    floatObserver.current?.disconnect();
    floatObserver.current = null;
    const body = el?.parentElement;
    if (!el || !body || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => body.style.setProperty("--float-notices-h", `${el.offsetHeight}px`));
    observer.observe(el);
    floatObserver.current = observer;
  }, []);
  const readableHost = useRef<HTMLElement>(null);
  /** The latest `back`, for the swipe listener that outlives a render. */
  const backRef = useRef(back);
  backRef.current = back;
  const composerInput = useRef<HTMLTextAreaElement>(null);
  /** A pen writes here: the composer opens a few lines tall, so the system's
   * handwriting-to-text (iPad Scribble) has room to write in. */
  const penWriting = usePenWriting();
  /** Re-reads the emulated screen on demand — used when Focus is opened, so the
   * reading view is current instead of waiting for the next output byte. */
  const refreshReadable = useRef<() => void>(() => {});
  /** Hands bytes to the socket. `prompt` tags the frame with the pending
   * bubble it belongs to, so a lost frame marks that bubble and not the
   * composer's generic notice. */
  const write = useRef<(value: string, prompt?: number) => boolean>(() => false);
  /** Hands a control frame to the socket; false when none is open. */
  const sendControl = useRef<(frame: TerminalControl) => boolean>(() => false);
  /** This socket's bridge takes `send_now` (its `features`). */
  const [sendNowReady, setSendNowReady] = useState(false);
  /** A `send_now` is out and not answered yet. */
  const sendNowAsking = useRef(false);
  /** What a `send_now` answer does, as the latest render has it. */
  const sendNowAnswer = useRef<(sent: boolean) => void>(() => {});
  const recognition = useRef<DictationSession>();
  const dictateButton = useRef<HTMLButtonElement>(null);
  const connectedRef = useRef(false);
  const voiceRequest = useRef(0);
  const voiceProgress = useRef<DictationProgress>(DICTATION_START);
  /** Hands-free (`focusHandsFree`): the send guard the dictation feeds, and
   * whether the recognizer holds words it has not settled yet. */
  const sendGuard = useRef<SendGuard>();
  const voiceOpen = useRef(false);
  /** The user stopped the mic: what it still settles is plain dictation. */
  const voiceStopping = useRef(false);
  /** The utterance layer's settle timer (`useVoiceInput`): an ended dictation
   * (`endDictation`) takes it back, so it never settles a dead mic's words. */
  const settleTimer = useRef(0);
  const copiedTimer = useRef<number>();
  const sendTimers = useRef<number[]>([]);
  /** When this screen last sent a slash command, and last drew output from
   * the pane: what `sendAgentText` waits on before typing after a command. */
  const commandSentAt = useRef(0);
  const lastOutputAt = useRef(0);
  /** Messages waiting for a command to settle, in the order they were sent. */
  const settleQueue = useRef<{ writes: string[]; prompt?: number; settles: boolean }[]>([]);
  /** Whether the attached pane has bracketed paste on right now. xterm tracks
   * the mode from the same stream it renders, and tmux forwards the pane's
   * DECSET 2004 to every client, so the phone knows what the agent supports
   * without asking the desktop. */
  const bracketedPaste = useRef<() => boolean>(() => false);
  /** The bottom rows of the attached screen as drawn: Claude's agent list
   * is walked by them (`subagentInput`). */
  const screenRows = useRef<() => string[]>(() => []);
  /** The attached screen's rows, the viewport only: whether OpenCode has a
   * dialog up over its composer (`openCodeDialogCloseKeys`). */
  const viewportRows = useRef<() => string[]>(() => []);
  /** The attached screen read this moment; `liveScreen` is its last frame. */
  const screenNow = useRef<() => ReadableLine[]>(() => []);
  /** Where the screen is pinned while the keyboard comes and goes (`viewportFit`). */
  const [viewportFit, setViewportFit] = useState<ViewportFit>();
  const [connected, setConnected] = useState(false);
  const [stoppedReason, setStoppedReason] = useState("");
  // The desktop's AI switch is off: the bridge acked what was typed but
  // dropped it (`ai_off` event). Said for a few seconds after each drop.
  const [aiOffAt, setAiOffAt] = useState(0);
  // The switch as the terminal socket reports it (`ai_switch`, `ai_off`):
  // while off an agent tab's composer keeps its draft instead of sending.
  const [aiOff, setAiOff] = useState(false);
  const aiOffRef = useRef(false);
  aiOffRef.current = aiOff;
  useEffect(() => {
    if (!aiOffAt) return;
    const id = window.setTimeout(() => setAiOffAt(0), 6000);
    return () => window.clearTimeout(id);
  }, [aiOffAt]);
  const [altScreen, setAltScreen] = useState(false);
  /** Terminal view's session at the phone's width (`terminalMirror.ts`), built
   * only while `mirrorShown` says Terminal view is on screen. */
  const [mirror, setMirror] = useState<MirrorView>(EMPTY_MIRROR);
  const mirrorShown = useRef(false);
  /** The alternate screen's visible frame, on an agent tab. It is not session
   * output — it is repainted whole and has no scrollback behind it — so it
   * reaches neither the reading view nor the history; it is read for the two
   * facts only the live screen carries: the choice the session is waiting on,
   * and whether its turn is still running. */
  const [altFrame, setAltFrame] = useState<ReadableLine[]>([]);
  const [ctrl, setCtrl] = useState(false);
  /** The Ctrl / Esc / Tab … key row under the composer, folded away until
   * the composer's keys button opens it. Folding it drops a held Ctrl, which
   * would otherwise wait unseen on the next key. */
  const [keysShown, setKeysShown] = useState(false);
  const toggleKeys = () => {
    if (keysShown) setCtrl(false);
    setKeysShown(!keysShown);
  };
  const [sendFailed, setSendFailed] = useState(false);
  /** `initialView`: the reader's choice for this agent, else Focus on an
   * agent tab and Terminal on a shell. */
  // A subagent picked off the card is read in Focus, whatever the reader's
  // choice — without making it their choice.
  const subagentTab = useRef(subagent && tab.kind === "agent" ? tab.id : null);
  const [view, setView] = useState<TerminalViewChoice>(() => subagentTab.current === tab.id ? "focus" : initialView(tab));
  const chooseView = (next: TerminalViewChoice) => {
    setView(next);
    writeTerminalView(viewAgentOf(tab), next);
  };
  /** The composer's text, restored from the phone's own store (`drafts.ts`):
   * leaving for the tab list unmounts this screen and the phone cold-starts the
   * PWA whenever it likes, and a message half-typed on the way to the desk was
   * gone by the time the reader came back to finish it. */
  const [draft, setDraft] = useState(() => liftedDraft(readDraft(tab.id)).text);
  /** The draft as it stands, for the two writers below — neither of them may
   * re-subscribe per keystroke. */
  const draftRef = useRef(draft);
  draftRef.current = draft;
  /** What dictation has heard: the "Heard:" line, and the provisional words
   * the composer shows after the draft while they are still being guessed at
   * (`interim`). The provisional words are never part of `draft`: the next
   * reading replaces them, the final one commits them, and a send, clear or
   * edit of the field drops them. */
  const [voiceHeard, setVoiceHeard] = useState({ preview: "", interim: "" });
  const voicePreview = voiceHeard.preview;
  /** A new "Heard:" line (or none) drops the provisional words too: every
   * place that clears the line — a send, the ✕, a spoken edit, a new mic —
   * is one where the guess must not stay in the field. */
  const setVoicePreview: Dispatch<SetStateAction<string>> = (next) => setVoiceHeard((heard) => ({
    preview: typeof next === "function" ? next(heard.preview) : next, interim: "",
  }));
  const setVoiceInterim = (interim: string) => setVoiceHeard((heard) => (heard.interim === interim ? heard : { ...heard, interim }));
  /** The composer field: the draft, then the provisional words. A send takes
   * what the field shows. */
  const fieldDraft = fieldWithProvisional(draft, voiceHeard.interim);
  /** The files beside the composer (`uploads` below), for the same writers. */
  const uploadsRef = useRef<InboxUpload[]>([]);
  /** A held prompt being rewritten in the composer (`startEdit`), by its
   * pending id, with the draft it pushed aside. The composer's text is then
   * the prompt's, not the tab's draft: the draft store keeps `before`. */
  const [editing, setEditing] = useState<ComposerEdit | null>(null);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  /** Claude's prompt suggestion (`promptSuggestion` below) once it has been
   * put into the field: `offered` is the one already dealt with, so a field
   * the reader emptied is not filled again; `filled` is the text while the
   * draft is still exactly it, which is no draft of the reader's. */
  const suggestionRef = useRef({ offered: "", filled: "" });
  /** What the draft store keeps for this tab: never a held prompt's words
   * mid-edit, which a later Send would otherwise deliver a second time, and
   * never a suggestion the reader has not touched — it is stale by the time
   * the tab is opened again. */
  const savedDraft = () => editingRef.current?.before
    ?? withAttachments(suggestionRef.current.filled && draftRef.current === suggestionRef.current.filled ? "" : draftRef.current, uploadsRef.current);
  /** An edit is on its way to the desktop. */
  const [editSending, setEditSending] = useState(false);
  /** The composer grows with its draft, line by line, up to the CSS
   * max-height, then scrolls; an emptied draft drops it back to one line. */
  useLayoutEffect(() => {
    const input = composerInput.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight}px`;
  }, [fieldDraft]);
  const [lines, setLines] = useState<ReadableLine[]>([]);
  const [clipped, setClipped] = useState(false);
  /** The screen the live readers look at: the scrollback's tail, or — while a
   * fullscreen agent draws on the alternate screen — the frame it is holding.
   * Everything read off the screen rather than out of the stored session (the
   * status facts, the model picker, the question waiting on the reader,
   * whether the turn is still running) reads this. The reading view and the
   * history never do: an alternate screen has no scrollback to grow them
   * from. */
  const liveScreen = useMemo(() => (altScreen ? altFrame : lines), [altScreen, altFrame, lines]);
  /** The absorbed earlier output, republished for render whenever it grows.
   * The log itself lives in a ref inside the terminal effect; this is only the
   * render snapshot (chunk references are stable, so revealing is cheap). */
  const [earlier, setEarlier] = useState<{ chunks: HistoryChunk[]; open: ReadableLine[]; dropped: boolean }>(
    { chunks: [], open: [], dropped: false },
  );
  /** How many frozen chunks are revealed above the open chunk + tail. */
  const [revealed, setRevealed] = useState(1);
  /** Scroll position captured when revealing, so prepended lines do not shove
   * the text the reader was looking at (WebKit has no overflow-anchor). */
  const revealAnchor = useRef<{ height: number; top: number }>();
  const [atBottom, setAtBottom] = useState(true);
  /** `atBottom`, readable from a callback that must not resubscribe to see it
   * change — the reading view's resize observer below. */
  const atBottomRef = useRef(true);
  const followReadable = (value: boolean) => {
    atBottomRef.current = value;
    setAtBottom(value);
  };
  const pin = usePinnedPrompt(readableHost);
  const { checkPinnedPrompt } = pin;
  /** Whether Terminal view is panned to the newest rows. Kept from the box's
   * own scroll events rather than measured when it is wanted: a resize is the
   * moment the answer is needed and the moment it is already gone, because
   * shrinking the box raises its maximum scroll offset without moving
   * `scrollTop` — the bottom slides under the composer and the box reads as
   * scrolled up ever after. */
  const atNewest = useRef(true);
  const [lastSent, setLastSent] = useState("");
  /** The screen asks for a password (`passwordPrompt.ts`): the composer is
   * then a secret field whose words live only in `secret` — never the draft,
   * its store, "Sent", the history or a suggestion request — and are dropped
   * when the prompt goes. */
  const [passwordPrompt, setPasswordPrompt] = useState(false);
  const [secret, setSecret] = useState("");
  useEffect(() => {
    if (!passwordPrompt) setSecret("");
  }, [passwordPrompt]);
  /** The CLI this tab runs, as the composer's `/` menu keys its store, and the
   * slash commands this phone has sent that CLI before (`slashCommands.ts`). */
  const slashCliKey = slashCli(tab.agent_label ?? tab.label);
  /** The tab's CLI (`agentFamily`). */
  const agentKey = agentFamily(tab.agent_label ?? tab.label);
  /** The tab's CLI where its queue can be read off the screen. */
  const queueCli = queueFamily(agentKey);
  /** Send now is offered where the desktop can tell the CLI's queue apart
   * (`queue_hint` in `pty_bridge.rs`). */
  const sendNowOffered = queueCli !== null && (sendNowReady || queueCli === "codex");
  /** OpenCode's full TUI shows no queue, only its mini footer counts one:
   * the queued bubbles' moves follow that count there. */
  const queueReadable = useMemo(
    () => queueCli !== null && (queueCli !== "opencode" || queuedHintShown(screenRows.current(), "opencode")),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queueCli, liveScreen],
  );
  const signIn = useSignInState({ tab, signInTab, cloudTab, liveScreen, slashCliKey, stoppedReason });
  const [usedSlash, setUsedSlash] = useState(() => readSlashCommands(slashCliKey));
  const [copied, setCopied] = useState(false);
  const [voiceAvailable] = useState(() => speechRecognitionSupported());
  const [speechAvailable] = useState(() => speechOutputSupported());
  const [listening, setListening] = useState(false);
  const [preparingVoice, setPreparingVoice] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<VoiceNote | null>(null);
  const [voiceFailure, setVoiceFailure] = useState<VoiceNote | null>(null);
  /** The status chip's sheet: the session's state and the CLI's own usage
   * panel. Opening it asks the desktop, which may run the CLI once. */
  const [statusSheet, setStatusSheet] = useState(false);
  /** The Commit chip's sheet: commit everything, or split it up. */
  const [commitSheet, setCommitSheet] = useState(false);
  // The key row's Interrupt asks first, in the phone's own sheet.
  const [interruptSheet, setInterruptSheet] = useState(false);
  const { setUploads, uploads, uploading, attached } = useComposerUploads({ tab, uploadsRef });
  /** The pictures the agent left in the project's `.tabtivity/outbox/` for this
   * phone (the desktop's `outbox.rs`), newest first — the gallery beside the
   * tab name, and the one way an image reaches the phone from a session: a
   * terminal carries none, and Focus classifies nothing, so a path printed
   * by the agent is never guessed at. */
  const [outbox, setOutbox] = useState<OutboxFile[]>([]);
  /** This screen reads the project's outbox through its own tab — the project
   * screen reads the same files through the project (`OutboxScope`). */
  const outboxScope = useMemo(() => ({ tab: tab.id }), [tab.id]);
  /** What this tab sent (`from_tab`): the gallery beside the tab name holds
   * these alone — every tab's files are the project screen's gallery. */
  const tabOutbox = useMemo(() => outbox.filter((file) => file.from_tab), [outbox]);
  /** The pictures among them, which the full-screen viewer steps through. */
  const outboxPictures = useMemo(() => tabOutbox.filter((file) => file.kind.startsWith("image/")), [tabOutbox]);
  /** Whether the gallery sheet is up (the button beside the tab name). */
  const [gallery, setGallery] = useState(false);
  /** The picture open full-screen. */
  const [outboxOpen, setOutboxOpen] = useState<OutboxFile | null>(null);
  /** A file the reader sent, opened from its prompt's bubble. */
  const [inboxOpen, setInboxOpen] = useState<OutboxFile | null>(null);
  const asked = useAskedMarkup({ tab, markupBack });
  const { askedFile, setAskedFile, markupAway, setMarkupAway } = asked;
  /** The stored session behind an agent tab (`getTranscript`): `null` until
   * the first read answers, unless the tab was open earlier on this page
   * (`screenCache.ts`). Focus reads from it whenever it is available and
   * the reader has not switched the view to the screen. */
  const [transcript, setTranscript] = useState<SessionTranscript | null>(() => rememberedTranscript(tab.id));
  /** An earlier message in the composer to be sent again (`rewind/edit`). */
  const messageEdit = useMessageEdit(tab.id, agentKey, transcript?.entries ?? NO_ENTRIES);
  /** Prompts the composer sent that the stored session does not hold yet,
   * shown as the reader's bubbles at the end of the session chat. Those the
   * desktop still holds come back with the tab (`heldPrompts.ts`). */
  const [pending, setPending] = useState<PendingPrompt[]>(() => readHeld(tab.id));
  const [subagentPending, setSubagentPending] = useState<(PendingPrompt & { tabId: string; token: string })[]>([]);
  const pendingId = useRef(0);
  /** Where the stored session stood when this phone cleared it
   * (`clearedSession.ts`): until the new chat has a transcript of its own, what
   * the desktop answers with is the conversation just cleared. */
  const [clearedAt, setClearedAt] = useState<ClearMark | null>(null);
  /** A clear from here that can still be taken back: the Clear chip reads
   * Undo until the new chat is given a prompt (Claude only — the desktop
   * types the resume of the conversation cleared, `undoClear`). */
  const [undoable, setUndoable] = useState(false);
  /** A `/clear` sent while the agent was in a turn: the CLI queues it behind
   * the turn (Claude) — the chat on screen is not cleared yet, and its prompt
   * would be what an Undo then left behind. It starts over at the turn's end. */
  const [clearQueued, setClearQueued] = useState(false);
  /** What became of the last edit of a held prompt, shown under the composer. */
  const [editNote, setEditNote] = useState<TranslationKey | "">("");
  /** A message on its way to the open subagent, and why the last one did not
   * get there. */
  const [subagentSending, setSubagentSending] = useState(false);
  const [subagentNote, setSubagentNote] = useState<TranslationKey | "">("");
  /** Why the queued prompts did not all come back (`pullQueued`), and
   * whether a pull is under way. */
  const [queueNote, setQueueNote] = useState<TranslationKey | "">("");
  const [queuePulling, setQueuePulling] = useState(false);
  /** Why the last Undo did nothing, shown under the composer. */
  const [undoNote, setUndoNote] = useState<TranslationKey | "">("");
  /** An Undo on its way: "asking" until the desktop takes it, then the
   * clear's mark it waits to read back (UNDO_SETTLE_MAX at most). Meanwhile
   * the chip and an empty chat say so. */
  const [undoing, setUndoing] = useState<false | "asking" | { mark: ClearMark | null }>(false);
  /** Which Undo the settle timer belongs to, so an old one ends no newer. */
  const undoRun = useRef(0);
  /** Bumped to make the Reader read the stored session again at once. */
  const [transcriptReload, setTranscriptReload] = useState(0);
  /** The new-conversation button was tapped while Codex worked — Codex refuses
   * `/clear` then, and says so only on the desktop's screen. */
  const [clearRefused, setClearRefused] = useState(false);
  const liveBusy = useMemo(() => agentWork(liveScreen) !== null, [liveScreen]);
  /** Send now was tapped; its Esc waits for a moment that loses nothing. */
  const [sendNowWaiting, setSendNowWaiting] = useState(false);
  /** The row whose `agent_status` the live screen has outlived: the row is the
   * tab list's snapshot from when this screen opened, so a tab opened mid-turn
   * read "working" for good (a Clear after a Stop then waited for ever). */
  const [outlivedRow, setOutlivedRow] = useState<TabRow | null>(null);
  const openedStatus = outlivedRow === tab ? undefined : tab.agent_status;
  /** The agent is in a turn — by its screen, or by the desktop's word — so a
   * prompt sent now is held for its next idle point (`holdDraft`). */
  const agentAtWork = tab.kind === "agent" && (liveBusy || openedStatus === "working");
  /** In a turn or waiting on an answer: nothing moves the session now. */
  const agentOccupied = agentAtWork || openedStatus === "question";
  // Once the turn is over the button works again; the note goes with it.
  useEffect(() => { if (clearRefused && !liveBusy) setClearRefused(false); }, [clearRefused, liveBusy]);
  const speech = useSpeechPrefs();
  const { readAloud, speechLang, setSpeechLang, speechLangSheet, setSpeechLangSheet } = speech;
  /** Whether the list under the Focus button is open: where an agent tab's
   * Focus reads from, the stored session or the screen. A dimmed Session row
   * says why it cannot be read — a phone shows no tooltip. */
  const [focusMenu, setFocusMenu] = useState(false);
  /** The Diffs view (`ChatChanges`) over the chat or the terminal, picked in
   * the view pill's list like the desktop's Diffs tab; never remembered. */
  const [diffsOpen, setDiffsOpen] = useState(false);
  const pane = useProjectPane({ tab, project, bare, openTab, listed: !!splitList });
  const {
    filesLabel, desktopImagesOff, tablet, splitTier,
    overviewPane, filesOpen, openFiles, railTabs, tabLabel,
    railFoldPref, toggleRailFold, railShown, openRailTab,
  } = pane;
  /** The queue's sheet (a tablet's header pill): the moves the queued bubbles carry. */
  const [queueSheet, setQueueSheet] = useState(false);
  /** Turns asked for; grows with "Show earlier turns". */
  const [transcriptLimit, setTranscriptLimit] = useState(TRANSCRIPT_STEP);
  /** The subagents walked into from the stored session (`subagents.ts`),
   * outermost first; empty while the session itself is read. */
  const [subagentPath, setSubagentPath] = useState<readonly SubagentStep[]>(() => subagent && tab.kind === "agent" ? [subagent] : []);
  const [openChatIndex, setOpenChatIndex] = useState<"subagents" | "files" | "links" | "shells" | null>(null);
  const closeChatIndex = useCallback(() => setOpenChatIndex(null), []);
  const toggleChatIndex = (index: NonNullable<typeof openChatIndex>) => setOpenChatIndex((open) => open === index ? null : index);
  const subagentListOpen = openChatIndex === "subagents";
  const { askUrl: askIndexLink, close: closeIndexLink, sheet: indexLinkSheet, links: questionLinks } = useChatLinks();
  // The Antigravity document a tapped answer link opened (`ArtifactSheet`).
  const [artifactTarget, setArtifactTarget] = useState<string | null>(null);
  /** The strip over the chat: a tap anywhere else shuts its open list. */
  const chatIndex = useRef<HTMLDivElement>(null);
  useTapOutside(chatIndex, openChatIndex !== null, closeChatIndex);
  const openStep = subagentPath[subagentPath.length - 1];
  /** The last read of a subagent's conversation, and whose it is — a read
   * that belongs to another subagent is never drawn under this one's bar. */
  const [subRead, setSubRead] = useState<{ token: string; transcript: SessionTranscript } | null>(null);
  const [subLimit, setSubLimit] = useState(TRANSCRIPT_STEP);
  /** Where to scroll once the conversation just gone back up to is drawn. */
  const restoreScroll = useRef<number | null>(null);
  /** Bumped by every change of the screen: the settle timer re-reads the
   * session after it. */
  const [screenTick, setScreenTick] = useState(0);
  /** The reading view as it stood when a composer sheet opened. While the
   * sheet is up the session repaints under it — the `/model` picker, a status
   * line per Shift+Tab — and that churn is the sheet's *input*, not something
   * to read: the sheet lists the picker and confirms the walk from the live
   * `lines`; what is painted behind it stays still. */
  const [frozenLines, setFrozenLines] = useState<ReadableLine[] | null>(null);
  const linesRef = useRef<ReadableLine[]>([]);
  linesRef.current = lines;
  /** The pane's width in columns, as the session sees it. A CLI that wraps its
   * own output — OpenCode does — wrapped it against exactly this, which is
   * what lets the reading view put those rows back together and re-wrap them
   * at the phone's width. Carried in a ref: it changes with the pane, not with
   * the frame, and every reader of it re-runs on `lines` anyway. */
  const paneColumns = useRef(0);

  useEffect(() => {
    setView(subagentTab.current === tab.id ? "focus" : initialView(tab));
    setDiffsOpen(false);
    // The draft is the tab's, not the screen's: this tab's own half-typed
    // message, which is nothing at all for most of them (`drafts.ts`).
    const lifted = liftedDraft(readDraft(tab.id));
    setDraft(lifted.text);
    // The session as this tab last showed it, until the first read (asked by
    // its version) answers: going back and forth with the project screen drew
    // the loading row for a whole desktop round trip each time.
    setTranscript(rememberedTranscript(tab.id));
    // What the desktop still holds for this tab is still the reader's.
    const held = readHeld(tab.id);
    pendingId.current = held.reduce((last, prompt) => Math.max(last, prompt.id), pendingId.current);
    setPending(held);
    setEditing(null);
    setEditNote("");
    setClearedAt(null);
    setClearQueued(false);
    setClearRefused(false);
    setUndoable(false);
    setUndoNote("");
    setFocusMenu(false);
    closeChatIndex();
    closeIndexLink();
    setTranscriptLimit(TRANSCRIPT_STEP);
    setLines([]);
    setClipped(false);
    setEarlier({ chunks: [], open: [], dropped: false });
    setRevealed(1);
    followReadable(true);
    atNewest.current = true;
    setLastSent("");
    setPasswordPrompt(false);
    setSecret("");
    setCopied(false);
    setStoppedReason("");
    setAltScreen(false);
    setAltFrame([]);
    setMirror(EMPTY_MIRROR);
    setCtrl(false);
    setSendFailed(false);
    setStatusSheet(false);
    setUploads(lifted.uploads);
    // Dictation belongs to the tab it was started in. Its recognizer is aborted
    // by the effect beside `startVoice` with the handlers detached first, so no
    // `onend` ever arrives to take the old tab's words and "listening" down.
    voiceProgress.current = DICTATION_START;
    setVoicePreview("");
    setVoiceStatus(null);
    setVoiceFailure(null);
    setListening(false);
    setPreparingVoice(false);
    return () => {
      window.clearTimeout(copiedTimer.current);
      sendTimers.current.forEach(window.clearTimeout);
      sendTimers.current = [];
      settleQueue.current = [];
      commandSentAt.current = 0;
    };
  }, [tab.id, closeChatIndex, closeIndexLink]);

  useTerminalViewport({ setViewportFit });


  useTerminalSocket({
    tab, host, wideHint, readableHost, refreshReadable, write, sendControl, setSendNowReady,
    sendNowAsking, sendNowAnswer, recognition, dictateButton, connectedRef, voiceRequest,
    lastOutputAt, bracketedPaste, screenRows, viewportRows, screenNow, setConnected, setStoppedReason,
    setAiOffAt, setAiOff, setAltScreen, setAltFrame, setSendFailed, setLines, setClipped,
    setSignInSheet: signIn.setSignInSheet, setCopiedLink: signIn.setCopiedLink, linkAsked: signIn.linkAsked,
    linkTimer: signIn.linkTimer, setLinkAsking: signIn.setLinkAsking, setLinkMissing: signIn.setLinkMissing, setEarlier,
    followReadable, atNewest, setListening, setPreparingVoice, setVoiceStatus, setVoiceFailure,
    setPending, setScreenTick, paneColumns, setPasswordPrompt, mirrorShown, setMirror,
  });
  useReadableFollow({ readableHost, refreshReadable, altScreen, view, atBottomRef, transcript });
  // The mirror is built only while Terminal view is shown; opening it reads
  // the screen at once rather than at the next output.
  useLayoutEffect(() => {
    mirrorShown.current = view === "terminal";
    if (view === "terminal") refreshReadable.current();
  }, [view]);
  const {
    setComposerTyping, typingStopped, chatUnavailable, sessionFocus, transcriptCurrent,
    transcriptVersion, holdStaleTranscript, setCommitRefresh, uncommitted, uncommittedCount,
  } = useSessionTranscript({
    tab, bare, composerInput, view, setView, setTranscript, transcript, pending,
    setTranscriptReload, transcriptReload, transcriptLimit, screenTick,
  });
  const assistant = useAssistantSheet({
    tab, t, bare, commandSentAt, transcriptVersion, setTranscriptReload,
  });
  const {
    cliReady, sessionWaiting, sinceClear, storedEntries, sessionEntries, sessionAgents,
    earlierAgents, agentsEarlier, queuedShown, chatPosts, inboxFiles, chatFiles, namedFiles, changedMore,
  } = useSessionEntries({
    tab, project, cloudTab, liveScreen, uploads, outbox, transcript, readEntries: messageEdit.entries, pending, clearedAt, undoing, setUndoing,
    sessionFocus,
  });
  // An input box and no busy row, for a moment: the turn (or question) the tab
  // was opened in is over, and from here on the screen alone says what runs.
  const atRest = tab.kind === "agent" && connected && cliReady && !liveBusy;
  useEffect(() => {
    if (!atRest || (openedStatus !== "working" && openedStatus !== "question")) return;
    const timer = window.setTimeout(() => setOutlivedRow(tab), OPENED_STATUS_SETTLE);
    return () => window.clearTimeout(timer);
  }, [atRest, openedStatus, tab]);
  const chatLinks = useMemo(
    () => sessionFocus && tab.kind === "agent" ? chatLinksOf(transcriptTurns(sessionEntries)) : [],
    [sessionFocus, tab.kind, sessionEntries],
  );
  /** Every shell command the session ran, newest first (`shellsRun`, masked by
   * the sidecar) — the desktop Data tab's list. A cleared session still being
   * read keeps only the new chat's, as the desktop does. */
  const chatShells = useMemo(() => {
    if (!sessionFocus || tab.kind !== "agent" || !transcript?.available) return [];
    let ran = transcript.shellsRun ?? [];
    if (clearedAt) {
      const from = afterClear(transcript.entries, clearedAt)?.[0]?.at;
      ran = from ? ran.filter((shell) => !!shell.at && shell.at >= from) : [];
    }
    return shellHistory(ran);
  }, [sessionFocus, tab.kind, transcript, clearedAt]);
  const {
    subToken, subTranscript, openSubagentTurn, openListedSubagent, subagentUp, subagentSibling,
  } = useSubagentReader({
    tab, readableHost, view, setAtBottom, atBottomRef, pending, setSubagentNote, setSubagentPath,
    closeChatIndex, openStep, subRead, setSubRead, setSubLimit, subLimit,
    restoreScroll, sessionEntries, screenRows,
  });
  const subagentEntries = useMemo(() => withPending(
    subTranscript?.entries ?? [],
    subagentPending.filter((prompt) => prompt.tabId === tab.id && prompt.token === subToken),
  ), [subTranscript, subagentPending, subToken, tab.id]);
  useReadAloud({ tab, t, listening, transcript, readAloud, sessionFocus });
  // A new turn in the stored session, or a file the agent sent into the
  // Focus chat, scrolls the view to it, as new screen output does, unless
  // the reader has scrolled up to read, or holds some of its words selected:
  // the chat moving under the phone's selection handles would change what
  // they select.
  useLayoutEffect(() => {
    if (!sessionFocus || !atBottom) return;
    const stream = readableHost.current;
    if (selectionReaches(stream)) return;
    if (stream && typeof stream.scrollTo === "function") stream.scrollTo({ top: stream.scrollHeight });
  }, [sessionFocus, transcript, pending, chatPosts, namedFiles, atBottom, subToken, subagentEntries]);
  useOutboxPoll({ tab, bare, setOutbox, setGallery, setOutboxOpen, setInboxOpen });
  const accountLimits = useSessionLimits(tab);
  /** A file opened from the chat (a post, the overview, a transcript link,
   * the markup banner) stands in a landscape agent chat's pane, not over the
   * chat (`data-overview="file"`); Mark up still takes the whole screen, and
   * so does the file with files at full screen (`filesFull`). */
  const filePaneable = splitTier && overviewPane;
  const filePaned = filePaneable && !pane.filesFull && markupAway === null && (outboxOpen !== null || inboxOpen !== null || askedFile !== null);
  const viewers = useOutboxViewers({
    tab, readableHost, atBottomRef, setOutbox, outboxScope, gallery, setGallery, outboxOpen,
    setOutboxOpen, inboxOpen, setInboxOpen, askedFile, markupAway, setMarkupAway, filesOpen,
    inboxFiles, tabOutbox, paned: filePaned,
  });
  const { openOutbox, renderPost, chatInbox } = viewers;
  const { visibleChunks, hiddenLines, showEarlier } = useEarlierOutput({
    readableHost, earlier, revealed, setRevealed, revealAnchor,
  });
  /** The tab's `/resume` opens the resume sheet: a CLI the desktop resumes
   * chats of, on a tab running there (not a host's, a local model's, a
   * cloud session or a Tabby chat — theirs go to the CLI as before). */
  const resumeOffered = tab.kind === "agent" && !bare && !tab.cloud && !tab.local_model && !tab.on_host
    && resumeAgentOf(tab.agent_label ?? tab.label) !== undefined;
  const { resumeAsk, openResumeSheet, closeResumeSheet, chatResumed } = useResumeSheet({
    tab, setTranscript, setTranscriptLimit, setTranscriptReload, transcriptVersion, holdStaleTranscript,
    setPending, setClearedAt, setUndoable, setUndoNote, commandSentAt,
  });
  const {
    type, press, clearPending, deliver, sayPrompt, sendAgentText, forgetDictation, endDictation, subagentTarget, submitDraft,
    submitDraftRef, submitSpokenRef, sendHold, sendHoldHandlers, sendMarkup, refreshOutboxFile, sendQueuedNow,
    pullQueued, stopTurn, startEdit, editSent, cancelEdit, resendPrompt, undoClearConversation, clearConversation,
  } = useComposerSend({
    tab, bare, composerInput, write, sendControl, sendNowAsking, sendNowAnswer, recognition,
    dictateButton, connectedRef, voiceRequest, voiceProgress, settleTimer, sendGuard, voiceOpen, sendTimers, commandSentAt,
    lastOutputAt, settleQueue, bracketedPaste, screenRows, viewportRows, connected, setAiOffAt,
    aiOffRef, ctrl, setCtrl, setSendFailed, setDraft, draft: fieldDraft, uploadsRef, editing, setEditing,
    editingRef, editSending, setEditSending, liveScreen, setLastSent, slashCliKey, agentKey,
    usedSlash, setUsedSlash, setListening, setPreparingVoice, setVoicePreview, setVoiceStatus,
    setUploads, transcript, setPending, pending, pendingId, setClearedAt, clearedAt, setUndoable,
    setClearQueued, clearQueued, setEditNote, editNote, setSubagentSending, subagentSending,
    setSubagentNote, setQueueNote, queuePulling, setQueuePulling, setUndoNote, setUndoing, undoRun,
    setTranscriptReload, setClearRefused, liveBusy, setSendNowWaiting, sendNowWaiting, agentAtWork,
    subagentPath, openStep, transcriptCurrent, transcriptVersion, storedEntries, queuedShown, passwordPrompt,
    onSubagentSent: (token, text) => {
      const prompt = pendingPrompt(++pendingId.current, text, subTranscript?.entries ?? []);
      setSubagentPending((current) => [...current, { ...prompt, tabId: tab.id, token }].slice(-MAX_PENDING));
    },
    resumeOffered, openResumeSheet, messageEdit,
  });
  /** The secret field's Send: the words and Enter, typed as keys, and gone
   * from the phone once they left it. Nothing else of a send happens. */
  const secretSend = () => {
    if (!connected || !secret) return;
    if (type(`${secret}\r`)) setSecret("");
  };
  const secretEntry = { secret, setSecret, secretSend };
  const tools = useComposerTools({
    tab, t, composerInput, connected, draft, setDraft, savedDraft, slashCliKey, usedSlash,
    setUsedSlash, setCommitSheet, uploads, forgetDictation, submitDraft, resumeOffered,
  });
  const { commitOptions, pickCommit, lang, slashMenu, prefixCommands } = tools;
  /** The tab's own name for its agent, which is what every family rule is
   * scoped by: the mode tables, the prompt echo Kimi Code draws, and the whole
   * of OpenCode's mini interface, whose frame has no marker to be found by. */
  const agentLabel = tab.agent_label ?? tab.label;
  /** The facts the session prints below its own input box — the facts row's
   * labels. Absent fields leave a button on its generic label. */
  const status = useMemo(
    () => (tab.kind === "agent" ? sessionStatus(liveScreen, agentLabel) : null),
    [tab.kind, liveScreen, agentLabel],
  );
  const worktree = useWorktreeSheet({
    tab, t, agentLabel, status, connected, commandSentAt, transcriptVersion, setTranscriptReload,
  });
  const location = useLocationSheet({
    tab, t, agentLabel, commandSentAt, transcriptVersion, setTranscriptReload,
  });
  const mode = useModeSheet({
    tab, t, status, agentLabel, lang, connected, type, press,
  });
  /** Saved conversation usage fills gaps while an account read is pending or
   * unavailable. Context remains specific to this conversation. */
  // The cleared conversation's figures are not the new chat's.
  const storedUsage = sinceClear ? undefined : transcript?.usage;
  /** The prompt the oldest turn answers, left behind "Show earlier turns",
   * and its time as its bubble would show it. */
  const cutPrompt = transcript?.truncated && !sinceClear ? transcript.cutPrompt : undefined;
  const cutPromptMoment = chatMoment(cutPrompt?.at);
  const cutPromptTime = cutPromptMoment ? chatTime(cutPromptMoment) : undefined;
  const contextLeft = shownContextLeft(agentKey, status?.context, storedUsage?.contextLeft);
  const models = useModelSheet({
    tab, pickModel, bare, connected, agentLabel, write, viewportRows, screenNow, liveScreen,
    commandSentAt, settleQueue, clearPending, deliver, sendAgentText,
  });
  const { antigravity, selectModel } = models;
  const modelSheet = models.modelSheet || models.modelBlocked;
  useSignInPageWalk({ signInPage: signIn.signInPage, deliver });
  const signInActions = useSignInActions({
    tab, t, back, openTab, connected, agentLabel, slashCliKey, signInTab, liveScreen, state: signIn,
    type, clearPending, sendAgentText, setStatusSheet,
  });
  const { cloudChat } = signInActions;
  /** The chip's lamp comes from the row this screen was opened with, until the
   * live screen has outlived it (`outlivedRow`); the row itself is frozen for
   * the whole session (it even survives a restart, via `lastPlace`). A `done` on it is by definition already read — the tab is on
   * screen — so it is not shown here, the same way the desktop's tab bar hides
   * the viewed tab's own glow. An `interrupted` is left off too, as the desktop
   * strip leaves it off the viewed tab. The desktop retires the flag for real when the
   * attach reports the tab seen. */
  const lamp = openedStatus === "done" || openedStatus === "interrupted" ? "idle" : openedStatus ?? "idle";
  const attachments = useAttachments({ tab, t, bare, composerInput, setDraft, setUploads, desktopImagesOff });
  const { desktopSheet, attachToAnswer, dismissUpload, scannerView, attachSheetView, desktopSheetView } = attachments;
  const sheetUp = modelSheet || assistant.assistantSheet || mode.modeSheet || worktree.worktreeSheet || location.locationSheet || statusSheet || desktopSheet || gallery || queueSheet
    || (outboxOpen !== null && markupAway === null) || inboxOpen !== null;
  useLayoutEffect(() => {
    setFrozenLines(sheetUp ? linesRef.current : null);
  }, [sheetUp]);
  /** What the reading view paints: the live screen, or the frame it held when
   * a composer sheet opened — minus the session's own input frame, which the
   * composer and its chips already are. */
  const shown = frozenLines ?? lines;
  const painted = useMemo(
    () => (tab.kind === "agent" ? shown.slice(0, inputFrameStart(shown, agentLabel)) : shown),
    [tab.kind, shown, agentLabel],
  );
  useProjectDetail({ project, ...pane });
  const layout = usePaneLayout({ pane, project, view, filePaned, markupAway, setOutboxOpen, setInboxOpen, setAskedFile });
  const { filesSwipe, filesShown, overviewOffered, paneAt, paneBack, railFolded, railAt } = layout;
  /** Where the output is up for a swipe to read; `readableHost` is mounted
   * with it. */
  const readableShown = view === "focus" && (!altScreen || sessionFocus);
  useEffect(() => {
    const stream = readableHost.current;
    if (filesShown || !stream) return;
    // Left→right goes back, as the header's ‹ does, from the left edge too;
    // right→left pulls the files in from the right.
    return installFocusSwipe(stream, {
      onSwipeRight: () => backRef.current(),
      onSwipeLeft: () => { if (filesSwipe) openFiles(); },
    }, { leftEdge: true, rightEdge: filesSwipe });
  }, [filesSwipe, filesShown, readableShown, openFiles]);
  /** Agent tabs read as a chat (`ReadableTurns`); a shell's output has no
   * turns to lay out. */
  const chat = tab.kind === "agent";
  /** What the non-terminal view is called: a chat on an agent tab. */
  const focusLabel = chat ? "mobile.focus.chat" : "mobile.focus.reader";
  /** The Diffs view: an agent tab of a scope with a folder, on this machine
   * (`GET /tabs/{id}/changes` refuses Tabby's chats and host tabs). */
  const diffsOffered = chat && !bare && !tab.on_host && !tab.no_chat;
  const diffsShown = diffsOpen && diffsOffered;
  const { liveTail, askedCard, liveQuestion, unreadQuestion } = useScreenQuestion({
    tab, liveScreen, painted, altScreen, sessionFocus, sessionEntries, agentLabel, paneColumns, messageEdit,
  });
  const suggestions = usePromptSuggestions({
    tab, cloudTab, agentLabel, agentKey, connected, cliReady, liveBusy, liveQuestion, liveScreen,
    transcript, pending, subagentTarget, editing, listening, slashMenu, draft, setDraft, draftRef,
    suggestionRef, composerInput,
  });
  const { completion, completionShown } = suggestions;
  const markup = useChatMarkup({
    tab, bare, project, openTab, view, outbox, outboxOpen, inboxOpen, gallery, filesOpen, filesShown,
    liveQuestion, liveBusy, sendMarkup, refreshOutboxFile, asked,
  });
  const { markupTarget, openAskedRow } = markup;
  const { openChatFile, removeChatFile, fileMenu, answerFiles } = useChatFiles({
    tab, project, outbox, namedFiles, openAskedRow, openSentFile: viewers.openSentFile,
    removeOutbox: viewers.removeOutbox, setInboxOpen, chatInbox,
  });
  const question = useLiveQuestion({
    clearPending, deliver, agentLabel, liveTail, liveQuestion, askedCard,
  });
  const { questionAsk, questionContext, questionTabs, questionSignature, questionHeld, answerQuestion } = question;
  /** The call a permission dialog on the live screen waits on: the stored
   * session's call without a result — its command, path or URL as the desktop
   * masked it for this phone. The dialog on screen is the sign that the agent
   * asks (a running, approved `Bash` call has no result either), since the
   * phone has no live lamp. */
  const permission = useMemo(
    () => (agentKey === "claude" && liveQuestion && isPermissionDialog(liveQuestion, questionTabs.length)
      ? permissionSubject(transcript, [...questionAsk.map((line) => line.text), ...questionContext.map((line) => line.text), ...liveQuestion.options.map((option) => option.label)])
      : null),
    [agentKey, liveQuestion, questionTabs.length, transcript, questionAsk, questionContext],
  );
  const asyncAsk = useAsyncAsk({ deliver, liveTail, say: sayPrompt });
  /** Steering's Send now / Cancel and edit for the queued bubbles, filled in once the buttons' conditions are known (`queueMoves`). */
  const queueSteer = useRef({ shown: false, send: () => {}, pull: () => {} });
  useTerminalSteering({ focusView: view === "focus", liveQuestion, answerQuestion, composer: composerInput, queue: queueSteer });
  /** The stored session only grows at message boundaries, so a turn busy in
   * tool calls looked finished. The live screen's interrupt hint says it is
   * not; a choice on screen is waiting on the reader instead. */
  const sessionWork = useMemo(
    () => (sessionFocus && !liveQuestion ? agentWork(liveScreen) : null),
    [sessionFocus, liveQuestion, liveScreen],
  );
  const sessionBusy = sessionWork !== null;
  const { lantern, headerLook, headerLampLabel, setHeaderBloom, headerBloomView } = useHeaderLamp({
    tab, t, tabLabel, view, liveQuestion, liveBusy, lamp, sessionBusy, connected, stopTurn, readableHost,
  });
  /** Lantern on a phone: the lamps of the agents to switch to, under the
   *  header (the left edge sideways), and sideways the question card docked
   *  over Dictate and Send. */
  const stripRows = useStripTabs(lantern && !tablet && tab.kind === "agent" && !bare && !!openTab);
  const stripShown = stripRows.some((row) => row.id !== tab.id);
  const askDocked = lantern && !tablet && pane.phoneLandscape && view === "focus" && tab.kind === "agent";
  const [askDock, setAskDock] = useState<HTMLDivElement | null>(null);
  const chatInputBlocked = sessionFocus && (!!liveQuestion || pressHintShown(liveScreen));
  /** What the working row says beside the dots: the elapsed time and the
   * tokens the agent's own spinner prints, in its words. A family that prints
   * neither leaves the line as it was. */
  const workFacts = [
    sessionWork?.elapsed,
    sessionWork?.tokens ? t("mobile.focus.workingTokens", { count: sessionWork.tokens }) : undefined,
  ].filter((fact): fact is string => !!fact);
  /** The model the stored session last answered with, by its family word
   * (`claude-opus-4-5-…` → `Opus`). Read on every transcript poll, so it
   * follows the session — unlike `tab.agent_model`, which is the row as it
   * was when this screen opened (a tab the phone just created has none yet). */
  const storedModelId = sinceClear ? undefined : transcript?.model?.trim() || undefined;
  const transcriptModel = workingModelName(storedModelId);
  const chip = useModelChip({
    tab, t, bare, agentLabel, agentKey, antigravity, status, sessionWork, storedModelId,
    effortPicked: models.effortPicked,
  });
  const { modelChip } = chip;
  /** Who the working row names: the model's family word as the session prints
   * it (`Opus 4.5` → `Opus`), else the stored session's, else the tab's
   * published model; a tab with none keeps the generic "Agent". */
  const workingModel = (status?.model ?? transcriptModel ?? tab.agent_model)?.trim().split(/\s+/)[0];
  const markupFor = useMarkupFor({
    tab, markupTarget, workingModel, liveQuestion, questionAsk, selectModel, setGallery, setMarkupAway,
  });
  /** A shell's Focus has no messages to tap for a menu (`useMessageMenu`), so
   * it copies what the reading view shows: the revealed history, the open
   * chunk, then the live tail. */
  const copyReadable = async () => {
    try {
      await navigator.clipboard.writeText(readableText([...visibleChunks.flatMap((chunk) => chunk.lines), ...earlier.open, ...painted]));
      setCopied(true);
      window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(false), 1_500);
    } catch {
      setCopied(false);
    }
  };
  // New turns push the prompt up as surely as a scroll does.
  useLayoutEffect(checkPinnedPrompt, [checkPinnedPrompt, view, sessionFocus, sessionEntries, openStep, openChatIndex, liveQuestion, unreadQuestion]);
  const jumpToLatest = () => {
    const stream = readableHost.current;
    if (!stream) return;
    stream.scrollTo({ top: stream.scrollHeight, behavior: "smooth" });
    followReadable(true);
  };
  /** The mic's start, for hands-free to open it again once a turn is over. */
  const startVoiceRef = useRef<(options?: StartVoiceOptions) => Promise<void>>(async () => {});
  /** The Tabby gate (hands-free): dictation only from an utterance that starts
   * with the start word, from a spoken send until the next send. */
  const tabbyGate = useTabbyGate(tab.id);
  /** What the utterance layer hands on: navigation mode's switch and its hook. */
  const utteranceHooks = {
    capture: useRef(false),
    take: useRef<(utterance: string) => boolean>(() => false),
    activity: useRef<() => void>(() => {}),
  };
  /** Spoken navigation is open (`useVoiceNav`): hands-free leaves the mic to it. */
  const [navOpen, setNavOpen] = useState(false);
  const {
    handsFree, handsFreeRef, speaking, handsFreeGuard, awaitTurnRef, voicePickRef, previewOkRef, stopLoop,
    toggleHandsFree, handsFreeLine: handsFreeLineFor,
  } = useHandsFree({
    tab, t, sendGuard, voiceOpen, recognition, draftRef, submitDraftRef, startVoiceRef, endDictation, tabbyGate,
    navOpen, connected, listening, preparingVoice, readAloud, liveBusy, liveQuestion, questionHeld,
    questionSignature, questionAsk, answerQuestion, transcript,
  });
  const { stopVoice, cancelVoicePrep, startVoice } = useVoiceInput({
    tab, recognition, dictateButton, connectedRef, voiceRequest, voiceProgress, settleTimer, setDraft, draftRef,
    setListening, setPreparingVoice, preparingVoice, setVoicePreview, setVoiceInterim, setVoiceStatus,
    setVoiceFailure, forgetDictation, submitSpokenRef, tabbyGate, utterances: utteranceHooks, prefixCommands,
    handsFree: {
      on: handsFreeRef, guard: handsFreeGuard, sendGuard, voiceOpen, voiceStopping,
      pick: voicePickRef, previewOk: previewOkRef, awaitTurn: awaitTurnRef, stopLoop,
    },
  });
  startVoiceRef.current = startVoice;
  /** "{assistant} navigate" and "{assistant} help": spoken navigation, in any open mic. */
  const nav = useVoiceNav({
    tab, project: projectOfTab, openTab, openProject, setOpen: setNavOpen, utterances: utteranceHooks, tabbyGate,
    handsFreeOn: handsFreeRef, guard: handsFreeGuard, voiceOpen, recognition, endDictation, startVoiceRef,
  });
  /** A jump to this tab: its last prompt and the answer are read, then the mic opens. */
  const landingLine = useVoiceLanding({
    tab, connected, handsFree, micOpen: () => recognition.current !== undefined || preparingVoice, transcript,
    sessionFocus, startVoiceRef, hasDraft: () => draftRef.current.trim() !== "",
  });
  const subagentUntested = isUntested("mobile.focus.subagents") ? t("mobile.focus.untested") : "";
  const shellsUntested = isUntested("mobile.focus.shells") ? t("mobile.focus.untested") : "";
  const planUntested = isUntested("mobile.focus.planBubble") ? t("mobile.focus.untested") : "";
  /** The working row's Stop, as the desktop Chat's: Esc stops the agent's
   * current turn. */
  const stopButton = <button type="button" className="transcript-working-stop" disabled={!connected} onClick={stopTurn} title={t("terminal.reader.stopHint")}>
    {t("terminal.reader.stop")}{isUntested("mobile.focus.stop") && <em> · {t("mobile.focus.untested")}</em>}
  </button>;
  /** A tablet's header pills open what the phone keeps lower down: the model
   * chip's sheet (`selectModel`) and the queued bubbles' two moves
   * (`sendQueuedNow`, `pullQueued`), under the same conditions. */
  const modelPill = tablet && tab.kind === "agent" && !bare && !tab.local_model;
  // In landscape the overview holds the queue and the sent files instead.
  const queuePill = tablet && tab.kind === "agent" && queueCli !== null && !overviewOffered;
  /** The subagents at work, which the pane button counts while it is closed. */
  const runningAgents = useMemo(() => splitByWork(sessionAgents, sessionBusy).running.length, [sessionAgents, sessionBusy]);
  const paneCount = overviewOffered && paneAt === undefined ? runningAgents : 0;
  const { queuedCount, sendNowHeld, queueSheetView } = useQueueMoves({
    t, connected, sessionFocus, openStep, sessionEntries, agentAtWork, editing, queueReadable, queuedShown,
    queueCli, screenRows, sendNowWaiting, sendNowOffered, queuePulling, sendQueuedNow, pullQueued, queueSteer,
    queueSheet, setQueueSheet,
  });
  /** The view pill's list and a tablet's Chat | Terminal switch choose alike. */
  const pickView = (choice: "focus" | "diffs" | "terminal") => {
    if (choice === "focus" && chatUnavailable) return;
    setFocusMenu(false);
    if (choice === "diffs") {
      setDiffsOpen(true);
      return;
    }
    setDiffsOpen(false);
    if (view !== choice) chooseView(choice);
  };
  return <main className={`terminal-screen ${tab.kind}-tab`} data-view={view} data-rail={railAt} data-overview={paneAt} data-keyboard={viewportFit?.keyboard ? "" : undefined} style={fitStyle(viewportFit)}><header><button className="back" onClick={back} aria-label={t("common.back")} title={t("common.back")}><ChevronLeftIcon size="1em" /></button><ListToggle splitList={splitList} />{lantern && !stripShown && <LampButton className="ln-chat-lamp" look={headerLook} size={32} glyph={<TabRowGlyph tab={tab} />} label={headerLampLabel} onClick={() => setHeaderBloom(true)} />}
      {lantern && (isUntested("lantern.phone.chatHeader") || isUntested("lantern.phone.lampGlyph") || (!tablet && isUntested("lantern.phone.chatSwitch"))) && <span className="untested ln-chat-untested">{t("mobile.newTab.untested")}</span>}
      <HeaderTitle tab={tab} projectOfTab={projectOfTab} bare={bare} openTab={openTab} switchProject={switchProject} connected={connected} agentOccupied={agentOccupied}
        assistant={assistant} modelChip={modelChip} pane={pane} view={view} />
      <HeaderPills project={project} connected={connected} models={models} chip={chip} modelPill={modelPill} queuePill={queuePill} queueSheet={queueSheet} setQueueSheet={setQueueSheet}
        queuedCount={queuedCount} pane={pane} layout={layout} paneCount={paneCount} tabOutbox={tabOutbox} setGallery={setGallery} />
      <ViewSwitch tab={tab} tablet={tablet} lantern={lantern} view={view} chatUnavailable={chatUnavailable} diffsShown={diffsShown} focusLabel={focusLabel}
        focusMenu={focusMenu} setFocusMenu={setFocusMenu} pickView={pickView} />
      <span className={connected ? "lamp" : "lamp off"} /></header>
    {stripShown && <LampStrip rows={stripRows} current={{ ...tab, label: tabLabel }} currentLook={headerLook}
      onCurrent={() => setHeaderBloom(true)} onOpen={(row) => openTab?.(row, { project: row.project_id })} />}
    {/* The project's tabs: a rail beside the chat in landscape, a strip of
        chips under the header upright. A sibling of the body, so a turn of
        the iPad redraws it alone. */}
    {railShown && railTabs && <ChatTabsRail
      variant={splitTier ? "rail" : "strip"}
      tabs={railTabs}
      currentId={tab.id}
      folded={railFoldPref}
      forceFolded={railFolded}
      onFold={toggleRailFold}
      onOpen={openRailTab}
    />}
    {/* The session overview on the right of a landscape chat: a sibling of
        the body as the rail is. Over the library (and a file) it is only the
        way back, the library standing under its head. */}
    {overviewOffered && paneAt !== undefined && <ChatOverview
      mode={paneAt}
      onBack={paneBack}
      tabId={tab.id}
      project={project}
      agents={sessionAgents}
      earlierAgents={earlierAgents}
      agentsEarlier={agentsEarlier}
      busy={sessionBusy}
      onOpenAgent={openListedSubagent}
      onEarlier={() => setTranscriptLimit((limit) => limit + TRANSCRIPT_STEP)}
      queued={queueCli !== null ? queuedCount : 0}
      queueOpen={queueSheet}
      onQueue={() => setQueueSheet(true)}
      files={chatFiles}
      filesMore={changedMore}
      onOpenFile={openChatFile}
      onRemoveFile={removeChatFile}
      sent={tabOutbox}
      sentScope={outboxScope}
      onOpenSent={openOutbox}
      onSentDetails={setOutboxOpen}
      onGallery={() => setGallery(true)}
      links={chatLinks}
      onOpenLink={askIndexLink}
      shells={chatShells}
      onLibrary={filesLabel !== null ? openFiles : undefined}
    />}
    {focusMenu && <FocusMenu tab={tab} agentLabel={agentLabel} antigravity={antigravity} view={view} chat={chat} focusLabel={focusLabel} diffsOffered={diffsOffered} diffsShown={diffsShown}
      chatUnavailable={chatUnavailable} transcript={transcript} pickView={pickView} setFocusMenu={setFocusMenu} speech={speech} speechAvailable={speechAvailable}
      voiceAvailable={voiceAvailable} handsFree={handsFree} toggleHandsFree={toggleHandsFree} />}
    <div className="terminal-body">
      {/* Terminal view shows the session re-wrapped to the phone's width
          (`TerminalMirror`) over the hidden emulator; a full-screen program
          (the alternate buffer) is drawn for its own geometry and keeps the
          panned emulator. */}
      <div ref={host} className={`terminal${view === "focus" ? " focus-source" : altScreen ? "" : " mirror-source"}`} />
      <div ref={wideHint} className="terminal-wide-hint" aria-hidden="true" />
      {view === "terminal" && !altScreen && <TerminalMirror mirror={mirror} />}
      {diffsShown && <ChatChanges tabId={tab.id} subagent={view === "focus" ? openStep?.token : undefined}
        subagentTitle={openStep?.task || openStep?.role} visible onOpenFile={project ? openAskedRow : undefined} onClose={() => setDiffsOpen(false)} />}
      {/* The stored session does not depend on the screen, so a full-screen
          agent (OpenCode's TUI) still reads as a chat in Focus. */}
      {view === "focus" && altScreen && !sessionFocus && <div className="alt-screen-notice"><strong>{t("mobile.focus.altScreen")}</strong><span>{t("mobile.focus.altScreenHint")}</span><button className="primary" onClick={() => chooseView("terminal")}>{t("mobile.focus.altScreenOpen")}</button></div>}
      {view === "focus" && (!altScreen || sessionFocus) && <>
        <section ref={readableHost} className="readable-output" data-steer-scroll aria-label={t("mobile.focus.output")} aria-live="polite"
          onScroll={(event) => {
            const stream = event.currentTarget;
            followReadable(stream.scrollHeight - stream.scrollTop - stream.clientHeight < 120);
            checkPinnedPrompt();
          }}>
          {/* The session's subagents, files and links, one open list at a time;
              none while the pane beside a landscape chat shows the same. */}
          {sessionFocus && !openStep && !(overviewOffered && paneAt !== undefined) && (sessionAgents.length > 0 || agentsEarlier || chatFiles.length > 0 || chatLinks.length > 0 || chatShells.length > 0) && <div ref={chatIndex} className="chat-index">
            {(sessionAgents.length > 0 || agentsEarlier) &&
            <nav className={`subagent-index${subagentListOpen ? " open" : ""}`} aria-label={t("mobile.subagent.indexRegion")}>
              <button type="button" className="subagent-index-toggle" aria-expanded={subagentListOpen} aria-controls="mobile-subagent-list" onClick={() => toggleChatIndex("subagents")}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v7a4 4 0 0 0 4 4h7m-3-3 3 3-3 3" /></svg>
                <span>{t("mobile.subagent.index", { count: sessionAgents.length + earlierAgents })}{subagentUntested && <em> · {subagentUntested}</em>}</span>
                <svg className={subagentListOpen ? "expanded" : ""} viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
              </button>
              {subagentListOpen && <div id="mobile-subagent-list" className="subagent-index-list">
                <SubagentIndexGroups agents={sessionAgents} busy={sessionBusy} onOpen={openListedSubagent} />
                {agentsEarlier && <button type="button" className="subagent-index-earlier" onClick={() => setTranscriptLimit((limit) => limit + TRANSCRIPT_STEP)}>{t("mobile.subagent.earlier")}</button>}
              </div>}
            </nav>}
            {chatFiles.length > 0 && <SentFilesIndex tabId={tab.id} project={project} files={chatFiles} more={changedMore} open={openChatIndex === "files"} onToggle={() => toggleChatIndex("files")} onOpen={openChatFile} onRemove={removeChatFile} />}
            {chatLinks.length > 0 && <ChatLinksIndex links={chatLinks} open={openChatIndex === "links"} onToggle={() => toggleChatIndex("links")} onOpen={askIndexLink} />}
            {chatShells.length > 0 && <ChatShellsIndex shells={chatShells} open={openChatIndex === "shells"} onToggle={() => toggleChatIndex("shells")} />}
          </div>}
          {sessionFocus && openStep
            ? <SubagentChat openStep={openStep} subagentPath={subagentPath} sessionEntries={sessionEntries} sessionBusy={sessionBusy} subTranscript={subTranscript} subagentEntries={subagentEntries}
                subagentUp={subagentUp} subagentSibling={subagentSibling} setSubLimit={setSubLimit} openSubagentTurn={openSubagentTurn} stopButton={stopButton}
                planUntested={planUntested} subagentUntested={subagentUntested} shellsUntested={shellsUntested} setView={setView} />
            : sessionFocus
            ? (sessionEntries.length === 0 && !liveQuestion && !unreadQuestion && !sessionBusy
              ? <EmptyChat undoing={!!undoing} sessionWaiting={sessionWaiting} cliReady={cliReady} transcript={transcript} agentLabel={agentLabel} cloudChat={cloudChat} setView={setView} />
              : <div className="readable-lines chat transcript" data-testid="session-transcript">
                  {cloudChat}
                  {transcript?.truncated && !sinceClear && <button className="readable-earlier" onClick={() => setTranscriptLimit((limit) => limit + TRANSCRIPT_STEP)} data-prompt={cutPrompt ? pinnedPromptText(cutPrompt.text) : undefined} data-prompt-time={cutPromptTime}>{t("mobile.transcript.earlier")}</button>}
                  <SentFileHold.Provider value={fileMenu.hold}><TranscriptTurns entries={sessionEntries} part="settled" cutLabel={t("mobile.transcript.cut")} promptLabel={t("mobile.transcript.prompt")} planLabel={t("mobile.transcript.plan")} planUntested={planUntested} agentLabel={t("mobile.subagent.region")} agentUntested={subagentUntested} busy={sessionBusy} onOpenAgent={openSubagentTurn} onResend={resendPrompt} onEdit={startEdit} onEditSent={connected && !bare && !openStep && editOffered(agentKey, !!tab.on_host) ? editSent : undefined} asyncAsk={connected ? asyncAsk : undefined} posts={chatPosts} renderPost={renderPost} inbox={chatInbox} answerFiles={answerFiles} onOpenArtifact={setArtifactTarget} /></SentFileHold.Provider>
                  {liveQuestion && <DockedCard enabled={lantern} dock={askDocked ? askDock : null}><LiveQuestionCard tab={tab} agentLabel={agentLabel} chat={chat} liveQuestion={liveQuestion} question={question} permission={permission}
                    paneColumns={paneColumns} handsFree={handsFree} questionLinks={questionLinks} attachToAnswer={attachToAnswer} /></DockedCard>}
                  {unreadQuestion && <UnreadQuestion chooseView={chooseView} />}
                  {sessionBusy && <WorkingRow workingModel={workingModel} workFacts={workFacts} stopButton={stopButton} />}
                  <RunningShells shells={shownShells(transcript?.shells)} untested={shellsUntested} onShowTerminal={() => setView("terminal")} />
                  {/* A prompt sent while the agent worked waits below its work
                      until the desktop types it in: not taken yet. */}
                  {/* Both act on the CLI's whole queue, so every queued bubble
                      carries the same pair. */}
                  {queuedShown && <QueuedTurns sessionEntries={sessionEntries} fileMenu={fileMenu} resendPrompt={resendPrompt} startEdit={startEdit} chatInbox={chatInbox} agentAtWork={agentAtWork}
                    editing={editing} queueReadable={queueReadable} sendNowOffered={sendNowOffered} sendNowHeld={sendNowHeld} sendQueuedNow={sendQueuedNow} queuePulling={queuePulling}
                    pullQueued={pullQueued} queueCli={queueCli} connected={connected} />}
                </div>)
            : <ScreenReading painted={painted} visibleChunks={visibleChunks} earlier={earlier} clipped={clipped} hiddenLines={hiddenLines} showEarlier={showEarlier} />}
        </section>
        {indexLinkSheet}
        {artifactTarget && <ArtifactSheet tabId={tab.id} target={artifactTarget} onClose={() => setArtifactTarget(null)} />}
        {!openStep && <PinnedPrompt pin={pin} />}
        {/* A chat copies message by message, so nothing floats over its
            newest lines. */}
        {!chat && lines.length > 0 && <div className="readable-tools">
          <button onClick={() => void copyReadable()} aria-label={t("mobile.focus.copySession")}>{t(copied ? "mobile.focus.copied" : "mobile.focus.copy")}</button>
        </div>}
        {!atBottom && <button className="readable-jump" onClick={jumpToLatest}>{t("mobile.focus.jumpLatest")}</button>}
      </>}
      {/* What arrives on its own (the link ending, a refused send, a sign-in
          the agent asks for, a markup question) floats over the view's bottom
          edge instead of taking rows from it, so the chat under the reader's
          eyes never moves; the chat keeps that much room at its end
          (`--float-notices-h`), so its newest line can still be scrolled clear. */}
      <div ref={floatNotices} className="float-notices">
        {stoppedReason && <div className="voice-feedback error" role="alert">{stoppedReason}{isUntested("mobile.link.failureText") && <em> · {t("mobile.focus.untested")}</em>}</div>}
        {sendFailed && !stoppedReason && <div className="voice-feedback error" role="alert">{t("mobile.composer.notDelivered")}</div>}
        {(aiOff || aiOffAt > 0) && <div className="voice-feedback error" role="alert">{t("mobile.aiOff")}{isUntested("mobile.aiOff") && <em> · {t("mobile.focus.untested")}</em>}</div>}
        {uploads.map((upload) => upload.failure && <div key={upload.id} className="inbox-upload error" role="alert"><strong>{upload.name}</strong><span>{t(upload.failure)}</span><button onClick={() => dismissUpload(upload.id)} aria-label={t("mobile.sendToDesktop.dismiss", { name: upload.name })}><CloseIcon size="1em" /></button></div>)}
        <SignInNotices agentLabel={agentLabel} connected={connected} state={signIn} actions={signInActions} />
        <MarkupNotices view={view} project={project} asked={asked} markup={markup} setOutboxOpen={setOutboxOpen} />
        <SignInFailure state={signIn} />
        {/* How the local model thinks the draft goes on: a tap appends it.
            Pointer-down is held back so the keyboard stays up. It floats with
            the notices, nearest the composer: it comes and goes as the reader
            types, and must not take rows from the chat each time. */}
        {completionShown && <button className="composer-complete" onPointerDown={(event) => event.preventDefault()} onClick={() => setDraft(draft + completion.text)} aria-label={t("mobile.composer.completeTake", { text: completionShown })} title={completion.model ? t("terminal.reader.suggestionByModel", { model: completion.model }) : undefined}>
          <span className="composer-complete-text">… {completionShown}</span>
          {isUntested("agents.promptAutocomplete") && <em>{t("mobile.focus.untested")}</em>}
        </button>}
      </div>
    </div>
    <div className="terminal-controls">
      {askDocked && <div ref={setAskDock} className="ln-ask-dock">{liveQuestion && isUntested("lantern.phone.chatSideways") && <span className="untested">{t("mobile.newTab.untested")}</span>}</div>}
      <VoiceNotes tab={tab} nav={nav} landingLine={landingLine} voiceFailure={voiceFailure} voiceAvailable={voiceAvailable} voiceStatus={voiceStatus} voicePreview={voicePreview}
        handsFree={handsFree} handsFreeLineFor={handsFreeLineFor} listening={listening} tabbyGate={tabbyGate} />
      <ComposerNotes undoNote={undoNote} subagentNote={subagentNote} subagentTarget={subagentTarget} subagentSending={subagentSending} queueNote={queueNote} editNote={editNote}
        editing={editing} messageEdit={messageEdit} cancelEdit={cancelEdit} clearQueued={clearQueued} clearRefused={clearRefused} liveBusy={liveBusy}
        passwordPrompt={passwordPrompt} lastSent={lastSent} sessionFocus={sessionFocus} />
      <ComposerAttachments tab={tab} uploads={uploads} uploading={uploading} inboxFiles={inboxFiles} chatInbox={chatInbox} dismissUpload={dismissUpload} />
      {/* No facts row in a Tabby chat: its head's model dropdown says enough
          (the desktop's Tabby view draws none either). */}
      {!bare && <SessionFacts tab={tab} agentLabel={agentLabel} connected={connected} agentOccupied={agentOccupied} status={status} storedUsage={storedUsage}
        contextLeft={contextLeft} accountLimits={accountLimits} lamp={lamp} statusSheet={statusSheet} setStatusSheet={setStatusSheet} altScreen={altScreen}
        models={models} chip={chip} modelPill={modelPill} mode={mode} worktree={worktree} location={location} />}
      {/* The chat's tips, each its own card, one at a time right over the
          composer (the cards' ⋯ and ＋ have theirs on the tab list). A Tabby
          chat has no files, markup, Commit or status line. */}
      {tab.kind === "agent" && <HintQueue hints={bare ? TABBY_TIPS : resumeOffered ? CHAT_TIPS : CHAT_TIPS.filter((hint) => hint !== "resumeChat")} />}
      <div className={`prompt-composer${penWriting ? " pen-writing" : ""}`}>
        <SlashMenu tools={tools} />
        {/* An untouched suggestion reads greyed in the field itself, as the
            CLI dims it; the first edit makes it the reader's own text. */}
        <div className="composer-field">
          {passwordPrompt ? <SecretField connected={connected} entry={secretEntry} />
            : <DraftField tab={tab} connected={connected} composerInput={composerInput} suggestions={suggestions} suggestionRef={suggestionRef} draft={draft} setDraft={setDraft}
              fieldDraft={fieldDraft} voiceHeard={voiceHeard} setVoiceInterim={setVoiceInterim} tabbyGate={tabbyGate} setComposerTyping={setComposerTyping}
              typingStopped={typingStopped} submitDraft={submitDraft} clearDraft={tools.clearDraft} chatInputBlocked={chatInputBlocked} subagentTarget={subagentTarget} penWriting={penWriting}>
              {tab.kind === "agent" && <DictateButton connected={connected} voiceAvailable={voiceAvailable} listening={listening} preparingVoice={preparingVoice} dictateButton={dictateButton}
                handsFree={handsFree} speaking={speaking} nav={nav} stopVoice={stopVoice} cancelVoicePrep={cancelVoicePrep} startVoice={startVoice} />}
            </DraftField>}
        </div>
        <div className="composer-bar">
          {tab.kind === "agent" && <AgentTools bare={bare} connected={connected} attachments={attachments} tools={tools} undoing={!!undoing} undoable={undoable}
            undoClearConversation={undoClearConversation} clearConversation={clearConversation} commitSheet={commitSheet} setCommitSheet={setCommitSheet}
            setCommitRefresh={setCommitRefresh} uncommittedCount={uncommittedCount} keysShown={keysShown} toggleKeys={toggleKeys} />}
          {tab.kind !== "agent" && <>
            <button className={`composer-keys${keysShown ? " open" : ""}`} onPointerDown={(event) => event.preventDefault()} onClick={toggleKeys} aria-label={t(keysShown ? "mobile.composer.keysHide" : "mobile.composer.keysShow")} aria-expanded={keysShown} aria-controls="terminal-keys" title={t(keysShown ? "mobile.composer.keysHide" : "mobile.composer.keysShow")}><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 10h.01M11 10h.01M15 10h.01M8 14h8" /></svg></button>
            <span className="composer-spacer" />
          </>}
          <SendButton tab={tab} connected={connected} passwordPrompt={passwordPrompt} entry={secretEntry} chatInputBlocked={chatInputBlocked}
            fieldDraft={fieldDraft} attached={attached} uploading={uploading} editing={editing} editSending={editSending} sendHold={sendHold}
            sendHoldHandlers={sendHoldHandlers} submitDraft={submitDraft} />
        </div>
      </div>
      {keysShown && <KeyRow ctrl={ctrl} setCtrl={setCtrl} connected={connected} press={press} setInterruptSheet={setInterruptSheet} />}
    </div>
    {queueSheetView}
    {/* Lifted over a markup view, whose model chip opens it too. */}
    {modelSheet && <ModelSheet tab={tab} agentLabel={agentLabel} connected={connected} chip={chip} models={models} />}
    {speechLangSheet && <SpeechLangSheet chosen={speechLang} onChoose={setSpeechLang} onClose={() => setSpeechLangSheet(false)} />}
    {scannerView}
    {attachSheetView}
    {interruptSheet && <ConfirmSheet
      confirm={{ title: t("mobile.keys.interrupt"), note: t("mobile.keys.interruptConfirm"), label: t("mobile.keys.interrupt"), run: () => { type("\u0003"); } }}
      busy={!connected}
      onClose={() => setInterruptSheet(false)}
    />}
    {headerBloomView}
    {commitSheet && <OptionSheet
      title={t("mobile.commit.title")}
      note={isUntested("mobile.composer.commit") ? { text: t("mobile.focus.untested") } : undefined}
      options={commitOptions}
      waiting=""
      busy={!connected}
      onPick={pickCommit}
      onClose={() => setCommitSheet(false)}
    ><CommitFiles uncommitted={uncommitted} /></OptionSheet>}
    {desktopSheetView}
    {mode.modeSheetView}
    {assistant.assistantSheetView}
    {worktree.worktreeSheetView}
    {resumeAsk && <ResumeSheet
      tab={tab}
      agentLabel={agentLabel}
      query={resumeAsk.query}
      line={resumeAsk.line}
      busy={agentOccupied}
      onResumed={chatResumed}
      onSendToCli={(line) => sendAgentText(line)}
      onClose={closeResumeSheet}
    />}
    {location.locationSheetView}
    {statusSheet && <StatusSheet tab={tab} live={status && { ...status, context: contextLeft }} onLimits={accountLimits.rememberLimits} onClose={() => setStatusSheet(false)} signIn={signInActions.signInWay} />}
    {signIn.signInSheet && <SignInPanel tab={tab} agentLabel={agentLabel} slashCliKey={slashCliKey} signInTab={signInTab} openTab={openTab}
      connected={connected} stoppedReason={stoppedReason} state={signIn} actions={signInActions} clearPending={clearPending} deliver={deliver} />}
    {fileMenu.sheet}
    <ChatViewers tab={tab} gallery={gallery} setGallery={setGallery} outboxOpen={outboxOpen} setOutboxOpen={setOutboxOpen} inboxOpen={inboxOpen} setInboxOpen={setInboxOpen}
      outboxScope={outboxScope} tabOutbox={tabOutbox} outboxPictures={outboxPictures} viewers={viewers} filePaned={filePaned} filePaneable={filePaneable} asked={asked} markup={markup} markupFor={markupFor} />
    <ProjectFilesLayer tab={tab} project={project} pane={pane} asked={asked} markup={markup} markupFor={markupFor} />

  </main>;
}
