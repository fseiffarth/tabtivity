/**
 * The desktop PDF viewer's markup mode — its layer, storage, Submit and pill
 * (`docs/done/pdf_markup_rounds_plan.md` §2.6). The marks are the phone's own
 * (`mobile-web/src/markup/`): the same vectors in page points, the same
 * rounds (sent marks dim and are never sent again) and the same pill machine.
 *
 * The marks, the message, the rounds and the agent's ticks live in the file's
 * project-wide **markup object** (`docs/markup_objects_plan.md`), in the app's
 * state, never in the project folder: read when the pane first shows, written
 * through the shared save queue (`mobile-web/src/markup/sync.ts`) as each
 * change lands, and read again on `markups-changed`. Another view of the file
 * — a second pane, the phone — is another writer of the same object; its
 * changes come in live, and then this view's undo steps (a local cache,
 * `store.ts` `loadUndo`) end and the strip says so. A layer this window kept
 * in IndexedDB before markup objects is adopted into the object once (§7).
 *
 * Submit bakes the marked copy (`pdf_markup_submit`), then queues the prompt
 * for an agent tab of the same project as a send-now schedule and holds it for
 * the CLI's own queue (`holdPhonePrompt`), exactly as a phone prompt sent
 * mid-turn: typed in at once, never waiting an hour for an idle point.
 *
 * The agent's markup questions (`markup_ask`, `docs/done/markup_questions_mcp_plan.md`
 * P2) are listed here too: every agent tab's open asks on this markup, re-read
 * on `markup-mcp-changed` while the pane is on screen and once more when it
 * shows again; the card names the tab that asked. An answer goes to that tab
 * the Submit's way; when it cannot be queued the ask is reopened with the
 * answer's receipt, so the card stays and a retry works.
 *
 * Each Submit carries a fresh round id (`mintRound`) and logs its marks as
 * sent (`SentLayer.log`), so the agent's ticks (`markup_done`,
 * `docs/done/markup_tick_approve_plan.md` §3) — kept in the markup object by
 * whichever tab ticked — map onto sent marks; the viewer shows a ✓
 * on each, and only the reader's click (one, or Approve all) removes a mark.
 * An undone `apply` round is forgotten from the log: its ticks show nothing.
 *
 * The image viewer marks a picture with the same hook (`picture`): one page,
 * in the picture's pixels, sent as the marks alone plus the picture with them
 * drawn on (`composedPng`) — the phone's picture Submit. A picture has no
 * words, so the text marks find none.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../../../hooks/useTauriListener";
import { fileMtime } from "../../../lib/files/fileAccess";
import { useT, type TranslationKey } from "../../../lib/i18n";
import { holdPhonePrompt } from "../../../lib/agents/phoneHolds";
import { readTabDialogLine } from "../../../lib/agents/tabDialog";
import { agentTabLabel, useAgentTabModelTag } from "../../../stores/agents/agentModels";
import {
  blobBase64,
  DEFAULT_PDF_MARKUP_APPLY,
  markupErrorCode,
  markupReasonKey,
  markupForSubagent,
  markupUndoNote,
  pdfMarkupAsk,
  pdfMarkupInstruction,
  pdfMarkupPrompt,
  pdfMarkupUndoFailure,
  previewPdfMarkupUndo,
  runPdfMarkupUndo,
  settlePdfMarkupUndo,
  submitPdfMarkup,
  type PdfMarkupPage,
  type PdfMarkupUndoChanges,
} from "../../../lib/viewers/pdfMarkup";
import { synctexStatus } from "../../../lib/viewers/tex/tex";
import { rebuildTexSource } from "../../../lib/viewers/tex/openTexWorkspace";
import {
  answerMarkupAsk,
  arrivalGuard,
  dismissMarkupAsk,
  listMarkupAsks,
  MARKUP_MCP_CHANGED,
  questionReasonKey,
  reopenMarkupAsk,
  type MarkupAnswer,
  type MarkupAnsweredTo,
  type MarkupAsk,
} from "../../../lib/viewers/markupQuestions";
import { useSettingsStore } from "../../../stores/settings";
import { agentTabStateOf, lastTabReadAt, useActivityStore } from "../../../stores/activity";
import { useMarkupHostTab } from "./markupHostTab";
import { queuePromptForTab } from "../../../stores/agents/agentPrompts";
import { useTabsStore, type TabEntry } from "../../../stores/tabs";
import { isPromptTargetTab } from "../../agents/promptTarget";
import {
  addMark,
  addMarks,
  EMPTY_LAYER,
  approveMarks,
  approveShown,
  canAdd,
  canAddAll,
  canReplace,
  clearAll as clearLayerAll,
  clearPage as clearLayerPage,
  clearSent as clearLayerSent,
  clipMarks,
  commit,
  cleanNote,
  describeStep,
  forgetRoundInHistory,
  hasSent,
  isEmpty,
  markedPages,
  markSentSnapshot,
  mintRound,
  moveMarks,
  pasteMarks,
  redo as redoHistory,
  removeMarks,
  replaceMark,
  restyleMarks,
  setComment,
  startHistory,
  tickedMarks,
  tickGroups,
  undo as undoHistory,
  selectionBox,
  type History,
  type Layer,
  type Mark,
  type MarkClip,
  type MarkColor,
  type StepInfo,
  copyMarks,
  type TextMark,
  type TickedMark,
  type TickGroup,
} from "../../../../mobile-web/src/markup/layer";
import type { TextRun } from "../../../../mobile-web/src/markup/findText";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { markupPagePicture } from "./markupPage";
import { pageTextItemBoxes } from "./pageText";
import { stepNoteSize } from "./markupEdit";
import { tickBadgesByPage, tickCaption, type TickCaption } from "./PdfMarkupTicks";
import {
  afterErase,
  applyPreset as applyPenPreset,
  armDock,
  armPenKind,
  armProof,
  clampSize,
  colorOf,
  dockToolOf,
  nextPenKind as nextPenKindOf,
  PRESSURE_CURVES,
  readPenPrefs,
  removePreset as removePenPreset,
  resetPresets as resetPenPresets,
  savePreset as savePenPreset,
  stepSize as stepPenSize,
  withColor,
  writePenPrefs,
  type DockTool,
  type EraserMode,
  type LassoMode,
  type PenKind,
  type PenPrefs,
  type PenSize,
  type PenStyle,
  type PenTool,
  type ProofPick,
} from "../../../../mobile-web/src/markup/pen";
import { adoptLegacyLayer, clearUndo, fingerprintChanged, layerKey, loadUndo, saveUndo, type Fingerprint } from "../../../../mobile-web/src/markup/store";
import { createMarkupSync, type MarkupSync } from "../../../../mobile-web/src/markup/sync";
import { encodeChange, type DecodedMarkup } from "../../../../mobile-web/src/markup/wire";
import { rememberCarry, roundCarry, viewRounds, type MarkupFile, type MarkupKind, type MarkupTickRecord } from "../../../../mobile-web/src/markup/object";
import { sameModelView, type ModelViewState } from "../../../../shared/model3d/view";
import { finishMarkup, MARKUPS_CHANGED, markupsTransport, setMarkupRoundState } from "../../../lib/viewers/markups";
import { useMarkupsStore, useProjectMarkups } from "../../../stores/viewers/markups";
import { markupMessageRoom, withMarkupMessage } from "../../../../mobile-web/src/markupInstruction";
import { composedPng, layerPng } from "../../../../mobile-web/src/markup/rasterize";
import {
  canApply,
  canUndo,
  canUndoPast,
  followRound,
  holdsUndo,
  undoLogIds,
  nextCheck,
  pastHoldsUndo,
  pastRoundState,
  stackRound,
  startRound,
  stepRound,
  undoFailureNote,
  undoneRound,
  type PastRound,
  type PastRoundState,
  type Round,
  type RoundUndo,
} from "../../../../mobile-web/src/markup/submitState";

/** When a tab's dialog is read a second time after its wait began. */
const DIALOG_REREAD_MS = 1_000;

/** A picture's words: none, so the text marks say so. */
const NO_RUNS: readonly TextRun[] = [];
/** No ticks: one shared array, so a markup without ticks re-renders nothing. */
const NO_TICKS: readonly MarkupTickRecord[] = [];

export type MarkupTool = PenTool;
/** How long `E` must be held before it is the quick eraser rather than a tap
 * that arms the eraser. */
const QUICK_ERASE_MS = 250;
/** How far a duplicate or a repeated paste lands from the marks it copies,
 *  page units. */
const DUPLICATE_OFFSET = 12;

/** A note being typed: where it goes, and which existing note it replaces —
 *  by the mark object, not its position, which an edit elsewhere may shift
 *  (`saveNote` finds it again). */
export type NoteDraft = {
  n: number;
  /** The page's size, in the units the note is placed in. */
  pageSize: [number, number];
  at: [number, number];
  /** The note being edited, or null for a new one. */
  mark: TextMark | null;
  text: string;
  color: MarkColor;
  size: number;
};

/** The select tool's marks: positions in `layer.pages[n].marks`, the unsent
 *  marks only — so a sent mark is never selected. */
export type MarkSelection = { n: number; indices: readonly number[] };

/** The mark picked in the marks list (`PdfMarkupList`), highlighted on its
 *  page: the mark itself, so a renumbering or a change to it drops it. */
export type MarkSpot = { page: number; mark: Mark; sent: boolean };

/** A comment being typed for the one selected ink, box or stamp mark. */
export type CommentDraft = { n: number; index: number; text: string };

/** An agent tab of the project a Submit can go to. */
export type MarkupTarget = { scheduleTargetId: string; label: string; ptyId: string };

/** A refusal in the reader's words: its code's line by `keyOf`. */
function reasonText(t: ReturnType<typeof useT>, error: unknown, keyOf: (code: string) => TranslationKey = markupReasonKey): string {
  const code = markupErrorCode(error);
  return t(keyOf(code), { code });
}

/** Queues `prompt` in `target`'s tab (its phone copy held back) and says
 *  whether it waits in the agent's queue — read before it goes in: a working
 *  agent takes it into its queue. */
async function deliver(projectId: string, target: MarkupTarget, prompt: string): Promise<boolean> {
  const queued = agentTabStateOf(useActivityStore.getState(), target.ptyId) === "working";
  const { id } = await queuePromptForTab(projectId, target.scheduleTargetId, prompt);
  holdPhonePrompt(id);
  return queued;
}

/** The project's agent tabs that can take a scheduled prompt, in tab order. */
export function agentTargets(projectId: string, tabs: readonly TabEntry[] | undefined): MarkupTarget[] {
  return (tabs ?? []).flatMap((tab) =>
    isPromptTargetTab(tab)
      ? [{ scheduleTargetId: tab.scheduleTargetId!, label: tab.label, ptyId: `${projectId}:${tab.key}` }]
      : [],
  );
}

/** The tab a Submit goes to when the reader has not picked one: the agent tab
 *  the viewer is embedded in (`host`, the Reader's Data view), else the one
 *  last deliberately opened (`lastTabReadAt`), else the first. */
export function defaultTarget(
  targets: readonly MarkupTarget[],
  readAt: (ptyId: string) => number | undefined = lastTabReadAt,
  host: string | null = null,
): MarkupTarget | null {
  const hosting = host ? targets.find((target) => target.ptyId === host) : undefined;
  if (hosting) return hosting;
  let best: MarkupTarget | null = null;
  let bestAt = -1;
  for (const target of targets) {
    const at = readAt(target.ptyId) ?? 0;
    if (best === null || at > bestAt) {
      best = target;
      bestAt = at;
    }
  }
  return best;
}

/** The agent's open markup questions on this file's markup, from every agent
 * tab of the project (`PdfMarkupQuestions` renders them). */
export type MarkupQuestions = {
  asks: MarkupAsk[];
  /** The label of the agent tab that asked, when it is still open. */
  asker: (ask: MarkupAsk) => string | null;
  /** The ask whose answer is on its way: its card waits. */
  answering: string | null;
  /** Why the last answer or dismissal did not go through; `prompt` is the
   *  answer's text when it was taken but could not be delivered or undone. */
  failure: { text: string; prompt?: string } | null;
  dismissFailure: () => void;
  /** `true` once the answer is queued into the tab. */
  answer: (ask: MarkupAsk, answers: MarkupAnswer[]) => Promise<boolean>;
  /** **Answer in chat instead**. */
  dismiss: (ask: MarkupAsk) => Promise<void>;
  /** A question picked on the page (`on: "card"` scrolls the card to it) or in
   *  the card (`on: "page"` scrolls the page to its pin); `nonce` repeats it. */
  focus: QuestionFocus | null;
  show: (askId: string, index: number, on: QuestionFocus["on"]) => void;
};
export type QuestionFocus = { askId: string; index: number; on: "card" | "page"; nonce: number };

/** One earlier round of the rounds list (`PastRound`) as the panel shows it. */
export type MarkupPastRound = {
  /** The round's number: the live round's is `layer.sent.rounds`. */
  n: number;
  row: PastRound;
  /** Its marks, from the log; null when the log no longer holds the round. */
  marks: number | null;
  state: PastRoundState;
  /** The row has an Undo to offer, and whether it may be pressed now. */
  hasUndo: boolean;
  canUndo: boolean;
  /** The round whose Undo must go first, while this one's may not be pressed. */
  undoFirst: number | null;
};

/** The Undo of an `apply` round (`docs/done/pdf_markup_direct_apply_plan.md`):
 *  offered on the pill once the round is done; `ask` reads what it would put
 *  back for the confirm dialog (`preview`), `confirm` runs it and answers
 *  whether it went through — the strip then reloads the PDF. `note` is how
 *  the last try went; `noUndo` why an asked-for `apply` round runs as `list`. */
export type MarkupRoundUndo = {
  offered: boolean;
  busy: boolean;
  preview: PdfMarkupUndoChanges | null;
  /** The live round's Undo; `askPast(i)` is that of the i-th earlier round. */
  ask: () => Promise<void>;
  askPast: (index: number) => Promise<void>;
  /** The numbers of the earlier rounds the live round's Undo also puts back
   *  (it carries them: they were still under way when it was sent). */
  alsoRounds: number[];
  /** The same for the Undo the open confirm is about. */
  previewAlso: number[];
  confirm: () => Promise<boolean>;
  cancel: () => void;
  note: { text: string; alert: boolean } | null;
  noUndo: string | null;
};

/** The sent marks the agent ticked off (`markup_done`), while marking with
 *  sent marks shown, and the same marks grouped by nearness (`tickGroups`),
 *  one badge each: `approve` removes a group (an undoable edit) — `marks` are
 *  the objects its badge was drawn for — `approveAll` every one listed. */
export type MarkupTicks = {
  marks: TickedMark[];
  groups: TickGroup[];
  /** A group's words at Submit and now, where both are read and differ. */
  captions: ReadonlyMap<TickGroup, TickCaption>;
  approve: (page: number, marks: readonly Mark[]) => void;
  approveAll: () => void;
};

/** The layer's undo history and the strokes in flight on top of it. */
export type MarkupEdit = {
  /** What is drawn: a gesture's scratch layer while one is in flight. */
  layer: Layer;
  /** The committed layer gestures build on. */
  base: Layer;
  showSent: boolean;
  tool: MarkupTool;
  color: MarkColor;
  /** The pen bar's choices: the pen's style and size, the eraser's mode. */
  pen: PenPrefs;
  /** A Submit is uploading: drawing waits. */
  busy: boolean;
  note: NoteDraft | null;
  /** Adds a finished mark; `false` when the layer is at the backend's ceiling. */
  add: (n: number, size: [number, number], mark: Mark) => boolean;
  /** Adds several marks as one undo step (a text-mark drag's lines). */
  addAll: (n: number, size: [number, number], marks: readonly Mark[]) => boolean;
  scratch: (next: Layer | null) => void;
  commit: (next: Layer) => void;
  /** An erasing gesture of the armed eraser lifted (not a pen's eraser end):
   *  with Eraser returns on, the tool armed before the eraser comes back. */
  erased: () => void;
  openNote: (draft: NoteDraft) => void;
  editNote: (text: string) => void;
  editNoteColor: (color: MarkColor) => void;
  /** The note being typed one step smaller (`-1`) or larger (`1`). */
  sizeNote: (delta: -1 | 1) => void;
  /** Keeps the note (its text; `null` deletes it) and leaves it selected. */
  saveNote: (text: string | null) => void;
  cancelNote: () => void;
  /** Opens the one selected note for editing (Enter); whether there was one. */
  editSelected: () => boolean;
  /** A pointer gesture is under way on a page (down: `true`, up: `false`):
   *  undo, redo and Clear wait for it. */
  holding: (on: boolean) => void;
  /** A page layer's size in its own units, for the keys that paste onto it. */
  pageSize: (n: number, size: [number, number]) => void;
  /** Page `n`'s text runs for the text-mark tool: `undefined` until read
   *  (`wantText` asks), `null` when they could not be, `[]` on a page with
   *  no text. */
  text: (n: number) => readonly TextRun[] | null | undefined;
  wantText: (n: number) => void;
  /** The select tool's marks, while they stand on the committed layer. */
  selection: MarkSelection | null;
  /** The mark picked in the marks list, highlighted on its page. */
  spot: MarkSpot | null;
  select: (n: number, indices: readonly number[]) => void;
  clearSelection: () => void;
  /** Commits a change to the selected marks (a move) and keeps them selected;
   *  with `merge`, a run of changes with that key is one undo step. */
  commitSelection: (next: Layer, merge?: string) => void;
  /** The selection bar's actions (`PdfMarkupLayer`). */
  restyleSelection: (change: { color?: MarkColor; style?: PenStyle }) => void;
  deleteSelection: () => void;
  /** Copies the selection `offset` page units down-right and selects the copies. */
  copySelection: (offset: number) => void;
  canComment: boolean;
  openComment: () => void;
  comment: CommentDraft | null;
  editComment: (text: string) => void;
  /** `null` removes the comment. */
  saveComment: (text: string | null) => void;
  cancelComment: () => void;
};

export function usePdfMarkup({
  projectId,
  scope,
  path,
  active,
  visible,
  pageCount,
  docSize,
  docVersion,
  doc = null,
  picture = null,
  isPicture = false,
  isModel = false,
  modelView = null,
}: {
  /** The project the viewer is scoped to, when markup is offered at all. */
  projectId: string | null;
  /** The viewer's file scope, for the mtime read. */
  scope: string | null;
  /** The PDF's absolute path. */
  path: string;
  /** Markup mode is on. */
  active: boolean;
  /** The pane is on screen — the stored layer is read only then. */
  visible: boolean;
  /** Pages in the loaded document; marks past it are kept, not sent. */
  pageCount: number;
  /** The loaded file's size in bytes. */
  docSize: number | null;
  /** Bumped by every load of the document — the fingerprint is read again. */
  docVersion: number;
  /** The loaded document: Submit draws each marked page from it and reads
   *  the words under each mark (`markupPage.ts`). */
  doc?: PDFDocumentProxy | null;
  /** Marking a picture, not a PDF: the image as shown, which Submit draws the
   *  marks onto. Page 1 is the picture, in its natural pixels. */
  picture?: HTMLImageElement | null;
  /** The viewer marks a picture (from the first render, before it loads): the
   *  panel and the dock say picture, not PDF — returned as `picture`. */
  isPicture?: boolean;
  /** The viewer marks a frozen view of a 3D model (`docs/model_markup_plan.md`):
   *  a picture as far as marks and Submit go, whose object is kind `model`. */
  isModel?: boolean;
  /** The camera the picture shown was rendered from. It rides the first save
   *  (and a Submit's) while the object holds no marks; once it does, the
   *  object's own view is locked (`lockedView`) and this one is never sent. */
  modelView?: ModelViewState | null;
}) {
  const t = useT();
  const instructionSetting = useSettingsStore((s) => s.settings?.pdf_markup_instruction);
  const directSetting = useSettingsStore((s) => s.settings?.pdf_markup_direct);
  const messageRoom = useMemo(
    () => markupMessageRoom(pdfMarkupInstruction(instructionSetting), directSetting ?? true),
    [instructionSetting, directSetting],
  );
  /** The file whose markup object this view shows: the project and the
   *  file's absolute path (the backend proves it as a Submit's). */
  const key = useMemo(() => (projectId ? `${projectId}\n${path}` : null), [projectId, path]);

  const [history, setHistory] = useState<History>(() => startHistory());
  const [scratchLayer, setScratchLayer] = useState<Layer | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const loaded = key !== null && loadedKey === key;
  const [storage, setStorage] = useState<"saved" | "unsaved">("saved");
  /** The markup object as last read or written — its revision, rounds and
   *  the agent's ticks; null while the file has none. */
  const [object, setObject] = useState<DecodedMarkup<MarkupFile> | null>(null);
  const objectRef = useRef(object);
  objectRef.current = object;
  /** What the marks on the object were drawn against. */
  const storedFingerprint = object?.fingerprint ?? null;
  const [changed, setChanged] = useState(false);
  const [fingerprint, setFingerprint] = useState<Fingerprint | null>(null);
  /** The pen bar's choices, kept for this window (`markup/pen.ts`). */
  const [pen, setPen] = useState<PenPrefs>(readPenPrefs);
  useEffect(() => writePenPrefs(pen), [pen]);
  const tool = pen.tool;
  const color = colorOf(pen);
  const [showSent, setShowSent] = useState(true);
  const [note, setNote] = useState<NoteDraft | null>(null);
  const [limitHit, setLimitHit] = useState(false);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  /** A message for the agent, typed beside the main button: it rides the next
   *  Submit's instruction (`withMarkupMessage`) and is cleared once a round
   *  has gone out. Kept in the markup object, so it waits for any view. */
  const [message, setMessage] = useState("");
  const messageRef = useRef(message);
  messageRef.current = message;
  /** An undo, redo or list jump moved the reader's attention to a page: the
   *  viewer scrolls there when it is off screen (`nonce` repeats it). */
  const [reveal, setReveal] = useState<{ page: number; nonce: number } | null>(null);
  const [round, setRound] = useState<Round | null>(null);
  const [roundTick, setRoundTick] = useState(0);
  /** The tab the round's last prompt went to. The picker may move on while the
   *  round is out; the pill, the undo's settle and note and **Make these
   *  changes** stay with this tab. */
  const [roundTargetId, setRoundTargetId] = useState<string | null>(null);
  /** The file changed on disk and its new pages wait for Reload. */
  const [pdfStale, setPdfStale] = useState(false);
  /** Sources of this PDF saved after its last build (the SyncTeX map's
   *  `newer_sources`, read only while the map is this PDF's): the pages are
   *  out of date, so Submit waits and the document is rebuilt. Null: current,
   *  or no TeX build to tell by. With the path it was read for. */
  const [texNewer, setTexNewer] = useState<{ path: string; files: string[] } | null>(null);
  /** The rebuild was not started (no fence to run it in): Rebuild is asked for. */
  const [texWaits, setTexWaits] = useState(false);
  /** The load an automatic rebuild was started for: once per load, and again
   *  only on Submit or the strip's Rebuild. */
  const rebuiltFor = useRef<number | null>(null);
  /** The latest status read: an older answer arriving late is dropped. */
  const texCheck = useRef(0);
  /** Reloaded since the agent last finished: Reload steps back to secondary. */
  const [reloaded, setReloaded] = useState(false);
  /** The last load of new pages under the marks came by itself (Settings →
   *  PDF markup → auto-reload), not by Reload PDF: the strip says so until
   *  the next round goes out or the reader reloads by hand. */
  const [autoReloaded, setAutoReloaded] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  /** The markup's open asks, with the markup they were listed for. */
  const [listed, setListed] = useState<{ key: string; asks: MarkupAsk[] } | null>(null);
  const [asksChanged, setAsksChanged] = useState(0);
  const [answering, setAnswering] = useState<string | null>(null);
  const [askFailure, setAskFailure] = useState<MarkupQuestions["failure"]>(null);
  const [questionFocus, setQuestionFocus] = useState<QuestionFocus | null>(null);
  /** **Apply marks directly**: why an asked-for `apply` round runs as `list`,
   *  what an undo would put back (the confirm dialog), how the last undo went. */
  const [noUndo, setNoUndo] = useState<string | null>(null);
  /** The preview carries the undo id it was read for, and the Submit's round
   *  id in the log (`logId`): a new Submit meanwhile replaces the round, never
   *  what the dialog's Undo runs or forgets. */
  const [undoPreview, setUndoPreview] = useState<{ id: string; logIds: string[]; also: number[]; changes: PdfMarkupUndoChanges } | null>(null);
  /** Undos that went through here, before the object's rounds say so. */
  const [undoneHere, setUndoneHere] = useState<ReadonlySet<string>>(() => new Set());
  /** Bumped when a round's carried undo was kept (`rememberCarry`). */
  const [carryTick, setCarryTick] = useState(0);
  /** The earlier rounds of this markup, newest first (`PastRound`): the
   *  object's rounds but the live one, each with its own Undo — or the one it
   *  carried on to a newer round (`stackRound`, this device's `roundCarry`). */
  const liveLogId = round?.logId ?? null;
  const past = useMemo<PastRound[]>(() => {
    if (!object) return [];
    const rows = viewRounds(object.rounds, roundCarry(object.id), liveLogId).past;
    return rows.map((row) => (row.undo && undoneHere.has(row.undo.id) && row.undo.state !== "done" ? { ...row, undo: { ...row.undo, state: "done" as const } } : row));
    // `carryTick`: a carry kept since is read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [object, liveLogId, undoneHere, carryTick]);
  const pastRef = useRef(past);
  pastRef.current = past;
  const [undoBusy, setUndoBusy] = useState(false);
  /** Set at once on a click, before the render that disables the button — a
   *  double click sends one request. */
  const undoBusyRef = useRef(false);
  const [undoNote, setUndoNote] = useState<MarkupRoundUndo["note"]>(null);
  /** The object ended by itself while this view marked (finished elsewhere,
   *  emptied by an approval, its last question closed): the host leaves the
   *  mode and says so (`endedNote`). A nonce. */
  const [ended, setEnded] = useState(0);
  /** The reader's own approvals end the mode when they empty the object; an
   *  eraser or Clear that empties it keeps marking (the next mark starts a
   *  new object). */
  const endsMode = useRef(false);

  /** The save queue of this file's object (`sync.ts`), for as long as the
   *  view shows this file. */
  const syncRef = useRef<MarkupSync<MarkupFile> | null>(null);
  /** The layer and message last handed to the queue (or read): a render that
   *  holds the very same has nothing to write. */
  const handed = useRef<{ layer: Layer; message: string } | null>(null);
  /** The undo steps each handed-over layer had, for the undo cache once a
   *  write of that layer landed. */
  const pastOf = useRef(new WeakMap<Layer, Layer[]>());
  /** A finished round restored from the object, not seen finishing here: its
   *  undo is not settled again, nor its sources rebuilt. */
  const restoredFinish = useRef<number | null>(null);
  const tRef = useRef(t);
  tRef.current = t;
  /** A Reload is under way from the file read as `from` (`beforeReload`): the
   *  object waits for the new fingerprint — a different *object*, even one
   *  equal in value, since a Reload of an unchanged file must still end — and
   *  until then the stale check is muted. */
  const restamp = useRef<{ from: Fingerprint | null } | null>(null);
  const fingerprintRef = useRef(fingerprint);
  fingerprintRef.current = fingerprint;
  const docSizeRef = useRef(docSize);
  docSizeRef.current = docSize;
  const kindRef = useRef<MarkupKind>(isModel ? "model" : isPicture ? "image" : "pdf");
  kindRef.current = isModel ? "model" : isPicture ? "image" : "pdf";
  /** The view of a model markup the object keeps for its marks: set once the
   *  object holds a mark (unsent or sent) or a round is out, then it is the
   *  view entering Mark up restores. Null while the view may still change. */
  const lockedView = useMemo(() => {
    if (!isModel || !object?.view) return null;
    const holds = !isEmpty(object.layer) || hasSent(object.layer) || object.rounds.some((round) => round.state === "out");
    return holds ? object.view : null;
  }, [isModel, object]);
  const lockedViewRef = useRef(lockedView);
  lockedViewRef.current = lockedView;
  const modelViewRef = useRef(modelView);
  modelViewRef.current = modelView;

  // ── The file's fingerprint, read again after every load ──────────────────
  useEffect(() => {
    if (!projectId || docVersion < 0) return;
    let live = true;
    // The Reload this read answers: if the read fails, nothing will restamp
    // the object, and waiting for it would mute the stale check for good.
    const armed = restamp.current;
    void fileMtime(path, scope).then(
      (modified) => {
        const size = docSizeRef.current;
        if (live && size !== null) setFingerprint({ size, modified });
      },
      () => {
        if (live && armed && restamp.current === armed) restamp.current = null;
      },
    );
    return () => {
      live = false;
    };
  }, [projectId, path, scope, docVersion]);

  /** Shows `layer` in place of what is on screen, with `past` as its undo
   *  steps; drafts and the selection were about the old marks and go. */
  const showLayer = useCallback((layer: Layer, message: string, past?: readonly Layer[]) => {
    const next = startHistory(layer, past);
    // Nothing to write back until the first change.
    handed.current = { layer: next.present, message };
    setScratchLayer(null);
    setNote(null);
    setSelected(null);
    setCommentDraft(null);
    setHistory(next);
    setMessage(message);
  }, []);

  /** The live round and its tab, as the object's newest round left them: a
   *  view opened again keeps the pill, the Undo and the target. */
  const restoreRounds = useCallback((state: DecodedMarkup<MarkupFile> | null, host: string | null, tabs: readonly MarkupTarget[]) => {
    const view = state ? viewRounds(state.rounds, roundCarry(state.id)) : null;
    const live = view?.live ?? null;
    if (!live || !view) {
      restoredFinish.current = null;
      setRound(null);
      setRoundTargetId(null);
      return;
    }
    const now = Date.now();
    const out = live.state === "out";
    const restored: Round = {
      phase: out ? "sent" : "finished",
      since: now,
      sentAt: Date.parse(live.at) || now,
      idleSince: null,
      ...(view.liveUndo ? { undo: view.liveUndo } : {}),
      logId: live.id,
    };
    restoredFinish.current = out ? null : now;
    setRound(restored);
    setRoundTargetId(live.target ?? null);
    setNoUndo(live.noUndo);
    // The next Submit goes where the last one went, unless the viewer sits in
    // an agent tab of its own.
    const hosted = host ? tabs.some((entry) => entry.ptyId === host) : false;
    if (!hosted && live.target && tabs.some((entry) => entry.scheduleTargetId === live.target)) setChosen(live.target);
  }, []);

  // ── The object's save queue: one per file shown ──────────────────────────
  useEffect(() => {
    if (!key || !projectId) return;
    let live = true;
    const sync = createMarkupSync(markupsTransport(projectId), path, {
      view: () => ({ layer: historyRef.current.present, message: messageRef.current }),
      onState: (state, cause) => {
        if (!live) return;
        const before = objectRef.current;
        objectRef.current = state;
        setObject(state);
        if (state && cause === "saved") {
          endsMode.current = false;
          const steps = pastOf.current.get(state.layer);
          if (steps) void saveUndo(state.id, state.rev, steps);
        }
        if (!state && before && cause === "ended") {
          void clearUndo(before.id);
          if (endsMode.current) setEnded((n) => n + 1);
          endsMode.current = false;
        }
      },
      onForeign: (layer, text, state) => {
        if (!live) return;
        showLayer(layer, text);
        setFailure(tRef.current(state ? "markupObjects.foreign" : "markupObjects.endedElsewhere"));
        if (!state) setEnded((n) => n + 1);
      },
      onStatus: (status, code) => {
        if (!live) return;
        setStorage(status === "unsaved" ? "unsaved" : "saved");
        if (status === "unsaved" && code === "outside_project") setFailure(tRef.current("pdfMarkup.reason.outside"));
      },
    });
    syncRef.current = sync;
    handed.current = null;
    setLoadedKey(null);
    return () => {
      live = false;
      // A write still waiting goes out unheard: ink is never dropped.
      sync.dispose();
      if (syncRef.current === sync) syncRef.current = null;
    };
  }, [key, projectId, path, showLayer]);

  // ── The object, read once per file while the pane is on screen ───────────
  const loadTargets = useRef<{ host: string | null; targets: readonly MarkupTarget[] }>({ host: null, targets: [] });
  useEffect(() => {
    const sync = syncRef.current;
    if (!key || !projectId || !visible || loadedKey === key || !sync) return;
    let live = true;
    void (async () => {
      try {
        await sync.load();
      } catch {
        if (!live) return;
        // Unreadable: nothing is written over an object not seen.
        sync.dispose();
        syncRef.current = null;
        showLayer(EMPTY_LAYER, "");
        setStorage("unsaved");
        setFailure(tRef.current("pdfMarkup.loadFailed"));
        setLoadedKey(key);
        return;
      }
      if (!live) return;
      // §7: a layer this window kept before markup objects is adopted once.
      // A model markup is new with objects: it has no legacy layer.
      const legacyKind = kindRef.current === "model" ? null : kindRef.current;
      const adopted = legacyKind
        ? await adoptLegacyLayer(layerKey(projectId, { files: path }), sync, { kind: legacyKind })
        : { result: "none" as const, layer: null };
      if (!live) return;
      const state = sync.current();
      const steps = state && adopted.result !== "adopted" ? await loadUndo(state.id, state.rev) : [];
      if (!live) return;
      showLayer(state?.layer ?? EMPTY_LAYER, state?.message ?? "", steps);
      restoreRounds(state, loadTargets.current.host, loadTargets.current.targets);
      setChanged(false);
      setStorage(adopted.result === "kept" && sync.unsaved() ? "unsaved" : "saved");
      setLoadedKey(key);
    })();
    return () => {
      live = false;
    };
  }, [key, projectId, path, visible, loadedKey, showLayer, restoreRounds]);

  // Marks drawn against another version of the file say so until a Reload.
  useEffect(() => {
    if (!loaded || !storedFingerprint || !fingerprint || restamp.current) return;
    if (fingerprintChanged(storedFingerprint, fingerprint)
      && (!isEmpty(history.present) || hasSent(history.present))) {
      setChanged(true);
    }
  }, [loaded, storedFingerprint, fingerprint, history.present]);

  // ── Another view or device changed the object: read it again ─────────────
  // Every `markups-changed` of the project, while the pane is on screen; one
  // heard while hidden is read when it shows again.
  const [objectsChanged, setObjectsChanged] = useState(0);
  const objectsRead = useRef(0);
  useEffect(() => {
    if (!projectId || !key) return;
    return subscribeTauri(() =>
      listen<{ projectId?: string }>(MARKUPS_CHANGED, (event) => {
        const changedIn = event.payload?.projectId;
        if (!changedIn || changedIn === projectId) setObjectsChanged((n) => n + 1);
      }),
    );
  }, [projectId, key]);
  useEffect(() => {
    if (!loaded || !visible || objectsChanged === objectsRead.current) return;
    objectsRead.current = objectsChanged;
    void syncRef.current?.adopt();
  }, [loaded, visible, objectsChanged]);

  // ── Saved as each change lands, with the file it was drawn on ────────────
  // After the stale check above, which must run first: in the very commit that
  // delivers a Reload's new fingerprint it is still muted by `restamp`, which
  // this effect then ends.
  useEffect(() => {
    const sync = syncRef.current;
    if (!loaded || !fingerprint || !sync) return;
    // Reloading: the marks are saved as they change (stamped with the file
    // they were drawn on), and once more with the new file's fingerprint when
    // it has been read — from then on they sit on it.
    const arrived = restamp.current !== null && fingerprint !== restamp.current.from;
    if (arrived) {
      restamp.current = null;
      setChanged(false);
    }
    const present = history.present;
    if (!arrived && handed.current && handed.current.layer === present && handed.current.message === message) return;
    handed.current = { layer: present, message };
    pastOf.current.set(present, history.past);
    // A model's camera rides along until the object holds marks.
    const view = kindRef.current === "model" && !lockedViewRef.current ? modelViewRef.current : null;
    sync.save({ layer: present, message, fingerprint, kind: kindRef.current, ...(view ? { view } : {}), stamp: arrived });
    // `history.past` moves with `present`: no dependency of its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history.present, message, fingerprint, loaded]);

  // ── Targets ───────────────────────────────────────────────────────────────
  const tabs = useTabsStore((s) => (projectId ? s.tabsByScope[projectId] : undefined));
  const targets = useMemo(() => (projectId ? agentTargets(projectId, tabs) : []), [projectId, tabs]);
  // The default is fixed when markup comes on (or the chosen tab closes), so
  // looking at another tab meanwhile does not move it under the reader.
  const hostTab = useMarkupHostTab();
  useEffect(() => {
    if (!active) return;
    if (chosen && targets.some((target) => target.scheduleTargetId === chosen)) return;
    const next = defaultTarget(targets, lastTabReadAt, hostTab)?.scheduleTargetId ?? null;
    if (next !== chosen) setChosen(next);
  }, [active, targets, chosen, hostTab]);
  const target = targets.find((entry) => entry.scheduleTargetId === chosen) ?? null;
  const targetPty = target?.ptyId ?? null;
  const showTab = useCallback(
    (ptyId: string | null) => {
      if (!projectId || !ptyId?.startsWith(`${projectId}:`)) return;
      useTabsStore.getState().setActive(ptyId.slice(projectId.length + 1));
    },
    [projectId],
  );
  const showTarget = useCallback(() => showTab(targetPty), [showTab, targetPty]);
  /** The tab the round is with — the one the last prompt of the round went to
   *  (the picked tab until one went out); null once it closed. */
  const roundTarget = round && roundTargetId ? targets.find((entry) => entry.scheduleTargetId === roundTargetId) ?? null : target;
  const roundPty = roundTarget?.ptyId ?? null;
  const showRoundTarget = useCallback(() => showTab(roundPty), [showTab, roundPty]);
  const tabAgent = useActivityStore((s) => (target ? agentTabStateOf(s, target.ptyId) : "idle"));
  const roundTabAgent = useActivityStore((s) => (roundTarget ? agentTabStateOf(s, roundTarget.ptyId) : "idle"));
  const targetTab = target && projectId ? tabs?.find((tab) => `${projectId}:${tab.key}` === target.ptyId) : undefined;
  const roundTab = roundTarget && projectId ? tabs?.find((tab) => `${projectId}:${tab.key}` === roundTarget.ptyId) : undefined;
  /** The target's model as the tab bar says it — the strip's model chip. */
  const targetModelTag = useAgentTabModelTag(projectId ?? "", projectId ? targetTab : undefined)?.trim();
  /** Who the pill says is at work: the round's tab's model by its first word,
   *  as the reader view's working row says it (`Opus is working…`). */
  const roundModelTag = useAgentTabModelTag(projectId ?? "", projectId ? roundTab : undefined)?.trim();
  const targetModel = roundModelTag?.split(/\s+/)[0];

  // The object's first read needs the targets as they are then.
  loadTargets.current = { host: hostTab, targets };

  // ── The agent's questions (`markup_ask`) ─────────────────────────────────
  // Every agent tab's open asks on this markup, while marking: re-read on
  // `markup-mcp-changed` while the pane is on screen (a change heard while
  // hidden is caught up on show), never while an answer is on its way — the
  // card it is about stays put until the answer is queued or the ask reopened.
  const targetId = target?.scheduleTargetId ?? null;
  const markupId = object?.id ?? null;
  const asksKey = active && projectId && markupId ? `${projectId}\n${markupId}` : null;
  const asks = useMemo(() => (listed && listed.key === asksKey ? listed.asks : []), [listed, asksKey]);
  useEffect(() => {
    if (!asksKey) return;
    return subscribeTauri(() => listen(MARKUP_MCP_CHANGED, () => setAsksChanged((n) => n + 1)));
  }, [asksKey]);
  useEffect(() => {
    if (!asksKey || !projectId || !markupId || !visible || answering) return;
    let live = true;
    const key = asksKey;
    void listMarkupAsks(projectId, markupId).then(
      (rows) => {
        if (live) setListed({ key, asks: rows });
      },
      () => {},
    );
    return () => {
      live = false;
    };
    // `object`: a re-read of the markup (a new ask holds it open) lists again.
  }, [asksKey, projectId, markupId, visible, answering, asksChanged, object]);
  /** The agent's ticks (`markup_done`), from the object: whichever tab ticked
   *  — a round id names one Submit, so a tick finds only its marks. */
  const ticks = object?.ticks ?? NO_TICKS;
  const ticksRef = useRef(ticks);
  ticksRef.current = ticks;
  /** The project's markup list says this markup waits on the reader — an
   *  open question or a ticked mark — for the Mark up button's dot while the
   *  mode is off (the asks themselves are read only while marking). */
  const listedRow = useProjectMarkups(projectId, visible).find((row) => row.id === markupId);
  const waiting = !!listedRow && (listedRow.asks > 0 || listedRow.ticked > 0);
  /** The label of the tab an ask came from, when it is still open. */
  const askerOf = useCallback(
    (ask: MarkupAsk) => targets.find((entry) => entry.scheduleTargetId === ask.asker?.scheduleTargetId)?.label ?? null,
    [targets],
  );

  // An open ask is the agent asking: the round's pill says so — for the tab
  // that asked.
  const askedBy = (id: string | null | undefined) => !!id && asks.some((ask) => ask.asker?.scheduleTargetId === id);
  const chipAgent = askedBy(targetId) && tabAgent === "idle" ? "question" : tabAgent;
  const roundAsking = askedBy(roundTarget?.scheduleTargetId);
  const agent = roundAsking && roundTabAgent === "idle" ? "question" : roundTabAgent;

  // ── The round: what the agent does with the last Submit ──────────────────
  const layer = scratchLayer ?? history.present;
  const sentShown = hasSent(history.present);
  useEffect(() => {
    if (!round) {
      // Opened again over sent marks: the pill shows once the agent works.
      if (active && sentShown && agent !== "idle") {
        setRoundTargetId(targetId);
        setRound(followRound(agent, Date.now()));
      }
      return;
    }
    const now = Date.now();
    const next = stepRound(round, agent, now);
    if (next !== round) {
      if (next.phase === "finished") setReloaded(false);
      setRound(next);
      return;
    }
    const wait = nextCheck(round, agent, now);
    if (wait === null) return;
    const timer = window.setTimeout(() => setRoundTick((tick) => tick + 1), wait);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [round, agent, active, sentShown, roundTick]);

  // ── The target tab's own dialog ──────────────────────────────────────────
  /** While the round waits on a dialog of the target tab's own (a permission
   *  prompt, the CLI's question picker) and no `markup_ask` card: the tab and
   *  when the wait began. Such a dialog is answered only in the tab — the pill
   *  shows its question line and leads there (`showTarget`). */
  const roundLabel = roundTab ? agentTabLabel(roundTab) : "";
  const dialogWait = active && visible && roundPty && round?.phase === "question" && !roundAsking && roundTabAgent === "question"
    ? `${roundPty}\n${round.since}`
    : null;
  const [tabDialog, setTabDialog] = useState<{ wait: string; line: string } | null>(null);
  useEffect(() => {
    if (!dialogWait || !roundPty) return;
    let live = true;
    const read = () => {
      void readTabDialogLine(roundPty, roundLabel).then(
        (line) => {
          if (live && line) setTabDialog({ wait: dialogWait, line });
        },
        () => {},
      );
    };
    read();
    // The hook's verdict can beat the dialog's bytes to the router: look once
    // more when they have had time to land.
    const again = window.setTimeout(read, DIALOG_REREAD_MS);
    return () => {
      live = false;
      window.clearTimeout(again);
    };
  }, [dialogWait, roundPty, roundLabel]);
  const dialogLine = dialogWait && tabDialog?.wait === dialogWait ? tabDialog.line : undefined;

  const roundRef = useRef(round);
  roundRef.current = round;
  /** A round goes out to `to`'s tab: Reload steps back until it finishes. */
  const beginRound = useCallback((to: MarkupTarget, next: Round) => {
    setReloaded(false);
    setAutoReloaded(false);
    setRoundTargetId(to.scheduleTargetId);
    setRound(next);
  }, []);
  const answerAsk = useCallback(
    async (ask: MarkupAsk, answers: MarkupAnswer[]) => {
      if (!projectId || answering) return false;
      const reason = (error: unknown) => reasonText(t, error, questionReasonKey);
      setAnswering(ask.id);
      setAskFailure(null);
      let answered: MarkupAnsweredTo;
      try {
        answered = await answerMarkupAsk(projectId, ask.id, answers);
      } catch (error) {
        setAskFailure({ text: t("pdfMarkup.questions.answerFailed", { reason: reason(error) }) });
        setAnswering(null);
        return false;
      }
      // The answer goes to the tab that asked — open or not, its schedule
      // target takes it.
      const to: MarkupTarget = targets.find((entry) => entry.scheduleTargetId === answered.scheduleTargetId)
        ?? { scheduleTargetId: answered.scheduleTargetId, label: "", ptyId: "" };
      let queued: boolean;
      try {
        queued = await deliver(projectId, to, answered.prompt);
      } catch (error) {
        // Taken but not delivered: open the ask again so the card stays and a
        // retry is not refused as `answered`.
        const why = reason(error);
        try {
          await reopenMarkupAsk(projectId, ask.id, answered.receipt);
          setAskFailure({ text: t("pdfMarkup.questions.queueFailed", { reason: why }) });
        } catch {
          setAskFailure({ text: t("pdfMarkup.questions.queueFailedClosed", { reason: why }), prompt: answered.prompt });
        }
        setAnswering(null);
        return false;
      }
      setListed((now) => (now ? { ...now, asks: now.asks.filter((entry) => entry.id !== ask.id) } : now));
      setQuestionFocus(null);
      // The same round goes on: its undo and its log id stay with it.
      beginRound(to, startRound(queued, Date.now(), roundRef.current?.applied ?? false, roundRef.current?.undo, roundRef.current?.logId));
      setAnswering(null);
      return true;
    },
    [projectId, targets, answering, t, beginRound],
  );
  const dismissAsk = useCallback(
    async (ask: MarkupAsk) => {
      if (!projectId || answering) return;
      setAskFailure(null);
      try {
        await dismissMarkupAsk(projectId, ask.id);
      } catch (error) {
        setAskFailure({ text: t("pdfMarkup.questions.dismissFailed", { reason: reasonText(t, error, questionReasonKey) }) });
        return;
      }
      setListed((now) => (now ? { ...now, asks: now.asks.filter((entry) => entry.id !== ask.id) } : now));
      setQuestionFocus(null);
    },
    [projectId, answering, t],
  );
  const questions: MarkupQuestions = {
    asks,
    asker: askerOf,
    answering,
    failure: askFailure,
    dismissFailure: () => setAskFailure(null),
    answer: answerAsk,
    dismiss: dismissAsk,
    focus: questionFocus,
    show: (askId, index, on) =>
      setQuestionFocus((was) => ({ askId, index, on, nonce: (was?.nonce ?? 0) + 1 })),
  };

  // ── Editing ───────────────────────────────────────────────────────────────
  const historyRef = useRef(history);
  historyRef.current = history;
  const add = useCallback((n: number, size: [number, number], mark: Mark) => {
    if (!canAdd(historyRef.current.present, n, mark)) {
      setLimitHit(true);
      return false;
    }
    setLimitHit(false);
    setHistory((now) => commit(now, addMark(now.present, n, size, mark)));
    return true;
  }, []);
  const addAll = useCallback((n: number, size: [number, number], marks: readonly Mark[]) => {
    if (!marks.length) return false;
    if (!canAddAll(historyRef.current.present, n, marks)) {
      setLimitHit(true);
      return false;
    }
    setLimitHit(false);
    setHistory((now) => commit(now, addMarks(now.present, n, size, marks)));
    return true;
  }, []);
  const commitLayer = useCallback((next: Layer) => {
    setScratchLayer(null);
    setHistory((now) => commit(now, next));
  }, []);

  // ── Text runs, read per page as the text-mark tool or a tick's caption
  // needs them; a new load of the file reads them again.
  const [runs, setRuns] = useState<{ doc: PDFDocumentProxy | null; pages: Record<number, TextRun[] | null> }>({ doc: null, pages: {} });
  const runsAsked = useRef<{ doc: PDFDocumentProxy | null; pages: Set<number> }>({ doc: null, pages: new Set() });
  const wantText = useCallback(
    (n: number) => {
      if (!doc || n < 1 || n > doc.numPages) return;
      if (runsAsked.current.doc !== doc) runsAsked.current = { doc, pages: new Set() };
      if (runsAsked.current.pages.has(n)) return;
      runsAsked.current.pages.add(n);
      void pageTextItemBoxes(doc, n)
        .then((read): TextRun[] | null => read, () => null)
        .then((read) => {
          // A read from a document since replaced is dropped.
          if (runsAsked.current.doc !== doc) return;
          setRuns((was) => ({ doc, pages: { ...(was.doc === doc ? was.pages : {}), [n]: read } }));
        });
    },
    [doc],
  );
  const runsOf = useCallback(
    (n: number) => (picture ? NO_RUNS : runs.doc === doc ? runs.pages[n] : undefined),
    [runs, doc, picture],
  );

  // ── The select tool's marks: they stand only on the layer they were picked
  // on — an undo, an erase or a Submit renumbers the marks and drops them.
  // The note tool selects too: a click on a note picks it, a drag moves it.
  const [selected, setSelected] = useState<{ n: number; indices: readonly number[]; layer: Layer } | null>(null);
  const [commentDraft, setCommentDraft] = useState<CommentDraft | null>(null);
  const selection = useMemo<MarkSelection | null>(
    () =>
      selected && (tool === "select" || tool === "text") && selected.layer === history.present && selected.indices.length
        ? { n: selected.n, indices: selected.indices }
        : null,
    [selected, tool, history.present],
  );
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  // ── The mark picked in the marks list: a sent one while it is still sent,
  // an unsent one while it is the selection (picking another mark, moving it
  // or an undo drops its highlight; the selection's outline stays).
  const [picked, setSpot] = useState<MarkSpot | null>(null);
  const spot = useMemo<MarkSpot | null>(() => {
    if (!picked) return null;
    const { page, mark } = picked;
    if (picked.sent) return history.present.sent?.pages[page]?.marks.includes(mark) ? picked : null;
    const marks = history.present.pages[page]?.marks;
    return selection?.n === page && selection.indices.some((i) => marks?.[i] === mark) ? picked : null;
  }, [picked, history.present, selection]);
  const select = useCallback((n: number, indices: readonly number[]) => {
    setCommentDraft(null);
    setSelected(indices.length ? { n, indices, layer: historyRef.current.present } : null);
  }, []);
  const clearSelection = useCallback(() => {
    setCommentDraft(null);
    setSelected(null);
  }, []);
  const commitSelection = useCallback((next: Layer, merge?: string) => {
    setScratchLayer(null);
    setHistory((now) => commit(now, next, merge));
    setSelected((was) => (was ? { ...was, layer: next } : was));
  }, []);
  /** The selection recoloured or restyled — one undo step, still selected. */
  const restyleSelection = useCallback(
    (change: { color?: MarkColor; style?: PenStyle }) => {
      const chosen = selectionRef.current;
      if (!chosen) return;
      const next = restyleMarks(historyRef.current.present, chosen.n, chosen.indices, change);
      // Colour taps on one selection are one step.
      if (next !== historyRef.current.present) commitSelection(next, `restyle:${chosen.n}:${chosen.indices.join(",")}`);
    },
    [commitSelection],
  );
  const deleteSelection = useCallback(() => {
    const chosen = selectionRef.current;
    if (!chosen) return;
    clearSelection();
    setHistory((now) => commit(now, removeMarks(now.present, chosen.n, chosen.indices)));
  }, [clearSelection]);
  const copySelection = useCallback((offset: number) => {
    const chosen = selectionRef.current;
    if (!chosen) return;
    const copied = copyMarks(historyRef.current.present, chosen.n, chosen.indices, offset, offset);
    if (!copied) {
      setLimitHit(true);
      return;
    }
    setCommentDraft(null);
    commitLayer(copied.layer);
    setSelected({ n: chosen.n, indices: copied.indices, layer: copied.layer });
  }, [commitLayer]);
  /** A comment card is open only for one selected ink, box or stamp mark. */
  const comment =
    commentDraft && selection && selection.n === commentDraft.n && selection.indices.length === 1 && selection.indices[0] === commentDraft.index
      ? commentDraft
      : null;
  const single = selection && selection.indices.length === 1 ? history.present.pages[selection.n]?.marks[selection.indices[0]] : undefined;
  /** The one selected mark takes a comment (a note says its own words). */
  const canComment = !!single && single.kind !== "text";
  const openComment = useCallback(() => {
    const chosen = selectionRef.current;
    const mark = chosen && chosen.indices.length === 1 ? historyRef.current.present.pages[chosen.n]?.marks[chosen.indices[0]] : undefined;
    if (!chosen || !mark || mark.kind === "text") return;
    setCommentDraft({ n: chosen.n, index: chosen.indices[0], text: mark.comment ?? "" });
  }, []);
  const saveComment = useCallback(
    (text: string | null) => {
      const draft = commentDraft;
      setCommentDraft(null);
      if (!draft) return;
      const next = setComment(historyRef.current.present, draft.n, draft.index, text);
      if (next !== historyRef.current.present) commitSelection(next);
    },
    [commentDraft, commitSelection],
  );
  /** `text` null deletes the note being edited. The note stays selected, so
   *  the next key or drag is about it. */
  const saveNote = useCallback(
    (text: string | null) => {
      const draft = note;
      setNote(null);
      if (!draft) return;
      // Every control character but the line break — the backend refuses them.
      const clean = cleanNote(text);
      const mark: TextMark | null = clean
        ? { kind: "text", color: draft.color, at: draft.at, size: draft.size, text: clean }
        : null;
      const present = historyRef.current.present;
      // The draft holds the note's object, not its place: an edit elsewhere
      // may have moved it up the page's list. Gone: the text is kept as a new one.
      const index = draft.mark ? (present.pages[draft.n]?.marks.indexOf(draft.mark) ?? -1) : -1;
      if (index < 0) {
        if (!mark) return;
        if (!canAdd(present, draft.n, mark)) {
          setLimitHit(true);
          return;
        }
        setLimitHit(false);
        const next = addMark(present, draft.n, draft.pageSize, mark);
        setHistory((now) => commit(now, next));
        setSelected({ n: draft.n, indices: [next.pages[draft.n].marks.length - 1], layer: next });
        return;
      }
      if (mark && !canReplace(present, draft.n, index, mark)) {
        setLimitHit(true);
        return;
      }
      const next = replaceMark(present, draft.n, index, mark);
      setHistory((now) => commit(now, next));
      setSelected(mark ? { n: draft.n, indices: [index], layer: next } : null);
    },
    [note],
  );
  /** A note opened for typing: nothing else is selected meanwhile. */
  const openNote = useCallback((draft: NoteDraft) => {
    clearSelection();
    setNote(draft);
  }, [clearSelection]);
  /** Enter on one selected note: it opens for editing. */
  const editSelected = useCallback(() => {
    const chosen = selectionRef.current;
    if (!chosen || chosen.indices.length !== 1) return false;
    const page = historyRef.current.present.pages[chosen.n];
    const mark = page?.marks[chosen.indices[0]];
    if (!page || mark?.kind !== "text") return false;
    openNote({ n: chosen.n, pageSize: page.size, at: mark.at, mark, text: mark.text, color: mark.color, size: mark.size });
    return true;
  }, [openNote]);

  // ── Stepping: undo, redo and Clear wait while a Submit is out, a note or a
  // comment is open, or a gesture or its scratch layer is under way — a step
  // taken then would renumber the marks under the pointer or the editor.
  const stepBlocked = sending || note !== null || commentDraft !== null || scratchLayer !== null;
  const stepRef = useRef(stepBlocked);
  stepRef.current = stepBlocked;
  /** A pointer gesture is in flight (`MarkupEdit.holding`). */
  const holdRef = useRef(false);
  const holding = useCallback((on: boolean) => {
    holdRef.current = on;
  }, []);
  const canStepNow = () => !stepRef.current && !holdRef.current;
  const toolNow = useRef(tool);
  toolNow.current = tool;
  /** What an undo or redo hands the reader back: the page it touched is
   *  shown, and — with the select or note tool armed — the marks it brought
   *  back are selected. */
  const settle = (from: Layer, to: Layer) => {
    const step = describeStep(from, to);
    const page = step?.pages[0];
    if (page !== undefined) setReveal((was) => ({ page, nonce: (was?.nonce ?? 0) + 1 }));
    return step;
  };
  const reselect = (to: Layer, brought: readonly { page: number; index: number }[]) => {
    const first = brought[0];
    if (!first || (toolNow.current !== "select" && toolNow.current !== "text")) {
      setSelected(null);
      return;
    }
    setSelected({ n: first.page, indices: brought.filter((entry) => entry.page === first.page).map((entry) => entry.index), layer: to });
  };
  const undo = () => {
    const now = historyRef.current;
    const previous = now.past[now.past.length - 1];
    if (!previous || !canStepNow()) return;
    // The page of the step taken back, and the marks it brought back.
    settle(previous, now.present);
    const brought = describeStep(now.present, previous)?.added ?? [];
    setHistory(undoHistory);
    reselect(previous, brought);
  };
  const redo = () => {
    const now = historyRef.current;
    const next = now.future[0];
    if (!next || !canStepNow()) return;
    const step = settle(now.present, next);
    setHistory(redoHistory);
    reselect(next, step?.added ?? []);
  };
  /** The step Undo would take back, and the one Redo would bring, in the
   *  words of `describeStep` (the dock's titles, the strip's line). */
  const undoStep = useMemo<StepInfo | null>(() => {
    const previous = history.past[history.past.length - 1];
    return previous ? describeStep(previous, history.present) : null;
  }, [history.past, history.present]);
  const redoStep = useMemo<StepInfo | null>(() => {
    const next = history.future[0];
    return next ? describeStep(history.present, next) : null;
  }, [history.future, history.present]);

  // ── The keys that act on the selection ───────────────────────────────────
  /** Marks cut or copied (Ctrl+C), for Ctrl+V. */
  const clip = useRef<{ clip: MarkClip; from: number; pasted: number } | null>(null);
  /** Pages' sizes as their layers report them, for a paste onto a page that
   *  holds no mark yet. */
  const pageSizes = useRef<Record<number, [number, number]>>({});
  const pageSize = useCallback((n: number, size: [number, number]) => {
    pageSizes.current[n] = size;
  }, []);
  /** Arrow keys: the selection moves by `(dx, dy)` page units; a run of them
   *  is one undo step (`commit`'s merge key). Whether there was a selection. */
  const nudge = useCallback((dx: number, dy: number) => {
    const chosen = selectionRef.current;
    if (!chosen) return false;
    if (!canStepNow()) return true;
    const present = historyRef.current.present;
    const next = moveMarks(present, chosen.n, chosen.indices, dx, dy);
    if (next !== present) commitSelection(next, `nudge:${chosen.n}:${chosen.indices.join(",")}`);
    return true;
  }, [commitSelection]);
  /** Selects what page `n` holds unsent, arming the select tool if another is. */
  const selectPage = useCallback((n: number) => {
    const marks = historyRef.current.present.pages[n]?.marks;
    if (!marks?.length) return false;
    if (toolRef.current !== "select" && toolRef.current !== "text") setPen((was) => armDock(was, "select"));
    setCommentDraft(null);
    setSelected({ n, indices: marks.map((_, i) => i), layer: historyRef.current.present });
    return true;
  }, []);
  /** Ctrl+D: a copy a little down and right, selected. */
  const duplicate = useCallback(() => {
    if (!selectionRef.current || !canStepNow()) return false;
    copySelection(DUPLICATE_OFFSET);
    return true;
  }, [copySelection]);
  /** Ctrl+C: the selection kept for a paste. */
  const copyToClip = useCallback(() => {
    const chosen = selectionRef.current;
    if (!chosen) return false;
    const copied = clipMarks(historyRef.current.present, chosen.n, chosen.indices);
    if (!copied) return false;
    clip.current = { clip: copied, from: chosen.n, pasted: 0 };
    return true;
  }, []);
  /** Ctrl+V: the kept marks land on page `n`; on the page they came from, a
   *  step down and right of them each time. Selected after. */
  const paste = useCallback((n: number) => {
    const held = clip.current;
    if (!held || !canStepNow()) return false;
    const present = historyRef.current.present;
    const size = present.pages[n]?.size ?? pageSizes.current[n] ?? held.clip.size;
    let at: [number, number] | undefined;
    if (held.from === n) {
      const own = selectionBox({ size: held.clip.size, marks: held.clip.marks }, held.clip.marks.map((_, i) => i));
      if (own) {
        held.pasted += 1;
        at = [own[0] + held.pasted * DUPLICATE_OFFSET, own[1] + held.pasted * DUPLICATE_OFFSET];
      }
    }
    const pasted = pasteMarks(present, n, size, held.clip, at);
    if (!pasted) {
      setLimitHit(true);
      return true;
    }
    setLimitHit(false);
    if (toolRef.current !== "select" && toolRef.current !== "text") setPen((was) => armDock(was, "select"));
    setCommentDraft(null);
    commitLayer(pasted.layer);
    setSelected({ n, indices: pasted.indices, layer: pasted.layer });
    return true;
  }, [commitLayer]);
  /** `,` and `.`: the previous or next mark of page `n` (of the selection's
   *  page, with one) is selected, round the page's marks. */
  const stepMark = useCallback((n: number, direction: -1 | 1) => {
    const chosen = selectionRef.current;
    const page = chosen ? chosen.n : n;
    const marks = historyRef.current.present.pages[page]?.marks;
    if (!marks?.length) return false;
    const at = chosen ? (direction > 0 ? Math.max(...chosen.indices) : Math.min(...chosen.indices)) : direction > 0 ? -1 : marks.length;
    const next = (at + direction + marks.length) % marks.length;
    if (toolRef.current !== "select" && toolRef.current !== "text") setPen((was) => armDock(was, "select"));
    setCommentDraft(null);
    setSelected({ n: page, indices: [next], layer: historyRef.current.present });
    setReveal((was) => ({ page, nonce: (was?.nonce ?? 0) + 1 }));
    return true;
  }, []);

  // ── The marks list's actions (`PdfMarkupList`)
  /** A listed unsent mark picked: selected (the select tool armed), its page
   *  shown, the mark highlighted. */
  const selectMark = useCallback((page: number, index: number) => {
    const mark = historyRef.current.present.pages[page]?.marks[index];
    if (!mark) return;
    if (toolRef.current !== "select" && toolRef.current !== "text") setPen((was) => armDock(was, "select"));
    setCommentDraft(null);
    setSelected({ n: page, indices: [index], layer: historyRef.current.present });
    setSpot({ page, mark, sent: false });
    setReveal((was) => ({ page, nonce: (was?.nonce ?? 0) + 1 }));
  }, []);
  /** A listed sent mark picked: its page shown and the mark highlighted
   *  (a sent mark is never selected). */
  const showMark = useCallback((page: number, index: number) => {
    const mark = historyRef.current.present.sent?.pages[page]?.marks[index];
    setSpot(mark ? { page, mark, sent: true } : null);
    setReveal((was) => ({ page, nonce: (was?.nonce ?? 0) + 1 }));
  }, []);
  /** A listed mark removed — one undo step; a sent mark goes as an approval does. */
  const removeMark = useCallback((page: number, index: number, sent: boolean) => {
    if (!canStepNow()) return;
    clearSelection();
    setSpot(null);
    if (sent) endsMode.current = true;
    setHistory((now) =>
      commit(now, sent ? approveMarks(now.present, [{ page, index }]) : removeMarks(now.present, page, [index])),
    );
  }, [clearSelection]);

  /** The quick eraser (`eraserKeyDown`): `E` held past `QUICK_ERASE_MS`
   *  erases until it is let go, then the tool before it is back. */
  const quick = useRef<{ timer: number | null; from: MarkupTool | null }>({ timer: null, from: null });
  /** The tool armed before the eraser, for Eraser returns (`afterErase`). */
  const beforeEraser = useRef<MarkupTool | null>(null);
  if (tool !== "eraser") beforeEraser.current = tool;
  /** An erasing gesture lifted: the tool before the eraser comes back when
   *  Eraser returns is on — not while E is held, which gives it back itself
   *  when let go. */
  const erased = useCallback(() => {
    if (quick.current.from !== null) return;
    const before = beforeEraser.current;
    setPen((was) => afterErase(was, before));
  }, []);

  const edit: MarkupEdit = {
    layer,
    base: history.present,
    showSent,
    tool,
    color,
    pen,
    busy: sending,
    note,
    add,
    scratch: setScratchLayer,
    commit: commitLayer,
    erased,
    addAll,
    openNote,
    editNote: (text) => setNote((draft) => (draft ? { ...draft, text } : draft)),
    editNoteColor: (next) => setNote((draft) => (draft ? { ...draft, color: next } : draft)),
    sizeNote: (delta) => setNote((draft) => (draft ? { ...draft, size: stepNoteSize(draft.size, delta) } : draft)),
    saveNote,
    cancelNote: () => setNote(null),
    editSelected,
    holding,
    pageSize,
    text: runsOf,
    wantText,
    selection,
    spot,
    select,
    clearSelection,
    commitSelection,
    restyleSelection,
    deleteSelection,
    copySelection,
    canComment,
    openComment,
    comment,
    editComment: (text) => setCommentDraft((draft) => (draft ? { ...draft, text } : draft)),
    saveComment,
    cancelComment: () => setCommentDraft(null),
  };

  // ── The dock (`PdfMarkupDock`): six slots, the armed slot's options on a
  // second press, the quick eraser on a held E.
  /** The armed slot's options popover is open. */
  const [options, setOptions] = useState(false);
  const toolRef = useRef(tool);
  toolRef.current = tool;
  /** A dock slot pressed: the armed one again opens or closes its options;
   *  another arms its tool (Proof: what it armed last) with them closed. */
  const pressDock = useCallback((slot: DockTool) => {
    if (dockToolOf(toolRef.current) === slot) {
      setOptions((open) => !open);
      return;
    }
    setOptions(false);
    setPen((was) => armDock(was, slot));
  }, []);
  /** A tool's key pressed: its slot, as `pressDock` — B and M arm the box and
   *  the text marks straight away, as their own keys always did. */
  const pressTool = useCallback(
    (next: MarkupTool) => {
      if (next === "box" || next === "textmark") {
        if (toolRef.current === next) setOptions((open) => !open);
        else {
          setOptions(false);
          setPen((was) => armProof(was, next === "box" ? "box" : was.textMark));
        }
        return;
      }
      pressDock(dockToolOf(next));
    },
    [pressDock],
  );
  /** A proofreading mark picked in the Proof slot's grid. */
  const pickProof = useCallback((pick: ProofPick) => setPen((was) => armProof(was, pick)), []);
  /** The quick eraser (`quick`): `E` held past `QUICK_ERASE_MS` erases until
   *  it is let go, then the tool before it is back; a shorter press is a tap
   *  of the eraser slot. */
  const eraserKeyDown = useCallback(() => {
    const held = quick.current;
    if (held.timer !== null || held.from !== null) return;
    held.timer = window.setTimeout(() => {
      held.timer = null;
      if (toolRef.current === "eraser") return;
      held.from = toolRef.current;
      setOptions(false);
      setPen((was) => ({ ...was, tool: "eraser" }));
    }, QUICK_ERASE_MS);
  }, []);
  /** E let go: a short press was a tap of the eraser slot, a long one ends
   *  the quick eraser. Whether a press of it was going on. */
  const eraserKeyUp = useCallback(() => {
    const held = quick.current;
    if (held.timer !== null) {
      window.clearTimeout(held.timer);
      held.timer = null;
      pressDock("eraser");
      return true;
    }
    const from = held.from;
    held.from = null;
    if (from) setPen((was) => (was.tool === "eraser" ? { ...was, tool: from } : was));
    return from !== null;
  }, [pressDock]);
  /** The hold is over without E's key-up (the window or the viewer lost
   *  focus, the tab hid): the tool before the eraser is back, nothing tapped. */
  const endHold = useCallback(() => {
    const held = quick.current;
    if (held.timer !== null) {
      window.clearTimeout(held.timer);
      held.timer = null;
    }
    const from = held.from;
    held.from = null;
    if (from) setPen((was) => (was.tool === "eraser" ? { ...was, tool: from } : was));
  }, []);
  useEffect(() => {
    if (!active) return;
    const held = quick.current;
    const onHide = () => {
      if (document.visibilityState === "hidden") endHold();
    };
    window.addEventListener("blur", endHold);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("blur", endHold);
      document.removeEventListener("visibilitychange", onHide);
      // Leaving the mode (or the viewer going) puts away what was open over
      // the marks, so coming back starts clean: the options, the agent panel
      // or the marks list, the selection with its comment card, a gesture
      // caught half-way, a held E. The marks, the message and the rounds stay.
      setOptions(false);
      setSide(null);
      setSpot(null);
      setSelected(null);
      setCommentDraft(null);
      setScratchLayer(null);
      if (held.timer !== null) window.clearTimeout(held.timer);
      held.timer = null;
      held.from = null;
      holdRef.current = false;
    };
  }, [active, endHold]);
  /** What stands beside the pages, one at a time: the agent panel
   *  (`PdfMarkupAgentPanel`, opened from the send header's badge only, never
   *  by itself) or the marks list (`PdfMarkupList`) in its place. */
  const [side, setSide] = useState<"panel" | "list" | null>(null);
  const panel = side === "panel";
  const list = side === "list";
  const setPanel = useCallback((open: boolean) => {
    setSide((was) => (open ? "panel" : was === "panel" ? null : was));
    if (open) setSpot(null);
  }, []);
  const setList = useCallback((open: boolean) => {
    setSide((was) => (open ? "list" : was === "list" ? null : was));
    if (!open) setSpot(null);
  }, []);
  /** A colour picked: the armed tool's — or, with marks selected, theirs. */
  const setColor = useCallback(
    (next: MarkColor) => {
      if (selectionRef.current) restyleSelection({ color: next });
      else setPen((was) => withColor(was, next));
    },
    [restyleSelection],
  );
  const setStraight = useCallback((straight: boolean) => setPen((was) => ({ ...was, straight })), []);
  const setEraseHighlights = useCallback((eraseHighlights: boolean) => setPen((was) => ({ ...was, eraseHighlights })), []);
  const setLasso = useCallback((lasso: LassoMode) => setPen((was) => ({ ...was, lasso })), []);
  const removePreset = useCallback((i: number) => setPen((was) => removePenPreset(was, i)), []);
  const setSnap = useCallback((snap: boolean) => setPen((was) => ({ ...was, snap })), []);
  const cyclePressure = useCallback(
    () => setPen((was) => ({ ...was, pressure: PRESSURE_CURVES[(PRESSURE_CURVES.indexOf(was.pressure) + 1) % PRESSURE_CURVES.length] })),
    [],
  );
  /** Preset `i` (0-based) armed, when there is one. */
  const applyPreset = useCallback((i: number) => setPen((was) => (was.presets[i] ? applyPenPreset(was, was.presets[i]) : was)), []);
  const savePreset = useCallback(() => setPen(savePenPreset), []);
  const resetPresets = useCallback(() => setPen(resetPenPresets), []);
  /** A kind picked from the pen's row: a tip, the dashed line or the arrow. */
  const setPenKind = useCallback((kind: PenKind) => setPen((was) => armPenKind(was, kind)), []);
  /** `P` with the pen's options open: its next kind, round. */
  const nextPenKind = useCallback(() => setPen(nextPenKindOf), []);
  const setEraserReturns = useCallback((eraserReturns: boolean) => setPen((was) => ({ ...was, eraserReturns })), []);
  const setSize = useCallback((size: PenSize) => setPen((was) => ({ ...was, size: clampSize(size) })), []);
  const setEraser = useCallback((eraser: EraserMode) => setPen((was) => ({ ...was, tool: "eraser", eraser })), []);
  const stepSize = useCallback((delta: -1 | 1) => setPen((was) => stepPenSize(was, delta)), []);

  // ── Out of date: sources newer than the PDF ──────────────────────────────
  /** Reads the PDF's SyncTeX status and, when a source is newer than the
   *  build, rebuilds it — `always`, or once per load. True: out of date. Only
   *  `asked` (the Rebuild button) builds outside the project's fence. */
  const checkTex = useCallback(
    async (rebuild: "auto" | "always" | "asked"): Promise<boolean> => {
      if (picture || isPicture) return false;
      const ask = ++texCheck.current;
      const status = await synctexStatus(path, scope);
      if (ask !== texCheck.current) return false;
      const files = status && status.has_map && !status.pdf_newer_than_map ? status.newer_sources : [];
      setTexNewer(files.length ? { path, files } : null);
      if (!files.length) return false;
      if (rebuild !== "auto" || rebuiltFor.current !== docVersion) {
        rebuiltFor.current = docVersion;
        const started = rebuildTexSource(files[0], scope, rebuild === "asked" ? "asked" : "fenced");
        void started.catch(() => false).then((running) => setTexWaits(!running));
      }
      return true;
    },
    [picture, isPicture, path, scope, docVersion],
  );
  const outdated = texNewer && texNewer.path === path ? texNewer.files : null;
  const outdatedWaits = outdated !== null && texWaits;
  // Read when marking starts or the pane comes back, and after every load —
  // a rebuild's new pages read current and let Submit go.
  useEffect(() => {
    if (!projectId || !active || !visible || docVersion < 0) return;
    void checkTex("auto");
  }, [projectId, active, visible, docVersion, checkTex]);

  // ── Submit ────────────────────────────────────────────────────────────────
  /** The marked pages a Submit carries: a page past the end of the PDF (it
   *  shrank on a Reload) keeps its marks, but they are not drawn or sent. */
  const marked = markedPages(history.present);
  const sendable = marked.filter((n) => n <= pageCount);
  const leftOut = marked.length - sendable.length;
  /** Sends every marked page. Not while the file on disk is newer than the
   *  pages shown (`pdfStale`): the pictures would be drawn from the old pages
   *  and the marked copy baked from the new file — Reload first. */
  const submit = useCallback(async () => {
    if (!projectId || !target || sending || note || pdfStale || outdated) return;
    const present = history.present;
    const pages = markedPages(present).filter((n) => n <= pageCount);
    if (!pages.length) return;
    // A source saved since the last look: rebuild first, Submit after.
    if (await checkTex("always")) return;
    setSending(true);
    setFailure(null);
    // What is waiting goes out first: the Submit's own write on the object is
    // made against the object as it then is.
    const sync = syncRef.current;
    await sync?.flush();
    let prompt: string;
    let undo: string | null = null;
    let fellBack: string | null = null;
    let sentMessage = "";
    let recorded: { id: string; rev: number; saved: boolean } | undefined;
    /** The layer as it is after this Submit, which the backend writes on the
     *  object with the round — built once the words under the marks are read. */
    let after: Layer = present;
    const roundId = mintRound();
    /** Per page, the words under each mark at Submit — the round log keeps
     *  them for a ✓ group's before/after caption. */
    const words: Record<number, (string | null)[]> = {};
    try {
      const body: PdfMarkupPage[] = [];
      let picturePng: string | undefined;
      if (picture) {
        // The phone's picture Submit: the marks alone, and the picture with
        // them drawn on as the marked copy.
        const page = present.pages[pages[0]];
        body.push({ n: 1, size: page.size, marks: page.marks, layerPng: await blobBase64(await layerPng(page)) });
        picturePng = await blobBase64(await composedPng(picture, page));
      } else {
        // A page's encoding runs while the next page is drawn: two pages at
        // most are in flight, the request keeps page order, and a failure is
        // the earliest page's.
        const encoded: Promise<PdfMarkupPage>[] = [];
        let failed: { error: unknown } | null = null;
        try {
          for (const [i, n] of pages.entries()) {
            if (i >= 2) await encoded[i - 2];
            const page = present.pages[n];
            const drawn = await markupPagePicture(doc, n, page);
            if (drawn.words) words[n] = drawn.words;
            const work = blobBase64(drawn.png).then((layerPng): PdfMarkupPage => ({
              n,
              size: page.size,
              marks: page.marks,
              layerPng,
              ...(drawn.composed ? { composed: true } : {}),
              ...(drawn.anchors.length ? { anchors: drawn.anchors } : {}),
            }));
            // Settled below with the rest; not an unhandled rejection meanwhile.
            work.catch(() => {});
            encoded.push(work);
          }
        } catch (error) {
          failed = { error };
        }
        const settled = await Promise.allSettled(encoded);
        for (const result of settled) {
          if (result.status === "rejected") throw result.reason;
        }
        if (failed) throw failed.error;
        for (const result of settled) if (result.status === "fulfilled") body.push(result.value);
      }
      const settings = useSettingsStore.getState().settings;
      const direct = settings?.pdf_markup_direct ?? true;
      // The message typed beside the main button rides the instruction; a
      // blank one sends exactly what is sent without it.
      sentMessage = messageRef.current;
      const instruction = withMarkupMessage(pdfMarkupInstruction(settings?.pdf_markup_instruction), direct, sentMessage);
      // The marks move to the sent side and the message goes with its round,
      // in the same write as the round (`docs/markup_objects_plan.md` §2.3).
      after = markSentSnapshot(present, present, pages, roundId, words);
      const known = sync?.current() ?? null;
      const change = encodeChange(known?.layer ?? EMPTY_LAYER, after);
      if (known?.message) change.message = "";
      if (!known) change.kind = kindRef.current;
      // The camera of a model markup goes with the first write; once the
      // object holds marks it is the object's, and the backend refuses a change.
      const view = modelViewRef.current;
      if (kindRef.current === "model" && view && !lockedViewRef.current && !sameModelView(view, known?.view)) change.view = view;
      const answer = await submitPdfMarkup(projectId, path, body, instruction, pdfMarkupAsk(settings?.pdf_markup_ask), direct ? "apply" : "list", roundId, picturePng, {
        target: target.scheduleTargetId,
        ...(sync ? { markup: { base: known ? known.rev : null, change } } : {}),
      });
      prompt = answer.prompt;
      recorded = answer.markup;
      // The mode the backend gave the round decides its follow-up — Undo or
      // Make these changes — never the setting.
      undo = answer.mode === "apply" ? answer.undo || null : null;
      fellBack = direct && !undo ? answer.noUndo ?? null : null;
      if (settings?.pdf_markup_subagents) prompt = markupForSubagent(prompt);
    } catch (error) {
      setSending(false);
      setFailure(t("pdfMarkup.sendFailed", { reason: reasonText(t, error) }));
      return;
    }
    let queued: boolean;
    try {
      queued = await deliver(projectId, target, prompt);
    } catch (error) {
      setSending(false);
      setFailure(t("pdfMarkup.queueFailed", { reason: reasonText(t, error) }));
      return;
    }
    // The round's marks go to the sent side — dimmed, never sent again, past
    // undo — and marking goes on for the next round. The round is logged with
    // the marks as the request listed them, which the agent's ticks index —
    // unless a page changed meanwhile (drawing waits, but not every path).
    setScratchLayer(null);
    setSelected(null);
    // The backend wrote the layer after the Submit with the round: that is
    // the object now. Otherwise (it moved on meanwhile, or an older backend)
    // the queue writes it as any change.
    if (sync && recorded?.saved) {
      sync.acknowledge({ layer: after, message: "" }, { id: recorded.id, rev: recorded.rev, ended: false });
      handed.current = { layer: after, message: "" };
    }
    // Only the marks the request was built from move to the sent side: one
    // added, restored or changed since stays unsent (and is sent next time).
    setHistory((now) => startHistory(now.present === present ? after : markSentSnapshot(now.present, present, pages, roundId, words)));
    // The message went with its round; one typed since stays.
    setMessage((now) => (now === sentMessage ? "" : now));
    setShowSent(true);
    setNoUndo(fellBack);
    setUndoNote(null);
    setUndoPreview(null);
    // The round before joins the list (`stackRound`); a new round sent while it
    // was still under way carries its undo on and puts both back — this
    // device keeps that carry beside the object (`rememberCarry`).
    const before = roundRef.current;
    const stacked = stackRound(pastRef.current, before, { logId: roundId, undo: undo ? { id: undo, state: "ready", logId: roundId } : undefined });
    const markup = recorded?.id ?? objectRef.current?.id;
    if (markup && stacked.past[0]?.joined && before?.undo) {
      rememberCarry(markup, roundId, { undo: stacked.undo?.id ?? null, also: stacked.undo?.also ?? undoLogIds(before.undo) });
      setCarryTick((n) => n + 1);
    }
    restoredFinish.current = null;
    beginRound(target, startRound(queued, Date.now(), false, stacked.undo, roundId));
    setSending(false);
  }, [projectId, target, sending, note, pdfStale, outdated, checkTex, history.present, pageCount, path, doc, picture, t, beginRound]);

  // An `apply` round's snapshot is settled each time the round finishes — a
  // later turn (an answered question) moves it on, and the last one wins. A
  // failure is quiet: the undo's preview settles again. Not held back in a
  // hidden pane: the after-snapshot must be the agent's finish, and an edit
  // the user makes meanwhile (another pane, an editor) would otherwise land in
  // the round and be undone with it. One call per finish, never a poll.
  const finishedAt = round?.phase === "finished" ? round.since : null;
  const settleId = round?.undo?.state === "ready" ? round.undo.id : null;
  useEffect(() => {
    if (finishedAt === null || finishedAt === restoredFinish.current || !settleId || !projectId) return;
    void settlePdfMarkupUndo(projectId, settleId).catch(() => {});
  }, [finishedAt, settleId, projectId]);
  // The round is done as far as the object goes once its tab finished the
  // turn here (`docs/markup_objects_plan.md` §1.1; the backend never sets it
  // by itself) — once per finish, beside the undo's settle.
  useEffect(() => {
    if (finishedAt === null || finishedAt === restoredFinish.current || !projectId || !liveLogId) return;
    const state = objectRef.current;
    if (!state || state.rounds.find((entry) => entry.id === liveLogId)?.state !== "out") return;
    void setMarkupRoundState(projectId, state.id, liveLogId, "done").then(
      (answer) => {
        if (answer.ended) void syncRef.current?.adopt();
      },
      () => {},
    );
  }, [finishedAt, liveLogId, projectId]);
  // The agent finished: sources it edited without a rebuild are built now —
  // once per finish, so the check rides a ref, not the effect's inputs.
  const finishCheck = useRef({ checkTex, on: false });
  finishCheck.current = { checkTex, on: !!projectId && active };
  useEffect(() => {
    if (finishedAt !== null && finishedAt !== restoredFinish.current && finishCheck.current.on) void finishCheck.current.checkTex("always");
  }, [finishedAt]);

  /** Why an undo call failed, as the strip's line: the files changed since
   *  (nothing was changed), an undo the backend no longer holds (offered no
   *  more), or a plain failure — which may have put some files back. */
  const undoFailed = useCallback(
    (error: unknown, step: "preview" | "undo", id: string) => {
      const failure = pdfMarkupUndoFailure(error);
      const conflict = failure.code === "undo_conflict" ? { files: failure.files, more: failure.more } : null;
      const note = undoFailureNote({ code: failure.code, conflict }, step, t(markupReasonKey(failure.code), { code: failure.code }), t);
      if (note.gone) {
        setRound((was) => was && undoneRound(was, id));
        setUndoneHere((was) => new Set([...was, id]));
      }
      setUndoNote({ text: note.text, alert: note.alert });
    },
    [t],
  );
  /** The number of the round the log id `logId` names: the live round's is
   *  `layer.sent.rounds`, each earlier row one less (rows are newest first). */
  const liveNumber = history.present.sent?.rounds ?? 0;
  const numberOf = useCallback(
    (logId: string): number | null => {
      const at = pastRef.current.findIndex((row) => row.logId === logId);
      return at < 0 ? null : liveNumber - 1 - at;
    },
    [liveNumber],
  );
  /** Whether the answer to a call about the undo `id` still speaks to a round
   *  the view holds — the live one or a listed one (a new Submit meanwhile
   *  may have replaced it). */
  const holdsAny = (id: string) => holdsUndo(roundRef.current, id) || pastHoldsUndo(pastRef.current, id);
  /** The preview of the undo `undo` (the live round's, or a listed round's),
   *  for the confirm dialog. */
  const askUndoOf = useCallback(async (undo: RoundUndo | undefined) => {
    if (!projectId || !undo || undoBusyRef.current) return;
    const { id } = undo;
    const logIds = undoLogIds(undo);
    undoBusyRef.current = true;
    setUndoNote(null);
    setUndoBusy(true);
    try {
      const changes = await previewPdfMarkupUndo(projectId, id);
      // Not when a new Submit replaced the round meanwhile.
      if (holdsAny(id)) {
        const also = (undo.also ?? []).flatMap((logId) => numberOf(logId) ?? []);
        setUndoPreview({ id, logIds, also, changes });
      }
    } catch (error) {
      if (holdsAny(id)) undoFailed(error, "preview", id);
    } finally {
      undoBusyRef.current = false;
      setUndoBusy(false);
    }
  }, [projectId, undoFailed, numberOf]);
  const askUndo = useCallback(() => askUndoOf(roundRef.current?.undo), [askUndoOf]);
  const askPast = useCallback((index: number) => askUndoOf(pastRef.current[index]?.undo), [askUndoOf]);
  /** The dialog's **Undo**: the files go back and the agent is told — a note
   *  queued as **Make these changes** queues its prompt, not a new round. The
   *  sent marks stay: only the reader removes marks. */
  const confirmUndo = useCallback(async () => {
    const id = undoPreview?.id;
    const logIds = undoPreview?.logIds;
    setUndoPreview(null);
    if (!projectId || !id || !logIds || undoBusyRef.current) return false;
    undoBusyRef.current = true;
    setUndoBusy(true);
    try {
      let done: PdfMarkupUndoChanges;
      try {
        done = await runPdfMarkupUndo(projectId, id);
      } catch (error) {
        undoFailed(error, "undo", id);
        return false;
      }
      setRound((was) => was && undoneRound(was, id));
      // The backend sets the round `undone` on the object itself; this view
      // shows it so until the next read says the same.
      setUndoneHere((was) => new Set([...was, id]));
      // Its ticks mean nothing now — nor those of the rounds it carried: they
      // leave the log (the marks stay).
      setHistory((now) => logIds.reduce((layer, logId) => forgetRoundInHistory(layer, logId), now));
      // The files went back, whatever else happened since: the agent is told.
      let told = false;
      if (roundTarget) {
        try {
          await deliver(projectId, roundTarget, markupUndoNote(done.files.map((file) => file.path), done.more));
          told = true;
        } catch {
          told = false;
        }
      }
      setUndoNote(told ? { text: t("mobile.markup.undo.done"), alert: false } : { text: t("mobile.markup.undo.noteFailed"), alert: true });
      return true;
    } finally {
      undoBusyRef.current = false;
      setUndoBusy(false);
    }
  }, [projectId, roundTarget, undoPreview, undoFailed, t]);
  const roundUndo: MarkupRoundUndo = {
    offered: canUndo(round) && asks.length === 0,
    busy: undoBusy,
    preview: undoPreview?.changes ?? null,
    ask: askUndo,
    askPast,
    alsoRounds: (round?.undo?.also ?? []).flatMap((logId) => numberOf(logId) ?? []),
    previewAlso: undoPreview?.also ?? [],
    confirm: confirmUndo,
    cancel: () => setUndoPreview(null),
    note: undoNote,
    noUndo: round ? noUndo : null,
  };
  /** The rounds list: the earlier rounds with their marks, how they ended and
   *  whether their Undo may be pressed (newest first — `canUndoPast`). */
  const rounds = useMemo<MarkupPastRound[]>(() => {
    const logged = history.present.sent?.log ?? [];
    const liveBlocks = round !== null && (round.undo?.state === "ready" || round.phase !== "finished" && round.phase !== "unconfirmed");
    return past.map((row, index) => {
      const entry = row.logId ? logged.find((one) => one.id === row.logId) : undefined;
      const marks = entry ? Object.values(entry.pages).reduce((sum, list) => sum + list.length, 0) : null;
      const n = liveNumber - 1 - index;
      const hasUndo = row.undo?.state === "ready";
      const newer = past.findIndex((one, at) => at < index && one.undo?.state === "ready");
      const undoFirst = hasUndo && !canUndoPast(past, round, index)
        ? liveBlocks ? liveNumber : newer >= 0 ? liveNumber - 1 - newer : null
        : null;
      return { n, row, marks, state: pastRoundState(row), hasUndo, canUndo: canUndoPast(past, round, index), undoFirst };
    });
  }, [past, round, history.present.sent, liveNumber]);

  /** **Make these changes**: the agent listed what the marks ask for (the
   *  default instruction edits nothing until told) — one click tells it to go
   *  ahead, worded in Settings → PDF markup (`pdf_markup_apply`). */
  const apply = useCallback(async () => {
    if (!projectId || !roundTarget || sending) return;
    setFailure(null);
    const text = pdfMarkupPrompt(useSettingsStore.getState().settings?.pdf_markup_apply) ?? DEFAULT_PDF_MARKUP_APPLY;
    let queued: boolean;
    try {
      queued = await deliver(projectId, roundTarget, text);
    } catch (error) {
      setFailure(t("pdfMarkup.applyFailed", { reason: reasonText(t, error) }));
      return;
    }
    // Why the Submit got no undo is past: this round makes the changes.
    setNoUndo(null);
    // The same round's follow-up, never a new row of the list.
    beginRound(roundTarget, startRound(queued, Date.now(), true, undefined, roundRef.current?.logId));
  }, [projectId, roundTarget, sending, t, beginRound]);

  /** About to load the file's new pages under the layer: the sent marks stay
   *  on show so the reader can check the agent's changes against them and
   *  erase them by hand; the record is stamped with the new file once its
   *  fingerprint is read. `auto`: the viewer reloads on its own, not Reload
   *  PDF. */
  const beforeReload = useCallback((auto = false) => {
    setPdfStale(false);
    setReloaded(true);
    setAutoReloaded(auto);
    restamp.current = { from: fingerprintRef.current };
  }, []);

  // ── The agent's ticks: a ✓ on each group of ticked sent marks ───────────
  // Ticks are about sent marks only: the chain follows the sent side, not
  // every stroke drawn on the unsent one.
  const sentSide = history.present.sent;
  const sentOnly = useMemo<Layer>(() => ({ pages: {}, sent: sentSide }), [sentSide]);
  const ticked = useMemo(
    () => (active && showSent ? tickedMarks(sentOnly, ticks) : []),
    [active, showSent, sentOnly, ticks],
  );
  const tickedGroups = useMemo(() => tickGroups(sentOnly, ticked), [sentOnly, ticked]);
  // Each ✓ group whose words were logged at Submit is compared with the page
  // as it is now: its text is read for that, on screen only.
  const captionPages = useMemo(() => {
    const out = new Set<number>();
    for (const group of tickedGroups) if (sentSide?.log?.some((entry) => entry.words?.[group.page])) out.add(group.page);
    return [...out];
  }, [tickedGroups, sentSide]);
  useEffect(() => {
    if (!visible) return;
    for (const n of captionPages) wantText(n);
  }, [visible, captionPages, wantText]);
  const tickCaptions = useMemo(() => {
    const out = new Map<TickGroup, TickCaption>();
    for (const group of tickedGroups) {
      const caption = tickCaption(sentOnly, group, runsOf(group.page));
      if (caption) out.set(group, caption);
    }
    return out;
  }, [tickedGroups, sentOnly, runsOf]);
  // Each badge's arrival (`ARRIVAL_GUARD_MS`), before paint: a click already
  // on its way down where a badge appears must not approve it. It is kept
  // here, not in the badges (`PdfTickBadges` remounts with the near pages and
  // would re-arm on scrolling). A group that grew, or a badge that went and
  // comes back, arrives anew.
  const [tickGuard] = useState(() => arrivalGuard<Mark>());
  useLayoutEffect(() => {
    const shown: Mark[] = [];
    for (const badges of tickBadgesByPage(sentOnly, tickedGroups).values()) for (const { marks } of badges) shown.push(...marks);
    tickGuard.see(shown, Date.now());
  }, [sentOnly, tickedGroups, tickGuard]);
  /** Approves the marks the badge was drawn for, those still on the page and
   *  still ticked in the layer the change lands on — a second click on a gone
   *  badge removes nothing else. Not in the badge's first moment. */
  const approveTicked = useCallback((page: number, shown: readonly Mark[]) => {
    if (tickGuard.settlingFor(shown, Date.now())) return;
    endsMode.current = true;
    setHistory((now) => commit(now, approveShown(now.present, ticksRef.current, page, shown)));
  }, [tickGuard]);
  const approveAllTicked = useCallback(() => {
    if (tickGuard.settlingFor(null, Date.now())) return;
    endsMode.current = true;
    setHistory((now) => commit(now, approveMarks(now.present, tickedMarks(now.present, ticksRef.current))));
  }, [tickGuard]);
  const tickState: MarkupTicks = { marks: ticked, groups: tickedGroups, captions: tickCaptions, approve: approveTicked, approveAll: approveAllTicked };

  /** **Finish** (`docs/markup_objects_plan.md` decision 3): the markup and
   *  every mark in it go — unsent, sent, the rounds and the ticks — for every
   *  view and every agent tab. What waits to be written goes out first;
   *  drawing waits meanwhile. `true` once it is gone. */
  const finish = useCallback(async () => {
    if (!projectId || sending) return false;
    setSending(true);
    setFailure(null);
    try {
      const sync = syncRef.current;
      await sync?.flush();
      const state = objectRef.current;
      if (state) {
        try {
          await finishMarkup(projectId, state.id);
        } catch (error) {
          setFailure(t("markupObjects.finishFailed", { reason: reasonText(t, error) }));
          return false;
        }
        void clearUndo(state.id);
        useMarkupsStore.getState().drop(projectId, state.id);
      }
      // Read back as gone: the queue starts a new object at the next mark.
      await sync?.adopt();
      showLayer(EMPTY_LAYER, "");
      setRound(null);
      setRoundTargetId(null);
      setListed(null);
      setUndoPreview(null);
      setUndoNote(null);
      setNoUndo(null);
      return true;
    } finally {
      setSending(false);
    }
  }, [projectId, sending, t, showLayer]);
  /** How many marks Finish takes with it, unsent and sent. */
  const markTotal = Object.values(history.present.pages).reduce((sum, page) => sum + page.marks.length, 0)
    + Object.values(history.present.sent?.pages ?? {}).reduce((sum, page) => sum + page.marks.length, 0);

  const hasMarks = !isEmpty(history.present) || sentShown;
  return {
    key,
    picture: isPicture,
    model: isModel,
    /** A model markup's view while its marks lock it; null while it may change. */
    lockedView,
    /** The markup object has been read (or is known to be absent) for this file. */
    loaded,
    storage,
    changed,
    edit,
    tool,
    pressTool,
    pressDock,
    pickProof,
    options,
    setOptions,
    eraserKeyDown,
    eraserKeyUp,
    panel,
    setPanel,
    color,
    setColor,
    pen,
    setPenKind,
    nextPenKind,
    setSize,
    setEraser,
    setEraserReturns,
    stepSize,
    setSnap,
    setStraight,
    setEraseHighlights,
    setLasso,
    cyclePressure,
    applyPreset,
    savePreset,
    removePreset,
    resetPresets,
    deleteSelection,
    showSent,
    setShowSent,
    limitHit,
    /** Undo, redo and Clear wait while a Submit is out, a note is open or a
     *  gesture is under way. */
    canStep: !stepBlocked,
    canUndo: history.past.length > 0 && !stepBlocked,
    canRedo: history.future.length > 0 && !stepBlocked,
    /** The step Undo takes back / Redo brings, as `describeStep` says it. */
    undoStep,
    redoStep,
    undo,
    redo,
    clearPage: (n: number) => {
      if (canStepNow()) setHistory((now) => commit(now, clearLayerPage(now.present, n, showSent)));
    },
    clearSent: () => {
      if (canStepNow()) setHistory((now) => commit(now, clearLayerSent(now.present)));
    },
    /** Every page's marks at once — one step, so Undo brings them all back. */
    clearAll: () => {
      if (canStepNow()) setHistory((now) => commit(now, clearLayerAll(now.present, showSent)));
    },
    canClearAll: (!isEmpty(history.present) || (showSent && hasSent(history.present))) && !stepBlocked,
    /** A page to show: an undo, redo, step or list jump moved the reader there. */
    reveal,
    /** The message beside the main button, and how long it may be. */
    message,
    setMessage,
    messageRoom,
    /** The keys on the selection (`markupStripKey`). */
    nudge,
    selectPage,
    duplicate,
    copyToClip,
    paste,
    stepMark,
    /** The marks list (`PdfMarkupList`) and its rows' actions. */
    list,
    setList,
    selectMark,
    showMark,
    removeMark,
    endHold,
    /** **Make these changes** fits: the agent is done with a Submit's marks
     *  and asks nothing more. */
    canApply: roundTarget !== null && canApply(round) && asks.length === 0,
    apply,
    roundUndo,
    /** The earlier rounds of this view, newest first (`MarkupPastRound`). */
    rounds,
    hasUnsent: !isEmpty(history.present),
    sentShown,
    /** Marks are on the file, or a round is out: a new version waits for Reload. */
    holdsReload: active && (hasMarks || round !== null),
    targets,
    target,
    /** The target's tab entry, for its model chip (`PdfMarkupModel`). */
    targetTab,
    targetModelTag,
    /** The tab the round is with — the picked one until a round goes out. */
    roundTarget,
    targetModel,
    chooseTarget: setChosen,
    /** Bring the target agent tab to the front; the tab's prompt strip leads
     *  back to the markup while a round is on (`stores/viewers/markups`
     *  `markupsForTab`). */
    showTarget,
    /** The same for the tab the round is with. */
    showRoundTarget,
    /** The target tab waits on a dialog of its own: the question line it
     *  shows, once read (`readTabDialogLine`); null while it waits on none. */
    tabDialog: dialogWait ? { line: dialogLine } : null,
    agent,
    /** The picked tab's state, for its model chip. */
    chipAgent,
    questions,
    ticks: tickState,
    /** The markup object's handle, once the file has one. */
    markupId,
    /** The markup waits on the reader (a question, a ticked mark). */
    waiting,
    /** **Finish** and what it takes: the marks on both sides. */
    finish,
    canFinish: markupId !== null || hasMarks,
    markTotal,
    /** A nonce: the object ended by itself (`useMarkupHost` leaves the mode). */
    ended,
    round,
    reloaded,
    autoReloaded,
    stale: pdfStale,
    /** Sources newer than the PDF's build (absolute paths), or null. */
    outdated,
    /** The strip's Rebuild: reads the status again and rebuilds. */
    outdatedWaits,
    rebuild: () => void checkTex("asked"),
    markStale: () => setPdfStale(true),
    clearStale: () => setPdfStale(false),
    beforeReload,
    sending,
    failure,
    dismissFailure: () => setFailure(null),
    sendable,
    leftOut,
    submit,
  };
}

export type PdfMarkup = ReturnType<typeof usePdfMarkup>;
